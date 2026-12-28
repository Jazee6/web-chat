import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
import { newSecretChatId, type Dialog, type Message } from 'shared/protocol'
import { afterEach, describe, expect, test } from 'vitest'
import { OfflineError, type Connection } from './connection'
import { Engine } from './engine'
import { SecretError } from './secret/secrets'
import { Store, migrate, type NewOutboxRow } from './store'

const sqlite3 = await sqlite3InitModule()
const CHAT = 'g_chat'
const tick = () => new Promise((r) => setTimeout(r, 0))

type Text = Extract<Message, { kind: 'text' }>
const msg = (seq: number, patch: Partial<Text> = {}): Message => ({
  chat_id: CHAT,
  seq,
  pts: seq,
  sender_id: 'peer',
  date: seq,
  kind: 'text',
  text: String(seq),
  ...patch,
})
const range = (from: number, to: number, patch?: (seq: number) => Partial<Text>) =>
  Array.from({ length: to - from + 1 }, (_, i) => msg(from + i, patch?.(from + i)))
const dialog = (patch: Partial<Dialog> = {}): Dialog => ({
  chat_id: CHAT,
  kind: 'group',
  title: 'T',
  status: 'member',
  pts: 1,
  top_seq: 600,
  top_preview: null,
  chat_pts: 600,
  last_read_seq: 0,
  peer_read_seq: 0,
  pinned_rank: null,
  muted_until: 0,
  draft: null,
  unread_mentions: [],
  ...patch,
})
const outgoing = (randomId: number): NewOutboxRow => ({
  random_id: randomId,
  chat_id: CHAT,
  reply_to: null,
  kind: 'text',
  text: 'x',
  entities: null,
  link: null,
})

type Req = { m: string; p: Record<string, unknown>; ok: (r: unknown) => void; fail: (e: string) => void; drop: () => void }
type Internals = {
  syncChat(chatId: string): Promise<void>
  kick(chatId: string): void
  viewing: Map<string, string>
}
const internals = (engine: Engine) => engine as unknown as Internals

const cleanups: (() => void)[] = []
afterEach(() => {
  for (const fn of cleanups.splice(0).reverse()) fn()
})

/** A real store and engine; every request hangs until the test answers it */
function setup() {
  const db = new sqlite3.oo1.DB(':memory:')
  migrate(db)
  const broadcasts: string[][] = []
  const store = new Store(db, 'me', (topics) => broadcasts.push(topics))
  cleanups.push(() => {
    store.dispose()
    db.close()
  })
  const reqs: Req[] = []
  const conn = {
    online: true,
    request: (m: string, p: Record<string, unknown>) =>
      new Promise((resolve, reject) =>
        reqs.push({
          m,
          p,
          ok: (r) => resolve({ ok: true, r }),
          fail: (e) => resolve({ ok: false, e }),
          drop: () => reject(new OfflineError()),
        }),
      ),
  }
  const start = () => {
    const engine = new Engine(store, conn as unknown as Connection, 'me', () => {})
    cleanups.push(() => engine.dispose())
    return engine
  }
  const take = (m: string) => {
    const i = reqs.findIndex((r) => r.m === m)
    if (i < 0) throw new Error(`no ${m} request, have: ${reqs.map((r) => r.m).join()}`)
    return reqs.splice(i, 1)[0]!
  }
  const count = (m: string) => reqs.filter((r) => r.m === m).length
  const window = () => {
    const { min_seq } = store.chatState(CHAT)!
    const have = db.selectValues('SELECT seq FROM messages WHERE chat_id = ? AND seq >= ? ORDER BY seq', [CHAT, min_seq]).map(Number)
    return { min_seq, top: have.at(-1), holes: have.at(-1)! - min_seq + 1 - have.length }
  }
  return { db, store, conn, start, take, count, window, broadcasts }
}

