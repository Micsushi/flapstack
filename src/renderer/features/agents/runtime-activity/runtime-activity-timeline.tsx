"use client"

import { preserveDisclosurePosition } from "../lib/disclosure-anchor"
import { useVirtualizer } from "@tanstack/react-virtual"
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react"
import { toast } from "sonner"
import type {
  AgentActivityEvent,
  AgentActivityKind,
  LocalRunActivityStatus,
} from "../../../../shared/agent-activity"
import { AGENT_ACTIVITY_KINDS } from "../../../../shared/agent-activity"
import type {
  RuntimeCapabilitySnapshot,
  RuntimeLaunchControls,
} from "../../../../shared/agent-runtime"
import { cn } from "../../../lib/utils"
import { Button } from "../../../components/ui/button"
import {
  DEFAULT_RUNTIME_ACTIVITY_FILTERS,
  filterRuntimeActivityRows,
  nextRuntimeActivityFocusIndex,
  projectRuntimeActivityRows,
  projectLocalRunStatuses,
  selectRuntimeActivitySource,
  serializeRuntimeActivity,
  updateRuntimeLaunchControl,
  visibleRuntimeControlKeys,
  type RuntimeActivityExportFormat,
  type RuntimeActivityFilters,
  type RuntimeActivityRow,
  type RuntimeActivityStatus,
} from "./runtime-activity-model"

export type RuntimeActivityTimelineProps = {
  events?: AgentActivityEvent[]
  legacyMessages?: unknown
  localRunStatuses?: LocalRunActivityStatus[]
  status?: RuntimeActivityStatus
  error?: string | null
  hasMore?: boolean
  initialFilters?: Partial<RuntimeActivityFilters>
  estimatedRowHeight?: number
  viewportHeight?: number
  diagnosticsHref?: string
  onLoadMore?: () => void
  onRetry?: () => void
  onCopy?: (content: string) => void | Promise<void>
  onExport?: (format: RuntimeActivityExportFormat, content: string) => void | Promise<void>
}

function formatTimestamp(timestamp: number | null): string | null {
  if (timestamp == null || !Number.isFinite(timestamp)) return null
  return new Date(timestamp).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })
}

function formatDuration(durationMs: number | null): string | null {
  if (durationMs == null) return null
  if (durationMs < 1_000) return `${durationMs} ms`
  return `${(durationMs / 1_000).toFixed(durationMs < 10_000 ? 1 : 0)} s`
}

function defaultCopy(content: string): Promise<void> | void {
  if (typeof navigator !== "undefined" && navigator.clipboard) {
    return navigator.clipboard.writeText(content)
  }
}

