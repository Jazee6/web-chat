// 标签页侧：Leader 选举，以及经 BroadcastChannel 调用同步 Worker。
// 见 docs/architecture/07-client.md § 线程模型
import { useSyncExternalStore } from 'react'
import { PRESENCE_RENEW_MS, type PushSubscriptionKeys } from 'shared/protocol'
import {
  CHANNEL,
  LEADER_LOCK,
  OpFailure,
  type CallMessage,
  type ConnectionStatus,
  type InitMessage,
  type Op,
  type Ops,
  type LeaderMessage,
  type TabMessage,
  type WorkerMessage,
} from './bridge'
import { BUILD } from '@/lib/build'
import { requestReload } from '@/lib/reload'
import { applyPresence, applyTyping, applyUpload, resetUploads } from './transient'
import type { Call, GroupCall } from 'shared/protocol'

export { OpFailure }

/** 本标签页的标识：通话在哪个标签页里靠它分辨 */
export const tabId = crypto.randomUUID()
const channel = new BroadcastChannel(CHANNEL)
let nextId = 1
const pending = new Map<number, { message: CallMessage; resolve: (value: never) => void; reject: (e: Error) => void }>()
const topicListeners = new Set<{ topics: Set<string>; notify: () => void }>()
const wipedListeners = new Set<(reason?: 'revoked') => void>()
const signedOutListeners = new Set<() => void>()
const readyListeners = new Set<() => void>()
const callListeners = new Set<(call: Call | null, tab: string | null) => void>()
const signalListeners = new Set<(callId: string, data: string) => void>()
const groupCallListeners = new Set<(chatId: string, call: GroupCall | null, mine: boolean, dropped: boolean) => void>()

/** 本标签页正在查看的会话：新 Leader 接任时重新告知 */
let viewing: string | null = null
/** 本机的推送订阅：新 Leader 接任时重新告知；undefined 表示本标签页还没取得 */
let push: PushSubscriptionKeys | null | undefined

let status: ConnectionStatus = 'connecting'
const statusListeners = new Set<() => void>()

/** 同步 Worker 启动失败：界面换成错误状态，等用户重试 */
let failed = false
const failedListeners = new Set<() => void>()
/** 本标签页是 Leader 时：换一个新的同步 Worker */
let respawn: (() => void) | null = null
/** 本标签页是 Leader、而同步 Worker 的脚本没能加载：替它回答其他标签页的请求 */
let workerBroken = false
/** 本标签页是 Leader 时：当前的同步 Worker 已经就绪 */
let workerReady = false

channel.onmessage = (e: MessageEvent<TabMessage | WorkerMessage>) => {
  const message = e.data
  switch (message.k) {
    case 'call':
      if (workerBroken) channel.postMessage({ k: 'failed' } satisfies WorkerMessage)
      return
    case 'retry':
      respawn?.()
      return
    case 'failed':
      setFailed(true)
      rejectPending()
      return
    case 'result': {
      if (message.tab !== tabId) return
      const call = pending.get(message.id)
      if (!call) return
      pending.delete(message.id)
      if (message.ok) call.resolve(message.value as never)
      else call.reject(new OpFailure(message.error, message.userIds))
      return
    }
    case 'changed':
      for (const listener of topicListeners) {
        if (message.topics.some((topic) => listener.topics.has(topic))) listener.notify()
      }
      return
    case 'status':
      setStatus(message.status)
      return
    case 'outdated':
      if (BUILD < message.newest) requestReload()
      return
    case 'ready':
      workerReady = true
      setFailed(false)
      resetUploads()
      // 同步 Worker 是更新的版本：本标签页的请求它不会处理
      if (message.build > BUILD) requestReload()
      // 新 Leader 就绪：重放还没有结果的请求（请求均为幂等），重新告知本标签页的状态，刷新连接状态
      for (const call of pending.values()) channel.postMessage(call.message)
      reportVisibility()
      if (viewing) void call('view', { chatId: viewing })
      if (push !== undefined) call('setPush', { subscription: push }).catch(() => {})
      void call('status', {}).then(setStatus)
      for (const listener of readyListeners) listener()
      return
    case 'presence':
      applyPresence(message.users)
      return
    case 'typing':
      applyTyping(message.chat_id, message.user_id, message.action)
      return
    case 'upload':
      applyUpload(message.random_id, message.progress)
      return
    case 'call_state':
      for (const listener of callListeners) listener(message.call, message.tab)
      return
    case 'call_signal':
      if (message.tab === tabId) for (const listener of signalListeners) listener(message.call_id, message.data)
      return
    case 'group_call':
      for (const listener of groupCallListeners) listener(message.chat_id, message.call, message.mine, message.dropped === true)
      return
    case 'wiped':
      if (message.by !== tabId) for (const listener of wipedListeners) listener(message.reason)
      return
    case 'signed_out':
      for (const listener of signedOutListeners) listener()
      return
  }
}

