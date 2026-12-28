import { Hono } from 'hono'
import { CLOSE_OUTDATED, PROTOCOL_PARAM, PROTOCOL_VERSION } from 'shared/protocol'
import { getAuth, requestIdentity } from './auth'
import { backchannelLogout } from './auth/backchannel-logout'
import { mirrorSignedIn, redirectLandingEn, serveRoot } from './landing'
import { linkPreview } from './link-preview'
import { media } from './media'
import { DEVICE_HEADER, LOCATION_HEADER, USER_HEADER, type DeviceLocation } from './user-do'

export { ChatDO } from './chat-do'
export { UserDO } from './user-do'

const app = new Hono<{ Bindings: Env }>()

/**
 * 实用版安全响应头（见 06-auth-and-security.md）；HTTPS 生产下禁用内联脚本，本地 http 开发保留内联以兼容 Vite HMR。
 * 静态资源不经过 Worker，同样的头写在 web/public/_headers，两处一起改（有测试核对）
 */
function buildCsp(https: boolean): string {
  const scriptSrc = https ? "script-src 'self' 'wasm-unsafe-eval'" : "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'"
  const connectSrc = https ? "connect-src 'self' blob: wss: https:" : "connect-src 'self' blob: ws: wss: http: https:"
  return [
    "default-src 'self'",
    scriptSrc,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data: https:",
    "media-src 'self' blob: https:",
    connectSrc,
    "worker-src 'self' blob:",
    "font-src 'self' data:",
    "object-src 'none'",
    "base-uri 'self'",
    // 画中画小窗里嵌的是同源的 iframe
    "frame-ancestors 'self'",
  ].join('; ')
}

/** 统一补齐安全响应头（不覆盖 101 WebSocket 升级与路由已设的更严格 CSP，如 /api/link-preview/image 的 sandbox） */
app.use(async (c, next) => {
  await next()
  if (!c.res || c.res.status === 101) return
  const headers = new Headers(c.res.headers)
  if (!headers.has('X-Content-Type-Options')) headers.set('X-Content-Type-Options', 'nosniff')
  if (!headers.has('Referrer-Policy')) headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
  if (!headers.has('Cross-Origin-Opener-Policy')) headers.set('Cross-Origin-Opener-Policy', 'same-origin')
  if (!headers.has('Permissions-Policy')) {
    headers.set('Permissions-Policy', 'camera=(self), microphone=(self), display-capture=(self), geolocation=(), payment=(), usb=()')
  }
  if (!headers.has('Content-Security-Policy')) {
    headers.set('Content-Security-Policy', buildCsp(new URL(c.req.url).protocol === 'https:'))
  }
  c.res = new Response(c.res.body, { status: c.res.status, statusText: c.res.statusText, headers })
})

/** 必填的 vars 与机密（README § 环境变量）；VAPID、TURN、SFU 可选 */
const REQUIRED = [
  'BETTER_AUTH_URL',
  'OAUTH_DISCOVERY_URL',
  'OAUTH_CLIENT_ID',
  'R2_ACCOUNT_ID',
  'R2_BUCKET',
  'MEDIA_ORIGIN',
  'BETTER_AUTH_SECRET',
  'OAUTH_CLIENT_SECRET',
  'R2_ACCESS_KEY_ID',
  'R2_SECRET_ACCESS_KEY',
] as const

// 介绍页与外壳不依赖任何配置：按钮部署之后、补完配置之前首页也照常显示。必须注册在下面的检查之前
app.get('/', serveRoot)
app.get('/en', redirectLandingEn)
// 没有的 /.well-known/* 照实返回 404，不交给 SPA 回退：AI 代理与爬虫会把那份 HTML 当成坏掉的清单
app.get('/.well-known/*', (c) => c.notFound())

// 按钮部署之后、补完配置之前：直接说明缺了哪些，而不是在用到它们的地方各自出错
app.use(async (c, next) => {
  const missing = REQUIRED.filter((name) => !c.env[name])
  if (missing.length > 0) return c.text(`Missing configuration: ${missing.join(', ')}`, 500)
  await next()
})

/**
 * better-auth 的接口里只放行登录流程用到的。其余的默认也对登录用户开放，例如 update-user 能绕过 IdP
 * 改名字与头像（资料以 IdP 为准，见 ADR-0005），设备的移除则必须经过 UserDO
 */
const AUTH_PATHS = /^\/api\/auth\/(sign-in\/social|callback\/[^/]+|get-session|sign-out|error|ok)$/

// 要在 better-auth 的通配路由之前
app.route('/api/auth', backchannelLogout)
app.on(['GET', 'POST'], '/api/auth/*', async (c) => {
  if (!AUTH_PATHS.test(c.req.path)) return c.notFound()
  return mirrorSignedIn(await getAuth().handler(c.req.raw), new URL(c.req.url).protocol === 'https:')
})

app.route('/api/media', media)
app.route('/api/link-preview', linkPreview)

app.get('/ws', async (c) => {
  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') return c.text('expected websocket', 426)
  // CSWSH 防护：Origin 必须与本站一致
  if (c.req.header('Origin') !== new URL(c.env.BETTER_AUTH_URL).origin) return c.text('forbidden', 403)
  // 旧版本的客户端：浏览器看不到升级失败的 HTTP 状态，只能先接受再以专门的关闭码关闭。在鉴权之前判断，不花 CPU 校验会话
  if (c.req.query(PROTOCOL_PARAM) !== String(PROTOCOL_VERSION)) {
    const { 0: client, 1: server } = new WebSocketPair()
    server.accept()
    server.close(CLOSE_OUTDATED, 'outdated')
    return new Response(null, { status: 101, webSocket: client })
  }

  const identity = await requestIdentity(c.req.raw.headers)
  if (!identity) return c.text('unauthorized', 401)

  // 身份与位置 header 总是由 Worker 覆盖，客户端无法伪造。城市名可能不是 ASCII，整体编码
  const cf = c.req.raw.cf
  const location: DeviceLocation = {
    ip: c.req.header('CF-Connecting-IP') || null,
    country: typeof cf?.country === 'string' ? cf.country : null,
    city: typeof cf?.city === 'string' ? cf.city : null,
  }
  const headers = new Headers(c.req.raw.headers)
  headers.set(USER_HEADER, identity.userId)
  headers.set(DEVICE_HEADER, identity.deviceId)
  headers.set(LOCATION_HEADER, encodeURIComponent(JSON.stringify(location)))
  return c.env.USER.getByName(identity.userId).fetch(new Request(c.req.raw, { headers }))
})

export default app
