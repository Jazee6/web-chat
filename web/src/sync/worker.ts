// 同步 Worker 入口：只在 Leader 标签页中运行。持有本地库（SQLite + OPFS）与唯一的 WebSocket，
// 通过 BroadcastChannel 为所有标签页服务。见 docs/architecture/07-client.md
import sqlite3InitModule, { type Database, type SAHPoolUtil, type Sqlite3Static } from '@sqlite.org/sqlite-wasm'
import { PROTOCOL_PARAM, PROTOCOL_VERSION } from 'shared/protocol'
import { deleteBlobs, sweepBlobs, wipeBlobs } from './blobs'
import { POOL_DIRECTORY } from './local-data'
import {
  CHANNEL,
  OpFailure,
  type CallMessage,
  type InitMessage,
  type Op,
  type OpError,
  type Ops,
  type LeaderMessage,
  type TabMessage,
  type WorkerMessage,
} from './bridge'
import { BUILD } from '@/lib/build'
import { Connection, OfflineError } from './connection'
import { Engine } from './engine'
import { wipeWrapKey } from './secret/wrap'
import { Store, intact, migrate } from './store'

/** 上一任 Leader 的 Worker 可能还没释放 OPFS 句柄，安装 VFS 时带退避重试 */
const POOL_INSTALL_ATTEMPTS = 8
/** 没问到 session 为什么结束时，隔多久再问 */
const ENDED_RETRY_MS = 5000

type Runtime = { pool: SAHPoolUtil; db: Database; store: Store; conn: Connection; engine: Engine }
type OpHandlers = { [O in Op]: (rt: Runtime, args: Ops[O]['args'], tab: string) => Ops[O]['result'] | Promise<Ops[O]['result']> }

const channel = new BroadcastChannel(CHANNEL)
let runtime: Runtime | null = null
/** 本地库已删除或关闭，等标签页重新加载 */
let stopped = false
let restarting = false
/** 启动失败：之后打开的标签页也要知道 */
let failed = false

function post(message: WorkerMessage) {
  channel.postMessage(message)
}

channel.onmessage = (e: MessageEvent<TabMessage | WorkerMessage>) => {
  const message = e.data
  if (message.k !== 'call' || stopped) return
  if (failed) {
    post({ k: 'failed' })
    return
  }
  // 新旧版本的标签页同时开着：不处理另一个构建的请求，请较旧的一方重载。
  // 本 Worker 较旧时照样为同一构建的标签页服务，直到它们重载（通话中的标签页要等通话结束）
  if (message.build !== BUILD) {
    post({ k: 'outdated', newest: Math.max(message.build, BUILD) })
    return
  }
  // 还没就绪（本地库还没打开，或丢失后正在换新的 Worker）的请求不处理：标签页收到 ready 后会全部重放
  if (runtime) void handle(message)
}

addEventListener('message', (e: MessageEvent<InitMessage>) => {
  if (e.data.k !== 'init') return
  start(e.data.userId).catch((err: unknown) => {
    console.error('sync worker failed to start', err)
    failed = true
    post({ k: 'failed' })
  })
})

// 出错时检查本地库还在不在：浏览器可能在运行中清掉 OPFS（实测在无痕式上下文里闲置后发生），
// 之后每次写入都会失败，连接却仍然在线，收到的更新全部丢掉
addEventListener('error', checkIntact)
addEventListener('unhandledrejection', checkIntact)

/**
 * 本地库丢失时：断开连接、关闭本地库，请 Leader 标签页换一个新的 Worker。
 * 新 Worker 像首次登录一样建库并全量同步，就绪后广播 ready，各标签页重放请求并重新告知状态；
 * 发件箱随本地库一起丢失。期间收到的请求不再处理，由标签页在 ready 后重放
 */
function checkIntact() {
  if (!runtime || stopped || restarting || intact(runtime.db)) return
  restarting = true
  const { conn, db, engine, store } = runtime
  runtime = null
  engine.dispose()
  store.dispose()
  conn.stop()
  try {
    db.close()
  } catch {
    // 文件已经不在
  }
  postMessage({ k: 'restart' } satisfies LeaderMessage)
}

