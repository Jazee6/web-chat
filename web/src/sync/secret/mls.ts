// 秘密聊天的 MLS 运算：KeyPackage、建组、Welcome、提交、纪元密钥与签名。只在同步 Worker 里按需加载（ts-mls 约 120 KB）。
// MLS 只管成员与换密钥，消息用每个纪元导出的密钥加密，见 docs/adr/0010-secret-chats-multi-device-mls.md
import {
  acceptAll,
  clientStateDecoder,
  clientStateEncoder,
  createCommit,
  createGroup,
  decode,
  decodeClientStateV1,
  defaultCredentialTypes,
  defaultKeyPackageEqualityConfig,
  defaultKeyRetentionConfig,
  defaultPaddingConfig,
  defaultProposalTypes,
  encode,
  generateKeyPackage,
  getCiphersuiteImpl,
  isDefaultCredential,
  joinGroup,
  mlsExporter,
  mlsMessageDecoder,
  mlsMessageEncoder,
  nodeTypes,
  processMessage,
  protocolVersions,
  wireformats,
  type CiphersuiteImpl,
  type ClientConfig,
  type ClientState,
  type Credential,
  type KeyPackage,
  type Lifetime,
  type MlsContext,
  type PrivateKeyPackage,
  type Proposal,
} from 'ts-mls'
import { fromBase64, toBase64 } from '../../lib/base64'
import type { Leaf } from './format'

const SUITE = 'MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519'
/** 消息密钥的 exporter 标签 */
const EXPORTER_LABEL = 'web-chat secret message key'

let suite: Promise<CiphersuiteImpl> | null = null
const cs = () => (suite ??= getCiphersuiteImpl(SUITE))

const enc = new TextEncoder()
const dec = new TextDecoder()

/** 凭证里的身份：[user_id, device_id] 的 JSON */
const identityOf = (userId: string, deviceId: string) => enc.encode(JSON.stringify([userId, deviceId]))

function parseIdentity(bytes: Uint8Array): [string, string] | null {
  try {
    const v = JSON.parse(dec.decode(bytes)) as unknown
    return Array.isArray(v) && v.length === 2 && typeof v[0] === 'string' && typeof v[1] === 'string' ? [v[0], v[1]] : null
  } catch {
    return null
  }
}

/** KeyPackage 永不过期：最后备用的那个会一直留在服务端，直到设备下次上线（ts-mls 的默认值是半个月） */
const LIFETIME: Lifetime = { notBefore: 0n, notAfter: 9223372036854775807n }

const CLIENT_CONFIG: ClientConfig = {
  keyRetentionConfig: defaultKeyRetentionConfig,
  // 与 LIFETIME 一致：默认的上限是 4 个月，会拒绝已经上传的 KeyPackage
  lifetimeConfig: { maximumTotalLifetime: LIFETIME.notAfter, validateLifetimeOnReceive: false },
  keyPackageEqualityConfig: defaultKeyPackageEqualityConfig,
  paddingConfig: defaultPaddingConfig,
}

const credentialOf = (userId: string, deviceId: string): Credential => ({
  credentialType: defaultCredentialTypes.basic,
  identity: identityOf(userId, deviceId),
})

function credentialIdentity(credential: Credential): [string, string] | null {
  return isDefaultCredential(credential) && credential.credentialType === defaultCredentialTypes.basic
    ? parseIdentity(credential.identity)
    : null
}

/** 这个组的上下文：凭证必须是 [user_id, device_id]，并且 user_id 是会话双方之一 */
async function contextFor(pair: readonly string[]): Promise<MlsContext> {
  return {
    cipherSuite: await cs(),
    clientConfig: CLIENT_CONFIG,
    authService: {
      batchSize: 32,
      async validateCredentialBatch(batches) {
        const valid = batches.flat().every(({ credential }) => {
          const id = credentialIdentity(credential)
          return id !== null && pair.includes(id[0])
        })
        return valid ? { kind: 'ok' } : { kind: 'error', error: 'unknown credential' }
      },
    },
  }
}

