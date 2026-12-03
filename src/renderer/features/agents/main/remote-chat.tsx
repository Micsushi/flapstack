import { useEffect, useLayoutEffect, useRef, useState } from "react"
import type { inferRouterOutputs } from "@trpc/server"
import type { AppRouter } from "../../../../main/lib/trpc/routers"
import { atom, useAtom, useSetAtom } from "jotai"
import { ArrowLeft, Check } from "lucide-react"
import { Button } from "../../../components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../../components/ui/dropdown-menu"
import {
  PromptInput,
  PromptInputActions,
  PromptInputTextarea,
} from "../../../components/ui/prompt-input"
import { ChatMarkdownRenderer } from "../../../components/chat-markdown-renderer"
import { trpc } from "../../../lib/trpc"
import { AgentPickerButton } from "../components/agent-model-selector"
import { AgentSendButton } from "../components/agent-send-button"
import { getHarnessChipMeta } from "../constants"
import { AgentUserMessageBubble } from "../ui/agent-user-message-bubble"

export type RemoteTarget = {
  hostKey: string
  host: string
  projectId: string
  project: string
  chatId?: string
  chat?: string
}
export const remoteTargetAtom = atom<RemoteTarget | null>(null)
const remoteDraftsAtom = atom<Record<string, string>>({})
const remoteSubmissionAtom = atom<{
  id: string
  key: string
  text: string
  hostKey: string
} | null>(null)

type RemoteState = inferRouterOutputs<AppRouter>["mobileClient"]["status"]

export function useRemoteComputer(enabled = true): {
  data: RemoteState | undefined
  error: { message: string } | null
} {
  return trpc.mobileClient.status.useQuery(undefined, {
    enabled,
    refetchInterval: 1000,
    refetchIntervalInBackground: false,
  })
}

export function remoteHostKey(host: NonNullable<RemoteState["host"]>) {
  return JSON.stringify([host.fingerprint, host.deviceId])
}

