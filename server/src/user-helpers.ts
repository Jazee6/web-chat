// UserDO 的表结构迁移、行类型与纯转换函数（保持 UserDO 主文件聚焦连接、方法与状态同步）
import {
  HEARTBEAT_MS,
  isMissedCall,
  summarizeMedia,
  type ChatKind,
  type Dialog,
  type DialogPreview,
  type DialogStatus,
  type Draft,
  type Message,
  type Method,
  type MethodParams,
  type MethodResults,
  type Presence,
  type Relation,
  type SavedSticker,
  type ServerFrame,
  type StickerChange,
} from 'shared/protocol'
import { safeSlice } from 'shared/text'
import { COOKIE_CACHE_MAX_AGE } from './auth/options'
import type { Result } from './result'

/** Worker 鉴权后写入的身份 header；Worker 总是覆盖客户端传来的同名 header */
export const USER_HEADER = 'X-Chat-User-Id'
export const DEVICE_HEADER = 'X-Chat-Device-Id'
/** 连接来源（JSON，经 encodeURIComponent），由 Worker 取自 request.cf 与 CF-Connecting-IP */
export const LOCATION_HEADER = 'X-Chat-Location'

export type DeviceLocation = { ip: string | null; country: string | null; city: string | null }

const PREVIEW_LENGTH = 100
/** 超过这么久没有心跳的连接不算在线（设备休眠时可能收不到页面隐藏事件） */
export const STALE_MS = HEARTBEAT_MS * 2.5
export const WATCH_CONCURRENCY = 6
const DAY_MS = 24 * 60 * 60 * 1000
/** 移除记录的保留时长：被移除的设备凭 cookie 缓存还能通过 Worker 校验，期间由 UserDO 拒绝连接 */
export const REVOKED_TTL_MS = COOKIE_CACHE_MAX_AGE * 1000 * 2
/** 推送在推送服务最多保留一天，设备离线更久就丢弃 */
export const PUSH_TTL_S = 24 * 60 * 60
/** 运行时拒绝过深的调用链时的错误信息（D1 的前面还有 D1_ERROR:） */
export const DEPTH_LIMIT = 'Subrequest depth limit exceeded'

/** 精确的在线状态（隐私规则应用之前） */
export type ExactPresence = Extract<Presence, { status: 'online' | 'offline' }>

/**
 * WebSocket 附件，跨休眠保留（约 2KB 上限）。visible / viewing 由客户端经 presence.update 上报；
 * hidden_at 为最近一次从可见变为不可见的时间（从未可见过为 0），用来得出最后上线时间，切换标签页因此不写库
 */
export type Attachment = {
  user_id: string
  device_id: string
  since: number
  visible: boolean
  hidden_at: number
  viewing: string[]
} & DeviceLocation

/** 本应用附加的设备状态；设备本身（session）由 better-auth 存在 D1 */
export type DeviceRow = {
  id: string
  last_active_at: number
  ip: string | null
  country: string | null
  city: string | null
  revoked_at: number | null
  /** 推送订阅（PushSubscriptionKeys 的 JSON），本机不接收推送时为 NULL */
  push: string | null
}

export type SessionRow = { id: string; userAgent: string | null; ipAddress: string | null; createdAt: string }

export type DialogRow = {
  chat_id: string
  kind: ChatKind
  title: string | null
  status: DialogStatus
  pts: number
  top_seq: number
  top_preview: string | null
  chat_pts: number
  last_read_seq: number
  peer_read_seq: number
  pinned_rank: number | null
  muted_until: number
  /** Draft 的 JSON；没有草稿为 NULL */
  draft: string | null
  /** 未读提及的 seq（number[] 的 JSON，升序）；没有为 NULL */
  mentions: string | null
}

/** contact / blocked 为 0 或 1；两者都为 0 的行是墓碑 */
export type RelationRow = { user_id: string; contact: number; alias: string | null; blocked: number; pts: number }

/** 我的贴纸：removed 为 1 的行是墓碑（对象不删除，见 ADR-0012） */
export type StickerRow = Omit<SavedSticker, 'type'> & { removed: number; pts: number }

/**
 * 自己当前的通话（meta 的 call 键）：主叫方发起、被叫方响铃或接听时写入，结束时删除。
 * device_id 为通话所在的设备，来电还在响铃时为 null；信令据此只转给这台设备
 */
export type CallMeta = { chat_id: string; call_id: string; device_id: string | null }

/** meta 里等 Alarm 重发的通知：通话所在的设备断开了；自己的设备有变化（告诉所有秘密聊天） */
export const GONE_KEY = 'retry_gone'
export const ANNOUNCE_KEY = 'retry_announce'
export type RetryKey = typeof GONE_KEY | typeof ANNOUNCE_KEY
export type Retry = { user_id: string; at: number; attempts: number; call?: CallMeta & { device_id: string } }
/** 每次间隔翻倍，一共约 17 分钟 */
export const MAX_RETRIES = 10

