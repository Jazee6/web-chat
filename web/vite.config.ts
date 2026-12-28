import react, { reactCompilerPreset } from '@vitejs/plugin-react'
import babel from '@rolldown/plugin-babel'
import { cloudflare } from '@cloudflare/vite-plugin'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { defineConfig, runnerImport, type Plugin } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import { unstable_readConfig } from 'wrangler'

const SW_ENTRY = 'src/sw/index.ts'
const WRANGLER_CONFIG = '../wrangler.jsonc'

/**
 * 前端也要用的部署配置：虚拟模块 virtual:deploy，取 wrangler.jsonc 中选中环境（CLOUDFLARE_ENV，与 vite 插件一致）的 vars。
 * 只认 wrangler.jsonc，不读 .dev.vars 与控制台里的 vars。不用 define：开发时 define 只注入页面，Service Worker 拿不到
 */
function deployConfig(): Plugin {
  const id = 'virtual:deploy'
  return {
    name: 'deploy-config',
    resolveId: (source) => (source === id ? `\0${id}` : undefined),
    load(resolved) {
      if (resolved !== `\0${id}`) return
      const { vars } = unstable_readConfig({ config: WRANGLER_CONFIG, env: process.env.CLOUDFLARE_ENV }, { hideWarnings: true })
      const read = (name: string) => JSON.stringify(typeof vars[name] === 'string' ? vars[name] : '')
      return `export const MEDIA_ORIGIN = ${read('MEDIA_ORIGIN')}\nexport const VAPID_PUBLIC_KEY = ${read('VAPID_PUBLIC_KEY')}\n`
    },
  }
}

/**
 * Service Worker 固定发布为 /sw.js（地址不能带哈希），构建时在开头定义 __SW_BUILD__：外壳文件清单与版本号。
 * 开发时把 /sw.js 映射到源文件，由 Vite 按模块转译
 */
function swBuild(): Plugin {
  return {
    name: 'sw-build',
    configureServer(server) {
      server.middlewares.use((req, _res, next) => {
        if (req.url === '/sw.js') req.url = `/${SW_ENTRY}`
        next()
      })
    },
    async generateBundle(_options, bundle) {
      const sw = Object.values(bundle).find((f) => f.type === 'chunk' && f.fileName === 'sw.js')
      if (!sw || sw.type !== 'chunk') return
      // 预缓存 assets/ 下的全部文件（懒加载的页面与弹窗也要离线可用），只跳过用到时再取的重型可选资源：
      // AAC 编码器（约 1MB）只有没有原生 AAC 编码的浏览器转码视频时才用到；AI 降噪的 wasm 与 worklet 有两份（SIMD 与否）只用其一，
      // 且只在通话、录音时用到；sqlite3-worker1 与 sqlite3-opfs-async-proxy 是 sqlite 自带、本应用不用的入口
      const index = bundle['index.html']
      const files = Object.keys(bundle)
        .filter(
          (name) =>
            name.startsWith('assets/') &&
            !name.endsWith('.map') &&
            !name.includes('aac-encoder') &&
            !name.includes('rnnoise') &&
            !name.includes('workletProcessor') &&
            !name.includes('sqlite3-worker1') &&
            !name.includes('sqlite3-opfs-async-proxy'),
        )
        .sort()
        .map((name) => `/${name}`)
      // 首屏之前执行的主题脚本在 public/ 里，不经过打包，单独加上；它没有哈希，内容要算进版本号
      files.push('/theme.js')
      // 资源名带哈希，index.html 与全部产物的变化都要换版本，保证运行时缓存也随构建切换失效
      const hash = createHash('sha256').update(Object.keys(bundle).sort().join('\n'))
      if (index?.type === 'asset') hash.update(index.source)
      hash.update(await readFile(join(import.meta.dirname, 'public/theme.js')))
      const version = hash.digest('hex').slice(0, 12)
      if (!sw.code.includes('__SW_BUILD__')) this.error('sw.js 没有引用 __SW_BUILD__')
      sw.code = `const __SW_BUILD__ = ${JSON.stringify({ version, files })};\n${sw.code}`
    },
  }
}

