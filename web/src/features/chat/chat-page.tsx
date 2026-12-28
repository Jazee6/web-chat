import { useCallback, useState, type ReactNode } from 'react'
import { Link, useCanGoBack, useRouter, type LinkProps } from '@tanstack/react-router'
import { ChevronLeftIcon, LockIcon, MessageCircleOffIcon } from 'lucide-react'
import { chatPair, isGroupChatId, parseSecretChatId } from 'shared/protocol'

import { SkeletonText } from '@/components/skeleton-text'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { SidebarTrigger, useSidebar } from '@/components/ui/sidebar'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { UserAvatar } from '@/components/user-avatar'
import { CallButton } from '@/features/calls/call-button'
import { GroupCallBanner, GroupCallButton } from '@/features/calls/group-call-bar'
import { useGroupCallOf } from '@/features/calls/group-known'
import { Composer } from '@/features/composer/composer'
import { useMe } from '@/features/auth/me'
import { BlockedBar } from '@/features/contacts/blocked-bar'
import { ChatMenu } from '@/features/dialogs/chat-menu'
import { usePerson, useUserLookup } from '@/features/contacts/queries'
import { LeftDialogBar } from '@/features/groups/left-dialog-bar'
import { OtherUnread } from '@/features/pip/other-unread'
import { inPip } from '@/features/pip/pip'
import { useOtherUnread } from '@/features/pip/use-other-unread'
import { useSecretDialog, useSecretEpoch } from '@/features/secret/queries'
import { PlayerSlot } from '@/features/voice/player-bar'
import { useDocumentTitle } from '@/hooks/use-document-title'
import { cn } from '@/lib/utils'
import { fadeInOutMotion } from '@/lib/presence'
import { topics } from '@/sync/bridge'
import { useLiveQuery } from '@/sync/live-query'
import { usePresence } from '@/sync/transient'
import type { ComposeTarget } from './compose'
import { useGroupDialog, useViewChat } from './hooks'
import { FOOTER_HEIGHT_VAR, GROUP_CALL_BANNER_HEIGHT } from './layout'
import { MessageList } from './message-list'

/** 定位到某条消息：jumpTo 为它的 seq，收到后调用 onJumpHandled */
type Jump = { jumpTo?: number; onJumpHandled?: () => void }

export function ChatPage({ chatId, ...jump }: { chatId: string } & Jump) {
  const me = useMe()
  const pair = chatPair(chatId)
  const peerId = pair?.find((id) => id !== me.id)
  const isGroup = isGroupChatId(chatId)
  const valid = isGroup || (pair?.includes(me.id) === true && peerId !== undefined)

  useViewChat(chatId, valid)

  if (!valid) return <ChatNotFound />
  if (isGroup) return <GroupChat key={chatId} chatId={chatId} {...jump} />
  if (parseSecretChatId(chatId)) return <SecretChat key={chatId} chatId={chatId} peerId={peerId!} {...jump} />
  return <PrivateChat key={chatId} chatId={chatId} peerId={peerId!} {...jump} />
}

/** 秘密聊天：对话行没有了（还没同步到，或被删除了）就是找不到 */
function SecretChat({ chatId, peerId, ...jump }: { chatId: string; peerId: string } & Jump) {
  const dialog = useSecretDialog(chatId)
  if (dialog === undefined) return null
  if (dialog === null) return <ChatNotFound />
  return <PrivateChat chatId={chatId} peerId={peerId} secret {...jump} />
}

/**
 * 私聊与秘密聊天。我拉黑了对方时，输入框换成解除拉黑的底栏，也不能回复；对方账号不存在时为找不到会话。
 * 秘密聊天不能通话、不能置顶消息
 */
function PrivateChat({ chatId, peerId, secret = false, ...jump }: { chatId: string; peerId: string; secret?: boolean } & Jump) {
  const person = usePerson(peerId)
  const peer = person?.name != null ? { ...person, name: person.name } : undefined
  const missing = useUserLookup(peerId, person !== undefined && person.name === null) === 'missing'
  const blocked = person?.blocked === true
  const [target, setTarget] = useState<ComposeTarget | null>(null)
  // 恢复草稿里的回复目标；用户已经选了别的目标就不动
  const restoreReply = (t: ComposeTarget) => setTarget((cur) => cur ?? t)
  const presence = usePresence(peerId)
  useDocumentTitle(peer?.name)

  if (missing) return <ChatNotFound />

  return (
    <ChatLayout
      chatId={chatId}
      actions={
        <ChatActions chatId={chatId}>{!blocked && !secret && <CallButton chatId={chatId} peerId={peerId} person={person} />}</ChatActions>
      }
      header={
        peer ? (
          <HeaderLink to="/u/$userId" params={{ userId: peerId }}>
            <UserAvatar name={peer.name} image={peer.image} size="lg" online={presence?.status === 'online'} />
            <HeaderName name={peer.name} icon={secret && <LockIcon className="size-3 shrink-0" aria-label="Secret chat" />} />
          </HeaderLink>
        ) : (
          <HeaderSkeleton />
        )
      }
      footer={
        blocked ? (
          <BlockedBar userId={peerId} name={peer?.name ?? null} />
        ) : (
          <>
            {secret && <JoiningBar chatId={chatId} />}
            <Composer chatId={chatId} target={target} onCancel={() => setTarget(null)} onRestoreReply={restoreReply} />
          </>
        )
      }
    >
      <MessageList
        chatId={chatId}
        isGroup={false}
        emptyText={secret ? 'Messages in this chat are end-to-end encrypted.' : peer ? `Say hello to ${peer.name}.` : 'Say hello.'}
        canPin={!blocked && !secret}
        onCompose={blocked ? undefined : setTarget}
        {...jump}
      />
    </ChatLayout>
  )
}

