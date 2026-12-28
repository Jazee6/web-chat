import { useState } from 'react'
import { MessageCircleIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Spinner } from '@/components/ui/spinner'
import { signIn } from './session'

/** 展示登录错误（例如 IdP 拒绝授权）；没有错误时 /login 直接跳转到 IdP（app/routes.tsx） */
export function LoginPage({ error }: { error: string | undefined }) {
  const [redirecting, setRedirecting] = useState(false)

  return (
    <Empty className="min-h-svh">
      <EmptyHeader role="alert">
        <EmptyMedia variant="icon">
          <MessageCircleIcon />
        </EmptyMedia>
        <EmptyTitle role="heading" aria-level={1}>
          Couldn’t sign you in
        </EmptyTitle>
        <EmptyDescription>
          {error ? `The sign-in service returned: ${error}.` : 'Something went wrong while signing in.'} Try again, or contact your
          administrator if this keeps happening.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button
          size="lg"
          disabled={redirecting}
          onClick={() => {
            setRedirecting(true)
            signIn().catch(() => setRedirecting(false))
          }}
        >
          {redirecting && <Spinner data-icon="inline-start" />}
          Try again
        </Button>
      </EmptyContent>
    </Empty>
  )
}
