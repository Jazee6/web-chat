// 推送的投递：找出要推的设备、通知里的名字与角标，推给每台设备并清除失效的订阅。
// 推什么、怎么写由 notify.ts 决定，见 docs/architecture/04-realtime-and-fanout.md § Web Push
import type { Message, PushPayload, PushSubscriptionKeys } from 'shared/protocol'
import type { FanoutEvent } from '../chat-do'
import type { Sql } from '../sql'
import type { PushOptions } from './webpush'

/** 有推送订阅的设备；push 为订阅的 JSON */
export type PushDevice = { id: string; push: string }

/** 发一条推送，返回推送服务的 HTTP 状态（UserDO.sendPush，测试替换为假的实现） */
export type SendPush = (subscription: PushSubscriptionKeys, payload: PushPayload, options: PushOptions) => Promise<number>

/** 这批事件里推过来电通知的那个通话的记录；找到即清掉记下的来电（1 行） */
export function ringRecord(sql: Sql, events: FanoutEvent[], selfId: string): Message | null {
  const pushed = sql.one<{ value: string }>("SELECT value FROM meta WHERE key = 'ring_pushed'")?.value
  if (!pushed) return null
  for (const e of events) {
    const m = e.type === 'new_message' ? e.message : null
    if (m?.kind === 'service' && m.action.type === 'call' && m.action.call_id === pushed && m.sender_id !== selfId) {
      sql.run("DELETE FROM meta WHERE key = 'ring_pushed'")
      return m
    }
  }
  return null
}

/**
 * 一次 D1 batch() 同时查有效 session 与通知用到的用户名字（合并为 1 次 D1 往返，见 08-free-tier-budget.md）；
 * 没有订阅设备时直接返回空，不碰 D1。session 已失效的设备顺带清除订阅（每台 1 行）
 */
export async function fetchPushContext(
  sql: Sql,
  env: Env,
  selfId: string,
  userIds: string[],
  now: number,
): Promise<{ devices: PushDevice[]; names: Map<string, { id: string; name: string }> }> {
  const devices = sql.all<{ id: string; push: string }>('SELECT id, push FROM devices WHERE push IS NOT NULL AND revoked_at IS NULL')
  if (devices.length === 0) return { devices: [], names: new Map() }
  const unique = [...new Set(userIds)]
  const sessionStmt = env.DIRECTORY.prepare('SELECT id FROM session WHERE userId = ? AND expiresAt > ?').bind(
    selfId,
    new Date(now).toISOString(),
  )
  const usersStmt =
    unique.length > 0
      ? env.DIRECTORY.prepare(`SELECT id, name FROM "user" WHERE id IN (${unique.map(() => '?').join(', ')})`).bind(...unique)
      : null
  const results = await env.DIRECTORY.batch(usersStmt ? [sessionStmt, usersStmt] : [sessionStmt])
  const sessions = (results[0]?.results ?? []) as { id: string }[]
  const alive = new Set(sessions.map((s) => s.id))
  for (const d of devices) if (!alive.has(d.id)) sql.run('UPDATE devices SET push = NULL WHERE id = ?', d.id)
  const liveDevices = devices.filter((d) => alive.has(d.id))
  const users = (usersStmt ? (results[1]?.results ?? []) : []) as { id: string; name: string }[]
  const names = new Map(users.map((u) => [u.id, u]))
  if (unique.length > 0) {
    const aliases = sql.all<{ user_id: string; alias: string }>(
      `SELECT user_id, alias FROM relations WHERE contact = 1 AND alias IS NOT NULL AND user_id IN (${unique.map(() => '?').join(', ')})`,
      ...unique,
    )
    for (const a of aliases) names.set(a.user_id, { id: a.user_id, name: a.alias })
  }
  return { devices: liveDevices, names }
}

/**
 * 推给每台设备；推送服务报告订阅失效（404 / 410）时清除（1 行），其他错误（包括网络错误）只记录，下一条再试。
 * 每台设备各自处理：一台出错不影响其他设备的结果与清理
 */
export async function pushTo(sql: Sql, send: SendPush, devices: PushDevice[], payload: PushPayload, options: PushOptions) {
  await Promise.all(
    devices.map(async (device) => {
      let status: number
      try {
        status = await send(JSON.parse(device.push) as PushSubscriptionKeys, payload, options)
      } catch (e) {
        return console.error('push failed', { error: String(e) })
      }
      if (status >= 200 && status < 300) return
      if (status !== 404 && status !== 410) return console.error('push rejected', { status })
      // 推送期间设备可能已经换了新的订阅
      sql.run('UPDATE devices SET push = NULL WHERE id = ? AND push = ?', device.id, device.push)
    }),
  )
}

/** 角标：所有未静音对话（含只读对话）的未读数之和 */
export function unreadTotal(sql: Sql): number {
  return sql.one<{ n: number }>(
    "SELECT coalesce(sum(max(top_seq - last_read_seq, 0)), 0) AS n FROM dialogs WHERE status != 'deleted' AND muted_until <= ?",
    Date.now(),
  )!.n
}
