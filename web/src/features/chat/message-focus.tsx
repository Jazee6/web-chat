import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { REACTIONS, type ReactionEmoji } from 'shared/protocol'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'
import { DURATION, EASE_ENTER, prefersReducedMotion } from '@/lib/motion'
import { cn } from '@/lib/utils'
import { launchReaction } from './item-motion'

/** 消息菜单里的一项：桌面端的右键菜单与触屏上抬起消息后的菜单共用 */
export type MessageAction = { label: string; icon: ReactNode; onSelect: () => void; destructive?: boolean }

/** 一排回应：抬起的消息上方，桌面端双击消息时的浮层里。自己选过的高亮，再点一次取消 */
export function ReactionBar({ current, onReact }: { current: ReactionEmoji | undefined; onReact: (emoji: ReactionEmoji) => void }) {
  return (
    <div role="group" aria-label="React" className="flex p-1">
      {REACTIONS.map((emoji, i) => (
        <Button
          key={emoji}
          variant={emoji === current ? 'default' : 'ghost'}
          size="icon-lg"
          aria-label={`React with ${emoji}`}
          aria-pressed={emoji === current}
          className="animate-in text-2xl delay-(--delay) duration-standard fill-mode-both fade-in-0 motion-safe:zoom-in-50"
          style={{ '--delay': `${i * 20}ms` } as React.CSSProperties}
          onClick={(e) => {
            launchReaction(emoji, e.currentTarget)
            onReact(emoji)
          }}
        >
          {emoji}
        </Button>
      ))}
    </div>
  )
}

function hide(el: HTMLElement) {
  el.style.visibility = 'hidden'
  return () => {
    el.style.visibility = ''
  }
}

/** 抬起的消息、回应栏与菜单之间的间距；离屏幕边缘的距离 */
const GAP = 8
const EDGE = 12

type FocusProps = {
  /** 气泡元素 */
  source: HTMLElement
  mine: boolean
  actions: MessageAction[]
  reaction: ReactionEmoji | undefined
  /** 省略则不能回应 */
  onReact: ((emoji: ReactionEmoji) => void) | undefined
}

/**
 * 触屏上长按（或双击）一条消息：页面虚化，气泡抬起，上方一排回应、下方是操作。气泡是一份复制，
 * 原来的先藏起来；离上下边缘太近时挪到放得下的位置，太长时只露出开头。打开期间挂载，关完后调用 onClosed
 */
export function MessageFocus({ onClosed, ...props }: FocusProps & { onClosed: () => void }) {
  const { source } = props
  const [open, setOpen] = useState(true)
  const popupRef = useRef<HTMLDivElement>(null)

  // 原来的气泡在关闭的动画开始时就回来，与淡出的复制重合
  useLayoutEffect(() => {
    if (open) return hide(source)
  }, [open, source])

  return (
    <Dialog open={open} onOpenChange={setOpen} onOpenChangeComplete={(isOpen) => !isOpen && onClosed()}>
      <DialogContent
        ref={popupRef}
        variant="focus"
        // 焦点放在弹层上，不落到第一个回应：从输入框长按过来时它会带着焦点环
        initialFocus={popupRef}
        showCloseButton={false}
        // 关闭后不把焦点送回去滚动列表
        finalFocus={false}
        onClick={(e) => e.target === e.currentTarget && setOpen(false)}
      >
        <DialogTitle className="sr-only">Message actions</DialogTitle>
        <FocusStage {...props} onClose={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  )
}

/** 弹层里的三块：Portal 比 Dialog 晚一步挂载，测量与摆放要在里面做 */
function FocusStage({ source, mine, actions, reaction, onReact, onClose }: FocusProps & { onClose: () => void }) {
  const barRef = useRef<HTMLDivElement>(null)
  const liftRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useLayoutEffect(() => {
    const lift = liftRef.current!
    const menu = menuRef.current!
    const bar = barRef.current
    const doc = source.ownerDocument
    const content = source.closest('[data-slot="message-content"]')!

    // 气泡的样式取决于外面的 Message 与 MessageContent：连同它们的外壳一起复制
    const message = source.closest('[data-slot="message"]')!.cloneNode(false) as HTMLElement
    const shell = content.cloneNode(false) as HTMLElement
    const copy = source.cloneNode(true) as HTMLElement
    copy.style.visibility = ''
    copy.style.margin = '0'
    shell.append(copy)
    message.append(shell)
    lift.replaceChildren(message)

    /** 摆好三块，返回气泡相对原位置移动了多少 */
    const layout = () => {
      const { clientWidth, clientHeight } = doc.documentElement
      const rect = source.getBoundingClientRect()
      const frame = content.getBoundingClientRect()
      const min = EDGE + (bar ? bar.offsetHeight + GAP : 0)
      const max = clientHeight - EDGE - menu.offsetHeight - GAP
      const height = Math.min(rect.height, Math.max(max - min, 80))
      const top = Math.max(min, Math.min(rect.top, max - height))
      const clipped = height < rect.height
      Object.assign(lift.style, {
        left: `${frame.left}px`,
        width: `${frame.width}px`,
        top: `${top}px`,
        height: clipped ? `${height}px` : '',
      })
      lift.toggleAttribute('data-clipped', clipped)
      // 回应栏、菜单与气泡靠同一侧对齐，不超出屏幕
      const place = (el: HTMLElement, y: number) => {
        const x = mine ? rect.right - el.offsetWidth : rect.left
        const right = clientWidth - EDGE - el.offsetWidth
        Object.assign(el.style, { left: `${Math.max(EDGE, Math.min(x, right))}px`, top: `${y}px` })
      }
      if (bar) place(bar, top - GAP - bar.offsetHeight)
      place(menu, top + height + GAP)
      return rect.top - top
    }

    const offset = layout()
    if (!prefersReducedMotion(doc)) {
      lift.animate({ translate: [`0 ${offset}px`, '0 0'], scale: [1, 1.04, 1] }, { duration: DURATION.emphasized, easing: EASE_ENTER })
    }
    // 打开时键盘随输入框失焦收起，视口变高，消息的位置也跟着变
    const view = doc.defaultView!
    view.addEventListener('resize', layout)
    return () => view.removeEventListener('resize', layout)
  }, [source, mine])

  return (
    <>
      {onReact && (
        <div
          ref={barRef}
          className={cn(
            'absolute scrollbar-none max-w-[calc(100vw-1.5rem)] animate-in overflow-x-auto rounded-full glass duration-standard ease-enter fade-in-0 motion-safe:zoom-in-75',
            mine ? 'origin-bottom-right' : 'origin-bottom-left',
          )}
        >
          <ReactionBar
            current={reaction}
            onReact={(emoji) => {
              onClose()
              onReact(emoji)
            }}
          />
        </div>
      )}
      <div ref={liftRef} inert className="pointer-events-none absolute data-clipped:overflow-hidden data-clipped:mask-b-from-80%" />
      <div
        ref={menuRef}
        className={cn(
          'absolute flex min-w-60 animate-in flex-col rounded-3xl glass p-1.5 duration-standard ease-enter fade-in-0 motion-safe:zoom-in-75',
          mine ? 'origin-top-right' : 'origin-top-left',
        )}
      >
        {actions.map((action) => (
          <Button
            key={action.label}
            variant={action.destructive ? 'ghost-destructive' : 'ghost'}
            size="menu"
            onClick={() => {
              onClose()
              action.onSelect()
            }}
          >
            {action.icon}
            {action.label}
          </Button>
        ))}
      </div>
    </>
  )
}
