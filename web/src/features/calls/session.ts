// 一对一通话的标签页侧：状态机、本地媒体与给界面的接口。连接在 peer.ts，信令在 signaling.ts。
// RTCPeerConnection 不能在 Dedicated Worker 里用，所以通话放在发起或接听的那个标签页里，
// 同步 Worker 记下这个标签页，只把信令转给它。见 docs/architecture/07-client.md § 通话、docs/adr/0009
import { useSyncExternalStore } from 'react'
import { CALL_GRACE_MS, isMissedCall, randomToken, type Call, type CallResult, type IceServer } from 'shared/protocol'

import { toast } from '@/components/ui/toast'
import { openCamera, type Camera } from '@/features/av/camera'
import { openMicrophone, type Microphone } from '@/features/av/microphone'
import { inPip } from '@/features/pip/pip'
import { pause as pauseVoice } from '@/features/voice/player'
import { blockReload } from '@/lib/reload'
import { call as op, onCall, onCallSignal, onReady, OpFailure, tabId } from '@/sync/client'
import { callErrorText, stopStream } from './common'
import { Peer, type PeerMedia, type Slot } from './peer'
import { Signaling } from './signaling'
import { playRingback, playRingtone, type Tone } from './tones'

/**
 * idle：没有通话；incoming：来电在响（每个标签页都显示）；outgoing：呼出、等对方接听；
 * connecting：已接听、正在建立连接；active：已接通；ended：刚结束，短暂显示结果后回到 idle
 */
type Phase = 'idle' | 'incoming' | 'outgoing' | 'connecting' | 'active' | 'ended'

export type CallView = {
  phase: Phase
  call: Call | null
  /** 对方 */
  peerId: string | null
  /** 接通的时间（时长从这里算）与结束的时间 */
  connectedAt: number | null
  endedAt: number | null
  mic: boolean
  camera: MediaStream | null
  screen: MediaStream | null
  /** 对方的媒体开关 */
  peer: PeerMedia
  /** 对方的声音、摄像头与屏幕，各一个流 */
  remote: Record<Slot, MediaStream> | null
  /** 通话界面收成头部的通话条 */
  minimized: boolean
  /** 结束时显示的结果；null 为本端出错或连接失败 */
  result: CallResult | null
  /** 结束的原因（出错时） */
  error: string | null
}

const IDLE: CallView = {
  phase: 'idle',
  call: null,
  peerId: null,
  connectedAt: null,
  endedAt: null,
  mic: true,
  camera: null,
  screen: null,
  peer: { mic: true, camera: false, screen: false },
  remote: null,
  minimized: false,
  result: null,
  error: null,
}

/** 接听后等对方的 offer、或发出 offer 后等连通，超过这个时间就挂断 */
const CONNECT_TIMEOUT_MS = 30_000
/** 结果显示多久后收起 */
const ENDED_LINGER_MS = 2500
let view: CallView = IDLE
const listeners = new Set<() => void>()
// 通话中不重载页面（发布了新版本时）
blockReload(() => view.phase !== 'idle')

