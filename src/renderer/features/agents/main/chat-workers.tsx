import { useEffect, useId, useRef, useState } from "react"
import { useSetAtom } from "jotai"
import { toast } from "sonner"
import type { inferRouterOutputs } from "@trpc/server"
import type { AppRouter } from "../../../../main/lib/trpc/routers"
import {
  ArrowLeft,
  ArrowUpRight,
  Check,
  CircleAlert,
  CirclePause,
  Clock3,
  LoaderCircle,
  X,
} from "lucide-react"
import { Button } from "../../../components/ui/button"
import { ChatMarkdownRenderer } from "../../../components/chat-markdown-renderer"
import { selectedAgentChatIdAtom } from "../../../lib/atoms"
import { trpc } from "../../../lib/trpc"

export type Workers = inferRouterOutputs<AppRouter>["agentActivity"]["childWorkers"]
export type Worker = Workers[number]

export function isWorkerRunning(state: string) {
  return ["started", "inProgress", "running", "spawnAgent", "pendingInit"].includes(state)
}

export function WorkerStatus({ state }: { state: string }) {
  const [Icon, label, color] = isWorkerRunning(state)
    ? ([
        LoaderCircle,
        "Running",
        "text-sky-700 dark:text-sky-400 motion-safe:[&>svg]:animate-spin",
      ] as const)
    : ["completed", "success"].includes(state)
      ? ([Check, "Done", "text-emerald-700 dark:text-emerald-400"] as const)
      : ["interrupted", "cancelled", "shutdown"].includes(state)
        ? ([CirclePause, "Interrupted", "text-amber-700 dark:text-amber-400"] as const)
        : ["failure", "failed", "errored", "notFound"].includes(state)
          ? ([CircleAlert, "Failed", "text-destructive"] as const)
          : ([Clock3, state === "pending" ? "Queued" : "Ready", "text-muted-foreground"] as const)
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 text-xs ${color}`}>
      <Icon className="size-3.5" aria-hidden="true" />
      {label}
    </span>
  )
}

function WorkerElapsed({ worker }: { worker: Worker }) {
  const [now, setNow] = useState(Date.now)
  const running = isWorkerRunning(worker.state)
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [running])
  const seconds = Math.max(
    0,
    Math.floor(((running ? now : worker.updatedAt) - worker.startedAt) / 1000),
  )
  return (
    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
      {seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`}
    </span>
  )
}

export function WorkerRow({
  worker,
  selected,
  onClick,
}: {
  worker: Worker
  selected?: boolean
  onClick: (button: HTMLButtonElement) => void
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      aria-pressed={selected}
      title={worker.label}
      className="h-8 w-full justify-start gap-2 px-2 aria-pressed:bg-accent aria-pressed:text-accent-foreground"
      onClick={(event) => onClick(event.currentTarget)}
    >
      <span className="min-w-0 flex-1 truncate text-left">{worker.label}</span>
      <WorkerStatus state={worker.state} />
      <WorkerElapsed worker={worker} />
    </Button>
  )
}

export function useChatWorkers({
  chatId,
  subChatId,
  live,
  open,
  enabled,
}: {
  chatId: string
  subChatId: string
  live: boolean
  open: boolean
  enabled: boolean
}) {
  const wasLive = useRef(live)
  const workers = trpc.agentActivity.childWorkers.useQuery(
    { chatId, subChatId },
    {
      enabled,
      refetchInterval: (query) =>
        live ||
        open ||
        query.state.data?.some(({ state }) => isWorkerRunning(state) || state === "pending")
          ? 2000
          : false,
      refetchIntervalInBackground: false,
    },
  )
  const { refetch } = workers
  useEffect(() => {
    if (enabled && (open || (wasLive.current && !live))) void refetch()
    wasLive.current = live
  }, [enabled, live, open, refetch])
  return workers.data ?? []
}

