// 一对一通话的 RTCPeerConnection：收发器、协商、候选与 ICE 重启，对方的媒体开关。
// 不碰界面状态，一个对象只对应一条连接；关掉以后等到的结果都作废
import * as v from 'valibot'
import type { IceServer } from 'shared/protocol'

import { CallError } from './common'
import type { Signal } from './signaling'

/** 媒体开关，经 DataChannel 告诉对方 */
const PeerMedia = v.object({ mic: v.boolean(), camera: v.boolean(), screen: v.boolean() })
export type PeerMedia = v.InferOutput<typeof PeerMedia>

/** 收发器的顺序：麦克风、摄像头、屏幕。一开始就全部建好，开关摄像头与屏幕共享只换轨道，不重新协商 */
const SLOTS = ['audio', 'camera', 'screen'] as const
export type Slot = (typeof SLOTS)[number]

/** 连接断开后多久还没恢复就重启 ICE */
const DISCONNECTED_RESTART_MS = 4000
/** 重启以后多久还没连上就再重启一次（offer 或 answer 可能没送到），直到挂断 */
const RESTART_RETRY_MS = 8000
/** 不做 trickle ICE：等候选收集完（或超时）再一次性发出 SDP，信令只要一来一回 */
const GATHER_TIMEOUT_MS = 3000

export type PeerOptions = {
  iceServers: IceServer[]
  relayOnly: boolean
  /** 主叫方发 offer；重启 ICE 也由它发起，免得双方同时发 */
  caller: boolean
}

export type PeerHooks = {
  send: (signal: Signal) => Promise<void>
  /** 本端现在的轨道：被叫方收到 offer 时放上去 */
  tracks: () => Record<Slot, MediaStreamTrack | null>
  onTrack: (slot: Slot, stream: MediaStream) => void
  onConnected: () => void
  /** 连接断了；正在自己重启 ICE */
  onLost: () => void
  /** 可以告诉对方本端的媒体开关了 */
  onOpen: () => void
  onMedia: (media: PeerMedia) => void
  /** 协商出错，或信令一直没送到 */
  onError: (e: unknown) => void
}

export class Peer {
  private readonly conn: RTCPeerConnection
  private readonly channel: RTCDataChannel
  private readonly options: PeerOptions
  private readonly hooks: PeerHooks
  private readonly closing = new AbortController()
  /** 最近一次 offer 的序号 */
  private offers = 0
  /** 正在生成 offer */
  private offering = false
  private restartTimer: ReturnType<typeof setTimeout> | undefined

  constructor(options: PeerOptions, hooks: PeerHooks) {
    this.options = options
    this.hooks = hooks
    const conn = new RTCPeerConnection({ iceServers: options.iceServers, iceTransportPolicy: policy(options), bundlePolicy: 'max-bundle' })
    this.conn = conn
    conn.ontrack = (e) => {
      const slot = SLOTS[conn.getTransceivers().indexOf(e.transceiver)]
      if (slot && !this.closed) hooks.onTrack(slot, new MediaStream([e.track]))
    }
    conn.onconnectionstatechange = () => this.onState()
    // 双方各建一个协商好的通道，不需要再等 ondatachannel
    this.channel = conn.createDataChannel('state', { negotiated: true, id: 0 })
    this.channel.onopen = () => {
      if (!this.closed) hooks.onOpen()
    }
    this.channel.onmessage = (e) => {
      try {
        const media = v.safeParse(PeerMedia, JSON.parse(e.data as string))
        if (media.success && !this.closed) hooks.onMedia(media.output)
      } catch {
        // 不是 JSON：不理会
      }
    }
  }

  private get closed() {
    return this.closing.signal.aborted
  }

  /** 主叫方：建好三个收发器并发出 offer */
  async start(mic: MediaStreamTrack) {
    this.conn.addTransceiver(mic, { direction: 'sendrecv' })
    this.conn.addTransceiver('video', { direction: 'sendrecv' })
    this.conn.addTransceiver('video', { direction: 'sendrecv' })
    await this.guard(() => this.offer(false))
  }

  /** 处理对方的信令 */
  async handle(signal: Signal) {
    await this.guard(async () => {
      if (signal.t === 'restart') {
        if (this.options.caller) this.restart()
      } else if (signal.t === 'offer') {
        await this.answer(signal)
      } else if (this.conn.signalingState === 'have-local-offer' && (signal.n === undefined || signal.n === this.offers)) {
        await this.conn.setRemoteDescription({ type: 'answer', sdp: signal.sdp })
      }
    })
  }

  /** 换掉发出去的轨道，不重新协商；null 为不发 */
  async replaceTrack(slot: Slot, track: MediaStreamTrack | null) {
    await this.conn.getTransceivers()[SLOTS.indexOf(slot)]?.sender.replaceTrack(track)
  }