export function RemoteChat({ target, onBack }: { target: RemoteTarget; onBack?: () => void }) {
  const setTarget = useSetAtom(remoteTargetAtom)
  const [drafts, setDrafts] = useAtom(remoteDraftsAtom)
  const [submission, setSubmission] = useAtom(remoteSubmissionAtom)
  const utils = trpc.useUtils()
  const status = useRemoteComputer()
  const [subChatId, setSubChatId] = useState<string>()
  const [before, setBefore] = useState<number>()
  const [harness, setHarness] = useState<"codex" | "claude-code">("codex")
  const state = status.data
  const host = state?.host && remoteHostKey(state.host) === target.hostKey ? state.host : null
  const current = Boolean(host && state?.current && !status.error)
  const snapshot = current ? state?.snapshot : null
  const resource = snapshot?.items.find((item) =>
    target.chatId
      ? item.kind === "chat" && item.id === target.chatId && item.projectId === target.projectId
      : item.kind === "project" && item.id === target.projectId,
  )
  const connectionId = host ? (state?.connectionId ?? "") : ""
  const page = trpc.mobileClient.conversation.useQuery(
    { connectionId, chatId: target.chatId ?? "", subChatId, before },
    {
      enabled: current && resource?.kind === "chat",
      retry: false,
      refetchInterval: current && before == null ? 2500 : false,
      refetchIntervalInBackground: false,
    },
  )
  const selected =
    current && resource?.kind === "chat" && page.data?.chatId === target.chatId
      ? page.data
      : undefined
  const key = JSON.stringify([
    target.hostKey,
    target.projectId,
    target.chatId ?? "",
    subChatId ?? "",
  ])
  const message = drafts[key] ?? ""
  const sending = useRef(false)
  const scroll = useRef<HTMLDivElement>(null)
  const followLatest = useRef(true)
  const retry = trpc.mobileClient.connect.useMutation({
    onSettled: () => void utils.mobileClient.status.invalidate(),
  })
  const send = trpc.mobileClient.chat.useMutation()
  const receipt = host ? state?.receipt : null
  const isOwnReceipt =
    submission?.hostKey === target.hostKey && receipt?.commandId === submission?.id
  useEffect(() => {
    if (!submission || !receipt || !isOwnReceipt || receipt.status !== "completed") return
    setDrafts((drafts) =>
      drafts[submission.key] === submission.text ? { ...drafts, [submission.key]: "" } : drafts,
    )
    if (receipt.action === "chat.create" && key === submission.key) {
      setTarget({ ...target, chatId: "mobile-" + submission.id })
    }
    setSubmission(null)
    void utils.mobileClient.conversation.invalidate()
  }, [isOwnReceipt, key, receipt, setDrafts, setSubmission, setTarget, submission, target, utils])
  useLayoutEffect(() => {
    if (followLatest.current && scroll.current && before == null)
      scroll.current.scrollTop = scroll.current.scrollHeight
  }, [before, selected])
  const reconnecting = Boolean(host && (state?.busy || state?.reconnecting || retry.isPending))
  const connection = current ? "Connected" : reconnecting ? "Reconnecting…" : "Offline"
  const allowed = Boolean(
    snapshot &&
    (!snapshot.capabilities ||
      snapshot.capabilities.includes(target.chatId ? "chat.send" : "chat.create")),
  )
  const waiting =
    Boolean(host && state?.pending) ||
    send.isPending ||
    (submission?.hostKey === target.hostKey && !isOwnReceipt)
  const deliveryError =
    isOwnReceipt &&
    receipt?.status !== "completed" &&
    submission?.key === key &&
    submission?.text === message
      ? (receipt?.summary ?? "Delivery unconfirmed")
      : null
  const disabled =
    !allowed ||
    !resource ||
    !message.trim() ||
    waiting ||
    Boolean(target.chatId && !selected) ||
    Boolean(deliveryError)
  const submit = async () => {
    if (disabled || sending.current || !snapshot || !resource) return
    sending.current = true
    try {
      const result = await send.mutateAsync({
        connectionId,
        scopeVersion: snapshot.scopeVersion,
        targetId: resource.id,
        targetVersion: resource.version,
        confirmed: true,
        action: selected
          ? { type: "chat.send", subChatId: selected.subChatId, message: message.trim() }
          : { type: "chat.create", harness, message: message.trim() },
      })
      if (result.pending)
        setSubmission({ id: result.pending.commandId, key, text: message, hostKey: target.hostKey })
      void utils.mobileClient.status.invalidate()
    } catch {
      // The mutation reports the error and the draft remains editable.
    } finally {
      sending.current = false
    }
  }

  return (
    <section
      className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background"
      aria-label="Remote chat"
    >
      <header className="flex min-h-12 shrink-0 items-center gap-2 border-b px-3">
        {onBack && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 shrink-0"
            aria-label="Back to chats"
            onClick={onBack}
          >
            <ArrowLeft size={16} aria-hidden="true" />
          </Button>
        )}
        <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 py-1">
          <h1 className="max-w-full truncate text-sm font-medium">
            {(resource && "name" in resource ? resource.name : target.chat) ?? target.project}
          </h1>
          <span role="status" className="max-w-full truncate text-xs text-muted-foreground">
            {target.host} · {connection}
          </span>
        </div>
        {connection === "Offline" && host?.lastGrantId && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => retry.mutate({ grantId: host.lastGrantId! })}
          >
            Retry
          </Button>
        )}
      </header>
      <div
        ref={scroll}
        className="min-h-0 flex-1 overflow-y-auto"
        onScroll={(event) => {
          const element = event.currentTarget
          followLatest.current =
            element.scrollHeight - element.scrollTop - element.clientHeight < 60
        }}
      >
        <div className="mx-auto max-w-2xl space-y-4 px-4 py-6">
          {selected && (
            <>
              {selected.conversations.length > 1 && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button type="button" variant="ghost" size="sm" aria-label="Conversation">
                      {selected.conversations.find(({ id }) => id === selected.subChatId)?.name ||
                        "Conversation"}
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    {selected.conversations.map((item) => (
                      <DropdownMenuItem
                        key={item.id}
                        onSelect={() => {
                          followLatest.current = true
                          setBefore(undefined)
                          setSubChatId(item.id)
                        }}
                      >
                        {item.name || "Conversation"}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              <div className="flex gap-2 empty:hidden">
                {selected.before != null && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setBefore(selected.before ?? undefined)}
                  >
                    Older messages
                  </Button>
                )}
                {before != null && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => {
                      followLatest.current = true
                      setBefore(undefined)
                    }}
                  >
                    Latest messages
                  </Button>
                )}
              </div>
              {selected.messages
                .filter(({ text }) => text.trim())
                .map((item) =>
                  item.role === "user" ? (
                    <AgentUserMessageBubble
                      key={item.id}
                      messageId={item.id}
                      textContent={item.text}
                      skipTextMentionBlocks
                    />
                  ) : (
                    <ChatMarkdownRenderer
                      key={item.id}
                      content={item.text}
                      isStreaming={item.id.startsWith("live-")}
                    />
                  ),
                )}
              {selected.status === "failed" && (
                <p role="alert" className="text-sm text-destructive">
                  Run failed
                </p>
              )}
            </>
          )}
          {current && target.chatId && page.error && (
            <div role="alert" className="flex items-center gap-2 text-sm">
              Chat unavailable
              <Button type="button" variant="ghost" size="sm" onClick={() => void page.refetch()}>
                Reload chat
              </Button>
            </div>
          )}
          {current && !resource && (
            <p className="text-sm text-muted-foreground">Chat unavailable</p>
          )}
        </div>
      </div>
      <div className="mx-auto w-full max-w-2xl shrink-0 px-4 pb-3">
        {(send.error || deliveryError || retry.error) && (
          <p role="alert" className="px-1 pb-2 text-sm text-destructive">
            {send.error?.message ?? deliveryError ?? retry.error?.message}
          </p>
        )}
        {current && resource && !allowed ? (
          <p className="text-center text-xs text-muted-foreground">Read only</p>
        ) : (
          <PromptInput
            className="rounded-xl border bg-input-background p-2 focus-within:border-primary/60"
            maxHeight={200}
            value={message}
            onValueChange={(value) => setDrafts((old) => ({ ...old, [key]: value }))}
            onSubmit={() => void submit()}
          >
            <PromptInputTextarea
              aria-label="Message"
              placeholder="Message…"
              maxLength={8000}
              className="px-1"
            />
            <PromptInputActions className="justify-end">
              {!target.chatId && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <AgentPickerButton
                      provider={harness}
                      label={getHarnessChipMeta(harness).name}
                      className="mr-auto"
                      aria-label={"Agent: " + getHarnessChipMeta(harness).name}
                    />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent side="top" align="start">
                    {(["codex", "claude-code"] as const).map((agent) => (
                      <DropdownMenuItem
                        key={agent}
                        onSelect={() => setHarness(agent)}
                        className="justify-between gap-3"
                      >
                        {getHarnessChipMeta(agent).name}
                        {agent === harness && <Check className="size-3.5" aria-label="Selected" />}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              <AgentSendButton
                disabled={disabled}
                onClick={() => void submit()}
                isSubmitting={waiting}
                ariaLabel="Send"
              />
            </PromptInputActions>
          </PromptInput>
        )}
      </div>
    </section>
  )
}
