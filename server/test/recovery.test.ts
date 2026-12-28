import { env, runDurableObjectAlarm } from 'cloudflare:test'
import {
  newGroupChatId,
  newSecretChatId,
  privateChatId,
  randomToken,
  type PushPayload,
  type PushSubscriptionKeys,
  type SecretDevice,
} from 'shared/protocol'
import { describe, expect, it } from 'vitest'
import type { ChatDO } from '../src/chat-do'
import type { UserDO } from '../src/user-do'
import { connect, createSession, createUser, eventually, inChat, inUser, randomId } from './helpers'

type AnyCall = { call: { lost_at: number | null; accepted_at: number | null } | null }
type Participants = { groupCall: { participants: Record<string, { device_id: string; session_id: string | null; tracks: object }> } | null }
const callOf = (chatId: string) => inChat(chatId, (o) => (o as unknown as AnyCall).call)
const meta = (userId: string, key: string) =>
  inUser(userId, (o) => o.sql.one<{ value: string }>('SELECT value FROM meta WHERE key = ?', key)?.value ?? null)

/** 让 UserDO 对 ChatDO 的某个方法的下一次调用失败 */
const failOnce = (userId: string, method: keyof ChatDO) =>
  inUser(userId, (o) => {
    const self = o as unknown as { chat: (chatId: string) => object }
    const original = self.chat.bind(o)
    self.chat = (chatId) =>
      new Proxy(original(chatId), {
        get: (stub, key) => {
          if (key !== method) return (...args: unknown[]) => (stub as Record<string, (...a: unknown[]) => unknown>)[key as string]!(...args)
          return () => {
            self.chat = original
            return Promise.reject(new Error('overloaded'))
          }
        },
      })
  })

/** 把等着重发的通知改成立即到期，触发 Alarm */
async function retryNow(userId: string, key: string) {
  await inUser(userId, async (o, state) => {
    o.sql.run("UPDATE meta SET value = json_set(value, '$.at', 0) WHERE key = ?", key)
    await state.storage.setAlarm(Date.now() + 60_000)
  })
  await runDurableObjectAlarm(env.USER.getByName(userId))
}

async function pair() {
  const a = await createUser()
  const b = await createUser()
  const chatId = privateChatId(a.id, b.id)
  const ca = await connect(a.id)
  await ca.call('messages.send', { chat_id: chatId, random_id: randomId(), text: 'hi' })
  return { a, b, chatId, ca }
}

async function active() {
  const p = await pair()
  const cb = await connect(p.b.id)
  const callId = randomToken()
  expect((await p.ca.call('calls.start', { chat_id: p.chatId, call_id: callId })).ok).toBe(true)
  expect((await cb.call('calls.accept', { chat_id: p.chatId, call_id: callId })).ok).toBe(true)
  return { ...p, cb, callId }
}

describe('通话所在的设备断开', () => {
  it('呼叫还没记下时设备就断开了：记下后立即补报，不留下忙线', async () => {
    const { a, chatId } = await pair()
    await inUser(a.id, async (o) => {
      const { handlers } = o as unknown as { handlers: Record<string, (me: unknown, p: unknown) => Promise<unknown>> }
      await handlers['calls.start']!({ user_id: a.id, device_id: 'already-gone' }, { chat_id: chatId, call_id: randomToken() })
    })
    await eventually(async () => expect(await callOf(chatId)).toBeNull())
    await eventually(async () => expect(await meta(a.id, 'call')).toBeNull())
  })

  it('通知 ChatDO 失败时由 Alarm 重发', async () => {
    const { a, chatId, ca } = await active()
    await failOnce(a.id, 'deviceGone')
    ca.close()
    await eventually(async () => expect(await meta(a.id, 'retry_gone')).not.toBeNull())
    expect((await callOf(chatId))?.lost_at).toBeNull()
    await retryNow(a.id, 'retry_gone')
    expect((await callOf(chatId))?.lost_at).not.toBeNull()
    expect(await meta(a.id, 'retry_gone')).toBeNull()
  })

  it('重发之前设备已经连回来：不再通知', async () => {
    const { a, chatId, ca, callId } = await active()
    await failOnce(a.id, 'deviceGone')
    ca.close()
    await eventually(async () => expect(await meta(a.id, 'retry_gone')).not.toBeNull())
    const back = await connect(a.id, ca.deviceId)
    expect(await back.call('calls.current', {})).toMatchObject({ ok: true, r: { call: { call_id: callId } } })
    await retryNow(a.id, 'retry_gone')
    expect((await callOf(chatId))?.lost_at).toBeNull()
    expect(await meta(a.id, 'retry_gone')).toBeNull()
  })
})