/**
 * 介绍页（ADR-0015）：src/landing/render.tsx 渲染出静态 HTML。构建时写成 en.html 与 zh.html，
 * Worker 在未登录时把 / 发成 en.html，zh.html 由静态资源直接发在 /zh；样式表沿用应用的那份（登录后已在缓存里）。
 * 开发时没有这两个文件，由这里在 Worker 之前接管 / 与 /zh。llms-full.txt 由 public/llms.txt 加上介绍页的文字生成
 */
type LandingModule = {
  LANGS: ('en' | 'zh')[]
  renderLanding: (lang: 'en' | 'zh', css: string[]) => string
  renderLlmsFull: (llms: string) => string
}

function landing(): Plugin {
  const SIGNED_IN = /(?:^|;\s*)(?:signed_in|(?:__Secure-)?better-auth\.session_token)=/
  const load = async () =>
    (
      await runnerImport<LandingModule>('./src/landing/render.tsx', {
        configFile: false,
        root: import.meta.dirname,
        resolve: { tsconfigPaths: true },
        logLevel: 'error',
      })
    ).module
  return {
    name: 'landing',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url ?? '/', 'http://localhost')
        if (req.method === 'GET' && url.pathname === '/llms-full.txt') {
          const llms = await readFile(join(import.meta.dirname, 'public/llms.txt'), 'utf8')
          res.setHeader('Content-Type', 'text/plain; charset=utf-8')
          return res.end((await load()).renderLlmsFull(llms))
        }
        const lang =
          url.pathname === '/zh'
            ? 'zh'
            : url.pathname === '/' && !url.searchParams.has('shell') && !SIGNED_IN.test(req.headers.cookie ?? '')
              ? 'en'
              : null
        if (req.method !== 'GET' || !lang) return next()
        try {
          const html = (await load()).renderLanding(lang, ['/src/index.css'])
          res.setHeader('Content-Type', 'text/html; charset=utf-8')
          res.end(html)
        } catch (e) {
          next(e)
        }
      })
    },
    async writeBundle(options, bundle) {
      if (this.environment.name !== 'client') return
      const index = bundle['index.html']
      if (index?.type !== 'asset') this.error('没有找到 index.html')
      const css = [...String(index.source).matchAll(/<link rel="stylesheet"[^>]*href="([^"]+)"/g)].map((m) => m[1]!)
      if (css.length === 0) this.error('index.html 里没有样式表')
      const { renderLanding, renderLlmsFull, LANGS } = await load()
      for (const lang of LANGS) await writeFile(join(options.dir!, `${lang}.html`), renderLanding(lang, css))
      const llms = await readFile(join(options.dir!, 'llms.txt'), 'utf8')
      await writeFile(join(options.dir!, 'llms-full.txt'), renderLlmsFull(llms))
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    swBuild(),
    landing(),
    deployConfig(),
    react(),
    babel({ presets: [reactCompilerPreset()] }),
    tailwindcss(),
    // 在 workerd 中运行 server，前后端同源
    cloudflare({ configPath: WRANGLER_CONFIG, viteEnvironment: { name: 'server' } }),
  ],
  resolve: { tsconfigPaths: true },
  // 构建版本（src/lib/build.ts）：开发时每次启动开发服务器都算一次新的构建
  define: { __BUILD__: JSON.stringify(Date.now()) },
  // BETTER_AUTH_URL、/ws 的 Origin 校验与 IdP 回调地址都依赖这个固定来源
  server: { port: 5173, strictPort: true },
  // SQLite WASM 自带 wasm 与 worker 资源，不能被预打包
  optimizeDeps: { exclude: ['@sqlite.org/sqlite-wasm'] },
  // Web Worker 单独打包，不经过上面的插件
  worker: { format: 'es', plugins: () => [deployConfig()] },
  environments: {
    client: {
      build: {
        rolldownOptions: {
          input: { index: 'index.html', sw: SW_ENTRY },
          output: { entryFileNames: (chunk) => (chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js') },
        },
      },
    },
  },
})