async function start(userId: string) {
  const sqlite3 = await sqlite3InitModule()
  const pool = await installPool(sqlite3)
  const file = `/u-${userId}.sqlite3`
  // 换了账号：删除其他用户的本地库
  for (const name of pool.getFileNames()) if (!name.startsWith(file)) pool.unlink(name)
  const db = new pool.OpfsSAHPoolDb(file)
  if (!migrate(db)) {
    // 更新的版本已经迁移过本地库：不碰它，请 Leader 标签页重载
    db.close()
    postMessage({ k: 'outdated' } satisfies LeaderMessage)
    return
  }

  const store = new Store(
    db,
    userId,
    (topics) => post({ k: 'changed', topics }),
    // 删会话、发出的消息推回来时删掉的发件箱条目：暂存的文件随之删除，不必等下次启动的 sweepBlobs
    (randomIds) => {
      for (const id of randomIds) void deleteBlobs(id)
    },
  )
  store.scheduleMuteExpiry()
  // 发件箱里已经没有的待上传文件（换了账号、表结构重建、入队前崩溃）
  await sweepBlobs(new Set(store.allOutbox().map((row) => row.random_id)))
  const url = new URL('/ws', location.origin)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.searchParams.set(PROTOCOL_PARAM, String(PROTOCOL_VERSION))
  const conn: Connection = new Connection(url.href, {
    onOpen: () => void engine.onOpen(),
    onUpdates: (updates) => engine.onUpdates(updates),
    onEvents: (events) => engine.onEvents(events),
    onStatus: (status) => post({ k: 'status', status }),
    onHandshakeFailures: () => void checkSession(),
    onRevoked: () => void revoked(),
    onOutdated: () => post({ k: 'outdated', newest: Infinity }),
  })
  const engine = new Engine(store, conn, userId, post)
  runtime = { pool, db, store, conn, engine }

  post({ k: 'ready', build: BUILD })
  conn.start()
}

async function installPool(sqlite3: Sqlite3Static): Promise<SAHPoolUtil> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await sqlite3.installOpfsSAHPoolVfs({ directory: POOL_DIRECTORY })
    } catch (e) {
      if (attempt + 1 >= POOL_INSTALL_ATTEMPTS) throw e
      await new Promise((resolve) => setTimeout(resolve, 100 * 2 ** attempt))
    }
  }
}

async function handle({ tab, id, op, args }: CallMessage) {
  try {
    const value = await run(op, args, tab)
    post({ k: 'result', tab, id, ok: true, value })
  } catch (e) {
    post({ k: 'result', tab, id, ok: false, error: toOpError(e), userIds: e instanceof OpFailure ? e.userIds : undefined })
    checkIntact()
  }
}

const handlers: OpHandlers = {
  query: ({ engine }, args) => engine.query(args),
  view: ({ engine }, args, tab) => engine.view(args, tab),
  presence: ({ engine }, args, tab) => engine.presence(args, tab),
  typing: ({ engine }, args) => engine.typing(args),
  markPlayed: ({ engine }, args) => engine.markPlayed(args),
  read: ({ engine }, args) => engine.read(args),
  loadOlder: ({ engine }, args) => engine.loadOlder(args),
  send: ({ engine }, args) => engine.send(args),
  retry: ({ engine }, args) => engine.retry(args),
  discard: ({ engine }, args) => engine.discard(args),
  releaseMedia: ({ engine }) => engine.releaseMedia(),
  editMessage: ({ engine }, args) => engine.editMessage(args),
  recallMessage: ({ engine }, args) => engine.recallMessage(args),
  react: ({ engine }, args) => engine.react(args),
  startSecretChat: ({ engine }, args) => engine.startSecretChat(args),
  safetyCode: ({ engine }, args) => engine.safetyCode(args),
  forward: ({ engine }, args) => engine.forward(args),
  pinMessage: ({ engine }, args) => engine.pinMessage(args),
  unpinMessage: ({ engine }, args) => engine.unpinMessage(args),
  resolveUser: ({ engine }, args) => engine.resolveUser(args),
  loadUser: ({ engine }, args) => engine.loadUser(args),
  createGroup: ({ engine }, args) => engine.createGroup(args),
  addMembers: ({ engine }, args) => engine.addMembers(args),
  removeMember: ({ engine }, args) => engine.removeMember(args),
  leaveChat: ({ engine }, args) => engine.leaveChat(args),
  editTitle: ({ engine }, args) => engine.editTitle(args),
  getInvite: ({ engine }, args) => engine.getInvite(args),
  resetInvite: ({ engine }, args) => engine.resetInvite(args),
  checkInvite: ({ engine }, args) => engine.checkInvite(args),
  joinChat: ({ engine }, args) => engine.joinChat(args),
  setSettings: ({ engine }, args) => engine.setSettings(args),
  deleteDialog: ({ engine }, args) => engine.deleteDialog(args),
  updateDialog: ({ engine }, args) => engine.updateDialog(args),
  saveDraft: ({ engine }, args) => engine.saveDraft(args),
  setContact: ({ engine }, args) => engine.setContact(args),
  removeContact: ({ engine }, args) => engine.removeContact(args),
  addSticker: ({ engine }, args) => engine.addSticker(args),
  removeSticker: ({ engine }, args) => engine.removeSticker(args),
  block: ({ engine }, args) => engine.block(args),
  unblock: ({ engine }, args) => engine.unblock(args),
  listDevices: ({ engine }) => engine.listDevices(),
  revokeDevice: ({ engine }, args) => engine.revokeDevice(args),
  revokeOtherDevices: ({ engine }) => engine.revokeOtherDevices(),
  setPush: ({ engine }, args) => engine.setPush(args),
  startCall: ({ engine }, args, tab) => engine.startCall(args, tab),
  acceptCall: ({ engine }, args, tab) => engine.acceptCall(args, tab),
  endCall: ({ engine }, args) => engine.endCall(args),
  signal: ({ engine }, args) => engine.signal(args),
  claimCall: ({ engine }, args, tab) => engine.claimCall(args, tab),
  callState: ({ engine }) => engine.callState(),
  joinGroupCall: ({ engine }, args) => engine.joinGroupCall(args),
  leaveGroupCall: ({ engine }, args) => engine.leaveGroupCall(args),
  publishGroupCall: ({ engine }, args) => engine.publishGroupCall(args),
  unpublishGroupCall: ({ engine }, args) => engine.unpublishGroupCall(args),
  pullGroupCall: ({ engine }, args) => engine.pullGroupCall(args),
  answerGroupCall: ({ engine }, args) => engine.answerGroupCall(args),
  layerGroupCall: ({ engine }, args) => engine.layerGroupCall(args),
  muteGroupCall: ({ engine }, args) => engine.muteGroupCall(args),
  groupCallOf: ({ engine }, args) => engine.groupCallOf(args),
  status: ({ conn }) => conn.currentStatus,
  wipe: (_rt, _args, tab) => wipe(tab),
  sessionEnded: async () => {
    await sessionEnded()
    return null
  },
}

