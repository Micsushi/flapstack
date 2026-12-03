import { useEffect, useId, useRef, useState } from "react"
import { useSetAtom } from "jotai"
import type { inferRouterOutputs } from "@trpc/server"
import type { AppRouter } from "../../../../main/lib/trpc/routers"
import { ArrowUpRight, RotateCw, X } from "lucide-react"
import { Button } from "../../../components/ui/button"
import { selectedAgentChatIdAtom } from "../../../lib/atoms"
import { trpc } from "../../../lib/trpc"

type Workers = inferRouterOutputs<AppRouter>["agentActivity"]["childWorkers"]

function workerStatusLabel(state: string) {
  if (["started", "inProgress", "running"].includes(state)) return "Running"
  if (state === "completed" || state === "success") return "Done"
  return state.charAt(0).toUpperCase() + state.slice(1)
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
}): { data: Workers | undefined; refetch: () => Promise<unknown> } {
  const wasLive = useRef(live)
  const workers = trpc.agentActivity.childWorkers.useQuery(
    { chatId, subChatId },
    { enabled, refetchInterval: live || open ? 2500 : false, refetchIntervalInBackground: false },
  )
  const { refetch: refreshWorkers } = workers
  useEffect(() => {
    if (enabled && wasLive.current && !live) void refreshWorkers()
    wasLive.current = live
  }, [enabled, live, refreshWorkers])
  return { data: workers.data, refetch: refreshWorkers }
}

export function ChatWorkerPanel({
  chatId,
  subChatId,
  workers,
  onClose,
}: {
  chatId: string
  subChatId: string
  workers: Workers
  onClose: () => void
}) {
  const [selected, setSelected] = useState("")
  const [before, setBefore] = useState<number>()
  const titleId = useId()
  const close = useRef<HTMLButtonElement>(null)
  const openLocalChat = useSetAtom(selectedAgentChatIdAtom)
  const worker = workers.find((item) => item.id === selected) ?? workers[0]
  useEffect(() => close.current?.focus(), [])
  const transcript = trpc.agentActivity.childTranscript.useQuery(
    { runId: worker?.runId ?? "", storageId: worker?.storageId ?? 1, subChatId },
    {
      enabled: Boolean(worker?.hasTranscript) && !worker?.localChatId,
      retry: false,
      refetchOnWindowFocus: false,
    },
  )
  const local = trpc.agentActivity.localChildTranscript.useQuery(
    { chatId, subChatId, childChatId: worker?.localChatId ?? "", before },
    { enabled: Boolean(worker?.localChatId), retry: false, refetchOnWindowFocus: false },
  )
  const visible = worker?.localChatId ? local : transcript
  const messages = visible.data?.messages ?? []
  const assignment = worker?.assignment?.trim()
  const hasMessage = (text: string) => messages.some((message) => message.text.trim() === text)
  const brief = assignment && !hasMessage(assignment) ? assignment : null
  const update = messages.length ? undefined : worker?.message?.trim()
  const localChatId = worker?.localChatId
  return (
    <aside
      aria-labelledby={titleId}
      className="flex min-h-0 min-w-0 flex-1 flex-col border-border/70 bg-background md:w-[min(42%,28rem)] md:flex-none md:border-l"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <header className="flex shrink-0 items-center justify-between gap-2 px-3 py-1.5">
        <h2 id={titleId} className="text-sm font-medium">
          Workers
        </h2>
        <div className="flex items-center">
          {worker?.hasTranscript && (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              className="size-8"
              aria-label="Refresh conversation"
              title="Refresh conversation"
              disabled={visible.isFetching}
              onClick={() => void visible.refetch()}
            >
              <RotateCw aria-hidden="true" className="size-4" />
            </Button>
          )}
          {localChatId && !worker?.archived && (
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
              <ArrowUpRight aria-hidden="true" className="size-4" />
            </Button>
          )}
          <Button
            ref={close}
            type="button"
            size="icon"
            variant="ghost"
            className="size-8"
            aria-label="Close workers"
            title="Close workers"
            onClick={onClose}
          >
            <X aria-hidden="true" className="size-4" />
          </Button>
        </div>
      </header>
      <nav
        aria-label="Workers in this chat"
        className="max-h-[38%] shrink-0 space-y-0.5 overflow-y-auto border-b border-border/70 px-2 pb-2"
      >
        {workers.map((item) => (
          <Button
            variant="ghost"
            type="button"
            aria-pressed={worker?.id === item.id}
            className="h-auto min-h-9 w-full justify-between gap-2 px-2 py-1.5 aria-pressed:bg-accent"
            key={item.id}
            onClick={() => {
              setSelected(item.id)
              setBefore(undefined)
            }}
          >
            <span className="min-w-0 truncate text-left" title={item.label}>
              {item.label}
            </span>
            <span className="shrink-0 text-xs text-muted-foreground">
              {workerStatusLabel(
                item.id === worker?.id && transcript.data?.state
                  ? transcript.data.state
                  : item.state,
              )}
            </span>
          </Button>
        ))}
      </nav>
      {worker && (
        <section
          aria-label="Worker conversation"
          className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3"
        >
          {transcript.data?.state === "interrupted" && (
            <p role="status" className="text-sm text-muted-foreground">
              Interrupted. Ask the parent chat to retry.
            </p>
          )}
          {visible.isLoading && (
            <p role="status" className="text-sm text-muted-foreground">
              Loading…
            </p>
          )}
          {visible.error && <p role="alert">{visible.error.message}</p>}
          {messages.map((message, i) => (
            <p
              key={i}
              className={`whitespace-pre-wrap break-words text-sm leading-relaxed ${message.role.toLowerCase() === "user" ? "rounded-md bg-muted px-2 py-1.5" : ""}`}
            >
              <span className="sr-only">{message.role}: </span>
              {message.text}
            </p>
          ))}
          {update && update !== assignment && (
            <p className="whitespace-pre-wrap break-words text-sm">{update}</p>
          )}
          {brief && (
            <details key={worker.id} className="text-xs text-muted-foreground">
              <summary className="cursor-pointer">Task</summary>
              <p className="mt-1 whitespace-pre-wrap break-words">{brief}</p>
            </details>
          )}
          {worker.localChatId && local.data?.before != null && (
            <button
              type="button"
              className="text-sm underline"
              onClick={() => setBefore(local.data?.before ?? undefined)}
            >
              Older messages
            </button>
          )}
          {worker.localChatId && before != null && (
            <button
              type="button"
              className="text-sm underline"
              onClick={() => setBefore(undefined)}
            >
              Latest messages
            </button>
          )}
          {!worker.hasTranscript && <p className="text-xs text-muted-foreground">Status only</p>}
          {worker.hasTranscript &&
            !messages.length &&
            !update &&
            !visible.isLoading &&
            !visible.error &&
            transcript.data?.state !== "interrupted" && (
              <p className="text-xs text-muted-foreground">No messages yet</p>
            )}
        </section>
      )}
    </aside>
  )
}
