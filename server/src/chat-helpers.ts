// ChatDO 的表结构迁移、行/状态类型与纯辅助函数（保持 ChatDO 主文件聚焦状态机与 RPC 方法）
import {
  REACTIONS,
  summarizeMedia,
  type CallResult,
  type CallSlot,
  type ChatEvent,
  type ChatKind,
  type ForwardFrom,
  type LinkPreview,
  type Media,
  type MemberRole,
  type Message,
  type MessageBody,
  type MessageEntity,
  type PinExcerpt,
  type ReactionEmoji,
  type Reactions,
  type SecretDevice,
  type ServiceAction,
} from 'shared/protocol'
import { safeSlice } from 'shared/text'
import { mediaKeys } from './media'

export const FANOUT_CONCURRENCY = 6
export const BLOCK_KEY = 'block:'
/** info 里邀请链接令牌的键 */
export const INVITE_KEY = 'invite'
/** info 里进行中的一对一通话的键 */
export const CALL_KEY = 'call'
/** info 里进行中的群组通话的键 */
export const GROUP_CALL_KEY = 'group_call'
/** info 里秘密聊天的成员状态（纪元、组里的设备、要重新加入的设备）的键 */
export const SECRET_KEY = 'secret'
/** info 里秘密聊天一方现有设备的键前缀：devices:{user_id} */
export const DEVICES_KEY = 'devices:'
/** info 里秘密聊天已被删除的标记：消息与提交都已删掉，只留成员用于扇出删除 */
export const DELETED_KEY = 'deleted'
/** info 里私聊 ChatDO（p:min:max）登记的当前活跃秘密聊天 ID：保证每对用户同时最多一个秘密聊天并与拉黑联动 */
export const SECRET_SLOT_KEY = 'secret_chat'
/** info 里占下这个槽位的时间 */
export const SECRET_SLOT_AT_KEY = 'secret_chat_at'
/** 占着槽位的秘密聊天多久还没建出来就算失败了，可以让给别的 */
export const SECRET_SLOT_GRACE_MS = 60_000
/** 一次最多返回多少个提交 */
export const COMMITS_PAGE = 100
const RETRY_BASE_MS = 1000
const RETRY_MAX_MS = 60 * 60 * 1000
/** 重试队列里的事件最多保留多久：UserDO 连续失败这么久基本是代码问题，丢弃并记日志 */
export const OUTBOX_TTL_MS = 7 * 24 * 60 * 60 * 1000
/** Alarm 重试时一次 RPC 最多合并多少行 */
export const OUTBOX_BATCH = 50
/** 置顶服务消息里记下的被置顶文本最多多少个字符 */
const EXCERPT_LENGTH = 100

/**
 * 消息行。秘密聊天的消息（kind = cipher）：text 为密文，media 为加密后上传的对象键（string[] 的 JSON，撤回与删除时据此删除），
 * reactions 为 user_id → 加密的回应
 */
export type MessageRow = {
  seq: number
  pts: number
  sender_id: string
  random_id: number
  date: number
  kind: string
  text: string | null
  /** 文本消息的提及（MessageEntity[] 的 JSON）；没有为 NULL */
  entities: string | null
  /** 媒体消息的 media（JSON） */
  media: string | null
  action: string | null
  reply_to: number | null
  edit_date: number | null
  /** 回应（Reactions 的 JSON）；没有回应为 NULL */
  reactions: string | null
  /** 置顶的时间；没有置顶为 NULL */
  pinned_at: number | null
  /** 转发来源（ForwardFrom 的 JSON）；不是转发来的为 NULL */
  fwd_from: string | null
  /** 链接预览（LinkPreview 的 JSON），只有纯链接的文本消息可能有；没有为 NULL */
  preview: string | null
}

/** left_seq 不为 null 表示前成员：可以读到这条（自己离开的服务消息）为止；last_read_seq 只在私聊中维护 */
export type Member = { role: MemberRole; joined_at: number; left_seq: number | null; last_read_seq: number }
export type MemberRow = Member & { user_id: string }

/** 待重试的扇出事件，按入队顺序（id）投递 */
export type OutboxRow = { id: number; user_id: string; events: string; created_at: number }
/** 每个有待重试事件的用户一行：重试次数与下次重试时间，入队、提前、退避都只写这 1 行 */
export type RetryRow = { user_id: string; attempts: number; next_at: number }

/**
 * 进行中（响铃或已接听）的一对一通话，存在 info 的 call 键里：ChatDO 没有长连接，空闲后会被逐出。
 * caller_device / callee_device 为通话所在的设备（被叫方接听前为 null）。
 * caller_lost_at / callee_lost_at 分别记录两端断线时间，防止双方先后断线再单方重连时另一端永不超时；
 * lost_at 保留为两者中最早的断线时间（向后兼容已有 JSON）。
 */
