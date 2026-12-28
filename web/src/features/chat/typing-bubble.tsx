import { MicIcon } from 'lucide-react'

import { AvatarGroup } from '@/components/ui/avatar'
import { Bubble, BubbleContent } from '@/components/ui/bubble'
import { Message, MessageAvatar, MessageContent } from '@/components/ui/message'
import { UserAvatar } from '@/components/user-avatar'
import type { UserInfo } from '@/hooks/use-users'
import { typingText } from '@/lib/typing-text'
import type { Typist } from '@/sync/transient'

/** 旁边最多显示几个头像 */
const MAX_AVATARS = 3

/** 正在输入：消息列表末尾的三点气泡，都在录音时前面加一个麦克风。群组里旁边是正在输入的人的头像 */
export function TypingBubble({ typists, users, isGroup }: { typists: Typist[]; users: Map<string, UserInfo>; isGroup: boolean }) {
  const recording = typists.every((t) => t.action === 'recording')
  return (
    // 在 role=log 里：不要每次有人打字都读一遍，移到这里时再读
    <Message aria-live="off">
      {isGroup && (
        <MessageAvatar>
          <AvatarGroup>
            {typists.slice(0, MAX_AVATARS).map((t) => {
              const user = users.get(t.user_id)
              return <UserAvatar key={t.user_id} name={user?.name ?? null} image={user?.image ?? null} />
            })}
          </AvatarGroup>
        </MessageAvatar>
      )}
      <MessageContent>
        <Bubble variant="received" tail>
          <BubbleContent className="flex items-center gap-1.5 text-muted-foreground">
            <span className="sr-only">{typingText(typists, isGroup ? users : null)}</span>
            {recording && <MicIcon className="size-4" />}
            {/* 与一行文字同高 */}
            <span aria-hidden className="flex h-[1lh] items-center gap-1">
              {[0, 1, 2].map((i) => (
                <span
                  key={i}
                  className="size-2 animate-typing rounded-full bg-current motion-reduce:animate-none"
                  style={{ animationDelay: `${i * 200}ms` }}
                />
              ))}
            </span>
          </BubbleContent>
        </Bubble>
      </MessageContent>
    </Message>
  )
}
