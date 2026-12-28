import { env, SELF } from 'cloudflare:test'
import { newGroupChatId, newSecretChatId, privateChatId, sentKey, type Photo } from 'shared/protocol'
import { describe, expect, it } from 'vitest'
import { checkTarget } from '../src/link-preview'
import { RateLimiter, isolateLimiter } from '../src/rate-limit'
import { hasSchema } from '../src/sql'
import { chatWrites, connect, createSession, createUser, eventually, inChat, inUser, login, randomId, stored } from './helpers'

const { TEST_STATIC_HEADERS } = env as unknown as { TEST_STATIC_HEADERS: string }
const PREFIX = 'test/'
const ORIGIN = 'http://localhost:5173'
const b64 = (s: string) => btoa(s)
const kp = (tag: string) => ({ ref: crypto.randomUUID().replace(/-/g, '').slice(0, 22), data: b64(`kp-${tag}`) })

describe('P0-1: sendObjects 媒体归属与防删除绕过', () => {
  it('携带旧消息 p/ 键发送失败时，绝不删除已发送的 m/ 对象；也不能借旧对象发新消息，仅允许同 random_id 重放', async () => {
    const a = await createUser()
    const b = await createUser()
    const c = await createUser()
    const ca = await connect(a.id)
    const chatAB = privateChatId(a.id, b.id)
    const chatAC = privateChatId(a.id, c.id)

    const pendingKey = `${PREFIX}p/${a.id}/${'a'.repeat(22)}/photo.webp`
    const previewKey = `${PREFIX}p/${a.id}/${'a'.repeat(22)}/preview.webp`
    const media: Photo[] = [{ type: 'photo', key: pendingKey, preview_key: previewKey, w: 100, h: 100, size: 10, thumbhash: b64('th') }]
    await stored(media)

    const rid = randomId()
    const first = await ca.call('messages.sendMedia', { chat_id: chatAB, random_id: rid, media })
    expect(first.ok).toBe(true)
    await eventually(async () => expect(await env.MEDIA.head(pendingKey)).toBeNull())
    expect(await env.MEDIA.head(sentKey(pendingKey))).not.toBeNull()

    // 攻击 1：拿旧 p/ 键发到一个必败的请求（不存在的群），不得删掉已发送的 m/ 对象
    const bad = await ca.call('messages.sendMedia', { chat_id: newGroupChatId(), random_id: randomId(), media })
    expect(bad).toEqual({ ok: false, e: 'media_expired' })
    expect(await env.MEDIA.head(sentKey(pendingKey))).not.toBeNull()
    expect(await env.MEDIA.head(sentKey(previewKey))).not.toBeNull()

    // 攻击 2：拿旧 p/ 键用新的 random_id 发往另一会话，拒绝共享对象
    const cross = await ca.call('messages.sendMedia', { chat_id: chatAC, random_id: randomId(), media })
    expect(cross).toEqual({ ok: false, e: 'media_expired' })
    expect(await env.MEDIA.head(sentKey(pendingKey))).not.toBeNull()

    // 正常幂等重放：同一会话、同一 random_id 仍返回第一次的结果
    const replay = await ca.call('messages.sendMedia', { chat_id: chatAB, random_id: rid, media })
    expect(replay).toEqual(first)
    expect(await env.MEDIA.head(sentKey(pendingKey))).not.toBeNull()
  })
})

