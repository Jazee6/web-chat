import { SELF } from 'cloudflare:test'
import { CALL_GRACE_MS, newGroupChatId, newSecretChatId, privateChatId, randomToken, type Message, type Update } from 'shared/protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WRITE_LIMIT } from '../src/rate-limit'
import { STUN_ONLY, fetchIceServers } from '../src/calls'
import { deleteR2Keys } from '../src/media'
import { isPushService, pickPush } from '../src/push/notify'
import { Sfu, SfuError, unpackSdp } from '../src/sfu'
import { connect, createSession, createUser, eventually, inChat, inUser, login, randomId, userWrites } from './helpers'

const ORIGIN = 'http://localhost:5173'
const b64 = (s: string) => btoa(s)
const kp = (tag: string) => ({ ref: crypto.randomUUID().replace(/-/g, '').slice(0, 22), data: b64(`kp-${tag}`) })

async function pack(text: string): Promise<string> {
  const buf = await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()
  return btoa(String.fromCharCode(...new Uint8Array(buf)))
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('calls.ts: fetchIceServers 单元测试', () => {
  it('未配置 TURN 返回 STUN_ONLY；成功时过滤 53 端口；异常与非 JSON 回退 null', async () => {
    expect(await fetchIceServers({})).toEqual(STUN_ONLY)

    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    fetchSpy.mockResolvedValueOnce(
      Response.json({
        iceServers: [
          {
            urls: [
              'stun:stun.cloudflare.com:3478',
              'turn:turn.cloudflare.com:53?transport=udp',
              'turns:turn.cloudflare.com:443?transport=tcp',
            ],
          },
          { urls: 'turn:only53.example.com:53' },
        ],
      }),
    )
    const okServers = await fetchIceServers({ TURN_KEY_ID: 'k', TURN_KEY_API_TOKEN: 't' })
    expect(okServers).toEqual([{ urls: ['stun:stun.cloudflare.com:3478', 'turns:turn.cloudflare.com:443?transport=tcp'] }])

    fetchSpy.mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
    expect(await fetchIceServers({ TURN_KEY_ID: 'k', TURN_KEY_API_TOKEN: 't' })).toBeNull()

    fetchSpy.mockResolvedValueOnce(new Response('not-json', { status: 200 }))
    expect(await fetchIceServers({ TURN_KEY_ID: 'k', TURN_KEY_API_TOKEN: 't' })).toBeNull()

    fetchSpy.mockRejectedValueOnce(new Error('network'))
    expect(await fetchIceServers({ TURN_KEY_ID: 'k', TURN_KEY_API_TOKEN: 't' })).toBeNull()
  })
})

describe('sfu.ts: Sfu 客户端与 unpackSdp 单元测试', () => {
  it('未配置抛出 SfuError；closeAll 忽略 410 并按 64 路分批关闭；unpackSdp 拦截 >256KB 解压炸弹', async () => {
    const unconfigured = new Sfu({})
    await expect(unconfigured.newSession()).rejects.toBeInstanceOf(SfuError)

    const sfu = new Sfu({ SFU_KEY_ID: 'app', SFU_KEY_API_TOKEN: 'tok' })
    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    // 410 忽略
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ errorCode: 'gone' }), { status: 410 }))
    await expect(sfu.closeAll('sess-410')).resolves.toBeUndefined()

    // 70 路 active track 分两批（64 + 6）关闭
    const tracks = Array.from({ length: 70 }, (_, i) => ({ mid: String(i), status: 'active' }))
    fetchSpy.mockResolvedValueOnce(Response.json({ tracks }))
    fetchSpy.mockResolvedValueOnce(Response.json({}))
    fetchSpy.mockResolvedValueOnce(Response.json({}))
    await sfu.closeAll('sess-70')
    expect(fetchSpy).toHaveBeenCalledTimes(4)

    // unpackSdp 正常解压与 256KB 限制
    const packed = await pack('v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n')
    expect(await unpackSdp(packed)).toBe('v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\n')
    expect(await unpackSdp('!!!not-base64!!!')).toBeNull()
    const bomb = await pack('A'.repeat(300 * 1024))
    expect(await unpackSdp(bomb)).toBeNull()
  })
})

