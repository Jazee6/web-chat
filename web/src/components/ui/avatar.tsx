import * as React from 'react'
import { Avatar as AvatarPrimitive } from '@base-ui/react/avatar'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from 'cn'

function Avatar({
  className,
  size = 'default',
  ...props
}: AvatarPrimitive.Root.Props & {
  /** row：对话列表的行；tile：置顶对话的网格；xl：资料页与群组通话的宫格；2xl：一对一通话里对方的大头像 */
  size?: 'default' | 'sm' | 'lg' | 'row' | 'tile' | 'xl' | '2xl'
}) {
  return (
    <AvatarPrimitive.Root
      data-slot="avatar"
      data-size={size}
      className={cn(
        // isolate：描边的混合模式只作用在头像里；否则它所在的层叠上下文整个成为混合组，里面的玻璃模糊不到后面的内容
        'group/avatar relative isolate flex size-8 shrink-0 rounded-full select-none after:absolute after:inset-0 after:rounded-full after:border after:border-border after:mix-blend-darken data-[size=lg]:size-10 data-[size=row]:size-12 data-[size=sm]:size-6 data-[size=tile]:size-20 data-[size=2xl]:size-36 data-[size=xl]:size-24 md:data-[size=tile]:size-15 dark:after:mix-blend-lighten',
        className,
      )}
      {...props}
    />
  )
}

function AvatarImage({ className, ...props }: AvatarPrimitive.Image.Props) {
  return (
    <AvatarPrimitive.Image
      data-slot="avatar-image"
      className={cn('aspect-square size-full rounded-full object-cover', className)}
      {...props}
    />
  )
}

function AvatarFallback({ className, ...props }: AvatarPrimitive.Fallback.Props) {
  return (
    <AvatarPrimitive.Fallback
      data-slot="avatar-fallback"
      className={cn(
        'flex size-full items-center justify-center rounded-full bg-muted text-sm text-muted-foreground group-data-[size=row]/avatar:text-lg group-data-[size=sm]/avatar:text-xs group-data-[size=tile]/avatar:text-3xl group-data-[size=2xl]/avatar:text-5xl group-data-[size=xl]/avatar:text-3xl md:group-data-[size=tile]/avatar:text-xl',
        className,
      )}
      {...props}
    />
  )
}

const avatarBadgeVariants = cva(
  [
    'absolute right-0 bottom-0 z-10 inline-flex items-center justify-center rounded-full bg-blend-color ring-2 ring-background select-none',
    'group-data-[size=sm]/avatar:size-2 group-data-[size=sm]/avatar:[&>svg]:hidden',
    'group-data-[size=default]/avatar:size-2.5 group-data-[size=default]/avatar:[&>svg]:size-2',
    'group-data-[size=lg]/avatar:size-3 group-data-[size=lg]/avatar:[&>svg]:size-2',
  ],
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground',
        // 在线状态
        success: 'bg-success text-white',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)

function AvatarBadge({ className, variant, ...props }: React.ComponentProps<'span'> & VariantProps<typeof avatarBadgeVariants>) {
  return <span data-slot="avatar-badge" className={cn(avatarBadgeVariants({ variant, className }))} {...props} />
}

function AvatarGroup({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="avatar-group"
      className={cn('group/avatar-group flex -space-x-2 *:data-[slot=avatar]:ring-2 *:data-[slot=avatar]:ring-background', className)}
      {...props}
    />
  )
}

function AvatarGroupCount({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="avatar-group-count"
      className={cn(
        'relative flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-sm text-muted-foreground ring-2 ring-background group-has-data-[size=lg]/avatar-group:size-10 group-has-data-[size=sm]/avatar-group:size-6 [&>svg]:size-4 group-has-data-[size=lg]/avatar-group:[&>svg]:size-5 group-has-data-[size=sm]/avatar-group:[&>svg]:size-3',
        className,
      )}
      {...props}
    />
  )
}

export { Avatar, AvatarImage, AvatarFallback, AvatarGroup, AvatarGroupCount, AvatarBadge }
