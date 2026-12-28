// 把会话事件扇出给成员的 UserDO：合并投递，失败的存进重试队列，由 ChatDO 的 Alarm 重试。
// 见 docs/architecture/04-realtime-and-fanout.md § 扇出
import {
  FANOUT_CONCURRENCY,
  OUTBOX_BATCH,
  OUTBOX_TTL_MS,
  retryDelay,
  type FanoutEvent,
  type OutboxRow,
  type RetryRow,
} from './chat-helpers'
import { pool } from './result'
import type { Sql } from './sql'

export class Fanout {
  /** 待扇出的事件，按目标用户合并 */
  private pending = new Map<string, FanoutEvent[]>()
  private flushing: Promise<void> | null = null

  constructor(
    private readonly ctx: Pick<DurableObjectState, 'waitUntil'>,
    private readonly sql: Sql,
    /** 日志里用 */
    private readonly chatId: () => string | null,
    /** 送达一个用户的 UserDO，失败时抛错；测试替换为假的实现 */
    public deliver: (userId: string, events: FanoutEvent[]) => Promise<void>,
    private readonly armAlarm: (at: number) => Promise<void>,
  ) {}

  /**
   * 不阻塞发送者：扇出在 waitUntil 中进行，期间新到的事件合并进下一轮。
   * 推迟到微任务再开始，同一个请求里先后入队的事件（置顶时的改写与服务消息）合并成一次投递
   */
  send(userIds: Iterable<string>, event: FanoutEvent) {
    for (const userId of userIds) {
      const queued = this.pending.get(userId)
      if (queued) queued.push(event)
      else this.pending.set(userId, [event])
    }
    this.schedule()
  }

  private schedule() {
    if (this.flushing || this.pending.size === 0) return
    this.flushing = Promise.resolve()
      .then(() => this.flush())
      .finally(() => {
        this.flushing = null
        this.schedule()
      })
    this.ctx.waitUntil(this.flushing)
  }

  /**
   * 同一用户的事件必须按 pts 顺序送达（UserDO 跳过 pts 不大于 chat_pts 的新消息）：
   * 重试队列里还有他的事件时，新事件排到队尾一起重试，不直接投递
   */
  private async flush() {
    while (this.pending.size > 0) {
      const batch = [...this.pending]
      this.pending.clear()
      const backlog = new Set(this.sql.all<{ user_id: string }>('SELECT user_id FROM fanout_retry').map((r) => r.user_id))
      await pool(batch, FANOUT_CONCURRENCY, async ([userId, events]) => {
        if (backlog.has(userId)) return this.queue(userId, events)
        try {
          await this.deliver(userId, events)
        } catch (e) {
          console.error('fanout failed', { chat_id: this.chatId(), user_id: userId, error: String(e) })
          await this.queue(userId, events)
        }
      })
    }
  }

  /**
   * 仅在扇出失败（或前面还有该用户没送达的事件）时写入重试队列，正常路径不产生这两张表的写入。
   * 新事件到来时把该用户的重试提前到最短的间隔，免得对方已经恢复、新消息还要等退避了很久的那次重试
   * （再失败就按次数退避回去）。每次 2 行写入，与积压多少无关
   */
  async queue(userId: string, events: FanoutEvent[]) {
    const now = Date.now()
    const nextAt = now + retryDelay(0)
    this.sql.run('INSERT INTO fanout_outbox (user_id, events, created_at) VALUES (?, ?, ?)', userId, JSON.stringify(events), now)
    this.sql.run(
      `INSERT INTO fanout_retry (user_id, attempts, next_at) VALUES (?, 1, ?)
       ON CONFLICT (user_id) DO UPDATE SET next_at = min(next_at, excluded.next_at)`,
      userId,
      nextAt,
    )
    await this.armAlarm(nextAt)
  }

  /** 最早的一次重试该在什么时候；队列为空时为 null */
  nextRetryAt(): number | null {
    return this.sql.one<{ at: number | null }>('SELECT min(next_at) AS at FROM fanout_retry')?.at ?? null
  }

  /**
   * 重试扇出：过期的事件丢弃；到期的用户，按入队顺序把他所有的事件分批合并投递。
   * 全部送达后删掉他的重试行（投递期间又排进来的留到下一轮）；失败时停下，退避只写他的重试行
   */
  async retry(now: number) {
    const expired = this.sql.all<{ user_id: string; n: number; first: number; last: number }>(
      'SELECT user_id, count(*) AS n, min(id) AS first, max(id) AS last FROM fanout_outbox WHERE created_at <= ? GROUP BY user_id',
      now - OUTBOX_TTL_MS,
    )
    if (expired.length > 0) {
      // 不记事件内容（消息明文）
      for (const e of expired) console.error('fanout dropped', { chat_id: this.chatId(), ...e })
      this.sql.run('DELETE FROM fanout_outbox WHERE created_at <= ?', now - OUTBOX_TTL_MS)
      this.sql.run('DELETE FROM fanout_retry WHERE user_id NOT IN (SELECT user_id FROM fanout_outbox)')
    }
    const due = this.sql.all<RetryRow>('SELECT * FROM fanout_retry WHERE next_at <= ?', now)
    await pool(due, FANOUT_CONCURRENCY, async ({ user_id: userId, attempts }) => {
      const queued = this.sql.all<OutboxRow>('SELECT * FROM fanout_outbox WHERE user_id = ? ORDER BY id', userId)
      for (let i = 0; i < queued.length; i += OUTBOX_BATCH) {
        const chunk = queued.slice(i, i + OUTBOX_BATCH)
        try {
          await this.deliver(
            userId,
            chunk.flatMap((r) => JSON.parse(r.events) as FanoutEvent[]),
          )
        } catch (e) {
          console.error('fanout retry failed', { chat_id: this.chatId(), user_id: userId, attempts, error: String(e) })
          this.sql.run(
            'UPDATE fanout_retry SET attempts = ?, next_at = ? WHERE user_id = ?',
            attempts + 1,
            Date.now() + retryDelay(attempts),
            userId,
          )
          return
        }
        this.sql.run('DELETE FROM fanout_outbox WHERE user_id = ? AND id <= ?', userId, chunk.at(-1)!.id)
      }
      this.sql.run(
        'DELETE FROM fanout_retry WHERE user_id = ? AND NOT EXISTS (SELECT 1 FROM fanout_outbox WHERE user_id = ?)',
        userId,
        userId,
      )
    })
  }
}
