import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { returnToApp } from './pip'
import { useOtherUnread } from './use-other-unread'

/** 画中画头部：其他会话的未读总数，点击回到主窗口；没有未读时不显示 */
export function OtherUnread({ chatId }: { chatId: string }) {
  const n = useOtherUnread(chatId)
  if (n === 0) return null
  return (
    <Button variant="glass" size="lg" aria-label={`${n} unread elsewhere`} onClick={returnToApp}>
      <Badge>{n}</Badge>
      elsewhere
    </Button>
  )
}
