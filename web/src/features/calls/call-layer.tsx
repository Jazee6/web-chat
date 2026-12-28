import { Suspense, lazy, useRef, type ReactNode } from 'react'
import { ChevronDownIcon, MicOffIcon, PhoneIcon, PhoneOffIcon, PictureInPicture2Icon } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { UserAvatar } from '@/components/user-avatar'
import { isMirrored } from '@/features/av/devices'
import { cn } from '@/lib/utils'
import { useCallStatus, usePeer } from './hooks'
import {
  acceptCall,
  flipCamera,
  hangUp,
  screenShareSupported,
  setMinimized,
  toggleCamera,
  toggleMic,
  toggleScreen,
  useCall,
  type CallView,
} from './session'
import { useGroupCall } from './group-session'
import { CameraControl, MicControl } from './device-controls'
import { morphCall, screenMotion } from './morph'
import { Backdrop, Chrome, ControlBar, FloatingWindow, HangUpButton, ScreenToggle } from './stage'
import { StreamAudio, StreamVideo, Tip } from './streams'
import { useAutoHide } from './use-auto-hide'

const GroupCallLayer = lazy(() => import('./group-call-screen').then((m) => ({ default: m.GroupCallLayer })))

/**
 * 通话层：挂在应用布局上，有通话时覆盖整个窗口；收起后只留对方的声音，头部显示通话条。
 * 对方的声音总在这里播放，与界面是否收起无关
 */
export function CallLayer() {
  const view = useCall()
  const inGroupCall = useGroupCall().phase !== 'idle'
  return (
    <>
      {view.remote && <StreamAudio stream={view.remote.audio} />}
      {view.phase !== 'idle' && <CallScreen view={view} />}
      {inGroupCall && (
        <Suspense>
          <GroupCallLayer />
        </Suspense>
      )}
    </>
  )
}

function CallScreen({ view }: { view: CallView }) {
  const person = usePeer(view.peerId)
  const status = useCallStatus(view)
  const mainVideo = useRef<HTMLVideoElement>(null)
  const name = person?.name ?? ''
  // 对方在共享屏幕时屏幕是主画面，摄像头缩到角落；否则摄像头是主画面
  const main = view.remote && view.peer.screen ? view.remote.screen : view.remote && view.peer.camera ? view.remote.camera : null
  const corner = view.remote && view.peer.screen && view.peer.camera ? view.remote.camera : null
  const live = view.phase === 'connecting' || view.phase === 'active'
  // 对方关了麦克风：像群组通话的名字标签一样标出来，免得以为是线路没声音
  const peerMuted =
    view.phase === 'active' && !view.peer.mic ? (
      <Badge variant="secondary">
        <MicOffIcon data-icon="inline-start" />
        Muted
      </Badge>
    ) : null

  const autoHide = useAutoHide(main !== null && !view.minimized)

  return (
    <div
      ref={view.minimized ? undefined : screenMotion}
      data-call-screen={view.minimized ? undefined : ''}
      className={cn(
        'dark fixed inset-0 z-50 bg-background bg-linear-to-b from-muted to-background text-foreground',
        view.minimized && 'hidden',
      )}
    >
      <Backdrop image={person?.image ?? null} />
      <div className="absolute inset-0 flex flex-col" {...autoHide.props}>
        {main ? (
          <>
            <StreamVideo ref={mainVideo} stream={main} className="absolute inset-0 size-full bg-transparent object-contain" />
            <Chrome
              hidden={autoHide.hidden}
              className="absolute inset-x-0 top-0 flex flex-col items-center gap-0.5 bg-linear-to-b from-black/60 to-transparent px-16 pt-3 pb-8 text-center"
            >
              <span className="max-w-full truncate font-medium">{name}</span>
              <span className="text-sm text-muted-foreground tabular-nums">{status}</span>
              {peerMuted}
            </Chrome>
          </>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-5 px-4 pb-24 text-center">
            <UserAvatar name={name} image={person?.image ?? null} size="2xl" />
            <div className="flex max-w-full flex-col items-center gap-1">
              <span className="max-w-full truncate text-3xl font-semibold tracking-tight">{name}</span>
              <span className="text-base text-muted-foreground tabular-nums">{status}</span>
            </div>
            {peerMuted}
          </div>
        )}
        {(corner || view.camera) && (
          <FloatingWindow>
            {corner && <StreamVideo stream={corner} className="w-full" />}
            {view.camera && <StreamVideo stream={view.camera} muted className={cn('w-full', isMirrored(view.camera) && '-scale-x-100')} />}
          </FloatingWindow>
        )}
        <Chrome hidden={autoHide.hidden} className="absolute top-3 left-3 flex gap-2">
          {live && (
            <Tip label="Minimize">
              <Button variant="glass" size="icon-lg" onClick={() => morphCall(() => setMinimized(true))}>
                <ChevronDownIcon />
              </Button>
            </Tip>
          )}
          {main && document.pictureInPictureEnabled && (
            <Tip label="Picture-in-picture">
              <Button variant="glass" size="icon-lg" onClick={() => void mainVideo.current?.requestPictureInPicture().catch(() => {})}>
                <PictureInPicture2Icon />
              </Button>
            </Tip>
          )}
        </Chrome>
        <Chrome
          hidden={autoHide.hidden}
          className="absolute inset-x-0 bottom-0 flex justify-center px-3 pb-[calc(1.5rem+env(safe-area-inset-bottom))]"
        >
          {view.phase === 'incoming' ? (
            <div className="flex w-full max-w-72 justify-between pb-6">
              <AnswerButton label="Decline">
                <Button variant="destructive-solid" size="icon-2xl" aria-label="Decline" onClick={() => void hangUp()}>
                  <PhoneOffIcon />
                </Button>
              </AnswerButton>
              <AnswerButton label="Accept">
                <Button size="icon-2xl" aria-label="Accept" onClick={() => void acceptCall(person?.contact !== true)}>
                  <PhoneIcon />
                </Button>
              </AnswerButton>
            </div>
          ) : view.phase === 'ended' ? null : (
            <ControlBar>
              <MicControl on={view.mic} onToggle={toggleMic} />
              <CameraControl on={view.camera !== null} disabled={!live} onToggle={() => void toggleCamera()} onFlip={flipCamera} />
              {screenShareSupported && <ScreenToggle on={view.screen !== null} disabled={!live} onToggle={() => void toggleScreen()} />}
              <HangUpButton label="End call" onClick={() => void hangUp()} />
            </ControlBar>
          )}
        </Chrome>
      </div>
    </div>
  )
}

/** 来电的大圆钮，下面写着是什么 */
function AnswerButton({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2">
      {children}
      <span aria-hidden className="text-sm">
        {label}
      </span>
    </div>
  )
}