  /** 把本端的开关告诉对方；通道还没开时不发，开了之后由 onOpen 再发 */
  sendMedia(media: PeerMedia) {
    if (this.channel.readyState === 'open') this.channel.send(JSON.stringify(media))
  }

  close() {
    this.closing.abort()
    clearTimeout(this.restartTimer)
    this.channel.close()
    this.conn.close()
  }

  /** 关掉以后的错误（连接已关闭之类）不算数 */
  private async guard(task: () => Promise<void>) {
    try {
      await task()
    } catch (e) {
      if (!this.closed) this.hooks.onError(e)
    }
  }

  private onState() {
    if (this.closed) return
    const state = this.conn.connectionState
    if (state === 'connected') {
      clearTimeout(this.restartTimer)
      this.hooks.onConnected()
      return
    }
    if (state !== 'disconnected' && state !== 'failed') return
    this.hooks.onLost()
    if (state === 'failed') this.restart()
    else this.restartLater(DISCONNECTED_RESTART_MS)
  }

  private restartLater(ms: number) {
    clearTimeout(this.restartTimer)
    this.restartTimer = setTimeout(() => {
      if (this.conn.connectionState !== 'connected') this.restart()
    }, ms)
  }

  /**
   * 连接断了：主叫方重启 ICE（重新协商），被叫方请主叫方来重启。上一个 offer 没有回音时也可以再发，
   * 它或它的 answer 可能没送到；一直到连上或挂断为止
   */
  private restart() {
    if (this.closed) return
    this.restartLater(RESTART_RETRY_MS)
    if (!this.options.caller) this.post({ t: 'restart' })
    else if (!this.offering) void this.guard(() => this.offer(true))
  }

  private async offer(iceRestart: boolean) {
    this.offering = true
    try {
      const n = ++this.offers
      const offer = await this.conn.createOffer({ iceRestart })
      const sdp = await this.describe(offer)
      if (sdp !== null) this.post({ t: 'offer', sdp, n })
    } finally {
      this.offering = false
    }
  }

  private async answer({ sdp: remote, n }: Extract<Signal, { sdp: string }>) {
    await this.conn.setRemoteDescription({ type: 'offer', sdp: remote })
    // 收发器随 offer 建立，默认只收：改成收发，放上麦克风，以及 offer 到达之前就开了的摄像头与屏幕共享
    const transceivers = this.conn.getTransceivers()
    for (const t of transceivers) t.direction = 'sendrecv'
    const tracks = this.hooks.tracks()
    for (const [i, slot] of SLOTS.entries()) {
      const sender = transceivers[i]?.sender
      if (tracks[slot] && sender && !sender.track) await sender.replaceTrack(tracks[slot])
    }
    const sdp = await this.describe(await this.conn.createAnswer())
    if (sdp !== null) this.post({ t: 'answer', sdp, ...(n === undefined ? {} : { n }) })
  }

  /** 不等送到：重试要十几秒，期间对方可能又发来新的信令 */
  private post(signal: Signal) {
    void this.guard(() => this.hooks.send(signal))
  }

  /** 设为本地描述并等候选收集完，返回带着候选的 SDP；期间关掉了则返回 null */
  private async describe(description: RTCSessionDescriptionInit): Promise<string | null> {
    const gathered = this.gathered()
    await this.conn.setLocalDescription(description)
    await gathered
    return this.closed ? null : this.conn.localDescription!.sdp
  }

  /**
   * 等这一轮候选收集完；超时就带着已有的候选发出去。要在 setLocalDescription 之前调用，等的是表示结束的空候选：
   * 重启 ICE 时 iceGatheringState 在那之后还停在上一轮的 complete，看它会发出不带候选的 SDP
   */
  private gathered(): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.conn.removeEventListener('icecandidate', check)
        this.closing.signal.removeEventListener('abort', done)
        resolve()
      }
      const check = (e: RTCPeerConnectionIceEvent) => {
        if (e.candidate === null) done()
      }
      const timer = setTimeout(done, GATHER_TIMEOUT_MS)
      this.conn.addEventListener('icecandidate', check)
      this.closing.signal.addEventListener('abort', done)
    })
  }
}

function policy({ iceServers, relayOnly }: PeerOptions): RTCIceTransportPolicy {
  if (!relayOnly) return 'all'
  if (iceServers.some((s) => [s.urls].flat().some((u) => u.startsWith('turn')))) return 'relay'
  // 开发环境可能没有配置 TURN key：退回直连，便于本地调试
  if (!import.meta.env.DEV) throw new CallError("Calls with people who aren't your contacts need a relay server, which isn't available")
  console.warn('no TURN server configured: calling a non-contact without relay')
  return 'all'
}
