import { env, SELF } from 'cloudflare:test'
import { CLOSE_REVOKED } from 'shared/protocol'
import { describe, expect, it } from 'vitest'
import { connect, createUser, login, uid } from './helpers'

const { TEST_IDP_PRIVATE_JWK } = env as unknown as { TEST_IDP_PRIVATE_JWK: JsonWebKey }
const EVENTS = { 'http://schemas.openid.net/event/backchannel-logout': {} }

const base64url = (data: string | ArrayBuffer) =>
  btoa(typeof data === 'string' ? data : String.fromCharCode(...new Uint8Array(data)))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '')

async function sign(claims: Record<string, unknown>) {
  const now = Math.floor(Date.now() / 1000)
  const payload = { iss: 'https://idp.invalid', aud: 'web-chat', iat: now, exp: now + 120, jti: uid(), events: EVENTS, ...claims }
  const input = `${base64url(JSON.stringify({ alg: 'EdDSA', kid: 'test', typ: 'logout+jwt' }))}.${base64url(JSON.stringify(payload))}`
  const key = await crypto.subtle.importKey('jwk', TEST_IDP_PRIVATE_JWK, 'Ed25519', false, ['sign'])
  return `${input}.${base64url(await crypto.subtle.sign('Ed25519', key, new TextEncoder().encode(input)))}`
}

/** IdP 的服务端发来，没有 Origin 与 cookie */
const notify = (token?: string) =>
  SELF.fetch('http://localhost:5173/api/auth/backchannel-logout', {
    method: 'POST',
    body: new URLSearchParams(token === undefined ? {} : { logout_token: token }),
  })

/** 像 IdP 回调那样登录：先更新 account 里的 ID Token，再创建 session */
async function signIn(user: { id: string }, sub: string, sid: string) {
  const idToken = `${base64url('{"alg":"EdDSA"}')}.${base64url(JSON.stringify({ sub, sid }))}.`
  const now = new Date().toISOString()
  await env.DIRECTORY.batch([
    env.DIRECTORY.prepare("DELETE FROM account WHERE userId = ? AND providerId = 'idp'").bind(user.id),
    env.DIRECTORY.prepare(
      "INSERT INTO account (id, accountId, providerId, userId, idToken, createdAt, updatedAt) VALUES (?, ?, 'idp', ?, ?, ?, ?)",
    ).bind(uid(), sub, user.id, idToken, now, now),
  ])
  return (await login(user.id)).session.id
}

const sessionIds = async (userId: string) =>
  (
    await env.DIRECTORY.prepare('SELECT id FROM session WHERE userId = ? AND expiresAt > ?')
      .bind(userId, new Date().toISOString())
      .all<{ id: string }>()
  ).results.map((r) => r.id)

/** 设备的 session 失效后来问原因 */
const endedByIdp = async (deviceId: string) =>
  (await (await SELF.fetch(`http://localhost:5173/api/auth/ended-by-idp/${deviceId}`)).json<{ ended: boolean }>()).ended

