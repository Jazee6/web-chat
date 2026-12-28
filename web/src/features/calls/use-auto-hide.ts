import { useEffect, useEffectEvent, useRef, useState } from 'react'

const IDLE_MS = 4000
/** 这时不隐藏：菜单开着、鼠标停在按钮上、键盘焦点在按钮上 */
const BUSY = ['[data-popup-open]', 'button:hover', 'button:focus-visible'].map((s) => `[data-call-screen] ${s}`).join()

/**
 * 有画面时，标题与控制条过几秒自己隐藏：鼠标一动、键盘一按就回来，触屏上点画面切换。
 * 返回的 props 放在通话界面的元素上
 */
export function useAutoHide(enabled: boolean) {
  const timer = useRef<number>(undefined)
  const [idle, setIdle] = useState(false)

  const schedule = () => {
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => (document.querySelector(BUSY) ? schedule() : setIdle(true)), IDLE_MS)
  }
  const show = () => {
    setIdle(false)
    schedule()
  }

  const start = useEffectEvent(schedule)
  useEffect(() => {
    if (!enabled) return
    start()
    return () => {
      clearTimeout(timer.current)
      setIdle(false)
    }
  }, [enabled])

  return {
    hidden: enabled && idle,
    props: {
      onPointerMove: (e: React.PointerEvent) => {
        if (enabled && e.pointerType === 'mouse') show()
      },
      onKeyDown: () => enabled && show(),
      onFocus: () => enabled && show(),
      onClick: (e: React.MouseEvent) => {
        if (!enabled || (e.target as Element).closest('button, [role^="menu"]')) return
        if (idle) return show()
        clearTimeout(timer.current)
        setIdle(true)
      },
    },
  }
}
