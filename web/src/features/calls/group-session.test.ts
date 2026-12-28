import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import type { GroupCall, GroupCallMember } from 'shared/protocol'
import { vi } from 'vitest'

class OpFailure extends Error {
  readonly code: string
  constructor(code: string) {
    super(code)
    this.code = code
  }
}

const ops: { op: string; args: Record<string, unknown> }[] = []
/** 各操作的应答；没有的返回 null */
let answer: Record<string, (args: Record<string, unknown>) => unknown> = {}
let onGroupCall: (chatId: string, call: GroupCall | null, mine: boolean, dropped: boolean) => void = () => {}
const toasts: string[] = []
void mock.module('@/sync/client', () => ({
  OpFailure,
  tabId: 'this-tab',
  call: async (op: string, args: Record<string, unknown>) => {
    ops.push({ op, args })
    return answer[op]?.(args) ?? null
  },
  onGroupCall: (listener: typeof onGroupCall) => (onGroupCall = listener),
  onReady: () => {},
}))
const mics: { closed: boolean; enabled: boolean; track: object; close: () => void }[] = []
void mock.module('@/features/av/microphone', () => ({
  openMicrophone: async () => {
    const mic = { closed: false, enabled: true, track: {}, close: () => void (mic.closed = true) }
    mics.push(mic)
    return mic
  },
}))
void mock.module('@/features/av/camera', () => ({ openCamera: async () => ({}) }))
void mock.module('@/features/pip/pip', () => ({ inPip: false }))
void mock.module('@/features/voice/player', () => ({ pause: () => {} }))
void mock.module('@/components/ui/toast', () => ({ toast: { add: ({ title }: { title: string }) => toasts.push(title) } }))

class FakeConnection {
  static all: FakeConnection[] = []
  connectionState = 'new'
  signalingState = 'stable'
  localDescription = { sdp: 'v=0' }
  closed = false
  onconnectionstatechange: () => void = () => {}
  constructor() {
    FakeConnection.all.push(this)
  }
  addTransceiver = () => ({ mid: '0', stop() {}, sender: { replaceTrack: async () => {} } })
  createOffer = async () => ({})
  createAnswer = async () => ({})
  setLocalDescription = async () => {}
  setRemoteDescription = async () => {}
  getStats = async () => new Map()
  close() {
    this.closed = true
  }
}

const original = {
  RTCPeerConnection: globalThis.RTCPeerConnection,
  addEventListener: globalThis.addEventListener,
  locks: Object.getOwnPropertyDescriptor(navigator, 'locks'),
}
let locked = false
Object.assign(globalThis, { RTCPeerConnection: FakeConnection, addEventListener: () => {} })
Object.defineProperty(navigator, 'locks', {
  configurable: true,
  value: {
    request: async (_name: string, _options: object, fn: (lock: object | null) => Promise<void> | undefined) => {
      if (locked) return fn(null)
      locked = true
      await fn({})
      locked = false
    },
  },
})

const group = await import('./group-session')
group.startGroupCalls('me')

const CHAT = 'g_1'
const person = (user_id: string, tracks: GroupCallMember['tracks'] = {}) => ({ user_id, muted: true, tracks }) as unknown as GroupCallMember
const room = (...participants: GroupCallMember[]) => ({ call_id: 'c1', chat_id: CHAT, started_at: 0, participants }) as unknown as GroupCall
const count = (op: string) => ops.filter((o) => o.op === op).length
/** 队列里的压缩用真实的流，要让它跑完：假定时器启用之前先留下真的 */
const realTimeout = globalThis.setTimeout
const settle = async (ms = 0) => {
  await vi.advanceTimersByTimeAsync(ms)
  for (let i = 0; i < 10; i++) await new Promise((r) => realTimeout(r, 1))
}

