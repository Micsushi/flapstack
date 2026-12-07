import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { keepPreviousData } from "@tanstack/react-query"
import type { inferRouterOutputs } from "@trpc/server"
import type { AppRouter } from "../../../../main/lib/trpc/routers"
import { atom, useAtom, useSetAtom } from "jotai"
import { ArrowLeft, MessageCircleQuestion, Paperclip, UsersRound, X } from "lucide-react"
import type { z } from "zod"
import { toast } from "sonner"
import { Button } from "../../../components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "../../../components/ui/dialog"
import { Input } from "../../../components/ui/input"
import { Textarea } from "../../../components/ui/textarea"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../../components/ui/dropdown-menu"
import { Popover, PopoverContent, PopoverTrigger } from "../../../components/ui/popover"
import { trpc } from "../../../lib/trpc"
import { AgentSendButton, AgentVoiceButton } from "../components/agent-send-button"
import {
  ChatComposer,
  ChatComposerActions,
  ChatComposerAdd,
  ChatComposerEditor,
  ChatComposerTools,
  ChatComposerUsage,
} from "./chat-composer"
import { ChatTitleEditor } from "../ui/chat-title-editor"
import { getHarnessChipMeta } from "../constants"
import { isWorkerRunning, WorkerRow } from "./chat-workers"
import { ChatMarkdownRenderer } from "../../../components/chat-markdown-renderer"
import { useDictationSession } from "../voice/dictation-session"
import { useLocalDictationSetup } from "../hooks/use-local-dictation-setup"
import { agentsSettingsDialogActiveTabAtom, agentsSettingsDialogOpenAtom } from "../../../lib/atoms"
import { ChatTranscriptMessages } from "./chat-transcript-messages"
import { RemoteModelControls, type RemoteModelChoice } from "./remote-model-controls"
import { syncMessagesWithStatusAtom, type Message } from "../stores/message-store"
import { useStreamingStatusStore } from "../stores/streaming-status-store"
import type { AgentsMentionsEditorHandle } from "../mentions/agents-mentions-editor"
import type { RemoteComposerCatalog, remoteRunAction } from "../../../../shared/mobile-control"
import type { RemotePeerSearchInput } from "../../../../shared/remote-peer-search"
import {
  remoteRunActivityPageSize,
  type RemoteRunActivityStep,
} from "../../../../shared/remote-run-activity"
import { REASONING_EFFORTS, type ReasoningEffort } from "../../../../shared/model-catalog"
import { isAgentHarness } from "../../../../shared/harness-types"
import { SideQuestionPanel } from "./side-question-panel"
import { isUntitledChatName } from "../../../../shared/chat-title"