export function call<O extends Op>(op: O, args: Ops[O]['args']): Promise<Ops[O]['result']> {
  if (failed || workerBroken) return Promise.reject(new OpFailure('internal'))
  const message: CallMessage = { k: 'call', tab: tabId, build: BUILD, id: nextId++, op, args }
  return new Promise((resolve, reject) => {
    pending.set(message.id, { message, resolve, reject })
    channel.postMessage(message)
  })
}

function rejectPending() {
  for (const [id, entry] of pending) {
    pending.delete(id)
    entry.reject(new OpFailure('internal'))
  }
}

/** 标签页正在查看的会话；null 表示离开 */
export function setViewing(chatId: string | null) {
  viewing = chatId
  return call('view', { chatId })
}

/** 本机的推送订阅交给同步 Worker，由它在每次连接后上报；离线时 Worker 先记下，返回的 Promise 以 offline 失败 */
export function setPushSubscription(subscription: PushSubscriptionKeys | null) {
  push = subscription
  return call('setPush', { subscription })
}

function reportVisibility() {
  if (failed || workerBroken) return
  void call('presence', { visible: document.visibilityState === 'visible' }).catch(() => {})
}

/** 订阅本地库变更主题 */
export function onTopics(topics: string[], notify: () => void): () => void {
  const listener = { topics: new Set(topics), notify }
  topicListeners.add(listener)
  return () => topicListeners.delete(listener)
}

/** 新 Leader 就绪（同步 Worker 换了一个，它不知道各标签页的状态） */
export function onReady(listener: () => void): () => void {
  readyListeners.add(listener)
  return () => readyListeners.delete(listener)
}

/** 通话状态变化；tab 为通话所在的标签页 */
export function onCall(listener: (call: Call | null, tab: string | null) => void): () => void {
  callListeners.add(listener)
  return () => callListeners.delete(listener)
}

/** 群组通话的变化；dropped 见 WorkerMessage */
export function onGroupCall(listener: (chatId: string, call: GroupCall | null, mine: boolean, dropped: boolean) => void): () => void {
  groupCallListeners.add(listener)
  return () => groupCallListeners.delete(listener)
}

/** 发给本标签页的通话信令 */
export function onCallSignal(listener: (callId: string, data: string) => void): () => void {
  signalListeners.add(listener)
  return () => signalListeners.delete(listener)
}

/** 其他标签页删除了本地库（退出登录、会话失效或本设备被移除） */
export function onWiped(listener: (reason?: 'revoked') => void): () => void {
  wipedListeners.add(listener)
  return () => wipedListeners.delete(listener)
}

/** 被 IdP 结束了登录，本地库还在 */
export function onSignedOut(listener: () => void): () => void {
  signedOutListeners.add(listener)
  return () => signedOutListeners.delete(listener)
}

let started = false

/**
 * 每个标签页都排队争夺 Leader 锁；拿到锁的标签页启动同步 Worker，并持有锁直到关闭。
 * 模块级幂等，StrictMode 重复执行也只会排一次队。
 */
