import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
import { describe, expect, test, vi } from 'vitest'
import { privateChatId, type Call, type GroupCall } from 'shared/protocol'

import type { WorkerMessage } from './bridge'
import { OfflineError, type Connection } from './connection'
import { Engine } from './engine'
import { Store, migrate } from './store'

const sqlite3 = await sqlite3InitModule()

/** 只有 request 的连接：每个请求挂起，由测试决定何时返回 */
function setup() {
  const db = new sqlite3.oo1.DB(':memory:')
  migrate(db)
  const pending = new Map<string, (r: unknown) => void>()
  const conn = {
    request: (method: string) => new Promise((resolve) => pending.set(method, resolve)),
  } as unknown as Connection
  const emitted: WorkerMessage[] = []
  const engine = new Engine(new Store(db, 'me', () => {}), conn, 'me', (m) => emitted.push(m))
  return { engine, pending, emitted }
}

const chatId = privateChatId('me', 'peer')
const ringing: Call = { call_id: 'c1', chat_id: chatId, caller_id: 'peer', callee_id: 'me', state: 'ringing', started_at: 1 }

describe('calls', () => {
  test('接听的结果返回前到达的信令转给接听的标签页', async () => {
    vi.useFakeTimers()
    const { engine, pending, emitted } = setup()
    engine.onEvents([{ type: 'call', call: ringing }])
    const accepted = engine.acceptCall({ chatId, callId: 'c1' }, 'tab1')
    // 服务端已通知主叫方，主叫方的 offer 先于 calls.accept 的返回到达
    engine.onEvents([{ type: 'call', call: { ...ringing, state: 'active' } }])
    engine.onEvents([{ type: 'call_signal', call_id: 'c1', data: 'offer' }])
    expect(emitted).toContainEqual({ k: 'call_signal', tab: 'tab1', call_id: 'c1', data: 'offer' })

    pending.get('calls.accept')!({ ok: true, r: { call: { ...ringing, state: 'active' }, ice_servers: [] } })
    await accepted
    vi.useRealTimers()
  })
})

describe('通话状态', () => {
  const settle = () => new Promise((r) => setTimeout(r, 0))
  const states = (emitted: WorkerMessage[]) => emitted.filter((m) => m.k === 'call_state')

  test('新 Worker 第一次问过服务端后，没有通话也告诉标签页；之后重连只在原来有通话时才说', async () => {
    const { engine, pending, emitted } = setup()
    void engine.onOpen()
    pending.get('calls.current')!({ ok: true, r: { call: null } })
    await settle()
    expect(states(emitted)).toEqual([{ k: 'call_state', call: null, tab: null }])

    // 正在拨出、服务端还没有这个通话时重连：不能把它当成结束
    void engine.onOpen()
    pending.get('calls.current')!({ ok: true, r: { call: null } })
    await settle()
    expect(states(emitted)).toHaveLength(1)
    engine.dispose()
  })

  test('离线时挂断的通话，重连后先补上挂断再认领', async () => {
    const { engine, pending } = setup()
    const ended = engine.endCall({ chatId, callId: 'c1' })
    pending.get('calls.end')!(Promise.reject(new OfflineError()))
    await expect(ended).rejects.toThrow('offline')
    pending.clear()

    void engine.onOpen()
    await settle()
    expect(pending.has('calls.current')).toBe(false)
    pending.get('calls.end')!({ ok: true, r: null })
    await settle()
    expect(pending.has('calls.current')).toBe(true)
    // 补过了就不再发
    pending.clear()
    void engine.onOpen()
    await settle()
    expect(pending.has('calls.end')).toBe(false)
    engine.dispose()
  })

  test('重连后发现本设备已经不在群组通话里时标明，不让标签页当成换了设备', async () => {
    const { engine, pending, emitted } = setup()
    const call = { call_id: 'g', chat_id: 'g_1', started_at: 0, participants: [] } as unknown as GroupCall
    engine.onEvents([{ type: 'group_call', chat_id: 'g_1', call, mine: true }])
    void engine.onOpen()
    pending.get('calls.current')!({ ok: true, r: { call: null } })
    await settle()
    expect(emitted).toContainEqual({ k: 'group_call', chat_id: 'g_1', call, mine: false, dropped: true })
    engine.dispose()
  })
})