export type RemoteTarget = {
  hostKey: string
  host: string
  projectId: string
  project: string
  chatId?: string
  chat?: string
  anchor?: {
    connectionId: string
    locator: Extract<
      Extract<RemotePeerSearchInput, { operation: "resolve" }>["locator"],
      { kind: "message" }
    >
  }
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
type RemotePage = inferRouterOutputs<AppRouter>["mobileClient"]["conversation"]
type RunAction = z.infer<typeof remoteRunAction>
const runActionLabel = {
  "run.steer": "Steer",
  "run.pause": "Pause delivery",
  "run.resume": "Resume delivery",
  "run.cancel": "Cancel run",
} satisfies Record<RunAction["type"], string>

function warnRemoteStatusRefresh() {
  console.warn("Could not refresh remote chat status")
}

function warnRemoteConversationRefresh() {
  console.warn("Could not refresh the remote conversation")
}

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
      void utils.mobileClient.status
        .invalidate(undefined, undefined, { cancelRefetch: false })
        .catch(warnRemoteStatusRefresh)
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
  const [subChatId, setSubChatId] = useState<string | undefined>(target.anchor?.locator.subChatId)
  const [before, setBefore] = useState<number>()
  const [choice, setChoice] = useState<RemoteModelChoice>()
  const [showWorkers, setShowWorkers] = useState(false)
  const [showSideQuestion, setShowSideQuestion] = useState(false)
  const sideTrigger = useRef<HTMLButtonElement>(null)
  const [selectedWorker, setSelectedWorker] = useState<string>()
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
  const anchor = target.anchor?.connectionId === connectionId ? target.anchor : undefined
  const matchRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (anchor) {
      setSubChatId(anchor.locator.subChatId)
      setBefore(undefined)
    }
  }, [anchor])
  const exact = trpc.mobileClient.peerSearch.useQuery(
    {
      connectionId,
      request: {
        operation: "resolve",
        projectId: target.projectId,
        locator: anchor?.locator ?? { kind: "branch", chatId: "", branch: "" },
      },
    },
    {
      enabled: Boolean(anchor && current && resource?.kind === "chat"),
      retry: false,
      gcTime: 0,
      trpc: { abortOnUnmount: true },
    },
  )
  const match =
    current &&
    anchor &&
    !exact.isFetching &&
    resource?.kind === "chat" &&
    exact.data?.operation === "resolve" &&
    exact.data.hit
      ? exact.data.text
      : undefined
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
  const streaming = before == null && selected?.status === "running"
  const activeRunId = selected?.activeRun?.id
  const projectedRun = snapshot?.items.find(
    (item) => item.kind === "run" && item.id === activeRunId,
  )
  const startedAt = projectedRun?.kind === "run" ? projectedRun.startedAt : undefined
  const transcript = useMemo<Message[]>(
    () =>
      (selected?.messages ?? []).map((item) => ({
        id: item.id,
        role: item.role,
        metadata:
          item.durationMs !== undefined
            ? { durationMs: item.durationMs, remoteDuration: true }
            : activeRunId && item.runId === activeRunId && startedAt !== undefined
              ? { startedAt }
              : undefined,
        parts: [
          ...(item.tools ?? []).map((tool, index) => ({
            type: tool.command ? "tool-Bash" : "tool-RemoteActivity",
            toolCallId: `remote-tool-${encodeURIComponent(item.id)}-${index}`,
            state:
              tool.state === "failed"
                ? "output-error"
                : tool.state === "running"
                  ? "input-available"
                  : "output-available",
            input: tool.command
              ? { command: tool.command, step: tool.title }
              : { title: tool.title },
          })),
          ...(item.text ? [{ type: "text", text: item.text }] : []),
        ],
      })),
    [activeRunId, selected, startedAt],
  )
  useLayoutEffect(() => {
    syncMessages({
      subChatId: transcriptId,
      status: streaming ? "streaming" : "ready",
      messages: transcript,
      updateGlobal: false,
    })
  }, [streaming, syncMessages, transcript, transcriptId])
  useLayoutEffect(() => {
    const status = useStreamingStatusStore.getState()
    if (streaming) status.setStatus(transcriptId, "streaming")
    return () => status.clearStatus(transcriptId)
  }, [streaming, transcriptId])
  useEffect(() => {
    setMonitoring(
      Boolean(submission || selected?.status === "running" || selected?.status === "pending"),
    )
  }, [selected?.status, submission])
  const sending = useRef(false)
  const scroll = useRef<HTMLDivElement>(null)
  const followLatest = useRef(true)
  const fileInput = useRef<HTMLInputElement>(null)
  const currentKey = useRef(key)
  currentKey.current = key
  const dictation = useDictationSession()
  const setSettingsOpen = useSetAtom(agentsSettingsDialogOpenAtom)
  const setSettingsTab = useSetAtom(agentsSettingsDialogActiveTabAtom)
  const voice = useLocalDictationSetup(() => {
    setSettingsTab("voice")
    setSettingsOpen(true)
  })
  const conversationName = selected?.conversations.find(
    (item) => item.id === selected.subChatId,
  )?.name
  const title =
    (isUntitledChatName(conversationName) ? undefined : conversationName) ??
    selected?.name ??
    (resource && "name" in resource ? resource.name : target.chat) ??
    target.project
  const provider = getHarnessChipMeta(selection.harness)
  const dictationKey = `remote:${key}`
  const ownsDictation = dictation.activeTargetKey === dictationKey
  const updateDraft = (text: string) => {
    setDrafts((old) => ({ ...old, [key]: text }))
    if (currentKey.current === key) editor.current?.setValue(text)
  }
  const addFile = async (file: File) => {
    if (file.size > 8_000 || file.size > 8_000 - message.length) {
      toast.error("Text file exceeds the remote message limit")
      return
    }
    const text = await file.text()
    const next = `${editor.current?.getValue() ?? message}\n\n[${file.name}]\n${text}`.trim()
    if (next.length > 8_000 || text.includes("\u0000")) {
      toast.error("Choose a text file that fits in the message")
      return
    }
    updateDraft(next)
  }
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
    void utils.mobileClient.conversation.invalidate().catch(warnRemoteConversationRefresh)
  }, [isOwnReceipt, key, receipt, setDrafts, setSubmission, setTarget, submission, target, utils])
  useLayoutEffect(() => {
    if (followLatest.current && scroll.current && before == null)
      scroll.current.scrollTop = scroll.current.scrollHeight
  }, [before, selected])
  useLayoutEffect(() => {
    if (match !== undefined && matchRef.current) {
      followLatest.current = false
      matchRef.current.focus({ preventScroll: true })
      matchRef.current.scrollIntoView?.({ block: "nearest" })
    }
  }, [anchor, match])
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
  const sideOpen = showSideQuestion && Boolean(selected)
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
      void utils.mobileClient.status.invalidate().catch(warnRemoteStatusRefresh)
    } catch {
    } finally {
      sending.current = false
    }
  }

  const workers = selected?.workers ?? []
  const worker = workers.find(({ id }) => id === selectedWorker) ?? workers[0]
  const runningWorkers = workers.filter(({ state }) => isWorkerRunning(state)).length
  return (
    <section
      className="relative flex h-full min-h-0 min-w-0 flex-1 bg-background @container/chatpanels"
      aria-label="Remote chat"
    >
      <div
        className={`${showWorkers || sideOpen ? "hidden @[48rem]/chatpanels:flex" : "flex"} min-h-0 min-w-0 flex-1 flex-col`}
      >
        <header className="shrink-0 border-b-2 border-border bg-background/95 py-1.5">
          <div className="flex min-w-0 items-center">
            {onBack && (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="ml-2 size-8 shrink-0"
                aria-label="Back to chats"
                onClick={onBack}
              >
                <ArrowLeft size={16} aria-hidden="true" />
              </Button>
            )}
            <div data-chat-title className="min-w-0 flex-1">
              <ChatTitleEditor
                name={title}
                onSave={async () => {}}
                disabled
                hasMessages
                provider={selection.harness}
                providerName={provider.name}
                providerClassName={provider.className}
                projectLabel={target.project}
                pinnedAction={
                  selected?.workers && (
                    <Button
                      variant="ghost"
                      size="sm"
                      type="button"
                      className="gap-1.5"
                      aria-expanded={showWorkers}
                      onClick={() => {
                        setShowSideQuestion(false)
                        setShowWorkers((open) => !open)
                      }}
                    >
                      <UsersRound className="size-4" aria-hidden="true" />
                      Workers{runningWorkers > 0 && ` · ${runningWorkers} running`}
                    </Button>
                  )
                }
              />
            </div>
          </div>
          <div className="flex min-w-0 items-center gap-2 px-5">
            <span role="status" className="mr-auto truncate text-xs text-muted-foreground">
              {target.host} · {connection}
            </span>
            {selected && (
              <Button
                ref={sideTrigger}
                type="button"
                variant="ghost"
                size="sm"
                className="shrink-0 gap-1.5"
                aria-expanded={sideOpen}
                onClick={() => {
                  setShowWorkers(false)
                  setShowSideQuestion((open) => !open)
                }}
              >
                <MessageCircleQuestion className="size-4" aria-hidden="true" />
                Side question
              </Button>
            )}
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
          </div>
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
            {match !== undefined && (
              <section
                ref={matchRef}
                aria-label="Matched message"
                tabIndex={-1}
                className="space-y-1 rounded-md border border-border p-3"
              >
                <h2 className="text-xs font-medium text-muted-foreground">Matched message</h2>
                <p className="whitespace-pre-wrap break-words text-sm">{match}</p>
              </section>
            )}
            {anchor &&
              current &&
              (exact.error || (exact.data?.operation === "resolve" && !exact.data.hit)) && (
                <p role="status" className="text-sm text-muted-foreground">
                  This message is no longer available.
                </p>
              )}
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
                            if (target.anchor) setTarget({ ...target, anchor: undefined })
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
          <RemoteRunControls
            page={selected}
            snapshot={snapshot}
            connectionId={connectionId}
            conversationKey={key}
            host={target.host}
            title={title}
            waiting={waiting}
            pendingCommand={host ? state?.pending : undefined}
            receipt={receipt}
            focusComposer={() => editor.current?.focus()}
          />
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
                  placeholder={
                    selected?.status === "running" || selected?.status === "pending"
                      ? "Add to the queue"
                      : "Plan or ask a question"
                  }
                  onTrigger={() => {}}
                  onCloseTrigger={() => {}}
                  onSubmit={() => void submit()}
                />
              </div>
              <ChatComposerActions>
                <div className="flex min-w-0 items-center gap-1.5">
                  <RemoteModelControls
                    catalog={catalog}
                    selection={selection}
                    onChange={setChoice}
                  />
                  {selected?.usage && (
                    <Popover>
                      <PopoverTrigger asChild>
                        <ChatComposerUsage>Usage</ChatComposerUsage>
                      </PopoverTrigger>
                      <PopoverContent
                        side="top"
                        align="start"
                        className="w-48 space-y-1 p-3 text-xs"
                      >
                        <p className="font-medium">{target.host} · Chat usage</p>
                        <p>{selected.usage.runs} completed runs</p>
                        {selected.usage.tokens != null && (
                          <p>{selected.usage.tokens.toLocaleString()} tokens</p>
                        )}
                      </PopoverContent>
                    </Popover>
                  )}
                </div>
                <ChatComposerTools>
                  <input
                    type="file"
                    hidden
                    ref={fileInput}
                    accept="text/*,.md,.json,.csv,.log,.ts,.tsx,.js,.py,.yml,.yaml,.xml"
                    onChange={(event) => {
                      const file = event.target.files?.[0]
                      if (file)
                        void addFile(file).catch(() => toast.error("Could not read the text file"))
                      event.target.value = ""
                    }}
                  />
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <ChatComposerAdd disabled={!allowed} />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" side="top">
                      <DropdownMenuItem onSelect={() => fileInput.current?.click()}>
                        <Paperclip className="size-4" /> Add text file
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <AgentVoiceButton
                    isRecording={ownsDictation && dictation.isRecording}
                    isStarting={ownsDictation && dictation.isStarting}
                    isTranscribing={ownsDictation && dictation.isTranscribing}
                    canCancelTranscription={dictation.canCancelTranscription}
                    voiceInputReady={voice.isReady}
                    voiceStatusLabel={voice.statusLabel}
                    onUnavailableClick={voice.showSetup}
                    onStart={() =>
                      void dictation.start({
                        key: dictationKey,
                        projectLabel: target.project,
                        chatLabel: title,
                        getText: () => editor.current?.getValue() ?? message,
                        commitText: updateDraft,
                        showText: updateDraft,
                      })
                    }
                    onStop={() =>
                      void (dictation.isTranscribing ? dictation.cancel() : dictation.stop())
                    }
                  />
                  <AgentSendButton
                    disabled={disabled}
                    onClick={() => void submit()}
                    isSubmitting={waiting}
                    ariaLabel="Send"
                  />
                </ChatComposerTools>
              </ChatComposerActions>
            </ChatComposer>
          )}
        </div>
      </div>
      {sideOpen && selected && (
        <SideQuestionPanel
          key={JSON.stringify([connectionId, selected.subChatId])}
          subChatId={selected.subChatId}
          messages={[]}
          onClose={() => {
            setShowSideQuestion(false)
            requestAnimationFrame(() => sideTrigger.current?.focus())
          }}
          remote={{
            draftKey: JSON.stringify([target.hostKey, selected.chatId, selected.subChatId]),
            connectionId,
            chatId: selected.chatId,
            canWrite: snapshot?.capabilities?.includes("chat.send") ?? false,
            onPromote:
              snapshot?.capabilities?.includes("chat.create") &&
              snapshot.items.some((item) => item.kind === "project" && item.id === target.projectId)
                ? (chatId) => setTarget({ ...target, chatId, chat: undefined })
                : undefined,
          }}
        />
      )}
      {showWorkers && (
        <aside
          aria-label="Workers"
          className="flex min-h-0 min-w-0 flex-1 flex-col border-border bg-background @[48rem]/chatpanels:w-[min(42%,28rem)] @[48rem]/chatpanels:flex-none @[48rem]/chatpanels:border-l"
        >
          <header className="flex shrink-0 items-center gap-2 px-2 py-1.5">
            <Button
              variant="ghost"
              size="icon"
              type="button"
              aria-label="Close workers"
              onClick={() => setShowWorkers(false)}
            >
              <ArrowLeft size={16} aria-hidden="true" className="@[48rem]/chatpanels:hidden" />
              <X size={16} aria-hidden="true" className="hidden @[48rem]/chatpanels:block" />
            </Button>
            <h2 className="text-sm font-medium">Workers</h2>
          </header>
          <nav
            aria-label="Workers"
            className="max-h-[38%] shrink-0 space-y-0.5 overflow-y-auto border-b px-2 pb-2"
          >
            {workers.map((item) => (
              <WorkerRow
                key={item.id}
                worker={item}
                selected={item.id === worker?.id}
                onClick={() => setSelectedWorker(item.id)}
              />
            ))}
          </nav>
          <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
            {worker ? (
              <>
                <p className="truncate text-sm font-medium">{worker.label}</p>
                {worker.result && <ChatMarkdownRenderer content={worker.result} wrapInlineCode />}
                {worker.progress && isWorkerRunning(worker.state) && (
                  <p role="status" className="text-sm text-muted-foreground">
                    {worker.progress}
                  </p>
                )}
                {worker.failure && <p className="text-sm text-destructive">{worker.failure}</p>}
              </>
            ) : (
              <p className="text-sm text-muted-foreground">No workers</p>
            )}
          </div>
        </aside>
      )}
    </section>
  )
}

