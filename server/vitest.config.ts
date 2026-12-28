import { readFile } from 'node:fs/promises'
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

const IDP = 'https://idp.invalid'

/** 假 IdP 的签名密钥：公钥由下面的 jwks 端点给出，私钥交给测试签发登出令牌 */
const idpKey = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify'])
const idpPublicJwk = { ...(await crypto.subtle.exportKey('jwk', idpKey.publicKey)), kid: 'test', alg: 'EdDSA', use: 'sig' }
// Node 导出的 alg 是 Ed25519，workerd 只认 EdDSA
const idpPrivateJwk = { ...(await crypto.subtle.exportKey('jwk', idpKey.privateKey)), alg: 'EdDSA' }

/** 授权码就是要签进 ID Token 的 claims（nonce、sub、sid），由测试直接构造 */
async function issueTokens(request: Request): Promise<Response> {
  const code = new URLSearchParams(await request.text()).get('code') ?? ''
  const now = Math.floor(Date.now() / 1000)
  const claims = {
    iss: IDP,
    aud: 'web-chat',
    iat: now,
    exp: now + 600,
    name: 'IdP user',
    email_verified: true,
    ...JSON.parse(code),
  }
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const input = `${encode({ alg: 'EdDSA', kid: 'test' })}.${encode(claims)}`
  const signature = await crypto.subtle.sign('Ed25519', idpKey.privateKey, Buffer.from(input))
  return Response.json({
    access_token: encode(claims),
    token_type: 'Bearer',
    expires_in: 600,
    id_token: `${input}.${Buffer.from(signature).toString('base64url')}`,
  })
}

/**
 * 测试不连真实的 IdP：better-auth 冷启动时会取 discovery 文档，地址解析不了就跳过这个登录方式，
 * workerd 还会报一条 internal error。出站请求先经过这里，IdP 的地址返回假的文档，其他照常发出
 */
async function outbound(request: Request): Promise<Response> {
  const url = new URL(request.url)
  if (url.origin !== IDP) return fetch(request)
  if (url.pathname === '/.well-known/openid-configuration') {
    return Response.json({
      issuer: IDP,
      authorization_endpoint: `${IDP}/authorize`,
      token_endpoint: `${IDP}/token`,
      userinfo_endpoint: `${IDP}/userinfo`,
      end_session_endpoint: `${IDP}/logout`,
      jwks_uri: `${IDP}/jwks`,
      id_token_signing_alg_values_supported: ['EdDSA'],
    })
  }
  if (url.pathname === '/token') return issueTokens(request)
  if (url.pathname === '/userinfo') {
    const token = request.headers.get('Authorization')?.slice('Bearer '.length) ?? ''
    return Response.json(JSON.parse(Buffer.from(token, 'base64url').toString()))
  }
  if (url.pathname === '/jwks') return Response.json({ keys: [idpPublicJwk] })
  return new Response('not found', { status: 404 })
}

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: '../wrangler.jsonc' },
      miniflare: {
        outboundService: outbound,
        bindings: {
          // 测试里的 Origin 固定为本地开发地址，不随 wrangler.jsonc 的部署配置变化
          BETTER_AUTH_URL: 'http://localhost:5173',
          // 测试不连真实的 IdP
          OAUTH_DISCOVERY_URL: `${IDP}/.well-known/openid-configuration`,
          OAUTH_CLIENT_ID: 'web-chat',
          TEST_IDP_PRIVATE_JWK: idpPrivateJwk,
          TEST_STATIC_HEADERS: await readFile('../web/public/_headers', 'utf8'),
          TEST_MIGRATIONS: await readD1Migrations('./migrations'),
          BETTER_AUTH_SECRET: 'test-secret-test-secret-test-secret',
          OAUTH_CLIENT_SECRET: 'test',
          // 测试不连真实的 R2：只校验签发的地址，删除作用于本地模拟的桶
          R2_ACCOUNT_ID: 'test-account',
          MEDIA_ORIGIN: 'https://media.invalid',
          R2_ACCESS_KEY_ID: 'test-access-key',
          R2_SECRET_ACCESS_KEY: 'test-secret-key',
          MEDIA_KEY_PREFIX: 'test/',
          // 测试不连真实的 TURN：只给 STUN
          TURN_KEY_ID: '',
          TURN_KEY_API_TOKEN: '',
          SFU_KEY_ID: '',
          SFU_KEY_API_TOKEN: '',
        },
      },
    })),
  ],
  test: {
    setupFiles: ['./test/apply-migrations.ts'],
  },
})