describe('local window', () => {
  test('an older page requested before the window was rebuilt is discarded', async () => {
    const t = setup()
    t.store.tx(() => {
      t.store.upsertDialog(dialog())
      t.store.setChatState(CHAT, { pts: 200, min_seq: 151 })
      t.store.putMessages(CHAT, range(151, 200))
    })
    const engine = t.start()
    const sync = internals(engine).syncChat(CHAT)
    t.take('sync.chat').ok({ too_long: true, top_seq: 600, pts: 600, pinned: [] })
    await tick()
    const older = engine.loadOlder({ chatId: CHAT })
    t.take('messages.history').ok({ messages: range(551, 600) })
    await sync
    t.take('messages.history').ok({ messages: range(101, 150) })
    expect(await older).toEqual({ done: false })
    expect(t.window()).toEqual({ min_seq: 551, top: 600, holes: 0 })
  })

  test('being added back during a sync starts over instead of keeping the old difference', async () => {
    const t = setup()
    t.store.tx(() => {
      t.store.upsertDialog(dialog({ status: 'left' }))
      t.store.setChatState(CHAT, { pts: 200, min_seq: 1 })
      t.store.putMessages(CHAT, range(1, 200))
    })
    const engine = t.start()
    internals(engine).viewing.set('tab', CHAT)
    const sync = internals(engine).syncChat(CHAT)
    const stale = t.take('sync.chat')
    engine.onUpdates([{ k: 'user', pts: 1, ev: { type: 'dialog', dialog: dialog({ pts: 2 }) } }])
    await tick()
    stale.ok({ too_long: false, messages: range(251, 260), pts: 260, pinned: [] })
    await tick()
    const fresh = t.take('sync.chat')
    expect(fresh.p).toMatchObject({ pts: 0 })
    fresh.ok({ too_long: false, messages: range(1, 90), pts: 90, pinned: [] })
    await sync
    expect(t.window()).toEqual({ min_seq: 1, top: 90, holes: 0 })
  })

  test('a response that arrives after the dialog was deleted does not bring the chat back', async () => {
    const t = setup()
    t.store.tx(() => {
      t.store.upsertDialog(dialog())
      t.store.setChatState(CHAT, { pts: 200, min_seq: 151 })
    })
    const engine = t.start()
    const sync = internals(engine).syncChat(CHAT)
    const older = engine.loadOlder({ chatId: CHAT })
    engine.onUpdates([{ k: 'user', pts: 1, ev: { type: 'dialog', dialog: dialog({ pts: 2, status: 'deleted' }) } }])
    t.take('sync.chat').ok({ too_long: false, messages: range(201, 210), pts: 210, pinned: [] })
    t.take('messages.history').ok({ messages: range(101, 150) })
    await Promise.all([sync, older])
    expect(t.store.chatState(CHAT)).toBeNull()
    expect(t.db.selectValue('SELECT count(*) FROM messages')).toBe(0)
  })

  test('opening an unchanged chat broadcasts nothing; one frame broadcasts once', async () => {
    const t = setup()
    t.store.tx(() => {
      t.store.upsertDialog(dialog())
      t.store.setChatState(CHAT, { pts: 600, min_seq: 551 })
    })
    const engine = t.start()
    t.broadcasts.length = 0
    const sync = internals(engine).syncChat(CHAT)
    t.take('sync.chat').ok({ too_long: false, messages: [], pts: 600, pinned: [] })
    await sync
    expect(t.broadcasts).toEqual([])
    engine.onUpdates([
      { k: 'chat', chat_id: CHAT, pts: 601, pts_count: 1, ev: { type: 'new_message', message: msg(601) } },
      { k: 'user', pts: 1, ev: { type: 'dialog', dialog: dialog({ pts: 3, top_seq: 601 }) } },
    ])
    expect(t.broadcasts).toHaveLength(1)
  })

  test('a quoted message whose fetch was cut off is fetched on the next sync, but not again once the server lacks it', async () => {
    const t = setup()
    t.store.tx(() => {
      t.store.upsertDialog(dialog())
      t.store.setChatState(CHAT, { pts: 600, min_seq: 600 })
      t.store.putMessages(CHAT, [msg(600, { reply_to: 20 })])
    })
    const engine = t.start()
    const open = async () => {
      const sync = internals(engine).syncChat(CHAT)
      t.take('sync.chat').ok({ too_long: false, messages: [], pts: 600, pinned: [] })
      await sync
      await tick()
    }
    await open()
    const first = t.take('messages.get')
    expect(first.p).toMatchObject({ seqs: [20] })
    first.drop()
    await tick()
    await open()
    t.take('messages.get').ok({ messages: [] })
    await tick()
    await open()
    expect(t.count('messages.get')).toBe(0)
  })
})