describe('同步与去重', () => {
  test('loadOlder 对同一会话并发调用只发出一次 messages.history RPC', async () => {
    const db = new sqlite3.oo1.DB(':memory:')
    migrate(db)
    const store = new Store(db, 'me', () => {})
    store.tx(() => store.setChatState(chatId, { pts: 5, min_seq: 10 }))

    let calls = 0
    let resolveReq!: (r: unknown) => void
    const conn = {
      online: true,
      request: (method: string) => {
        if (method === 'messages.history') calls++
        return new Promise((resolve) => (resolveReq = resolve))
      },
    } as unknown as Connection
    const engine = new Engine(store, conn, 'me', () => {})

    const p1 = engine.loadOlder({ chatId, limit: 20 })
    const p2 = engine.loadOlder({ chatId, limit: 20 })
    expect(calls).toBe(1)
    resolveReq({ ok: true, r: { messages: [] } })
    expect(await Promise.all([p1, p2])).toEqual([{ done: true }, { done: true }])
    engine.dispose()
    store.dispose()
    db.close()
  })

  test('send 重放已确认的 randomId 时跳过，不再重新入队', async () => {
    const db = new sqlite3.oo1.DB(':memory:')
    migrate(db)
    const store = new Store(db, 'me', () => {})
    store.tx(() =>
      store.putMessages(chatId, [{ chat_id: chatId, seq: 1, pts: 1, sender_id: 'me', random_id: 999, date: 1, kind: 'text', text: 'ok' }]),
    )
    const conn = { online: false, request: () => Promise.reject(new Error('offline')) } as unknown as Connection
    const engine = new Engine(store, conn, 'me', () => {})

    await engine.send({ chatId, messages: [{ randomId: 999, text: 'ok' }] })
    expect(store.outboxRow(999)).toBeNull()
    engine.dispose()
    store.dispose()
    db.close()
  })
})

describe('评审修复', () => {
  const msg = (seq: number, pts: number) => ({
    chat_id: chatId,
    seq,
    pts,
    sender_id: 'peer',
    date: 1,
    kind: 'text' as const,
    text: String(seq),
  })

  test('loadOlder：更大的请求不复用进行中的小请求，排在它后面接着往前拉', async () => {
    const db = new sqlite3.oo1.DB(':memory:')
    migrate(db)
    const store = new Store(db, 'me', () => {})
    store.tx(() => store.setChatState(chatId, { pts: 5, min_seq: 300 }))
    const reqs: { params: { before_seq: number; limit: number }; resolve: (r: unknown) => void }[] = []
    const conn = {
      online: true,
      request: (method: string, params: { before_seq: number; limit: number }) =>
        method === 'messages.history' ? new Promise((resolve) => reqs.push({ params, resolve })) : new Promise(() => {}),
    } as unknown as Connection
    const engine = new Engine(store, conn, 'me', () => {})

    const small = engine.loadOlder({ chatId, limit: 20 })
    const big = engine.loadOlder({ chatId, limit: 100 })
    expect(reqs).toHaveLength(1)
    reqs[0]!.resolve({ ok: true, r: { messages: Array.from({ length: 20 }, (_, i) => msg(280 + i, 280 + i)) } })
    expect(await small).toEqual({ done: false })
    await vi.waitFor(() => expect(reqs).toHaveLength(2))
    expect(reqs[1]!.params).toMatchObject({ before_seq: 280, limit: 100 })
    reqs[1]!.resolve({ ok: true, r: { messages: [] } })
    expect(await big).toEqual({ done: true })
    engine.dispose()
    store.dispose()
    db.close()
  })

  test('too_long 后 pts 只推进到 sync.chat 返回的位置，不跳过这一页之外的更新', async () => {
    const db = new sqlite3.oo1.DB(':memory:')
    migrate(db)
    const store = new Store(db, 'me', () => {})
    store.tx(() => store.setChatState(chatId, { pts: 1, min_seq: 1 }))
    const conn = {
      online: true,
      request: (method: string) =>
        Promise.resolve(
          method === 'sync.chat'
            ? { ok: true, r: { too_long: true, pts: 100, pinned: [], messages: [] } }
            : { ok: true, r: { messages: [msg(50, 102)], users: [] } },
        ),
    } as unknown as Connection
    const engine = new Engine(store, conn, 'me', () => {})
    await (engine as unknown as { syncChat(id: string): Promise<void> }).syncChat(chatId)
    expect(store.chatState(chatId)?.pts).toBe(100)
    engine.dispose()
    store.dispose()
    db.close()
  })

  test('发送被限流时留在发件箱里，退避后再发', async () => {
    vi.useFakeTimers()
    const db = new sqlite3.oo1.DB(':memory:')
    migrate(db)
    const store = new Store(db, 'me', () => {})
    const replies: unknown[] = [
      { ok: false, e: 'rate_limited' },
      { ok: false, e: 'rate_limited' },
      { ok: true, r: { seq: 1, pts: 1, date: 1 } },
    ]
    let sends = 0
    const conn = {
      online: true,
      request: (method: string) => {
        if (method !== 'messages.send') return new Promise(() => {})
        return Promise.resolve(replies[sends++])
      },
    } as unknown as Connection
    const engine = new Engine(store, conn, 'me', () => {})
    await engine.send({ chatId, messages: [{ randomId: 7, text: 'hi' }] })
    await vi.advanceTimersByTimeAsync(0)
    expect(sends).toBe(1)
    expect(store.outboxRow(7)?.state).toBe('pending')
    await vi.advanceTimersByTimeAsync(1000)
    expect(sends).toBe(2)
    expect(store.outboxRow(7)?.state).toBe('pending')
    // 第二次等 2 秒
    await vi.advanceTimersByTimeAsync(1000)
    expect(sends).toBe(2)
    await vi.advanceTimersByTimeAsync(1000)
    expect(sends).toBe(3)
    expect(store.outboxRow(7)).toBeNull()
    engine.dispose()
    store.dispose()
    db.close()
    vi.useRealTimers()
  })
})