/** 留到 Alarm 里重做的请求：回复到原来的连接 */
export type Deferred = { ws: WebSocket; id: number; m: Method; p: unknown }

export type Handlers = {
  [M in Method]: (me: Attachment, p: MethodParams<M>, ws: WebSocket) => Promise<Result<MethodResults[M]>>
}

/** 表结构迁移：第 i 项把版本 i 升到 i + 1，见 sql.ts 的 migrate */
export const USER_MIGRATIONS = [
  // v1
  [
    // 刻意不建二级索引：对话数很少，WHERE pts > ? 全表扫描只消耗读额度
    `CREATE TABLE dialogs (
      chat_id       TEXT PRIMARY KEY,
      kind          TEXT NOT NULL,
      title         TEXT,
      status        TEXT NOT NULL,
      pts           INTEGER NOT NULL,
      top_seq       INTEGER NOT NULL,
      top_preview   TEXT,
      chat_pts      INTEGER NOT NULL,
      last_read_seq INTEGER NOT NULL DEFAULT 0,
      peer_read_seq INTEGER NOT NULL DEFAULT 0,
      pinned_rank   INTEGER,
      muted_until   INTEGER NOT NULL DEFAULT 0,
      draft         TEXT,
      mentions      TEXT
    ) STRICT, WITHOUT ROWID`,
    // 账号设置：每项一行，pts 为最后一次变化时的 user_pts
    `CREATE TABLE settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      pts   INTEGER NOT NULL
    ) STRICT, WITHOUT ROWID`,
    // 设备最后活跃时间与最近一次连接的位置，断开时写入；revoked_at 为移除时间；push 为推送订阅
    `CREATE TABLE devices (
      id             TEXT PRIMARY KEY,
      last_active_at INTEGER NOT NULL,
      ip             TEXT,
      country        TEXT,
      city           TEXT,
      revoked_at     INTEGER,
      push           TEXT
    ) STRICT, WITHOUT ROWID`,
    // 账号级的零散状态（最后上线时间等），不参与同步
    `CREATE TABLE meta (
      key   TEXT PRIMARY KEY,
      value ANY
    ) STRICT, WITHOUT ROWID`,
    // 与其他用户的关系：联系人（及备注名）与拉黑，每个对方一行。
    // 取消联系人、解除拉黑后行保留为墓碑，供其他设备同步删除
    `CREATE TABLE relations (
      user_id TEXT PRIMARY KEY,
      contact INTEGER NOT NULL,
      alias   TEXT,
      blocked INTEGER NOT NULL,
      pts     INTEGER NOT NULL
    ) STRICT, WITHOUT ROWID`,
    // 最近通话：来自通话记录，只增不改；超过 MAX_RECENT_CALLS 的删掉，不留墓碑（客户端按同样的规则删）
    `CREATE TABLE calls (
      call_id   TEXT PRIMARY KEY,
      chat_id   TEXT NOT NULL,
      seq       INTEGER NOT NULL,
      peer_id   TEXT NOT NULL,
      caller_id TEXT NOT NULL,
      result    TEXT NOT NULL,
      duration  INTEGER NOT NULL,
      date      INTEGER NOT NULL,
      pts       INTEGER NOT NULL
    ) STRICT, WITHOUT ROWID`,
    // 我的贴纸：key 为贴纸在 s/ 下的键（可能是别人添加的，从贴纸消息添加时引用同一个对象）。
    // 移除后行保留为墓碑，供其他设备同步删除；再次添加时复活
    `CREATE TABLE stickers (
      key       TEXT PRIMARY KEY,
      mime      TEXT NOT NULL,
      w         INTEGER NOT NULL,
      h         INTEGER NOT NULL,
      size      INTEGER NOT NULL,
      thumbhash TEXT NOT NULL,
      added_at  INTEGER NOT NULL,
      removed   INTEGER NOT NULL,
      pts       INTEGER NOT NULL
    ) STRICT, WITHOUT ROWID`,
    // 秘密聊天的 KeyPackage：每台设备几个一次性的（领走即删）与一个可重复使用的最后备用（last_resort = 1）
    `CREATE TABLE key_packages (
      device_id   TEXT NOT NULL,
      ref         TEXT NOT NULL,
      data        TEXT NOT NULL,
      last_resort INTEGER NOT NULL,
      PRIMARY KEY (device_id, ref)
    ) STRICT, WITHOUT ROWID`,
  ],
  // v2：从图片添加的贴纸记下标签页生成的 random_id，换 Leader 时重新上传、重放的请求据此不再添加第二张。
  // 行数很少（上限 200 张加墓碑），不建索引
  ['ALTER TABLE stickers ADD COLUMN random_id INTEGER'],
] as const

/** 隐藏最后上线时间时给出的大致范围：在线与 3 天内都是 recently */
export function approximate(presence: Presence, now = Date.now()): Presence {
  if (presence.status === 'online') return { status: 'recently' }
  if (presence.status !== 'offline') return presence
  const ago = now - presence.last_seen
  if (presence.last_seen > 0 && ago <= 3 * DAY_MS) return { status: 'recently' }
  if (presence.last_seen > 0 && ago <= 7 * DAY_MS) return { status: 'week' }
  if (presence.last_seen > 0 && ago <= 30 * DAY_MS) return { status: 'month' }
  return { status: 'long' }
}

