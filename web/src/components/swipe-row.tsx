import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react'

import { Button } from '@/components/ui/button'
import { haptic } from '@/lib/haptics'
import { DURATION, EASE_ENTER, prefersReducedMotion } from '@/lib/motion'
import { resist, trackPan } from '@/lib/pan'

export type SwipeAction = { label: string; icon: ReactNode; onSelect: () => void; destructive?: boolean }

/** 每个按钮占的宽度：圆钮加间距 */
const SLOT = 56
/** 右滑过这么多就执行 leading */
const COMMIT_AT = 64

/**
 * 触屏上可以横滑的一行（放在有 p-2 的列表里，滑出去的部分延伸到列表边缘）：右滑过了触发点松手就执行 leading；左滑露出 trailing 的按钮，点按钮执行，点别处收起。
 * 按钮只在滑动时挂载；同样的操作要在长按菜单里也有，读屏与键盘用那一份
 */
export function SwipeRow({ leading, trailing, children }: { leading: SwipeAction; trailing: SwipeAction[]; children: ReactNode }) {
  const rowRef = useRef<HTMLDivElement>(null)
  const frontRef = useRef<HTMLDivElement>(null)
  /** 按钮挂载着：正在滑，或停在露出按钮的位置 */
  const [active, setActive] = useState(false)
  const [open, setOpen] = useState(false)
  const width = trailing.length * SLOT + 8

  const settle = (x: number) => {
    const front = frontRef.current!
    const from = front.style.translate || '0'
    front.style.translate = x ? `${x}px` : ''
    setOpen(x !== 0)
    const done = () => x === 0 && setActive(false)
    if (prefersReducedMotion()) return done()
    front.animate({ translate: [from, `${x}px`] }, { duration: DURATION.standard, easing: EASE_ENTER }).finished.then(done, () => {})
  }

  const start = useEffectEvent((direction: 'left' | 'right') => {
    const front = frontRef.current!
    const base = open ? -width : 0
    let x = base
    let armed = false
    setActive(true)
    return {
      move(dx: number) {
        const raw = base + dx
        // 右滑有阻尼；左滑跟手，拖过按钮的宽度后变紧
        x = raw > 0 ? resist(raw, COMMIT_AT * 1.5) : raw < -width ? -width - resist(-width - raw, 24) : raw
        front.style.translate = `${x}px`
        const commit = base === 0 && direction === 'right' && raw > COMMIT_AT
        if (commit === armed) return
        armed = commit
        front.toggleAttribute('data-armed', armed)
        if (armed) haptic()
      },
      end() {
        front.removeAttribute('data-armed')
        settle(x < -width / 2 ? -width : 0)
        if (armed) leading.onSelect()
      },
      cancel() {
        front.removeAttribute('data-armed')
        settle(base)
      },
    }
  })
  useEffect(() => trackPan(rowRef.current!, (direction) => start(direction)), [])

  // 停在露出按钮的位置时，点别处收起
  const close = useEffectEvent((e: PointerEvent) => {
    if (!rowRef.current!.contains(e.target as Node)) settle(0)
  })
  useEffect(() => {
    if (!open) return
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [open])

  return (
    <div ref={rowRef} className="-mx-2 touch-pan-y touch-pinch-zoom overflow-x-clip px-2">
      <div
        ref={frontRef}
        className="group/swipe relative"
        onClickCapture={(e) => {
          if (!open || (e.target as Element).closest('[data-swipe-action]')) return
          e.preventDefault()
          e.stopPropagation()
          settle(0)
        }}
      >
        {children}
        {active && (
          <>
            <div className="absolute inset-y-0 end-full flex w-14 items-center justify-center" aria-hidden>
              <div className="grid size-10 place-items-center rounded-full bg-secondary text-secondary-foreground transition-[scale,background-color,color] group-data-armed/swipe:scale-110 group-data-armed/swipe:bg-primary group-data-armed/swipe:text-primary-foreground [&_svg]:size-4">
                {leading.icon}
              </div>
            </div>
            <div className="absolute inset-y-0 start-full flex items-center gap-4 ps-2">
              {trailing.map((action) => (
                <Button
                  key={action.label}
                  data-swipe-action=""
                  variant={action.destructive ? 'destructive' : 'secondary'}
                  size="icon-lg"
                  aria-label={action.label}
                  onClick={() => {
                    settle(0)
                    action.onSelect()
                  }}
                >
                  {action.icon}
                </Button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}
