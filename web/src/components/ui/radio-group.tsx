import { Radio as RadioPrimitive } from '@base-ui/react/radio'
import { RadioGroup as RadioGroupPrimitive } from '@base-ui/react/radio-group'
import { cn } from 'cn'

/** inset：与 ItemGroup 的 inset 一样，整组一块圆角底色；里面的选项卡片去掉各自的边框与底色 */
function RadioGroup({ className, variant = 'default', ...props }: RadioGroupPrimitive.Props & { variant?: 'default' | 'inset' }) {
  return (
    <RadioGroupPrimitive
      data-slot="radio-group"
      data-variant={variant}
      className={cn(
        'grid w-full gap-3',
        variant === 'inset' &&
          'gap-0 overflow-hidden rounded-3xl bg-muted dark:bg-muted/60 *:relative *:data-[slot=field-label]:rounded-none! *:data-[slot=field-label]:border-0! *:data-[slot=field-label]:bg-transparent! *:data-[slot=field-label]:ring-inset *:data-[slot=field-label]:*:data-[slot=field]:px-4 *:data-[slot=field-label]:*:data-[slot=field]:py-3 *:data-[slot=field-label]:hover:bg-foreground/5! **:data-[slot=radio-group-item]:not-data-checked:border-foreground/25 [&>*+*]:before:pointer-events-none [&>*+*]:before:absolute [&>*+*]:before:inset-x-4 [&>*+*]:before:top-0 [&>*+*]:before:h-px [&>*+*]:before:bg-border',
        className,
      )}
      {...props}
    />
  )
}

function RadioGroupItem({ className, ...props }: RadioPrimitive.Root.Props) {
  return (
    <RadioPrimitive.Root
      data-slot="radio-group-item"
      className={cn(
        'group/radio-group-item peer relative flex aspect-square size-4 shrink-0 rounded-full border border-input outline-none group-has-[:focus-visible]/field-label:ring-0 group-has-[:focus-visible]/field-label:not-data-checked:border-input after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 aria-invalid:aria-checked:border-primary dark:bg-input/30 dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground group-has-[:focus-visible]/field-label:data-checked:border-primary dark:data-checked:bg-primary',
        className,
      )}
      {...props}
    >
      <RadioPrimitive.Indicator data-slot="radio-group-indicator" className="flex size-4 items-center justify-center">
        <span className="absolute top-1/2 left-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary-foreground" />
      </RadioPrimitive.Indicator>
    </RadioPrimitive.Root>
  )
}

export { RadioGroup, RadioGroupItem }