describe('P0-2 & P1-5: 秘密聊天鉴权、单实例门禁与防自删锁死', () => {
  it('secrets.claim 拒绝伪造会话、非组内设备与拉黑状态，不消耗对方一次性 KeyPackage', async () => {
    const a = await createUser()
    const b = await createUser()
    const a1 = await connect(a.id, await createSession(a.id))
    const b1 = await connect(b.id, await createSession(b.id))
    await b1.call('secrets.publish', { replace: false, key_packages: [kp('1')], last_resort: kp('last') })

    // 伪造不存在的秘密聊天 ID
    const fake = await a1.call('secrets.claim', {
      chat_id: newSecretChatId(a.id, b.id),
      devices: [{ user_id: b.id, device_id: b1.deviceId }],
    })
    expect(fake).toEqual({ ok: false, e: 'not_found' })
    // b 的一次性 KeyPackage 完好无损
    expect(await b1.call('secrets.keys', {})).toEqual({ ok: true, r: { count: 1, last_resort: true, device_id: b1.deviceId } })

    // 正常建立秘密聊天后，未入组的新设备也不能 claim
    await a1.call('contacts.set', { user_id: b.id, alias: null })
    await a1.call('secrets.publish', { replace: false, key_packages: [kp('a1')], last_resort: kp('a1-last') })
    const prep = await a1.call('secrets.prepare', { user_id: b.id })
    expect(prep.ok).toBe(true)
    const chatId = newSecretChatId(a.id, b.id)
    const created = await a1.call('secrets.create', {
      chat_id: chatId,
      random_id: randomId(),
      welcome: b64('w'),
      adds: [{ user_id: b.id, device_id: b1.deviceId }],
    })
    expect(created.ok).toBe(true)

    const a2 = await connect(a.id, await createSession(a.id))
    expect(await a2.call('secrets.claim', { chat_id: chatId, devices: [{ user_id: b.id, device_id: b1.deviceId }] })).toEqual({
      ok: false,
      e: 'forbidden',
    })

    // 禁止把全部叶子清空导致锁死
    expect(
      await a1.call('secrets.commit', { chat_id: chatId, epoch: 2, commit: b64('c'), adds: [], removes: [a1.deviceId, b1.deviceId] }),
    ).toEqual({ ok: false, e: 'bad_request' })

    // 拉黑后不能再 claim
    await a1.call('users.block', { user_id: b.id })
    expect(await a1.call('secrets.claim', { chat_id: chatId, devices: [{ user_id: b.id, device_id: b1.deviceId }] })).toEqual({
      ok: false,
      e: 'blocked',
    })
  })

  it('双方并发创建秘密聊天由 p:min:max 门禁互斥，仅允许一个成功，删掉后可重新创建', async () => {
    const a = await createUser()
    const b = await createUser()
    const a1 = await connect(a.id, await createSession(a.id))
    const b1 = await connect(b.id, await createSession(b.id))
    await a1.call('contacts.set', { user_id: b.id, alias: null })
    await b1.call('contacts.set', { user_id: a.id, alias: null })
    await a1.call('secrets.publish', { replace: false, key_packages: [kp('a')], last_resort: kp('al') })
    await b1.call('secrets.publish', { replace: false, key_packages: [kp('b')], last_resort: kp('bl') })

    const chat1 = newSecretChatId(a.id, b.id)
    const chat2 = newSecretChatId(a.id, b.id)
    const [r1, r2] = await Promise.all([
      a1.call('secrets.create', {
        chat_id: chat1,
        random_id: randomId(),
        welcome: b64('w1'),
        adds: [{ user_id: b.id, device_id: b1.deviceId }],
      }),
      b1.call('secrets.create', {
        chat_id: chat2,
        random_id: randomId(),
        welcome: b64('w2'),
        adds: [{ user_id: a.id, device_id: a1.deviceId }],
      }),
    ])
    const winners = [...(r1.ok ? [{ client: a1, chatId: chat1 }] : []), ...(r2.ok ? [{ client: b1, chatId: chat2 }] : [])]
    expect(winners).toHaveLength(1)

    // 删除后槽位释放，可以重新创建
    expect(await winners[0]!.client.call('dialogs.delete', { chat_id: winners[0]!.chatId })).toEqual({ ok: true, r: null })
    const chat3 = newSecretChatId(a.id, b.id)
    const r3 = await a1.call('secrets.create', {
      chat_id: chat3,
      random_id: randomId(),
      welcome: b64('w3'),
      adds: [{ user_id: b.id, device_id: b1.deviceId }],
    })
    expect(r3.ok).toBe(true)
  })
})

