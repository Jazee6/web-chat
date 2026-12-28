import { PING, PONG } from 'shared/protocol'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { Connection } from './connection'

class FakeSocket {
  static all: FakeSocket[] = []
  onopen: (() => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onclose: ((e: { code: number }) => void) | null = null
  sent: string[] = []
  closed = false
  constructor() {
    FakeSocket.all.push(this)
  }
  send(data: string) {
    this.sent.push(data)
  }
  close() {
    this.closed = true
  }
}

const original = { WebSocket: globalThis.WebSocket, addEventListener: globalThis.addEventListener }
let online: () => void

beforeEach(() => {
  vi.useFakeTimers()
  FakeSocket.all = []
  Object.assign(globalThis, {
    WebSocket: FakeSocket,
    addEventListener: (type: string, fn: () => void) => {
      if (type === 'online') online = fn
    },
  })
})
afterEach(() => {
  Object.assign(globalThis, original)
  vi.useRealTimers()
})

function connect() {
  const opened = vi.fn()
  const noop = () => {}
  const conn = new Connection('wss://example.invalid/ws', {
    onOpen: opened,
    onUpdates: noop,
    onEvents: noop,
    onStatus: noop,
    onHandshakeFailures: noop,
    onRevoked: noop,
    onOutdated: noop,
  })
  conn.start()
  const ws = FakeSocket.all[0]!
  ws.onopen!()
  return { conn, ws, opened }
}

describe('Connection when the network changes', () => {
  test('a dead connection is replaced within seconds, and its requests fail', async () => {
    const { conn, ws } = connect()
    const request = conn.request('calls.current', {})
    const failed = expect(request).rejects.toThrow('offline')
    online()
    expect(ws.sent.at(-1)).toBe(PING)
    vi.advanceTimersByTime(4999)
    expect(FakeSocket.all).toHaveLength(1)
    vi.advanceTimersByTime(1)
    await failed
    expect(ws.closed).toBe(true)
    expect(FakeSocket.all).toHaveLength(2)
  })

  test('a connection that still answers is kept', () => {
    const { ws } = connect()
    online()
    online()
    ws.onmessage!({ data: PONG })
    vi.advanceTimersByTime(20_000)
    expect(ws.closed).toBe(false)
    expect(FakeSocket.all).toHaveLength(1)
  })
})