describe('不在通话里的设备', () => {
  it('接通之后，别的设备迟到的拒绝不会挂断通话', async () => {
    const { b, chatId, callId, cb } = await active()
    const phone = await connect(b.id)
    expect(await phone.call('calls.end', { chat_id: chatId, call_id: callId })).toEqual({ ok: true, r: null })
    expect((await callOf(chatId))?.accepted_at).not.toBeNull()
    expect(JSON.parse((await meta(b.id, 'call'))!)).toMatchObject({ device_id: cb.deviceId })
    expect(await cb.call('calls.end', { chat_id: chatId, call_id: callId })).toEqual({ ok: true, r: null })
    expect(await callOf(chatId)).toBeNull()
  })

  it('群组通话转到另一台设备之后，原来那台的离开不算数', async () => {
    const { a, chatId, callId, ca } = await groupCall()
    const phone = await connect(a.id)
    expect((await phone.call('group_calls.join', { chat_id: chatId, call_id: callId })).ok).toBe(true)
    expect(await ca.call('group_calls.leave', { chat_id: chatId, call_id: callId })).toEqual({ ok: true, r: null })
    const participants = await inChat(chatId, (o) => (o as unknown as Participants).groupCall?.participants)
    expect(participants?.[a.id]?.device_id).toBe(phone.deviceId)
    expect(JSON.parse((await meta(a.id, 'call'))!)).toMatchObject({ device_id: phone.deviceId })
  })
})

async function pack(text: string): Promise<string> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('deflate-raw'))
  return btoa(String.fromCharCode(...new Uint8Array(await new Response(stream).arrayBuffer())))
}

async function groupCall() {
  const a = await createUser()
  const b = await createUser()
  const ca = await connect(a.id)
  const chatId = newGroupChatId()
  await ca.call('chats.create', { chat_id: chatId, random_id: randomId(), title: 'Team', user_ids: [b.id] })
  const closed: string[] = []
  const sfu = {
    sessions: 0,
    failClose: 0,
    closed,
    held: null as Promise<void> | null,
    async newSession() {
      return `s${++this.sessions}`
    },
    async publish() {
      await this.held
      return { type: 'answer', sdp: 'answer' }
    },
    async closeAll(session: string) {
      if (this.failClose-- > 0) throw new Error('sfu down')
      closed.push(session)
    },
  }
  await inChat(chatId, (o) => {
    o.sfu = sfu as never
  })
  const callId = randomToken()
  expect((await ca.call('group_calls.join', { chat_id: chatId, call_id: callId })).ok).toBe(true)
  const publish = async () =>
    ca.call('group_calls.publish', { chat_id: chatId, call_id: callId, sdp: await pack('offer'), tracks: [{ mid: '0', slot: 'mic' }] })
  return { a, b, ca, chatId, callId, sfu, publish }
}

describe('群组通话的 SFU session', () => {
  it('发布还没完成就重新加入：旧的那次作废，新的一次用新的 session', async () => {
    const { a, ca, chatId, callId, sfu, publish } = await groupCall()
    let release = () => {}
    sfu.held = new Promise((resolve) => (release = resolve))
    const stale = publish()
    await eventually(() => expect(sfu.sessions).toBe(1))
    expect((await ca.call('group_calls.join', { chat_id: chatId, call_id: callId })).ok).toBe(true)
    sfu.held = null
    expect((await publish()).ok).toBe(true)
    release()
    expect(await stale).toEqual({ ok: false, e: 'call_ended' })
    const me = await inChat(chatId, (o) => (o as unknown as Participants).groupCall!.participants[a.id]!)
    expect(me.session_id).toBe('s2')
    await eventually(() => expect(sfu.closed).toEqual(['s1']))
  })

  it('离开时关闭 session 失败：稍后再关一次', async () => {
    const { ca, chatId, callId, sfu, publish } = await groupCall()
    expect((await publish()).ok).toBe(true)
    sfu.failClose = 1
    await ca.call('group_calls.leave', { chat_id: chatId, call_id: callId })
    expect(sfu.closed).toEqual([])
    await eventually(() => expect(sfu.closed).toEqual(['s1']), 3000)
  })
})

