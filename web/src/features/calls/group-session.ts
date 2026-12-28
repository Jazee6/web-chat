// 群组通话的标签页侧：加入与离开、本地媒体、断线重连与给界面的接口。到 SFU 的连接在 sfu.ts，对它的操作在这里排成一队，一次只做一个。
// 见 docs/architecture/07-client.md § 群组通话、docs/adr/0009
import { useSyncExternalStore } from 'react'
import {
  CALL_GRACE_MS,
  GROUP_CALL_LOCK,
  randomToken,
  type CallSlot,
  type GroupCall,
  type IceServer,
  type SimulcastRid,
} from 'shared/protocol'

import { toast } from '@/components/ui/toast'
import { openCamera, type Camera } from '@/features/av/camera'
import { openMicrophone, type Microphone } from '@/features/av/microphone'
import { inPip } from '@/features/pip/pip'
import { pause as pauseVoice } from '@/features/voice/player'
import { blockReload } from '@/lib/reload'
import { call as op, onGroupCall, onReady, OpFailure } from '@/sync/client'
import { CallError, callErrorText, stopStream } from './common'
import { knownGroupCall, refreshKnown, setKnown } from './group-known'
import { Sfu, SfuBroken } from './sfu'

/** joining：正在加入；active：在通话里 */
type GroupPhase = 'idle' | 'joining' | 'active'

/** 一个人的媒体，每路一个流；没在发或还没拉到的没有 */
type PeerStreams = Partial<Record<CallSlot, MediaStream>>

/** 放大的画面：某人的摄像头或屏幕 */
export type Focus = { userId: string; slot: 'camera' | 'screen' }

export type GroupView = {
  phase: GroupPhase
  chatId: string | null
  call: GroupCall | null
  /** 开着麦克风 */
  mic: boolean
  camera: MediaStream | null
  screen: MediaStream | null
  /** 别人的媒体，按 user_id */
  remote: Record<string, PeerStreams>
  /** 正在说话的人（含自己） */
  speaking: string[]
  /** 用户点选放大的画面；没点选时自动放大第一个共享屏幕的 */
  pinned: Focus | null
  minimized: boolean
}

const IDLE: GroupView = {
  phase: 'idle',
  chatId: null,
  call: null,
  mic: false,
  camera: null,
  screen: null,
  remote: {},
  speaking: [],
  pinned: null,
  minimized: false,
}

/** 摄像头发三层（simulcast）：宫格拉 h，放大的拉 f，放大时其余小窗拉 q */
const CAMERA_ENCODINGS: RTCRtpEncodingParameters[] = [
  { rid: 'f', maxBitrate: 1_200_000 },
  { rid: 'h', scaleResolutionDownBy: 2, maxBitrate: 500_000 },
  { rid: 'q', scaleResolutionDownBy: 4, maxBitrate: 150_000 },
]
/** 多久测一次各路音量 */
const SPEAKING_POLL_MS = 400
/** 连接接连断开时自动重新加入的次数；连上满 STABLE_MS 以后才断的重新计 */
const MAX_REJOINS = 3
const STABLE_MS = 30_000
/** 重新加入时本端离线：多久再试一次，直到服务端的宽限期（CALL_GRACE_MS）过去 */
const REJOIN_RETRY_MS = 1000
/** 有的媒体没拉到时，隔多久再拉；都试过了就等下一次房间变化 */
const PULL_RETRY_MS = [1000, 2000, 4000, 8000, 16_000]

/** 排队期间或进行到一半时离开了通话：结果作废，不提示 */
class Left extends Error {}

let view: GroupView = IDLE
const listeners = new Set<() => void>()
// 通话中不重载页面（发布了新版本时）
blockReload(() => view.phase !== 'idle')

