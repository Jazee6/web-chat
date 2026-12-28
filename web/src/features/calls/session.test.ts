import { beforeEach, describe, expect, mock, test } from 'bun:test'
import type { Call } from 'shared/protocol'

// 状态机只在这里替换掉标签页与设备的部分：同步 Worker 的请求、麦克风与摄像头
const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}
const tick = () => new Promise((r) => setTimeout(r, 0))

class FakeDevice {
  enabled = true
  closed = false
  track = { kind: 'audio' }
  stream = { getVideoTracks: () => [{}], getTracks: () => [] }
  close() {
    this.closed = true
  }
}

let mics: ReturnType<typeof deferred<FakeDevice>>[] = []
let cameras: ReturnType<typeof deferred<FakeDevice>>[] = []
let onCall: (call: Call | null, tab: string | null) => void = () => {}
const ops: { op: string; args: Record<string, unknown> }[] = []

class OpFailure extends Error {
  readonly code: string
  constructor(code: string) {
    super(code)
    this.code = code
  }
}

void mock.module('@/sync/client', () => ({
  OpFailure,
  tabId: 'this-tab',
  call: async (op: string, args: Record<string, unknown>) => {
    ops.push({ op, args })
    if (op === 'callState') return { call: null, tab: null }
    if (op === 'acceptCall') return { call: { ...ringing, call_id: args.callId, state: 'active' }, iceServers: [] }
    return null
  },
  onCall: (listener: typeof onCall) => (onCall = listener),
  onCallSignal: () => {},
  onReady: () => {},
}))
const open = <T>(list: ReturnType<typeof deferred<T>>[]) => {
  const d = deferred<T>()
  list.push(d)
  return d.promise
}
void mock.module('@/features/av/microphone', () => ({ openMicrophone: () => open(mics) }))
void mock.module('@/features/av/camera', () => ({ openCamera: () => open(cameras) }))
void mock.module('@/features/pip/pip', () => ({ inPip: false }))
void mock.module('@/features/voice/player', () => ({ pause: () => {} }))
void mock.module('@/components/ui/toast', () => ({ toast: { add: () => {} } }))
void mock.module('./tones', () => ({ playRingback: () => ({ stop() {} }), playRingtone: () => ({ stop() {} }) }))

class FakeConnection extends EventTarget {
  connectionState = 'new'
  iceGatheringState = 'complete'
  signalingState = 'stable'
  getTransceivers = () => []
  createDataChannel = () => ({ readyState: 'connecting', close() {} })
  close() {}
}
Object.assign(globalThis, { RTCPeerConnection: FakeConnection, MediaStream: class {}, addEventListener: () => {} })

const ringing: Call = { call_id: 'c1', chat_id: 'p:a:b', caller_id: 'b', callee_id: 'a', state: 'ringing', started_at: 0 }
const session = await import('./session')
session.startCalls('a')

let calls = 0

describe('one-to-one call devices', () => {
  beforeEach(async () => {
    await session.hangUp()
    mics = []
    cameras = []
    ops.length = 0
    onCall({ ...ringing, call_id: `c${calls++}` }, null)
  })

  test('muting while the microphone is still opening keeps it muted', async () => {
    const accepting = session.acceptCall(false)
    session.toggleMic()
    const mic = new FakeDevice()
    mics[0]!.resolve(mic)
    await accepting
    expect(mic.enabled).toBe(false)
  })

  test('a second click while the camera is opening does not open another one', async () => {
    const accepting = session.acceptCall(false)
    mics[0]!.resolve(new FakeDevice())
    await accepting
    const first = session.toggleCamera()
    const second = session.toggleCamera()
    expect(cameras).toHaveLength(1)
    const camera = new FakeDevice()
    cameras[0]!.resolve(camera)
    await Promise.all([first, second])
    await session.hangUp()
    await tick()
    expect(camera.closed).toBe(true)
  })

  test('a permission prompt denied after hanging up does not touch the next call', async () => {
    const first = session.acceptCall(false)
    await session.hangUp()
    const next = { ...ringing, call_id: 'next' }
    onCall(next, null)
    const second = session.acceptCall(false)
    ops.length = 0
    mics[0]!.reject(new DOMException('denied', 'NotAllowedError'))
    await first
    expect(ops).toEqual([])
    mics[1]!.resolve(new FakeDevice())
    await second
    expect(ops).toEqual([{ op: 'acceptCall', args: { chatId: next.chat_id, callId: 'next' } }])
  })

  test('a call answered on another device is left alone by the one still waiting for the microphone', async () => {
    const call = { ...ringing, call_id: 'elsewhere' }
    await session.hangUp()
    onCall(call, null)
    const accepting = session.acceptCall(false)
    ops.length = 0
    onCall({ ...call, state: 'active' }, null)
    mics.at(-1)!.reject(new DOMException('denied', 'NotAllowedError'))
    await accepting
    await session.hangUp()
    expect(ops).toEqual([])
  })
})
