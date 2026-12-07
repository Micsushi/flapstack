import { useId, useState } from "react"
import { trpc } from "../../../lib/trpc"
import { Button } from "../../ui/button"
import { Input } from "../../ui/input"
import { NativeSelect } from "../../ui/native-select"
import { Textarea } from "../../ui/textarea"

const pageSize = 40

function PreviewPaths({ label, paths }: { label: string; paths: string[] }) {
  const [page, setPage] = useState(0)
  const start = page * pageSize
  return (
    <details className="space-y-2 border-t border-border py-2">
      <summary className="cursor-pointer text-sm font-medium">
        {label} ({paths.length})
      </summary>
      {paths.length === 0 ? (
        <p className="text-sm text-muted-foreground">No paths.</p>
      ) : (
        <ul className="max-h-64 overflow-auto rounded-md bg-muted/35 p-2 font-mono text-xs">
          {paths.slice(start, start + pageSize).map((path) => (
            <li className="break-all whitespace-pre-wrap py-0.5" key={path}>
              {path}
            </li>
          ))}
        </ul>
      )}
      {paths.length > pageSize && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            type="button"
            variant="outline"
            disabled={page === 0}
            onClick={() => setPage(page - 1)}
          >
            Previous
          </Button>
          <p className="text-xs text-muted-foreground" role="status">
            {start + 1}–{Math.min(start + pageSize, paths.length)} of {paths.length}
          </p>
          <Button
            size="sm"
            type="button"
            variant="outline"
            disabled={start + pageSize >= paths.length}
            onClick={() => setPage(page + 1)}
          >
            Next
          </Button>
        </div>
      )}
    </details>
  )
}

export function SparseCheckoutPreview({ projectId }: { projectId: string }) {
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const [chatId, setChatId] = useState("")
  const [name, setName] = useState("")
  const [mode, setMode] = useState<"cone" | "non-cone">("cone")
  const [rules, setRules] = useState("")
  const worktrees = trpc.worktreeConfig.sparseWorktrees.useQuery(
    { projectId },
    { enabled: expanded },
  )
  const preview = trpc.worktreeConfig.previewSparseCheckout.useMutation()
  const ready = worktrees.data?.worktrees.some((worktree) => (worktree.chatId ?? "") === chatId)

  return (
    <details
      className="space-y-3 rounded-lg border border-border bg-background p-4"
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary className="cursor-pointer text-sm font-medium">Sparse checkout preview</summary>
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault()
          if (!ready || preview.isPending) return
          preview.mutate({
            projectId,
            chatId: chatId || null,
            name,
            mode,
            rules: rules.split(/\r?\n/).filter(Boolean),
          })
        }}
      >
        <fieldset disabled={preview.isPending} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid min-w-0 gap-1 text-sm">
              <label htmlFor={`${id}-worktree`}>Worktree</label>
              <NativeSelect
                id={`${id}-worktree`}
                value={chatId}
                onChange={(event) => {
                  setChatId(event.target.value)
                  preview.reset()
                }}
              >
                {worktrees.data?.worktrees.map((worktree) => (
                  <option key={worktree.chatId ?? ""} value={worktree.chatId ?? ""}>
                    {worktree.label}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <label className="grid min-w-0 gap-1 text-sm">
              Preset name
              <Input
                value={name}
                maxLength={80}
                required
                onChange={(event) => {
                  setName(event.target.value)
                  preview.reset()
                }}
              />
            </label>
          </div>
          {worktrees.isError && (
            <p role="alert" className="text-sm text-destructive">
              Could not load worktrees.
            </p>
          )}
          {worktrees.data?.limited && (
            <p className="text-xs text-muted-foreground">
              The worktree list is limited to the first 100 registered chat references.
            </p>
          )}
          <div className="grid gap-1 text-sm">
            <label htmlFor={`${id}-rule-type`}>Rule type</label>
            <NativeSelect
              id={`${id}-rule-type`}
              className="w-fit"
              value={mode}
              onChange={(event) => {
                setMode(event.target.value === "non-cone" ? "non-cone" : "cone")
                preview.reset()
              }}
            >
              <option value="cone">Folders (cone)</option>
              <option value="non-cone">Git patterns (non-cone)</option>
            </NativeSelect>
          </div>
          <label className="grid gap-1 text-sm">
            {mode === "cone"
              ? "Repository folders, one per line"
              : "Sparse checkout patterns, one per line"}
            <Textarea
              className="font-mono"
              spellCheck={false}
              value={rules}
              maxLength={65_536}
              required
              onChange={(event) => {
                setRules(event.target.value)
                preview.reset()
              }}
            />
          </label>
          <Button
            size="sm"
            variant="outline"
            type="submit"
            disabled={!ready || !name.trim() || !rules.trim()}
          >
            {preview.isPending ? "Checking paths…" : "Preview paths"}
          </Button>
        </fieldset>
        {preview.error && (
          <p role="alert" className="text-sm text-destructive">
            {preview.error.message}
          </p>
        )}
        {preview.data && (
          <div key={preview.submittedAt} className="space-y-1" aria-label="Sparse checkout results">
            <p role="status" className="break-words text-sm">
              {preview.data.presetName} · {preview.data.worktree}
            </p>
            <PreviewPaths
              label="Protected paths outside the preset"
              paths={preview.data.blockedPaths}
            />
            <PreviewPaths label="Included tracked paths" paths={preview.data.included} />
            <PreviewPaths label="Excluded tracked paths" paths={preview.data.excluded} />
          </div>
        )}
      </form>
    </details>
  )
}
