import * as React from 'react'
import { mergeProps } from '@base-ui/react/merge-props'
import { useRender } from '@base-ui/react/use-render'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from 'cn'

function MessageGroup({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="message-group" className={cn('flex min-w-0 flex-col gap-2', className)} {...props} />
}

function Message({ className, align = 'start', ...props }: React.ComponentProps<'div'> & { align?: 'start' | 'end' }) {
  return (
    <div
      data-slot="message"
      data-align={align}
      className={cn('group/message relative flex w-full min-w-0 gap-2 text-sm data-[align=end]:flex-row-reverse', className)}
      {...props}
    />
  )
}

function MessageAvatar({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="message-avatar"
      className={cn(
        'flex w-fit min-w-8 shrink-0 items-center justify-center self-end overflow-hidden rounded-full bg-muted group-has-data-[slot=message-footer]/message:-translate-y-8',
        className,
      )}
      {...props}
    />
  )
}

function MessageContent({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="message-content"
      className={cn(
        'flex w-full min-w-0 flex-col gap-2.5 wrap-break-word group-data-[align=end]/message:*:data-slot:self-end in-data-peek:group-data-[align=end]/message:translate-x-(--peek) in-data-[peek=release]:transition-transform in-data-[peek=release]:duration-standard',
        className,
      )}
      {...props}
    />
  )
}

function MessageHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="message-header"
      className={cn(
        '-mb-1.5 flex max-w-full min-w-0 items-center px-3.5 text-xs font-medium text-muted-foreground group-has-data-[variant=ghost]/message:px-0',
        className,
      )}
      {...props}
    />
  )
}

/**
 * 消息的时刻。有鼠标时悬停这条消息才出现，在气泡对侧的空白处；触屏上藏在右缘外，
 * 左拖列表时随 --peek 移进来（祖先带 data-peek，见 message-gestures.tsx）
 */
function MessageTime({ className, ...props }: React.ComponentProps<'span'>) {
  return (
    <span
      data-slot="message-time"
      aria-hidden
      className={cn(
        'pointer-events-none absolute end-0 bottom-2 text-xs text-muted-foreground tabular-nums pointer-coarse:invisible pointer-fine:opacity-0 pointer-fine:transition-opacity pointer-fine:group-hover/message:opacity-100 pointer-fine:group-data-[align=end]/message:start-0 pointer-fine:group-data-[align=end]/message:end-auto in-data-peek:visible! in-data-peek:start-auto! in-data-peek:end-0! in-data-peek:translate-x-[calc(100%+0.75rem+var(--peek))] in-data-peek:opacity-100! in-data-[peek=release]:transition-transform in-data-[peek=release]:duration-standard',
        className,
      )}
      {...props}
    />
  )
}

/**
 * 被回复的消息：气泡上方的一个描边小气泡，用细线连到下面的回复。
 * 细线从小气泡外侧的中间拐下去，盖住 MessageContent 的间距（与回复让给回应的那段），到回复的上沿为止
 */
function MessageQuote({ className, render, ...props }: useRender.ComponentProps<'div'>) {
  return (
    <div
      data-slot="message-quote"
      className="relative -mb-1 flex max-w-[80%] min-w-0 before:absolute before:top-1/2 before:-bottom-1 has-[+[data-reactions]]:before:-bottom-6 before:w-3 before:border-border group-data-[align=end]/message:pe-6 group-data-[align=end]/message:before:end-2 group-data-[align=end]/message:before:rounded-se-xl group-data-[align=end]/message:before:border-e-2 group-data-[align=end]/message:before:border-t-2 group-data-[align=start]/message:ps-6 group-data-[align=start]/message:before:start-2 group-data-[align=start]/message:before:rounded-ss-xl group-data-[align=start]/message:before:border-s-2 group-data-[align=start]/message:before:border-t-2"
    >
      {useRender({
        defaultTagName: 'div',
        props: mergeProps<'div'>(
          {
            className: cn(
              'flex max-w-full min-w-0 items-center gap-2 rounded-2xl border px-3 py-1.5 text-start text-xs text-muted-foreground transition-colors outline-none [button]:cursor-pointer [button]:hover:bg-muted [button]:focus-visible:border-ring [button]:focus-visible:ring-[3px] [button]:focus-visible:ring-ring/50',
              className,
            ),
          },
          props,
        ),
        render,
        state: { slot: 'message-quote-content' },
      })}
    </div>
  )
}

const messageFooterVariants = cva(
  'flex max-w-full min-w-0 items-center px-3.5 text-xs font-medium text-muted-foreground group-has-data-[variant=ghost]/message:px-0 group-data-[align=end]/message:justify-end',
  {
    variants: {
      variant: {
        default: '',
        // 紧贴在气泡下方的状态行（已编辑、发送状态）：抵掉大半 gap；无气泡的消息也与气泡文字同样缩进
        attached: '-mt-1.5 group-has-data-[variant=ghost]/message:px-3.5',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)

function MessageFooter({
  className,
  variant = 'default',
  ...props
}: React.ComponentProps<'div'> & VariantProps<typeof messageFooterVariants>) {
  return <div data-slot="message-footer" data-variant={variant} className={cn(messageFooterVariants({ variant }), className)} {...props} />
}

export { MessageGroup, Message, MessageAvatar, MessageContent, MessageFooter, MessageHeader, MessageQuote, MessageTime }
