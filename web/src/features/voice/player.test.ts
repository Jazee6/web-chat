import { afterAll, expect, test } from 'vitest'

class FakeAudio extends EventTarget {
  static last: FakeAudio
  src = ''
  preload = ''
  playbackRate = 1
  currentTime = 0
  played: string[] = []
  constructor() {
    super()
    FakeAudio.last = this
  }
  async play() {
    this.played.push(this.src)
  }
  pause() {}
}
const original = { Audio: globalThis.Audio, fetch: globalThis.fetch }
let respond!: (res: Response) => void
Object.assign(globalThis, { Audio: FakeAudio, fetch: () => new Promise<Response>((r) => (respond = r)) })
afterAll(() => {
  Object.assign(globalThis, original)
})

// 通话的测试把 ./player 换成了假的，全部测试共用一个进程：带上参数取到真的
const player = (await import('./player?real' as string)) as typeof import('./player')
const track = { chatId: 'g_1', seq: 1, senderId: 'me', key: 'k', duration: 3 }

test('pausing while the recording is loading keeps it from playing later', async () => {
  const playing = player.play(track, 'me')
  // 接听电话、开始录音时都会暂停
  player.pause()
  respond(new Response('ogg'))
  await playing
  expect(FakeAudio.last.played.filter((src) => src.startsWith('blob:'))).toEqual([])

  const again = player.play(track, 'me')
  respond(new Response('ogg'))
  await again
  expect(FakeAudio.last.played.at(-1)).toStartWith('blob:')
  player.close()
})
