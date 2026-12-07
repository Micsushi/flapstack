import { useId, useRef, useState } from "react"
import { trpc, trpcClient } from "../../../lib/trpc"
import { recordAppAction } from "../../../lib/app-action-history"
import { Button } from "../../ui/button"
import { Input } from "../../ui/input"
import { NativeSelect } from "../../ui/native-select"
import { Textarea } from "../../ui/textarea"

type Preset = { name: string; mode: "cone" | "non-cone"; rules: string[] }
type SavedPreset = Preset & { id: string }

function samePreset(left: Preset, right: Preset) {
  return (
    left.name === right.name &&
    left.mode === right.mode &&
    left.rules.length === right.rules.length &&
    left.rules.every((rule, index) => rule === right.rules[index])
  )
}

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
  return <SparseCheckoutPanel key={projectId} projectId={projectId} />
}

function SparseCheckoutPanel({ projectId }: { projectId: string }) {
  const id = useId()
  const [expanded, setExpanded] = useState(false)
  const [chatId, setChatId] = useState("")
  const [name, setName] = useState("")
  const [mode, setMode] = useState<"cone" | "non-cone">("cone")
  const [rules, setRules] = useState("")
  const [editing, setEditing] = useState<SavedPreset | null>(null)
  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState<{ text: string; error?: boolean } | null>(null)
  const nameRef = useRef<HTMLInputElement>(null)
  const utils = trpc.useUtils()
  const worktrees = trpc.worktreeConfig.sparseWorktrees.useQuery(
    { projectId },
    { enabled: expanded },
  )
  const preview = trpc.worktreeConfig.previewSparseCheckout.useMutation()
  const ready = worktrees.data?.worktrees.some((worktree) => (worktree.chatId ?? "") === chatId)

  const target = { projectId, chatId: chatId || null }
  const saved = trpc.worktreeConfig.sparsePresets.useQuery(target, { enabled: expanded && !!ready })
  const draft: Preset = { name: name.trim(), mode, rules: rules.split(/\r?\n/).filter(Boolean) }
  const matchesSaved = Boolean(editing && samePreset(editing, draft))
  const savedExists = Boolean(
    editing && saved.data?.presets.some((entry) => entry.id === editing.id),
  )
  const canPreview = Boolean(ready && draft.name && rules.trim())
  const scope = saved.data?.scope

  function selectPreset(preset: SavedPreset | null) {
    setEditing(preset)
    setName(preset?.name ?? "")
    setMode(preset?.mode ?? "cone")
    setRules(preset?.rules.join("\n") ?? "")
    preview.reset()
    setFeedback(null)
  }

  async function changePreset(remove: boolean) {
    if (
      !scope ||
      saving ||
      (remove ? !editing || !matchesSaved || !savedExists : !canPreview || matchesSaved)
    )
      return
    const presetId = editing?.id ?? crypto.randomUUID()
    const { name, mode, rules } = editing ?? draft
    const expected = editing ? { name, mode, rules } : null
    const replacement = remove ? null : draft
    const change = async (prior: Preset | null, next: Preset | null) => {
      const result = await trpcClient.worktreeConfig.changeSparsePreset.mutate({
        ...target,
        scope,
        id: presetId,
        expected: prior,
        replacement: next,
      })
      void utils.worktreeConfig.sparsePresets.invalidate(target).catch(() => undefined)
      return result
    }
    setSaving(true)
    setFeedback(null)
    try {
      const { prior, current } = await change(expected, replacement)
      recordAppAction({
        label: remove
          ? "Remove sparse preset"
          : prior
            ? "Edit sparse preset"
            : "Save sparse preset",
        undo: () => change(current, prior),
        redo: () => change(prior, current),
      })
      if (current) setEditing({ ...current, id: presetId })
      else {
        selectPreset(null)
        requestAnimationFrame(() => nameRef.current?.focus())
      }
      setFeedback({ text: remove ? "Preset removed. Undo to restore it." : "Preset saved." })
    } catch (error) {
      void utils.worktreeConfig.sparsePresets.invalidate(target).catch(() => undefined)
      setFeedback({
        text: error instanceof Error ? error.message : "Could not save the preset.",
        error: true,
      })
    } finally {
      setSaving(false)
    }
  }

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
          if (!canPreview || preview.isPending || saving) return
          preview.mutate(
            scope && editing && matchesSaved
              ? { ...target, scope, presetId: editing.id, expected: draft }
              : { ...target, ...draft },
          )
        }}
      >
        <fieldset disabled={preview.isPending || saving} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid min-w-0 gap-1 text-sm">
              <label htmlFor={`${id}-worktree`}>Worktree</label>
              <NativeSelect
                id={`${id}-worktree`}
                value={chatId}
                onChange={(event) => {
                  setChatId(event.target.value)
                  selectPreset(null)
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
                ref={nameRef}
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
          <label className="grid min-w-0 gap-1 text-sm">
            Saved preset
            <NativeSelect
              value={editing?.id ?? ""}
              disabled={!scope}
              onChange={(event) =>
                selectPreset(
                  saved.data?.presets.find((preset) => preset.id === event.target.value) ?? null,
                )
              }
            >
              <option value="">New preset</option>
              {editing && !savedExists && (
                <option value={editing.id}>{editing.name} (unavailable)</option>
              )}
              {saved.data?.presets.map((preset) => (
                <option value={preset.id} key={preset.id}>
                  {preset.name}
                </option>
              ))}
            </NativeSelect>
          </label>
          {saved.isError && (
            <p role="alert" className="text-sm text-destructive">
              Could not load saved presets for this worktree.
            </p>
          )}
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
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" type="submit" disabled={!canPreview}>
              {preview.isPending ? "Checking paths…" : "Preview paths"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              type="button"
              disabled={!scope || !canPreview || matchesSaved}
              onClick={() => void changePreset(false)}
            >
              {editing ? "Save changes" : "Save preset"}
            </Button>
            {editing && (
              <Button
                size="sm"
                variant="ghost"
                type="button"
                disabled={!scope || !matchesSaved || !savedExists}
                onClick={() => void changePreset(true)}
              >
                Remove preset
              </Button>
            )}
          </div>
        </fieldset>
        {feedback && (
          <p
            role={feedback.error ? "alert" : "status"}
            className={feedback.error ? "text-sm text-destructive" : "text-sm"}
          >
            {feedback.text}
          </p>
        )}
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
