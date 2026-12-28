// 介绍页首屏的演示：用应用里的 Message、Bubble 等组件拼出一个群组会话，消息按顺序以纯 CSS 动画出现（页面不带 JS）。
// 偏好减少动效时直接显示最终状态
import type { ReactNode } from 'react'
import { EllipsisIcon, LockIcon, MicIcon, MountainIcon, PhoneIcon, PlayIcon, PlusIcon, SearchIcon, SquarePenIcon } from 'lucide-react'

import { Avatar, AvatarFallback } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { buttonVariants } from '@/components/ui/button'
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item'
import { Bubble, BubbleContent, BubbleReaction, BubbleReactions } from '@/components/ui/bubble'
import { Message, MessageAvatar, MessageContent, MessageHeader, MessageQuote } from '@/components/ui/message'
import { Waveform } from '@/features/voice/waveform-view'
import { cn } from '@/lib/utils'
import type { Copy } from './content'

/** 语音消息的波形：固定的采样，每次构建都一样 */
const SAMPLES = Array.from({ length: 32 }, (_, i) => 0.25 + 0.75 * Math.abs(Math.sin(i * 0.9) * Math.cos(i * 0.31)))

/** 依次出场的延迟，间隔 0.8 秒（tw-animate 的 delay-* 以毫秒计） */
const DELAYS = ['delay-400', 'delay-1200', 'delay-2000', 'delay-2800', 'delay-3600', 'delay-4400']

/** 第 step 个出场的元素 */
function Reveal({ step, className, children }: { step: number; className?: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        'animate-in fill-mode-both duration-500 ease-enter fade-in slide-in-from-bottom-3 motion-reduce:animate-none',
        DELAYS[step],
        className,
      )}
    >
      {children}
    </div>
  )
}

function Initial({ name, size }: { name: string; size?: 'lg' | 'row' }) {
  return (
    <Avatar size={size}>
      <AvatarFallback>{name.slice(0, 1)}</AvatarFallback>
    </Avatar>
  )
}

/** 别人发的一条：头像在左侧，名字在上方 */
function Received({ name, children }: { name: string; children: ReactNode }) {
  return (
    <Message>
      <MessageAvatar>
        <Initial name={name} />
      </MessageAvatar>
      <MessageContent>
        <MessageHeader>{name}</MessageHeader>
        {children}
      </MessageContent>
    </Message>
  )
}

