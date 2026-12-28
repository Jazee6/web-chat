// 单测覆盖纯逻辑与本地库的 SQL（sqlite-wasm 内存库），用 bun test 运行；这里提供 vite.config.ts 在构建时注入的内容，测试不依赖部署配置
import { plugin } from 'bun'

plugin({
  name: 'deploy-config',
  setup(build) {
    build.module('virtual:deploy', () => ({
      loader: 'object',
      exports: { MEDIA_ORIGIN: 'https://media.invalid', VAPID_PUBLIC_KEY: '' },
    }))
  },
})

Object.assign(globalThis, { __BUILD__: 0 })
