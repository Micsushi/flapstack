import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react"
import { Files, MessageCircleQuestion, UsersRound, X } from "lucide-react"
import { atom, useAtom } from "jotai"
import { atomFamily } from "jotai/utils"
import { DropdownMenuItem } from "../../../components/ui/dropdown-menu"
import { Button } from "../../../components/ui/button"
import { Textarea } from "../../../components/ui/textarea"
import { ChatMarkdownRenderer } from "../../../components/chat-markdown-renderer"
import { trpc, trpcClient } from "../../../lib/trpc"
import { appStore } from "../../../lib/jotai-store"
import { openAgentChatIdsAtom, selectedAgentChatIdAtom } from "../atoms"
import type { AskSideQuestion, SideQuestionMessage } from "../../../../shared/side-questions"
import { ChatFilesPanel } from "../ui/chat-files-panel"
import {
  ChatWorkerPanel,
  WorkerRetryButton,
  WorkerRow,
  isWorkerRunning,
  useChatWorkers,
  type Worker,
} from "./chat-workers"

export function sideQuestionSnapshot(
  messages: Array<{ id: string; role: string; parts?: Array<{ type: string; text?: string }> }>,
): SideQuestionMessage[] {
  let remaining = 120_000
  const snapshot: SideQuestionMessage[] = []
  for (const message of messages.slice(-100).reverse()) {
    if (message.role !== "user" && message.role !== "assistant") continue
    const text = (message.parts ?? [])
      .filter((part) => part.type === "text")
      .map((part) => part.text ?? "")
      .join("\n")
      .slice(-Math.min(24_000, remaining))
    if (text && remaining > 0) {
      snapshot.unshift({ id: message.id, role: message.role, text })
      remaining -= text.length
    }
  }
  return snapshot
}

const SideQuestionControls = createContext<{
  subChatId: string
  chatId: string
  open: boolean
  toggle: () => void
  openWithQuote: (quote: string, origin?: HTMLElement) => void
  trigger: React.RefObject<HTMLButtonElement | null>
  filesOpen: boolean
  toggleFiles: (trigger: HTMLButtonElement) => void
  workersOpen: boolean
  workerCount: number
  runningWorkers: number
  workersByMessage: Map<string, Worker[]>
  interruptedWorker: Worker | undefined
  openWorker: (id: string, button: HTMLButtonElement) => void
  toggleWorkers: (trigger: HTMLButtonElement) => void
} | null>(null)
const selectedWorkerByConversation = atomFamily((_subChatId: string) => atom(""))

export function useSideQuestionControls() {
  return useContext(SideQuestionControls)
}

export function SideQuestionTrigger({
  inMenu = false,
  menuTrigger,
}: {
  inMenu?: boolean
  menuTrigger?: RefObject<HTMLButtonElement | null>
}) {
  const controls = useContext(SideQuestionControls)
  if (!controls) return null
  if (inMenu)
    return (
      <DropdownMenuItem
        onSelect={() =>
          requestAnimationFrame(() => {
            if (menuTrigger?.current) controls.trigger.current = menuTrigger.current
            controls.toggle()
          })
        }
      >
        <MessageCircleQuestion className="size-4" /> Side question
      </DropdownMenuItem>
    )
  return (
    <Button
      variant="ghost"
      size="sm"
      ref={controls.trigger}
      aria-expanded={controls.open}
      onClick={(event) => {
        controls.trigger.current = event.currentTarget
        controls.toggle()
      }}
    >
      <MessageCircleQuestion className="size-4" /> Side question
    </Button>
  )
}

