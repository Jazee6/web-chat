// 主题：跟随系统、浅色或深色。存在本机（localStorage），不同步；其他标签页与画中画小窗经 storage 事件跟上。
// 根元素的类决定颜色（index.css）；首屏绘制之前由 public/theme.js 先写好，键与取值两处一致
import { useSyncExternalStore } from 'react'

export type Theme = 'system' | 'light' | 'dark'

const KEY = 'web-chat:theme'
/** 浏览器界面（状态栏、标题栏）的颜色，与 --background 一致 */
const BACKGROUND = { light: '#ffffff', dark: '#0a0a0a' } as const

const listeners = new Set<() => void>()
let current = read()

function read(): Theme {
  try {
    const raw = localStorage.getItem(KEY)
    return raw === 'light' || raw === 'dark' ? raw : 'system'
  } catch {
    return 'system'
  }
}

function apply() {
  document.documentElement.className = current
  // index.html 里浅色、深色各一个 theme-color，按系统设置取用；手动选了主题时两个写成同一个颜色
  for (const scheme of ['light', 'dark'] as const) {
    const meta = document.querySelector<HTMLMetaElement>(`meta[name="theme-color"][media*="${scheme}"]`)
    if (meta) meta.content = BACKGROUND[current === 'system' ? scheme : current]
  }
}

/** 启动时调用一次 */
export function startTheme() {
  apply()
  addEventListener('storage', (e) => {
    // key 为 null：整个 localStorage 被清空
    if (e.key !== KEY && e.key !== null) return
    current = read()
    apply()
    for (const listener of listeners) listener()
  })
}

export function setTheme(theme: Theme) {
  current = theme
  try {
    if (theme === 'system') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, theme)
  } catch {
    // 存储不可用：只在本页生效
  }
  apply()
  for (const listener of listeners) listener()
}

export function useTheme(): Theme {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => current,
  )
}
