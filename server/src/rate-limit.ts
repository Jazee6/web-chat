/**
 * 内存令牌桶限流器：不落库、不设定时器（DO 内禁止 setTimeout/setInterval，见 08-free-tier-budget.md）。
 * 用于 UserDO / ChatDO 的按操作限流，以及 Worker isolate 内 HTTP 高成本接口的突发限流。
 */
export class RateLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>()

  constructor(private readonly maxEntries = 2000) {}

  /** 扣减 cost 个令牌；不足返回 false，不修改余额 */
  take(key: string, capacity: number, refillPerSec: number, cost = 1, now = Date.now()): boolean {
    const prev = this.buckets.get(key)
    const tokens = prev ? Math.min(capacity, prev.tokens + ((now - prev.at) / 1000) * refillPerSec) : capacity
    if (tokens < cost) {
      if (prev) this.buckets.set(key, { tokens, at: now })
      return false
    }
    if (!prev && this.buckets.size >= this.maxEntries) this.evict(now)
    this.buckets.set(key, { tokens: tokens - cost, at: now })
    return true
  }

  clear() {
    this.buckets.clear()
  }

  /** 清理超过 60 秒无活动的桶，不足时按插入顺序淘汰最旧的一批 */
  private evict(now: number) {
    for (const [k, b] of this.buckets) {
      if (now - b.at > 60_000) this.buckets.delete(k)
    }
    while (this.buckets.size >= this.maxEntries) {
      const oldest = this.buckets.keys().next().value
      if (oldest === undefined) break
      this.buckets.delete(oldest)
    }
  }
}

/** 每个桶的容量与每秒恢复的令牌数 */
export type Limit = { capacity: number; refill: number }

/** 写消息（含编辑、回应、置顶）：离线攒下的能一口气发出，之后限到人手发得出的速度，免得一个人写满全站的免费额度 */
export const WRITE_LIMIT: Limit = { capacity: 60, refill: 2 }
/** 每次都要写所有成员的低频操作（群资料与成员、发起或加入通话）：容量够群主一口气移除 19 人 */
export const RARE_LIMIT: Limit = { capacity: 20, refill: 10 / 60 }
/** 按邮箱找人、凭链接入群：防枚举 */
export const LOOKUP_LIMIT: Limit = { capacity: 20, refill: 1 }

/** Worker isolate 级限流器：零 DO 请求、零写入，用于 /api/media/upload 与 /api/link-preview */
export const isolateLimiter = new RateLimiter(4000)
