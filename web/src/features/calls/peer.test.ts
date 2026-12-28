import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { Signal } from './signaling'

const original = { RTCPeerConnection: globalThis.RTCPeerConnection, MediaStream: globalThis.MediaStream }

/** 浏览器里重启 ICE 时的行为：setLocalDescription 之后 iceGatheringState 还是上一轮的 complete，候选随后才来 */
class FakeConnection extends EventTarget {
  static last: FakeConnection
  connectionState = 'new'
  iceGatheringState = 'new'
  signalingState = 'stable'
  localDescription: { type: string; sdp: string } | null = null
  onconnectionstatechange: () => void = () => {}
  answers: string[] = []
  closed = false
  private round = 0
  constructor() {
    super()
    FakeConnection.last = this
  }
  addTransceiver() {}
  getTransceivers = () => []
  createDataChannel = () => ({ readyState: 'connecting', close() {} })
  createOffer = async () => ({ type: 'offer', sdp: `offer${++this.round}` })
  createAnswer = async () => ({ type: 'answer', sdp: `answer${++this.round}` })
  async setLocalDescription(d: { type: string; sdp: string }) {
    if (this.closed) throw new DOMException('closed', 'InvalidStateError')
    this.localDescription = { ...d }
    this.signalingState = d.type === 'offer' ? 'have-local-offer' : 'stable'
  }
  async setRemoteDescription(d: { type: string; sdp: string }) {
    if (d.type === 'answer') this.answers.push(d.sdp)
    this.signalingState = d.type === 'offer' ? 'have-remote-offer' : 'stable'
  }
  /** 这一轮候选收集完了 */
  gathered() {
    this.localDescription!.sdp += '+candidates'
    this.iceGatheringState = 'complete'
    this.dispatchEvent(Object.assign(new Event('icecandidate'), { candidate: null }))
  }
  state(state: string) {
    this.connectionState = state
    this.onconnectionstatechange()
  }
  close() {
    this.closed = true
  }
}

const { Peer } = await import('./peer')

function setup(caller: boolean) {
  const sent: Signal[] = []
  const errors: unknown[] = []
  const lost = vi.fn()
  const peer = new Peer(
    { iceServers: [], relayOnly: false, caller },
    {
      send: async (s) => void sent.push(s),
      tracks: () => ({ audio: null, camera: null, screen: null }),
      onTrack: () => {},
      onConnected: () => {},
      onLost: lost,
      onOpen: () => {},
      onMedia: () => {},
      onError: (e) => errors.push(e),
    },
  )
  return { peer, conn: FakeConnection.last, sent, errors, lost }
}
const flush = () => vi.advanceTimersByTimeAsync(0)

describe('Peer', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    Object.assign(globalThis, { RTCPeerConnection: FakeConnection, MediaStream: class {} })
  })
  afterEach(() => {
    vi.useRealTimers()
    Object.assign(globalThis, original)
  })

  /** 主叫方第一次协商完成、已经接通 */
  async function connected() {
    const t = setup(true)
    void t.peer.start({} as MediaStreamTrack)
    await flush()
    t.conn.gathered()
    await flush()
    await t.peer.handle({ t: 'answer', sdp: 'a', n: 1 })
    t.conn.state('connected')
    expect(t.sent).toEqual([{ t: 'offer', sdp: 'offer1+candidates', n: 1 }])
    t.sent.length = 0
    return t
  }

  test('an ICE restart waits for the new round of candidates', async () => {
    const { conn, sent, lost } = await connected()
    conn.state('failed')
    await flush()
    expect(lost).toHaveBeenCalled()
    expect(sent).toEqual([])
    conn.gathered()
    await flush()
    expect(sent).toEqual([{ t: 'offer', sdp: 'offer2+candidates', n: 2 }])
  })

  test('a restart offer without an answer is sent again, and the late answer to the first is dropped', async () => {
    const { peer, conn, sent } = await connected()
    conn.state('failed')
    await flush()
    conn.gathered()
    await vi.advanceTimersByTimeAsync(8000)
    conn.gathered()
    await flush()
    expect(sent.map((s) => 'n' in s && s.n)).toEqual([2, 3])
    await peer.handle({ t: 'answer', sdp: 'late', n: 2 })
    await peer.handle({ t: 'answer', sdp: 'current', n: 3 })
    expect(conn.answers).toEqual(['a', 'current'])
    // 连上之后不再重启
    conn.state('connected')
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sent).toHaveLength(2)
  })

  test('the callee keeps asking the caller to restart until it is connected', async () => {
    const { conn, sent } = setup(false)
    conn.state('disconnected')
    await vi.advanceTimersByTimeAsync(3999)
    expect(sent).toEqual([])
    await vi.advanceTimersByTimeAsync(8001)
    expect(sent).toEqual([{ t: 'restart' }, { t: 'restart' }])
  })

  test('closing while candidates are gathered sends nothing and reports nothing', async () => {
    const { peer, sent, errors } = setup(true)
    const started = peer.start({} as MediaStreamTrack)
    await flush()
    peer.close()
    await started
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sent).toEqual([])
    expect(errors).toEqual([])
  })
})
