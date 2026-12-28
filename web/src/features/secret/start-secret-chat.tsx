import { useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { LockIcon } from 'lucide-react'
import { newSecretChatId } from 'shared/protocol'

import { InfoAction } from '@/components/info-list'
import { Spinner } from '@/components/ui/spinner'
import { toast } from '@/components/ui/toast'
import { useMe } from '@/features/auth/me'
import { opErrorMessage } from '@/features/groups/errors'
import { randomId } from '@/sync/logic'
import { call } from '@/sync/client'
import { useSecretChatWith } from './queries'

const LABEL = 'Secret chat'

/** 资料页上的操作：已经有秘密聊天时打开它，否则开始一个（只对联系人显示） */
export function SecretChatAction({ userId }: { userId: string }) {
  const me = useMe()
  const navigate = useNavigate()
  const existing = useSecretChatWith(userId)
  const [pending, setPending] = useState(false)

  if (existing === undefined) return null
  if (existing) {
    return (
      <InfoAction label={LABEL} nativeButton={false} render={<Link to="/c/$chatId" params={{ chatId: existing }} />}>
        <LockIcon />
      </InfoAction>
    )
  }

  const start = async () => {
    setPending(true)
    try {
      const chatId = await call('startSecretChat', { userId, chatId: newSecretChatId(me.id, userId), randomId: randomId() })
      await navigate({ to: '/c/$chatId', params: { chatId } })
    } catch (e) {
      toast.add({ type: 'error', title: "Couldn't start a secret chat", description: opErrorMessage(e, 'Try again.') })
    } finally {
      setPending(false)
    }
  }

  return (
    <InfoAction label={LABEL} disabled={pending} onClick={() => void start()}>
      {pending ? <Spinner /> : <LockIcon />}
    </InfoAction>
  )
}
