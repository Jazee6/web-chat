// 一通一对一通话的信令：压缩后经同步 Worker 转给对方，没送到时重试；收到的按顺序交给连接
import { call as op, OpFailure } from '@/sync/client'
import { CallError, deflate, inflate } from './common'

/** n 为 offer 的序号，answer 带回同一个：重发过 offer 时据此丢掉旧的 answer。旧版本不带 */
export type Signal = { t: 'offer' | 'answer'; sdp: string; n?: number } | { t: 'restart' }

/** 信令没送到时的重试间隔（对方的设备可能正在重连，本端也可能刚断线） */
const RETRY_MS = [500, 1000, 2000, 4000, 8000]

export class Signaling {
  private closed = false
  /** 每发一条加一：有了更新的，还在重试的旧信令就不用再发 */
  private latest = 0
  /** 串行化入站信令的解压与处理，避免连续到达的乱了顺序 */
  private chain: Promise<void> = Promise.resolve()
  private handler: ((signal: Signal) => Promise<void>) | null = null
  /** 连接建好之前到达的（被叫方接听后，主叫方的 offer 可能先于接听的结果到达） */
  private early: Signal[] = []

  private readonly chatId: string
  private readonly callId: string

  constructor(chatId: string, callId: string) {
    this.chatId = chatId
    this.callId = callId
  }

  /** 发信令；都没送到时抛出 CallError。通话结束了、或又发了新的信令时提前返回 */
  async send(signal: Signal): Promise<void> {
    const mine = ++this.latest
    const data = await deflate(JSON.stringify(signal))
    for (const delay of [0, ...RETRY_MS]) {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
      if (this.closed || mine !== this.latest) return
      if (await this.deliver(data)) return
    }
    throw new CallError("Couldn't reach the other device")
  }

  /** 本端离线也算没送到：换网络时 WebSocket 往往也断了，过一会儿就回来 */
  private async deliver(data: string): Promise<boolean> {
    try {
      return await op('signal', { chatId: this.chatId, callId: this.callId, data })
    } catch (e) {
      if (e instanceof OpFailure && e.code === 'offline') return false
      throw e
    }
  }

  receive(callId: string, data: string) {
    if (callId !== this.callId) return
    this.chain = this.chain
      .then(async () => {
        const signal = JSON.parse(await inflate(data)) as Signal
        if (this.closed) return
        if (this.handler) await this.handler(signal)
        else this.early.push(signal)
      })
      .catch((e: unknown) => console.warn('call signal failed', e))
  }

  /** 连接建好了：先交付之前到达的 */
  attach(handler: (signal: Signal) => Promise<void>) {
    this.chain = this.chain.then(async () => {
      for (const signal of this.early.splice(0)) await handler(signal).catch((e: unknown) => console.warn('call signal failed', e))
      this.handler = handler
    })
  }

  close() {
    this.closed = true
  }
}
