// 触屏上的横向拖动（右滑回复、左拖看时间、对话列表的滑动操作）。元素要有 touch-action: pan-y：
// 纵向仍由浏览器滚动（它接手时发 pointercancel），横向的交给这里

/** 手指移动这么多像素才判断方向 */
const SLOP = 10
/** 从屏幕左缘这么近开始的留给系统的返回手势 */
const EDGE = 24
/** 自己处理横向拖动的控件，例如语音进度条 */
const IGNORE = 'input, textarea, [data-slot="slider"]'

export type PanSession = {
  /** dx 从判定方向的位置算起 */
  move: (dx: number) => void
  end: (dx: number) => void
  /** 被系统打断：回到原位，不触发操作 */
  cancel: () => void
}

/** start 在方向确定时调用，返回 null 表示这次不处理；返回的函数取消监听 */
export function trackPan(el: HTMLElement, start: (direction: 'left' | 'right', target: Element) => PanSession | null) {
  let id = -1
  let x0 = 0
  let y0 = 0
  let session: PanSession | null = null

  const reset = () => {
    id = -1
    session = null
  }
  const down = (e: PointerEvent) => {
    if (e.pointerType !== 'touch' || !e.isPrimary || e.clientX < EDGE || (e.target as Element).closest(IGNORE)) return
    id = e.pointerId
    x0 = e.clientX
    y0 = e.clientY
  }
  const move = (e: PointerEvent) => {
    if (e.pointerId !== id) return
    const dx = e.clientX - x0
    if (session) return session.move(dx)
    const dy = e.clientY - y0
    if (Math.hypot(dx, dy) < SLOP) return
    session = Math.abs(dx) > Math.abs(dy) ? start(dx > 0 ? 'right' : 'left', e.target as Element) : null
    if (!session) return reset()
    x0 = e.clientX
    el.setPointerCapture(id)
  }
  const up = (e: PointerEvent) => {
    if (e.pointerId !== id) return
    const current = session
    reset()
    current?.end(e.clientX - x0)
  }
  const cancel = (e: PointerEvent) => {
    if (e.pointerId !== id) return
    const current = session
    reset()
    current?.cancel()
  }

  el.addEventListener('pointerdown', down)
  el.addEventListener('pointermove', move)
  el.addEventListener('pointerup', up)
  el.addEventListener('pointercancel', cancel)
  return () => {
    el.removeEventListener('pointerdown', down)
    el.removeEventListener('pointermove', move)
    el.removeEventListener('pointerup', up)
    el.removeEventListener('pointercancel', cancel)
  }
}

/** 越拖越紧：位移趋近 limit，不超过它 */
export function resist(distance: number, limit: number) {
  return limit * (1 - Math.exp(-distance / limit))
}
