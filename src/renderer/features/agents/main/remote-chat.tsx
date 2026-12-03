import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import type { inferRouterOutputs } from "@trpc/server"
import type { AppRouter } from "../../../../main/lib/trpc/routers"
import { atom, useAtom, useSetAtom } from "jotai"
import { ArrowLeft } from "lucide-react"
import { Button } from "../../../components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../../components/ui/dropdown-menu"
import { PromptInputActions } from "../../../components/ui/prompt-input"
import { trpc } from "../../../lib/trpc"
import { AgentSendButton } from "../components/agent-send-button"
import { ChatComposer, ChatComposerEditor } from "./chat-composer"
import { ChatTranscriptMessages } from "./chat-transcript-messages"
import { RemoteModelControls, type RemoteModelChoice } from "./remote-model-controls"
import { syncMessagesWithStatusAtom, type Message } from "../stores/message-store"
import type { AgentsMentionsEditorHandle } from "../mentions/agents-mentions-editor"
import type { RemoteComposerCatalog } from "../../../../shared/mobile-control"
import { REASONING_EFFORTS, type ReasoningEffort } from "../../../../shared/model-catalog"
import { isAgentHarness } from "../../../../shared/harness-types"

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
const legacyCatalog: RemoteComposerCatalog = [
  { harness: "codex", models: [] },
  { harness: "claude-code", models: [] },
]
const remoteSubmissionAtom = atom<{
  id: string
  key: string
  text: string
  hostKey: string
} | null>(null)

type RemoteState = inferRouterOutputs<AppRouter>["mobileClient"]["status"]

export function useRemoteComputer(
  enabled = true,
  chatOpen = false,
  busy = false,
): {
  data: RemoteState | undefined
  error: { message: string } | null
} {
  const utils = trpc.useUtils()
  trpc.mobileClient.statusChanges.useSubscription(undefined, {
    enabled,
    onData: () => {
      void utils.mobileClient.status.invalidate(undefined, undefined, { cancelRefetch: false })
    },
  })
  return trpc.mobileClient.status.useQuery(undefined, {
    enabled,
    refetchInterval: (query) =>
      chatOpen
        ? busy || query.state.data?.pending || query.state.data?.reconnecting
          ? 2_500
          : 15_000
        : false,
    refetchIntervalInBackground: chatOpen,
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
  const [monitoring, setMonitoring] = useState(false)
  const status = useRemoteComputer(true, true, monitoring)
  const [subChatId, setSubChatId] = useState<string>()
  const [before, setBefore] = useState<number>()
  const [choice, setChoice] = useState<RemoteModelChoice>()
  const editor = useRef<AgentsMentionsEditorHandle>(null)
  const syncMessages = useSetAtom(syncMessagesWithStatusAtom)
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
      refetchInterval: (query) =>
        current && before == null
          ? monitoring || ["running", "pending"].includes(query.state.data?.status ?? "")
            ? 2500
            : 15000
          : false,
      refetchIntervalInBackground: true,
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
  const catalog = state?.composer ?? legacyCatalog
  const remoteHarness =
    selected?.selection?.harness ?? (resource?.kind === "chat" ? resource.harness : null)
  const defaultHarness =
    remoteHarness &&
    isAgentHarness(remoteHarness) &&
    catalog.some((p) => p.harness === remoteHarness)
      ? remoteHarness
      : (catalog[0]?.harness ?? "codex")
  const preferred = catalog.find((group) => group.harness === defaultHarness)?.models ?? []
  const defaultModel =
    preferred.find((model) => model.id === selected?.selection?.model) ?? preferred[0]
  const storedEffort = selected?.selection?.reasoningEffort as ReasoningEffort | undefined
  const selection: RemoteModelChoice = choice ?? {
    harness: defaultHarness,
    model: defaultModel?.id,
    reasoningEffort:
      storedEffort &&
      REASONING_EFFORTS.includes(storedEffort) &&
      defaultModel?.efforts.includes(storedEffort)
        ? storedEffort
        : defaultModel?.efforts.includes("high")
          ? "high"
          : defaultModel?.efforts[0],
  }
  const transcriptId = "remote-" + encodeURIComponent(key)
  const transcript = useMemo<Message[]>(
    () =>
      (selected?.messages ?? []).map((item) => ({
        id: item.id,
        role: item.role,
        parts: [
          ...(item.tools ?? []).map((tool, index) => ({
            type: "tool-RemoteActivity",
            toolCallId: `remote-tool-${encodeURIComponent(item.id)}-${index}`,
            state:
              tool.state === "failed"
                ? "output-error"
                : tool.state === "running"
                  ? "input-available"
                  : "output-available",
            input: { title: tool.title },
          })),
          ...(item.text ? [{ type: "text", text: item.text }] : []),
        ],
      })),
    [selected],
  )
  useLayoutEffect(() => {
    syncMessages({
      subChatId: transcriptId,
      status: selected?.status === "running" ? "streaming" : "ready",
      messages: transcript,
      updateGlobal: false,
    })
  }, [selected?.status, syncMessages, transcript, transcriptId])
  useEffect(() => {
    setMonitoring(
      Boolean(submission || selected?.status === "running" || selected?.status === "pending"),
    )
  }, [selected?.status, submission])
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
    if (key === submission.key && editor.current?.getValue() === submission.text)
      editor.current.clear()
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
      ? receipt?.status === "stale"
        ? "The workspace changed. Send again."
        : (receipt?.summary ?? "Delivery unconfirmed")
      : null
  const disabled =
    !allowed ||
    !resource ||
    !message.trim() ||
    message.trim().length > 8_000 ||
    waiting ||
    Boolean(target.chatId && !selected) ||
    Boolean(deliveryError && receipt?.status !== "stale")
  const submit = async () => {
    if (disabled || sending.current || !snapshot || !resource) return
    sending.current = true
    try {
      setSubmission(null)
      const overrides = state?.composer ? selection : undefined
      const result = await send.mutateAsync({
        connectionId,
        scopeVersion: snapshot.scopeVersion,
        targetId: resource.id,
        targetVersion: resource.version,
        confirmed: true,
        action: selected
          ? {
              type: "chat.send",
              subChatId: selected.subChatId,
              message: message.trim(),
              ...overrides,
            }
          : {
              type: "chat.create",
              harness: selection.harness,
              message: message.trim(),
              ...overrides,
            },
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
        className="min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto"
        data-chat-container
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
              <ChatTranscriptMessages
                key={transcriptId}
                subChatId={transcriptId}
                chatId={transcriptId}
                isMobile={Boolean(onBack)}
                sandboxSetupStatus="ready"
                stickyTopClass="top-0"
                scrollElementRef={scroll}
              />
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
          <ChatComposer onSubmit={() => void submit()}>
            <div
              onInput={() => {
                const value = editor.current?.getValue() ?? ""
                setDrafts((old) => ({ ...old, [key]: value }))
              }}
            >
              <ChatComposerEditor
                key={key}
                ref={editor}
                initialValue={message}
                placeholder="Message…"
                onTrigger={() => {}}
                onCloseTrigger={() => {}}
                onSubmit={() => void submit()}
              />
            </div>
            <PromptInputActions className="w-full justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <RemoteModelControls catalog={catalog} selection={selection} onChange={setChoice} />
              </div>
              <AgentSendButton
                disabled={disabled}
                onClick={() => void submit()}
                isSubmitting={waiting}
                ariaLabel="Send"
              />
            </PromptInputActions>
          </ChatComposer>
        )}
      </div>
    </section>
  )
}
