import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test'
import { vi } from 'vitest'

class OpFailure extends Error {
  readonly code: string
  constructor(code: string) {
    super(code)
    this.code = code
  }
}
const realTimeout = globalThis.setTimeout
let replies: (boolean | Error)[] = []
const delivered: string[] = []
void mock.module('@/sync/client', () => ({
  OpFailure,
  call: async (_op: string, { data }: { data: string }) => {
    const reply = replies.shift() ?? true
    if (reply instanceof Error) throw reply
    if (reply) delivered.push(data)
    return reply
  },
}))

const { Signaling } = await import('./signaling')
const { deflate, inflate } = await import('./common')

describe('Signaling', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    replies = []
    delivered.length = 0
  })
  afterEach(() => vi.useRealTimers())

  const read = async () => Promise.all(delivered.map(async (d) => JSON.parse(await inflate(d))))
  /** 压缩用真实的流，不受假定时器影响，要让它跑完 */
  const settle = async (ms = 0) => {
    for (let i = 0; i < 10; i++) await new Promise((r) => realTimeout(r, 1))
    await vi.advanceTimersByTimeAsync(ms)
  }

  test('being offline counts as not delivered and is retried', async () => {
    replies = [new OpFailure('offline'), false]
    const s = new Signaling('chat', 'c1')
    const sent = s.send({ t: 'restart' })
    await settle(500)
    await settle(1000)
    await sent
    expect(await read()).toEqual([{ t: 'restart' }])
  })

  test('a newer signal replaces the one still being retried', async () => {
    replies = [false]
    const s = new Signaling('chat', 'c1')
    const first = s.send({ t: 'offer', sdp: 'old', n: 1 })
    await settle()
    await s.send({ t: 'offer', sdp: 'new', n: 2 })
    await settle(500)
    await first
    expect(await read()).toEqual([{ t: 'offer', sdp: 'new', n: 2 }])
  })

  test('other errors are not retried', async () => {
    replies = [new OpFailure('call_ended')]
    await expect(new Signaling('chat', 'c1').send({ t: 'restart' })).rejects.toThrow('call_ended')
  })

  test('signals that arrive before the connection exists are handed over in order', async () => {
    const s = new Signaling('chat', 'c1')
    const got: string[] = []
    s.receive('c1', await deflate(JSON.stringify({ t: 'offer', sdp: '1' })))
    s.receive('other', await deflate(JSON.stringify({ t: 'offer', sdp: 'x' })))
    await settle()
    s.attach(async (signal) => void got.push('sdp' in signal ? signal.sdp : signal.t))
    s.receive('c1', await deflate(JSON.stringify({ t: 'offer', sdp: '2' })))
    await settle()
    expect(got).toEqual(['1', '2'])
  })
})