/** 一个 KeyPackage：data 为上传给服务端的 base64，secret 为本地保存的私钥与公开部分（还要再包一层才落库） */
export async function newKeyPackage(userId: string, deviceId: string): Promise<{ data: string; secret: Uint8Array }> {
  const kp = await generateKeyPackage({ credential: credentialOf(userId, deviceId), lifetime: LIFETIME, cipherSuite: await cs() })
  const wire = encode(mlsMessageEncoder, {
    keyPackage: kp.publicPackage,
    wireformat: wireformats.mls_key_package,
    version: protocolVersions.mls10,
  })
  const { initPrivateKey, hpkePrivateKey, signaturePrivateKey } = kp.privatePackage
  const secret = enc.encode(
    JSON.stringify({
      wire: toBase64(wire),
      init: toBase64(initPrivateKey),
      hpke: toBase64(hpkePrivateKey),
      sig: toBase64(signaturePrivateKey),
    }),
  )
  return { data: toBase64(wire), secret }
}

function decodeKeyPackage(data: string): KeyPackage {
  const msg = decode(mlsMessageDecoder, fromBase64(data))
  if (msg?.wireformat !== wireformats.mls_key_package) throw new Error('not a key package')
  return msg.keyPackage
}

function openSecret(secret: Uint8Array): { publicPackage: KeyPackage; privatePackage: PrivateKeyPackage } {
  const v = JSON.parse(dec.decode(secret)) as { wire: string; init: string; hpke: string; sig: string }
  return {
    publicPackage: decodeKeyPackage(v.wire),
    privatePackage: { initPrivateKey: fromBase64(v.init), hpkePrivateKey: fromBase64(v.hpke), signaturePrivateKey: fromBase64(v.sig) },
  }
}

/** KeyPackage 里的身份，领到时核对它确实是要加入的那台设备 */
export function keyPackageIdentity(data: string): [string, string] | null {
  return credentialIdentity(decodeKeyPackage(data).leafNode.credential)
}

/**
 * 保存的状态的第一个字节：ts-mls 2.x 的格式。1.x 保存的没有这个字节，以 MLS 协议版本（uint16，值为 1）开头，第一个字节总是 0。
 * 读到 1.x 的就地转换，下次进入新纪元时按新格式保存
 */
const STATE_V2 = 2

export function encodeState(state: ClientState): Uint8Array {
  const body = encode(clientStateEncoder, state)
  const out = new Uint8Array(body.length + 1)
  out[0] = STATE_V2
  out.set(body, 1)
  return out
}

export async function decodeState(bytes: Uint8Array): Promise<ClientState> {
  if (bytes[0] !== STATE_V2) return decodeClientStateV1({ encodedState: bytes, cipherSuite: await cs() })
  const state = decode(clientStateDecoder, bytes.subarray(1))
  if (!state) throw new Error('bad group state')
  return state
}

export const epochOf = (state: ClientState) => Number(state.groupContext.epoch)

/** 组里的设备：叶子序号、身份与签名公钥 */
export function leavesOf(state: ClientState): Leaf[] {
  const leaves: Leaf[] = []
  state.ratchetTree.forEach((node, i) => {
    if (node?.nodeType !== nodeTypes.leaf) return
    const id = credentialIdentity(node.leaf.credential)
    if (id) leaves.push({ index: i / 2, user_id: id[0], device_id: id[1], sig: toBase64(node.leaf.signaturePublicKey) })
  })
  return leaves
}

/** 这个纪元的消息密钥（32 字节，AES-256-GCM） */
export async function epochKey(state: ClientState, chatId: string): Promise<Uint8Array> {
  return mlsExporter(state.keySchedule.exporterSecret, EXPORTER_LABEL, enc.encode(chatId), 32, await cs())
}

