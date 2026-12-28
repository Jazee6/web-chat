// Secrets 的编排（加入、追上提交、替别的设备提交、重新加入、解开消息），对着内存里模拟的服务端跑。
// 服务端的真实行为见 server/test/secret.test.ts
import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
import { describe, expect, test, vi } from 'vitest'
import { newSecretChatId, type ClaimedKeyPackage, type Message, type SecretCommit, type SecretDevice } from 'shared/protocol'

import { OfflineError, type Connection } from '../connection'
import { Store, migrate } from '../store'
import { header, type SecretPayload } from './format'
import { Secrets } from './secrets'

// 不可导出的包装密钥在 IndexedDB 里，测试环境没有：前面加一个字节表示用的是哪把，换了的与真实的 AES-GCM 一样抛 OperationError
void vi.mock('./wrap', () => ({
  wrap: async (b: Uint8Array) => Uint8Array.of(1, ...b),
  unwrap: async (b: Uint8Array) => {
    if (b[0] !== 1) throw new DOMException('wrong key', 'OperationError')
    return b.slice(1)
  },
}))

const sqlite3 = await sqlite3InitModule()

type Kp = { ref: string; data: string; last: boolean }

/** 模拟服务端：KeyPackage、组里的设备与提交，规则与 ChatDO / UserDO 相同 */
class FakeServer {
  keys = new Map<string, { user: string; kps: Kp[] }>()
  epoch = 0
  leaves: SecretDevice[] = []
  resets: string[] = []
  commits: (SecretCommit & { welcomeFor: string[] })[] = []
  messages: Message[] = []
  resetCalls = 0

  private claim(device: string): ClaimedKeyPackage | null {
    const d = this.keys.get(device)
    if (!d) return null
    const i = d.kps.findIndex((k) => !k.last)
    const kp = i >= 0 ? d.kps.splice(i, 1)[0]! : d.kps.find((k) => k.last)
    return kp ? { user_id: d.user, device_id: device, key_package: kp.data } : null
  }

  private devicesOf(user: string) {
    return [...this.keys].filter(([, d]) => d.user === user).map(([id]) => id)
  }

  handle(user: string, device: string, m: string, p: Record<string, any>): unknown {
    switch (m) {
      case 'secrets.keys': {
        const kps = this.keys.get(device)?.kps ?? []
        return { count: kps.filter((k) => !k.last).length, last_resort: kps.some((k) => k.last), device_id: device }
      }
      case 'secrets.publish': {
        const d = this.keys.get(device) ?? { user, kps: [] }
        if (p.replace) d.kps = []
        if (p.last_resort) d.kps = d.kps.filter((k) => !k.last)
        d.kps.push(...p.key_packages.map((k: Kp) => ({ ...k, last: false })))
        if (p.last_resort) d.kps.push({ ...p.last_resort, last: true })
        this.keys.set(device, d)
        return null
      }
      case 'secrets.prepare':
        return {
          key_packages: [...this.devicesOf(p.user_id), ...this.devicesOf(user).filter((id) => id !== device)]
            .map((id) => this.claim(id))
            .filter((k) => k !== null),
        }
      case 'secrets.create':
        this.epoch = 1
        this.leaves = [{ user_id: user, device_id: device }, ...p.adds]
        this.commits.push({
          epoch: 1,
          sender_id: user,
          device_id: device,
          date: 0,
          commit: null,
          welcome: p.welcome,
          adds: p.adds,
          removes: [],
          welcomeFor: p.adds.map((a: SecretDevice) => a.device_id),
        })
        return { seq: 1, pts: 1, date: 0 }
      case 'secrets.state':
        if (this.epoch === 0) throw new Error('not_found')
        return {
          epoch: this.epoch,
          leaves: this.leaves,
          devices: Object.fromEntries(['alice', 'bob'].map((u) => [u, this.devicesOf(u)])),
          resets: this.resets,
        }
      case 'secrets.claim':
        return { key_packages: p.devices.map((d: SecretDevice) => this.claim(d.device_id)).filter((k: unknown) => k !== null) }
      case 'secrets.commit':
        if (p.epoch !== this.epoch + 1) throw new Error('stale_epoch')
        this.epoch = p.epoch
        this.leaves = [...this.leaves.filter((l) => !p.removes.includes(l.device_id)), ...p.adds]
        this.resets = this.resets.filter((id) => !p.adds.some((a: SecretDevice) => a.device_id === id))
        this.commits.push({
          epoch: p.epoch,
          sender_id: user,
          device_id: device,
          date: 0,
          commit: p.commit,
          welcome: p.welcome,
          adds: p.adds,
          removes: p.removes,
          welcomeFor: p.adds.map((a: SecretDevice) => a.device_id),
        })
        return null
      case 'secrets.commits':
        return {
          commits: this.commits
            .filter((c) => c.epoch > p.after)
            .map(({ welcomeFor, welcome, ...c }) => ({ ...c, ...(welcomeFor.includes(device) && welcome ? { welcome } : {}) })),
        }
      case 'secrets.reset':
        this.resetCalls++
        if (!this.resets.includes(device)) this.resets.push(device)
        return null
      default:
        throw new Error(`unexpected ${m}`)
    }
  }
}