describe('P1-1 & P1-6: R2 1,000 键分片删除与文件保留名隔离', () => {
  it('deleteR2Keys 超过 1,000 个键时分批调用 bucket.delete', async () => {
    const batches: number[] = []
    const fakeBucket = {
      delete: async (keys: string[]) => {
        batches.push(keys.length)
      },
    } as unknown as R2Bucket
    const keys = Array.from({ length: 2350 }, (_, i) => `m/u/k/${i}`)
    await deleteR2Keys(fakeBucket, keys)
    expect(batches).toEqual([1000, 1000, 350])
  })

  it('上传普通文件命名为 sticker.webp 时自动加 file- 前缀，无法伪装成贴纸添加', async () => {
    const a = await createUser()
    const { cookie } = await login(a.id)
    const res = await SELF.fetch(`${ORIGIN}/api/media/upload`, {
      method: 'POST',
      headers: { Origin: ORIGIN, Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ media: [{ type: 'file', name: 'sticker.webp', mime: 'text/html', size: 100 }] }),
    })
    expect(res.status).toBe(200)
    const data = (await res.json()) as { media: { main: { key: string } }[] }
    const key = data.media[0]!.main.key
    expect(key.endsWith('/file-sticker.webp')).toBe(true)

    const ca = await connect(a.id)
    expect(await ca.call('stickers.add', { from: 'upload', key, w: 128, h: 128, size: 100, thumbhash: b64('t') })).toEqual({
      ok: false,
      e: 'bad_request',
    })
  })
})

describe('P1-2 & P1-3: 通话与群组通话状态机修复', () => {
  it('一对一通话双方先后断线、先断的一方重连后，后断一方的超时仍保留并在 Alarm 结束通话', async () => {
    const a = await createUser()
    const b = await createUser()
    const ca = await connect(a.id)
    const cb = await connect(b.id)
    const chatId = privateChatId(a.id, b.id)
    const callId = randomToken()

    expect((await ca.call('calls.start', { chat_id: chatId, call_id: callId })).ok).toBe(true)
    expect((await cb.call('calls.accept', { chat_id: chatId, call_id: callId })).ok).toBe(true)

    // a 先断线，b 随后也断线，然后 a 重连认领
    await inChat(chatId, (o) => o.deviceGone(chatId, a.id, ca.deviceId, callId))
    await inChat(chatId, (o) => o.deviceGone(chatId, b.id, cb.deviceId, callId))
    const claimed = await ca.call('calls.current', {})
    expect(claimed.ok && claimed.r.call?.state).toBe('active')

    // b 仍断线：ChatDO 里仍应有 deadline，不会无限挂起
    const hasDeadline = await inChat(chatId, (o) => {
      const row = o.sql.one<{ value: string }>("SELECT value FROM info WHERE key = 'call'")
      const state = row
        ? (JSON.parse(row.value) as { deadline: number | null; caller_lost_at: number | null; callee_lost_at: number | null })
        : null
      return state
    })
    expect(hasDeadline?.caller_lost_at).toBeNull()
    expect(typeof hasDeadline?.callee_lost_at).toBe('number')
    expect(typeof hasDeadline?.deadline).toBe('number')
  })

  it('群组通话并发 publish + pull 只创建一个 SFU session；最后一人退群结束通话仍记入最近通话', async () => {
    const a = await createUser()
    const b = await createUser()
    const ca = await connect(a.id)
    const cb = await connect(b.id)
    const chatId = newGroupChatId()
    expect((await ca.call('chats.create', { chat_id: chatId, random_id: randomId(), title: 'G', user_ids: [b.id] })).ok).toBe(true)
    await eventually(() =>
      expect(cb.updates.some((u) => u.k === 'user' && u.ev.type === 'dialog' && u.ev.dialog.chat_id === chatId)).toBe(true),
    )

    let createdSessions = 0
    await inChat(chatId, (o) => {
      o.sfu = {
        configured: true,
        newSession: async () => {
          createdSessions++
          await new Promise((r) => setTimeout(r, 20))
          return `sess-${createdSessions}`
        },
        publish: async () => ({ type: 'answer', sdp: 'v=0 answer' }),
        pull: async () => ({ offer: { type: 'offer', sdp: 'v=0 offer' }, mids: ['m1'] }),
        closeAll: async () => {},
      } as unknown as Sfu
    })

    const callId = randomToken()
    expect((await ca.call('group_calls.join', { chat_id: chatId, call_id: callId })).ok).toBe(true)
    expect((await cb.call('group_calls.join', { chat_id: chatId, call_id: callId })).ok).toBe(true)

    // a 先发布一路 mic，使 b 同时 publish + pull 时 pull 能找到远端轨
    const sdp = await pack('v=0 offer')
    expect((await ca.call('group_calls.publish', { chat_id: chatId, call_id: callId, sdp, tracks: [{ mid: '0', slot: 'mic' }] })).ok).toBe(
      true,
    )
    expect(createdSessions).toBe(1)

    // b 同时并发 publish 和 pull：只应为 b 创建 1 个 SFU session（总数 2，而非 3）
    const [pubRes, pullRes] = await Promise.all([
      cb.call('group_calls.publish', { chat_id: chatId, call_id: callId, sdp, tracks: [{ mid: '0', slot: 'mic' }] }),
      cb.call('group_calls.pull', { chat_id: chatId, call_id: callId, tracks: [{ user_id: a.id, slot: 'mic' }] }),
    ])
    expect(pubRes.ok).toBe(true)
    expect(pullRes.ok).toBe(true)
    expect(createdSessions).toBe(2)

    // a 先离开，b 直接退群结束通话：b 也应收到最近通话记录
    expect((await ca.call('group_calls.leave', { chat_id: chatId, call_id: callId })).ok).toBe(true)
    expect((await cb.call('chats.leave', { chat_id: chatId, random_id: randomId() })).ok).toBe(true)
    await eventually(async () => {
      const hasLog = await inUser(b.id, (o) => o.sql.one('SELECT 1 AS x FROM calls WHERE call_id = ?', callId) !== undefined)
      expect(hasLog).toBe(true)
    })
  })
})

