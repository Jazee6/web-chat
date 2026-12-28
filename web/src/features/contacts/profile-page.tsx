import { useState } from 'react'
import { useForm } from '@tanstack/react-form'
import { Link, useCanGoBack, useRouter } from '@tanstack/react-router'
import { BanIcon, ChevronLeftIcon, MessageCircleIcon, PencilIcon, PhoneIcon, UserMinusIcon, UserPlusIcon, UserXIcon } from 'lucide-react'
import { MAX_ALIAS_LENGTH, privateChatId } from 'shared/protocol'
import * as v from 'valibot'

import { InfoAction, InfoActions, InfoHero, InfoRow } from '@/components/info-list'
import { InfoPage } from '@/components/info-page'
import { ResponsiveDialog, type DialogFooterComponent } from '@/components/responsive-dialog'
import { SkeletonText } from '@/components/skeleton-text'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ItemGroup } from '@/components/ui/item'
import { Skeleton } from '@/components/ui/skeleton'
import { Spinner } from '@/components/ui/spinner'
import { toast } from '@/components/ui/toast'
import { useMe } from '@/features/auth/me'
import { useCallAction } from '@/features/calls/use-call-actions'
import { useViewChat } from '@/features/chat/hooks'
import { MuteAction } from '@/features/dialogs/mute-action'
import { opErrorMessage } from '@/features/groups/errors'
import { useDocumentTitle } from '@/hooks/use-document-title'
import { formatPresence } from '@/lib/format'
import { call } from '@/sync/client'
import { usePresence } from '@/sync/transient'
import { usePerson, useUserLookup, type Person } from './queries'
import { SecretChatAction } from '@/features/secret/start-secret-chat'

/** 资料页：另一个用户的名字、备注名与在线状态，以及对他的操作 */
export function ProfilePage({ userId }: { userId: string }) {
  const me = useMe()
  const valid = userId !== me.id
  const chatId = privateChatId(me.id, userId)
  // 像打开私聊一样登记查看：据此拉取他的资料并观察在线状态
  useViewChat(chatId, valid)
  const person = usePerson(userId)
  const lookup = useUserLookup(userId, valid && person !== undefined && person.name === null)
  useDocumentTitle(valid ? person?.name : null)

  return (
    <InfoPage title="Profile" back={<BackButton chatId={chatId} />}>
      {!valid ? (
        <ProfileEmpty title="That’s you" description="Your own profile comes from your sign-in provider." />
      ) : person !== undefined && person.name !== null ? (
        <Profile userId={userId} chatId={chatId} person={person} />
      ) : lookup === 'missing' ? (
        <ProfileEmpty title="User not found" description="This account doesn’t exist or was deleted." />
      ) : lookup === 'failed' ? (
        <ProfileEmpty title="Couldn’t load this profile" description="Try again in a moment." />
      ) : (
        <ProfileSkeleton />
      )}
    </InfoPage>
  )
}

/** 与 Profile 的布局一致。本地还没有这个人时才显示，所以按非联系人的操作（加为联系人、拉黑） */
function ProfileSkeleton() {
  return (
    <>
      <div className="flex flex-col items-center gap-3">
        <Skeleton variant="avatar" className="size-24" />
        <div className="flex w-full flex-col items-center gap-0.5">
          <SkeletonText className="w-40 text-2xl" />
          <SkeletonText className="w-28 text-sm" />
        </div>
      </div>
      <div className="flex flex-col items-center gap-1.5">
        <Skeleton variant="avatar" className="size-12" />
        <SkeletonText className="w-14 text-xs" />
      </div>
      <Skeleton className="h-13 rounded-3xl md:h-11" />
    </>
  )
}

function ProfileEmpty({ title, description }: { title: string; description: string }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <UserXIcon />
        </EmptyMedia>
        <EmptyTitle role="heading" aria-level={2}>
          {title}
        </EmptyTitle>
        <EmptyDescription>{description}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" nativeButton={false} render={<Link to="/" />}>
          Back to chats
        </Button>
      </EmptyContent>
    </Empty>
  )
}