function GroupChat({ chatId, ...jump }: { chatId: string } & Jump) {
  const me = useMe()
  const dialog = useGroupDialog(chatId)
  const owner =
    useLiveQuery<{ role: string }>(
      'SELECT role FROM chat_members WHERE chat_id = ? AND user_id = ?',
      [chatId, me.id],
      [topics.members(chatId)],
    )?.[0]?.role === 'owner'
  const count = useLiveQuery<{ n: number }>(
    'SELECT count(*) AS n FROM chat_members WHERE chat_id = ?',
    [chatId],
    [topics.members(chatId)],
  )?.[0]?.n
  const [target, setTarget] = useState<ComposeTarget | null>(null)
  // 恢复草稿里的回复目标；用户已经选了别的目标就不动
  const restoreReply = (t: ComposeTarget) => setTarget((cur) => cur ?? t)
  const member = dialog?.status === 'member'
  // 群组通话只在顶层窗口里进行；画中画里不显示横条与通话按钮
  const groupCall = useGroupCallOf(chatId)
  const banner = member && !inPip && groupCall !== null
  useDocumentTitle(dialog?.title)

  if (dialog === null) return <ChatNotFound />

  return (
    <ChatLayout
      chatId={chatId}
      actions={<ChatActions chatId={chatId}>{member && !inPip && <GroupCallButton chatId={chatId} />}</ChatActions>}
      header={
        dialog ? (
          <HeaderLink to="/c/$chatId/info" params={{ chatId }}>
            <UserAvatar name={dialog.title} image={null} size="lg" />
            <HeaderName name={dialog.title} detail={member && count ? (count === 1 ? '1 member' : `${count} members`) : null} />
          </HeaderLink>
        ) : (
          <HeaderSkeleton />
        )
      }
      footer={
        <>
          {member && <Composer chatId={chatId} target={target} onCancel={() => setTarget(null)} onRestoreReply={restoreReply} />}
          {dialog?.status === 'left' && <LeftDialogBar chatId={chatId} />}
        </>
      }
    >
      <MessageList
        chatId={chatId}
        isGroup
        emptyText="No messages yet."
        canPin={member && owner}
        onCompose={member ? setTarget : undefined}
        topInset={banner ? GROUP_CALL_BANNER_HEIGHT : 0}
        {...jump}
      />
      {banner && <GroupCallBanner chatId={chatId} />}
    </ChatLayout>
  )
}

/** 秘密聊天里本设备还没加入：可以先写，加入后才发出去 */
function JoiningBar({ chatId }: { chatId: string }) {
  if (useSecretEpoch(chatId) !== null) return null
  return (
    <div ref={fadeInOutMotion} className="mx-auto w-full max-w-3xl px-3">
      <div className="flex items-center gap-2 rounded-3xl glass px-4 py-2 text-sm">
        <Spinner />
        Setting up encryption on this device. Messages you send will go out once it’s ready.
      </div>
    </div>
  )
}

/** 标题栏的占位：与 HeaderLink 里的头像、名字同样的位置 */
function HeaderSkeleton() {
  return (
    <div className={HEADER_CENTER}>
      <Skeleton variant="avatar" className="size-10 shrink-0" />
      <div className="-mt-1 w-24 rounded-4xl glass px-3 py-1">
        <SkeletonText className="w-full text-xs/4" />
      </div>
    </div>
  )
}

/** 头像在上、名字在下，居中；头像压着名字胶囊的上沿。比两侧按钮低一截，名字长了也不与它们重叠 */
const HEADER_CENTER = 'relative flex max-w-full min-w-0 flex-col items-center *:first:z-10'

/** 标题栏中央：点进资料页或群组信息；画中画里只显示，不跳转 */
function HeaderLink(props: LinkProps & { children: ReactNode }) {
  if (inPip) return <div className={HEADER_CENTER}>{props.children}</div>
  return <Link {...props} className={cn(HEADER_CENTER, 'group/header rounded-3xl outline-none')} />
}

