import { env, evictDurableObject } from 'cloudflare:test'
import { newGroupChatId, privateChatId, randomToken } from 'shared/protocol'
import { describe, expect, it } from 'vitest'
import { RARE_LIMIT, WRITE_LIMIT } from '../src/rate-limit'
import { hasSchema } from '../src/sql'
import { chatWrites, connect, createUser, inChat, inUser, randomId } from './helpers'

describe('冷唤醒的行读取', () => {
  it('ChatDO 恢复序号不扫描整张消息表', async () => {
    const a = await createUser()
    const b = await createUser()
    const ca = await connect(a.id)
    const chatId = privateChatId(a.id, b.id)
    await ca.call('messages.send', { chat_id: chatId, random_id: randomId(), text: 'hi' })
    // 很久以前的消息：不在去重窗口里
    await inChat(chatId, (o) =>
      o.sql.run(
        `INSERT INTO messages (seq, pts, sender_id, random_id, date, kind, text)
         WITH RECURSIVE n(i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < 1000)
         SELECT i, i, ?, i, 0, 'text', 'x' FROM n`,
        a.id,
      ),
    )
    await evictDurableObject(env.CHAT.getByName(chatId))
    const woken = await inChat(chatId, (o) => ({ read: o.sql.rowsRead, top: (o as unknown as { topSeq: number }).topSeq }))
    expect(woken.top).toBe(1000)
    expect(woken.read).toBeLessThan(30)
  })

  it('UserDO 用不到 user_pts 的唤醒不扫描对话表；用到时照样接着原来的往后数', async () => {
    const a = await createUser()
    const b = await createUser()
    const ca = await connect(a.id)
    await ca.call('messages.send', { chat_id: privateChatId(a.id, b.id), random_id: randomId(), text: 'hi' })
    await inUser(a.id, (o) =>
      o.sql.run(
        `INSERT INTO dialogs (chat_id, kind, status, pts, top_seq, chat_pts)
         WITH RECURSIVE n(i) AS (SELECT 2 UNION ALL SELECT i + 1 FROM n WHERE i < 200)
         SELECT 'g:' || i, 'group', 'member', i, 1, 1 FROM n`,
      ),
    )
    ca.close()
    await evictDurableObject(env.USER.getByName(a.id))
    const read = await inUser(a.id, async (o) => {
      await o.hasBlocked(b.id)
      return o.sql.rowsRead
    })
    expect(read).toBeLessThan(10)
    expect(await inUser(a.id, (o) => (o as unknown as { userPts: number }).userPts)).toBe(200)
  })
})

describe('不存在的用户', () => {
  it('查看与他的私聊时不建出他的 UserDO；存在的照常观察', async () => {
    const a = await createUser()
    const b = await createUser()
    const ca = await connect(a.id)
    const ghost = `ghost-${randomToken()}`
    const r = await ca.call('presence.update', { visible: true, viewing: [privateChatId(a.id, ghost), privateChatId(a.id, b.id)] })
    expect(r.ok && r.r.peers.map((p) => p.user_id)).toEqual([b.id])
    const { results } = await env.DIRECTORY.prepare('SELECT id FROM "user" WHERE id = ?').bind(ghost).all()
    expect(results).toEqual([])
    expect(await inChat(privateChatId(a.id, ghost), (_o, state) => hasSchema(state.storage))).toBe(false)
  })
})

describe('限流', () => {
  const group = async () => {
    const a = await createUser()
    const b = await createUser()
    const ca = await connect(a.id)
    const chatId = newGroupChatId()
    await ca.call('chats.create', { chat_id: chatId, random_id: randomId(), title: 'Crew', user_ids: [b.id] })
    return { ca, chatId }
  }

  it('群名没变时不写入', async () => {
    const { ca, chatId } = await group()
    const before = await chatWrites(chatId)
    expect(await ca.call('chats.editTitle', { chat_id: chatId, random_id: randomId(), title: 'Crew' })).toEqual({ ok: true, r: null })
    expect(await chatWrites(chatId)).toBe(before)
  })

  it('改群资料连续 20 次之后被拦下，发消息不受影响', async () => {
    const { ca, chatId } = await group()
    const edits = await Promise.all(
      Array.from({ length: RARE_LIMIT.capacity + 1 }, (_, i) =>
        ca.call('chats.editTitle', { chat_id: chatId, random_id: randomId(), title: `Crew ${i}` }),
      ),
    )
    expect(edits.map((r) => r.ok).lastIndexOf(true)).toBe(RARE_LIMIT.capacity - 1)
    expect(edits.at(-1)).toEqual({ ok: false, e: 'rate_limited' })
    expect((await ca.call('messages.send', { chat_id: chatId, random_id: randomId(), text: 'hi' })).ok).toBe(true)
  })

  it('连续发 60 条之后放慢到每秒 2 条', async () => {
    const { ca, chatId } = await group()
    const sent = await Promise.all(
      Array.from({ length: WRITE_LIMIT.capacity + 10 }, () =>
        ca.call('messages.send', { chat_id: chatId, random_id: randomId(), text: 'hi' }),
      ),
    )
    const ok = sent.filter((r) => r.ok).length
    expect(ok).toBeGreaterThanOrEqual(WRITE_LIMIT.capacity)
    expect(ok).toBeLessThan(WRITE_LIMIT.capacity + 10)
  })
})
