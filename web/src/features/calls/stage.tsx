// 通话界面共用的外观：头像虚化成的背景、底部的玻璃控制条、可以拖到四角的小窗
import { useRef, type ReactNode } from 'react'
import { MonitorUpIcon, PhoneOffIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Toggle } from '@/components/ui/toggle'
import { DURATION, EASE_ENTER, prefersReducedMotion } from '@/lib/motion'
import { cn } from '@/lib/utils'
import { Tip } from './streams'

/** 头像放大虚化铺满；没有头像时露出下面的底色。视频画面四周的空隙也露出它 */
export function Backdrop({ image }: { image: string | null }) {
  if (!image) return null
  return (
    <div aria-hidden className="absolute inset-0 overflow-hidden">
      <img src={image} alt="" className="size-full scale-125 object-cover opacity-50 blur-3xl" />
    </div>
  )
}

export function ControlBar({ children }: { children: ReactNode }) {
  return <div className="flex items-center gap-2 rounded-full glass p-2">{children}</div>
}

export function ScreenToggle({ on, disabled, onToggle }: { on: boolean; disabled?: boolean; onToggle: () => void }) {
  return (
    <Tip label={on ? 'Stop sharing' : 'Share screen'}>
      <Toggle variant="call" size="icon-xl" pressed={on} disabled={disabled} onPressedChange={onToggle}>
        <MonitorUpIcon />
      </Toggle>
    </Tip>
  )
}

export function HangUpButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Tip label={label}>
      <Button variant="destructive-solid" size="icon-xl" onClick={onClick}>
        <PhoneOffIcon />
      </Button>
    </Tip>
  )
}

/**
 * 自己的画面（与缩小的对方画面）：可以拖动，松手滑到最近的角落。放在 relative 的容器里；
 * 上下让出标题与控制条，位置只是 data-x / data-y 两个属性，窗口大小变化时仍贴着那个角
 */
export function FloatingWindow({ children }: { children: ReactNode }) {
  const drag = useRef<{ x: number; y: number } | null>(null)

  const drop = (el: HTMLDivElement) => {
    if (!drag.current) return
    drag.current = null
    const from = el.getBoundingClientRect()
    const area = el.offsetParent!.getBoundingClientRect()
    el.dataset.x = from.left + from.width / 2 < area.left + area.width / 2 ? 'left' : 'right'
    el.dataset.y = from.top + from.height / 2 < area.top + area.height / 2 ? 'top' : 'bottom'
    el.style.translate = ''
    if (prefersReducedMotion(el.ownerDocument)) return
    const to = el.getBoundingClientRect()
    el.animate(
      { translate: [`${from.left - to.left}px ${from.top - to.top}px`, '0 0'] },
      { duration: DURATION.emphasized, easing: EASE_ENTER },
    )
  }

  return (
    <div
      data-x="right"
      data-y="bottom"
      className="absolute z-10 flex w-28 cursor-grab touch-none flex-col gap-2 select-none *:rounded-2xl *:shadow-lg active:cursor-grabbing data-[x=left]:left-3 data-[x=right]:right-3 data-[y=bottom]:bottom-[calc(6.5rem+env(safe-area-inset-bottom))] data-[y=top]:top-20 md:w-48"
      onPointerDown={(e) => {
        if (e.button !== 0) return
        drag.current = { x: e.clientX, y: e.clientY }
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (!drag.current) return
        e.currentTarget.style.translate = `${e.clientX - drag.current.x}px ${e.clientY - drag.current.y}px`
      }}
      onPointerUp={(e) => drop(e.currentTarget)}
      onPointerCancel={(e) => drop(e.currentTarget)}
      // 拖动结束的点击不算点在画面上（会切换控制条）
      onClick={(e) => e.stopPropagation()}
    >
      {children}
    </div>
  )
}

/** 标题与控制条淡出时用：看不见，也点不到；键盘移进来时由 useAutoHide 重新显示 */
export function Chrome({ hidden, className, children }: { hidden: boolean; className?: string; children: ReactNode }) {
  return (
    <div
      data-hidden={hidden || undefined}
      className={cn('transition-opacity duration-standard data-hidden:pointer-events-none data-hidden:opacity-0', className)}
    >
      {children}
    </div>
  )
}
