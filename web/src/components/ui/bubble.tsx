import * as React from 'react'
import { mergeProps } from '@base-ui/react/merge-props'
import { useRender } from '@base-ui/react/use-render'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from 'cn'

function BubbleGroup({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="bubble-group" className={cn('flex min-w-0 flex-col gap-2', className)} {...props} />
}

const bubbleVariants = cva(
  'group/bubble relative flex w-fit [anchor-name:--bubble] max-w-[80%] min-w-0 flex-col gap-1 after:absolute group-data-[align=end]/message:self-end data-[align=end]:self-end data-[variant=ghost]:max-w-full',
  {
    variants: {
      variant: {
        default:
          '*:data-[slot=bubble-content]:bg-primary *:data-[slot=bubble-content]:text-primary-foreground after:bg-primary [&>[data-slot=bubble-content]:is(button,a):hover]:bg-primary/80',
        secondary:
          '*:data-[slot=bubble-content]:bg-secondary *:data-[slot=bubble-content]:text-secondary-foreground [&>[data-slot=bubble-content]:is(button,a):hover]:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)]',
        muted:
          '*:data-[slot=bubble-content]:bg-muted [&>[data-slot=bubble-content]:is(button,a):hover]:bg-[color-mix(in_oklch,var(--muted),var(--foreground)_5%)]',
        // 别人发的消息
        received: '*:data-[slot=bubble-content]:bg-bubble *:data-[slot=bubble-content]:text-bubble-foreground after:bg-bubble',
        tinted:
          '*:data-[slot=bubble-content]:bg-[oklch(from_var(--primary)_0.93_calc(c*0.4)_h)] *:data-[slot=bubble-content]:text-foreground dark:*:data-[slot=bubble-content]:bg-[oklch(from_var(--primary)_0.3_calc(c*0.4)_h)] [&>[data-slot=bubble-content]:is(button,a):hover]:bg-[oklch(from_var(--primary)_0.88_calc(c*0.5)_h)] dark:[&>[data-slot=bubble-content]:is(button,a):hover]:bg-[oklch(from_var(--primary)_0.35_calc(c*0.5)_h)]',
        outline:
          '*:data-[slot=bubble-content]:border-border *:data-[slot=bubble-content]:bg-background [&>[data-slot=bubble-content]:is(button,a):hover]:bg-muted [&>[data-slot=bubble-content]:is(button,a):hover]:text-foreground dark:[&>[data-slot=bubble-content]:is(button,a):hover]:bg-input/30',
        ghost:
          'border-none *:data-[slot=bubble-content]:rounded-none *:data-[slot=bubble-content]:bg-transparent *:data-[slot=bubble-content]:p-0 [&>[data-slot=bubble-content]:is(button,a):hover]:bg-muted [&>[data-slot=bubble-content]:is(button,a):hover]:text-foreground dark:[&>[data-slot=bubble-content]:is(button,a):hover]:bg-muted/50',
        destructive:
          '*:data-[slot=bubble-content]:bg-destructive/10 *:data-[slot=bubble-content]:text-destructive dark:*:data-[slot=bubble-content]:bg-destructive/20 [&>[data-slot=bubble-content]:is(button,a):hover]:bg-destructive/20 dark:[&>[data-slot=bubble-content]:is(button,a):hover]:bg-destructive/30',
      },
      // 可以用键盘聚焦的气泡（例如带右键菜单的消息）：聚焦环画在气泡内容上，随它的圆角
      focusable: {
        true: 'outline-none focus-visible:*:data-[slot=bubble-content]:border-ring focus-visible:*:data-[slot=bubble-content]:ring-[3px] focus-visible:*:data-[slot=bubble-content]:ring-ring/50',
        false: '',
      },
    },
    defaultVariants: {
      variant: 'default',
      focusable: false,
    },
  },
)

function Bubble({
  variant = 'default',
  focusable = false,
  align = 'start',
  reactions = false,
  tail = false,
  className,
  ...props
}: React.ComponentProps<'div'> &
  VariantProps<typeof bubbleVariants> & {
    align?: 'start' | 'end'
    // 带 BubbleReactions：让出回应探到气泡上沿外的部分。消息项有 content-visibility，超出项的部分会被裁掉
    reactions?: boolean
    // 消息组最后一条的小尾巴（index.css 的 bubble-tail），朝向随 Message 的 align；没有底色的 ghost 不要用
    tail?: boolean
  }) {
  return (
    <div
      data-slot="bubble"
      data-variant={variant}
      data-align={align}
      data-reactions={reactions || undefined}
      className={cn(bubbleVariants({ variant, focusable }), 'data-reactions:mt-5', tail && 'bubble-tail', className)}
      {...props}
    />
  )
}

function BubbleContent({ className, render, ...props }: useRender.ComponentProps<'div'>) {
  return useRender({
    defaultTagName: 'div',
    props: mergeProps<'div'>(
      {
        className: cn(
          'w-fit max-w-full min-w-0 overflow-hidden rounded-3xl border border-transparent px-3.5 py-1.75 text-base/snug wrap-break-word md:text-sm/normal group-data-[align=end]/bubble:self-end [button]:text-left [button,a]:transition-colors [button,a]:outline-none [button,a]:focus-visible:border-ring [button,a]:focus-visible:ring-[3px] [button,a]:focus-visible:ring-ring/50',
          className,
        ),
      },
      props,
    ),
    render,
    state: {
      slot: 'bubble-content',
    },
  })
}

const bubbleReactionsVariants = cva('pointer-events-none absolute z-10 flex items-center gap-0.5 *:pointer-events-auto', {
  variants: {
    side: {
      top: 'top-0 -translate-y-3/5',
      bottom: 'bottom-0 translate-y-3/5',
    },
    // 探出气泡的一角；比气泡宽时往另一侧（屏幕中央）伸展，不会被裁掉
    align: {
      start: 'right-0 -left-3 flex-row-reverse justify-end-safe',
      end: '-right-3 left-0 justify-end-safe',
    },
  },
  defaultVariants: {
    side: 'top',
    align: 'end',
  },
})

function BubbleReactions({
  side = 'top',
  align = 'end',
  className,
  ...props
}: React.ComponentProps<'div'> & {
  align?: 'start' | 'end'
  side?: 'top' | 'bottom'
}) {
  return (
    <div
      data-slot="bubble-reactions"
      data-align={align}
      data-side={side}
      className={cn(bubbleReactionsVariants({ side, align }), className)}
      {...props}
    />
  )
}

const bubbleReactionVariants = cva(
  'flex h-7 min-w-7 shrink-0 items-center justify-center gap-1 rounded-full px-1.5 text-sm ring-2 ring-background outline-none select-none [button]:cursor-pointer [button]:transition-transform [button]:focus-visible:ring-ring motion-safe:[button]:active:scale-90',
  {
    variants: {
      variant: {
        default: 'bg-bubble text-bubble-foreground',
        // 自己选过的
        own: 'bg-primary text-primary-foreground',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)

/** 一个回应：emoji，后面可以跟人数。能点的用 render 换成 button */
function BubbleReaction({
  variant = 'default',
  className,
  render,
  ...props
}: useRender.ComponentProps<'span'> & VariantProps<typeof bubbleReactionVariants>) {
  return useRender({
    defaultTagName: 'span',
    props: mergeProps<'span'>({ className: cn(bubbleReactionVariants({ variant }), className) }, props),
    render,
    state: {
      slot: 'bubble-reaction',
      variant,
    },
  })
}

/** 消息的时刻：有鼠标时悬停气泡才出现（同一行的空白处不算），贴在气泡朝屏幕中央的一侧，与气泡底部对齐。触屏上用 MessageTime */
function BubbleTime({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span
      data-slot="bubble-time"
      aria-hidden
      className={cn(
        'pointer-events-none absolute start-full bottom-0 ms-2 text-xs whitespace-nowrap text-muted-foreground tabular-nums opacity-0 transition-opacity select-none group-hover/bubble:opacity-100 group-data-[align=end]/message:start-auto group-data-[align=end]/message:end-full group-data-[align=end]/message:ms-0 group-data-[align=end]/message:me-2 in-data-peek:hidden',
        className,
      )}
      {...props}
    />
  )
}

export { BubbleGroup, Bubble, BubbleContent, BubbleReactions, BubbleReaction, BubbleTime }