describe('P0-3: 懒迁移防建空 DO 与限流器', () => {
  it('探测陌生群组 / 邀请链接不初始化 ChatDO 表结构，0 写入', async () => {
    const a = await createUser()
    const ca = await connect(a.id)
    const fakeGroup = newGroupChatId()

    expect(await ca.call('chats.get', { chat_id: fakeGroup })).toEqual({ ok: false, e: 'not_found' })
    expect(await ca.call('chats.checkInvite', { code: `${fakeGroup}.${'A'.repeat(22)}` })).toEqual({ ok: false, e: 'not_found' })
    expect(await chatWrites(fakeGroup)).toBe(0)
    expect(await inChat(fakeGroup, (_o, state) => hasSchema(state.storage))).toBe(false)
  })

  it('RateLimiter 令牌桶精确限流并随时间补充；WS lookup 与 HTTP /api/media/upload 超限返回 rate_limited / 429', async () => {
    const rl = new RateLimiter(4)
    expect(rl.take('k', 2, 1, 1, 1000)).toBe(true)
    expect(rl.take('k', 2, 1, 1, 1000)).toBe(true)
    expect(rl.take('k', 2, 1, 1, 1000)).toBe(false)
    expect(rl.take('k', 2, 1, 1, 2000)).toBe(true)

    const a = await createUser()
    const ca = await connect(a.id)
    let limited = false
    for (let i = 0; i < 25; i++) {
      const res = await ca.call('users.resolve', { email: `missing-${i}@example.com` })
      if (!res.ok && res.e === 'rate_limited') {
        limited = true
        break
      }
    }
    expect(limited).toBe(true)

    isolateLimiter.clear()
    const { cookie } = await login(a.id)
    let got429 = false
    for (let i = 0; i < 35; i++) {
      const res = await SELF.fetch(`${ORIGIN}/api/media/upload`, {
        method: 'POST',
        headers: { Origin: ORIGIN, Cookie: cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify({ media: [{ type: 'file', name: 'a.txt', mime: 'text/plain', size: 1 }] }),
      })
      if (res.status === 429) {
        got429 = true
        break
      }
    }
    expect(got429).toBe(true)
    isolateLimiter.clear()
  })
})

describe('P0-4: UserDO 跨 await 并发竞态修复', () => {
  it('users.block 期间并发修改备注名不会被旧快照覆盖', async () => {
    const a = await createUser()
    const b = await createUser()
    const ca = await connect(a.id)
    await ca.call('contacts.set', { user_id: b.id, alias: 'Old' })

    const [r1, r2] = await Promise.all([
      ca.call('users.block', { user_id: b.id }),
      ca.call('contacts.set', { user_id: b.id, alias: 'New' }),
    ])
    expect(r1).toEqual({ ok: true, r: null })
    expect(r2).toEqual({ ok: true, r: null })
    const row = await inUser(a.id, (o) =>
      o.sql.one<{ contact: number; alias: string | null; blocked: number }>(
        'SELECT contact, alias, blocked FROM relations WHERE user_id = ?',
        b.id,
      ),
    )
    expect(row).toEqual({ contact: 1, alias: 'New', blocked: 1 })
  })
})

describe('P0-5: 安全响应头与 link-preview MEDIA_ORIGIN 拦截', () => {
  it('页面与接口响应统一携带安全头，且 checkTarget 拦截独立 MEDIA_ORIGIN', async () => {
    const res = await SELF.fetch(`${ORIGIN}/.well-known/nope`)
    expect(res.status).toBe(404)
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin')
    expect(res.headers.get('Cross-Origin-Opener-Policy')).toBe('same-origin')
    expect(res.headers.get('Permissions-Policy')).toContain('camera=(self)')
    // 画中画小窗里是同源 iframe，秘密聊天的媒体从 blob: 地址取回后复制与下载
    const csp = res.headers.get('Content-Security-Policy')!
    expect(csp).toContain("frame-ancestors 'self'")
    expect(csp).toMatch(/connect-src [^;]*blob:/)

    expect(checkTarget('https://r2.example.org/m/x/photo.webp', ['chat.example.com', 'r2.example.org'])).toBeNull()
    expect(checkTarget('https://public-site.org/page', ['chat.example.com', 'r2.example.org'])).not.toBeNull()
  })

  it('静态资源的 _headers 与 Worker 在生产环境（https）发的安全头一致', async () => {
    const res = await SELF.fetch('https://localhost/.well-known/nope')
    const lines = TEST_STATIC_HEADERS.split('\n').filter((l) => l.startsWith('  '))
    expect(lines.length).toBeGreaterThan(0)
    for (const line of lines) {
      const [, name, value] = /^ {2}([^:]+): (.*)$/.exec(line)!
      expect(res.headers.get(name!), name).toBe(value)
    }
  })
})
