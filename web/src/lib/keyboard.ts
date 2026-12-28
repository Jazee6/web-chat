// iOS Safari 的软键盘。点输入框时它把整页往上推，好让输入框露出来，但推的距离把地址栏与键盘重叠的一截算了两遍
// （https://bugs.webkit.org/show_bug.cgi?id=292603）：页面与键盘之间空出近 100px，标题栏被推出屏幕，
// 而且脚本读到的滚动位置还是 0，没法归位。所以不让它推：带着 preventScroll 聚焦，再自己把页面缩到可见区域那么高。
// Android 由浏览器缩小页面（viewport 的 interactive-widget），用不着这些

/** 差得比这多才算软键盘：外接键盘时的工具条、收放中的地址栏都比它矮 */
const MIN_KEYBOARD = 120

const TEXT_FIELD =
  'textarea, input:not([type="checkbox"], [type="radio"], [type="range"], [type="file"], [type="button"], [type="submit"]), [contenteditable="true"]'

type Sizes = {
  /** 没有键盘时可见区域的高度 */
  full: number
  /** 现在可见区域的高度与缩放 */
  visible: number
  scale: number
}

/** 软键盘是否占掉了可见区域的一截。双指放大时可见区域也变小，乘回缩放比例 */
export function keyboardCovers({ full, visible, scale }: Sizes) {
  return full - visible * scale > MIN_KEYBOARD
}

/** 页面里的文字输入框。弹窗自己固定在屏幕上，里面的仍由浏览器处理 */
function pageField(target: EventTarget | null) {
  if (!(target instanceof HTMLElement) || !target.matches(TEXT_FIELD)) return null
  return target.closest('[role="dialog"], [role="alertdialog"]') ? null : target
}

/** 从 el 往上找，有没有能滚动的一层 */
function canScroll(el: Element | null) {
  for (; el && el !== document.body; el = el.parentElement) {
    if (el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth) continue
    const { overflowX, overflowY } = getComputedStyle(el)
    if (/auto|scroll/.test(overflowX + overflowY)) return true
  }
  return false
}

/** 只有 iOS 的 WebKit 支持 -webkit-touch-callout */
const isIos = () => CSS.supports('-webkit-touch-callout', 'none')

/** 样式在 index.css：--app-height 与 --safe-bottom 由各页面使用，--app-top 抵掉仍然发生的滚动 */
export function trackKeyboard() {
  const viewport = window.visualViewport
  if (!viewport || !isIos()) return
  const root = document.documentElement
  // 没有键盘时的高度，横竖屏分开记。不与布局视口比：较新的 WebKit 也会随键盘缩小它
  const fullHeights = new Map<number, number>()
  let open = false

  const update = () => {
    const visible = viewport.height * viewport.scale
    const width = Math.round(viewport.width * viewport.scale)
    const full = Math.max(fullHeights.get(width) ?? 0, root.clientHeight, visible)
    fullHeights.set(width, full)
    const field = pageField(document.activeElement)

    if (field && keyboardCovers({ full, visible: viewport.height, scale: viewport.scale })) {
      root.dataset.keyboard = ''
      root.style.setProperty('--app-height', `${viewport.height}px`)
      root.style.setProperty('--app-top', `${viewport.pageTop}px`)
      if (!open) {
        open = true
        // 聚焦时没有滚动，列表中间的输入框可能还在键盘下面
        if (field.getBoundingClientRect().bottom > viewport.offsetTop + viewport.height) field.scrollIntoView({ block: 'center' })
      }
    } else if (open) {
      open = false
      delete root.dataset.keyboard
      root.style.removeProperty('--app-height')
      root.style.removeProperty('--app-top')
      // 收起后 iOS 有时留着一点偏移
      window.scrollTo(0, 0)
    }
  }
  update()
  viewport.addEventListener('resize', update)
  viewport.addEventListener('scroll', update)

  // 点按松手后才有 mousedown（滑动没有），默认动作就是聚焦：换成不滚动的聚焦。鼠标与触控板照旧，点哪里光标就落在哪里
  let touch = false
  document.addEventListener('pointerdown', (e) => (touch = e.pointerType === 'touch'), { capture: true, passive: true })
  document.addEventListener(
    'mousedown',
    (e) => {
      const field = touch ? pageField(e.target) : null
      if (!field || field === document.activeElement || field.matches(':disabled')) return
      e.preventDefault()
      field.focus({ preventScroll: true })
    },
    { capture: true },
  )

  // 键盘弹出时整页在 iOS 眼里仍然可以拖动：按在滚动区之外的，不让它拖走。双指缩放与调整选区照旧
  document.addEventListener(
    'touchmove',
    (e) => {
      if (!open || e.touches.length > 1 || !e.cancelable || !(e.target instanceof Element)) return
      const { target } = e
      const selecting = target instanceof HTMLTextAreaElement && target.selectionStart !== target.selectionEnd
      if (!selecting && !canScroll(target)) e.preventDefault()
    },
    { capture: true, passive: false },
  )
}