function run<O extends Op>(op: O, args: unknown, tab: string): unknown {
  // BroadcastChannel 边界单点收窄：每个 Op 的实际参数与返回类型由 OpHandlers 静态检查
  return handlers[op](runtime!, args as Ops[O]['args'], tab)
}

/** 断开连接、停掉定时器、关闭本地库，此后不再处理任何请求 */
function shutDown({ db, store, conn, engine }: Runtime) {
  stopped = true
  runtime = null
  engine.dispose()
  store.dispose()
  conn.stop()
  db.close()
}

/** 退出登录或本设备被移除：删除本地库与密钥包装库，然后通知所有标签页 */
async function wipe(by: string | null, reason?: 'revoked') {
  if (stopped || !runtime) return null
  const { pool } = runtime
  shutDown(runtime)
  await pool.wipeFiles()
  await wipeBlobs()
  await wipeWrapKey()
  // 发起者自己负责跳转，其他标签页收到后重新加载
  post({ k: 'wiped', by, reason })
  return null
}

/** 本设备的 session 是不是被 IdP 结束的；问不到（离线、服务端出错）时为 null */
async function endedByIdp(deviceId: string | null): Promise<boolean | null> {
  if (!deviceId) return false
  try {
    const res = await fetch(`/api/auth/ended-by-idp/${encodeURIComponent(deviceId)}`, { credentials: 'same-origin' })
    return res.ok ? ((await res.json()) as { ended: boolean }).ended : null
  } catch {
    return null
  }
}

/**
 * session 已失效：被 IdP 结束的保留本地库，重新登录后接着用；其他情况（被移除、过期）删除。
 * 问不到原因时什么都不做并返回 false：删掉的秘密聊天找不回来，宁可稍后再问
 */
async function sessionEnded(reason?: 'revoked'): Promise<boolean> {
  if (stopped || !runtime) return true
  const ended = await endedByIdp(runtime.store.deviceId)
  if (ended === null) return false
  if (reason === 'revoked') await clearCookies()
  if (!ended) {
    await wipe(null, reason)
  } else if (runtime && !stopped) {
    shutDown(runtime)
    post({ k: 'signed_out' })
  }
  return true
}

/** 服务端以 CLOSE_REVOKED 断开了本设备，连接不会再重试：直到问到原因为止 */
async function revoked() {
  while (!(await sessionEnded('revoked'))) await new Promise((resolve) => setTimeout(resolve, ENDED_RETRY_MS))
}

/**
 * 清掉 cookie（session 已经没有了，sign-out 只删 cookie，不会跳 IdP 登出）。要在通知标签页之前：
 * 它们收到后会重新加载，cookie 缓存还在的话会再次连上并被关闭
 */
async function clearCookies() {
  try {
    await fetch('/api/auth/sign-out', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
  } catch {
    // 下次连上时仍会被关闭，届时再试
  }
}

/** 握手接连失败时确认登录状态：只有明确未登录才算，网络错误不算 */
async function checkSession() {
  try {
    const res = await fetch('/api/auth/get-session', { credentials: 'same-origin' })
    if (!res.ok) return
    if ((await res.json()) === null) await sessionEnded()
  } catch {
    // 离线
  }
}

function toOpError(e: unknown): OpError {
  if (e instanceof OpFailure) return e.code
  if (e instanceof OfflineError) return 'offline'
  console.error(e)
  return 'internal'
}
