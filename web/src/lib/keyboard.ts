// iOS 弹出软键盘时不缩小页面（不支持 viewport 的 interactive-widget）：它把整页往上推，底部的安全区也不归零，
// 贴在底部的输入栏就浮得很高。这里让页面的高度跟着可见区域走，再把推走的滚动归位。
// Android 自己会缩小页面，可见区域与页面一样高，这里什么都不做

/** 差得比这多才算软键盘：外接键盘时的工具条、收放中的地址栏都比它矮 */
const MIN_KEYBOARD = 120

type Sizes = {
  /** 页面（布局视口）的高度 */
  layout: number
  /** 可见区域的高度与缩放 */
  visible: number
  scale: number
}

/** 软键盘是否盖住了页面。双指放大时可见区域也变小，乘回缩放比例 */
export function keyboardCovers({ layout, visible, scale }: Sizes) {
  return layout - visible * scale > MIN_KEYBOARD
}

/** 弹窗自己固定在屏幕上，里面的输入框由浏览器推到看得见的地方 */
function inPage(el: Element | null) {
  return el !== null && el.closest('[role="dialog"], [role="alertdialog"]') === null
}

/** 样式在 index.css：--app-height 与 --safe-bottom 由各页面使用，--app-top 抵掉还没归位的滚动 */
export function trackKeyboard() {
  const viewport = window.visualViewport
  if (!viewport) return
  const root = document.documentElement
  let open = false

  const update = () => {
    const covered = keyboardCovers({ layout: root.clientHeight, visible: viewport.height, scale: viewport.scale })
    if (covered && inPage(document.activeElement)) {
      open = true
      root.dataset.keyboard = ''
      root.style.setProperty('--app-height', `${viewport.height}px`)
      root.style.setProperty('--app-top', `${viewport.pageTop}px`)
      if (viewport.pageTop > 0) window.scrollTo(0, 0)
    } else if (open) {
      open = false
      delete root.dataset.keyboard
      root.style.removeProperty('--app-height')
      root.style.removeProperty('--app-top')
      // 收起后 iOS 有时留着一点偏移
      window.scrollTo(0, 0)
    }
  }
  viewport.addEventListener('resize', update)
  viewport.addEventListener('scroll', update)
}