export function ChatFilesTrigger({
  menuTrigger,
}: {
  menuTrigger?: RefObject<HTMLButtonElement | null>
}) {
  const controls = useSideQuestionControls()
  if (!controls) return null
  if (menuTrigger) {
    return (
      <DropdownMenuItem
        onSelect={() =>
          requestAnimationFrame(() => {
            if (menuTrigger.current) controls.toggleFiles(menuTrigger.current)
          })
        }
      >
        <Files className="size-4" aria-hidden="true" /> Chat files
      </DropdownMenuItem>
    )
  }
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-label="Chat files"
      aria-expanded={controls.filesOpen}
      title="Chat files"
      onClick={(event) => controls.toggleFiles(event.currentTarget)}
    >
      <Files className="size-4" aria-hidden="true" />
      <span className="hidden @[42rem]/chat-title:inline">Chat files</span>
    </Button>
  )
}

export function InlineChatWorkers({ messageId }: { messageId: string }) {
  const controls = useSideQuestionControls()
  const workers = controls?.workersByMessage.get(messageId)
  if (!workers?.length) return null
  return (
    <div className="mb-2 min-w-0 space-y-0.5" aria-label="Started workers">
      {workers.map((worker) => (
        <WorkerRow
          key={worker.id}
          worker={worker}
          showResult
          onClick={(button) => controls?.openWorker(worker.id, button)}
        />
      ))}
    </div>
  )
}

export function InterruptedWorkerNotice() {
  const controls = useSideQuestionControls()
  const worker = controls?.interruptedWorker
  if (!worker || !controls || controls.workersOpen) return null
  return (
    <div className="mx-1 space-y-2 rounded-lg border border-amber-500/35 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">
      <p>Interrupted when the engine restarted</p>
      <WorkerRetryButton
        worker={worker}
        chatId={controls.chatId}
        subChatId={controls.subChatId}
        onStarted={(id) => {
          const trigger = document.activeElement
          if (trigger instanceof HTMLButtonElement) controls.openWorker(id, trigger)
        }}
      />
    </div>
  )
}

export function ChatWorkersTrigger() {
  const controls = useContext(SideQuestionControls)
  if (!controls?.workerCount) return null
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-expanded={controls.workersOpen}
      className="gap-1.5"
      data-workers-trigger
      onClick={(event) => controls.toggleWorkers(event.currentTarget)}
    >
      <UsersRound className="size-4" aria-hidden="true" />
      Workers{controls.runningWorkers > 0 && ` · ${controls.runningWorkers} running`}
    </Button>
  )
}

