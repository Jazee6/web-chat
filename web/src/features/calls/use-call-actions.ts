// 呼叫按钮的状态与动作：会话标题栏与资料页、群组信息共用
import type { Person } from '@/features/contacts/queries'
import { useConnectionStatus } from '@/sync/client'
import { useGroupCallOf } from './group-known'
import { inGroupCall, joinGroupCall, setGroupMinimized, useGroupCall } from './group-session'
import { morphCall } from './morph'
import { startCall, useCall } from './session'

/** 能不能发起或加入：在线，并且本标签页不在别的通话里 */
export function useCanCall() {
  const online = useConnectionStatus() === 'online'
  const call = useCall()
  const group = useGroupCall()
  return online && (call.phase === 'idle' || call.phase === 'ended') && group.phase === 'idle'
}

/** 呼叫一个人：总是以语音开始，通话中再开摄像头。对方不是我的联系人时只走中继 */
export function useCallAction(chatId: string, peerId: string, person: Person | undefined) {
  const canCall = useCanCall()
  return {
    disabled: !canCall || person === undefined,
    onClick: () => void startCall(chatId, peerId, person?.contact !== true),
  }
}

/** 群组通话：没有通话时发起（开着麦克风），有时加入（静音），自己已在里面时回到通话界面 */
export function useGroupCallAction(chatId: string) {
  const call = useGroupCallOf(chatId)
  const canCall = useCanCall()
  const group = useGroupCall()
  const here = inGroupCall(chatId) && group.phase === 'active'
  return {
    label: here ? 'Open call' : call ? 'Join call' : 'Start call',
    disabled: !here && !canCall,
    onClick: () => (here ? morphCall(() => setGroupMinimized(false)) : void joinGroupCall(chatId)),
  }
}