function set(patch: Partial<CallView>) {
  view = { ...view, ...patch }
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useCall(): CallView {
  return useSyncExternalStore(subscribe, () => view)
}

// ---------- 本标签页的连接 ----------

let me = ''
let peer: Peer | null = null
/** 本标签页发起或接听之后才有 */
let signaling: Signaling | null = null
/** 本次通话的 ICE 服务器；null 表示呼叫的请求还没返回，这时对方接听了也先别连 */
let iceServers: IceServer[] | null = null
let relayOnly = false
let mic: Microphone | null = null
let camera: Camera | null = null
let tone: Tone | null = null
let connectTimer: ReturnType<typeof setTimeout> | undefined
/** 连接断了以后多久还没恢复就挂断（对方的标签页可能没挂断就没了） */
let lostTimer: ReturnType<typeof setTimeout> | undefined
let lingerTimer: ReturnType<typeof setTimeout> | undefined
/** 本标签页是通话所在的标签页 */
let owner = false
/** 每次收起本地媒体与连接时加一：等待期间变了，说明那通通话已经结束，等到的结果作废 */
let generation = 0
/** 正在打开摄像头、选择屏幕的那一代：要等授权，期间再点不重复打开，否则先打开的那个没人关 */
let openingCamera = -1
let openingScreen = -1

const isCaller = () => view.call?.caller_id === me

/** 只在顶层窗口里接通话；画中画小窗里的页面不参与 */
export function startCalls(userId: string) {
  if (inPip || me) return
  me = userId
  onCall(onCallState)
  onCallSignal((callId, data) => signaling?.receive(callId, data))
  // 换了同步 Worker：告诉它通话在本标签页。新 Worker 向服务端问过之前不知道有通话，
  // 这时的"没有通话"不算数，等它问过以后广播的结果
  onReady(() => {
    if (owner && view.call) void op('claimCall', { callId: view.call.call_id })
    void op('callState', {}).then(({ call, tab }) => call && onCallState(call, tab))
  })
  void op('callState', {}).then(({ call, tab }) => onCallState(call, tab))
  // 关掉标签页时尽量挂断；没送出去的由对方的连接断开后挂断
  addEventListener('pagehide', () => {
    if (owner && view.call) void op('endCall', { chatId: view.call.chat_id, callId: view.call.call_id })
  })
}

/** 同步 Worker 告知的通话状态；tab 为通话所在的标签页，不在本设备上时为 null */
function onCallState(call: Call | null, tab: string | null) {
  const cur = view.call
  if (!call) {
    // 离线期间结束了：没有结果可显示
    if (cur && view.phase !== 'ended') finish(null, null)
    return
  }
  if (cur && cur.call_id !== call.call_id) {
    // 上一通刚结束、还在显示结果时来的新电话：收起结果，显示来电。
    // 别的通话（忙线时的旧来电结束之类）与本标签页无关；正在通话时来的新电话由服务端判为忙线
    if (call.state === 'ringing' && view.phase === 'ended' && call.callee_id === me) {
      clearTimeout(lingerTimer)
      set({ ...IDLE, phase: 'incoming', call, peerId: call.caller_id })
      tone ??= playRingtone()
    }
    return
  }
  switch (call.state) {
    case 'ringing':
      if (!cur && call.callee_id === me) {
        set({ ...IDLE, phase: 'incoming', call, peerId: call.caller_id })
        tone ??= playRingtone()
      }
      return
    case 'active':
      // 本设备其他标签页、或其他设备上进行中的通话，不显示
      if (!cur) return
      set({ call })
      if (!owner) {
        // 在别的设备或标签页接听了
        if (view.phase === 'incoming') reset()
        return
      }
      // 本标签页还在取麦克风，已经在别的设备或标签页接听了：收起，免得之后的失败或挂断结束那边的通话
      if (!isCaller() && !peer && tab !== tabId) {
        reset()
        return
      }
      if (isCaller() && view.phase === 'outgoing' && iceServers) connectAsCaller()
      return
    case 'ended':
      if (cur && view.phase !== 'ended') {
        if (view.phase === 'incoming' && call.result && !isMissedCall(call.result) && !owner) reset()
        else finish(call.result ?? null, null)
      }
      return
  }
}

// ---------- 发起、接听、挂断 ----------

/** 呼叫私聊对象；必须在用户操作里调用（取麦克风要授权）。relay：对方不是我的联系人，只走中继 */
export async function startCall(chatId: string, peerId: string, relay: boolean): Promise<void> {
  if (view.phase !== 'idle' && view.phase !== 'ended') return
  pauseVoice()
  clearTimeout(lingerTimer)
  const callId = randomToken()
  set({
    ...IDLE,
    phase: 'outgoing',
    peerId,
    call: { call_id: callId, chat_id: chatId, caller_id: me, callee_id: peerId, state: 'ringing', started_at: Date.now() },
  })
  claim(chatId, callId, relay)
  iceServers = null
  const gen = generation
  /** 等待期间可能已经挂断 */
  const pending = () => gen === generation
  try {
    const opened = await getMic()
    if (!pending()) return opened.close()
    adoptMic(opened)
    const res = await op('startCall', { chatId, callId })
    if (!pending()) {
      // 等待期间挂断了：那时服务端还没有这个通话，现在补上挂断
      if (res.call.call_id === callId && res.call.state !== 'ended') void op('endCall', { chatId, callId }).catch(() => {})
      return
    }
    iceServers = res.iceServers
    // 签发 TURN 凭据较慢，对方可能已经接听，接听的通知先到了
    const call = view.call?.call_id === res.call.call_id && view.call.state !== 'ringing' ? view.call : res.call
    if (call.state === 'ended') return finish(call.result ?? null, null)
    if (call.caller_id !== me) {
      // 对方正好在呼叫我：转成来电
      releaseLocal()
      owner = false
      set({ ...IDLE, phase: 'incoming', call, peerId: call.caller_id })
      tone = playRingtone()
      return
    }
    set({ call })
    tone = playRingback()
    if (call.state === 'active') connectAsCaller()
  } catch (e) {
    if (pending()) fail(e)
  }
}

/** 通话归本标签页 */
function claim(chatId: string, callId: string, relay: boolean) {
  owner = true
  relayOnly = relay
  signaling = new Signaling(chatId, callId)
}

/** 接听来电；relay 同 startCall */
export async function acceptCall(relay: boolean): Promise<void> {
  const call = view.call
  if (view.phase !== 'incoming' || !call) return
  pauseVoice()
  stopTone()
  claim(call.chat_id, call.call_id, relay)
  set({ phase: 'connecting' })
  const gen = generation
  /** 等授权或服务端响应期间可能已经挂断，或对方取消了 */
  const pending = () => gen === generation
  try {
    const opened = await getMic()
    if (!pending()) return opened.close()
    adoptMic(opened)
    const res = await op('acceptCall', { chatId: call.chat_id, callId: call.call_id })
    if (!pending()) {
      void op('endCall', { chatId: call.chat_id, callId: call.call_id }).catch(() => {})
      return
    }
    iceServers = res.iceServers
    set({ call: res.call })
    // 等主叫方的 offer
    connectTimer = setTimeout(() => void hangUp(), CONNECT_TIMEOUT_MS)
    createPeer(false)
  } catch (e) {
    if (pending()) fail(e)
  }
}

/** 挂断、拒绝或取消，由服务端按状态判定 */
export async function hangUp(): Promise<void> {
  const call = view.call
  if (!call || view.phase === 'ended' || view.phase === 'idle') return
  const declining = view.phase === 'incoming'
  finish(declining ? 'declined' : hangUpResult(), null)
  try {
    await op('endCall', { chatId: call.chat_id, callId: call.call_id })
  } catch {
    // 离线：同步 Worker 重连后补发；一直连不上时对方的连接断开后自己会挂断，服务端在设备断线期满后结束
  }
}

/** 自己挂断时先显示的结果，服务端的结果到了再以它为准 */
function hangUpResult(): CallResult {
  if (view.phase === 'active' || view.phase === 'connecting') return 'ended'
  return 'canceled'
}

export function setMinimized(minimized: boolean) {
  set({ minimized })
}

// ---------- 媒体开关 ----------

export function toggleMic() {
  const on = !view.mic
  if (mic) mic.enabled = on
  set({ mic: on })
  sendState()
}

/** 用上刚取到的麦克风：取到之前可能已经点了静音 */
function adoptMic(opened: Microphone) {
  mic = opened
  opened.enabled = view.mic
}

export async function toggleCamera() {
  if (camera) {
    camera.close()
    camera = null
    set({ camera: null })
    await peer?.replaceTrack('camera', null)
  } else {
    if (openingCamera === generation) return
    const gen = (openingCamera = generation)
    try {
      const opened = await openCamera()
      // 等授权期间挂断了
      if (gen !== generation || (view.phase !== 'active' && view.phase !== 'connecting')) return opened.close()
      camera = opened
      // 换了摄像头（选了别的、前后翻转、插拔）：换轨道，不重新协商
      opened.onStream = (stream) => {
        void peer?.replaceTrack('camera', stream.getVideoTracks()[0]!)
        set({ camera: stream })
      }
      await peer?.replaceTrack('camera', opened.track)
      set({ camera: opened.stream })
    } catch (e) {
      if (gen !== generation) return
      camera?.close()
      camera = null
      set({ camera: null })
      // 通话还在继续，用 Toast 提示（view.error 只在结束界面上显示）
      console.warn("couldn't turn on the camera", e)
      toast.add({
        type: 'error',
        title: "Couldn't turn on the camera",
        description: e instanceof DOMException && e.name === 'NotAllowedError' ? 'Permission was denied.' : undefined,
      })
      return
    } finally {
      if (openingCamera === gen) openingCamera = -1
    }
  }
  sendState()
}

/** 前后摄像头互换（手机） */
export function flipCamera() {
  camera?.flip()
}

export const screenShareSupported = typeof navigator.mediaDevices?.getDisplayMedia === 'function'

export async function toggleScreen() {
  if (view.screen) return stopScreen()
  if (openingScreen === generation) return
  const gen = (openingScreen = generation)
  let stream: MediaStream | null = null
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
    // 等授权期间通话可能已经结束
    if (gen !== generation || (view.phase !== 'active' && view.phase !== 'connecting')) return stopStream(stream)
    const track = stream.getVideoTracks()[0]!
    track.contentHint = 'detail'
    // 用户在浏览器自带的"停止共享"里结束
    track.addEventListener('ended', () => void stopScreen())
    await peer?.replaceTrack('screen', track)
    if (gen !== generation) return stopStream(stream)
    set({ screen: stream })
    sendState()
  } catch (e) {
    // 用户取消了选择；或者选好时连接已经关了，不能让屏幕继续被采集
    if (!stream) return
    stopStream(stream)
    console.warn("couldn't share the screen", e)
  } finally {
    if (openingScreen === gen) openingScreen = -1
  }
}