export function SideQuestionWorkspace({
  subChatId,
  messages,
  chatId,
  taskId,
  worktreePath,
  workersEnabled,
  workersLive,
  children,
}: {
  subChatId: string
  messages: Array<Parameters<typeof sideQuestionSnapshot>[0][number] & { metadata?: unknown }>
  chatId: string
  taskId?: string | null
  worktreePath?: string | null
  workersEnabled: boolean
  workersLive: boolean
  children: ReactNode
}) {
  const [panel, setPanel] = useState<"files" | "question" | "workers" | null>(null)
  const [selectedWorker, setSelectedWorker] = useAtom(selectedWorkerByConversation(subChatId))
  const [selection, setSelection] = useState<{ quote: string } | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const filesTrigger = useRef<HTMLButtonElement>(null)
  const workersTrigger = useRef<HTMLButtonElement>(null)
  const workerKeyboardFocus = useRef(false)
  const quoteOrigin = useRef<HTMLElement | undefined>(undefined)
  const workspace = useRef<HTMLDivElement>(null)
  const workers = useChatWorkers({
    chatId,
    subChatId,
    live: workersLive,
    open: panel === "workers",
    enabled: workersEnabled,
  })
  const workersByMessage = useMemo(() => {
    const byMessage = new Map<string, Worker[]>()
    const byRun = new Map<string, string>()
    const byItem = new Map<string, string>()
    for (const message of messages) {
      if (message.role !== "assistant") continue
      const meta = message.metadata as { runId?: string } | undefined
      if (meta?.runId) byRun.set(meta.runId, message.id)
      for (const part of message.parts ?? []) {
        const id = (part as { toolCallId?: string }).toolCallId
        if (id) byItem.set(id, message.id)
      }
    }
    for (const worker of workers) {
      const id =
        (worker.itemId ? byItem.get(worker.itemId) : undefined) ??
        byRun.get(worker.anchorRunId) ??
        worker.promptMessageId
      if (!id) continue
      const group = byMessage.get(id) ?? []
      group.push(worker)
      byMessage.set(id, group)
    }
    return byMessage
  }, [messages, workers])
  const consumeSelection = useCallback((applied: { quote: string }) => {
    setSelection((current) => (current === applied ? null : current))
  }, [])
  return (
    <div
      ref={workspace}
      data-side-question-chat={subChatId}
      className="relative flex min-h-0 min-w-0 flex-1 @container/chatpanels"
    >
      <div
        className={`${panel === "workers" ? "hidden @[48rem]/chatpanels:flex" : panel ? "hidden md:flex" : "flex"} min-h-0 min-w-0 flex-1 flex-col`}
      >
        <SideQuestionControls.Provider
          value={{
            subChatId,
            chatId,
            open: panel === "question",
            toggle: () => setPanel((current) => (current === "question" ? null : "question")),
            openWithQuote: (quote, origin) => {
              quoteOrigin.current = origin
              setSelection({ quote })
              setPanel("question")
            },
            trigger,
            filesOpen: panel === "files",
            toggleFiles: (button) => {
              filesTrigger.current = button
              setPanel((current) => (current === "files" ? null : "files"))
            },
            workersOpen: panel === "workers",
            workerCount: workers.length,
            runningWorkers: workers.filter((worker) => isWorkerRunning(worker.state)).length,
            workersByMessage,
            interruptedWorker: workers.find(({ interruptedByRestart }) => interruptedByRestart),
            openWorker: (id, button) => {
              workersTrigger.current = button
              workerKeyboardFocus.current = button.matches(":focus-visible")
              setSelectedWorker(id)
              setPanel("workers")
            },
            toggleWorkers: (button) => {
              workersTrigger.current = button
              workerKeyboardFocus.current = button.matches(":focus-visible")
              setPanel((current) => (current === "workers" ? null : "workers"))
            },
          }}
        >
          {children}
        </SideQuestionControls.Provider>
      </div>
      {panel === "files" && (
        <ChatFilesPanel
          chatId={chatId}
          taskId={taskId}
          worktreePath={worktreePath}
          messages={messages}
          onClose={() => {
            setPanel(null)
            requestAnimationFrame(() => filesTrigger.current?.focus())
          }}
        />
      )}
      {panel === "workers" && (
        <ChatWorkerPanel
          chatId={chatId}
          subChatId={subChatId}
          workers={workers}
          selected={selectedWorker}
          focusOnOpen={workerKeyboardFocus.current}
          onSelect={setSelectedWorker}
          onClose={() => {
            setPanel(null)
            if (!workerKeyboardFocus.current) return
            requestAnimationFrame(() => {
              const target = workersTrigger.current
              if (target?.isConnected && target.getClientRects().length) target.focus()
              else
                workspace.current
                  ?.querySelector<HTMLButtonElement>("button[aria-expanded][data-workers-trigger]")
                  ?.focus()
            })
          }}
        />
      )}
      {panel === "question" && (
        <SideQuestionPanel
          key={subChatId}
          subChatId={subChatId}
          messages={messages}
          selection={selection}
          onSelectionApplied={consumeSelection}
          onClose={() => {
            setPanel(null)
            const origin = quoteOrigin.current
            quoteOrigin.current = undefined
            requestAnimationFrame(() => {
              const target = origin?.isConnected
                ? origin
                : trigger.current?.isConnected
                  ? trigger.current
                  : workspace.current?.querySelector<HTMLButtonElement>(
                      'button[aria-label="More chat actions"]',
                    )
              target?.focus()
            })
          }}
        />
      )}
    </div>
  )
}

type SideQuestionDraft = { text: string; quote?: string; request?: AskSideQuestion }

function readDraft(key: string): SideQuestionDraft {
  try {
    return JSON.parse(localStorage.getItem(key) || "null") ?? { text: "" }
  } catch {
    return { text: "" }
  }
}

