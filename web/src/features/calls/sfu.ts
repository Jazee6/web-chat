// 群组通话里到 SFU 的一条连接（一个 SFU session）：发布自己的、拉取别人的。不碰界面状态。
// SFU 的每次变更都经服务端（App Secret 不出服务端），一次只能做一个，由调用方排队。见 docs/adr/0009
import type { CallSlot, GroupCall, IceServer, SimulcastRid } from 'shared/protocol'

import { call as op, OpFailure } from '@/sync/client'
import { deflate } from './common'
import { repairSdp } from './sdp'

/** 音量超过它算在说话 */
const SPEAKING_LEVEL = 0.02

type Pull = { userId: string; slot: CallSlot; mid: string; rid?: SimulcastRid }

/** 拉取时的 SDP 没交换完：两端的状态已经对不上，这条连接不能再用，要重新加入 */
export class SfuBroken extends Error {}

export type SfuHooks = {
  /** 拉到或不再有某人的一路 */
  onRemote: (userId: string, slot: CallSlot, stream: MediaStream | null) => void
  onConnected: () => void
  /** 连接断了，恢复不了 */
  onFailed: () => void
}

export class Sfu {
  private readonly conn: RTCPeerConnection
  private readonly me: string
  private readonly target: { chatId: string; callId: string }
  private readonly hooks: SfuHooks
  private closed = false
  /** 发布着的收发器 */
  private sending: Partial<Record<CallSlot, RTCRtpTransceiver>> = {}
  /** 拉取着的：SFU 上的 track 名 → 谁的哪路、本端的 mid、摄像头拉的层 */
  private pulls = new Map<string, Pull>()

  constructor(me: string, call: GroupCall, iceServers: IceServer[], hooks: SfuHooks) {
    this.me = me
    this.target = { chatId: call.chat_id, callId: call.call_id }
    this.hooks = hooks
    const conn = new RTCPeerConnection({ iceServers, bundlePolicy: 'max-bundle' })
    this.conn = conn
    conn.ontrack = (e) => {
      const pull = [...this.pulls.values()].find((p) => p.mid === e.transceiver.mid)
      if (pull && !this.closed) hooks.onRemote(pull.userId, pull.slot, new MediaStream([e.track]))
    }
    conn.onconnectionstatechange = () => {
      if (this.closed) return
      if (conn.connectionState === 'connected') hooks.onConnected()
      else if (conn.connectionState === 'failed') hooks.onFailed()
    }
  }

  close() {
    this.closed = true
    this.conn.close()
  }

  /** 发布一路；已经在发的不重复发（重新加入时会把排在后面的一起发掉） */
  async publish(slot: CallSlot, track: MediaStreamTrack, sendEncodings?: RTCRtpEncodingParameters[]) {
    if (this.sending[slot]) return
    const t = this.conn.addTransceiver(track, { direction: 'sendonly', ...(sendEncodings ? { sendEncodings } : {}) })
    try {
      await this.exchange((sdp) => op('publishGroupCall', { ...this.target, sdp, tracks: [{ mid: t.mid!, slot }] }))
      this.sending[slot] = t
    } catch (e) {
      t.stop()
      throw e
    }
  }

  async unpublish(slot: CallSlot) {
    const t = this.sending[slot]
    if (!t) return
    delete this.sending[slot]
    t.stop()
    await this.exchange((sdp) => op('unpublishGroupCall', { ...this.target, sdp, slots: [slot] }))
  }

  /** 换掉发布着的轨道，不重新协商 */
  async replaceTrack(slot: CallSlot, track: MediaStreamTrack) {
    await this.sending[slot]?.sender.replaceTrack(track)
  }

  /** 本端发起的一次 SDP 交换；失败时退回原来的状态 */
  private async exchange(request: (sdp: string) => Promise<string>) {
    const { conn } = this
    try {
      await conn.setLocalDescription(await conn.createOffer())
      const sdp = await request(await deflate(conn.localDescription!.sdp))
      await conn.setRemoteDescription({ type: 'answer', sdp: repairSdp(sdp) })
    } catch (e) {
      if (conn.signalingState === 'have-local-offer') await conn.setLocalDescription({ type: 'rollback' }).catch(() => {})
      throw e
    }
  }

  /**
   * 让拉取的媒体与房间状态一致：拉新发布的，忘掉不再发的（SFU 已经不转发了），换摄像头的层。
   * 返回 false 表示有的没拉到（对方刚发布、SFU 还没收到数据时常见），稍后再来一次
   */
  async reconcile({ participants }: GroupCall, ridFor: (userId: string) => SimulcastRid): Promise<boolean> {
    const wanted = participants.flatMap((p) =>
      p.user_id === this.me
        ? []
        : (['mic', 'camera', 'screen'] as const).flatMap((slot) => {
            const name = p.tracks[slot]
            return name ? [{ user_id: p.user_id, slot, name, ...(slot === 'camera' ? { rid: ridFor(p.user_id) } : {}) }] : []
          }),
    )
    const names = new Set(wanted.map((w) => w.name))
    for (const [name, pull] of this.pulls) {
      if (names.has(name)) continue
      this.pulls.delete(name)
      this.hooks.onRemote(pull.userId, pull.slot, null)
    }

    const fresh = wanted.filter((w) => !this.pulls.has(w.name))
    let complete = true
    if (fresh.length > 0) {
      const res = await op('pullGroupCall', {
        ...this.target,
        tracks: fresh.map(({ user_id, slot, rid }) => ({ user_id, slot, ...(rid ? { rid } : {}) })),
      })
      for (const t of res.tracks) {
        if (!('mid' in t)) {
          complete = false
          continue
        }
        const rid = fresh.find((f) => f.user_id === t.user_id && f.slot === t.slot)?.rid
        this.pulls.set(t.track, { userId: t.user_id, slot: t.slot, mid: t.mid, ...(rid ? { rid } : {}) })
      }
      if (res.sdp) await this.answer(res.sdp)
    }

    for (const pull of this.pulls.values()) {
      if (pull.slot !== 'camera') continue
      const rid = ridFor(pull.userId)
      if (pull.rid === rid) continue
      await op('layerGroupCall', { ...this.target, mid: pull.mid, userId: pull.userId, rid })
      pull.rid = rid
    }
    return complete
  }

  private async answer(sdp: string) {
    const { conn } = this
    try {
      await conn.setRemoteDescription({ type: 'offer', sdp: repairSdp(sdp) })
      await conn.setLocalDescription(await conn.createAnswer())
      await op('answerGroupCall', { ...this.target, sdp: await deflate(conn.localDescription!.sdp) })
    } catch (e) {
      if (e instanceof OpFailure && e.code === 'call_ended') throw e
      throw new SfuBroken('sdp exchange failed', { cause: e })
    }
  }

  /** 正在说话的人（含自己）：别人的取接收端统计，自己的取麦克风源 */
  async speaking(): Promise<Set<string>> {
    const speaking = new Set<string>()
    const stats = await this.conn.getStats().catch(() => null)
    stats?.forEach((r: { type: string; kind?: string; mid?: string; audioLevel?: number }) => {
      if (r.kind !== 'audio' || (r.audioLevel ?? 0) < SPEAKING_LEVEL) return
      if (r.type === 'inbound-rtp') {
        const pull = [...this.pulls.values()].find((p) => p.mid === r.mid)
        if (pull) speaking.add(pull.userId)
      } else if (r.type === 'media-source') {
        speaking.add(this.me)
      }
    })
    return speaking
  }
}
