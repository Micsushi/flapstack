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
export type WorkerRowView = Pick<
  Worker,
  "label" | "state" | "progress" | "result" | "failure" | "startedAt" | "updatedAt" | "attempt"
>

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
        : ["failure", "failed", "errored", "notFound", "error"].includes(state)
          ? ([CircleAlert, "Failed", "text-destructive"] as const)
          : ([Clock3, state === "pending" ? "Queued" : "Ready", "text-muted-foreground"] as const)
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 text-xs ${color}`}>
      <Icon className="size-3.5" aria-hidden="true" />
      {label}
    </span>
  )
}

function WorkerElapsed({ worker }: { worker: WorkerRowView }) {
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

export function workerPreview(detail: string): string {
  const lines = detail
    .replace(/(^|[ \t]+)(\|[^\r\n]+?\|)[ \t]+(?=\|[ \t]*:?-{2,})/, "\n$2\n")
    .split(/\r?\n/)
  for (const line of lines) {
    if (/^\s*(?:```|~~~|[|:\s-]+$)/.test(line)) continue
    const preview = line
      .replace(/^\s{0,3}#{1,6}\s+|\s+#+\s*$/g, "")
      .replace(
        /(`+)(.+?)\1|!?\[([^\]]+)\]\((?:[^()]|\([^()]*\))*\)|[*|]+|(?<!\w)(_{1,2})(\S.*?)\4(?!\w)/g,
        (match, _ticks, code, link, _underscores, emphasis) => {
          if (code !== undefined) return code
          if (link !== undefined || emphasis !== undefined) return workerPreview(link ?? emphasis)
          return match.includes("|") ? " " : ""
        },
      )
      .replace(/\s+/g, " ")
      .trim()
    if (preview) return preview
  }
  return ""
}

export function WorkerRow({
  worker,
  selected,
  showResult,
  onClick,
}: {
  worker: WorkerRowView
  selected?: boolean
  showResult?: boolean
  onClick: (button: HTMLButtonElement) => void
}) {
  const detail = isWorkerRunning(worker.state) ? worker.progress : (worker.result ?? worker.failure)
  return (
    <Button
      type="button"
      variant="ghost"
      aria-pressed={selected}
      title={worker.label}
      className="h-auto min-h-8 w-full min-w-0 justify-start gap-2 px-2 aria-pressed:bg-accent aria-pressed:text-accent-foreground"
      onClick={(event) => onClick(event.currentTarget)}
    >
      <span className="min-w-0 flex-1 text-left">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate">{worker.label}</span>
          {worker.attempt > 1 && (
            <span className="shrink-0 text-xs font-normal text-muted-foreground">
              Attempt {worker.attempt}
            </span>
          )}
        </span>
        {showResult && detail && (
          <span className="block truncate text-xs font-normal text-muted-foreground">
            {workerPreview(detail)}
          </span>
        )}
      </span>
      <WorkerStatus state={worker.state} />
      <WorkerElapsed worker={worker} />
    </Button>
  )
}

export function WorkerRetryButton({
  worker,
  chatId,
  subChatId,
  onStarted,
}: {
  worker: Worker
  chatId: string
  subChatId: string
  onStarted: (workerId: string) => void
}) {
  const utils = trpc.useUtils()
  const retry = trpc.agentActivity.retryChildWorker.useMutation({
    onSuccess: async ({ workerId }) => {
      await utils.agentActivity.childWorkers.invalidate({ chatId, subChatId })
      onStarted(workerId)
    },
    onError: (error) => toast.error(error.message),
  })
  const unavailable = worker.retryUnavailableReason
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={Boolean(unavailable) || retry.isPending}
        onClick={() => retry.mutate({ chatId, subChatId, workerId: worker.id })}
      >
        {retry.isPending ? "Retrying…" : "Retry"}
      </Button>
      {unavailable && <span className="text-xs">{unavailable}</span>}
    </div>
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
    if (enabled && (open || (wasLive.current && !live))) {
      void refetch().catch(() => console.warn("Could not refresh chat workers"))
    }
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
  onClose,
  focusOnOpen = false,
}: {
  chatId: string
  subChatId: string
  workers: Workers
  selected: string
  onSelect: (workerId: string) => void
  onClose: () => void
  focusOnOpen?: boolean
}) {
  const [before, setBefore] = useState<number>()
  const titleId = useId()
  const back = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (focusOnOpen) back.current?.focus()
  }, [focusOnOpen])
  const openLocalChat = useSetAtom(selectedAgentChatIdAtom)
  const worker = workers.find(({ id }) => id === selected) ?? workers[0]
  const running = Boolean(worker && isWorkerRunning(worker.state))
  const transcript = trpc.agentActivity.childTranscript.useQuery(
    { runId: worker?.runId ?? "", storageId: worker?.storageId ?? 1, subChatId },
    {
      enabled: Boolean(
        worker?.hasTranscript && !worker.localChatId && (!running || !worker.progress),
      ),
      retry: false,
      refetchOnWindowFocus: false,
      refetchInterval: running ? 3000 : false,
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
  const failed = state && ["failure", "failed", "errored", "notFound", "error"].includes(state)
  const messages = visible.data?.messages ?? []
  const assignment =
    worker?.assignment?.trim() || messages.find(({ role }) => role.toLowerCase() === "user")?.text
  const assignmentLabel = assignment
    ?.replace(/^# Cross-provider delegated task\s+/, "")
    .split("\n\n# Imported visible history context")[0]
    ?.replace(/\s+/g, " ")
  const progress = worker?.progress ?? transcript.data?.progress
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
              {assignmentLabel && (
                <p title={assignmentLabel} className="truncate text-xs text-muted-foreground">
                  {assignmentLabel}
                </p>
              )}
            </div>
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
            {interrupted && (
              <div className="space-y-2 rounded-lg border border-amber-500/35 bg-amber-500/10 p-2 text-amber-800 dark:text-amber-300">
                <p className="text-sm">
                  {worker.interruptedByRestart
                    ? "Interrupted when the engine restarted"
                    : "Interrupted before the worker finished"}
                </p>
                <WorkerRetryButton
                  worker={worker}
                  chatId={chatId}
                  subChatId={subChatId}
                  onStarted={onSelect}
                />
              </div>
            )}
            {failed && (
              <div className="space-y-2 rounded-lg border border-destructive/35 bg-destructive/10 p-2 text-destructive">
                <p className="break-words text-sm">
                  {worker.failure || "The worker did not report a failure reason."}
                </p>
                <WorkerRetryButton
                  worker={worker}
                  chatId={chatId}
                  subChatId={subChatId}
                  onStarted={onSelect}
                />
              </div>
            )}
            {!failed && worker.previousFailure && (
              <p className="break-words text-xs text-muted-foreground">
                Earlier attempt failed. {worker.previousFailure}
              </p>
            )}
            {busy ? (
              progress && (
                <p role="status" className="text-sm text-muted-foreground">
                  {progress}
                </p>
              )
            ) : (
              <>
                {visible.error && !interrupted && !failed && (
                  <p role="alert" className="text-sm text-destructive">
                    {visible.error.message}
                  </p>
                )}
                {state &&
                  ["completed", "success"].includes(state) &&
                  messages
                    .filter(({ role }) => role.toLowerCase() === "assistant")
                    .map((message, index) => (
                      <ChatMarkdownRenderer key={index} content={message.text} wrapInlineCode />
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
