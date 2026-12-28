import { BellIcon, BellOffIcon } from 'lucide-react'

import { InfoAction } from '@/components/info-list'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { topics } from '@/sync/bridge'
import { useLiveQuery } from '@/sync/live-query'
import { MUTE_OPTIONS, mutedSql, setMuted } from './dialog-state'

/** 资料页与群组信息里的静音；还没有对话行（没发过消息的私聊）时不显示 */
export function MuteAction({ chatId }: { chatId: string }) {
  const muted = useLiveQuery<{ muted: number }>(
    `SELECT ${mutedSql('muted_until')} AS muted FROM dialogs WHERE chat_id = ?`,
    [chatId],
    [topics.dialogs],
  )?.[0]?.muted
  if (muted === undefined) return null
  if (muted === 1) {
    return (
      <InfoAction label="Unmute" onClick={() => void setMuted(chatId, 0)}>
        <BellIcon />
      </InfoAction>
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<InfoAction label="Mute" />}>
        <BellOffIcon />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="center">
        {MUTE_OPTIONS.map((option) => (
          <DropdownMenuItem key={option.label} onClick={() => void setMuted(chatId, option.ms)}>
            {option.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