/** 一台设备：自己的本地库与 Secrets，经模拟的连接访问服务端 */
function device(server: FakeServer, user: string, deviceId: string, db = new sqlite3.oo1.DB(':memory:')) {
  migrate(db)
  const store = new Store(db, user, () => {})
  /** 让下一次请求断线：before 为没送到，after 为服务端处理完了、确认丢了 */
  const drop: Record<string, 'before' | 'after' | undefined> = {}
  const requests: string[] = []
  const conn = {
    online: true,
    request: async (m: string, p: Record<string, any>) => {
      requests.push(m)
      const fault = drop[m]
      drop[m] = undefined
      if (fault) {
        if (fault === 'after') server.handle(user, deviceId, m, p)
        throw new OfflineError()
      }
      try {
        return { ok: true, r: server.handle(user, deviceId, m, p) }
      } catch (e) {
        return { ok: false, e: (e as Error).message }
      }
    },
  } as unknown as Connection
  const ready: string[] = []
  const secrets = new Secrets(store, conn, user, { onReady: (id) => ready.push(id), onReplies: () => {}, onLoadFailed: () => {} })
  return { user, deviceId, db, store, secrets, drop, requests, ready, epoch: () => store.secretGroup(CHAT)?.epoch ?? null }
}

const CHAT = newSecretChatId('alice', 'bob')

/** 发一条消息：加密后放进模拟服务端，再推给每台设备 */
async function send(server: FakeServer, from: ReturnType<typeof device>, text: string, to: ReturnType<typeof device>[]) {
  const random_id = server.messages.length + 100
  const { cipher } = await from.secrets.encrypt(CHAT, { t: 'text', text, random_id }, { kind: 'message' })
  const seq = server.messages.length + 1
  const m: Message = { chat_id: CHAT, seq, pts: seq, sender_id: from.user, date: seq, kind: 'cipher', cipher }
  server.messages.push(m)
  for (const d of to) {
    d.store.tx(() => d.store.putMessages(CHAT, [m]))
    d.secrets.unseal()
  }
  return seq
}

const shown = (d: ReturnType<typeof device>, seq: number) =>
  d.store.query('SELECT kind, text FROM messages WHERE chat_id = ? AND seq = ?', [CHAT, seq])[0]

/** 把一段加密的内容（不一定合格）作为新消息推给设备 */
async function push(server: FakeServer, from: ReturnType<typeof device>, plaintext: unknown, to: ReturnType<typeof device>) {
  const { cipher } = await from.secrets.encrypt(CHAT, plaintext as SecretPayload, { kind: 'message' })
  const seq = server.messages.length + 1
  const m: Message = { chat_id: CHAT, seq, pts: seq, sender_id: from.user, date: seq, kind: 'cipher', cipher }
  server.messages.push(m)
  to.store.tx(() => to.store.putMessages(CHAT, [m]))
  to.secrets.unseal()
  return seq
}

/** alice 与 bob 各一台设备，已经在同一个秘密聊天里 */
async function pair() {
  const server = new FakeServer()
  const a1 = device(server, 'alice', 'a1')
  const b1 = device(server, 'bob', 'b1')
  await Promise.all([a1.secrets.onOpen(), b1.secrets.onOpen()])
  await a1.secrets.start('bob', CHAT, 1)
  await b1.secrets.reconcile(CHAT)
  return { server, a1, b1 }
}