describe('group call', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    FakeConnection.all = []
    mics.length = 0
    ops.length = 0
    toasts.length = 0
    answer = {
      joinGroupCall: () => ({ call: room(person('me'), person('bob', { mic: 'bob-mic' })), iceServers: [] }),
      pullGroupCall: () => ({ sdp: 'v=0', tracks: [{ user_id: 'bob', slot: 'mic', track: 'bob-mic', mid: '1' }] }),
      publishGroupCall: () => 'v=0',
    }
  })
  afterEach(async () => {
    await group.leaveGroupCall()
    await settle()
    vi.useRealTimers()
  })
  afterAll(() => {
    Object.assign(globalThis, { RTCPeerConnection: original.RTCPeerConnection, addEventListener: original.addEventListener })
    if (original.locks) Object.defineProperty(navigator, 'locks', original.locks)
    else Reflect.deleteProperty(navigator, 'locks')
  })

  test('media that could not be pulled is pulled again without waiting for a change', async () => {
    const good = answer.pullGroupCall!
    answer.pullGroupCall = () => ({ sdp: null, tracks: [{ user_id: 'bob', slot: 'mic', error: 'gone' }] })
    await group.joinGroupCall(CHAT)
    await settle()
    expect(count('pullGroupCall')).toBe(1)
    answer.pullGroupCall = () => {
      throw new OpFailure('offline')
    }
    await settle(1000)
    expect(count('pullGroupCall')).toBe(2)
    answer.pullGroupCall = good
    await settle(2000)
    expect(count('pullGroupCall')).toBe(3)
    await settle(60_000)
    expect(count('pullGroupCall')).toBe(3)
  })

  test('a failed SDP exchange rejoins and pulls everything again', async () => {
    let failures = 1
    answer.answerGroupCall = () => {
      if (failures-- > 0) throw new OpFailure('internal')
    }
    await group.joinGroupCall(CHAT)
    await settle()
    await settle()
    expect(count('joinGroupCall')).toBe(2)
    expect(count('pullGroupCall')).toBe(2)
    expect(FakeConnection.all.map((c) => c.closed)).toEqual([true, false])
    expect(group.inGroupCall(CHAT)).toBe(true)
  })

  test('losing the connection while offline waits for the network and then rejoins', async () => {
    await group.joinGroupCall(CHAT)
    await settle()
    const good = answer.joinGroupCall!
    answer.joinGroupCall = () => {
      throw new OpFailure('offline')
    }
    const first = FakeConnection.all[0]!
    first.connectionState = 'failed'
    first.onconnectionstatechange()
    await settle(5000)
    expect(group.inGroupCall(CHAT)).toBe(true)
    expect(toasts).toEqual([])
    answer.joinGroupCall = good
    await settle(1000)
    expect(FakeConnection.all).toHaveLength(2)
    expect(count('pullGroupCall')).toBe(2)
    expect(group.inGroupCall(CHAT)).toBe(true)
  })

  test('leaving while joining and joining again leaves one connection and no error', async () => {
    let release!: () => void
    const good = answer.joinGroupCall!
    const held = new Promise<void>((r) => (release = r))
    answer.joinGroupCall = async (args) => {
      await held
      return good(args)
    }
    const first = group.joinGroupCall(CHAT)
    await settle()
    await group.leaveGroupCall()
    await settle()
    answer.joinGroupCall = good
    const second = group.joinGroupCall(CHAT)
    await settle()
    release()
    await Promise.all([first, second])
    await settle()
    expect(FakeConnection.all.filter((c) => !c.closed)).toHaveLength(1)
    expect(mics.filter((m) => !m.closed)).toHaveLength(0)
    expect(toasts).toEqual([])
  })

  test('being removed after a long disconnect does not claim another device joined', async () => {
    await group.joinGroupCall(CHAT)
    await settle()
    onGroupCall(CHAT, room(person('me'), person('bob')), false, true)
    expect(toasts).toEqual(['You’re no longer in the call'])
  })
})