describe('IdP 通知退出', () => {
  it('经 IdP 登录时记下 sid，之后按它找到设备', async () => {
    const origin = 'http://localhost:5173'
    const sub = uid()
    const sid = uid()
    const started = await SELF.fetch(`${origin}/api/auth/sign-in/social`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ provider: 'idp', callbackURL: '/' }),
    })
    const { url } = await started.json<{ url: string }>()
    const authorize = new URL(url).searchParams
    const code = JSON.stringify({ nonce: authorize.get('nonce') ?? undefined, sub, sid, email: `${sub}@example.com` })
    const callback = new URL(`${origin}/api/auth/callback/idp`)
    callback.search = new URLSearchParams({ code, state: authorize.get('state')! }).toString()
    const cookie = started.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ')
    const finished = await SELF.fetch(callback, { headers: { Cookie: cookie }, redirect: 'manual' })
    expect(finished.headers.get('Location')).toBe('/')

    const session = await env.DIRECTORY.prepare('SELECT idpSessionId FROM session WHERE idpSessionId = ?').bind(sid).first()
    expect(session).toEqual({ idpSessionId: sid })
    expect((await notify(await sign({ sub, sid }))).status).toBe(204)
    const now = new Date().toISOString()
    expect(await env.DIRECTORY.prepare('SELECT 1 FROM session WHERE idpSessionId = ? AND expiresAt > ?').bind(sid, now).first()).toBeNull()
    // 原来的 cookie 不能再用
    const cookies = finished.headers.getSetCookie().map((c) => c.split(';')[0]!)
    const token = cookies.find((c) => c.startsWith('better-auth.session_token='))!
    const res = await SELF.fetch(`${origin}/api/auth/get-session`, { headers: { Cookie: token } })
    expect(await res.json()).toBeNull()
  })

  it('设备能分清是被 IdP 结束的还是被移除的', async () => {
    const user = await createUser()
    const sub = uid()
    const [ended, removed, current] = [await signIn(user, sub, 'x'), await signIn(user, sub, 'y'), await signIn(user, sub, 'z')]
    const connection = await connect(user.id, current)
    await notify(await sign({ sub, sid: 'x' }))
    await connection.call('devices.revoke', { device_id: removed })
    expect(await Promise.all([ended, removed, current, uid()].map(endedByIdp))).toEqual([true, false, false, false])
    // 被 IdP 结束的不再列为设备；之后移除所有其他设备时，它也算被移除
    const list = await connection.call('devices.list', {})
    expect(list.ok && list.r.devices.map((d) => d.id)).toEqual([current])
    await connection.call('devices.revokeOthers', {})
    expect(await endedByIdp(ended)).toBe(false)
  })

  it('带 sid：只结束那次登录对应的设备，断开它的连接', async () => {
    const user = await createUser()
    const sub = uid()
    const laptop = await signIn(user, sub, 'sid-laptop')
    const phone = await signIn(user, sub, 'sid-phone')
    const connection = await connect(user.id, phone)

    const res = await notify(await sign({ sub, sid: 'sid-phone' }))
    expect(res.status).toBe(204)
    expect((await connection.closed).code).toBe(CLOSE_REVOKED)
    expect(await sessionIds(user.id)).toEqual([laptop])
    // 重放没有影响
    expect((await notify(await sign({ sub, sid: 'sid-phone' }))).status).toBe(204)
    expect(await sessionIds(user.id)).toEqual([laptop])
  })

  it('上次作废了 session 却没通知到 UserDO：IdP 重试时补上，断开还连着的设备', async () => {
    const user = await createUser()
    const sub = uid()
    const phone = await signIn(user, sub, 'sid-retry')
    const connection = await connect(user.id, phone)
    const ended = new Date().toISOString()
    await env.DIRECTORY.prepare("UPDATE session SET token = 'ended:' || id, expiresAt = ? WHERE id = ?").bind(ended, phone).run()
    expect((await notify(await sign({ sub, sid: 'sid-retry' }))).status).toBe(204)
    expect((await connection.closed).code).toBe(CLOSE_REVOKED)
    // 作废的时间不变，过了一天就不再通知
    expect(await env.DIRECTORY.prepare('SELECT expiresAt FROM session WHERE id = ?').bind(phone).first('expiresAt')).toBe(ended)
  })

  it('没有 sid：结束该用户的所有设备，不影响别人', async () => {
    const [user, other] = [await createUser(), await createUser()]
    const [sub, otherSub] = [uid(), uid()]
    await signIn(user, sub, 'a')
    await signIn(user, sub, 'b')
    const theirs = await signIn(other, otherSub, 'c')

    expect((await notify(await sign({ sub }))).status).toBe(204)
    expect(await sessionIds(user.id)).toEqual([])
    expect(await sessionIds(other.id)).toEqual([theirs])
  })

  it('没有 sid：重放的通知不影响签发之后登录的设备', async () => {
    const user = await createUser()
    const sub = uid()
    const device = await signIn(user, sub, 'later')
    const token = await sign({ sub, iat: Math.floor(Date.now() / 1000) - 60 })
    expect((await notify(token)).status).toBe(204)
    expect(await sessionIds(user.id)).toEqual([device])
  })

  it('sid 属于另一个用户时不结束任何设备', async () => {
    const user = await createUser()
    const device = await signIn(user, uid(), 'mine')
    expect((await notify(await sign({ sub: uid(), sid: 'mine' }))).status).toBe(204)
    expect(await sessionIds(user.id)).toEqual([device])
  })

  it('拒绝不合格的令牌', async () => {
    const user = await createUser()
    const sub = uid()
    const device = await signIn(user, sub, 'kept')
    const valid = await sign({ sub })
    const now = Math.floor(Date.now() / 1000)
    const rejected: Record<string, string | undefined> = {
      missing: undefined,
      garbage: 'not-a-token',
      signature: `${valid.slice(0, valid.lastIndexOf('.'))}.${base64url('x'.repeat(64))}`,
      audience: await sign({ sub, aud: 'another-app' }),
      issuer: await sign({ sub, iss: 'https://evil.invalid' }),
      expired: await sign({ sub, iat: now - 300, exp: now - 180 }),
      'no expiry': await sign({ sub, exp: undefined }),
      'ID Token': await sign({ sub, events: undefined }),
      nonce: await sign({ sub, nonce: 'n' }),
      'no target': await sign({}),
    }
    for (const [reason, token] of Object.entries(rejected)) {
      expect({ reason, status: (await notify(token)).status }).toEqual({ reason, status: 400 })
    }
    expect(await sessionIds(user.id)).toEqual([device])
  })
})
