import { createMiddleware } from 'hono/factory'
import { requestIdentity } from './auth'

/** 校验同源 Origin + better-auth cookie 缓存身份，并将 userId 写入上下文（供 /api/media 与 /api/link-preview 共用） */
export const sameOriginAuth = createMiddleware<{ Bindings: Env; Variables: { userId: string } }>(async (c, next) => {
  if (c.req.header('Origin') !== new URL(c.env.BETTER_AUTH_URL).origin) return c.text('forbidden', 403)
  const identity = await requestIdentity(c.req.raw.headers)
  if (!identity) return c.text('unauthorized', 401)
  c.set('userId', identity.userId)
  await next()
})
