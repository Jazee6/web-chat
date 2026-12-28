// 各群组里进行中的通话：同步 Worker 告知的快照，会话的横条与加入按钮用，与本标签页在不在通话里无关
import { useEffect, useSyncExternalStore } from 'react'
import type { GroupCall } from 'shared/protocol'

import { call as op } from '@/sync/client'

/** 横条的高度（h-12），会话的消息列表据此让出位置 */
export const GROUP_CALL_BANNER_HEIGHT = 48

const known = new Map<string, GroupCall | null>()
const listeners = new Set<() => void>()

function notify() {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function setKnown(chatId: string, call: GroupCall | null) {
  known.set(chatId, call)
  notify()
}

export function knownGroupCall(chatId: string): GroupCall | null {
  return known.get(chatId) ?? null
}

/** Leader 换新后清空并重查，免得残留已结束的通话横条 */
export function refreshKnown() {
  if (known.size === 0) return
  const chatIds = [...known.keys()]
  known.clear()
  notify()
  for (const chatId of chatIds) {
    op('groupCallOf', { chatId })
      .then(({ call }) => setKnown(chatId, call))
      .catch(() => {})
  }
}

/** 群组里进行中的通话（横条用）：先问同步 Worker 记得的，之后跟着事件更新 */
export function useGroupCallOf(chatId: string): GroupCall | null {
  useEffect(() => {
    if (known.has(chatId)) return
    op('groupCallOf', { chatId })
      .then(({ call }) => {
        if (!known.has(chatId)) setKnown(chatId, call)
      })
      .catch(() => {})
  }, [chatId])
  return useSyncExternalStore(subscribe, () => knownGroupCall(chatId))
}
