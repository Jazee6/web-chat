// 把扇出来的会话事件合并进对话行：纯函数，由 UserDO 读写数据库。
// 见 docs/architecture/02-data-model.md § UserDO
import { parsePrivateChatId, type CallLog, type ChatEvent, type DialogStatus, type Message } from 'shared/protocol'
import type { ChatSnapshot, FanoutEvent } from './chat-helpers'
import { addsMe, isNonReadClearingService, missedBy, nextStatus, toPreview, unreadMentions, type DialogRow } from './user-helpers'

export type MergeInput = {
  chatId: string
  selfId: string
  events: FanoutEvent[]
  chat: ChatSnapshot
  /** 自己刚发出的消息，由自己的 UserDO 直接合并 */
  fromSelf?: boolean
}

export type Merged = {
  /** 新的对话行（pts 由调用者分配）；没有变化时为 null */
  dialog: Omit<DialogRow, 'pts'> | null
  /** 要推给在线设备的会话事件，按 pts 升序 */
  changes: ChatEvent[]
  /** 要记进最近通话的；可能已经记过，按 call_id 去重 */
  calls: CallLog[]
}

/** 这条消息已经合并过：重试与重复投递。只比 pts 不够——后来的编辑可能先把 chat_pts 推到了它前面 */
export function alreadyMerged(m: Message, dialog: { chat_pts: number; top_seq: number }): boolean {
  return m.pts <= dialog.chat_pts && m.seq <= dialog.top_seq
}

/**
 * 把一批会话事件（不含 chat_deleted）合并进对话行。
 * - 新消息：合并过的直接跳过，保证重试幂等。
 * - 编辑 / 撤回 / 回应：总是推给在线设备（客户端按 pts 去重）；只有改变了最后一条消息的摘要时才改对话行，
 *   这时连同 chat_pts 一起前移，迟到的原消息重试不会把旧内容写回摘要。回应不改变摘要，所以从不改对话行
 * - 已读回执：只在前移时改。
 * - 提及：别人的新消息提及我（或回复我）时记下；读到、自己发出消息（发送即已读）后移除，提及我的消息被撤回时也移除。
 * 置顶、静音照搬原行；自己发出消息、或离开群组变成只读对话时清空草稿。
 */
export function mergeEvents(cur: DialogRow | undefined, { chatId, selfId, events, chat, fromSelf = false }: MergeInput): Merged {
  const sorted = events
    .flatMap((e) => (e.type === 'peer_read' || e.type === 'chat_deleted' ? [] : [e]))
    .sort((a, b) => a.message.pts - b.message.pts)
  const peerRead = Math.max(0, ...events.map((e) => (e.type === 'peer_read' ? e.max_seq : 0)))

  // 对方已读只更新已有的对话行
  let dirty = cur !== undefined && peerRead > cur.peer_read_seq
  let topSeq = cur?.top_seq ?? 0
  let preview = cur?.top_preview ?? null
  let chatPts = cur?.chat_pts ?? 0
  let lastRead = cur?.last_read_seq ?? 0
  let status: DialogStatus = cur?.status ?? 'member'
  let draft = cur?.draft ?? null
  let mentions = cur?.mentions ? (JSON.parse(cur.mentions) as number[]) : []
  const changes: ChatEvent[] = []
  const calls: CallLog[] = []

  for (const ev of sorted) {
    const m = ev.message
    const call = callLog(ev, chatId, selfId)
    if (call) calls.push(call)
    if (ev.type === 'new_message') {
      // 仅当他人后发的消息先扇入、自己这条消息尚未推进 lastRead 时补做（重复提交同 random_id 仍 0 写入）
      const outOfOrderSelf = fromSelf && m.sender_id === selfId && m.pts <= chatPts && m.seq > lastRead
      if (alreadyMerged(m, { chat_pts: chatPts, top_seq: topSeq }) && !outOfOrderSelf) continue
      if (m.seq > topSeq) {
        topSeq = m.seq
        preview = JSON.stringify(toPreview(m))
      }
      // 发送即已读；发出的就不再是草稿（贴纸消息除外：点选贴纸不动输入框里的文字）。
      // 通话记录、群组通话、后台自动秘密聊天设备维护不能清空此前未读：只在之前消息都已读过时才前移
      if (isNonReadClearingService(m)) {
        if (!missedBy(m, selfId) && lastRead === m.seq - 1) lastRead = m.seq
      } else if (m.sender_id === selfId) {
        lastRead = Math.max(lastRead, m.seq)
      } else if (addsMe(m, selfId)) {
        // 被拉进群（新加入，或被拉回）：之前的历史看得到但不算未读，只有拉我进群的这条
        lastRead = Math.max(lastRead, m.seq - 1)
      }
      if (m.sender_id === selfId && (m.kind === 'text' || m.kind === 'cipher' || (m.kind === 'media' && m.media[0]?.type !== 'sticker'))) {
        draft = null
      }
      status = nextStatus(status, m, selfId)
      if (status !== 'member') draft = null
      if (ev.mentioned?.includes(selfId) && !mentions.includes(m.seq)) mentions.push(m.seq)
      chatPts = Math.max(chatPts, m.pts)
      dirty = true
    } else {
      if (m.kind === 'recalled' && mentions.includes(m.seq)) {
        mentions = mentions.filter((seq) => seq !== m.seq)
        dirty = true
      }
      if (m.pts > chatPts && m.seq >= topSeq) {
        const next = JSON.stringify(toPreview(m))
        // 最后一条消息的新消息事件还没到时，以这条变更为准
        if (m.seq > topSeq || next !== preview) {
          topSeq = m.seq
          preview = next
          chatPts = m.pts
          dirty = true
        }
      }
    }
    changes.push(ev)
  }
  if (!dirty) return { dialog: null, changes, calls }

  return {
    dialog: {
      chat_id: chatId,
      kind: chat.kind,
      title: chat.title,
      status,
      mentions: unreadMentions(JSON.stringify(mentions), lastRead),
      top_seq: topSeq,
      top_preview: preview,
      chat_pts: chatPts,
      last_read_seq: lastRead,
      peer_read_seq: Math.max(cur?.peer_read_seq ?? 0, peerRead),
      pinned_rank: cur?.pinned_rank ?? null,
      muted_until: cur?.muted_until ?? 0,
      draft,
    },
    changes,
    calls,
  }
}

/** 要记进最近通话的：一对一通话的记录；群组通话结束时通话记录被改写，加入过的人各记一条 */
function callLog(ev: ChatEvent, chatId: string, selfId: string): CallLog | null {
  const m = ev.message
  if (m.kind !== 'service') return null
  if (ev.type === 'new_message' && m.action.type === 'call') {
    const peer = parsePrivateChatId(chatId)?.find((id) => id !== selfId)
    if (!peer) return null
    const { call_id, result, duration = 0 } = m.action
    return { call_id, chat_id: chatId, seq: m.seq, peer_id: peer, caller_id: m.sender_id, result, duration, date: m.date }
  }
  if (ev.type === 'update_message' && m.action.type === 'group_call' && m.action.joined?.includes(selfId)) {
    const { call_id, duration = 0 } = m.action
    return {
      call_id,
      chat_id: chatId,
      seq: m.seq,
      peer_id: m.sender_id,
      caller_id: m.sender_id,
      result: 'ended',
      duration,
      date: m.date + duration * 1000,
    }
  }
  return null
}