/** 从哪里来回哪里去；直接打开的回到与他的私聊 */
function BackButton({ chatId }: { chatId: string }) {
  const router = useRouter()
  const canGoBack = useCanGoBack()
  if (canGoBack) {
    return (
      <Button variant="glass" size="icon-lg" aria-label="Back" onClick={() => router.history.back()}>
        <ChevronLeftIcon className="size-5" />
      </Button>
    )
  }
  return (
    <Button
      variant="glass"
      size="icon-lg"
      aria-label="Back to chat"
      nativeButton={false}
      render={<Link to="/c/$chatId" params={{ chatId }} />}
    >
      <ChevronLeftIcon className="size-5" />
    </Button>
  )
}

function Profile({ userId, chatId, person }: { userId: string; chatId: string; person: Person }) {
  const presence = usePresence(userId)
  const callAction = useCallAction(chatId, userId, person)
  const [editing, setEditing] = useState(false)
  const aliased = person.alias !== null && person.alias !== person.own_name
  const name = person.name ?? ''

  return (
    <>
      <InfoHero
        name={person.name}
        image={person.image}
        online={presence?.status === 'online'}
        badge={person.blocked && <Badge variant="secondary">Blocked</Badge>}
      >
        {aliased && <span>{person.own_name}</span>}
        {presence && <span>{formatPresence(presence)}</span>}
      </InfoHero>

      <InfoActions>
        {person.contact ? (
          <>
            <InfoAction label="Message" nativeButton={false} render={<Link to="/c/$chatId" params={{ chatId }} />}>
              <MessageCircleIcon />
            </InfoAction>
            {!person.blocked && (
              <InfoAction label="Call" {...callAction}>
                <PhoneIcon />
              </InfoAction>
            )}
            <MuteAction chatId={chatId} />
            {!person.blocked && <SecretChatAction userId={userId} />}
          </>
        ) : (
          <InfoAction label="Add contact" onClick={() => setEditing(true)}>
            <UserPlusIcon />
          </InfoAction>
        )}
      </InfoActions>

      {person.contact && (
        <ItemGroup variant="inset">
          <InfoRow icon={<PencilIcon />} onClick={() => setEditing(true)}>
            Edit name
          </InfoRow>
        </ItemGroup>
      )}
      <ItemGroup variant="inset">
        {person.contact && <RemoveContactRow userId={userId} name={name} />}
        <BlockButton userId={userId} name={name} blocked={person.blocked} row />
      </ItemGroup>

      <ResponsiveDialog
        open={editing}
        onOpenChange={setEditing}
        title={person.contact ? 'Edit name' : 'Add to contacts'}
        description={`Only you see the name you give ${person.own_name ?? 'them'}.`}
      >
        {(Footer) => <AliasForm userId={userId} person={person} Footer={Footer} onDone={() => setEditing(false)} />}
      </ResponsiveDialog>
    </>
  )
}

const aliasSchema = v.object({
  alias: v.pipe(v.string(), v.trim(), v.maxLength(MAX_ALIAS_LENGTH, `Use ${MAX_ALIAS_LENGTH} characters or fewer.`)),
})