function set(patch: Partial<GroupView>) {
  view = { ...view, ...patch }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useGroupCall(): GroupView {
  return useSyncExternalStore(subscribe, () => view)
}

/** 实际放大的画面：点选的还在就用它，否则第一个共享屏幕的别人 */
export function focusOf(v: GroupView): Focus | null {
  const call = v.call
  if (!call) return null
  const has = (f: Focus) => call.participants.some((p) => p.user_id === f.userId && p.tracks[f.slot] !== undefined)
  if (v.pinned && has(v.pinned)) return v.pinned
  const sharing = call.participants.find((p) => p.user_id !== me && p.tracks.screen)
  return sharing ? { userId: sharing.user_id, slot: 'screen' } : null
}

// ---------- 本标签页的连接 ----------

let me = ''
let sfu: Sfu | null = null
let mic: Microphone | null = null
let camera: Camera | null = null
/** SFU 操作排成一队，一次只做一个 */
let queue: Promise<unknown> = Promise.resolve()
let reconcileQueued = false
let speakingTimer: ReturnType<typeof setInterval> | undefined
let rejoins = 0
/** 这条连接连上的时间；没连上时为 null */
let connectedAt: number | null = null
let pullRetries = 0
let pullTimer: ReturnType<typeof setTimeout> | undefined
/** 每次离开通话时加一：等待期间变了，说明已经离开，等到的结果作废 */
let generation = 0
/** 正在打开各路设备的那一代：要等授权，期间再点不重复打开，否则先打开的那个没人关 */
const opening: Record<CallSlot, number> = { mic: -1, camera: -1, screen: -1 }
/** 在通话里时持有的 Web Lock；同步 Worker 排队等它，拿到即说明这个标签页没了（崩溃、被杀），替它离开 */
let releaseLock: (() => void) | null = null

/** 拿锁：同一台设备上另一个标签页在通话里时拿不到（同步 Worker 替关掉的标签页离开时会短暂占用，稍等再试一次） */
async function holdLock(): Promise<boolean> {
  for (const wait of [0, 500]) {
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait))
    const held = await new Promise<boolean>((resolve) => {
      void navigator.locks.request(GROUP_CALL_LOCK, { ifAvailable: true }, (lock) => {
        resolve(lock !== null)
        return lock ? new Promise<void>((release) => (releaseLock = release)) : undefined
      })
    })
    if (held) return true
  }
  return false
}

/** 排队对当前的 SFU 连接做一件事；这期间离开了通话的一律抛出 Left */
function enqueue(task: () => Promise<void>): Promise<void> {
  const gen = generation
  const run = queue.then(async () => {
    if (gen !== generation) throw new Left()
    try {
      await task()
    } catch (e) {
      throw gen === generation ? e : new Left()
    }
    if (gen !== generation) throw new Left()
  })
  queue = run.catch(() => {})
  return run
}

/** 只在顶层窗口里接通话；画中画里的页面不参与 */
export function startGroupCalls(userId: string) {
  if (inPip || me) return
  me = userId
  onGroupCall(onGroupCallEvent)
  onReady(refreshKnown)
  // 关掉标签页时尽量离开；没送出去的由服务端在设备断线期满后移出
  addEventListener('pagehide', () => {
    if (view.phase !== 'idle' && view.call) void op('leaveGroupCall', { chatId: view.call.chat_id, callId: view.call.call_id })
  })
}

function onGroupCallEvent(chatId: string, call: GroupCall | null, mine: boolean, dropped: boolean) {
  setKnown(chatId, call)
  if (view.phase !== 'active' || view.chatId !== chatId) return
  if (!call || call.call_id !== view.call?.call_id) return finish('The call has ended')
  if (dropped || !call.participants.some((p) => p.user_id === me)) return finish('You’re no longer in the call')
  if (!mine) return finish('You joined the call on another device')
  set({ call })
  scheduleReconcile()
}

/** 自己在这个群组的通话里（本标签页） */
export function inGroupCall(chatId: string) {
  return view.phase !== 'idle' && view.chatId === chatId
}

// ---------- 加入、离开 ----------

/**
 * 加入群组里进行中的通话，没有时发起；必须在用户操作里调用（发起时要取麦克风）。
 * 发起者开着麦克风，加入的人静音：第一次开麦时才取麦克风并发布
 */
