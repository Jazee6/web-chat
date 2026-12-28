// 首屏绘制之前按本机选的主题写好根元素的类，免得先闪一下另一种颜色。
// 单独成文件：生产环境的 CSP 不允许内联脚本。键与取值同 src/lib/theme.ts；没选过或跟随系统时保留 index.html 里的 system
try {
  const theme = localStorage.getItem('web-chat:theme')
  if (theme === 'light' || theme === 'dark') document.documentElement.className = theme
} catch {
  // 存储不可用：跟随系统
}