function defaultExport(format: RuntimeActivityExportFormat, content: string): void {
  if (typeof document === "undefined" || typeof URL === "undefined") return
  const blob = new Blob([content], {
    type: format === "json" ? "application/json;charset=utf-8" : "text/plain;charset=utf-8",
  })
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = `runtime-activity.${format === "markdown" ? "md" : format}`
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

function RuntimeActivityRowView({
  row,
  index,
  total,
  expanded,
  selected,
  onToggle,
  onSelect,
  onElement,
}: {
  row: RuntimeActivityRow
  index: number
  total: number
  expanded: boolean
  selected: boolean
  onToggle: () => void
  onSelect: () => void
  onElement: (element: HTMLElement | null) => void
}) {
  const [showTechnicalDetails, setShowTechnicalDetails] = useState(false)
  const timestamp = formatTimestamp(row.timestamp)
  const duration = formatDuration(row.durationMs)
  const lifecycle =
    row.kind === "lifecycle" && !row.privateUnavailable
      ? (row.source.payload as { state: string; detail?: string | null })
      : null
  const lifecycleLabels: Record<string, string> = {
    "session-started": "Session started",
    streaming: "Receiving response",
    started: "Run started",
    completed: "Run completed",
    failed: "Run failed",
    cancelled: "Run cancelled",
    "turn-started": "Run started",
    "turn-completed": "Run completed",
    "turn-failed": "Run failed",
    "turn-error": "Run failed",
    "turn-interrupted": "Run interrupted",
    "turn-cancelled": "Run cancelled",
    "thread-started": "Conversation started",
    "thread-archived": "Conversation archived",
    "thread-unarchived": "Conversation restored",
    "thread-closed": "Conversation closed",
    "thread-deleted": "Conversation deleted",
  }
  const label = lifecycle
    ? (lifecycleLabels[lifecycle.state] ?? row.label)
    : row.kind === "opaque-metadata" && !row.privateUnavailable
      ? "Provider event"
      : row.label
  const sections =
    lifecycle && lifecycleLabels[lifecycle.state]
      ? lifecycle.detail
        ? [lifecycle.detail === "user-cancelled" ? "Stopped by you" : lifecycle.detail]
        : []
      : row.sections
  const statusLabel =
    row.status === "snapshot"
      ? "Recorded"
      : row.status.charAt(0).toUpperCase() + row.status.slice(1)
  return (
    <article
      ref={onElement}
      id={`runtime-activity-${row.key.replace(/[^a-zA-Z0-9_-]/g, "-")}`}
      role="article"
      aria-posinset={index + 1}
      aria-setsize={total}
      aria-label={`${label}. ${statusLabel}`}
      data-runtime-activity-key={row.key}
      data-runtime={row.runtime}
      data-kind={row.kind}
      data-phase={row.phase}
      data-corrupt={row.corrupt || undefined}
      tabIndex={selected ? 0 : -1}
      onFocus={onSelect}
      className={cn(
        "rounded-md border border-border/60 px-3 py-2 outline-none",
        selected && "ring-2 ring-ring ring-offset-1 ring-offset-background",
        row.corrupt && "border-destructive/60",
      )}
    >
      <div className="flex min-w-0 items-start gap-2">
        <button
          type="button"
          aria-label={`${expanded ? "Collapse" : "Expand"} ${label}`}
          aria-expanded={row.expandable ? expanded : undefined}
          disabled={!row.expandable}
          onClick={onToggle}
          className="min-w-0 flex-1 text-left disabled:cursor-default"
        >
          <span className="block truncate text-sm font-medium">{label}</span>
          <span className="block truncate text-xs text-muted-foreground">
            {statusLabel}
            {duration ? ` · ${duration}` : ""}
          </span>
        </button>
        {timestamp && (
          <time
            dateTime={new Date(row.timestamp!).toISOString()}
            title={new Date(row.timestamp!).toISOString()}
            className="shrink-0 text-xs text-muted-foreground"
          >
            {timestamp}
          </time>
        )}
      </div>
      {row.privateUnavailable && (
        <p className="mt-2 text-sm text-muted-foreground">
          Provider-private content is not stored or displayed.
        </p>
      )}
      {sections.length > 0 && (!row.expandable || expanded || row.phase === "failed") && (
        <div className="mt-2 whitespace-pre-wrap break-words text-sm">
          {sections.map((section, sectionIndex) => (
            <section
              key={`${row.key}:section:${sectionIndex}`}
              aria-label={`${row.label} section ${sectionIndex + 1}`}
              className={cn(sectionIndex > 0 && "mt-3 border-t border-border/50 pt-3")}
            >
              {section}
            </section>
          ))}
        </div>
      )}
      <details
        className="mt-2 text-xs text-muted-foreground"
        onToggle={(event) => setShowTechnicalDetails(event.currentTarget.open)}
      >
        <summary className="cursor-pointer rounded-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
          Technical details
        </summary>
        {showTechnicalDetails && (
          <div className="mt-2 space-y-1 whitespace-pre-wrap break-all">
            <div>
              {row.provenance} / {row.label} / {row.kind} / {row.status}
            </div>
            {timestamp && <div>{new Date(row.timestamp!).toISOString()}</div>}
            {row.parentId && <div>Child of {row.parentId}</div>}
            {row.identity.map((identity) => (
              <div key={identity}>{identity}</div>
            ))}
            {lifecycle && <div>{row.content}</div>}
          </div>
        )}
      </details>
    </article>
  )
}

export const RuntimeActivityTimeline = memo(function RuntimeActivityTimeline({
  events = [],
  legacyMessages,
  localRunStatuses,
  status = "ready",
  error = null,
  hasMore = false,
  initialFilters,
  estimatedRowHeight = 96,
  viewportHeight = 640,
  diagnosticsHref,
  onLoadMore,
  onRetry,
  onCopy,
  onExport,
}: RuntimeActivityTimelineProps) {
  const [filters, setFilters] = useState<RuntimeActivityFilters>({
    ...DEFAULT_RUNTIME_ACTIVITY_FILTERS,
    ...initialFilters,
  })
  const [transcriptMode, setTranscriptMode] = useState(false)
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set())
  const manualExpansionRef = useRef(new Map<string, boolean>())
  const viewportRef = useRef<HTMLDivElement>(null)
  const releaseDisclosureAnchor = useRef<(() => void) | undefined>(undefined)
  useEffect(() => () => releaseDisclosureAnchor.current?.(), [])
  const anchorDisclosure = useCallback((target: HTMLElement) => {
    if (!viewportRef.current) return
    releaseDisclosureAnchor.current?.()
    releaseDisclosureAnchor.current = preserveDisclosurePosition(viewportRef.current, target)
  }, [])

  const rowElementsRef = useRef(new Map<string, HTMLElement>())
  const pendingFocusKeyRef = useRef<string | null>(null)
  const focusedRowKeyRef = useRef<string | null>(null)
  const selectedIndexRef = useRef(0)

  const allRows = useMemo(
    () =>
      projectRuntimeActivityRows([
        ...selectRuntimeActivitySource(events, legacyMessages),
        ...projectLocalRunStatuses(localRunStatuses ?? [], events),
      ]),
    [events, legacyMessages, localRunStatuses],
  )
  const filteredRows = useMemo(() => {
    const rows = filterRuntimeActivityRows(allRows, filters)
    if (!transcriptMode) return rows
    return rows.filter((row) =>
      [
        "agent-text",
        "reasoning-summary",
        "provider-visible-reasoning",
        "tool",
        "command",
        "patch",
      ].includes(row.kind),
    )
  }, [allRows, filters, transcriptMode])
  const shouldVirtualize = filteredRows.length > 100
  const rowVirtualizer = useVirtualizer({
    count: shouldVirtualize ? filteredRows.length : 0,
    getScrollElement: () => viewportRef.current,
    estimateSize: () => estimatedRowHeight,
    getItemKey: (index) => filteredRows[index]?.key ?? index,
    overscan: 6,
    initialRect: { width: 0, height: viewportHeight },
    observeElementRect: (_instance, callback) => {
      callback({ width: viewportRef.current?.clientWidth ?? 0, height: viewportHeight })
      return () => undefined
    },
    measureElement: (element) => element.getBoundingClientRect().height || estimatedRowHeight,
  })
  const virtualRows = rowVirtualizer.getVirtualItems()

  useEffect(() => {
    setExpandedKeys(() => {
      const next = new Set<string>()
      for (const row of allRows) {
        const manual = manualExpansionRef.current.get(row.key)
        if (manual ?? row.defaultExpanded) next.add(row.key)
      }
      return next
    })
  }, [allRows])

  useEffect(() => {
    if (filteredRows.length === 0) {
      setSelectedKey(null)
      return
    }
    const selectedIndex = filteredRows.findIndex((row) => row.key === selectedKey)
    if (selectedIndex >= 0) {
      selectedIndexRef.current = selectedIndex
      return
    }
    const nextIndex = Math.min(selectedIndexRef.current, filteredRows.length - 1)
    const nextKey = filteredRows[nextIndex].key
    if (selectedKey && focusedRowKeyRef.current === selectedKey) {
      pendingFocusKeyRef.current = nextKey
    }
    setSelectedKey(nextKey)
  }, [filteredRows, selectedKey])

  useEffect(() => {
    const rememberFocusedRow = (event: FocusEvent) => {
      const target = event.target
      if (!(target instanceof HTMLElement)) return
      const row = target.closest<HTMLElement>("[data-runtime-activity-key]")
      focusedRowKeyRef.current =
        row && viewportRef.current?.contains(row) ? row.dataset.runtimeActivityKey || null : null
    }
    document.addEventListener("focusin", rememberFocusedRow)
    return () => document.removeEventListener("focusin", rememberFocusedRow)
  }, [])

  useLayoutEffect(() => {
    const key = pendingFocusKeyRef.current
    if (!key) return
    const row = rowElementsRef.current.get(key)
    if (!row) return
    row.focus({ preventScroll: true })
    if (document.activeElement === row) pendingFocusKeyRef.current = null
  }, [expandedKeys, filteredRows, selectedKey, virtualRows])

  const registerRowElement = useCallback((key: string, element: HTMLElement | null) => {
    if (element) rowElementsRef.current.set(key, element)
    else rowElementsRef.current.delete(key)
  }, [])

  const updateFilter = useCallback(
    <K extends keyof RuntimeActivityFilters>(key: K, value: RuntimeActivityFilters[K]) => {
      setFilters((current) => ({ ...current, [key]: value }))
      if (viewportRef.current) viewportRef.current.scrollTop = 0
    },
    [],
  )

  const copy = useCallback(async () => {
    const content = serializeRuntimeActivity(filteredRows, "text")
    await (onCopy ? onCopy(content) : defaultCopy(content))
  }, [filteredRows, onCopy])

  const exportRows = useCallback(
    async (format: RuntimeActivityExportFormat) => {
      const content = serializeRuntimeActivity(filteredRows, format)
      if (onExport) await onExport(format, content)
      else defaultExport(format, content)
    },
    [filteredRows, onExport],
  )

  const requestExport = (format: RuntimeActivityExportFormat) => {
    void exportRows(format).catch(() => toast.error("Could not export Runtime activity."))
  }

  const onTimelineKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      const target = event.target as HTMLElement
      const targetRow = target.closest<HTMLElement>("[data-runtime-activity-key]")
      const activeKey = targetRow?.dataset.runtimeActivityKey ?? selectedKey
      const current = Math.max(
        0,
        filteredRows.findIndex((row) => row.key === activeKey),
      )
      if (["ArrowDown", "ArrowUp", "Home", "End", "PageDown", "PageUp"].includes(event.key)) {
        event.preventDefault()
        event.stopPropagation()
        const nextIndex = nextRuntimeActivityFocusIndex(current, event.key, filteredRows.length)
        const next = filteredRows[nextIndex]
        if (!next) return
        selectedIndexRef.current = nextIndex
        pendingFocusKeyRef.current = next.key
        setSelectedKey(next.key)
        if (shouldVirtualize) rowVirtualizer.scrollToIndex(nextIndex, { align: "auto" })
      } else if (
        (event.key === "Enter" || event.key === " ") &&
        activeKey &&
        targetRow === target
      ) {
        event.preventDefault()
        event.stopPropagation()
        pendingFocusKeyRef.current = activeKey
        anchorDisclosure(targetRow)
        setExpandedKeys((currentKeys) => {
          const next = new Set(currentKeys)
          const expanded = !next.has(activeKey)
          manualExpansionRef.current.set(activeKey, expanded)
          if (expanded) next.add(activeKey)
          else next.delete(activeKey)
          return next
        })
      }
    },
    [anchorDisclosure, filteredRows, rowVirtualizer, selectedKey, shouldVirtualize],
  )

  const stateMessage =
    status === "live"
      ? `Live activity. ${filteredRows.length} events visible.`
      : status === "stale"
        ? "Activity changed in another window. Refreshing is required."
        : `${filteredRows.length} events visible.`

  return (
    <section aria-label="Runtime transcript and activity timeline" className="space-y-2">
      <div className="flex flex-wrap items-center gap-2" role="search">
        <input
          type="search"
          aria-label="Search Runtime activity"
          value={filters.search}
          onChange={(event) => updateFilter("search", event.currentTarget.value)}
          placeholder="Search transcript"
          className="min-w-48 flex-1 rounded-md border border-input bg-background px-2 py-1.5 text-sm"
        />
        <select
          aria-label="Filter Runtime activity type"
          value={filters.kind}
          onChange={(event) =>
            updateFilter("kind", event.currentTarget.value as AgentActivityKind | "all")
          }
          className="rounded-md border border-input bg-background px-2 py-1.5 text-sm"
        >
          <option value="all">All activity</option>
          {AGENT_ACTIVITY_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {kind.replaceAll("-", " ").replace(/^./, (letter) => letter.toUpperCase())}
            </option>
          ))}
        </select>
        <Button
          variant="outline"
          size="sm"
          type="button"
          onClick={() => setTranscriptMode((current) => !current)}
          aria-pressed={transcriptMode}
        >
          {transcriptMode ? "Activity mode" : "Transcript mode"}
        </Button>
        <Button
          variant="outline"
          size="sm"
          type="button"
          onClick={() => {
            void copy().catch(() => toast.error("Could not copy Runtime activity."))
          }}
          disabled={filteredRows.every((row) => !row.copyable)}
        >
          Copy visible
        </Button>
        <Button variant="outline" size="sm" type="button" onClick={() => requestExport("markdown")}>
          Export Markdown
        </Button>
        <Button variant="outline" size="sm" type="button" onClick={() => requestExport("json")}>
          Export JSON
        </Button>
        {diagnosticsHref && <a href={diagnosticsHref}>Runtime diagnostics</a>}
      </div>

      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {stateMessage}
      </div>
      {status === "live" && <div role="status">Live</div>}
      {status === "stale" && (
        <div role="status">Activity is stale. Refresh to replay new events.</div>
      )}
      {status === "loading" && filteredRows.length === 0 && (
        <div role="status">Loading Runtime activity…</div>
      )}
      {status === "error" && (
        <div role="alert">
          <p>Runtime activity could not be loaded. {error || "Unknown error."}</p>
          {onRetry && (
            <Button variant="outline" onClick={onRetry}>
              Retry
            </Button>
          )}
        </div>
      )}
      {status !== "error" && filteredRows.length === 0 && status !== "loading" && (
        <div role="status">No Runtime activity matches the current filters.</div>
      )}

      {filteredRows.length > 0 && (
        <div
          ref={viewportRef}
          onClickCapture={(event) => {
            const target =
              event.target instanceof Element
                ? event.target.closest<HTMLElement>("[aria-expanded], summary")
                : null
            if (target && event.currentTarget.contains(target)) anchorDisclosure(target)
          }}
          role="feed"
          aria-label="Runtime activity"
          aria-busy={status === "loading"}
          tabIndex={0}
          onKeyDown={onTimelineKeyDown}
          style={{ height: viewportHeight, overflowY: "auto" }}
          className="overflow-y-auto rounded-md border border-border/60 p-2"
        >
          {shouldVirtualize ? (
            <div className="relative w-full" style={{ height: rowVirtualizer.getTotalSize() }}>
              {virtualRows.map((virtualRow) => {
                const row = filteredRows[virtualRow.index]
                if (!row) return null
                const expanded = expandedKeys.has(row.key)
                return (
                  <div
                    key={virtualRow.key}
                    ref={rowVirtualizer.measureElement}
                    data-index={virtualRow.index}
                    className="absolute left-0 top-0 w-full pb-2"
                    style={{ transform: `translateY(${virtualRow.start}px)` }}
                  >
                    <RuntimeActivityRowView
                      row={row}
                      index={virtualRow.index}
                      total={filteredRows.length}
                      expanded={expanded}
                      selected={selectedKey === row.key}
                      onSelect={() => setSelectedKey(row.key)}
                      onElement={(element) => registerRowElement(row.key, element)}
                      onToggle={() =>
                        setExpandedKeys((current) => {
                          const next = new Set(current)
                          const expanded = !next.has(row.key)
                          manualExpansionRef.current.set(row.key, expanded)
                          if (expanded) next.add(row.key)
                          else next.delete(row.key)
                          return next
                        })
                      }
                    />
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="space-y-2">
              {filteredRows.map((row, index) => {
                const expanded = expandedKeys.has(row.key)
                return (
                  <RuntimeActivityRowView
                    key={row.key}
                    row={row}
                    index={index}
                    total={filteredRows.length}
                    expanded={expanded}
                    selected={selectedKey === row.key}
                    onSelect={() => setSelectedKey(row.key)}
                    onElement={(element) => registerRowElement(row.key, element)}
                    onToggle={() =>
                      setExpandedKeys((current) => {
                        const next = new Set(current)
                        const expanded = !next.has(row.key)
                        manualExpansionRef.current.set(row.key, expanded)
                        if (expanded) next.add(row.key)
                        else next.delete(row.key)
                        return next
                      })
                    }
                  />
                )
              })}
            </div>
          )}
        </div>
      )}
      {hasMore && onLoadMore && (
        <Button
          variant="outline"
          type="button"
          onClick={onLoadMore}
          disabled={status === "loading"}
        >
          Load earlier activity
        </Button>
      )}
    </section>
  )
})

export const RuntimeActivityControls = memo(function RuntimeActivityControls({
  controls,
  capabilities,
  onChange,
}: {
  controls: RuntimeLaunchControls
  capabilities: RuntimeCapabilitySnapshot
  onChange: (next: RuntimeLaunchControls, changed: keyof RuntimeLaunchControls) => void
}) {
  const visible = new Set(visibleRuntimeControlKeys(capabilities))
  const change = <K extends keyof RuntimeLaunchControls>(key: K, value: RuntimeLaunchControls[K]) =>
    onChange(updateRuntimeLaunchControl(controls, key, value), key)
  return (
    <fieldset aria-label="Runtime activity controls" className="flex flex-wrap items-center gap-3">
      <legend className="sr-only">Runtime activity controls</legend>
      {visible.has("modelEffort") && (
        <label>
          Model effort
          <select
            value={controls.modelEffort ?? ""}
            onChange={(event) => change("modelEffort", event.currentTarget.value || null)}
          >
            <option value="">Provider default</option>
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
          </select>
        </label>
      )}
      {visible.has("modelThinking") && (
        <label>
          <input
            type="checkbox"
            checked={controls.modelThinking ?? false}
            onChange={(event) => change("modelThinking", event.currentTarget.checked)}
          />
          Model thinking
        </label>
      )}
      {visible.has("reasoningDisplay") && (
        <label>
          <input
            type="checkbox"
            checked={controls.reasoningDisplay}
            onChange={(event) => change("reasoningDisplay", event.currentTarget.checked)}
          />
          Show provider-visible reasoning
        </label>
      )}
      {visible.has("subagentActivity") && (
        <label>
          <input
            type="checkbox"
            checked={controls.subagentActivity}
            onChange={(event) => change("subagentActivity", event.currentTarget.checked)}
          />
          Show child and subagent activity
        </label>
      )}
      {visible.has("hookDiagnostics") && (
        <label>
          <input
            type="checkbox"
            checked={controls.hookDiagnostics}
            onChange={(event) => change("hookDiagnostics", event.currentTarget.checked)}
          />
          Show hook diagnostics
        </label>
      )}
    </fieldset>
  )
})
