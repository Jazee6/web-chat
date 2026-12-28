// 会话页浮在消息上方的各条的高度：消息列表据此让出位置，定位与已读判定也按它们算
/** 标题栏（h-18） */
export const HEADER_HEIGHT = 72
/** 群组通话的横条：h-12 加下方的间距 */
export const GROUP_CALL_BANNER_HEIGHT = 56
/** 置顶条：h-13 加下方的间距 */
export const PINNED_BAR_HEIGHT = 60
/** 底部输入栏（或代替它的底栏）的高度，随内容变化，由 ChatLayout 量出后写在页面根元素上 */
export const FOOTER_HEIGHT_VAR = '--chat-footer'
