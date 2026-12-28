import type { ReactNode } from 'react'

import { SidebarTrigger, useSidebar } from '@/components/ui/sidebar'
import { PlayerSlot } from '@/features/voice/player-bar'

/**
 * 资料页与群组信息共用的布局，内容用 info-list.tsx 里的几块拼成。
 * 标题栏与会话页一样浮在内容上方，没有整条底色；title 只给读屏，页面上由大头像下的名字表明
 */
export function InfoPage({ title, back, children }: { title: string; back: ReactNode; children: ReactNode }) {
  const { isMobile } = useSidebar()
  return (
    <div className="relative h-(--app-height)">
      <h1 className="sr-only">{title}</h1>
      <div className="size-full overflow-y-auto edge-fade [--fade-top:2rem]">
        <div className="mx-auto flex min-h-full w-full max-w-xl flex-col gap-7 px-4 pt-8 pb-[calc(2rem+var(--safe-bottom))]">
          {children}
        </div>
      </div>
      <header className="pointer-events-none absolute top-1 left-3 z-10 flex max-w-[calc(50%-4rem)] items-center gap-2 *:pointer-events-auto md:w-[calc(50%-4rem)]">
        {/* 手机上只留返回：左栏在这里只是个抽屉，和返回并排容易混淆 */}
        {!isMobile && <SidebarTrigger variant="glass" size="icon-lg" />}
        {back}
        <PlayerSlot compact={isMobile} />
      </header>
    </div>
  )
}