export function startLeaderElection(userId: string) {
  if (started) return
  started = true
  void navigator.locks.request(LEADER_LOCK, () => {
    let worker: Worker | null = null
    let restartTimes: number[] = []
    let restartTimer: ReturnType<typeof setTimeout> | undefined
    const spawn = () => {
      clearTimeout(restartTimer)
      worker?.terminate()
      workerBroken = false
      workerReady = false
      const next = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'sync' })
      worker = next
      // 本地库在运行中丢失：带退避与上限换一个新的 Worker，避免 OPFS 持续不可用时死循环重启
      next.addEventListener('message', (e: MessageEvent<LeaderMessage>) => {
        if (e.data.k === 'outdated') {
          requestReload()
          return
        }
        const now = Date.now()
        restartTimes = restartTimes.filter((t) => now - t < 60_000)
        if (restartTimes.length >= 5) {
          workerBroken = true
          setFailed(true)
          channel.postMessage({ k: 'failed' } satisfies WorkerMessage)
          return
        }
        restartTimes.push(now)
        restartTimer = setTimeout(spawn, Math.min(200 * 2 ** (restartTimes.length - 1), 5000))
      })
      // 脚本没能加载（或加载时就出错）：Worker 自己发不出 failed，由本标签页代为告知。
      // 就绪之后的未捕获错误也会冒泡到这里，那些不算启动失败
      next.addEventListener('error', (e) => {
        if (workerReady || worker !== next) return
        console.error('sync worker failed to load', e.message)
        // 多半是发布了新版本，旧的脚本已经不在了；重载过还是同一个版本时不会再重载，留在错误状态
        if (navigator.onLine) requestReload()
        workerBroken = true
        setFailed(true)
        rejectPending()
        channel.postMessage({ k: 'failed' } satisfies WorkerMessage)
      })
      next.postMessage({ k: 'init', userId } satisfies InitMessage)
    }
    respawn = () => {
      restartTimes = []
      spawn()
    }
    spawn()
    return new Promise<never>(() => {})
  })
  void call('status', {}).then(setStatus)

  // 可见性：变化时上报，可见期间定期上报（同步 Worker 据此判断标签页还活着），关闭时报不可见。
  // 关闭时也不再查看会话（组件的清理函数这时不会执行）；从往返缓存里恢复时重新告知
  document.addEventListener('visibilitychange', reportVisibility)
  addEventListener('pagehide', () => {
    void call('presence', { visible: false })
    if (viewing) void call('view', { chatId: null })
  })
  addEventListener('pageshow', (e) => {
    if (!e.persisted) return
    reportVisibility()
    if (viewing) void call('view', { chatId: viewing })
  })
  setInterval(() => {
    if (document.visibilityState === 'visible') reportVisibility()
  }, PRESENCE_RENEW_MS)
  reportVisibility()
}

function setFailed(next: boolean) {
  if (failed === next) return
  failed = next
  for (const listener of failedListeners) listener()
}

/** 同步 Worker 启动失败后重试：由 Leader 标签页换一个新的 Worker，就绪后各标签页照常重放请求 */
export function retrySync() {
  setFailed(false)
  if (respawn) respawn()
  else channel.postMessage({ k: 'retry' } satisfies TabMessage)
}

function subscribeFailed(listener: () => void) {
  failedListeners.add(listener)
  return () => failedListeners.delete(listener)
}

export function useSyncFailed(): boolean {
  return useSyncExternalStore(subscribeFailed, () => failed)
}

function setStatus(next: ConnectionStatus) {
  if (status === next) return
  status = next
  for (const listener of statusListeners) listener()
}

function subscribeStatus(listener: () => void) {
  statusListeners.add(listener)
  return () => statusListeners.delete(listener)
}

export function useConnectionStatus(): ConnectionStatus {
  return useSyncExternalStore(subscribeStatus, () => status)
}