/** 不应自动清空之前未读消息的系统服务消息（通话记录、群组通话、后台自动设备维护） */
export function isNonReadClearingService(m: Message): boolean {
  return m.kind === 'service' && (m.action.type === 'call' || m.action.type === 'group_call' || m.action.type === 'secret_devices')
}

/** 自己作为被叫方没接到的通话的记录 */
export function missedBy(m: Message, selfId: string): boolean {
  return m.kind === 'service' && m.action.type === 'call' && m.sender_id !== selfId && isMissedCall(m.action.result)
}

/** 服务消息决定自己在群里的身份：被拉进来即成员，退出或被移除即只读 */
export function addsMe(m: Message, selfId: string): boolean {
  return m.kind === 'service' && m.action.type === 'members_add' && m.action.user_ids.includes(selfId)
}

export function nextStatus(status: DialogStatus, m: Message, selfId: string): DialogStatus {
  if (m.kind !== 'service') return status
  const a = m.action
  switch (a.type) {
    case 'chat_create':
    case 'members_add':
      return m.sender_id === selfId || a.user_ids.includes(selfId) ? 'member' : status
    case 'member_remove':
      return a.user_id === selfId ? 'left' : status
    case 'member_leave':
      return m.sender_id === selfId ? 'left' : status
    case 'member_join':
      return m.sender_id === selfId ? 'member' : status
    case 'title_edit':
    case 'message_pin':
    case 'call':
    case 'group_call':
    case 'secret_create':
    case 'secret_devices':
      return status
  }
}

export function toPreview(m: Message): DialogPreview {
  const base = { sender_id: m.sender_id, date: m.date }
  switch (m.kind) {
    case 'text':
      return { ...base, kind: 'text', text: safeSlice(m.text, PREVIEW_LENGTH) }
    case 'media':
      return { ...base, ...summarizeMedia(m.media) }
    case 'service':
      return { ...base, kind: 'service', action: m.action }
    case 'recalled':
      return { ...base, kind: 'recalled' }
    case 'cipher':
      return { ...base, kind: 'cipher', cipher: m.cipher }
  }
}

export function toSticker(row: StickerRow): SavedSticker {
  const { key, mime, w, h, size, thumbhash, added_at } = row
  return { type: 'sticker', key, mime, w, h, size, thumbhash, added_at }
}

export function toStickerChange(row: StickerRow): StickerChange {
  return { key: row.key, sticker: row.removed ? null : toSticker(row) }
}

export function toRelation(row: RelationRow): Relation {
  return { user_id: row.user_id, contact: row.contact === 1, alias: row.alias, blocked: row.blocked === 1 }
}

export function toDialog(row: DialogRow): Dialog {
  return {
    chat_id: row.chat_id,
    kind: row.kind,
    title: row.title,
    status: row.status,
    pts: row.pts,
    top_seq: row.top_seq,
    top_preview: row.top_preview ? (JSON.parse(row.top_preview) as DialogPreview) : null,
    chat_pts: row.chat_pts,
    last_read_seq: row.last_read_seq,
    peer_read_seq: row.peer_read_seq,
    pinned_rank: row.pinned_rank,
    muted_until: row.muted_until,
    draft: row.draft ? (JSON.parse(row.draft) as Draft) : null,
    unread_mentions: row.mentions ? (JSON.parse(row.mentions) as number[]) : [],
  }
}

/** 已读位置之后的提及（升序 JSON）；没有了为 null */
export function unreadMentions(json: string | null, lastRead: number): string | null {
  const seqs = json ? (JSON.parse(json) as number[]).filter((seq) => seq > lastRead).sort((a, b) => a - b) : []
  return seqs.length > 0 ? JSON.stringify(seqs) : null
}

export function reply(ws: WebSocket, id: number, res: Result<unknown>) {
  send(ws, res.ok ? { t: 'res', id, ok: true, r: res.r } : { t: 'res', id, ok: false, e: res.e, user_ids: res.user_ids })
}

export function send(ws: WebSocket, frame: ServerFrame) {
  try {
    ws.send(JSON.stringify(frame))
  } catch {
    // 连接正在关闭
  }
}

const NO_LOCATION: DeviceLocation = { ip: null, country: null, city: null }

/** header 由 Worker 写入；本地开发与测试直连 DO 时没有 */
export function parseLocation(raw: string | null): DeviceLocation {
  if (!raw) return NO_LOCATION
  try {
    const value = JSON.parse(decodeURIComponent(raw)) as Record<string, unknown>
    const str = (x: unknown) => (typeof x === 'string' && x ? x.slice(0, 64) : null)
    return { ip: str(value.ip), country: str(value.country), city: str(value.city) }
  } catch {
    return NO_LOCATION
  }
}
