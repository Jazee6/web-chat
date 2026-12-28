import { privateChatId, type ChatEvent, type Message } from 'shared/protocol'
import { describe, expect, it } from 'vitest'
import { mergeEvents } from '../src/dialog'
import { pickPush } from '../src/push/notify'
import type { DialogRow } from '../src/user-helpers'

const chatId = privateChatId('a', 'b')
const chat = { kind: 'private' as const, title: null }
const text = (seq: number, pts: number, sender = 'b', body = `m${seq}`): Message => ({
  chat_id: chatId,
  seq,
  pts,
  sender_id: sender,
  date: seq,
  kind: 'text',
  text: body,
})
const added = (message: Message, mentioned?: string[]): ChatEvent => ({ type: 'new_message', message, ...(mentioned ? { mentioned } : {}) })
const edited = (message: Message): ChatEvent => ({ type: 'update_message', message })
const merge = (cur: DialogRow | undefined, events: ChatEvent[], fromSelf = false) =>
  mergeEvents(cur, { chatId, selfId: 'a', events, chat, fromSelf })
/** 依次合并几批，返回最后的对话行 */
const after = (...batches: ChatEvent[][]) =>
  batches.reduce<DialogRow | undefined>((cur, events) => {
    const { dialog } = merge(cur, events)
    return dialog ? { ...dialog, pts: (cur?.pts ?? 0) + 1 } : cur
  }, undefined)

describe('合并进对话行', () => {
  it('新消息推进最后一条与 chat_pts；重复投递不再改动，也不再推给设备', () => {
    const row = after([added(text(1, 1)), added(text(2, 2))])!
    expect(row).toMatchObject({ top_seq: 2, chat_pts: 2, last_read_seq: 0 })
    expect(merge(row, [added(text(2, 2))])).toEqual({ dialog: null, changes: [], calls: [] })
  })

  it('自己编辑旧消息先把 chat_pts 推到前面：对方更早发出、迟到的新消息照样算数', () => {
    // seq 1 已读到；对方的 seq 2（pts 2）还在扇出重试里，自己编辑 seq 1（pts 3）先到
    const row = after([added(text(1, 1))], [edited(text(1, 3, 'b', 'edited'))])!
    expect(row).toMatchObject({ top_seq: 1, chat_pts: 3 })
    const late = merge(row, [added(text(2, 2), ['a'])])
    expect(late.dialog).toMatchObject({ top_seq: 2, chat_pts: 3, mentions: '[2]' })
    expect(late.changes).toHaveLength(1)
    const dialog = { ...late.dialog!, pts: 9 }
    expect(pickPush([added(text(2, 2))], dialog, row, 'a', true)).toMatchObject({ silent: false, message: { seq: 2 } })
    // 之后的重试
    expect(merge(dialog, [added(text(2, 2), ['a'])]).dialog).toBeNull()
    expect(pickPush([added(text(2, 2))], dialog, dialog, 'a', true)).toBeNull()
  })

  it('自己发的消息先到时，迟到的通话记录仍记进最近通话', () => {
    const row = after([added(text(2, 2, 'a'))])!
    const record: Message = {
      chat_id: chatId,
      seq: 1,
      pts: 1,
      sender_id: 'b',
      date: 1,
      kind: 'service',
      action: { type: 'call', call_id: 'c1', result: 'missed' },
    }
    const late = merge(row, [added(record)])
    expect(late.dialog).toBeNull()
    expect(late.calls).toEqual([
      { call_id: 'c1', chat_id: chatId, seq: 1, peer_id: 'b', caller_id: 'b', result: 'missed', duration: 0, date: 1 },
    ])
  })

  it('摘要截断时不切开表情', () => {
    const row = after([added(text(1, 1, 'b', '😀'.repeat(300)))])!
    expect(JSON.parse(row.top_preview!).text).toMatch(/^(😀)+$/u)
  })
})