export async function joinGroupCall(chatId: string): Promise<void> {
  if (view.phase !== 'idle') return
  pauseVoice()
  // 记得的通话可能已经结束（结束的通知丢了）：总用新的 ID，有进行中的服务端照样加入它；是不是发起者以服务端为准
  const starting = knownGroupCall(chatId) === null
  set({ ...IDLE, phase: 'joining', chatId })
  rejoins = 0
  const gen = generation
  /** 等待期间可能已经离开 */
  const pending = () => gen === generation
  try {
    if (!(await holdLock())) throw new CallError('You’re in a call in another tab')
    // 拿锁期间离开了：那时还没有锁可放，现在放掉
    if (!pending()) {
      releaseLock?.()
      releaseLock = null
      return
    }
    // 发起时在用户操作里先取麦克风（要授权）
    let opened = starting ? await getMic() : null
    if (!pending()) {
      opened?.close()
      return
    }
    const res = await op('joinGroupCall', { chatId, callId: randomToken() })
    if (!pending()) {
      opened?.close()
      void op('leaveGroupCall', { chatId, callId: res.call.call_id }).catch(() => {})
      return
    }
    // 服务端说我开着麦（我是发起者）就发布麦克风，说静音（别人先发起了）就放掉
    const unmuted = res.call.participants.find((p) => p.user_id === me)?.muted === false
    if (unmuted && !opened) opened = await getMic()
    if (!unmuted && opened) {
      opened.close()
      opened = null
    }
    if (!pending()) {
      opened?.close()
      return
    }
    mic = opened
    connect(res.call, res.iceServers)
    set({ phase: 'active', call: res.call, mic: mic !== null })
    speakingTimer = setInterval(() => void pollSpeaking(), SPEAKING_POLL_MS)
    if (mic) await enqueue(() => sfu!.publish('mic', mic!.track))
    scheduleReconcile()
  } catch (e) {
    if (pending()) fail(e)
  }
}

export async function leaveGroupCall(): Promise<void> {
  const call = view.call
  const chatId = view.chatId
  release()
  set(IDLE)
  if (!call || !chatId) return
  try {
    await op('leaveGroupCall', { chatId, callId: call.call_id })
  } catch {
    // 离线：服务端在设备断线期满后移出
  }
}

export function setGroupMinimized(minimized: boolean) {
  set({ minimized })
}

/** 点选放大的画面；再点一次取消 */
export function togglePinned(focus: Focus) {
  const cur = focusOf(view)
  set({ pinned: cur && cur.userId === focus.userId && cur.slot === focus.slot ? null : focus })
  scheduleReconcile()
}

// ---------- 媒体开关 ----------

export async function toggleGroupMic() {
  const call = view.call
  if (view.phase !== 'active' || !call) return
  if (!mic) {
    // 第一次开麦：取麦克风并发布（服务端随之记为开麦）
    if (opening.mic === generation) return
    const gen = (opening.mic = generation)
    try {
      const opened = await getMic()
      if (gen !== generation) return opened.close()
      mic = opened
      set({ mic: true })
      await enqueue(() => sfu!.publish('mic', opened.track))
    } catch (e) {
      if (gen !== generation) return
      mic?.close()
      mic = null
      set({ mic: false })
      report(e, "Couldn't turn on the microphone")
    } finally {
      if (opening.mic === gen) opening.mic = -1
    }
    return
  }
  // 之后静音只是不出声，track 照旧发着（SFU 会回收 30 秒没有数据的 track）
  const on = !view.mic
  mic.enabled = on
  set({ mic: on })
  // 与发布排在一起：第一次开麦还在发布时就静音，先到服务端会被随后的发布盖成开麦
  enqueue(() => setMuted(!on)).catch(() => {})
}

async function setMuted(muted: boolean) {
  const call = view.call!
  await op('muteGroupCall', { chatId: call.chat_id, callId: call.call_id, muted })
}

export async function toggleGroupCamera() {
  if (view.phase !== 'active') return
  if (camera) {
    const cur = camera
    camera = null
    set({ camera: null })
    cur.close()
    await enqueue(() => sfu!.unpublish('camera')).catch((e: unknown) => report(e, "Couldn't turn off the camera"))
    return
  }
  if (opening.camera === generation) return
  const gen = (opening.camera = generation)
  try {
    const opened = await openCamera()
    // 等授权期间离开了
    if (gen !== generation) return opened.close()
    camera = opened
    // 换了摄像头（选了别的、前后翻转、插拔）：换轨道，不重新协商
    opened.onStream = (stream) => {
      set({ camera: stream })
      switchTrack('camera', stream.getVideoTracks()[0]!)
    }
    set({ camera: opened.stream })
    await enqueue(() => sfu!.publish('camera', opened.track, CAMERA_ENCODINGS))
  } catch (e) {
    if (gen !== generation) return
    camera?.close()
    camera = null
    set({ camera: null })
    report(e, "Couldn't turn on the camera")
  } finally {
    if (opening.camera === gen) opening.camera = -1
  }
}