/** 加为联系人或修改备注名；备注名留空表示用对方自己的名字 */
function AliasForm({
  userId,
  person,
  Footer,
  onDone,
}: {
  userId: string
  person: Person
  Footer: DialogFooterComponent
  onDone: () => void
}) {
  const [submitError, setSubmitError] = useState<string | null>(null)
  const form = useForm({
    defaultValues: { alias: person.alias ?? '' },
    validators: { onSubmit: aliasSchema },
    onSubmit: async ({ value }) => {
      setSubmitError(null)
      try {
        await call('setContact', { userId, alias: value.alias.trim() || null })
        onDone()
      } catch (e) {
        setSubmitError(opErrorMessage(e, "Couldn't save. Try again."))
      }
    },
  })

  return (
    <form
      noValidate
      className="flex flex-col gap-6"
      onSubmit={(e) => {
        e.preventDefault()
        void form.handleSubmit()
      }}
    >
      <div className="px-4 md:px-0">
        <FieldGroup>
          <form.Field name="alias">
            {(field) => {
              const errors = [...field.state.meta.errors, ...(submitError ? [{ message: submitError }] : [])]
              const invalid = errors.length > 0
              return (
                <Field data-invalid={invalid}>
                  <FieldLabel htmlFor="contact-alias">Name</FieldLabel>
                  <Input
                    id="contact-alias"
                    name={field.name}
                    autoComplete="off"
                    autoFocus
                    maxLength={MAX_ALIAS_LENGTH}
                    placeholder={person.own_name ?? ''}
                    value={field.state.value}
                    onBlur={field.handleBlur}
                    onChange={(e) => field.handleChange(e.target.value)}
                    aria-invalid={invalid}
                  />
                  <FieldDescription>Leave it empty to use their own name.</FieldDescription>
                  <FieldError errors={errors} />
                </Field>
              )
            }}
          </form.Field>
        </FieldGroup>
      </div>
      <form.Subscribe selector={(s) => s.isSubmitting}>
        {(submitting) => (
          <Footer>
            <Button type="submit" disabled={submitting}>
              {submitting && <Spinner data-icon="inline-start" />}
              {person.contact ? 'Save' : 'Add'}
            </Button>
          </Footer>
        )}
      </form.Subscribe>
    </form>
  )
}

function RemoveContactRow({ userId, name }: { userId: string; name: string }) {
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)

  const remove = async () => {
    setPending(true)
    try {
      await call('removeContact', { userId })
      setOpen(false)
    } catch (e) {
      toast.add({ type: 'error', title: "Couldn't remove this contact", description: opErrorMessage(e, 'Try again.') })
    } finally {
      setPending(false)
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger render={<InfoRow icon={<UserMinusIcon />} destructive />}>Remove contact</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove {name} from contacts?</AlertDialogTitle>
          <AlertDialogDescription>
            The name you gave them will be removed too. Your chat with them stays, and they won’t be told.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={pending} onClick={() => void remove()}>
            {pending && <Spinner data-icon="inline-start" />}
            Remove
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** 拉黑要二次确认；解除拉黑直接生效。row：显示成分组列表里的一行 */
export function BlockButton({ userId, name, blocked, row = false }: { userId: string; name: string; blocked: boolean; row?: boolean }) {
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)

  const run = async (op: 'block' | 'unblock') => {
    setPending(true)
    try {
      await call(op, { userId })
      setOpen(false)
    } catch (e) {
      toast.add({
        type: 'error',
        title: op === 'block' ? "Couldn't block this person" : "Couldn't unblock this person",
        description: opErrorMessage(e, 'Try again.'),
      })
    } finally {
      setPending(false)
    }
  }

  if (blocked && row) {
    return (
      <InfoRow icon={pending ? <Spinner /> : <BanIcon />} disabled={pending} onClick={() => void run('unblock')}>
        Unblock
      </InfoRow>
    )
  }
  if (blocked) {
    return (
      <Button variant="outline" disabled={pending} onClick={() => void run('unblock')}>
        {pending ? <Spinner data-icon="inline-start" /> : <BanIcon data-icon="inline-start" />}
        Unblock
      </Button>
    )
  }

  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      {row ? (
        <AlertDialogTrigger render={<InfoRow icon={<BanIcon />} destructive />}>Block</AlertDialogTrigger>
      ) : (
        <AlertDialogTrigger render={<Button variant="destructive" />}>
          <BanIcon data-icon="inline-start" />
          Block
        </AlertDialogTrigger>
      )}
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Block {name}?</AlertDialogTitle>
          <AlertDialogDescription>
            They won’t be able to message or call you, add you to groups, or see when you’re online. Groups you’re both in aren’t affected.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={pending} onClick={() => void run('block')}>
            {pending && <Spinner data-icon="inline-start" />}
            Block
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