describe('Secrets', () => {
  test('start, join, add a device, and rejoin after losing local state', async () => {
    const server = new FakeServer()
    const a1 = device(server, 'alice', 'a1')
    const b1 = device(server, 'bob', 'b1')
    await Promise.all([a1.secrets.onOpen(), b1.secrets.onOpen()])

    // alice 开始秘密聊天，bob 凭 Welcome 加入
    await a1.secrets.start('bob', CHAT, 1)
    await b1.secrets.reconcile(CHAT)
    expect([a1.epoch(), b1.epoch()]).toEqual([1, 1])
    // 创建者自己收到新对话行时的检查不会把自己当成丢了状态的设备
    await a1.secrets.reconcile(CHAT)
    expect(server.resets).toEqual([])
    expect(server.epoch).toBe(1)

    const first = await send(server, a1, 'hello', [a1, b1])
    await vi.waitFor(() => expect(shown(b1, first)).toEqual({ kind: 'text', text: 'hello' }))
    await vi.waitFor(() => expect(shown(a1, first)).toEqual({ kind: 'text', text: 'hello' }))

    // alice 的第二台设备上线：bob 替它提交加入，alice 的第一台追上，第二台凭 Welcome 加入
    const a2 = device(server, 'alice', 'a2')
    await a2.secrets.onOpen()
    await b1.secrets.reconcile(CHAT)
    await a1.secrets.refresh(CHAT)
    await a2.secrets.reconcile(CHAT)
    expect([a1.epoch(), b1.epoch(), a2.epoch()]).toEqual([2, 2, 2])
    const codes = await Promise.all([a1, b1, a2].map((d) => d.secrets.safetyCode(CHAT)))
    expect(codes[1]).toEqual(codes[0])
    expect(codes[2]).toEqual(codes[0])

    // 新设备读不到加入之前的消息（不显示），之后的双方都读得到
    a2.store.tx(() => a2.store.putMessages(CHAT, server.messages))
    a2.secrets.unseal()
    await vi.waitFor(() => expect(shown(a2, first)?.kind).toBe('sealed'))
    expect(a2.secrets.reachedJoin(CHAT, server.messages)).toBe(true)
    const second = await send(server, a2, 'from laptop', [a1, b1])
    await vi.waitFor(() => expect(shown(b1, second)).toEqual({ kind: 'text', text: 'from laptop' }))
    await vi.waitFor(() => expect(shown(a1, second)).toEqual({ kind: 'text', text: 'from laptop' }))
    expect(header(server.messages[1]!.kind === 'cipher' ? server.messages[1]!.cipher : '')?.epoch).toBe(2)

    // bob 的设备丢了本地数据：换掉 KeyPackage，请成员把它重新加入
    // （应用里对话行由 syncUser 同步下来，新对话行触发 reconcile）
    const b1again = device(server, 'bob', 'b1')
    await b1again.secrets.onOpen()
    await b1again.secrets.reconcile(CHAT)
    expect(server.resets).toEqual(['b1'])
    expect(b1again.epoch()).toBeNull()
    // 成员把它重新加入之前，收到通知也不再重复请求
    await b1again.secrets.refresh(CHAT)
    expect(server.resetCalls).toBe(1)
    await a1.secrets.refresh(CHAT)
    expect(server.epoch).toBe(3)
    await b1again.secrets.reconcile(CHAT)
    await a2.secrets.refresh(CHAT)
    expect([a1.epoch(), a2.epoch(), b1again.epoch()]).toEqual([3, 3, 3])
    expect(server.resets).toEqual([])

    const third = await send(server, b1again, 'back', [a1, a2])
    await vi.waitFor(() => expect(shown(a1, third)).toEqual({ kind: 'text', text: 'back' }))
    await vi.waitFor(() => expect(shown(a2, third)).toEqual({ kind: 'text', text: 'back' }))
  })

  test('signing in again on kept data joins as a new device and keeps the history', async () => {
    const server = new FakeServer()
    const a1 = device(server, 'alice', 'a1')
    const b1 = device(server, 'bob', 'b1')
    await Promise.all([a1.secrets.onOpen(), b1.secrets.onOpen()])
    await a1.secrets.start('bob', CHAT, 1)
    await b1.secrets.reconcile(CHAT)
    const first = await send(server, a1, 'before', [a1, b1])
    await vi.waitFor(() => expect(shown(b1, first)).toEqual({ kind: 'text', text: 'before' }))

    // bob 被 IdP 结束登录：服务端不再有 b1；期间 alice 用旧纪元发了一条
    server.keys.delete('b1')
    const between = await send(server, a1, 'between', [a1])
    // 用同一个本地库重新登录，设备 ID 换了
    const b2 = device(server, 'bob', 'b2', b1.db)
    await b2.secrets.onOpen()
    await b2.secrets.reconcile(CHAT)
    expect(b2.epoch()).toBeNull()
    expect(server.epoch).toBe(1)
    expect(server.resetCalls).toBe(0)

    await a1.secrets.refresh(CHAT)
    expect(server.leaves.map((l) => l.device_id)).toEqual(['a1', 'b2'])
    await b2.secrets.reconcile(CHAT)
    expect([a1.epoch(), b2.epoch()]).toEqual([2, 2])

    b2.store.tx(() => b2.store.putMessages(CHAT, [server.messages[between - 1]!]))
    b2.secrets.unseal()
    await vi.waitFor(() => expect(shown(b2, between)).toEqual({ kind: 'text', text: 'between' }))
    expect(shown(b2, first)).toEqual({ kind: 'text', text: 'before' })
    const after = await send(server, b2, 'after', [a1, b2])
    await vi.waitFor(() => expect(shown(a1, after)).toEqual({ kind: 'text', text: 'after' }))
  })

  test('a device whose wrapping key is gone rejoins as a new device', async () => {
    const server = new FakeServer()
    const a1 = device(server, 'alice', 'a1')
    const b1 = device(server, 'bob', 'b1')
    await Promise.all([a1.secrets.onOpen(), b1.secrets.onOpen()])
    await a1.secrets.start('bob', CHAT, 1)
    await b1.secrets.reconcile(CHAT)
    const first = await send(server, a1, 'before', [b1])
    await vi.waitFor(() => expect(shown(b1, first)).toEqual({ kind: 'text', text: 'before' }))

    // IndexedDB 被单独清掉、本地库还在：b1 本地的密钥材料都是用旧的包装密钥包的
    const rewrap = (v: unknown) => Uint8Array.of(2, ...(v as Uint8Array).slice(1))
    for (const k of b1.db.selectObjects('SELECT ref, private FROM secret_keys')) {
      b1.db.exec({ sql: 'UPDATE secret_keys SET private = ? WHERE ref = ?', bind: [rewrap(k.private), k.ref as string] })
    }
    for (const g of b1.db.selectObjects('SELECT chat_id, state FROM secret_groups')) {
      b1.db.exec({ sql: 'UPDATE secret_groups SET state = ? WHERE chat_id = ?', bind: [rewrap(g.state), g.chat_id as string] })
    }
    for (const e of b1.db.selectObjects('SELECT chat_id, epoch, key FROM secret_epochs')) {
      b1.db.exec({
        sql: 'UPDATE secret_epochs SET key = ? WHERE chat_id = ? AND epoch = ?',
        bind: [rewrap(e.key), e.chat_id as string, e.epoch as number],
      })
    }
    await b1.secrets.onOpen()
    await b1.secrets.reconcile(CHAT)
    expect(server.resets).toEqual(['b1'])
    await a1.secrets.refresh(CHAT)
    await b1.secrets.reconcile(CHAT)
    expect([a1.epoch(), b1.epoch()]).toEqual([2, 2])

    // 之前解开的还在；之后的照样读得到
    expect(shown(b1, first)).toEqual({ kind: 'text', text: 'before' })
    const second = await send(server, a1, 'after', [b1])
    await vi.waitFor(() => expect(shown(b1, second)).toEqual({ kind: 'text', text: 'after' }))
  })

  test('a commit raced by another device catches up and retries', async () => {
    const server = new FakeServer()
    const a1 = device(server, 'alice', 'a1')
    const b1 = device(server, 'bob', 'b1')
    await Promise.all([a1.secrets.onOpen(), b1.secrets.onOpen()])
    await a1.secrets.start('bob', CHAT, 1)
    await b1.secrets.reconcile(CHAT)

    // 两台设备同时替新设备提交：只有一个成功，另一个追上后发现已经不用再提交
    const b2 = device(server, 'bob', 'b2')
    await b2.secrets.onOpen()
    await Promise.all([a1.secrets.reconcile(CHAT), b1.secrets.reconcile(CHAT)])
    await b2.secrets.reconcile(CHAT)
    expect(server.epoch).toBe(2)
    expect([a1.epoch(), b1.epoch(), b2.epoch()]).toEqual([2, 2, 2])
  })

  test('media messages carry their keys; malformed content counts as broken', async () => {
    const server = new FakeServer()
    const a1 = device(server, 'alice', 'a1')
    const b1 = device(server, 'bob', 'b1')
    await Promise.all([a1.secrets.onOpen(), b1.secrets.onOpen()])
    await a1.secrets.start('bob', CHAT, 1)
    await b1.secrets.reconcile(CHAT)

    const secret = btoa(String.fromCharCode(...new Uint8Array(32)))
    const key = (name: string) => `test/m/alice/${'A'.repeat(22)}/${name}`
    const photo = {
      type: 'photo',
      key: key('sealed'),
      preview_key: key('preview'),
      w: 4,
      h: 3,
      size: 100,
      thumbhash: 'AAAA',
      secret,
      mime: 'image/gif',
    }
    const album = await push(server, a1, { t: 'media', media: [photo], random_id: 50 }, b1)
    await vi.waitFor(() => expect(shown(b1, album)?.kind).toBe('media'))
    const row = b1.store.query('SELECT media FROM messages WHERE chat_id = ? AND seq = ?', [CHAT, album])[0]!
    expect(JSON.parse(row.media as string)).toEqual([photo])

    // 待发键、缺密钥、形状不对、甚至只是一个字符串的内容都当作解不开
    const bad = [
      { t: 'media', media: [{ ...photo, key: key('sealed').replace('/m/', '/p/') }], random_id: 51 },
      { t: 'media', media: [{ ...photo, secret: undefined }], random_id: 52 },
      { t: 'text', text: '', random_id: 53 },
      'pending',
    ]
    for (const payload of bad) {
      const seq = await push(server, a1, payload, b1)
      await vi.waitFor(() => expect(shown(b1, seq)?.kind).toBe('broken'))
    }
  })

  test('an interrupted key package replacement resumes instead of rejoining forever', async () => {
    const { server, a1 } = await pair()
    // bob 的设备丢了本地数据，换 KeyPackage 时断线
    const b = device(server, 'bob', 'b1')
    b.drop['secrets.publish'] = 'before'
    await expect(b.secrets.onOpen()).rejects.toThrow()
    await b.secrets.onOpen()
    for (let i = 0; i < 4; i++) {
      await b.secrets.refresh(CHAT)
      await a1.secrets.refresh(CHAT)
    }
    await b.secrets.refresh(CHAT)
    expect(server.resetCalls).toBe(1)
    expect([server.epoch, a1.epoch(), b.epoch()]).toEqual([2, 2, 2])
  })

  test('key packages that no longer match local keys are replaced after one failed rejoin', async () => {
    const { server, a1 } = await pair()
    const b = device(server, 'bob', 'b1')
    await b.secrets.onOpen()
    // 服务端发放的都不是这台设备现在的私钥对应的
    const other = device(new FakeServer(), 'bob', 'b1')
    await other.secrets.onOpen()
    b.db.exec('DELETE FROM secret_keys')
    b.store.putSecretKeys(
      other.store.secretKeys().map((k) => ({ ...k, last_resort: k.last_resort === 1 })),
      false,
    )
    for (let i = 0; i < 6; i++) {
      await b.secrets.refresh(CHAT)
      await a1.secrets.refresh(CHAT)
    }
    expect(server.resetCalls).toBe(2)
    expect(b.epoch()).toBe(server.epoch)
  })

  test('a commit whose confirmation is lost is adopted, even by the only member', async () => {
    const { server, a1 } = await pair()
    // bob 的设备都没了，alice 移除它，确认丢了
    server.keys.delete('b1')
    a1.drop['secrets.commit'] = 'after'
    await a1.secrets.refresh(CHAT)
    expect([server.epoch, a1.epoch()]).toEqual([2, 1])
    // 换了一个同步 Worker
    const again = device(server, 'alice', 'a1', a1.db)
    await again.secrets.onOpen()
    await again.secrets.reconcile(CHAT)
    expect(again.epoch()).toBe(2)
    expect(server.resetCalls).toBe(0)

    const b2 = device(server, 'bob', 'b2')
    await b2.secrets.onOpen()
    await again.secrets.refresh(CHAT)
    await b2.secrets.reconcile(CHAT)
    expect([server.epoch, again.epoch(), b2.epoch()]).toEqual([3, 3, 3])
    const seq = await send(server, again, 'welcome back', [b2])
    await vi.waitFor(() => expect(shown(b2, seq)).toEqual({ kind: 'text', text: 'welcome back' }))
  })

  test('a pending commit that lost the race is discarded', async () => {
    const { server, a1, b1 } = await pair()
    const b2 = device(server, 'bob', 'b2')
    await b2.secrets.onOpen()
    a1.drop['secrets.commit'] = 'before'
    await a1.secrets.refresh(CHAT)
    await b1.secrets.refresh(CHAT)
    await a1.secrets.refresh(CHAT)
    await b2.secrets.reconcile(CHAT)
    expect([server.epoch, a1.epoch(), b1.epoch(), b2.epoch()]).toEqual([2, 2, 2, 2])
    expect(server.resetCalls).toBe(0)
    expect(a1.store.pendingCommit(CHAT)).toBeNull()
  })

  test('the creator enters its own chat when the confirmation of creating it is lost', async () => {
    const server = new FakeServer()
    const a1 = device(server, 'alice', 'a1')
    const b1 = device(server, 'bob', 'b1')
    await Promise.all([a1.secrets.onOpen(), b1.secrets.onOpen()])
    a1.drop['secrets.create'] = 'after'
    await expect(a1.secrets.start('bob', CHAT, 1)).rejects.toThrow()
    expect(a1.epoch()).toBeNull()
    await a1.secrets.reconcile(CHAT)
    await b1.secrets.reconcile(CHAT)
    expect([a1.epoch(), b1.epoch()]).toEqual([1, 1])
    expect(server.resetCalls).toBe(0)
    const seq = await send(server, a1, 'hi', [b1])
    await vi.waitFor(() => expect(shown(b1, seq)).toEqual({ kind: 'text', text: 'hi' }))
  })

  test('paging goes on past the gap while older epoch keys are kept', async () => {
    const { server, a1, b1 } = await pair()
    const old = await send(server, a1, 'old', [])
    server.keys.delete('b1')
    await a1.secrets.refresh(CHAT)
    const gap = await send(server, a1, 'gap', [])
    const b2 = device(server, 'bob', 'b2', b1.db)
    await b2.secrets.onOpen()
    await a1.secrets.refresh(CHAT)
    await b2.secrets.reconcile(CHAT)
    expect(b2.epoch()).toBe(3)
    expect(b2.secrets.reachedJoin(CHAT, [server.messages[gap - 1]!])).toBe(false)
    b2.store.tx(() => b2.store.putMessages(CHAT, server.messages))
    b2.secrets.unseal()
    await vi.waitFor(() => expect(shown(b2, old)).toEqual({ kind: 'text', text: 'old' }))
    expect(shown(b2, gap)?.kind).toBe('sealed')
  })

  test('a key package with a bad signature does not block other changes', async () => {
    const { server, a1, b1 } = await pair()
    const b2 = device(server, 'bob', 'b2')
    const b3 = device(server, 'bob', 'b3')
    await Promise.all([b2.secrets.onOpen(), b3.secrets.onOpen()])
    for (const kp of server.keys.get('b2')!.kps) {
      const bytes = Uint8Array.from(atob(kp.data), (c) => c.charCodeAt(0))
      bytes[bytes.length - 1]! ^= 1
      kp.data = btoa(String.fromCharCode(...bytes))
    }
    a1.ready.length = 0
    await a1.secrets.refresh(CHAT)
    await b3.secrets.reconcile(CHAT)
    expect(server.leaves.map((l) => l.device_id)).toEqual(['a1', 'b1', 'b3'])
    expect([a1.epoch(), b3.epoch()]).toEqual([2, 2])
    expect(a1.ready).toEqual([CHAT])
    // 坏的那台还在等：之后的检查不再产生提交
    await b1.secrets.refresh(CHAT)
    expect(server.epoch).toBe(2)
  })

  test('messages of a chat still waiting to join do not hold back other chats', async () => {
    const { server, a1, b1 } = await pair()
    await send(server, a1, 'readable', [])
    const m = server.messages[0]!
    // 排在前面的另一个会话，积压的正好占满一批
    const waiting = newSecretChatId('aaron', 'bob')
    b1.store.tx(() => {
      b1.store.putMessages(
        waiting,
        Array.from({ length: 200 }, (_, i) => ({ ...m, chat_id: waiting, seq: i + 1, pts: i + 1 })),
      )
      b1.store.putMessages(CHAT, [m])
    })
    expect(waiting < CHAT).toBe(true)
    b1.secrets.unseal()
    await vi.waitFor(() => expect(shown(b1, 1)).toEqual({ kind: 'text', text: 'readable' }))
  })

  test('checking an unchanged chat takes a single request', async () => {
    const { a1 } = await pair()
    a1.requests.length = 0
    a1.ready.length = 0
    await a1.secrets.refresh(CHAT)
    expect(a1.requests).toEqual(['secrets.state'])
    expect(a1.ready).toEqual([CHAT])
  })
})