const addProposal = (data: string): Proposal => ({
  proposalType: defaultProposalTypes.add,
  add: { keyPackage: decodeKeyPackage(data) },
})

/** 发起者建组：纪元 0，只有本设备；随后用 commit 把其他设备一起加入，进入纪元 1 */
export async function newGroup(chatId: string, pair: readonly string[], userId: string, deviceId: string): Promise<ClientState> {
  const context = await contextFor(pair)
  const own = await generateKeyPackage({ credential: credentialOf(userId, deviceId), lifetime: LIFETIME, cipherSuite: context.cipherSuite })
  return createGroup({
    context,
    groupId: enc.encode(chatId),
    keyPackage: own.publicPackage,
    privateKeyPackage: own.privatePackage,
  })
}

/** 凭 Welcome 加入；本地的 KeyPackage 里哪一个对得上不知道，挨个试，返回用上的那个的序号 */
export async function join(
  welcome: string,
  secrets: Uint8Array[],
  pair: readonly string[],
): Promise<{ state: ClientState; used: number } | null> {
  const msg = decode(mlsMessageDecoder, fromBase64(welcome))
  if (msg?.wireformat !== wireformats.mls_welcome) throw new Error('not a welcome')
  const context = await contextFor(pair)
  for (const [i, secret] of secrets.entries()) {
    const { publicPackage, privatePackage } = openSecret(secret)
    try {
      const state = await joinGroup({ context, welcome: msg.welcome, keyPackage: publicPackage, privateKeys: privatePackage })
      return { state, used: i }
    } catch {
      // 不是这个 KeyPackage
    }
  }
  return null
}

/** 提交：加入 keyPackages 里的设备、移除 removes 里的叶子 */
export async function commit(
  state: ClientState,
  pair: readonly string[],
  keyPackages: string[],
  removes: number[],
): Promise<{ state: ClientState; commit: string; welcome?: string }> {
  const proposals: Proposal[] = [
    ...removes.map((leaf): Proposal => ({ proposalType: defaultProposalTypes.remove, remove: { removed: leaf } })),
    ...keyPackages.map(addProposal),
  ]
  const res = await createCommit({ context: await contextFor(pair), state, extraProposals: proposals, ratchetTreeExtension: true })
  return {
    state: res.newState,
    commit: toBase64(encode(mlsMessageEncoder, res.commit)),
    ...(res.welcome ? { welcome: toBase64(encode(mlsMessageEncoder, res.welcome)) } : {}),
  }
}

/** 每个 KeyPackage 能不能单独加入这个组：签名不对、不支持这个套件的会让整个提交失败，要先剔除 */
export function usable(state: ClientState, pair: readonly string[], keyPackages: string[], removes: number[]): Promise<boolean[]> {
  return Promise.all(
    keyPackages.map((data) =>
      commit(state, pair, [data], removes).then(
        () => true,
        () => false,
      ),
    ),
  )
}

/** 处理别人的提交，返回新纪元的状态 */
export async function apply(state: ClientState, pair: readonly string[], data: string): Promise<ClientState> {
  const msg = decode(mlsMessageDecoder, fromBase64(data))
  if (msg?.wireformat !== wireformats.mls_private_message && msg?.wireformat !== wireformats.mls_public_message)
    throw new Error('not a commit')
  const res = await processMessage({ context: await contextFor(pair), state, message: msg, callback: acceptAll })
  if (res.kind !== 'newState') throw new Error('not a commit')
  return res.newState
}

/** 本设备的叶子序号 */
export const ownLeaf = (state: ClientState) => state.privatePath.leafIndex

export async function sign(state: ClientState, message: Uint8Array): Promise<Uint8Array> {
  return (await cs()).signature.sign(state.signaturePrivateKey, message)
}

export async function verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): Promise<boolean> {
  return (await cs()).signature.verify(publicKey, message, signature)
}
