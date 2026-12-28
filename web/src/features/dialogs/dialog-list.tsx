import { useState, type ReactElement } from 'react'
import { MenuListSkeleton } from '@/components/menu-list-skeleton'
import { Link, useParams } from '@tanstack/react-router'
import { BellIcon, BellOffIcon, LockIcon, LogOutIcon, MessageCircleIcon, PinIcon, PinOffIcon, Trash2Icon } from 'lucide-react'
import type { ServiceAction } from 'shared/protocol'

import { SwipeRow } from '@/components/swipe-row'
import { Badge } from '@/components/ui/badge'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from '@/components/ui/context-menu'
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { SidebarGroup, SidebarGroupContent, SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from '@/components/ui/sidebar'
import { UserAvatar } from '@/components/user-avatar'
import { useMe } from '@/features/auth/me'
import { useFollowingChat } from '@/features/chat/following'
import { DeleteDialogAlert } from '@/features/groups/delete-dialog-button'
import { useListMotion } from '@/hooks/use-list-motion'
import { useUsers } from '@/hooks/use-users'
import { formatDialogDate } from '@/lib/format'
import { fadeInOutMotion } from '@/lib/presence'
import { describeAction, describeMedia, describeRecall } from 'shared/text'
import { topics } from '@/sync/bridge'
import { useLiveQuery } from '@/sync/live-query'
import { MUTE_OPTIONS, mutedSql, setMuted, setPinned } from './dialog-state'

export type DialogRow = {
  chat_id: string
  kind: 'private' | 'group' | 'secret'
  status: 'member' | 'left'
  pinned: number
  /** 此刻是否静音（0 / 1） */
  muted: number
  /** 草稿的文字；没有草稿或只有回复目标时为 null */
  draft: string | null
  top_sender_id: string | null
  /** cipher：秘密聊天里还没解开的；sealed：解不开的 */
  top_kind: 'text' | 'album' | 'file' | 'voice' | 'sticker' | 'service' | 'recalled' | 'cipher' | 'sealed' | null
  /** 文本或文件名（还没解开时为密文，不显示） */
  top_text: string | null
  /** 相册的总项数与其中的视频数 */
  top_count: number | null
  top_videos: number | null
  /** 语音消息，或只有一个视频的相册的时长 */
  top_duration: number | null
  top_action: string | null
  top_date: number | null
  unread: number
  /** 有未读提及（0 / 1） */
  mentioned: number
  name: string | null
  image: string | null
}

// 群组显示群名，私聊显示对方资料（备注名优先）；未读数不存计数器，由序号相减得到（见 02 § 写入成本约定）。
// 后面可以接 WHERE（按会话名筛选时，别名 d、u 可用）
export const DIALOGS_FROM = `
  SELECT d.chat_id, d.kind, d.status, d.pinned_rank IS NOT NULL AS pinned, ${mutedSql('d.muted_until')} AS muted, dr.text AS draft,
    d.top_sender_id, d.top_kind, d.top_text, d.top_count, d.top_videos, d.top_duration, d.top_action, d.top_date,
    max(d.top_seq - d.last_read_seq, 0) AS unread,
    EXISTS (SELECT 1 FROM json_each(d.unread_mentions) WHERE value > d.last_read_seq) AS mentioned,
    coalesce(d.title, u.name) AS name, u.image
  FROM dialogs d LEFT JOIN people u ON u.id = d.peer_id LEFT JOIN drafts dr ON dr.chat_id = d.chat_id AND dr.text != ''`

/** 按最后一条消息的时间排序（服务端不保证跨会话顺序，见 03 § 顺序与一致性保证） */
export const DIALOGS_ORDER = 'ORDER BY d.top_date DESC'
/** 对话列表：置顶对话在最上面的网格里，后置顶的在前；搜索结果不受置顶影响，仍用 DIALOGS_ORDER */
const DIALOG_LIST_ORDER = 'ORDER BY d.pinned_rank DESC NULLS LAST, d.top_date DESC'

export function DialogList() {
  const gridRef = useListMotion<HTMLUListElement>()
  const listRef = useListMotion<HTMLUListElement>()
  const rows = useLiveQuery<DialogRow>(`${DIALOGS_FROM} ${DIALOG_LIST_ORDER}`, [], [topics.dialogs, topics.users, topics.drafts])

  if (!rows) {
    return <MenuListSkeleton />
  }

  if (rows.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <MessageCircleIcon />
          </EmptyMedia>
          <EmptyTitle role="heading" aria-level={2}>
            No chats yet
          </EmptyTitle>
          <EmptyDescription>Add contacts to start a chat or create a group.</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  }

  const pinned = rows.filter((row) => row.pinned === 1)
  return (
    <>
      {pinned.length > 0 && (
        <SidebarGroup>
          <SidebarGroupContent>
            <ul ref={gridRef} aria-label="Pinned chats" className="relative grid grid-cols-3 gap-1">
              {pinned.map((row) => (
                <PinnedItem key={row.chat_id} row={row} />
              ))}
            </ul>
          </SidebarGroupContent>
        </SidebarGroup>
      )}
      {rows.length > pinned.length && (
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu ref={listRef} className="relative">
              {rows.map((row) => row.pinned === 0 && <DialogItem key={row.chat_id} row={row} />)}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      )}
    </>
  )
}

/** 最后一条消息的一行描述；没有消息时为 null。withSender：群组里标出别人的名字，自己发的标 You */
function usePreview(row: DialogRow, withSender = true) {
  const me = useMe()
  const users = useUsers()
  if (row.top_sender_id === null) return null
  if (row.top_kind === 'recalled') return describeRecall(row.top_sender_id, me.id, users)
  if (row.top_kind === 'cipher' || row.top_kind === 'sealed') return 'Encrypted message'
  if (row.top_action !== null) {
    return describeAction(JSON.parse(row.top_action) as ServiceAction, row.top_sender_id, me.id, users)
  }
  // 群组里标出发送者，私聊只标出自己
  const sender = row.top_sender_id === me.id ? 'You' : row.kind === 'group' ? (users.get(row.top_sender_id)?.name ?? null) : null
  const text =
    row.top_kind === 'album'
      ? describeMedia({
          kind: 'album',
          count: row.top_count ?? 1,
          ...(row.top_videos !== null ? { videos: row.top_videos } : {}),
          ...(row.top_duration !== null ? { duration: row.top_duration } : {}),
        })
      : row.top_kind === 'file'
        ? describeMedia({ kind: 'file', name: row.top_text ?? '' })
        : row.top_kind === 'voice'
          ? describeMedia({ kind: 'voice', duration: row.top_duration ?? 0 })
          : row.top_kind === 'sticker'
            ? describeMedia({ kind: 'sticker' })
            : row.top_text
  return withSender && sender ? `${sender}: ${text}` : text
}

/** 要显示的未读数：正在贴底阅读的会话来消息时马上就读到，不显示，免得闪一下 */
function useUnread(row: DialogRow) {
  return useFollowingChat() === row.chat_id ? 0 : row.unread
}

/** 打开会话的链接，移动端同时收起抽屉 */
function useDialogLink(row: DialogRow) {
  const { chatId } = useParams({ strict: false })
  const { isMobile, setOpenMobile } = useSidebar()
  return {
    isActive: row.chat_id === chatId,
    render: <Link to="/c/$chatId" params={{ chatId: row.chat_id }} />,
    onClick: () => {
      if (isMobile) setOpenMobile(false)
    },
  }
}

/** 未读数与提及：提及即使在静音的对话里也醒目 */
function UnreadBadges({ row, unread }: { row: DialogRow; unread: number }) {
  if (unread === 0) return null
  return (
    <span className="flex shrink-0 items-center gap-1">
      {row.mentioned === 1 && (
        <Badge>
          <span aria-hidden>@</span>
          <span className="sr-only">Mentioned</span>
        </Badge>
      )}
      <Badge variant={row.muted === 1 ? 'secondary' : 'default'}>
        {unread}
        <span className="sr-only"> unread</span>
      </Badge>
    </span>
  )
}

/** 对话的右键（触屏长按）菜单：置顶、静音，只读对话与秘密聊天还可以删除 */
function DialogMenu({ row, trigger, onDelete }: { row: DialogRow; trigger: ReactElement; onDelete: () => void }) {
  return (
    <ContextMenu>
      <ContextMenuTrigger render={trigger} />
      <ContextMenuContent>
        <ContextMenuItem onClick={() => void setPinned(row.chat_id, row.pinned !== 1)}>
          {row.pinned === 1 ? <PinOffIcon /> : <PinIcon />}
          {row.pinned === 1 ? 'Unpin' : 'Pin'}
        </ContextMenuItem>
        {row.muted === 1 ? (
          <ContextMenuItem onClick={() => void setMuted(row.chat_id, 0)}>
            <BellIcon />
            Unmute
          </ContextMenuItem>
        ) : (
          <ContextMenuSub>
            <ContextMenuSubTrigger>
              <BellOffIcon />
              Mute
            </ContextMenuSubTrigger>
            <ContextMenuSubContent>
              {MUTE_OPTIONS.map((option) => (
                <ContextMenuItem key={option.label} onClick={() => void setMuted(row.chat_id, option.ms)}>
                  {option.label}
                </ContextMenuItem>
              ))}
            </ContextMenuSubContent>
          </ContextMenuSub>
        )}
        {isDeletable(row) && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem variant="destructive" onClick={onDelete}>
              <Trash2Icon />
              Delete chat
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
}

/** 只读对话与秘密聊天可以从列表里删除，先确认 */
const isDeletable = (row: DialogRow) => row.status === 'left' || row.kind === 'secret'

function useDeleteDialog(row: DialogRow) {
  const [open, setOpen] = useState(false)
  const alert = isDeletable(row) && (
    <DeleteDialogAlert
      chatId={row.chat_id}
      title={row.name ?? 'this chat'}
      secret={row.kind === 'secret'}
      open={open}
      onOpenChange={setOpen}
    />
  )
  return [alert, () => setOpen(true)] as const
}

/** 对话列表中的一行：大头像、名字与时间、两行预览 */
export function DialogItem({ row }: { row: DialogRow }) {
  const preview = usePreview(row)
  const unread = useUnread(row)
  const link = useDialogLink(row)
  const [deleteAlert, confirmDelete] = useDeleteDialog(row)
  const pinned = row.pinned === 1
  const muted = row.muted === 1
  return (
    <SidebarMenuItem>
      <SwipeRow
        leading={{
          label: pinned ? 'Unpin' : 'Pin',
          icon: pinned ? <PinOffIcon /> : <PinIcon />,
          onSelect: () => void setPinned(row.chat_id, !pinned),
        }}
        trailing={[
          // 滑动静音没有时长可选，一直静音；要选时长用长按菜单
          {
            label: muted ? 'Unmute' : 'Mute',
            icon: muted ? <BellIcon /> : <BellOffIcon />,
            onSelect: () => void setMuted(row.chat_id, muted ? 0 : null),
          },
          ...(isDeletable(row) ? [{ label: 'Delete chat', icon: <Trash2Icon />, onSelect: confirmDelete, destructive: true }] : []),
        ]}
      >
        <DialogMenu
          row={row}
          onDelete={confirmDelete}
          trigger={
            <SidebarMenuButton size="xl" {...link}>
              <UserAvatar name={row.name} image={row.image} size="row" />
              <div className="grid min-w-0 flex-1 grid-cols-1">
                <div className="flex items-baseline justify-between gap-2">
                  {/* 基线取自名字：图标没有文字基线，排在最前面时这一行会比别的行低 */}
                  <span className="flex min-w-0 items-baseline gap-1">
                    {row.kind === 'secret' && <LockIcon className="size-3.5 shrink-0 self-center text-primary" aria-label="Secret chat" />}
                    <span className="truncate font-semibold">{row.name ?? ' '}</span>
                    {row.muted === 1 && <BellOffIcon className="size-3.5 shrink-0 self-center text-muted-foreground" aria-label="Muted" />}
                  </span>
                  {row.top_date !== null && (
                    <span className="shrink-0 text-sm font-normal text-muted-foreground md:text-xs">{formatDialogDate(row.top_date)}</span>
                  )}
                </div>
                {/* 总是两行高：预览只有一行时，名字也在同一位置 */}
                <div className="flex justify-between gap-2 text-sm/5 font-normal text-muted-foreground md:text-xs/4">
                  <span className="line-clamp-2 h-[2lh] min-w-0 wrap-anywhere">
                    {row.draft !== null && !link.isActive ? (
                      <>
                        <span className="text-destructive">Draft:</span> {row.draft}
                      </>
                    ) : (
                      preview
                    )}
                  </span>
                  <span className="flex h-5 shrink-0 items-center">
                    {unread > 0 ? (
                      <UnreadBadges row={row} unread={unread} />
                    ) : (
                      // 列表里置顶的都在上面的网格里，这里只在搜索结果里出现
                      row.pinned === 1 && <PinIcon className="size-3.5 text-muted-foreground" aria-label="Pinned" />
                    )}
                  </span>
                </div>
              </div>
            </SidebarMenuButton>
          }
        />
      </SwipeRow>
      {deleteAlert}
    </SidebarMenuItem>
  )
}

/** 置顶对话网格里的一格：大头像下面是名字；有未读时头像右下角是未读数，新消息浮在头像上方。左下角标出秘密、只读与静音 */
function PinnedItem({ row }: { row: DialogRow }) {
  // 一格很窄，加上发送者就看不到内容了
  const preview = usePreview(row, false)
  const unread = useUnread(row)
  const link = useDialogLink(row)
  const [deleteAlert, confirmDelete] = useDeleteDialog(row)
  const StateIcon = row.status === 'left' ? LogOutIcon : row.kind === 'secret' ? LockIcon : row.muted === 1 ? BellOffIcon : null
  const state = row.status === 'left' ? 'Read-only' : row.kind === 'secret' ? 'Secret chat' : 'Muted'
  return (
    <li className="relative min-w-0">
      <DialogMenu
        row={row}
        onDelete={confirmDelete}
        trigger={
          <SidebarMenuButton size="tile" {...link}>
            <span className="relative">
              <UserAvatar name={row.name} image={row.image} size="tile" />
              {StateIcon && (
                <span className="absolute -bottom-0.5 -left-0.5 grid size-6 place-items-center rounded-full bg-secondary text-secondary-foreground ring-2 ring-sidebar max-md:ring-background md:size-5">
                  <StateIcon className="size-3.5 md:size-3" aria-label={state} />
                </span>
              )}
              <span className="absolute -right-1 -bottom-0.5 rounded-full ring-2 ring-sidebar max-md:ring-background empty:hidden">
                <UnreadBadges row={row} unread={unread} />
              </span>
            </span>
            <span className="max-w-full truncate text-center font-medium">{row.name ?? ' '}</span>
            {unread > 0 && preview && (
              <div ref={fadeInOutMotion} className="absolute inset-x-1 top-1 flex justify-center">
                {/* 只有一行：再高就盖住头像了 */}
                <div className="max-w-full truncate rounded-full bg-bubble px-2.5 py-1 text-xs/4 font-normal text-bubble-foreground ring-2 ring-sidebar max-md:ring-background">
                  {preview}
                </div>
              </div>
            )}
          </SidebarMenuButton>
        }
      />
      {deleteAlert}
    </li>
  )
}
