import { useState, type ReactNode, type UIEvent } from 'react'

import { SidebarContent, SidebarTrigger } from '@/components/ui/sidebar'
import { PlayerSlot } from '@/features/voice/player-bar'

/** 大标题滚上去这么多像素后，标题栏中间换成小标题 */
const TITLE_SCROLL = 40

/**
 * 手机上的列表面板（对话、联系人、最近通话）：列表占满整页，大标题随列表滚走，
 * 按钮与播放条浮在上方，搜索框等浮在拇指够得到的底部。在抽屉里打开时左侧多一个收起按钮
 */
export function PhonePanel({
  title,
  heading: Heading = 'h2',
  back,
  actions,
  bottom,
  children,
}: {
  title: string
  /** 对话列表是首页，用 h1 */
  heading?: 'h1' | 'h2'
  back?: ReactNode
  actions?: ReactNode
  bottom?: ReactNode
  children: ReactNode
}) {
  const [collapsed, setCollapsed] = useState(false)
  return (
    <div
      data-bottom={bottom ? '' : undefined}
      className="relative flex min-h-0 flex-1 flex-col [--bar:env(safe-area-inset-bottom)] data-bottom:[--bar:calc(4rem+env(safe-area-inset-bottom))]"
    >
      <SidebarContent
        className="edge-fade gap-0 pt-14 pb-(--bar) [--fade-bottom:var(--bar)] [--fade-top:3.5rem]"
        onScroll={(e: UIEvent<HTMLElement>) => setCollapsed(e.currentTarget.scrollTop > TITLE_SCROLL)}
      >
        <Heading className="px-5 pb-2 text-3xl font-bold tracking-tight">{title}</Heading>
        {children}
      </SidebarContent>
      <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex h-14 items-center gap-2 px-3 *:pointer-events-auto">
        <SidebarTrigger variant="glass" size="icon-lg" className="hidden in-data-[mobile=true]:inline-flex" />
        {back}
        <PlayerSlot compact />
        <div
          aria-hidden
          data-active={collapsed}
          className="absolute left-1/2 -translate-x-1/2 rounded-4xl glass px-4 py-1.5 text-sm font-semibold transition duration-standard ease-enter data-[active=false]:pointer-events-none data-[active=false]:opacity-0 motion-safe:data-[active=false]:translate-y-2"
        >
          {title}
        </div>
        <div className="ml-auto">{actions}</div>
      </div>
      {bottom && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex h-(--bar) gap-2 px-3 pt-2 *:pointer-events-auto">
          {bottom}
        </div>
      )}
    </div>
  )
}