export function SideQuestionPanel({
  subChatId,
  messages,
  onClose,
  selection,
  onSelectionApplied,
  remote,
}: {
  subChatId: string
  messages: Parameters<typeof sideQuestionSnapshot>[0]
  onClose: () => void
  selection?: { quote: string } | null
  onSelectionApplied?: (selection: { quote: string }) => void
  remote?: {
    draftKey: string
    connectionId: string
    chatId: string
    canWrite: boolean
    onPromote?: (chatId: string) => void
  }
}) {
  const key = `flapstack:side-question:${remote?.draftKey ?? subChatId}`
  const [draft, setDraft] = useState(() => readDraft(key))
  const draftRef = useRef(draft)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const conversation = useRef<HTMLDivElement>(null)
  const followLatest = useRef(true)
  const utils = trpc.useUtils()
  const localList = trpc.sideQuestions.list.useQuery(
    { subChatId },
    { enabled: !remote, refetchInterval: 1_000 },
  )
  const remoteInput = {
    connectionId: remote?.connectionId ?? "",
    chatId: remote?.chatId ?? "",
    subChatId,
  }
  const remoteList = trpc.mobileClient.sideQuestionList.useQuery(remoteInput, {
    enabled: Boolean(remote),
    refetchInterval: (query) =>
      query.state.data?.entries.some((entry) => entry.status === "running") ? 2_500 : 15_000,
    retry: false,
  })
  const [history, setHistory] = useState<{
    entries: NonNullable<typeof remoteList.data>["entries"]
    before: number | null
  }>()
  const list = remote ? remoteList : localList
  const currentEntries = remote ? remoteList.data?.entries : localList.data
  const entries = [
    ...(history?.entries.filter((item) => !currentEntries?.some((entry) => entry.id === item.id)) ??
      []),
    ...(currentEntries ?? []),
  ]
  const before = history ? history.before : remoteList.data?.before
  useEffect(() => {
    if (!remoteList.data) return
    const { entries: latestEntries } = remoteList.data
    setHistory((loaded) =>
      loaded
        ? {
            ...loaded,
            entries: [
              ...new Map(
                [...loaded.entries, ...latestEntries].map((entry) => [entry.id, entry]),
              ).values(),
            ],
          }
        : loaded,
    )
  }, [remoteList.data])
  const canWrite = remote?.canWrite ?? true
  const running = entries.find((entry) => entry.status === "running")
  const latest = entries.at(-1)
  useEffect(() => {
    if (followLatest.current && conversation.current)
      conversation.current.scrollTop = conversation.current.scrollHeight
  }, [entries.length, latest?.answer, latest?.status])
  useEffect(() => {
    input.current?.focus()
  }, [])
  const saveDraft = useCallback(
    (next: SideQuestionDraft) => {
      try {
        localStorage.setItem(key, JSON.stringify(next))
        draftRef.current = next
        setDraft(next)
      } catch {
        setError("Could not save this draft. Keep this panel open and try again.")
      }
    },
    [key],
  )
  useEffect(() => {
    if (!selection) return
    saveDraft({ text: draftRef.current.text, quote: selection.quote })
    onSelectionApplied?.(selection)
    input.current?.focus()
  }, [onSelectionApplied, saveDraft, selection])
  const refresh = () =>
    remote ? remoteList.refetch() : utils.sideQuestions.list.invalidate({ subChatId })
  const action = async (operation: () => Promise<unknown>) => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError(null)
    try {
      await operation()
      await refresh()
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : "Could not complete this action. Try again.",
      )
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }
  const send = () =>
    action(async () => {
      const current = draftRef.current
      if (!canWrite || !current.text.trim() || running) return
      const remotePage = remote
        ? await trpcClient.mobileClient.sideQuestionList.query({
            ...remoteInput,
            requestId: current.request?.requestId,
          })
        : undefined
      const refreshed =
        remotePage?.entries ?? (await trpcClient.sideQuestions.list.query({ subChatId }))
      const accepted =
        remotePage?.accepted ??
        (current.request && refreshed.some((entry) => entry.id === current.request!.requestId))
      const currentThread = refreshed.at(-1)
      const request: AskSideQuestion = accepted
        ? current.request!
        : {
            subChatId,
            requestId: current.request?.requestId ?? crypto.randomUUID(),
            question: current.text.trim(),
            quote: current.quote,
            ...(currentThread && !currentThread.promotedChatId
              ? { threadId: currentThread.threadId }
              : {}),
            ...(!remote
              ? {
                  visibleMessages: sideQuestionSnapshot(messages),
                  visibleContextTruncated:
                    messages.length > 100 ||
                    messages.some(
                      (message) =>
                        (message.parts ?? [])
                          .filter((part) => part.type === "text")
                          .reduce((total, part) => total + (part.text?.length ?? 0), 0) > 24_000,
                    ) ||
                    messages.reduce(
                      (total, message) =>
                        total +
                        (message.parts ?? [])
                          .filter((part) => part.type === "text")
                          .reduce((n, part) => n + (part.text?.length ?? 0), 0),
                      0,
                    ) > 120_000,
                }
              : {}),
          }
      if (draftRef.current === current) {
        localStorage.setItem(key, JSON.stringify({ ...current, request }))
        draftRef.current = { ...current, request }
      }
      if (remote) {
        await trpcClient.mobileClient.sideQuestion.mutate({
          ...remoteInput,
          operation: "ask",
          requestId: request.requestId,
          threadId: request.threadId,
          question: request.question,
        })
      } else await trpcClient.sideQuestions.ask.mutate(request)
      const stored = readDraft(key)
      if (stored.text === current.text && stored.request?.requestId === request.requestId) {
        localStorage.setItem(key, JSON.stringify({ text: "" }))
        if (draftRef.current.text === current.text) {
          draftRef.current = { text: "" }
          setDraft({ text: "" })
        }
      }
    })
  const requestSend = () => {
    void send().catch(() => setError("Could not send this question. Try again."))
  }
  const openChat = async (id: string) => {
    if (remote) {
      const result = await trpcClient.mobileClient.sideQuestion.mutate({
        ...remoteInput,
        operation: "promote",
        id,
      })
      if ("chatId" in result) remote.onPromote?.(result.chatId)
      return
    }
    const result = await trpcClient.sideQuestions.promote.mutate({ subChatId, id })
    await utils.chats.list.invalidate()
    appStore.set(openAgentChatIdsAtom, (current) =>
      current.includes(result.chatId) ? current : [...current, result.chatId],
    )
    appStore.set(selectedAgentChatIdAtom, result.chatId)
  }
  const changeQuestion = (operation: "cancel" | "retry", id: string) =>
    remote
      ? trpcClient.mobileClient.sideQuestion.mutate({ ...remoteInput, operation, id })
      : trpcClient.sideQuestions[operation].mutate({ subChatId, id })
  return (
    <aside
      aria-label="Side question"
      className={`absolute inset-0 z-20 flex min-h-0 min-w-0 flex-col border-l border-border bg-background ${remote ? "@[48rem]/chatpanels:static @[48rem]/chatpanels:w-[360px] @[48rem]/chatpanels:max-w-[45%] @[48rem]/chatpanels:shrink-0" : "md:static md:w-[360px] md:max-w-[45%] md:shrink-0"}`}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <header className="flex shrink-0 items-center justify-between border-b border-border px-4 py-2">
        <h2 className="text-sm font-medium">Side question</h2>
        <Button variant="ghost" size="icon" aria-label="Close side question" onClick={onClose}>
          <X className="size-4" />
        </Button>
      </header>
      <div
        ref={conversation}
        className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
        aria-label="Side conversation"
        onScroll={(event) => {
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget
          followLatest.current = scrollHeight - scrollTop - clientHeight < 60
        }}
      >
        {list.isLoading && (
          <p role="status" className="text-sm text-muted-foreground">
            Loading…
          </p>
        )}
        {list.error && (
          <div role="alert" className="text-sm">
            <p>{list.error.message}</p>
            <Button variant="outline" size="sm" onClick={() => void list.refetch()}>
              Retry
            </Button>
          </div>
        )}
        {before != null && (
          <Button
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => {
              followLatest.current = false
              void action(async () => {
                const page = await trpcClient.mobileClient.sideQuestionList.query({
                  ...remoteInput,
                  before,
                })
                setHistory((older) => ({
                  entries: [
                    ...new Map(
                      [...page.entries, ...(older?.entries ?? []), ...(currentEntries ?? [])].map(
                        (entry) => [entry.id, entry],
                      ),
                    ).values(),
                  ],
                  before: page.before,
                }))
              }).catch(() => setError("Could not load earlier questions. Try again."))
            }}
          >
            Earlier questions
          </Button>
        )}
        {entries.map((entry) => (
          <article key={entry.id} className="mb-6 space-y-3">
            {entry.quote && (
              <blockquote className="max-h-24 overflow-auto border-l pl-3 text-xs text-muted-foreground whitespace-pre-wrap break-words">
                {entry.quote}
              </blockquote>
            )}
            <p className="whitespace-pre-wrap break-words rounded-lg bg-muted px-3 py-2 text-sm">
              {entry.question}
            </p>
            {entry.answer && <ChatMarkdownRenderer content={entry.answer} size="sm" />}
            {entry.status === "running" && (
              <div className="flex items-center justify-between">
                <span role="status" className="text-sm text-muted-foreground">
                  Answering…
                </span>
                {canWrite && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => void action(() => changeQuestion("cancel", entry.id))}
                  >
                    Stop
                  </Button>
                )}
              </div>
            )}
            {(entry.status === "failed" || entry.status === "cancelled") && (
              <div className="space-y-2">
                <p role="status" className="text-sm text-muted-foreground">
                  {entry.error || "Stopped"}
                </p>
                {canWrite && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy || !!running}
                    onClick={() => void action(() => changeQuestion("retry", entry.id))}
                  >
                    Retry
                  </Button>
                )}
              </div>
            )}
            {canWrite &&
              (!remote || remote.onPromote) &&
              entry.status === "completed" &&
              entry.id === latest?.id && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void action(() => openChat(entry.id))}
                >
                  {entry.promotedChatId ? "Open chat" : "Continue in new chat"}
                </Button>
              )}
          </article>
        ))}
      </div>
      {(canWrite || error) && (
        <form
          className="shrink-0 space-y-2 border-t border-border p-3"
          onSubmit={(event) => {
            event.preventDefault()
            requestSend()
          }}
        >
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {draft.quote && (
            <div className="flex items-start gap-2 rounded-md border p-2">
              <blockquote
                aria-label="Selected quote"
                className="max-h-24 min-w-0 flex-1 overflow-auto whitespace-pre-wrap break-words text-xs text-muted-foreground"
              >
                {draft.quote}
              </blockquote>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Remove selected quote"
                className="size-7 shrink-0"
                onClick={() => {
                  saveDraft({ text: draftRef.current.text })
                  input.current?.focus()
                }}
              >
                <X className="size-3.5" />
              </Button>
            </div>
          )}
          <Textarea
            ref={input}
            aria-label="Ask a side question"
            placeholder="Ask a question…"
            maxLength={remote ? 8_000 : 12_000}
            value={draft.text}
            onChange={(event) =>
              saveDraft({ text: event.target.value, quote: draftRef.current.quote })
            }
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                event.preventDefault()
                requestSend()
              }
            }}
            className="max-h-40 resize-y"
          />
          <div className="flex justify-end">
            <Button
              size="sm"
              type="submit"
              disabled={busy || !!running || !draft.text.trim() || list.isLoading || !!list.error}
            >
              {busy ? "Sending…" : "Send"}
            </Button>
          </div>
        </form>
      )}
    </aside>
  )
}