export type CallState = {
  call_id: string
  caller_id: string
  callee_id: string
  caller_device: string
  callee_device: string | null
  started_at: number
  accepted_at: number | null
  deadline: number | null
  lost_at: number | null
  caller_lost_at?: number | null
  callee_lost_at?: number | null
}

/**
 * 群组通话的一个参与者。session_id 为他在 SFU 上的 session（第一次发布或拉取时才建），
 * tracks 为已发布的媒体（SFU 上的 track 名与他那端收发器的 mid）。lost_at 为所在设备断开的时间，CALL_GRACE_MS 内没认领回来即离开
 */
export type GroupParticipant = {
  device_id: string
  /** 每次加入不同：重新加入之前发出的 SFU 操作据此作废（旧版本写下的没有） */
  join?: string
  session_id: string | null
  tracks: Partial<Record<CallSlot, { name: string; mid: string }>>
  muted: boolean
  joined_at: number
  lost_at: number | null
}

/** 进行中的群组通话，存在 info 的 group_call 键里（每次变化 1 行写入）。seq 为通话记录，joined 为加入过的人 */
export type GroupCallState = {
  call_id: string
  started_by: string
  started_at: number
  seq: number
  joined: string[]
  participants: Record<string, GroupParticipant>
}

/** 秘密聊天的成员状态，存在 info 的 secret 键里：当前纪元、组里的设备、要先移除再重新加入的设备 */
export type SecretMeta = { epoch: number; leaves: SecretDevice[]; resets: string[] }

export type CommitRow = {
  epoch: number
  sender_id: string
  device_id: string
  date: number
  data: string | null
  welcome: string | null
  /** SecretDevice[] 的 JSON */
  adds: string
  /** device_id[] 的 JSON */
  removes: string
}

/**
 * 扇出给成员 UserDO 的事件：会话事件，私聊中对方的已读位置（不占 chat_pts），
 * 以及秘密聊天被删除（双方的对话一并删除）
 */
export type FanoutEvent = ChatEvent | { type: 'peer_read'; max_seq: number } | { type: 'chat_deleted' }

/** 扇出时随事件一起带给成员 UserDO 的会话资料，用于维护对话行 */
export type ChatSnapshot = { kind: ChatKind; title: string | null }

/**
 * 发送的内容：文本（可带提及与链接预览，链接预览由 UserDO 校验），或已上传的媒体（相册或一个文件）。
 * 转发来的带 fwd_from：提及原样保留（指向别的会话的人），但不算提及
 */
export type Content = ({ text: string; entities?: MessageEntity[]; preview?: LinkPreview } | { media: Media[] }) & {
  fwd_from?: ForwardFrom
}

/** 产生一条消息的写操作的结果；发起者的 UserDO 据此更新自己的对话行 */
export type Wrote = { message: Message; chat: ChatSnapshot }

export function retryDelay(attempts: number): number {
  return Math.min(RETRY_BASE_MS * 2 ** attempts, RETRY_MAX_MS)
}

/** 表结构迁移：第 i 项把版本 i 升到 i + 1，见 sql.ts 的 migrate */
export const CHAT_MIGRATIONS = [
  // v1
  [
    `CREATE TABLE info (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    ) STRICT, WITHOUT ROWID`,
    `CREATE TABLE members (
      user_id       TEXT PRIMARY KEY,
      role          TEXT NOT NULL,
      joined_at     INTEGER NOT NULL,
      left_seq      INTEGER,
      last_read_seq INTEGER NOT NULL DEFAULT 0
    ) STRICT, WITHOUT ROWID`,
    `CREATE TABLE messages (
      seq       INTEGER PRIMARY KEY,
      pts       INTEGER NOT NULL,
      sender_id TEXT NOT NULL,
      random_id INTEGER NOT NULL,
      date      INTEGER NOT NULL,
      kind      TEXT NOT NULL,
      text      TEXT,
      entities  TEXT,
      media     TEXT,
      action    TEXT,
      reply_to  INTEGER,
      edit_date INTEGER,
      reactions TEXT,
      pinned_at INTEGER,
      fwd_from  TEXT,
      preview   TEXT
    ) STRICT`,
    'CREATE INDEX messages_by_pts ON messages(pts)',
    // 部分索引：只有置顶着的消息进索引，置顶与取消置顶各多写 1 行，其余写入不受影响
    'CREATE INDEX messages_pinned ON messages(pinned_at) WHERE pinned_at IS NOT NULL',
    // 秘密聊天的提交：每个纪元一行，按纪元取
    `CREATE TABLE commits (
      epoch     INTEGER PRIMARY KEY,
      sender_id TEXT NOT NULL,
      device_id TEXT NOT NULL,
      date      INTEGER NOT NULL,
      data      TEXT,
      welcome   TEXT,
      adds      TEXT NOT NULL,
      removes   TEXT NOT NULL
    ) STRICT`,
    `CREATE TABLE fanout_outbox (
      id       INTEGER PRIMARY KEY,
      user_id  TEXT NOT NULL,
      events   TEXT NOT NULL,
      attempts INTEGER NOT NULL,
      next_at  INTEGER NOT NULL
    ) STRICT`,
  ],
  // v2：同一用户的事件按顺序重试，重试状态按用户存一行（fanout_retry）；
  // 事件行记下入队时间，超过 OUTBOX_TTL_MS 丢弃，已有的行从迁移时算起
  [
    `CREATE TABLE fanout_retry (
      user_id  TEXT PRIMARY KEY,
      attempts INTEGER NOT NULL,
      next_at  INTEGER NOT NULL
    ) STRICT, WITHOUT ROWID`,
    'INSERT INTO fanout_retry (user_id, attempts, next_at) SELECT user_id, max(attempts), min(next_at) FROM fanout_outbox GROUP BY user_id',
    'ALTER TABLE fanout_outbox ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0',
    'UPDATE fanout_outbox SET created_at = unixepoch() * 1000',
    'ALTER TABLE fanout_outbox DROP COLUMN attempts',
    'ALTER TABLE fanout_outbox DROP COLUMN next_at',
  ],
] as const

