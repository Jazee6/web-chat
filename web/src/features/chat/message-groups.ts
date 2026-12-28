// 消息组：同一个人连续发出、中间没有别的东西隔开的几条消息，显示时紧挨在一起（见 CONTEXT.md）
type Groupable = {
  /** 发送者；服务消息、撤回占位等居中的提示为 null，不属于任何组 */
  sender: string | null
  /** 上方有时间标题、「未读消息」等隔开的东西 */
  divided: boolean
}

export type GroupEdges = {
  /** 组里的第一条：与上一组拉开距离，群组里标出名字 */
  first: boolean
  /** 组里的最后一条：带尾巴，群组里旁边是头像 */
  last: boolean
}

/** 每条消息在所属消息组里的位置，与 rows 一一对应 */
export function groupEdges(rows: Groupable[]): GroupEdges[] {
  const joined = (i: number) => {
    const row = rows[i]
    return i > 0 && row !== undefined && row.sender !== null && !row.divided && rows[i - 1]!.sender === row.sender
  }
  return rows.map((_, i) => ({ first: !joined(i), last: !joined(i + 1) }))
}
