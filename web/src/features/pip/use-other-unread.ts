import { mutedSql } from '@/features/dialogs/dialog-state'
import { topics } from '@/sync/bridge'
import { useLiveQuery } from '@/sync/live-query'

/** 不计静音的对话，与角标一致 */
const OTHER_UNREAD_SQL = `SELECT coalesce(sum(max(top_seq - last_read_seq, 0)), 0) AS n FROM dialogs
  WHERE chat_id != ? AND NOT ${mutedSql('muted_until')}`

/** 除 chatId 外其他会话的未读总数：手机上的返回按钮、画中画的头部 */
export function useOtherUnread(chatId: string) {
  return useLiveQuery<{ n: number }>(OTHER_UNREAD_SQL, [chatId], [topics.dialogs])?.[0]?.n ?? 0
}