/** 前后摄像头互换（手机） */
export function flipGroupCamera() {
  camera?.flip()
}

export async function toggleGroupScreen() {
  if (view.phase !== 'active') return
  if (view.screen) return stopScreen()
  if (opening.screen === generation) return
  const gen = (opening.screen = generation)
  let stream: MediaStream
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
  } catch {
    return // 用户取消了选择
  } finally {
    if (opening.screen === gen) opening.screen = -1
  }
  // 等授权期间已离开群组通话：立即停掉轨道
  if (gen !== generation) {
    stopStream(stream)
    return
  }
  const track = stream.getVideoTracks()[0]!
  track.contentHint = 'detail'
  // 用户在浏览器自带的"停止共享"里结束
  track.addEventListener('ended', () => void stopScreen())
  set({ screen: stream })
  await enqueue(() => sfu!.publish('screen', track)).catch((e: unknown) => {
    stopStream(stream)
    if (gen !== generation) return
    set({ screen: null })
    report(e, "Couldn't share the screen")
  })
}

async function stopScreen() {
  const stream = view.screen
  if (!stream) return
  set({ screen: null })
  stopStream(stream)
  await enqueue(() => sfu!.unpublish('screen')).catch((e: unknown) => report(e, "Couldn't stop sharing"))
}

// ---------- SFU ----------

function connect(call: GroupCall, iceServers: IceServer[]) {
  connectedAt = null
  const created = new Sfu(me, call, iceServers, {
    onRemote: setRemote,
    onConnected: () => (connectedAt ??= Date.now()),
    // 网络切换之类：换一个新的 SFU session 重新加入
    onFailed: () => void enqueue(() => (sfu === created ? rejoin() : Promise.resolve())).catch(fail),
  })
  sfu = created
}

/** 连接坏了：同一台设备重新加入，服务端换掉 SFU session，然后重新发布、重新拉取。在队列里执行 */
async function rejoin() {
  if (connectedAt !== null && Date.now() - connectedAt >= STABLE_MS) rejoins = 0
  if (rejoins++ >= MAX_REJOINS) throw new CallError('Connection lost')
  sfu?.close()
  set({ remote: {} })
  const { call, iceServers } = await joinAgain()
  connect(call, iceServers)
  set({ call })
  if (mic) {
    await sfu!.publish('mic', mic.track)
    if (!view.mic) await setMuted(true)
  }
  if (view.camera) await sfu!.publish('camera', view.camera.getVideoTracks()[0]!, CAMERA_ENCODINGS)
  if (view.screen) await sfu!.publish('screen', view.screen.getVideoTracks()[0]!)
  scheduleReconcile()
}

/** 换网络时 WebSocket 往往也断了：等它恢复再加入，服务端在宽限期内还留着位置 */
async function joinAgain() {
  const gen = generation
  const { chat_id: chatId, call_id: callId } = view.call!
  const deadline = Date.now() + CALL_GRACE_MS
  for (;;) {
    try {
      const res = await op('joinGroupCall', { chatId, callId })
      if (gen !== generation) {
        // 等待期间离开了：那次离开可能先到，再离开一次
        void op('leaveGroupCall', { chatId, callId: res.call.call_id }).catch(() => {})
        throw new Left()
      }
      return res
    } catch (e) {
      if (!(e instanceof OpFailure) || e.code !== 'offline' || Date.now() >= deadline) throw e
    }
    await new Promise((resolve) => setTimeout(resolve, REJOIN_RETRY_MS))
    if (gen !== generation) throw new Left()
  }
}

