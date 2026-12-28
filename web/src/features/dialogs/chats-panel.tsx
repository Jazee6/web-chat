import { useState, type ReactNode } from 'react'

import { SidebarContent, useSidebar } from '@/components/ui/sidebar'
import { GlobalSearchResults, SearchField } from '@/features/search/global-search'
import { searchTerms } from '@/features/search/sql'
import { PushPrompt } from '@/features/notifications/push-prompt'
import { useDebounced } from '@/hooks/use-debounced'
import { ChatsToolbar, MoreMenu } from './chats-header'
import { DialogList } from './dialog-list'
import { NewButton } from './new-button'
import { PhonePanel } from './phone-panel'

/**
 * 对话列表面板；有搜索词时列表换成全局搜索的结果。children 放在列表上方（没有时是开启通知的提示）。
 * 桌面端搜索框与按钮在顶部，手机上在底部（见 PhonePanel）
 */
export function ChatsPanel({ children }: { children?: ReactNode }) {
  const { isMobile } = useSidebar()
  const [query, setQuery] = useState('')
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
    <PhonePanel
      title="Chats"
      heading="h1"
      actions={<MoreMenu />}
      bottom={
        <>
          <SearchField variant="glass" value={query} onChange={setQuery} />
          <NewButton />
        </>
      }
    >
      {top}
      {list}
    </PhonePanel>
  )
}