export function DemoChat({ copy }: { copy: Copy['demo'] }) {
  const names = copy.people
  const floating = buttonVariants({ variant: 'glass', size: 'icon-lg' })

  return (
    <div
      role="img"
      aria-label={copy.label}
      className="grid h-[36rem] w-full overflow-hidden rounded-3xl border bg-background text-left shadow-2xl md:h-[42rem] md:grid-cols-[18rem_1fr]"
    >
      {/* 对话列表 */}
      <div className="hidden flex-col gap-2 border-r bg-sidebar p-2 md:flex">
        <div className="flex items-center gap-1">
          <div className="flex h-9 flex-1 items-center gap-2 rounded-4xl bg-muted px-3 text-sm text-muted-foreground">
            <SearchIcon className="size-4" />
            {copy.search}
          </div>
          <span className={buttonVariants({ variant: 'ghost', size: 'icon' })}>
            <SquarePenIcon />
          </span>
        </div>
        <div className="flex flex-col gap-1">
          {copy.dialogs.map((d, i) => (
            <div key={d.name} className={cn('flex h-17 items-center gap-3 rounded-2xl px-3', i === 0 && 'bg-sidebar-accent')}>
              <Initial name={d.name} size="row" />
              <div className="grid min-w-0 flex-1 gap-0.5">
                <div className="flex items-center gap-1.5 text-sm font-semibold">
                  {i === 1 && <LockIcon className="size-3.5" />}
                  <span className="truncate">{d.name}</span>
                  <span className="ml-auto text-xs font-normal text-muted-foreground">{d.time}</span>
                </div>
                <div className="flex items-start gap-1.5 text-xs text-muted-foreground">
                  <span className="line-clamp-2">{d.preview}</span>
                  {i === 1 && <Badge className="ml-auto">2</Badge>}
                  {i === 2 && <Badge className="ml-auto">@</Badge>}
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 会话：标题栏与输入栏浮在消息上，消息多出来时像真实会话一样从顶部滚出去 */}
      <div className="relative min-h-0 min-w-0">
        <div className="absolute inset-0 flex flex-col justify-end gap-3 overflow-hidden edge-fade px-3 pt-18 pb-18 [--fade-bottom:3rem] [--fade-top:5rem]">
          <Reveal step={0}>
            <Received name={names.carol}>
              <Bubble variant="received" tail>
                <BubbleContent>{copy.carol}</BubbleContent>
              </Bubble>
            </Received>
          </Reveal>

          <Reveal step={1}>
            <Received name={names.bob}>
              <Bubble variant="received" tail>
                <BubbleContent>
                  <div className="flex items-center gap-3 py-1">
                    <span className={buttonVariants({ size: 'icon' })}>
                      <PlayIcon />
                    </span>
                    <div className="grid gap-1">
                      <Waveform samples={SAMPLES} progress={0.35} />
                      <span className="text-xs text-muted-foreground tabular-nums">0:04 / 0:12</span>
                    </div>
                  </div>
                </BubbleContent>
              </Bubble>
            </Received>
          </Reveal>

          <Reveal step={2}>
            <Message align="end">
              <MessageContent>
                <MessageQuote>
                  <span className="grid min-w-0">
                    <span className="truncate font-medium">{names.carol}</span>
                    <span className="truncate">{copy.meReplyTo}</span>
                  </span>
                </MessageQuote>
                <Bubble reactions tail>
                  <BubbleContent>{copy.me}</BubbleContent>
                  <BubbleReactions align="start">
                    <BubbleReaction>❤️ 2</BubbleReaction>
                  </BubbleReactions>
                </Bubble>
              </MessageContent>
            </Message>
          </Reveal>

          <Reveal step={3}>
            <Received name={names.dan}>
              <Bubble variant="ghost">
                <BubbleContent>
                  <Item variant="link" size="flush">
                    <ItemMedia variant="icon">
                      <MountainIcon />
                    </ItemMedia>
                    <ItemContent>
                      <ItemTitle>{copy.linkTitle}</ItemTitle>
                      <ItemDescription>{copy.linkDomain}</ItemDescription>
                    </ItemContent>
                  </Item>
                </BubbleContent>
              </Bubble>
            </Received>
          </Reveal>

          <Reveal step={4}>
            <Received name={names.carol}>
              <Bubble variant="ghost">
                <BubbleContent>
                  <p className="text-5xl/tight">🏔️</p>
                </BubbleContent>
              </Bubble>
            </Received>
          </Reveal>

          <Reveal step={5}>
            <Message>
              <MessageAvatar>
                <Initial name={names.bob} />
              </MessageAvatar>
              <MessageContent>
                <Bubble variant="received" tail>
                  <BubbleContent className="text-muted-foreground">
                    <span className="flex h-[1lh] items-center gap-1">
                      {[0, 1, 2].map((i) => (
                        <span
                          key={i}
                          className="size-2 animate-typing rounded-full bg-current motion-reduce:animate-none"
                          style={{ animationDelay: `${i * 200}ms` }}
                        />
                      ))}
                    </span>
                  </BubbleContent>
                </Bubble>
              </MessageContent>
            </Message>
          </Reveal>
        </div>

        <div className="absolute inset-x-3 top-1 flex flex-col items-center *:first:z-10">
          <Initial name={copy.group} size="lg" />
          <div className="-mt-1 flex h-6 items-center gap-1.5 rounded-full glass px-3 text-xs">
            <span className="font-medium">{copy.group} 🥾</span>
            <span className="text-muted-foreground">{copy.members}</span>
          </div>
        </div>
        <div className="absolute top-1 right-3 flex gap-2">
          <span className={floating}>
            <PhoneIcon />
          </span>
          <span className={floating}>
            <EllipsisIcon />
          </span>
        </div>

        <div className="absolute inset-x-3 bottom-3 flex items-center gap-2">
          <span className={floating}>
            <PlusIcon />
          </span>
          <div className="flex h-10 flex-1 items-center rounded-3xl glass px-4 text-sm text-muted-foreground">
            <span className="flex-1">{copy.composer}</span>
            <MicIcon className="size-4 text-foreground" />
          </div>
        </div>
      </div>
    </div>
  )
}