export const service = (action: ServiceAction): MessageBody => ({ kind: 'service', action })

/** 消息行上的媒体对象键：媒体消息取自 media，秘密聊天的消息里 media 本身就是键的列表 */
export function rowKeys(row: MessageRow): string[] {
  if (!row.media) return []
  return row.kind === 'cipher' ? (JSON.parse(row.media) as string[]) : mediaKeys(JSON.parse(row.media) as Media[])
}

/** 服务端自己写的服务消息（秘密聊天的设备加入）用的 random_id：不会被客户端重放，只需与发送者的其他 random_id 不撞 */
export function randomSafeInt(): number {
  const [hi, lo] = crypto.getRandomValues(new Uint32Array(2))
  return (hi! & 0x1fffff) * 2 ** 32 + lo!
}

/** 挂断的结果：接通后是结束；响铃中主叫方挂断是取消，被叫方挂断是拒绝 */
export function hangUpResult(c: CallState, userId: string): CallResult {
  if (c.accepted_at !== null) return 'ended'
  return userId === c.caller_id ? 'canceled' : 'declined'
}

/** 这台设备是不是通话所在的设备 */
export function onDevice(c: CallState, userId: string, deviceId: string): boolean {
  return userId === c.caller_id ? c.caller_device === deviceId : userId === c.callee_id && c.callee_device === deviceId
}

/** 计算一对一通话最早的断线时间（兼容旧状态中仅有 lost_at 的情况） */
export function earliestLostAt(c: CallState): number | null {
  const times = [c.caller_lost_at, c.callee_lost_at].filter((t): t is number => typeof t === 'number')
  if (times.length > 0) return Math.min(...times)
  // 旧数据无分端字段时退回 lost_at
  return c.caller_lost_at === undefined && c.callee_lost_at === undefined ? c.lost_at : null
}

/** 通话记录的 random_id：由通话 ID 确定性生成（取前 6 字节），重复结束不会写出第二条记录 */
export function callRandomId(callId: string): number {
  const bytes = Uint8Array.from(atob(callId.slice(0, 8).replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
  return bytes.reduce((n, b) => n * 256 + b, 0)
}

/** 被置顶消息的摘要：文本截断，媒体消息见 summarizeMedia */
export function excerpt(row: MessageRow): PinExcerpt {
  if (row.kind === 'text') return { kind: 'text', text: safeSlice(row.text!, EXCERPT_LENGTH) }
  return summarizeMedia(JSON.parse(row.media!) as Media[])
}

/** 比较邀请令牌，耗时与内容无关 */
export function sameToken(a: string, b: string): boolean {
  const enc = new TextEncoder()
  const x = enc.encode(a)
  const y = enc.encode(b)
  return x.byteLength === y.byteLength && crypto.subtle.timingSafeEqual(x, y)
}

/** 把 userId 的回应改成 emoji（null 为取消），返回新的 JSON：按 REACTIONS 的顺序，没有回应时为 null */
export function setReaction(cur: Reactions, userId: string, emoji: ReactionEmoji | null): string | null {
  const next: Reactions = {}
  for (const e of REACTIONS) {
    const ids = (cur[e] ?? []).filter((id) => id !== userId)
    if (e === emoji) ids.push(userId)
    if (ids.length > 0) next[e] = ids
  }
  return Object.keys(next).length > 0 ? JSON.stringify(next) : null
}
