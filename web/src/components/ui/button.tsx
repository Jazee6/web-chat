import { Button as ButtonPrimitive } from '@base-ui/react/button'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from 'cn'

const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-4xl border border-transparent bg-clip-padding text-sm font-medium whitespace-nowrap transition-all outline-none select-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 active:not-aria-[haspopup]:translate-y-px disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary/80',
        outline: 'border-border bg-input/30 hover:bg-input/50 hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground',
        secondary:
          'bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground',
        // 用前景色的淡影：放在白底、玻璃与灰底上都看得出来
        ghost:
          'hover:bg-foreground/7 hover:text-foreground aria-expanded:bg-foreground/7 aria-expanded:text-foreground dark:hover:bg-foreground/10 dark:aria-expanded:bg-foreground/10',
        'ghost-destructive': 'text-destructive hover:bg-destructive/10 dark:hover:bg-destructive/20',
        destructive:
          'bg-destructive/10 text-destructive hover:bg-destructive/20 focus-visible:border-destructive/40 focus-visible:ring-destructive/20 dark:bg-destructive/20 dark:hover:bg-destructive/30 dark:focus-visible:ring-destructive/40',
        // 挂断、拒接：通话界面里最醒目的一个
        'destructive-solid':
          'bg-[color-mix(in_oklch,var(--destructive),black_12%)] text-white hover:bg-[color-mix(in_oklch,var(--destructive),black_22%)] motion-safe:active:scale-95',
        link: 'text-primary underline-offset-4 hover:underline',
        // 浮在内容上方（如消息区的回到底部）：不透明背景加描边，压在气泡上也看得清
        floating: 'border-border bg-background hover:bg-muted hover:text-foreground',
        // 浮在内容上方的圆钮与胶囊：标题栏、输入栏两侧。滚动中的内容从下面透过来
        glass:
          'glass active:not-aria-[haspopup]:translate-y-0 hover:bg-glass-hover hover:text-foreground aria-expanded:bg-glass-hover motion-safe:active:scale-95',
        // 放在主色底上（如自己发的气泡里）：颜色反过来
        inverse: 'bg-primary-foreground text-primary hover:bg-primary-foreground/85',
        // 包着图片（如贴纸面板里的一张）：不加底色，悬停或打开菜单时盖一层蒙层
        overlay:
          'relative overflow-hidden after:pointer-events-none after:absolute after:inset-0 after:bg-foreground/10 after:opacity-0 after:transition-opacity hover:after:opacity-100 data-popup-open:after:opacity-100',
      },
      size: {
        default: 'h-9 gap-1.5 px-3 has-data-[icon=inline-end]:pr-2.5 has-data-[icon=inline-start]:pl-2.5',
        xs: "h-6 gap-1 px-2.5 text-xs has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 [&_svg:not([class*='size-'])]:size-3",
        sm: 'h-8 gap-1 px-3 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2',
        lg: 'h-10 gap-1.5 px-4 has-data-[icon=inline-end]:pr-3 has-data-[icon=inline-start]:pl-3',
        // 触屏菜单里的一行：图标在左，文字左对齐
        menu: "h-11 justify-start gap-3 rounded-2xl px-3.5 text-base font-normal [&_svg:not([class*='size-'])]:size-5",
        icon: 'size-9',
        'icon-xs': "size-6 [&_svg:not([class*='size-'])]:size-3",
        'icon-sm': 'size-8',
        'icon-lg': 'size-10',
        'icon-xl': "size-12 [&_svg:not([class*='size-'])]:size-5",
        // 来电的接听与拒接
        'icon-2xl': "size-16 rounded-full [&_svg:not([class*='size-'])]:size-7",
        /** 包着图片的方格，填满网格的一格，例如贴纸面板里的一张 */
        tile: 'aspect-square h-auto w-full rounded-xl',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

function Button({
  className,
  variant = 'default',
  size = 'default',
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  return <ButtonPrimitive data-slot="button" className={cn(buttonVariants({ variant, size, className }))} {...props} />
}

export { Button, buttonVariants }
