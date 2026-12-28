import { PhoneIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { Person } from '@/features/contacts/queries'
import { useCallAction } from './use-call-actions'

/** 私聊标题栏的呼叫按钮 */
export function CallButton({ chatId, peerId, person }: { chatId: string; peerId: string; person: Person | undefined }) {
  const action = useCallAction(chatId, peerId, person)
  return (
    <Tooltip>
      <TooltipTrigger render={<Button variant="glass" size="icon-lg" {...action} />}>
        <PhoneIcon />
        <span className="sr-only">Call</span>
      </TooltipTrigger>
      <TooltipContent>Call</TooltipContent>
    </Tooltip>
  )
}