async function stopScreen() {
  if (!view.screen) return
  stopStream(view.screen)
  await peer?.replaceTrack('screen', null)
  set({ screen: null })
  sendState()
}

/** 把本端的开关告诉对方；还没连上时，连上之后再发 */
function sendState() {
  peer?.sendMedia({ mic: view.mic, camera: view.camera !== null, screen: view.screen !== null })
}

// ---------- 连接 ----------

function createPeer(caller: boolean): Peer {
  const created = new Peer(
    { iceServers: iceServers ?? [], relayOnly, caller },
    {
      send: (signal) => signaling?.send(signal) ?? Promise.resolve(),
      tracks: () => ({
        audio: mic?.track ?? null,
        camera: camera?.track ?? null,
        screen: view.screen?.getVideoTracks()[0] ?? null,
      }),
      // 每次换一条带着轨道的新流：先挂空流、之后再 addTrack 的 <audio autoPlay> 在 Chrome 里不会开始播放
      onTrack: (slot, stream) => view.remote && set({ remote: { ...view.remote, [slot]: stream } }),
      onConnected: () => {
        clearTimeout(connectTimer)
        clearTimeout(lostTimer)
        lostTimer = undefined
        stopTone()
        set({ phase: 'active', connectedAt: view.connectedAt ?? Date.now() })
      },
      // 接通过的连接断了，一直恢复不了就挂断
      onLost: () => {
        if (view.connectedAt !== null) lostTimer ??= setTimeout(() => void hangUp(), CALL_GRACE_MS)
      },
      onOpen: sendState,
      onMedia: (media) => set({ peer: media }),
      // 接通之后的重新协商出错不挂断，由连接自己再试，或等挂断计时器
      onError: (e) => (view.connectedAt !== null ? console.warn('renegotiation failed', e) : fail(e)),
    },
  )
  peer = created
  set({ remote: { audio: new MediaStream(), camera: new MediaStream(), screen: new MediaStream() } })
  signaling!.attach((signal) => created.handle(signal))
  return created
}

