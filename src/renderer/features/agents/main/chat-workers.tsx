import { useState } from "react"
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "../../../components/ui/dialog"
import { trpc } from "../../../lib/trpc"

export function ChatWorkers({
  chatId,
  subChatId,
  live,
}: {
  chatId: string
  subChatId: string
  live: boolean
}) {
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState("")
  const [before, setBefore] = useState<number>()
  const workers = trpc.agentActivity.childWorkers.useQuery(
    { chatId, subChatId },
    { refetchInterval: live ? 2500 : false, refetchIntervalInBackground: false },
  )
  const worker = workers.data?.find((item) => item.id === selected)
  const transcript = trpc.agentActivity.childTranscript.useQuery(
    { runId: worker?.runId ?? "", storageId: worker?.storageId ?? 1, subChatId },
    {
      enabled: open && Boolean(worker?.hasTranscript) && !worker?.localChatId,
      retry: false,
      refetchOnWindowFocus: false,
    },
  )
  const local = trpc.agentActivity.localChildTranscript.useQuery(
    { chatId, subChatId, childChatId: worker?.localChatId ?? "", before },
    { enabled: open && Boolean(worker?.localChatId), retry: false, refetchOnWindowFocus: false },
  )
  const visible = worker?.localChatId ? local : transcript
  if (!workers.data?.length) return null
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button type="button" className="rounded px-2 py-1 text-xs hover:bg-muted">
          Workers ({workers.data.length})
        </button>
      </DialogTrigger>
      <DialogContent className="max-h-[80vh] overflow-auto" aria-describedby={undefined}>
        <DialogTitle>Workers in this chat</DialogTitle>
        <div className="flex flex-wrap gap-2">
          {workers.data.map((item) => (
            <button
              type="button"
              aria-pressed={selected === item.id}
              className="rounded border px-2 py-1 text-sm"
              key={item.id}
              onClick={() => {
                setSelected(item.id)
                setBefore(undefined)
              }}
            >
              {item.label} · {item.state}
            </button>
          ))}
        </div>
        {worker && (
          <section aria-label="Worker conversation" className="space-y-2">
            {transcript.data?.label && <h3 className="font-medium">{transcript.data.label}</h3>}
            {worker.assignment && (
              <p className="whitespace-pre-wrap break-words text-sm">
                <strong>Assignment</strong> {worker.assignment}
              </p>
            )}
            {worker.message && worker.message !== worker.assignment && (
              <p className="whitespace-pre-wrap break-words text-sm">{worker.message}</p>
            )}
            {visible.isLoading && <p role="status">Loading conversation…</p>}
            {visible.error && <p role="alert">{visible.error.message}</p>}
            {visible.data?.messages.map((message, i) => (
              <div key={i}>
                <strong>{message.role}</strong>
                <p className="whitespace-pre-wrap break-words">{message.text}</p>
              </div>
            ))}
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
            {worker.hasTranscript ? (
              <button
                type="button"
                disabled={visible.isFetching}
                onClick={() => void visible.refetch()}
                className="text-sm underline"
              >
                Refresh conversation
              </button>
            ) : (
              <p className="text-sm text-muted-foreground">
                This provider shares worker status only.
              </p>
            )}
          </section>
        )}
      </DialogContent>
    </Dialog>
  )
}
