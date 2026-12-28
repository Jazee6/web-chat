import { afterAll, beforeAll, expect, test } from 'vitest'

type Handler = (e: unknown) => void
const handlers = new Map<string, Handler>()
const stored = new Map<string, string>()
let windows: { url: string; frameType: string; focused: boolean; focus: () => Promise<void>; postMessage: (m: unknown) => void }[] = []
const opened: string[] = []

// 所有测试文件共用一个进程：用完还原
const names = ['addEventListener', 'location', 'clients', 'caches'] as const
const originals = names.map((name) => Object.getOwnPropertyDescriptor(globalThis, name))
afterAll(() => {
  for (const [i, name] of names.entries()) {
    const original = originals[i]
    if (original) Object.defineProperty(globalThis, name, original)
    else Reflect.deleteProperty(globalThis, name)
  }
})

beforeAll(async () => {
  Object.assign(globalThis, {
    addEventListener: (type: string, fn: Handler) => handlers.set(type, fn),
    location: new URL('https://chat.invalid/sw.js'),
    clients: { matchAll: async () => windows, openWindow: async (url: string) => opened.push(url) },
    caches: {
      match: async () => undefined,
      // 打开缓存比页面读走响应体慢
      open: async () => {
        await new Promise((r) => setTimeout(r, 5))
        return { put: async (req: Request, res: Response) => stored.set(req.url, await res.text()) }
      },
    },
  })
  await import('./index')
})

/** 派发一个事件，等 waitUntil 的都结束 */
async function dispatch(type: string, event: Record<string, unknown>, read?: (res: Response) => Promise<unknown>) {
  const waits: Promise<unknown>[] = []
  let response: Promise<Response> | undefined
  handlers.get(type)!({
    ...event,
    waitUntil: (p: Promise<unknown>) => waits.push(p),
    respondWith: (p: Promise<Response>) => (response = p),
  })
  if (read) await read(await response!)
  await Promise.all(waits)
}

test('an asset outside the precache is stored even though the page has read the body', async () => {
  const url = 'https://chat.invalid/assets/rnnoise-abc.wasm'
  const fetched = new Response('wasm')
  Object.defineProperty(fetched, 'type', { value: 'basic' })
  const original = globalThis.fetch
  globalThis.fetch = (async () => fetched) as unknown as typeof fetch
  try {
    await dispatch('fetch', { request: new Request(url) }, async (res) => expect(await res.text()).toBe('wasm'))
  } finally {
    globalThis.fetch = original
  }
  expect(stored.get(url)).toBe('wasm')
})

test('clicking a notification skips the landing page and opens the chat', async () => {
  let focused = 0
  const landing = {
    url: 'https://chat.invalid/zh',
    frameType: 'top-level',
    focused: true,
    focus: async () => void focused++,
    postMessage: () => {},
  }
  const event = { notification: { close: () => {}, data: { chat_id: 'g_1' } } }
  windows = [landing]
  await dispatch('notificationclick', event)
  expect(opened).toEqual(['/c/g_1'])

  const messages: unknown[] = []
  windows = [landing, { ...landing, url: 'https://chat.invalid/c/g_2', focused: false, postMessage: (m) => messages.push(m) }]
  await dispatch('notificationclick', event)
  expect(opened).toHaveLength(1)
  expect(focused).toBe(1)
  expect(messages).toEqual([{ k: 'open-chat', chat_id: 'g_1' }])
})