/** 换掉发布着的轨道（换了麦克风或摄像头），不重新协商 */
function switchTrack(slot: CallSlot, track: MediaStreamTrack) {
  enqueue(() => sfu!.replaceTrack(slot, track)).catch((e: unknown) => {
    if (!(e instanceof Left)) console.warn(`couldn't switch the ${slot}`, e)
  })
}

/** 按房间状态重新拉取；短时间内多次只做一次 */
function scheduleReconcile() {
  if (reconcileQueued) return
  reconcileQueued = true
  clearTimeout(pullTimer)
  enqueue(async () => {
    reconcileQueued = false
    if (await sfu!.reconcile(view.call!, ridFor)) pullRetries = 0
    else retryPull()
  }).catch((e: unknown) => {
    if (e instanceof Left) return
    if (e instanceof OpFailure && e.code === 'call_ended') return finish('The call has ended')
    console.warn('group call reconcile failed', e)
    if (e instanceof SfuBroken) enqueue(rejoin).catch(fail)
    else retryPull()
  })
}

/** 没拉到的过一会儿再拉，否则要等到下一次房间变化，期间一直听不到或看不到那个人 */
function retryPull() {
  const delay = PULL_RETRY_MS[pullRetries]
  if (delay === undefined) return
  pullRetries++
  clearTimeout(pullTimer)
  pullTimer = setTimeout(scheduleReconcile, delay)
}

/** 摄像头拉哪一层：放大的拉 f；有放大的画面时其余拉 q，否则拉 h */
function ridFor(userId: string): SimulcastRid {
  const focus = focusOf(view)
  if (!focus) return 'h'
  return focus.userId === userId && focus.slot === 'camera' ? 'f' : 'q'
}

function setRemote(userId: string, slot: CallSlot, stream: MediaStream | null) {
  const { [slot]: _, ...rest } = view.remote[userId] ?? {}
  const next: PeerStreams = stream ? { ...rest, [slot]: stream } : rest
  set({ remote: { ...view.remote, [userId]: next } })
}

async function pollSpeaking() {
  const speaking = (await sfu?.speaking()) ?? new Set<string>()
  if (view.phase !== 'active') return
  const muted = new Set(view.call?.participants.filter((p) => p.muted).map((p) => p.user_id))
  const next = [...speaking].filter((id) => (id === me ? view.mic : !muted.has(id))).sort()
  if (next.join() !== view.speaking.join()) set({ speaking: next })
}

// ---------- 收尾 ----------

/** 出错：离开通话，提示原因 */
function fail(e: unknown) {
  if (e instanceof Left) return
  const call = view.call
  const chatId = view.chatId
  const code = e instanceof OpFailure ? e.code : null
  if (code === null) console.error(e)
  finish(errorText(e))
  if (call && chatId && code !== 'call_ended') void op('leaveGroupCall', { chatId, callId: call.call_id }).catch(() => {})
}

function report(e: unknown, title: string) {
  if (e instanceof Left) return
  if (e instanceof OpFailure && e.code === 'call_ended') return finish('The call has ended')
  console.warn(title, e)
  toast.add({
    type: 'error',
    title,
    description: e instanceof DOMException && e.name === 'NotAllowedError' ? 'Permission was denied.' : undefined,
  })
}

const errorText = (e: unknown) => callErrorText(e, { forbidden: 'You’re not a member of this group' })

/** 结束本标签页的通话；reason 显示成提示 */
function finish(reason: string | null) {
  release()
  set(IDLE)
  if (reason) toast.add({ type: 'info', title: reason })
}

function release() {
  generation++
  releaseLock?.()
  releaseLock = null
  clearInterval(speakingTimer)
  clearTimeout(pullTimer)
  pullRetries = 0
  sfu?.close()
  sfu = null
  queue = Promise.resolve()
  reconcileQueued = false
  mic?.close()
  mic = null
  camera?.close()
  camera = null
  if (view.screen) stopStream(view.screen)
}

/** 选定的麦克风（开着 AI 降噪时接上降噪）；换了麦克风时换掉发布着的音轨，不重新协商 */
async function getMic() {
  const opened = await openMicrophone({ follow: true })
  opened.onTrack = (track) => switchTrack('mic', track)
  return opened
}
