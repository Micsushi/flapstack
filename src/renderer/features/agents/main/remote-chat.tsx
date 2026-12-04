import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import type { inferRouterOutputs } from "@trpc/server"
import type { AppRouter } from "../../../../main/lib/trpc/routers"
import { atom, useAtom, useSetAtom } from "jotai"
import { ArrowLeft, Paperclip, UsersRound, X } from "lucide-react"
import { toast } from "sonner"
import { Button } from "../../../components/ui/button"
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
  const [showWorkers, setShowWorkers] = useState(false)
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
  const title =
    selected?.conversations.find((item) => item.id === selected.subChatId)?.name ??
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

  const workers = selected?.workers ?? []
  const worker = workers.find(({ id }) => id === selectedWorker) ?? workers[0]
  const runningWorkers = workers.filter(({ state }) => isWorkerRunning(state)).length
  return (
    <section
      className="flex h-full min-h-0 min-w-0 flex-1 bg-background @container/chatpanels"
      aria-label="Remote chat"
    >
      <div
        className={`${showWorkers ? "hidden @[48rem]/chatpanels:flex" : "flex"} min-h-0 min-w-0 flex-1 flex-col`}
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
                      onClick={() => setShowWorkers((open) => !open)}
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
            <span role="status" className="truncate text-xs text-muted-foreground">
              {target.host} · {connection}
            </span>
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
                {worker.result && <ChatMarkdownRenderer content={worker.result} />}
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
