import { Suspense, lazy, useState } from 'react'
import { BellIcon, BellOffIcon, EllipsisIcon, PictureInPicture2Icon, SearchIcon, ShieldCheckIcon, Trash2Icon } from 'lucide-react'
import { parseSecretChatId } from 'shared/protocol'

import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { DeleteDialogAlert } from '@/features/groups/delete-dialog-button'
import { openPip, pipSupported } from '@/features/pip/pip'
import { SafetyCodeDialog } from '@/features/secret/safety-code'
import { topics } from '@/sync/bridge'
import { useLiveQuery } from '@/sync/live-query'
import { MUTE_OPTIONS, mutedSql, setMuted } from './dialog-state'

const ChatSearch = lazy(() => import('@/features/search/chat-search').then((m) => ({ default: m.ChatSearch })))

/**
 * 会话标题栏的更多菜单：会话内搜索（秘密聊天没有）、画中画、静音与取消静音；秘密聊天还有安全码与删除。
 * 还没有对话行（例如还没有消息的私聊）时只有搜索与画中画
 */
export function ChatMenu({ chatId }: { chatId: string }) {
  const rows = useLiveQuery<{ muted: number; kind: string; name: string | null }>(
    `SELECT ${mutedSql('d.muted_until')} AS muted, d.kind, coalesce(d.title, u.name) AS name
     FROM dialogs d LEFT JOIN people u ON u.id = d.peer_id WHERE d.chat_id = ?`,
    [chatId],
    [topics.dialogs, topics.users],
  )
  const [searching, setSearching] = useState(false)
  const [safetyCode, setSafetyCode] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const dialog = rows?.[0]
  const secret = parseSecretChatId(chatId) !== null
  const name = dialog?.name ?? 'them'
  // 秘密聊天没有搜索；浏览器也不支持画中画、又没有对话行时，菜单是空的
  if (!dialog && secret && !pipSupported) return null

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="glass" size="icon-lg" />}>
          <EllipsisIcon />
          <span className="sr-only">More</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {!secret && (
            <DropdownMenuItem onClick={() => setSearching(true)}>
              <SearchIcon />
              Search
            </DropdownMenuItem>
          )}
          {pipSupported && (
            <DropdownMenuItem onClick={() => void openPip(chatId)}>
              <PictureInPicture2Icon />
              Picture-in-picture
            </DropdownMenuItem>
          )}
          {secret && dialog && (
            <DropdownMenuItem onClick={() => setSafetyCode(true)}>
              <ShieldCheckIcon />
              Safety code
            </DropdownMenuItem>
          )}
          {!dialog ? null : dialog.muted === 1 ? (
            <DropdownMenuItem onClick={() => void setMuted(chatId, 0)}>
              <BellIcon />
              Unmute
            </DropdownMenuItem>
          ) : (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <BellOffIcon />
                Mute
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {MUTE_OPTIONS.map((option) => (
                  <DropdownMenuItem key={option.label} onClick={() => void setMuted(chatId, option.ms)}>
                    {option.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          )}
          {secret && dialog && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onClick={() => setConfirmDelete(true)}>
                <Trash2Icon />
                Delete chat
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {!secret && (
        <Suspense>
          <ChatSearch chatId={chatId} open={searching} onOpenChange={setSearching} />
        </Suspense>
      )}
      {secret && dialog && (
        <>
          <SafetyCodeDialog chatId={chatId} name={name} open={safetyCode} onOpenChange={setSafetyCode} />
          <DeleteDialogAlert chatId={chatId} title={name} secret open={confirmDelete} onOpenChange={setConfirmDelete} />
        </>
      )}
    </>
  )
}
