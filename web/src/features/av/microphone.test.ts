import { afterAll, afterEach, expect, test } from 'vitest'

class FakeTrack extends EventTarget {
  kind = 'audio'
  enabled = true
  readyState = 'live'
  private readonly device: string
  constructor(device: string) {
    super()
    this.device = device
  }
  // 浏览器在音轨结束后仍返回原来的设备
  getSettings = () => ({ deviceId: this.device, groupId: `g-${this.device}` })
  stop() {
    this.readyState = 'ended'
  }
  /** 设备被拔掉 */
  unplug() {
    this.readyState = 'ended'
    this.dispatchEvent(new Event('ended'))
  }
}

let plugged: string[] = []
const taken: FakeTrack[] = []
const devices = Object.assign(new EventTarget(), {
  enumerateDevices: async () => plugged.map((id) => ({ kind: 'audioinput', deviceId: id, groupId: `g-${id}`, label: id })),
  getUserMedia: async () => {
    if (plugged.length === 0) throw new DOMException('none', 'NotFoundError')
    const track = new FakeTrack(plugged[0]!)
    taken.push(track)
    return { getAudioTracks: () => [track], getTracks: () => [track] }
  },
})
const original = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices')
Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: devices })
const listening = globalThis.addEventListener
globalThis.addEventListener ??= () => {}

// 通话的测试把 ./microphone 换成了假的，全部测试共用一个进程：带上参数取到真的
const { openMicrophone } = (await import('./microphone?real' as string)) as typeof import('./microphone')

afterAll(() => {
  if (original) Object.defineProperty(navigator, 'mediaDevices', original)
  else Reflect.deleteProperty(navigator, 'mediaDevices')
  globalThis.addEventListener = listening
})
afterEach(() => {
  taken.length = 0
})

const tick = () => new Promise((r) => setTimeout(r, 5))
const change = async (ids: string[]) => {
  plugged = ids
  devices.dispatchEvent(new Event('devicechange'))
  await tick()
}

test('the only microphone comes back after it was unplugged', async () => {
  plugged = ['usb']
  const mic = await openMicrophone({ follow: true })
  const tracks: unknown[] = []
  mic.onTrack = (track) => tracks.push(track)
  await tick()
  plugged = []
  taken[0]!.unplug()
  await change([])
  expect(tracks).toEqual([])
  await change(['usb'])
  expect(tracks).toEqual([taken.at(-1)])
  expect(taken.at(-1)!.readyState).toBe('live')

  // 之后没断的不再重取
  const count = taken.length
  await change(['usb', 'other'])
  expect(taken).toHaveLength(count)
  mic.close()
})

test('a muted microphone stays muted after it comes back', async () => {
  await change(['usb'])
  const mic = await openMicrophone({ follow: true })
  mic.enabled = false
  plugged = []
  taken[0]!.unplug()
  await change([])
  await change(['usb'])
  expect(taken.at(-1)!.readyState).toBe('live')
  expect(taken.at(-1)!.enabled).toBe(false)
  mic.close()
})
