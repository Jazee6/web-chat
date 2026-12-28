import { Field, FieldContent, FieldDescription, FieldLabel, FieldLegend, FieldSet, FieldTitle } from '@/components/ui/field'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { setTheme, useTheme, type Theme } from '@/lib/theme'

const OPTIONS: { value: Theme; title: string }[] = [
  { value: 'system', title: 'System' },
  { value: 'light', title: 'Light' },
  { value: 'dark', title: 'Dark' },
]

/** 外观：主题只存在本机，选中即生效 */
export function AppearanceSettings() {
  const theme = useTheme()
  return (
    <div className="px-4 pb-4 md:p-0">
      <FieldSet>
        <FieldLegend variant="inset">Theme</FieldLegend>
        <RadioGroup variant="inset" name="theme" value={theme} onValueChange={(value) => setTheme(value as Theme)}>
          {OPTIONS.map((option) => (
            <FieldLabel key={option.value} htmlFor={`theme-${option.value}`}>
              <Field orientation="horizontal">
                <RadioGroupItem id={`theme-${option.value}`} value={option.value} />
                <FieldContent>
                  <FieldTitle>{option.title}</FieldTitle>
                </FieldContent>
              </Field>
            </FieldLabel>
          ))}
        </RadioGroup>
        <FieldDescription className="px-4 text-xs">Applies to this device only.</FieldDescription>
      </FieldSet>
    </div>
  )
}