/** 头像下面的名字胶囊：群组后面跟着成员数，放不下时先截掉它。私聊只有名字，在线是头像上的绿点，最后上线时间在资料页 */
function HeaderName({ name, icon, detail }: { name: string; icon?: ReactNode; detail?: ReactNode }) {
  return (
    <div className="relative -mt-1 flex max-w-full min-w-0 items-center gap-1.5 rounded-4xl glass px-3 py-1 text-xs/4 transition-colors group-hover/header:bg-glass-hover group-focus-visible/header:ring-[3px] group-focus-visible/header:ring-ring/50">
      <h1 className="flex min-w-0 items-center gap-1 font-medium">
        {icon}
        <span className="truncate">{name}</span>
      </h1>
      {detail && <span className="min-w-0 shrink-[99] truncate text-muted-foreground">{detail}</span>}
    </div>
  )
}

/** 标题栏右侧：呼叫与更多菜单；画中画里换成其他会话的未读数 */
function ChatActions({ chatId, children }: { chatId: string; children?: ReactNode }) {
  if (inPip) return <OtherUnread chatId={chatId} />
  return (
    <>
      {children}
      <ChatMenu chatId={chatId} />
    </>
  )
}

/**
 * 标题栏最左边：手机上对话列表就是首页，像常见的聊天应用一样是返回箭头，带着其他会话的未读总数；桌面上收起、展开左栏。
 * 返回是后退一步（不新增历史，系统的返回手势不会又回到这个会话）；直接打开的换成首页
 */
function NavButton({ chatId = '' }: { chatId?: string }) {
  const { isMobile } = useSidebar()
  const router = useRouter()
  const canGoBack = useCanGoBack()
  const unread = useOtherUnread(chatId)
  if (!isMobile) return <SidebarTrigger variant="glass" size="icon-lg" />
  const props = {
    variant: 'glass',
    size: unread > 0 ? 'lg' : 'icon-lg',
    'aria-label': unread > 0 ? `Back to chats, ${unread} unread` : 'Back to chats',
  } as const
  const content = (
    <>
      <ChevronLeftIcon data-icon={unread > 0 ? 'inline-start' : undefined} className="size-5" />
      {unread > 0 && <span className="tabular-nums">{unread > 99 ? '99+' : unread}</span>}
    </>
  )
  if (canGoBack) {
    return (
      <Button {...props} onClick={() => router.history.back()}>
        {content}
      </Button>
    )
  }
  return (
    <Button {...props} nativeButton={false} render={<Link to="/" replace />}>
      {content}
    </Button>
  )
}

/**
 * 会话页的布局：消息占满整页，标题栏与底部的输入栏都浮在上面，没有整条底色，消息从它们下面滚过、到边缘淡出。
 * 底部的高度随内容变化，量出后写进页面根元素的 CSS 变量，消息列表据此让出位置；
 * 浮着的部分之间的空隙不拦截指针
 */
function ChatLayout({
  chatId,
  header,
  actions,
  footer,
  children,
}: {
  chatId: string
  header: ReactNode
  actions: ReactNode
  footer: ReactNode
  children: ReactNode
}) {
  const { isMobile } = useSidebar()
  const measureFooter = useCallback((el: HTMLDivElement) => {
    const root = el.parentElement!
    const update = () => root.style.setProperty(FOOTER_HEIGHT_VAR, `${el.offsetHeight}px`)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  return (
    <div className="relative flex h-(--app-height) flex-col">
      {children}
      <header className="pointer-events-none absolute inset-x-0 top-0 z-10 h-18">
        <div className="absolute inset-x-3 top-1 flex justify-center *:pointer-events-auto">{header}</div>
        {/* 两侧各占一半，让出中间的头像 */}
        <div className="absolute top-1 left-3 flex max-w-[calc(50%-2.25rem)] items-center gap-2 *:pointer-events-auto md:w-[calc(50%-2.25rem)]">
          {!inPip && <NavButton chatId={chatId} />}
          <PlayerSlot compact={isMobile} />
        </div>
        <div className="absolute top-1 right-3 flex items-center gap-2 *:pointer-events-auto">{actions}</div>
      </header>
      <div
        ref={measureFooter}
        className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex flex-col pb-(--safe-bottom) *:pointer-events-auto"
      >
        {footer}
      </div>
    </div>
  )
}

export function ChatNotFound() {
  return (
    <div className="flex h-(--app-height) flex-col">
      <header className="flex h-12 shrink-0 items-center gap-2 px-3">
        {!inPip && <NavButton />}
        <PlayerSlot />
      </header>
      <Empty>
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <MessageCircleOffIcon />
          </EmptyMedia>
          <EmptyTitle role="heading" aria-level={1}>
            Chat not found
          </EmptyTitle>
          <EmptyDescription>This chat doesn’t exist or you’re not a member.</EmptyDescription>
        </EmptyHeader>
        {!inPip && (
          <EmptyContent>
            <Button variant="outline" nativeButton={false} render={<Link to="/" />}>
              Back to chats
            </Button>
          </EmptyContent>
        )}
      </Empty>
    </div>
  )
}
