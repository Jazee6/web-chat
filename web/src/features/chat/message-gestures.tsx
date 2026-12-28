import { useEffect, useRef } from 'react'
import { ReplyIcon } from 'lucide-react'

import { haptic } from '@/lib/haptics'
import { DURATION, EASE_ENTER, prefersReducedMotion } from '@/lib/motion'
import { resist, trackPan, type PanSession } from '@/lib/pan'

/** 右滑消息最多移动这么远；手指拖过 REPLY_AT 就算回复 */
const REPLY_TRAVEL = 72
const REPLY_AT = 56
/** 左拖列表最多露出这么宽，刚好放下时刻 */
const PEEK_TRAVEL = 60
/** 向下拖过这么多就收起键盘 */
const DISMISS_AT = 48

/**
 * 消息列表的触屏手势，放在 MessageScroller 里：右滑一条消息回复它；左拖整个列表露出每条消息的时刻，松手收回；
 * 向下拖时松手收起键盘。onReply 收到消息项的 data-message-id；不能回复的消息没有 data-replyable
 */
export function MessageGestures({ onReply }: { onReply: (messageId: string) => void }) {
  const hintRef = useRef<HTMLDivElement>(null)
  const reply = useRef(onReply)
  useEffect(() => {
    reply.current = onReply
  })

  useEffect(() => {
    const hint = hintRef.current!
    const root = hint.parentElement!
    const stopPan = trackPan(root, (direction, target) =>
      direction === 'left' ? peekTimes(root) : swipeReply(root, hint, target, (id) => reply.current(id)),
    )

    let startY = 0
    const touchStart = (e: TouchEvent) => {
      startY = e.touches[0]!.clientY
    }
    const touchEnd = (e: TouchEvent) => {
      const active = root.ownerDocument.activeElement
      if (e.changedTouches[0]!.clientY - startY > DISMISS_AT && active instanceof HTMLTextAreaElement) active.blur()
    }
    root.addEventListener('touchstart', touchStart, { passive: true })
    root.addEventListener('touchend', touchEnd, { passive: true })
    return () => {
      stopPan()
      root.removeEventListener('touchstart', touchStart)
      root.removeEventListener('touchend', touchEnd)
    }
  }, [])

  return (
    <div
      ref={hintRef}
      aria-hidden
      className="pointer-events-none absolute start-3 top-0 grid size-8 place-items-center rounded-full bg-secondary text-secondary-foreground opacity-0 data-armed:bg-primary data-armed:text-primary-foreground"
    >
      <ReplyIcon className="size-4" />
    </div>
  )
}

function swipeReply(root: HTMLElement, hint: HTMLElement, target: Element, onReply: (id: string) => void): PanSession | null {
  const message = target.closest<HTMLElement>('[data-replyable]')
  const id = message?.closest<HTMLElement>('[data-message-id]')?.dataset.messageId
  if (!message || !id) return null
  // 图标在气泡旁边，不算上面的名字、引用
  const rect = (message.querySelector('[data-message-bubble]') ?? message).getBoundingClientRect()
  hint.style.top = `${rect.top + rect.height / 2 - root.getBoundingClientRect().top - hint.offsetHeight / 2}px`
  let armed = false
  const reset = () => {
    const from = message.style.translate
    message.style.translate = ''
    hint.style.opacity = ''
    hint.style.scale = ''
    hint.removeAttribute('data-armed')
    if (!prefersReducedMotion(root.ownerDocument)) {
      message.animate({ translate: [from || '0', '0'] }, { duration: DURATION.standard, easing: EASE_ENTER })
    }
  }
  return {
    move(dx) {
      const progress = Math.min(Math.max(dx, 0) / REPLY_AT, 1)
      message.style.translate = `${resist(Math.max(dx, 0), REPLY_TRAVEL)}px`
      hint.style.opacity = `${progress}`
      hint.style.scale = `${0.5 + progress / 2}`
      if ((progress === 1) === armed) return
      armed = progress === 1
      hint.toggleAttribute('data-armed', armed)
      if (armed) haptic()
    },
    end() {
      reset()
      if (armed) onReply(id)
    },
    cancel: reset,
  }
}

/** 位移写在 CSS 变量里：自己的消息左移让出位置，时刻从右边移进来（见 ui/message.tsx） */
function peekTimes(root: HTMLElement): PanSession {
  root.dataset.peek = 'drag'
  const release = () => {
    root.dataset.peek = 'release'
    root.style.setProperty('--peek', '0px')
    setTimeout(() => {
      if (root.dataset.peek === 'release') delete root.dataset.peek
    }, DURATION.standard)
  }
  return {
    move: (dx) => root.style.setProperty('--peek', `${-resist(Math.max(-dx, 0), PEEK_TRAVEL)}px`),
    end: release,
    cancel: release,
  }
}