function RemoteRunControls({
  page,
  snapshot,
  connectionId,
  conversationKey,
  host,
  title,
  waiting,
  pendingCommand,
  receipt,
  focusComposer,
}: {
  page?: RemotePage
  snapshot?: RemoteState["snapshot"]
  connectionId: string
  conversationKey: string
  host: string
  title: string
  waiting: boolean
  pendingCommand?: RemoteState["pending"]
  receipt?: RemoteState["receipt"]
  focusComposer: () => void
}) {
  const utils = trpc.useUtils()
  const update = trpc.mobileClient.run.useMutation()
  const controls = useRef<HTMLButtonElement>(null)
  const activityHeading = useRef<HTMLHeadingElement>(null)
  const [confirm, setConfirm] = useState<{
    action: RunAction["type"]
    runId: string
    version: number
    connectionId: string
  }>()
  const [input, setInput] = useState("")
  const [submission, setSubmission] = useState<{
    id: string
    key: string
    action: RunAction["type"]
    status?: NonNullable<RemoteState["receipt"]>["status"]
  }>()
  const [openActivity, setOpenActivity] = useState<{ runId: string; key: string }>()
  const active = page?.activeRun
  const run = snapshot?.items.find(
    (item) =>
      item.kind === "run" &&
      item.status === "running" &&
      item.id === active?.id &&
      item.chatId === page?.chatId,
  )
  const available = (Object.keys(runActionLabel) as RunAction["type"][]).filter(
    (action) =>
      run &&
      snapshot?.capabilities?.includes(action) &&
      (action === "run.cancel" ||
        (action === "run.steer" && active?.steer) ||
        (action === "run.pause" && active?.delivery === "running") ||
        (action === "run.resume" && active?.delivery === "paused")),
  )
  const ownSubmission = submission?.key === conversationKey ? submission : undefined
  const receiptStatus =
    ownSubmission && receipt?.commandId === ownSubmission.id ? receipt.status : undefined
  const pending = Boolean(ownSubmission && pendingCommand?.commandId === ownSubmission.id)
  const result =
    receiptStatus ?? ownSubmission?.status ?? (ownSubmission && !pending ? "unknown" : undefined)
  const activityKey = JSON.stringify([connectionId, page?.chatId, page?.subChatId])
  const activityOpen = Boolean(page && openActivity?.key === activityKey)
  const activityRunId = activityOpen
    ? openActivity?.runId
    : (active?.id ??
      (page?.pageBefore == null ? page?.latestRunId : undefined) ??
      page?.messages.findLast((message) => message.runId)?.runId)
  const action = confirm?.action
  const value = input.trim()
  const canConfirm = Boolean(
    confirm &&
    action &&
    confirm.connectionId === connectionId &&
    confirm.runId === run?.id &&
    confirm.version === run?.version &&
    available.includes(action) &&
    !waiting &&
    !update.isPending &&
    !pending &&
    (action !== "run.steer" || value) &&
    (action !== "run.cancel" || value.length >= 8),
  )
  useEffect(() => {
    if (!receiptStatus) return
    setSubmission((entry) =>
      entry && entry.id === receipt?.commandId && entry.status !== receiptStatus
        ? { ...entry, status: receiptStatus }
        : entry,
    )
    void utils.mobileClient.conversation.invalidate().catch(warnRemoteConversationRefresh)
  }, [receipt?.commandId, receiptStatus, utils])
  useEffect(() => {
    if (result !== "completed" || !ownSubmission) return
    const timeout = window.setTimeout(() => {
      setSubmission((entry) => (entry?.id === ownSubmission.id ? undefined : entry))
    }, 5_000)
    return () => window.clearTimeout(timeout)
  }, [ownSubmission, result])
  const submit = async () => {
    if (!canConfirm || !run || !snapshot || !page || !action) return
    try {
      const state = await update.mutateAsync({
        connectionId,
        scopeVersion: snapshot.scopeVersion,
        chatId: page.chatId,
        targetId: run.id,
        targetVersion: run.version,
        confirmed: true,
        action: action === "run.steer" ? { type: action, message: value } : { type: action },
        stepUpToken: action === "run.cancel" ? value : undefined,
      })
      if (state.pending) {
        utils.mobileClient.status.setData(undefined, state)
        setSubmission({ id: state.pending.commandId, key: conversationKey, action })
        setConfirm(undefined)
        setInput("")
      }
      void utils.mobileClient.status.invalidate().catch(warnRemoteStatusRefresh)
    } catch {}
  }
  const status = pending
    ? "Waiting for the host…"
    : result === "completed"
      ? ownSubmission?.action === "run.cancel"
        ? "Run cancelled"
        : ownSubmission?.action === "run.pause"
          ? "Delivery paused"
          : ownSubmission?.action === "run.resume"
            ? "Delivery resumed"
            : "Steer sent"
      : result === "unknown"
        ? "Delivery unknown. Check the host before trying again."
        : result === "denied"
          ? "The host denied this run action."
          : result === "stale"
            ? "The run changed. Review its current state."
            : result
              ? "The host could not complete the run action."
              : null
  return (
    <>
      {(page?.status === "running" ||
        page?.status === "pending" ||
        activityRunId ||
        available.length > 0 ||
        status) && (
        <div className="flex flex-wrap items-center justify-end gap-x-2 px-1 pb-2 text-xs text-muted-foreground">
          <span role="status" className="mr-auto empty:hidden">
            {status ??
              (active?.delivery === "paused"
                ? "Delivery paused"
                : page?.status === "running"
                  ? "Working…"
                  : page?.status === "pending"
                    ? "Queued on host"
                    : null)}
          </span>
          {page && activityRunId && (
            <Dialog
              open={activityOpen}
              onOpenChange={(open) =>
                setOpenActivity(open ? { runId: activityRunId, key: activityKey } : undefined)
              }
            >
              <DialogTrigger asChild>
                <Button type="button" variant="ghost" size="sm">
                  Run activity
                </Button>
              </DialogTrigger>
              <DialogContent className="flex flex-col">
                <DialogTitle ref={activityHeading} tabIndex={-1} className="pr-5">
                  Run activity
                </DialogTitle>
                <DialogDescription className="[overflow-wrap:anywhere]">
                  {host} · {title}
                </DialogDescription>
                {activityOpen &&
                  (page.latestRunId === undefined ? (
                    <p role="status" className="text-sm text-muted-foreground">
                      Update Flapstack on the host to load run activity.
                    </p>
                  ) : (
                    <RemoteRunActivity
                      key={JSON.stringify([activityKey, activityRunId])}
                      connectionId={connectionId}
                      chatId={page.chatId}
                      subChatId={page.subChatId}
                      runId={activityRunId}
                      focusHeading={() => activityHeading.current?.focus()}
                    />
                  ))}
              </DialogContent>
            </Dialog>
          )}
          {run && available.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  ref={controls}
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={waiting || pending}
                >
                  Run controls
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="top">
                {available.map((action) => (
                  <DropdownMenuItem
                    key={action}
                    onSelect={() => {
                      setInput("")
                      setSubmission(undefined)
                      update.reset()
                      setConfirm({ action, runId: run.id, version: run.version, connectionId })
                    }}
                  >
                    {runActionLabel[action]}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}
      <Dialog
        open={Boolean(action)}
        onOpenChange={(open) => {
          if (!open) {
            setConfirm(undefined)
            setInput("")
          }
        }}
      >
        <DialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            if (controls.current && !controls.current.disabled) controls.current.focus()
            else focusComposer()
          }}
        >
          {action && (
            <>
              <DialogTitle>{runActionLabel[action]}</DialogTitle>
              <DialogDescription>
                {host} · {title}
                {action === "run.pause" &&
                  " · The agent may keep working while delivery is paused."}
              </DialogDescription>
              <form
                className="space-y-3"
                onSubmit={(event) => {
                  event.preventDefault()
                  void submit().catch(() =>
                    toast.error(
                      "Could not confirm the remote action. Check the host before retrying.",
                    ),
                  )
                }}
              >
                {action === "run.steer" && (
                  <Textarea
                    aria-label="Steering message"
                    placeholder="Message for this run"
                    maxLength={10_000}
                    value={input}
                    onChange={(event) => setInput(event.target.value)}
                  />
                )}
                {action === "run.cancel" && (
                  <label className="block space-y-1 text-sm">
                    <span>One-time token from the host</span>
                    <span className="block text-xs text-muted-foreground">
                      On the host, open this chat and choose More chat actions → Approve remote
                      cancel.
                    </span>
                    <Input
                      type="password"
                      autoComplete="off"
                      maxLength={512}
                      value={input}
                      onChange={(event) => setInput(event.target.value)}
                    />
                  </label>
                )}
                {(update.error ||
                  !run ||
                  confirm?.runId !== run.id ||
                  confirm.version !== run.version) && (
                  <p role="alert" className="text-sm text-destructive">
                    {update.error?.message ?? "This run changed. Close and review the current run."}
                  </p>
                )}
                <div className="flex justify-end">
                  <Button
                    type="submit"
                    size="sm"
                    variant={action === "run.cancel" ? "destructive" : "default"}
                    disabled={!canConfirm}
                  >
                    {runActionLabel[action]}
                  </Button>
                </div>
              </form>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}

const activityStateLabel = {
  queued: "Queued",
  running: "Running",
  done: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
  unknown: "Outcome unknown",
} satisfies Record<RemoteRunActivityStep["state"], string>

function RemoteRunActivity({
  focusHeading,
  ...target
}: {
  connectionId: string
  chatId: string
  subChatId: string
  runId: string
  focusHeading: () => void
}) {
  const [offset, setOffset] = useState(0)
  const query = trpc.mobileClient.runActivity.useQuery(
    { ...target, offset },
    {
      gcTime: 0,
      placeholderData: keepPreviousData,
      retry: false,
      refetchInterval: (query) => (query.state.data?.live ? 2_500 : 15_000),
    },
  )
  const page = query.isPlaceholderData || query.isError ? undefined : query.data
  const hasMore = Boolean(page?.hasMore)
  return (
    <>
      {query.isError ? (
        <div className="flex items-center justify-between gap-2">
          <p role="alert" className="text-sm text-destructive">
            Couldn’t load run activity.
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-disabled={query.isFetching}
            onClick={(event) => {
              if (query.isFetching) return
              const button = event.currentTarget
              void query
                .refetch()
                .then((result) => {
                  if (result.isSuccess && document.activeElement === button) focusHeading()
                })
                .catch(() => console.warn("Could not refresh remote run activity"))
            }}
          >
            Retry
          </Button>
        </div>
      ) : !page || !page.steps.length ? (
        <p role="status" className="text-sm text-muted-foreground">
          {!page
            ? "Loading run activity…"
            : offset
              ? "No steps on this page."
              : page.live
                ? "No tool activity yet."
                : "No tool activity shared for this run."}
        </p>
      ) : (
        <ul
          key={offset}
          aria-label="Tool steps"
          className="min-h-0 divide-y overflow-y-auto text-sm"
        >
          {page.steps.map((step, index) => (
            <li key={offset + index} className="flex items-baseline justify-between gap-3 py-2">
              <span className="min-w-0 [overflow-wrap:anywhere]">{step.title}</span>
              <span className="shrink-0 text-xs text-muted-foreground">
                {activityStateLabel[step.state]}
              </span>
            </li>
          ))}
        </ul>
      )}
      {(offset > 0 || query.data?.hasMore) && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-disabled={!offset}
            className="aria-disabled:opacity-50"
            onClick={() => offset > 0 && setOffset(offset - remoteRunActivityPageSize)}
          >
            Earlier steps
          </Button>
          <span role="status" className="text-xs text-muted-foreground">
            Page {offset / remoteRunActivityPageSize + 1}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-disabled={!hasMore}
            className="aria-disabled:opacity-50"
            onClick={() => hasMore && setOffset(offset + remoteRunActivityPageSize)}
          >
            Later steps
          </Button>
        </div>
      )}
    </>
  )
}
