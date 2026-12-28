import { SkeletonText } from '@/components/skeleton-text'
import { SidebarGroup, SidebarGroupContent, SidebarMenu, SidebarMenuItem } from '@/components/ui/sidebar'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'

/** 每行名字与第二行的宽度，参差一些 */
const WIDTHS = [
  ['w-2/5', 'w-3/4'],
  ['w-1/3', 'w-2/3'],
  ['w-1/2', 'w-4/5'],
  ['w-1/4', 'w-3/5'],
]

/**
 * 侧栏列表加载时的占位：与列表里的行（头像、名字与第二行）同样的高度和位置。
 * 随列表：对话列表是大头像与两行预览，最近通话是一行小字，联系人通常没有第二行
 */
export function MenuListSkeleton({ rows = 'dialog' }: { rows?: 'dialog' | 'call' | 'contact' }) {
  return (
    <SidebarGroup>
      <SidebarGroupContent>
        <SidebarMenu>
          {WIDTHS.map(([name, second], i) => (
            <SidebarMenuItem key={i}>
              <div className={cn('flex items-center px-3', rows === 'dialog' ? 'h-20 gap-3 md:h-17' : 'h-16 gap-3 md:h-14')}>
                <Skeleton variant="avatar" className={cn('shrink-0', rows === 'dialog' ? 'size-12' : 'size-10')} />
                {rows === 'dialog' ? (
                  <div className="min-w-0 flex-1">
                    <SkeletonText className={cn('text-base md:text-sm', name)} />
                    <SkeletonText className="w-full text-sm/5 md:text-xs/4" />
                    <SkeletonText className={cn('text-sm/5 md:text-xs/4', second)} />
                  </div>
                ) : (
                  <div className="grid min-w-0 flex-1 gap-0.5">
                    <SkeletonText className={cn('text-base md:text-sm', name)} />
                    {rows === 'call' && <SkeletonText className={cn('text-sm md:text-xs', second)} />}
                  </div>
                )}
              </div>
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  )
}
