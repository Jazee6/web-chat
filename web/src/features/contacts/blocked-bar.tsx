import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { toast } from '@/components/ui/toast'
import { opErrorMessage } from '@/features/groups/errors'
import { fadeInOutMotion } from '@/lib/presence'
import { call } from '@/sync/client'

/** 私聊里我拉黑了对方：代替输入框，要先解除拉黑才能发消息 */
export function BlockedBar({ userId, name }: { userId: string; name: string | null }) {
  const [pending, setPending] = useState(false)

  const unblock = async () => {
    setPending(true)
    try {
      await call('unblock', { userId })
    } catch (e) {
      toast.add({ type: 'error', title: "Couldn't unblock this person", description: opErrorMessage(e, 'Try again.') })
    } finally {
      setPending(false)
    }
  }

  return (
    <div ref={fadeInOutMotion} className="mx-auto w-full max-w-3xl px-3 pt-2 pb-3">
      <div className="flex min-h-12 items-center justify-between gap-3 rounded-4xl glass py-1.5 ps-4 pe-2">
        <span className="text-sm">You blocked {name ?? 'this person'}.</span>
        <Button variant="outline" size="sm" disabled={pending} onClick={() => void unblock()}>
          {pending && <Spinner data-icon="inline-start" />}
          Unblock
        </Button>
      </div>
    </div>
  )
}