describe('P1-4, P1-9 & P2-1: 未读保护、静音/加密推送与零写入优化', () => {
  it('后台 secret_devices 提交不会清空未读消息；秘密聊天禁止保存草稿', async () => {
    const a = await createUser()
    const b = await createUser()
    const a1 = await connect(a.id, await createSession(a.id))
    const b1 = await connect(b.id, await createSession(b.id))
    await a1.call('secrets.publish', { replace: false, key_packages: [kp('a1')], last_resort: kp('a1-l') })
    await b1.call('secrets.publish', { replace: false, key_packages: [kp('b1')], last_resort: kp('b1-l') })
    await a1.call('contacts.set', { user_id: b.id, alias: null })

    const chatId = newSecretChatId(a.id, b.id)
    expect(
      (
        await a1.call('secrets.create', {
          chat_id: chatId,
          random_id: randomId(),
          welcome: b64('w'),
          adds: [{ user_id: b.id, device_id: b1.deviceId }],
        })
      ).ok,
    ).toBe(true)
    await eventually(() =>
      expect(b1.updates.some((u) => u.k === 'user' && u.ev.type === 'dialog' && u.ev.dialog.chat_id === chatId)).toBe(true),
    )

    // 秘密聊天禁止设草稿
    expect(await a1.call('dialogs.update', { chat_id: chatId, draft: { text: 'secret', reply_to: null } })).toEqual({
      ok: false,
      e: 'bad_request',
    })

    // b 发一条消息，a 未读（此时 a 的 last_read_seq = 1, top_seq = 2）
    expect((await b1.call('secrets.send', { chat_id: chatId, random_id: randomId(), epoch: 1, cipher: b64('hi') })).ok).toBe(true)
    await eventually(() =>
      expect(
        a1.updates.flatMap((u) => (u.k === 'user' && u.ev.type === 'dialog' && u.ev.dialog.chat_id === chatId ? [u.ev.dialog] : [])).at(-1),
      ).toMatchObject({ top_seq: 2, last_read_seq: 1 }),
    )

    // b 上线一台新设备 b2，a1 自动提交 secrets.commit 产生 secret_devices（seq=3）
    const b2 = await connect(b.id, await createSession(b.id))
    await b2.call('secrets.publish', { replace: false, key_packages: [kp('b2')], last_resort: kp('b2-l') })
    await eventually(async () => {
      const st = await a1.call('secrets.state', { chat_id: chatId })
      expect(st.ok && st.r.devices[b.id]).toContain(b2.deviceId)
    })
    expect(
      await a1.call('secrets.commit', {
        chat_id: chatId,
        epoch: 2,
        commit: b64('c2'),
        welcome: b64('w2'),
        adds: [{ user_id: b.id, device_id: b2.deviceId }],
        removes: [],
      }),
    ).toEqual({ ok: true, r: null })

    await eventually(() => {
      const dlg = a1.updates
        .flatMap((u: Update) => (u.k === 'user' && u.ev.type === 'dialog' && u.ev.dialog.chat_id === chatId ? [u.ev.dialog] : []))
        .at(-1)
      expect(dlg).toMatchObject({ top_seq: 3, last_read_seq: 1 })
    })
  })

  it('isPushService 拒绝非默认端口与 userinfo；pickPush 不对秘密聊天编辑发静默推送', () => {
    expect(isPushService('https://fcm.googleapis.com/fcm/send/abc')).toBe(true)
    expect(isPushService('https://fcm.googleapis.com:8443/fcm/send/abc')).toBe(false)
    expect(isPushService('https://user@fcm.googleapis.com/fcm/send/abc')).toBe(false)
    expect(isPushService('not-a-url')).toBe(false)

    const editedCipher: Message = {
      chat_id: 's:a:b:' + 'x'.repeat(22),
      seq: 2,
      pts: 3,
      sender_id: 'b',
      date: 1000,
      kind: 'cipher',
      cipher: 'abc',
      edit_date: 2000,
    }
    expect(
      pickPush(
        [{ type: 'update_message', message: editedCipher }],
        { top_seq: 2, last_read_seq: 1, chat_pts: 3 },
        { chat_pts: 2, top_seq: 2 },
        'a',
        true,
      ),
    ).toBeNull()
  })

  it('后台重连后断开最后一条 WS 不重复写 last_seen（0 行写入）', async () => {
    const a = await createUser()
    const ca = await connect(a.id)
    // 第一次前台上线后断开，写入 last_seen 与 devices
    await ca.call('presence.update', { visible: true, viewing: [] })
    ca.close()
    await eventually(async () =>
      expect(await inUser(a.id, (o) => o.sql.one("SELECT value FROM meta WHERE key = 'last_seen'")?.value)).toBeGreaterThan(0),
    )
    // 后台重连（从未 visible=true）后断开，不应再写 last_seen 或 devices
    const bg = await connect(a.id, ca.deviceId)
    const before = await userWrites(a.id)
    bg.close()
    await eventually(async () => expect(await inUser(a.id, (_o, state) => state.getWebSockets().length)).toBe(0))
    expect(await userWrites(a.id)).toBe(before)
  })
})

