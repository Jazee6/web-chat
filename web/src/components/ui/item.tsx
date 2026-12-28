import * as React from 'react'
import { mergeProps } from '@base-ui/react/merge-props'
import { useRender } from '@base-ui/react/use-render'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from 'cn'

import { Separator } from '@/components/ui/separator'

const itemGroupVariants = cva('group/item-group flex w-full flex-col', {
  variants: {
    variant: {
      default: 'gap-4 has-data-[size=sm]:gap-2.5 has-data-[size=xs]:gap-2',
      // 分组列表：整组一块圆角底色，行与行之间一条细线，左边与文字对齐留出内边距
      inset:
        'overflow-hidden rounded-3xl bg-muted dark:bg-muted/60 *:relative *:rounded-none [&>*+*]:before:pointer-events-none [&>*+*]:before:absolute [&>*+*]:before:inset-x-4 [&>*+*]:before:top-0 [&>*+*]:before:h-px [&>*+*]:before:bg-border',
    },
  },
  defaultVariants: { variant: 'default' },
})

function ItemGroup({ className, variant, ...props }: React.ComponentProps<'div'> & VariantProps<typeof itemGroupVariants>) {
  return <div role="list" data-slot="item-group" className={cn(itemGroupVariants({ variant, className }))} {...props} />
}

function ItemSeparator({ className, ...props }: React.ComponentProps<typeof Separator>) {
  return <Separator data-slot="item-separator" orientation="horizontal" className={cn('my-2', className)} {...props} />
}

const itemVariants = cva(
  'group/item flex w-full flex-wrap items-center rounded-2xl border text-sm transition-colors duration-100 outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 [a]:transition-colors [a]:hover:bg-muted',
  {
    variants: {
      variant: {
        default: 'border-transparent',
        outline: 'border-border',
        muted: 'border-transparent bg-muted/50',
        // 分组列表里会删除、退出、拉黑的一行
        destructive: 'border-transparent text-destructive',
        // 回复引用：跟随所在容器的文字颜色，气泡内外都能用。左侧竖条是内缩的圆角胶囊（左内边距见 compoundVariants）。
        // 在气泡里更紧凑，与下面的正文、图片隔开一点
        quote:
          'relative rounded-lg border-0 bg-current/10 before:absolute before:inset-y-1.5 before:start-1.5 before:w-1 before:rounded-full before:bg-current **:data-[slot=item-description]:line-clamp-1 **:data-[slot=item-description]:text-current/75 in-data-[slot=bubble-content]:mb-1.5 in-data-[slot=bubble-content]:gap-2 in-data-[slot=bubble-content]:py-1.5 in-data-[slot=bubble-content]:ps-4 in-data-[slot=bubble-content]:pe-2.5 in-data-[slot=bubble-content]:*:data-[slot=item-content]:gap-0',
        // 链接预览卡片：大图贴边（放在 ItemHeader 里），下面一行是标题与域名；没有大图时左边是 ItemMedia，上下居中
        link: 'w-72 max-w-full overflow-hidden border-transparent bg-muted [a]:hover:bg-[color-mix(in_oklch,var(--muted),var(--foreground)_5%)] *:data-[slot=item-content]:min-w-0 *:data-[slot=item-content]:gap-0.5 *:data-[slot=item-content]:px-3.5 *:data-[slot=item-content]:py-2.5 *:data-[slot=item-media]:ms-3 *:data-[slot=item-media]:translate-y-0 *:data-[slot=item-media]:self-center **:data-[slot=item-title]:line-clamp-2 **:data-[slot=item-title]:w-auto **:data-[slot=item-description]:line-clamp-1 **:data-[slot=item-description]:text-xs',
      },
      size: {
        // 不留内边距，由内容自己决定（链接预览卡片的大图要贴边）
        flush: 'gap-0 p-0',
        default: 'gap-3.5 px-4 py-3.5',
        sm: 'gap-3.5 px-3.5 py-3',
        // 分组列表里的一行：手机上够手指点
        row: 'min-h-13 flex-nowrap gap-3 px-4 py-2 text-left text-base md:min-h-11 md:text-sm [&:is(button)]:cursor-default [&:is(button)]:hover:bg-foreground/5 [&:is(button)]:focus-visible:ring-inset [&:is(button)]:disabled:opacity-50 **:data-[slot=item-title]:text-base **:data-[slot=item-title]:font-normal md:**:data-[slot=item-title]:text-sm',
        xs: 'gap-2.5 px-3 py-2.5 in-data-[slot=dropdown-menu-content]:p-0',
      },
    },
    // 引用左边让出竖条的位置：写在这里才能盖过 size 的 px
    compoundVariants: [{ variant: 'quote', size: 'xs', className: 'ps-4' }],
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

function Item({
  className,
  variant = 'default',
  size = 'default',
  render,
  ...props
}: useRender.ComponentProps<'div'> & VariantProps<typeof itemVariants>) {
  return useRender({
    defaultTagName: 'div',
    props: mergeProps<'div'>(
      {
        className: cn(itemVariants({ variant, size, className })),
      },
      props,
    ),
    render,
    state: {
      slot: 'item',
      variant,
      size,
    },
  })
}

const itemMediaVariants = cva(
  'flex shrink-0 items-center justify-center gap-2 group-has-data-[slot=item-description]/item:translate-y-0.5 group-has-data-[slot=item-description]/item:self-start [&_svg]:pointer-events-none',
  {
    variants: {
      variant: {
        default: 'bg-transparent',
        icon: "[&_svg:not([class*='size-'])]:size-4",
        // 设置里的分组图标：主色的小圆角方块
        tile: 'size-7 rounded-lg bg-primary text-primary-foreground [&_svg]:size-4',
        image:
          'size-10 overflow-hidden rounded-lg group-data-[size=sm]/item:size-8 group-data-[size=xs]/item:size-6 group-data-[size=xs]/item:rounded-md [&_img]:size-full [&_img]:object-cover',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)

function ItemMedia({ className, variant = 'default', ...props }: React.ComponentProps<'div'> & VariantProps<typeof itemMediaVariants>) {
  return <div data-slot="item-media" data-variant={variant} className={cn(itemMediaVariants({ variant, className }))} {...props} />
}

function ItemContent({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="item-content"
      className={cn('flex flex-1 flex-col gap-1 group-data-[size=xs]/item:gap-0.5 [&+[data-slot=item-content]]:flex-none', className)}
      {...props}
    />
  )
}

function ItemTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="item-title"
      className={cn('line-clamp-1 flex w-fit items-center gap-2 text-sm leading-snug font-medium underline-offset-4', className)}
      {...props}
    />
  )
}

function ItemDescription({ className, ...props }: React.ComponentProps<'p'>) {
  return (
    <p
      data-slot="item-description"
      className={cn(
        'line-clamp-2 text-left text-sm font-normal text-muted-foreground [&>a]:underline [&>a]:underline-offset-4 [&>a:hover]:text-primary',
        className,
      )}
      {...props}
    />
  )
}

function ItemActions({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="item-actions" className={cn('flex items-center gap-2', className)} {...props} />
}

function ItemHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="item-header" className={cn('flex basis-full items-center justify-between gap-2', className)} {...props} />
}

function ItemFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="item-footer" className={cn('flex basis-full items-center justify-between gap-2', className)} {...props} />
}

export { Item, ItemMedia, ItemContent, ItemActions, ItemGroup, ItemSeparator, ItemTitle, ItemDescription, ItemHeader, ItemFooter }