/** 主叫方：对方接听后建连接并发出 offer */
function connectAsCaller() {
  if (peer) return
  stopTone()
  set({ phase: 'connecting' })
  try {
    connectTimer = setTimeout(() => void hangUp(), CONNECT_TIMEOUT_MS)
    void createPeer(true).start(mic!.track)
  } catch (e) {
    fail(e)
  }
}

// ---------- 收尾 ----------

/** 出错：结束本标签页的通话；还在进行的话通知服务端挂断 */
function fail(e: unknown) {
  const call = view.call
  const wasOwner = owner
  const code = e instanceof OpFailure ? e.code : null
  if (code === null) console.error(e)
  finish(null, errorText(e))
  if (call && wasOwner && code !== 'call_ended') void op('endCall', { chatId: call.chat_id, callId: call.call_id }).catch(() => {})
}

const errorText = (e: unknown) => callErrorText(e, { blocked: 'You can’t call this person' })

/** 结束本标签页的通话：释放媒体与连接，显示一会儿结果再收起 */
function finish(result: CallResult | null, error: string | null) {
  releaseLocal()
  owner = false
  set({ phase: 'ended', result, error, endedAt: Date.now(), minimized: false, camera: null, screen: null, remote: null })
  clearTimeout(lingerTimer)
  lingerTimer = setTimeout(reset, ENDED_LINGER_MS)
}

function reset() {
  releaseLocal()
  owner = false
  set(IDLE)
}

function releaseLocal() {
  generation++
  stopTone()
  clearTimeout(connectTimer)
  clearTimeout(lostTimer)
  lostTimer = undefined
  signaling?.close()
  signaling = null
  peer?.close()
  peer = null
  mic?.close()
  mic = null
  camera?.close()
  camera = null
  if (view.screen) stopStream(view.screen)
}

function stopTone() {
  tone?.stop()
  tone = null
}

/** 选定的麦克风（开着 AI 降噪时接上降噪）；换了麦克风时换掉发出去的音轨，不重新协商 */
async function getMic() {
  const opened = await openMicrophone({ follow: true })
  opened.onTrack = (track) => void peer?.replaceTrack('audio', track)
  return opened
}
