import { useState, type ReactNode, type UIEvent } from 'react'

import { SidebarContent, useSidebar } from '@/components/ui/sidebar'
import { GlobalSearchResults, SearchField } from '@/features/search/global-search'
import { searchTerms } from '@/features/search/sql'
import { PushPrompt } from '@/features/notifications/push-prompt'
import { useDebounced } from '@/hooks/use-debounced'
import { CHATS_TITLE, ChatsTitleBar, ChatsToolbar } from './chats-header'
import { DialogList } from './dialog-list'
import { NewButton } from './new-button'

/** 大标题滚上去这么多像素后，标题栏中间换成小标题 */
const TITLE_SCROLL = 40

/**
 * 对话列表面板；有搜索词时列表换成全局搜索的结果。children 放在列表上方（没有时是开启通知的提示）。
 * 桌面端搜索框与按钮在顶部。手机上列表占满整页：大标题随列表滚走，搜索框与新建按钮浮在拇指够得到的底部
 */
export function ChatsPanel({ children }: { children?: ReactNode }) {
  const { isMobile } = useSidebar()
  const [query, setQuery] = useState('')
  const [collapsed, setCollapsed] = useState(false)
  const terms = searchTerms(useDebounced(query, 150))
  const top = children ?? <PushPrompt />
  const list = terms.length > 0 ? <GlobalSearchResults key={terms.join(' ')} terms={terms} /> : <DialogList />

  if (!isMobile) {
    return (
      <>
        <ChatsToolbar query={query} onQueryChange={setQuery} />
        {top}
        <SidebarContent>{list}</SidebarContent>
      </>
    )
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col [--bar:calc(4rem+env(safe-area-inset-bottom))]">
      <SidebarContent
        className="edge-fade gap-0 pt-14 pb-(--bar) [--fade-bottom:var(--bar)] [--fade-top:3.5rem]"
        onScroll={(e: UIEvent<HTMLElement>) => setCollapsed(e.currentTarget.scrollTop > TITLE_SCROLL)}
      >
        <h1 className="px-5 pb-2 text-3xl font-bold tracking-tight">{CHATS_TITLE}</h1>
        {top}
        {list}
      </SidebarContent>
      <ChatsTitleBar collapsed={collapsed} />
      <div className="pointer-events-none absolute inset-x-0 bottom-0 z-10 flex h-(--bar) gap-2 px-3 pt-2 *:pointer-events-auto">
        <SearchField variant="glass" value={query} onChange={setQuery} />
        <NewButton />
      </div>
    </div>
  )
}