export function ChatWorkerPanel({
  chatId,
  subChatId,
  workers,
  selected,
  onSelect,
  onRetry,
  onClose,
}: {
  chatId: string
  subChatId: string
  workers: Workers
  selected: string
  onSelect: (workerId: string) => void
  onRetry: (worker: Worker) => Promise<void>
  onClose: () => void
}) {
  const [before, setBefore] = useState<number>()
  const [retriedId, setRetriedId] = useState<string>()
  const titleId = useId()
  const back = useRef<HTMLButtonElement>(null)
  const openLocalChat = useSetAtom(selectedAgentChatIdAtom)
  const worker = workers.find(({ id }) => id === selected) ?? workers[0]
  const running = Boolean(worker && isWorkerRunning(worker.state))
  useEffect(() => back.current?.focus(), [])
  const transcript = trpc.agentActivity.childTranscript.useQuery(
    { runId: worker?.runId ?? "", storageId: worker?.storageId ?? 1, subChatId },
    {
      enabled: Boolean(worker?.hasTranscript && !worker.localChatId),
      retry: false,
      refetchOnWindowFocus: false,
      refetchInterval: running ? 6000 : false,
    },
  )
  const local = trpc.agentActivity.localChildTranscript.useQuery(
    { chatId, subChatId, childChatId: worker?.localChatId ?? "", before },
    { enabled: Boolean(worker?.localChatId && !running), retry: false, refetchOnMount: "always" },
  )
  const visible = worker?.localChatId ? local : transcript
  const state = worker?.state
  const busy = state && (isWorkerRunning(state) || state === "pending")
  const interrupted = state && ["interrupted", "cancelled", "shutdown"].includes(state)
  const messages = visible.data?.messages ?? []
  const assignment =
    worker?.assignment?.trim() || messages.find(({ role }) => role.toLowerCase() === "user")?.text
  const progress = transcript.data?.progress || (worker?.localChatId ? worker.message : null)
  const localChatId = worker?.localChatId
  return (
    <aside
      aria-labelledby={titleId}
      className="flex min-h-0 min-w-0 flex-1 flex-col border-border/70 bg-background @[48rem]/chatpanels:w-[min(42%,28rem)] @[48rem]/chatpanels:flex-none @[48rem]/chatpanels:border-l"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <header className="flex shrink-0 items-center gap-2 px-2 py-1.5">
        <h2 id={titleId} className="order-2 flex-1 pl-1 text-sm font-medium">
          Workers
        </h2>
        <Button
          ref={back}
          type="button"
          size="icon"
          variant="ghost"
          className="order-1 size-8 @[48rem]/chatpanels:order-3"
          onClick={onClose}
        >
          <ArrowLeft size={16} aria-hidden="true" className="@[48rem]/chatpanels:hidden" />
          <X size={16} aria-hidden="true" className="hidden @[48rem]/chatpanels:block" />
          <span className="sr-only @[48rem]/chatpanels:hidden">Back to chat</span>
          <span className="sr-only hidden @[48rem]/chatpanels:inline">Close workers</span>
        </Button>
      </header>
      <nav
        aria-label="Workers"
        className="max-h-[38%] shrink-0 space-y-0.5 overflow-y-auto border-b border-border/70 px-2 pb-2"
      >
        {workers.map((item) => (
          <WorkerRow
            key={item.id}
            worker={item.id === worker?.id && state ? { ...item, state } : item}
            selected={item.id === worker?.id}
            onClick={() => {
              onSelect(item.id)
              setBefore(undefined)
            }}
          />
        ))}
      </nav>
      {worker && (
        <section aria-label={worker.label} className="flex min-h-0 flex-1 flex-col">
          <header className="flex min-w-0 items-center gap-2 px-3 py-2">
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{worker.label}</div>
              {assignment && (
                <p title={assignment} className="truncate text-xs text-muted-foreground">
                  {assignment.replace(/\s+/g, " ")}
                </p>
              )}
            </div>
            {interrupted && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={retriedId === worker.id}
                onClick={() => {
                  setRetriedId(worker.id)
                  void onRetry(worker).catch(() => {
                    setRetriedId(undefined)
                    toast.error("Could not retry worker")
                  })
                }}
              >
                Retry
              </Button>
            )}
            {localChatId && !worker.archived && (
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-8"
                aria-label="Open worker chat"
                title="Open worker chat"
                onClick={() => {
                  onClose()
                  openLocalChat(localChatId)
                }}
              >
                <ArrowUpRight size={16} aria-hidden="true" />
              </Button>
            )}
          </header>
          <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 pb-3">
            {busy ? (
              progress && (
                <p role="status" className="text-sm text-muted-foreground">
                  {progress}
                </p>
              )
            ) : (
              <>
                {visible.error && (
                  <p role="alert" className="text-sm text-destructive">
                    {visible.error.message}
                  </p>
                )}
                {state &&
                  ["completed", "success"].includes(state) &&
                  messages
                    .filter(({ role }) => role.toLowerCase() === "assistant")
                    .map((message, index) => (
                      <ChatMarkdownRenderer key={index} content={message.text} />
                    ))}
                {local.data?.before != null && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setBefore(local.data?.before ?? undefined)}
                  >
                    Older messages
                  </Button>
                )}
                {before != null && (
                  <Button variant="ghost" size="sm" onClick={() => setBefore(undefined)}>
                    Latest messages
                  </Button>
                )}
              </>
            )}
          </div>
        </section>
      )}
    </aside>
  )
}
