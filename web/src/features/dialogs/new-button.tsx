import { Suspense, lazy, useState } from 'react'
import { MessageCirclePlusIcon, SquarePenIcon, UsersIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useSidebar } from '@/components/ui/sidebar'
import { useSidebarPanel } from '@/features/contacts/panel-context'
import { useOpened } from '@/hooks/use-opened'

const NewGroup = lazy(() => import('@/features/groups/new-group').then((m) => ({ default: m.NewGroup })))

/** 新建私聊（切到联系人列表，从联系人发起）/ 群组：手机上在底部搜索框右边，桌面端在左栏顶部 */
export function NewButton() {
  const { isMobile } = useSidebar()
  const { setPanel } = useSidebarPanel()
  const [groupOpen, setGroupOpen] = useState(false)
  const groupOpened = useOpened(groupOpen)

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant={isMobile ? 'glass' : 'ghost'} size={isMobile ? 'icon-lg' : 'icon'} aria-label="New" />}
        >
          <SquarePenIcon />
        </DropdownMenuTrigger>
        <DropdownMenuContent side={isMobile ? 'top' : 'bottom'} align="end">
          <DropdownMenuItem onClick={() => setPanel('contacts')}>
            <MessageCirclePlusIcon />
            New chat
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setGroupOpen(true)}>
            <UsersIcon />
            New group
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {groupOpened && (
        <Suspense>
          <NewGroup open={groupOpen} onOpenChange={setGroupOpen} />
        </Suspense>
      )}
    </>
  )
}
