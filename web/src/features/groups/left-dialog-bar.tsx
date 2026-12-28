import { useGroupDialog } from '@/features/chat/hooks'
import { fadeInOutMotion } from '@/lib/presence'
import { DeleteDialogButton } from './delete-dialog-button'

/** 只读对话的底栏：代替输入框 */
export function LeftDialogBar({ chatId }: { chatId: string }) {
  const dialog = useGroupDialog(chatId)
  return (
    <div ref={fadeInOutMotion} className="mx-auto w-full max-w-3xl px-3 pt-2 pb-3">
      <div className="flex min-h-12 items-center justify-between gap-3 rounded-4xl glass py-1.5 ps-4 pe-2">
        <span className="text-sm">You’re no longer a member of this group.</span>
        {dialog && <DeleteDialogButton chatId={chatId} title={dialog.title} />}
      </div>
    </div>
  )
}