describe('秘密聊天的槽位', () => {
  it('占着槽位的那个没建成：一分钟内不能抢，之后由新的接管', async () => {
    const { a, b, chatId } = await pair()
    const claim = (id: string) => inChat(chatId, (o) => o.claimSecretSlot(chatId, a.id, id))
    const [failed, next] = [newSecretChatId(a.id, b.id), newSecretChatId(a.id, b.id)]
    expect(await claim(failed)).toEqual({ ok: true, r: null })
    expect(await claim(next)).toEqual({ ok: false, e: 'bad_request' })
    await inChat(chatId, (o) => {
      ;(o as unknown as { secretSlotAt: number }).secretSlotAt -= 61_000
    })
    expect(await claim(next)).toEqual({ ok: true, r: null })
    expect(await claim(next)).toEqual({ ok: true, r: null })
    expect(await claim(failed)).toEqual({ ok: false, e: 'bad_request' })
  })

  it('还活跃的不能抢；设备变化没通知到秘密聊天时由 Alarm 重发', async () => {
    const a = await createUser()
    const b = await createUser()
    const device = async (userId: string) => {
      const c = await connect(userId, await createSession(userId))
      const kp = () => ({ ref: randomToken(), data: btoa('kp') })
      await c.call('secrets.publish', { replace: false, key_packages: [kp()], last_resort: kp() })
      return c
    }
    const [a1, a2] = [await device(a.id), await device(a.id)]
    await device(b.id)
    await a1.call('contacts.set', { user_id: b.id, alias: null })
    const prepared = await a1.call('secrets.prepare', { user_id: b.id })
    if (!prepared.ok) throw new Error(prepared.e)
    const adds: SecretDevice[] = prepared.r.key_packages.map(({ user_id, device_id }) => ({ user_id, device_id }))
    const chatId = newSecretChatId(a.id, b.id)
    expect((await a1.call('secrets.create', { chat_id: chatId, random_id: randomId(), welcome: btoa('w'), adds })).ok).toBe(true)

    const pairId = privateChatId(a.id, b.id)
    const stolen = await inChat(pairId, (o) => {
      ;(o as unknown as { secretSlotAt: number }).secretSlotAt = 0
      return o.claimSecretSlot(pairId, a.id, newSecretChatId(a.id, b.id))
    })
    expect(stolen).toEqual({ ok: false, e: 'bad_request' })

    const devices = () => inChat(chatId, (o) => (o as unknown as { devices: Map<string, string[]> }).devices.get(a.id))
    expect(await devices()).toContain(a2.deviceId)
    await failOnce(a.id, 'setSecretDevices')
    expect((await a1.call('devices.revoke', { device_id: a2.deviceId })).ok).toBe(true)
    await eventually(async () => expect(await meta(a.id, 'retry_announce')).not.toBeNull())
    expect(await devices()).toContain(a2.deviceId)
    await retryNow(a.id, 'retry_announce')
    expect(await devices()).toEqual([a1.deviceId])
    expect(await meta(a.id, 'retry_announce')).toBeNull()
  })
})

describe('推送', () => {
  const subscription = (name: string): PushSubscriptionKeys => ({
    endpoint: `https://fcm.googleapis.com/fcm/send/${name}`,
    p256dh: `B${'A'.repeat(86)}`,
    auth: 'A'.repeat(22),
  })
  const subscribed = async (userId: string) => {
    const client = await connect(userId, await createSession(userId))
    expect((await client.call('push.set', { subscription: subscription(client.deviceId) })).ok).toBe(true)
    return client
  }
  const pushes = async (userId: string, send?: (o: UserDO) => number) => {
    const sent: { to: string; payload: PushPayload }[] = []
    await inUser(userId, (o) => {
      o.sendPush = async (s, payload) => {
        sent.push({ to: s.endpoint, payload })
        return send?.(o) ?? 201
      }
    })
    return sent
  }

  it('在前台的另一台设备上接听：手机上的来电通知被静默替换，前台那台不推', async () => {
    const { b, chatId, ca } = await pair()
    const phone = await subscribed(b.id)
    const laptop = await subscribed(b.id)
    const sent = await pushes(b.id)
    const callId = randomToken()
    await ca.call('calls.start', { chat_id: chatId, call_id: callId })
    await eventually(() => expect(sent.filter((s) => s.payload.ring)).toHaveLength(2))
    await laptop.call('presence.update', { visible: true, viewing: [] })
    expect((await laptop.call('calls.accept', { chat_id: chatId, call_id: callId })).ok).toBe(true)
    await laptop.call('calls.end', { chat_id: chatId, call_id: callId })
    await eventually(() => expect(sent).toHaveLength(3))
    expect(sent[2]).toMatchObject({ to: subscription(phone.deviceId).endpoint, payload: { silent: true } })
  })

  it('推送期间设备换了新的订阅：旧订阅失效时不误删新的', async () => {
    const { b, ca, chatId } = await pair()
    const phone = await subscribed(b.id)
    const fresh = JSON.stringify(subscription('fresh'))
    const sent = await pushes(b.id, (o) => {
      o.sql.run('UPDATE devices SET push = ? WHERE id = ?', fresh, phone.deviceId)
      return 410
    })
    await ca.call('messages.send', { chat_id: chatId, random_id: randomId(), text: 'hi' })
    await eventually(() => expect(sent).toHaveLength(1))
    const push = await inUser(b.id, (o) => o.sql.one<{ push: string }>('SELECT push FROM devices WHERE id = ?', phone.deviceId)?.push)
    expect(push).toBe(fresh)
  })
})

describe('最后上线时间', () => {
  it('后台的设备还连着时，前台的设备断开后按它断开的时刻算', async () => {
    const a = await createUser()
    const b = await createUser()
    const cb = await connect(b.id)
    await connect(a.id)
    const front = await connect(a.id)
    await front.call('presence.update', { visible: true, viewing: [] })
    const before = Date.now()
    front.close()
    await eventually(async () => {
      const r = await cb.call('presence.update', { visible: true, viewing: [privateChatId(a.id, b.id)] })
      expect(r.ok && r.r.peers[0]?.presence).toMatchObject({ status: 'offline' })
    })
    const r = await cb.call('presence.update', { visible: true, viewing: [privateChatId(a.id, b.id)] })
    const presence = r.ok ? r.r.peers[0]!.presence : null
    expect(presence?.status === 'offline' && presence.last_seen).toBeGreaterThanOrEqual(before)
  })
})
