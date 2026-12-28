// 资料页与群组信息里的内容：大头像与名字、一排圆形操作、一组组圆角列表。页面布局在 info-page.tsx
import type { ComponentProps, ReactNode } from 'react'

import { UserAvatar } from '@/components/user-avatar'
import { Button } from '@/components/ui/button'
import { Item, ItemContent, ItemMedia, ItemTitle } from '@/components/ui/item'

/** children 是名字下面的几行灰字 */
export function InfoHero({
  name,
  image,
  online,
  badge,
  children,
}: {
  name: string | null
  image: string | null
  online?: boolean
  badge?: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="flex flex-col items-center gap-3 text-center">
      <UserAvatar name={name} image={image} size="xl" online={online} />
      <div className="flex w-full flex-col items-center gap-0.5">
        <h2 className="flex max-w-full min-w-0 items-center gap-2 text-2xl font-semibold tracking-tight">
          <span className="truncate">{name}</span>
          {badge}
        </h2>
        <div className="flex max-w-full flex-col text-sm text-muted-foreground *:truncate">{children}</div>
      </div>
    </div>
  )
}

export function InfoActions({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap justify-center gap-x-2 gap-y-4">{children}</div>
}

/** 圆钮加下面的小字；children 是图标 */
export function InfoAction({ label, ...props }: Omit<ComponentProps<typeof Button>, 'variant' | 'size' | 'className'> & { label: string }) {
  return (
    <div className="flex w-18 flex-col items-center gap-1.5">
      <Button variant="secondary" size="icon-xl" aria-label={label} {...props} />
      <span aria-hidden className="text-xs text-muted-foreground">
        {label}
      </span>
    </div>
  )
}

/** 一组列表：上面灰色小标题，下面一行说明 */
export function InfoSection({ title, footer, children }: { title?: string; footer?: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      {title && <h3 className="px-4 text-sm text-muted-foreground">{title}</h3>}
      {children}
      {footer && <p className="px-4 text-xs text-muted-foreground">{footer}</p>}
    </section>
  )
}

/** 分组列表里可以点的一行，放在 variant="inset" 的 ItemGroup 里 */
export function InfoRow({
  icon,
  destructive = false,
  children,
  ...props
}: Omit<ComponentProps<'button'>, 'className'> & { icon: ReactNode; destructive?: boolean }) {
  return (
    <Item size="row" variant={destructive ? 'destructive' : 'default'} render={<button type="button" {...props} />}>
      <ItemMedia variant="icon">{icon}</ItemMedia>
      <ItemContent>
        <ItemTitle>{children}</ItemTitle>
      </ItemContent>
    </Item>
  )
}