describe('outbox', () => {
  /** One message written an hour ago whose confirmation was lost, in a chat that changed a lot since */
  async function reconnect() {
    const t = setup()
    t.store.tx(() => {
      t.store.upsertDialog(dialog())
      t.store.setChatState(CHAT, { pts: 200, min_seq: 151 })
      t.store.addOutbox([outgoing(77)])
    })
    t.db.exec('UPDATE outbox SET created_at = created_at - 3600000')
    internals(t.start()).kick(CHAT)
    t.take('sync.chat').ok({ too_long: true, top_seq: 600, pts: 600, pinned: [] })
    await tick()
    return t
  }

  test('an old entry is looked up past a rebuilt window before it is sent again', async () => {
    const t = await reconnect()
    const recent = () => ({ date: Date.now() })
    t.take('messages.history').ok({ messages: range(551, 600, recent) })
    await tick()
    const page = t.take('messages.history')
    expect(page.p).toMatchObject({ before_seq: 551 })
    const mine = { sender_id: 'me', random_id: 77, date: Date.now() - 3_600_000 }
    page.ok({ messages: range(451, 550, (seq) => (seq === 460 ? mine : recent())) })
    await tick()
    expect(t.count('messages.send')).toBe(0)
    expect(t.store.outboxRow(77)).toBeNull()
  })

  test('it is sent again once the history reaches back before it was written', async () => {
    const t = await reconnect()
    t.take('messages.history').ok({ messages: range(551, 600, () => ({ date: Date.now() - 7_200_000 })) })
    await tick()
    expect(t.take('messages.send').p).toMatchObject({ random_id: 77 })
  })

  test('a failing sync.user does not hold back messages and is retried', async () => {
    const t = setup()
    t.store.tx(() => t.store.addOutbox([outgoing(77)]))
    void t.start().onOpen()
    t.take('sync.user').fail('internal')
    await tick()
    expect(t.count('messages.send')).toBe(1)
    await new Promise((r) => setTimeout(r, 1300))
    expect(t.count('sync.user')).toBe(1)
  })

  test('a server draft from before the message was sent does not come back while it waits', () => {
    const t = setup()
    const draft = { text: 'x', reply_to: null }
    t.store.tx(() => {
      t.store.upsertDialog(dialog({ draft }))
      t.store.addOutbox([outgoing(77)])
      t.store.discardDraft(CHAT)
      t.store.upsertDialog(dialog({ pts: 2, draft }))
    })
    expect(t.store.draft(CHAT)).toBeNull()
    t.store.tx(() => {
      t.store.deleteOutbox(77)
      t.store.upsertDialog(dialog({ pts: 3, draft: { text: 'new', reply_to: null } }))
    })
    expect(t.store.draft(CHAT)?.draft?.text).toBe('new')
  })
})

describe('read position', () => {
  test('a position not reported before the worker went away is reported on the next connection', async () => {
    const t = setup()
    t.store.tx(() => t.store.upsertDialog(dialog()))
    t.conn.online = false
    const first = t.start()
    first.read({ chatId: CHAT, maxSeq: 600 })
    await tick()
    first.dispose()

    t.conn.online = true
    void t.start().onOpen()
    t.take('sync.user').ok({ dialogs: [], relations: [], settings: null, calls: [], stickers: [], pts: 1 })
    await tick()
    await tick()
    const read = t.take('messages.read')
    expect(read.p).toEqual({ chat_id: CHAT, max_seq: 600 })
    read.ok(null)
    await tick()
    expect(t.store.pendingReads()).toEqual([])
  })

  test('a temporary error keeps the position, a permanent one drops it', async () => {
    for (const [error, left] of [
      ['internal', 1],
      ['rate_limited', 1],
      ['forbidden', 0],
    ] as const) {
      const t = setup()
      t.store.tx(() => t.store.upsertDialog(dialog()))
      t.start().read({ chatId: CHAT, maxSeq: 600 })
      await tick()
      await tick()
      t.take('messages.read').fail(error)
      await tick()
      expect(t.store.pendingReads()).toHaveLength(left)
    }
  })
})

describe('secret outbox', () => {
  const SECRET = newSecretChatId('me', 'peer')

  /** A chat this device has joined, with one message queued; `encrypt` stands in for the MLS side */
  function queued(encrypt: () => Promise<{ epoch: number; cipher: string }>) {
    const t = setup()
    t.store.tx(() => {
      t.store.upsertDialog(dialog({ chat_id: SECRET, kind: 'secret' }))
      t.store.addOutbox([{ ...outgoing(7), chat_id: SECRET }])
    })
    const engine = t.start()
    Object.assign(engine, { secrets: { ready: () => true, encrypt, refresh: async () => {}, unseal: () => {} } })
    const state = () => t.db.selectValue('SELECT state FROM outbox WHERE random_id = 7')
    return { ...t, engine, state }
  }

  test('a message stays queued when the device loses its place in the group before encrypting', async () => {
    const t = queued(async () => {
      throw new SecretError('not_ready')
    })
    internals(t.engine).kick(SECRET)
    await tick()
    expect(t.state()).toBe('pending')
  })

  test('a message that keeps missing the epoch is retried later instead of failing', async () => {
    const t = queued(async () => ({ epoch: 1, cipher: 'AAAA' }))
    internals(t.engine).kick(SECRET)
    for (let i = 0; i < 3; i++) {
      await tick()
      t.take('secrets.send').fail('stale_epoch')
    }
    await tick()
    expect(t.state()).toBe('pending')
    // 退避醒来时本地库已经关了：让它停下
    t.conn.online = false
  })
})
