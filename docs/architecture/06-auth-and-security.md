# 06 · 认证与安全

## 身份：better-auth + Generic OAuth（自建可信身份源）

- 用户身份完全来自**自建的可信身份源**（OIDC / OAuth 2.0，下文简称 IdP）。本应用不管理密码，也没有注册表单。
- 服务端使用 [better-auth](https://www.better-auth.com/) **1.7.x**（核实版本 1.7.32）的 `genericOAuth` 插件：它负责授权码流程、PKCE、回调处理和会话管理。数据库直接使用 D1（`database: env.DIRECTORY`）。
- 由于 better-auth 依赖 `node:async_hooks` 的 `AsyncLocalStorage`，Worker 需要开启兼容标志 `nodejs_compat`。
- 开启 `requireIdTokenVerification`：发现文档必须提供 issuer 与 JWKS，ID Token 必须验签。1.7 默认启用 nonce 绑定，防止 ID Token 被重放。
- IdP 被视为可信来源：用户首次登录时自动建号（隐式注册），之后每次登录都用 IdP 的资料覆盖本地资料（`overrideUserInfo: true`）。
- `/api/auth/*` 只放行登录流程用到的接口（`sign-in/social`、`callback/*`、`get-session`、`sign-out`、`error`、`ok`），其余一律 404：better-auth 默认还对登录用户开放 `update-user` 等接口，会绕过 IdP 改名字与头像。

### 环境变量

身份相关的是下面 5 个变量（R2 与推送的变量见 [README § 环境变量](../../README.zh.md#环境变量列表)）。非机密的值放在 `wrangler.jsonc` 的 `vars` 中（顶层是模板，chat.vuiki.com 的值在 `env.production`），机密值用 `wrangler secret put` 注入；本地开发时机密与要覆盖的值写在 `.dev.vars` 里（不提交）。开发与生产共用同一个 IdP 客户端。

| 变量                  | 类型       | 说明                                                                                                                                                                                                 |
| --------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BETTER_AUTH_URL`     | var        | 本应用对外的基础 URL，用于生成回调地址和 IdP 登出后的跳回地址。`env.production` 中是生产地址 `https://chat.vuiki.com`，`.dev.vars` 覆盖为本地开发地址 `http://localhost:5173`（vite dev 的固定端口） |
| `BETTER_AUTH_SECRET`  | **secret** | better-auth 签名 / 加密 cookie 的密钥（32 字节以上随机值）                                                                                                                                           |
| `OAUTH_DISCOVERY_URL` | var        | IdP 的 OIDC 发现文档地址（`/.well-known/openid-configuration`）                                                                                                                                      |
| `OAUTH_CLIENT_ID`     | var        | 在 IdP 注册的客户端 ID                                                                                                                                                                               |
| `OAUTH_CLIENT_SECRET` | **secret** | 客户端密钥                                                                                                                                                                                           |

通话另有两个可选的机密（见 [04 § 通话](./04-realtime-and-fanout.md#通话)）：`TURN_KEY_ID` 与 `TURN_KEY_API_TOKEN`，即 Cloudflare Realtime TURN key 的 ID 与 API token，用于签发 TURN 凭据。没有配置时只用 STUN，非联系人之间的通话（只走中继）会失败；开发环境下退回直连并打印警告。群组通话要 `SFU_KEY_ID` 与 `SFU_KEY_API_TOKEN`，即 Realtime SFU App 的 App ID 与 App Secret，只在服务端使用（客户端经 `ChatDO` 间接操作自己的 SFU session，拿不到别人的 session ID）；没有配置时群组通话的发布与拉取失败。

其余参数直接写成代码常量，不做成配置项：

| 参数                        | 固定值                 | 说明                                                                          |
| --------------------------- | ---------------------- | ----------------------------------------------------------------------------- |
| `providerId`                | `idp`                  | 回调地址固定为 `{BETTER_AUTH_URL}/api/auth/callback/idp`，在 IdP 登记这个地址 |
| `scopes`                    | `openid profile email` | 标准 OIDC scope                                                               |
| 用户名 claim                | `preferred_username`   | 标准 OIDC claim                                                               |
| 登出跳回地址                | `{BETTER_AUTH_URL}/`   | 需要在 IdP 中登记为 post-logout redirect URI                                  |
| 授权 / 令牌 / userinfo 端点 | 从发现文档获取         | 要求 IdP 支持 OIDC 发现（`requireIdTokenVerification` 本身也依赖它）          |

配置示意：

```ts
// server/src/auth/index.ts
import { env } from 'cloudflare:workers'
import { betterAuth } from 'better-auth'
import { genericOAuth } from 'better-auth/plugins/generic-oauth'

export const auth = betterAuth({
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  database: env.DIRECTORY, // D1
  user: {
    additionalFields: {
      username: { type: 'string', required: false, unique: true, input: false }, // 来自 IdP，不可改
      bio: { type: 'string', required: false, input: true }, // 本地可编辑
    },
  },
  session: {
    expiresIn: 60 * 60 * 24 * 60, // 60 天
    updateAge: 60 * 60 * 24, // 每天最多续期一次，控制 D1 写入
    cookieCache: { enabled: true, maxAge: 5 * 60, strategy: 'compact' },
  },
  rateLimit: { enabled: false }, // 内置限流在 Workers 上无法跨实例共享
  advanced: {
    // 只把会话 cookie 设为 Strict；OAuth state cookie 保持默认 Lax，否则 IdP 回调带不上
    cookies: {
      session_token: { attributes: { sameSite: 'strict' } },
      session_data: { attributes: { sameSite: 'strict' } },
    },
  },
  plugins: [
    genericOAuth({
      config: [
        {
          providerId: 'idp',
          clientId: env.OAUTH_CLIENT_ID,
          clientSecret: env.OAUTH_CLIENT_SECRET,
          discoveryUrl: env.OAUTH_DISCOVERY_URL,
          scopes: ['openid', 'profile', 'email'],
          pkce: true,
          requireIdTokenVerification: true,
          postLogoutRedirectURI: `${env.BETTER_AUTH_URL}/`,
          overrideUserInfo: true,
          mapProfileToUser: (p) => ({ username: p.preferred_username }),
        },
      ],
    }),
  ],
})
```

- `advanced.database.validateSchema: false`：表结构由 `wrangler d1 migrations` 管理（迁移 SQL 由 `server/scripts/gen-auth-schema.ts` 根据配置生成），关闭运行时自省，省掉每次冷启动的 D1 查询。
- **惰性初始化**：`betterAuth()` 初始化时会抓取 IdP 发现文档。DO 与 Worker 在同一个模块里，所以只在 HTTP 路由里通过 `getAuth()` 首次调用时创建，避免每次 DO 冷启动都发起外部请求。

在 Hono 中挂载：`app.on(['GET', 'POST'], '/api/auth/*', (c) => getAuth().handler(c.req.raw))`。

> MVP 尚未启用 `username` / `bio` 扩展字段（用户通过邮箱查找），上面的示意保留为目标形态。

### 登录流程

```mermaid
sequenceDiagram
  participant C as 浏览器
  participant W as Worker（better-auth）
  participant I as 自建 IdP
  participant D as D1
  C->>C: 未登录：直接调用 authClient.signIn.social({provider: 'idp'})
  C->>W: POST /api/auth/sign-in/social
  W-->>C: 302 → IdP 授权页（state + PKCE）
  C->>I: 用户在 IdP 完成认证
  I-->>C: 302 → /api/auth/callback/idp?code=…
  C->>W: 回调
  W->>I: 用授权码换取令牌，获取 userinfo
  W->>D: upsert user / account，insert session
  W-->>C: Set-Cookie：session_token + session_data（cookie 缓存）→ 302 /
  C->>W: GET /ws（携带 cookie）
```

- **没有独立的登录页**：前端检测到未登录时，直接发起 `signIn.social`（1.7 起 Generic OAuth 提供方注册为普通社交提供方）。`/login` 路由只用于展示错误，例如 IdP 拒绝授权。
- 退出登录时调用 `authClient.signOut()`。better-auth 1.7 会自动完成 OIDC RP 发起的登出：跳转到 IdP 的 `end_session_endpoint`，登出后再回到应用首页。如果只想退出本应用，可以设置 `disableProviderLogout: true`。
- **IdP 通知退出**（OIDC Back-Channel Logout 1.0，`server/src/auth/backchannel-logout.ts`）：在 IdP 登记 `{BETTER_AUTH_URL}/api/auth/backchannel-logout` 后，用户在 IdP 退出、被封禁或失去访问权限时，IdP 的服务端把签名的登出令牌 POST 到这里。
  - 登录时把 ID Token 的 `sid` 记在 `session.idpSessionId`。令牌带 `sid` 时只结束对应的那台设备；只有 `sub` 时结束该用户在令牌签发之前登录的所有设备。加这一列之前登录的设备没有 `sid`，要重新登录后才能按 `sid` 找到。
  - 服务端的处理与移除设备相同，`UserDO` 记录 `revoked_at` 并以 `4001` 断开；只是 D1 的 session 行不删除，而是作废（过期，`token` 改成 `ended:{device_id}`，原来的 cookie 再也对不上）。
  - 通知 `UserDO` 失败时就地重试，仍失败返回 500 由 IdP 重试；重试时一天之内作废的 session 会再通知一次，所以设备的连接最终都会断开。
  - **设备保留本机数据**，不像移除设备那样清空：在 IdP 退出不等于不要这台设备上的聊天，而秘密聊天的历史只存在本机，清掉就找不回来。设备的 session 失效后（收到 `4001`，或离线回来发现未登录），用 `GET /api/auth/ended-by-idp/{device_id}` 查询有没有那条作废的行：有就保留，没有（被移除、过期）就清空，问不到则稍后再问。之后显示"You were signed out"，由用户决定是否重新登录；换了账号登录时，先删掉上一个账号的数据。
  - 重新登录后是一台新设备。对话凭本地的 `user_pts` 接着同步；秘密聊天忘掉旧设备的私钥与 MLS 状态，等成员把新设备加进来，旧纪元的密钥留着，之前的历史照样能看（`Store.setDeviceId`）。
  - 作废的行与自然过期的 session 一样留在 D1；用户之后"移除所有其他设备"时一并删除，那台设备回来后就会清空。
  - 重放没有影响，所以不记录 `jti`：带 `sid` 的已经没有可删的，只有 `sub` 的不碰签发之后的登录。

## 会话与设备

- **设备 = better-auth 的一个 session。** `device_id` 就是 `session.id`；设备名称取自 session 中记录的 UA。
- `UserDO.devices` 只保存本应用额外需要的设备状态：设备最后活跃时间、最近一次连接的位置、移除时间（第二阶段加推送订阅）。它不存任何令牌。
- **WebSocket 鉴权**：Worker 在 `/ws` 升级时先用 better-auth 导出的 `getCookieCache` 直接校验 compact 策略的 cookie 缓存（一次 HMAC，不初始化 better-auth、不读 D1）；缓存缺失或过期（5 分钟）时才调用 `auth.api.getSession({ headers })`，读一次 D1。两条路径的吊销语义相同。校验通过后，把 `{user_id, session_id}` 转给 `UserDO`。原因见下文 § Worker CPU 风险。
- **移除设备**：设置页经 WebSocket 调用 `devices.revoke` / `devices.revokeOthers`。`UserDO` 直接删除 D1 中属于本用户的 session 行（`WHERE userId = ?`），记录 `revoked_at`，再以关闭码 `4001` 断开该设备。设备列表 `devices.list` 同样直接查询 D1 的 session 表。
  - **为什么不调用 better-auth 的 `listSessions` / `revokeSession`**：这需要在 Worker 中初始化 better-auth 并校验会话，实测 30–50ms CPU，超出 Free 套餐的 10ms（见下文 § Worker CPU 风险）；而且"删 session"和"断开连接"会分成两步，不是原子操作。代价是依赖 better-auth 的 `session` 表结构（由仓库内的迁移文件固定）。better-auth 的 `revokeSession` 本身也只是删除这一行。
  - 被移除的 session，其 cookie 缓存最多还能通过 Worker 校验 5 分钟。`UserDO` 在接受连接时检查 `revoked_at`，接受后立即以 `4001` 关闭，不按设备上线处理。这条移除记录保留 2 倍 cookie 缓存时长，之后由 `devices.list` 顺带清理。
  - 被移除的设备收到 `4001` 后，先调用 `POST /api/auth/sign-out` 清掉 cookie（session 已不存在，不会跳转到 IdP 登出），再删除本地库，然后显示"本设备已被移除"。**不自动跳转 IdP**：IdP 的登录状态还在时会静默重新登录，所以由用户自己决定是否重新登录。
  - **离线设备**：被移除时不在线、超过 cookie 缓存时长后才重连的设备，Worker 查不到 session 直接返回 401，客户端握手失败后确认未登录，同样删除本地库，但按普通的"未登录"处理，会跳转 IdP；IdP 登录状态还在时会作为一台新设备重新登录。这是有意接受的：身份以 IdP 为准，止损靠 IdP（见 [09 § 开放问题](./09-roadmap.md#开放问题) #7）。
  - 刚登录的设备也可以移除其他设备，没有 24 小时之类的限制。身份来自自建 IdP，真正的止损手段是在 IdP 上改密码、强制下线。
  - 设备列表显示浏览器 + 系统（前端解析 UA，不支持自定义名称）、位置（国家 / 城市 + IP，取最近一次连接）、在线或设备最后活跃时间、登录时间。它在打开设备页时拉取，不进本地库，也不参与 `user_pts` 同步。
- 连接建立后，session 过期不会导致断线：连接的有效性由 `UserDO` 的吊销检查保证。客户端在后台正常续期 cookie 即可。

### D1 写入成本

- 登录：upsert `user`、`account`，insert `session`，每项还要加上索引行，合计约 10 行。
- 续期：`updateAge` 设为 1 天，所以每个 session 每天最多写 1 次。
- 相对于 D1 每天 10 万行的写入额度，可以忽略不计。

### Worker CPU 风险

Free 套餐的 Worker 每次调用只有 10ms CPU。2026-09-29 部署到 workers.dev（Free 套餐）用 `wrangler tail` 实测（`cpuTime`，单位 ms）：

| 路径                                      | 冷 isolate | 热 isolate        |
| ----------------------------------------- | ---------- | ----------------- |
| 启动（`Worker Startup Time`，不计入请求） | 27–32      | —                 |
| `GET /api/auth/get-session`               | 39、66     | 2–9（偶见 17）    |
| `POST /api/auth/sign-in/social`           | 21         | 7–8               |
| `GET /api/auth/callback/idp`              | 56         | —（每次登录一次） |
| `GET /ws`，经 `auth.api.getSession`       | —          | **31、51**        |
| `GET /ws`，先校验 cookie 缓存（现行）     | 32         | **5–11**          |
| UserDO（升级、消息、关闭）                | 0–1        | 0–1               |

- 所有请求都返回 `ok`，没有出现 1102 超限错误，说明平台对偶发超限有宽容度，但不能依赖。
- `/ws` 是每次重连都会走的热路径，因此改为先校验 cookie 缓存（上表最后两行对比）。另一个降级方案（在 `UserDO` 内校验 session）不再需要。
- 登录、OAuth 回调与冷 isolate 的首个请求仍超过 10ms，但频率低，暂时接受。
- **未实测**：cookie 缓存过期后（空闲超过 5 分钟且未调用 `get-session` 就重连）退回 `getSession` 的路径，预计与上表"经 `auth.api.getSession`"一行相当。若成为问题，可以让客户端重连前先调用一次 `get-session` 刷新缓存，或调大 `cookieCache.maxAge`（代价是吊销生效更慢）。

## 传输安全

- **CSWSH（跨站 WebSocket 劫持）**：`/ws` 升级时强制检查 `Origin` 与本站一致；better-auth 的会话 cookie（`session_token`、`session_data`）改为 `SameSite=Strict` 作为双保险。OAuth 流程的 state cookie 必须保持默认的 `Lax`：IdP 回调是跨站的顶层跳转，设成 `Strict` 会导致回调时带不上 state cookie，校验失败。
- **CSRF**：better-auth 自带 Origin 校验（`trustedOrigins`）；本应用自己的写操作端点同样检查 `Origin`。
- **CSP 与响应头**：Worker 中间件与静态资源 `web/public/_headers` 设置同样的安全头（`security.test.ts` 核对两处一致）：
  - `Content-Security-Policy`：`default-src 'self'`；`script-src 'self' 'wasm-unsafe-eval'`（SQLite / RNNoise WASM 需要）；`style-src 'self' 'unsafe-inline'`；`img-src 'self' blob: data: https:`；`media-src 'self' blob: https:`；`connect-src 'self' blob: wss: https:`（`blob:` 供复制、下载秘密聊天里解开的媒体）；`worker-src 'self' blob:`；`font-src 'self' data:`；`object-src 'none'`；`base-uri 'self'`；`frame-ancestors 'self'`（画中画小窗里嵌的是同源的 iframe）。没有启用 `require-trusted-types-for 'script'`，以兼容 React / Base UI 与音频工作线程。
  - 统一附加 `X-Content-Type-Options: nosniff`、`Referrer-Policy: strict-origin-when-cross-origin`、`Cross-Origin-Opener-Policy: same-origin` 与 `Permissions-Policy`（仅允许同源使用 `camera`、`microphone`、`display-capture`，关闭 `geolocation`、`payment`、`usb`）。

## 内容安全

- 消息正文**不存也不渲染 HTML**：服务端只存 `text + entities`（偏移量 + 类型，与 Telegram 相同）。客户端把 entities 渲染成 React 元素，从根本上避免 XSS。
- 每个入站帧都用 Valibot schema 校验。长度上限：正文 4096 字符，entities 50 个（`MAX_ENTITIES`）；媒体消息最多 10 项，文件名 255 字符。
- **媒体接口**（`POST /api/media/upload`、`DELETE /api/media`）与 `/ws` 一样校验 Origin，并用 cookie 缓存确认身份。媒体对象键里带着上传者 ID，发送与删除时都要求键是自己的待发键，见 [05 § 上传](./05-media.md#上传)。
- **链接预览**（`POST /api/link-preview`、`/api/link-preview/image`）同样校验 Origin 与登录会话。抓取只允许 `https:` 与默认端口，拒绝 IP 字面量、保留域名、单段主机名、应用自己的域名以及 `MEDIA_ORIGIN`，重定向逐跳检查，限时、限字节。同一 zone 的其他子域名没有禁止，靠兼容标志 `global_fetch_strictly_public` 让请求照样经过 WAF 与 Access，不直达源站（只在部署后生效）。取回的图片只接受常见位图格式，带 `nosniff` 与 `sandbox`，只交给发送方压缩，不在本站显示。卡片由发送方生成、可以被伪造，所以域名与去向总是取自正文里的链接，见 [05 § 链接预览](./05-media.md#链接预览)。

## 限流

| 位置         | 机制                                                                                                                                                                                                                                                                                                                                                    | 成本                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| 按用户（WS） | `UserDO` 内存令牌桶，按方法分桶（`METHOD_BUCKETS`），超限返回 `rate_limited`：发消息连续 60 条、之后每秒 2 条；改群名、加减成员、退群、重置邀请链接，以及发起或加入通话，各为连续 20 次、之后每分钟 10 次；按邮箱找人与凭链接入群连续 20 次、之后每秒 1 次；其余写操作同发消息，单独一个桶；只读的与通话中的信令只受总量（连续 120 帧、每秒 40 帧）限制 | 零成本，天然按用户隔离 |
| 按会话（DO） | `ChatDO` 内存令牌桶：每人在每个会话里的写消息（含编辑、回应、置顶）连续 60 次、之后每秒 2 次 + 惰性建表（未初始化的任意 `chat_id` 探测只读不建表、0 行写入）                                                                                                                                                                                            | 零成本                 |
| HTTP API     | Worker isolate 内存令牌桶（`/api/media/upload`、`/api/link-preview*` 按用户限流，超限返回 429）                                                                                                                                                                                                                                                         | 零成本                 |
| 登录         | 由 IdP 负责；better-auth 内置的限流器在 Workers 上无法跨实例共享，因此关闭                                                                                                                                                                                                                                                                              | —                      |

内存令牌桶在对象休眠或 isolate 回收后会重置，这对防突发滥用已足够且零存储成本。它不能完全挡住蓄意耗尽额度的登录用户（在 20 人群里按上限一直发，约 40 分钟写满全站一天的行写入），只是把时间从几分钟拉长到来得及发现；IdP 里的用户被视为大体可信。

## 权限模型

- 权限判定只在 `ChatDO` 中进行，依据是 `members.role`。
- 群组人数上限为 **20 人**（`MAX_GROUP_MEMBERS`），邀请和加入时都在 `ChatDO` 中校验。
- 当前角色：`owner` / `member`（细粒度 `admin` 角色与权限位留待后续扩展）。
- **邀请链接**：`/join/{群组 ID 去掉 g: 前缀}.{令牌}`，令牌是 `ChatDO` 在 `info.invite` 里保存的 128 位随机数，按常量时间比较。群主重置即换一个令牌，所有旧链接随之失效。邀请码自带 chat_id，不需要全局表；令牌本身就是随机数，不必再做 HMAC。
- 被群主移除的人不能凭链接回来：`members.left_seq` 指向他离开的那条服务消息，是 `member_remove` 就拒绝，不需要额外的字段。

## 端到端加密

"秘密聊天"是一种独立的会话类型，只做一对一，双方的每台设备都在里面。决策与权衡见 [ADR-0010](../adr/0010-secret-chats-multi-device-mls.md)。

- **协议**：MLS（RFC 9420），库为 `ts-mls`（套件 1：X25519 + AES128GCM + Ed25519，**未经正式审计**），只在用到秘密聊天时加载。所有 MLS 运算都在同步 Worker 里做。每台设备是组里的一个叶子，凭证写明 `[user_id, device_id]`，只接受这两个人的凭证。
- **加入**：每台设备在自己的 `UserDO` 里放 4 个一次性 KeyPackage 与 1 个可重复使用的最后备用，用到不足一半时补齐。开始秘密聊天的设备把双方当时的所有设备一起加入；之后新设备上线、设备被移除、设备丢了本地状态，都由第一台在线的成员设备对照服务端的设备列表提交 Add / Remove，被加入的设备凭 Welcome 加入。领到的 KeyPackage 必须真是那台设备的（凭证与服务端说的一致）；签名不对等用不了的只剔除它自己，不妨碍其他设备加入与移除。
- **中断也能接着来**：提交与建组在发出之前连同新的 MLS 状态存进本地库（`kv`，同样包一层），确认丢了时据此认出自己的提交、直接进入新纪元，组里只剩自己时也不会锁死。本地数据丢了要整个换掉 KeyPackage 时先记一个标记，上传成功才清除，否则服务端会一直发放打不开的旧包。被重新加入后仍打不开 Welcome 时整个换一次；同一个会话最多请求 5 次重新加入，免得一直循环、耗掉行写入。
- **同时最多一个**：由双方私聊的 `ChatDO` 占一个槽位。占着槽位的秘密聊天一分钟后还没建成（创建中途失败），或已经删除而槽位没释放成功时，新的可以接管。
- **设备变化**没能通知到某个秘密聊天时，`UserDO` 记下来由 Alarm 重发：被移除的设备不会因为一次失败而留在组里。
- **消息**：每个纪元用 MLS exporter 导出一把 AES-256-GCM 密钥（标签 `web-chat secret message key`，上下文为 chat_id）。密文格式：版本 | 纪元 | 发送设备的叶子序号 | nonce | 密文 | Ed25519 签名（发送设备的叶子签名密钥）。附加数据与签名都覆盖绑定信息：会话、发送者与用途（新消息、编辑第几条、回应第几条），服务端不能把密文挪到别的会话、别的发送者名下或别的消息上；明文里带 `random_id`，服务端把同一条密文复制成两条时客户端认得出来。
- **服务端看不到的**：消息、编辑与回应的内容（回应的 emoji 也加密），媒体的内容、类型与文件名，对话摘要（客户端解开后显示）；推送正文固定为"New message"；草稿不同步；不抓链接预览；不能转发、置顶消息，不能通话。服务端知道的：谁和谁有秘密聊天、消息的时间与长度、媒体对象的个数与大小、双方的设备列表（设备变化写成服务消息）。
- **安全码**：组里所有设备的身份与签名公钥排序后取 SHA-512，换成 12 组 5 位数。双方核对一致，说明双方的设备都是对方以为的那些；服务端给的设备列表就靠它兜底（不做交叉签名）。设备变化时安全码随之变化，会话里出现一条服务消息。
- **本地保存**：KeyPackage 私钥、MLS 状态与各纪元的密钥，用存在 IndexedDB 里、不可导出的 AES-GCM 密钥加密后才写进本地库。**这一层只保护密钥材料**：消息解开后，正文像普通消息一样以明文存在本地库里（但不进本地全文搜索索引，秘密聊天也没有会话内搜索），媒体的密钥也在里面；拿到本地库文件的人读得到已经解开的聊天记录，在撤回之前还能取回并解开其中的媒体。服务端看不到内容这一点不受影响。
- **本地数据丢失**：退出登录、清除站点数据，或浏览器清掉 OPFS 都会丢掉密钥（客户端表结构升级是增量迁移，不会丢）。设备随后作为新设备被重新拉进来，丢失之前的历史无法再解开（显示为不可见）；双方所有设备同时丢失时只能删掉重开。
- **删除**对双方生效：服务端删掉消息、提交与加密的媒体，双方所有设备删掉对话与本地密钥。
- **媒体**：客户端用每个媒体一把的 AES-256-GCM 密钥加密后再上传，密钥与发送后的键放在加密的消息里，R2 里只有密文；申请上传时只给加密后的大小，服务端看不出类型与文件名。见 [05 § 秘密聊天的媒体](./05-media.md#秘密聊天的媒体)。
