import { useEffect, useRef, useState } from "react"
import type { WorkspaceInventory } from "../../../../shared/workspace-inventory"
import { trpcClient } from "../../../lib/trpc"
import { Button } from "../../ui/button"

export function WorkspaceInventorySection({ projectId }: { projectId: string }) {
  const [request, setRequest] = useState<number | null>(null)
  const [snapshot, setSnapshot] = useState<WorkspaceInventory | null>(null)
  const [notice, setNotice] = useState("")
  const [refreshIncomplete, setRefreshIncomplete] = useState(false)
  const scanButton = useRef<HTMLButtonElement>(null)
  const completed = snapshot?.projectId === projectId ? snapshot : null

  useEffect(() => {
    if (request === null) return
    let live = true
    let replied = false
    const fail = (message: string) => {
      if (!live || replied) return
      replied = true
      setNotice(message)
      setRefreshIncomplete(true)
      setRequest(null)
    }
    const subscription = trpcClient.workspaceInventory.scan.subscribe(
      { projectId },
      {
        onData: (event) => {
          if (!live || replied) return
          if ("error" in event) return fail(event.error)
          if (event.result.projectId !== projectId)
            return fail("The scan returned a different project.")
          replied = true
          setSnapshot(event.result)
          setNotice("Scan complete.")
          setRefreshIncomplete(false)
          setRequest(null)
        },
        onError: () => fail("The scan could not finish. Try again."),
        onComplete: () => fail("The scan ended before returning results. Try again."),
      },
    )
    return () => {
      live = false
      subscription.unsubscribe()
    }
  }, [projectId, request])

  const scanning = request !== null
  return (
    <section
      className="space-y-3 rounded-lg border border-border bg-background p-4"
      aria-label="Workspace inventory"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h4 className="text-sm font-medium">Workspace inventory</h4>
          <p className="text-sm text-muted-foreground">
            Inspect workspace resources before considering cleanup.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            ref={scanButton}
            type="button"
            size="sm"
            variant="outline"
            aria-disabled={scanning}
            onClick={() => {
              if (scanning) return
              setNotice("")
              setRequest(Date.now())
            }}
          >
            {completed ? "Refresh inventory" : "Scan workspace"}
          </Button>
          {scanning && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setRequest(null)
                setNotice("Scan cancelled.")
                setRefreshIncomplete(true)
                scanButton.current?.focus()
              }}
            >
              Cancel
            </Button>
          )}
        </div>
      </div>
      <p role="status" className="text-sm text-muted-foreground">
        {scanning
          ? completed
            ? "Refreshing. Showing the previous scan."
            : "Scanning workspace…"
          : completed && refreshIncomplete
            ? `${notice} Showing the previous scan.`
            : notice}
      </p>
      {completed && (
        <div className="divide-y divide-border rounded-md border border-border">
          <p className="px-3 py-2 text-xs text-muted-foreground">
            {scanning || refreshIncomplete ? "Previous scan observed" : "Scan observed"} ·{" "}
            <time dateTime={new Date(completed.observedAt).toISOString()}>
              {new Date(completed.observedAt).toLocaleString()}
            </time>
          </p>
          {completed.groups.map((group) => (
            <details key={group.name} className="px-3 py-2">
              <summary className="cursor-pointer text-sm font-medium">
                {group.name} {group.rows.length > 0 ? `(${group.rows.length})` : ""}
              </summary>
              <p className="mt-2 text-xs text-muted-foreground">{group.consequence}</p>
              {group.limitation && (
                <p className="mt-1 text-xs text-muted-foreground">{group.limitation}</p>
              )}
              {group.rows.length === 0 && !group.limitation && (
                <p className="mt-1 text-xs text-muted-foreground">No entries found.</p>
              )}
              {group.rows.length > 0 && (
                <ul className="mt-2 divide-y divide-border">
                  {group.rows.map((entry) => (
                    <li key={entry.id} className="space-y-1 py-2 text-sm">
                      <p className="break-words font-medium">{entry.target}</p>
                      {entry.id !== entry.target && (
                        <p className="break-all text-xs text-muted-foreground">{entry.id}</p>
                      )}
                      <p className="break-words text-xs">
                        {entry.status} · {entry.owner}
                      </p>
                      <p className="break-words text-xs text-muted-foreground">{entry.evidence}</p>
                      <p className="text-xs text-muted-foreground">
                        Observed{" "}
                        <time dateTime={new Date(entry.observedAt).toISOString()}>
                          {new Date(entry.observedAt).toLocaleString()}
                        </time>
                      </p>
                      {(entry.changedAt !== undefined || entry.bytes !== undefined) && (
                        <p className="text-xs text-muted-foreground">
                          {entry.changedAt === undefined
                            ? ""
                            : `Last recorded activity ${new Date(entry.changedAt).toLocaleString()}`}
                          {entry.changedAt !== undefined && entry.bytes !== undefined ? " · " : ""}
                          {entry.bytes === undefined
                            ? ""
                            : `${entry.bytes.toLocaleString()} recorded bytes`}
                        </p>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </details>
          ))}
        </div>
      )}
    </section>
  )
}
