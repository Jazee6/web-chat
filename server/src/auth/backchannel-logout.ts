import { validateToken } from 'better-auth/oauth2'
import { Hono } from 'hono'
import * as v from 'valibot'
import { PROVIDER_ID } from './options'

const LOGOUT_EVENT = 'http://schemas.openid.net/event/backchannel-logout'

const Discovery = v.object({ issuer: v.string(), jwks_uri: v.string() })

/** 签名、iss、aud 与有效期之外的要求：必须是登出事件，不能是 ID Token（带 nonce），且指明了会话或用户 */
const LogoutClaims = v.pipe(
  v.object({
    iat: v.number(),
    exp: v.number(),
    sub: v.optional(v.string()),
    sid: v.optional(v.string()),
    nonce: v.optional(v.undefined()),
    events: v.object({ [LOGOUT_EVENT]: v.looseObject({}) }),
  }),
  v.check((claims) => Boolean(claims.sub || claims.sid)),
)

type LogoutClaims = v.InferOutput<typeof LogoutClaims>

async function verifyLogoutToken(token: string, env: Env): Promise<LogoutClaims | null> {
  const res = await fetch(env.OAUTH_DISCOVERY_URL)
  if (!res.ok) throw new Error(`discovery failed: ${res.status}`)
  const { issuer, jwks_uri } = v.parse(Discovery, await res.json())
  try {
    const { payload } = await validateToken(token, jwks_uri, { issuer, audience: env.OAUTH_CLIENT_ID })
    const claims = v.safeParse(LogoutClaims, payload)
    return claims.success ? claims.output : null
  } catch (e) {
    console.warn('logout token rejected', { error: String(e) })
    return null
  }
}

/** 被 IdP 结束的 session 的 token 前缀。cookie 里的 token 带签名，不可能是它，所以这样的 session 再也用不了 */
const ENDED = 'ended:'

/** IdP 重试通知时，多久之内作废的 session 还要再通知一次 UserDO */
const RETRY_WINDOW_MS = 24 * 60 * 60 * 1000
const NOTIFY_ATTEMPTS = 3

/**
 * 带 sid 时只结束那次 IdP 登录对应的设备，否则结束该用户的所有设备。
 * 后者只结束通知签发之前登录的：重放的通知不会把之后重新登录的设备踢掉，所以不必记录 jti。
 *
 * 不删除 session 的行，而是作废它：设备凭这一行得知自己是被 IdP 结束的，保留本机数据；
 * 被移除的设备没有这一行，要清空（见 06 § 会话与设备）
 */
async function endSessions(db: D1Database, { sub, sid, iat }: LogoutClaims) {
  const now = new Date()
  // 近期已经作废过的也算：上次可能在通知 UserDO 时失败，由 IdP 重试
  const where = [`(expiresAt > ? OR (token = '${ENDED}' || id AND expiresAt > ?))`]
  const params = [now.toISOString(), now.toISOString(), new Date(now.getTime() - RETRY_WINDOW_MS).toISOString()]
  if (sub) {
    where.push('userId IN (SELECT userId FROM account WHERE providerId = ? AND accountId = ?)')
    params.push(PROVIDER_ID, sub)
  }
  if (sid) {
    where.push('idpSessionId = ?')
    params.push(sid)
  } else {
    where.push('createdAt < ?')
    params.push(new Date((iat + 1) * 1000).toISOString())
  }
  const { results } = await db
    .prepare(`UPDATE session SET token = '${ENDED}' || id, expiresAt = min(expiresAt, ?) WHERE ${where.join(' AND ')} RETURNING id, userId`)
    .bind(...params)
    .all<{ id: string; userId: string }>()
  return results
}

/** 让 UserDO 断开这些设备，可重复；短暂的失败就地重试 */
async function notifyUser(env: Env, userId: string, deviceIds: string[]): Promise<boolean> {
  for (let attempt = 1; ; attempt++) {
    try {
      await env.USER.getByName(userId).onSessionsEnded(userId, deviceIds)
      return true
    } catch (e) {
      console.error('logout notify failed', { user_id: userId, attempt, error: String(e) })
      if (attempt === NOTIFY_ATTEMPTS) return false
      await scheduler.wait(attempt * 200)
    }
  }
}

/**
 * OIDC Back-Channel Logout 1.0：用户在 IdP 退出或失去访问权限时，由 IdP 的服务端调用。
 * 不经过 better-auth 的实例：初始化它的 CPU 开销大（见 06 § Worker CPU 风险）
 */
export const backchannelLogout = new Hono<{ Bindings: Env }>().post('/backchannel-logout', async (c) => {
  c.header('Cache-Control', 'no-store')
  const { logout_token: token } = await c.req.parseBody()
  const claims = typeof token === 'string' ? await verifyLogoutToken(token, c.env) : null
  if (!claims) return c.json({ error: 'invalid_request' }, 400)

  const devices = Map.groupBy(await endSessions(c.env.DIRECTORY, claims), (s) => s.userId)
  const notified = await Promise.all(
    [...devices].map(([userId, sessions]) =>
      notifyUser(
        c.env,
        userId,
        sessions.map((s) => s.id),
      ),
    ),
  )
  // session 已经作废，但设备的连接还在：让 IdP 重试
  if (notified.includes(false)) return c.json({ error: 'server_error' }, 500)
  return c.body(null, 204)
})

/**
 * 设备的 session 失效之后来问：是不是被 IdP 结束的。这时已经没有 cookie，凭 device_id 查询：
 * 它不可猜测，只有本人与秘密聊天的对方知道，回答也只有是或不是
 */
backchannelLogout.get('/ended-by-idp/:deviceId', async (c) => {
  c.header('Cache-Control', 'no-store')
  const id = c.req.param('deviceId')
  const row = await c.env.DIRECTORY.prepare('SELECT 1 FROM session WHERE id = ? AND token = ?')
    .bind(id, ENDED + id)
    .first()
  return c.json({ ended: row !== null })
})
