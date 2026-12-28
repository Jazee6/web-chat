// 消息里的元素出现与消失（回应、状态、撤回占位、编辑后的正文、上传进度）：在已经显示的消息里出现时淡入，
// 消失时在原位淡出；随消息一起挂载或卸载的不播（消息自己有入场动画，加载历史、换会话时也不该闪）。
// 用 Web Animations API 而不是 CSS 动画：消息项带 content-visibility，CSS 动画在它显隐切换时会重播
import { DURATION, EASE_ENTER, prefersReducedMotion } from '@/lib/motion'
import { fade, pop, presence } from '@/lib/presence'

const ITEM = '[data-slot="message-scroller-item"]'

/**
 * 挂载着的消息项，由 MessageScrollerItem 的 layout effect 登记。挂载时子元素的 ref 先于它执行，
 * 所以随消息一起挂载的元素查不到它；卸载时它先于子元素注销，所以随消息一起卸载的元素查不到它
 */
const mountedItems = new WeakSet<Element>()

export function trackItem(item: Element) {
  mountedItems.add(item)
  return () => void mountedItems.delete(item)
}

function armed(el: HTMLElement) {
  const item = el.closest(ITEM)
  return item !== null && mountedItems.has(item)
}

/** 复制放进消息项：消失的元素所在的那一块常常整个换掉（上传完成后进度条连同发送中的内容一起换成发出的内容） */
const container = (el: HTMLElement) => el.closest(ITEM)

/** 淡入淡出：状态文字、撤回占位、编辑后的正文。配合 key 换掉元素时就是交叉淡入淡出 */
export const fadeMotion = presence({ ...fade, armed, container })
/** 只在消失时淡出：上传进度，完成后换上的内容与它原本一样，不用再淡入 */
export const fadeOutMotion = presence({ exit: fade.exit, armed, container })

/** 回应飞到气泡上要多久；落地后标签才弹出来 */
const FLIGHT = 260
const LAND = 500

/** 回应标签：等飞来的 emoji 落地后弹一下出现，消失时缩小淡出。别人的回应没有飞的一段，同样弹出 */
const landMotion = presence({
  enter: (reduce) =>
    reduce
      ? { opacity: [0, 1] }
      : { opacity: [0, 0, 1, 1, 1], scale: [0.4, 0.4, 1.3, 0.92, 1], offset: [0, FLIGHT / LAND - 0.02, 0.7, 0.86, 1] },
  exit: pop.exit,
  armed,
  container,
  duration: LAND,
  exitDuration: DURATION.fast,
})

/** 刚点的回应从哪里飞出：回应生效（标签出现）时用掉，太久没生效就作废 */
let launched: { emoji: string; rect: DOMRect; at: number } | null = null
const LAUNCH_TTL = 3000

/** 点了回应栏里的 emoji：记下它的位置，标签出现时从这里飞过去 */
export function launchReaction(emoji: string, from: Element) {
  launched = { emoji, rect: from.getBoundingClientRect(), at: performance.now() }
}

export const reactionMotion = (el: HTMLElement | null) => {
  if (el && launched && el.dataset.emoji === launched.emoji && armed(el)) {
    const { emoji, rect, at } = launched
    launched = null
    if (performance.now() - at < LAUNCH_TTL && !prefersReducedMotion(el.ownerDocument)) flyReaction(emoji, rect, el)
  }
  return landMotion(el)
}

function flyReaction(emoji: string, from: DOMRect, chip: HTMLElement) {
  const doc = chip.ownerDocument
  const to = chip.getBoundingClientRect()
  const flyer = doc.createElement('span')
  flyer.textContent = emoji
  flyer.ariaHidden = 'true'
  flyer.className = 'pointer-events-none fixed top-0 left-0 z-60 text-2xl leading-none'
  doc.body.append(flyer)
  const { width, height } = flyer.getBoundingClientRect()
  const at = (r: DOMRect) => [r.left + (r.width - width) / 2, r.top + (r.height - height) / 2] as const
  const [x0, y0] = at(from)
  const [x1, y1] = at(to)
  // 中途抬高一点，走弧线
  const arc = Math.min(y0, y1) - 24
  const flight = flyer.animate(
    [
      { translate: `${x0}px ${y0}px`, scale: 1 },
      { translate: `${(x0 + x1) / 2}px ${(arc + (y0 + y1) / 2) / 2}px`, scale: 1.4, offset: 0.45 },
      { translate: `${x1}px ${y1}px`, scale: 0.6 },
    ],
    { duration: FLIGHT, easing: 'ease-in-out' },
  )
  void flight.finished.catch(() => {}).finally(() => flyer.remove())
}

/** 从输入框发出、还没出现在列表里的消息（random_id） */
const sent = new Set<number>()

/** 输入框发出消息时调用：它们出现在列表里时从输入框飞过去 */
export function markSent(messages: { randomId: number }[]) {
  for (const { randomId } of messages) sent.add(randomId)
}

/**
 * 刚发出的消息从输入框的位置飞到列表里：追加后、滚动之前调用，此时量到的是它还没滚上来的位置，
 * 之后列表滑到底，两段位移叠在一起。不是刚发出的、偏好减少动效或找不到输入框时返回 false，改用普通的入场动画
 */
export function flyFromComposer(item: Element) {
  // 按 random_id 认，不看是否还在发件箱里：确认得快时，第一次渲染就已经是落库的消息
  if (!(item instanceof HTMLElement) || !sent.delete(Number(item.dataset.sendId))) return false
  const doc = item.ownerDocument
  const bubble = item.querySelector<HTMLElement>('[data-message-bubble]')
  const composer = doc.querySelector('[data-composer-input]')
  if (!bubble || !composer || prefersReducedMotion(doc)) return false
  const from = composer.getBoundingClientRect()
  const to = bubble.getBoundingClientRect()
  // 飞行途中在自己的消息项之外：先不裁切
  item.style.contentVisibility = 'visible'
  const flight = bubble.animate(
    { translate: [`${from.left - to.left}px ${from.bottom - to.bottom}px`, '0 0'], opacity: [0.3, 1, 1] },
    { duration: DURATION.emphasized + 60, easing: EASE_ENTER },
  )
  void flight.finished.catch(() => {}).finally(() => (item.style.contentVisibility = ''))
  return true
}