describe('限流与重放、旧通话状态、并发通话标记', () => {
  type Limited = { limiter: { take(key: string, capacity: number, refill: number, cost?: number): boolean } }

  it('ChatDO 的写入桶用完时，确认丢了的重放仍返回原来的消息，新消息才被限流', async () => {
    const a = await createUser()
    const b = await createUser()
    const ca = await connect(a.id)
    const chatId = privateChatId(a.id, b.id)
    const rid = randomId()
    const sent = await ca.call('messages.send', { chat_id: chatId, random_id: rid, text: 'hi' })
    expect(sent.ok).toBe(true)

    // 用光这个 ChatDO 里 a 的写入桶
    await inChat(chatId, (o) => {
      const { limiter } = o as unknown as Limited
      while (limiter.take(`write:${a.id}`, WRITE_LIMIT.capacity, WRITE_LIMIT.refill)) {}
    })
    const replay = await ca.call('messages.send', { chat_id: chatId, random_id: rid, text: 'hi' })
    expect(replay).toEqual(sent)
    expect(await ca.call('messages.send', { chat_id: chatId, random_id: randomId(), text: 'again' })).toEqual({
      ok: false,
      e: 'rate_limited',
    })
  })

  it('部署前的通话状态只有 lost_at：另一方随后断线时保留原来的断线时间，截止时间不后移', async () => {
    const a = await createUser()
    const b = await createUser()
    const ca = await connect(a.id)
    const cb = await connect(b.id)
    const chatId = privateChatId(a.id, b.id)
    const callId = randomToken()
    expect((await ca.call('calls.start', { chat_id: chatId, call_id: callId })).ok).toBe(true)
    expect((await cb.call('calls.accept', { chat_id: chatId, call_id: callId })).ok).toBe(true)

    // 还原成旧格式：主叫方在部署前断线
    const t0 = Date.now() - 1000
    await inChat(chatId, (o) => {
      const self = o as unknown as { call: Record<string, unknown> }
      const { caller_lost_at: _a, callee_lost_at: _b, ...legacy } = self.call
      self.call = { ...legacy, lost_at: t0, deadline: t0 + CALL_GRACE_MS }
    })
    await inChat(chatId, (o) => o.deviceGone(chatId, b.id, cb.deviceId, callId))
    const state = await inChat(chatId, (o) => (o as unknown as { call: Record<string, unknown> }).call)
    expect(state).toMatchObject({ caller_lost_at: t0, lost_at: t0, deadline: t0 + CALL_GRACE_MS })
    expect(typeof state.callee_lost_at).toBe('number')
  })

  it('同一会话的通话请求并发时，第一个结束不会清掉还在进行的另一个', async () => {
    const a = await createUser()
    const pending = await inUser(a.id, (o) => {
      const self = o as unknown as { holdCall(c: string): void; releaseCall(c: string): void; callPending: string | null }
      self.holdCall('x')
      self.holdCall('x')
      self.releaseCall('x')
      const during = self.callPending
      self.releaseCall('y')
      self.releaseCall('x')
      return [during, self.callPending]
    })
    expect(pending).toEqual(['x', null])
  })
})
