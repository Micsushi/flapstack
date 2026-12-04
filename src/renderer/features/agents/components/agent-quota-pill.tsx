import { AlertTriangle } from "lucide-react"
import { useState } from "react"
import { Popover, PopoverContent, PopoverTrigger } from "../../../components/ui/popover"
import { cn } from "../../../lib/utils"
import {
  supportsRemainingQuota,
  useRemainingQuota,
  type RemainingQuotaWindow,
} from "../lib/remaining-quota"

const meterWindows = [
  { label: "5h", name: "5-hour limit" },
  { label: "7d", name: "Weekly limit" },
]

const meterFillClass = {
  neutral: "bg-foreground/65",
  healthy: "bg-emerald-600 dark:bg-emerald-400",
  warning: "bg-amber-600 dark:bg-amber-400",
  critical: "bg-red-600 dark:bg-red-400",
}

const valueColor = {
  neutral: "text-foreground",
  healthy: "text-emerald-700 dark:text-emerald-300",
  warning: "text-amber-700 dark:text-amber-300",
  critical: "text-red-700 dark:text-red-300",
}

export function AntigravityQuotaNote() {
  return (
    <>
      Check Gemini quota with <code>/usage</code> in Antigravity CLI.
    </>
  )
}

export function QuotaWindowList({
  windows,
  showBars = false,
  className,
}: {
  windows: RemainingQuotaWindow[]
  showBars?: boolean
  className?: string
}) {
  return (
    <ul aria-label="Usage limits" className={cn("space-y-2.5 overflow-y-auto", className)}>
      {windows.map((window) => (
        <li key={window.key} className="space-y-1">
          <div className="flex justify-between gap-2">
            <span className="font-medium text-foreground">
              {window.scope === "model-specific" ? "Model · " : ""}
              {meterWindows.find(({ label }) => label === window.windowLabel)?.name ??
                window.windowLabel}
            </span>
            <QuotaValue window={window} showLeft />
          </div>
          {showBars && window.percentLeft != null && <QuotaBar window={window} className="h-1" />}
          {window.resetAt && <QuotaResetTime resetAt={window.resetAt} />}
        </li>
      ))}
    </ul>
  )
}

export function QuotaResetTime({ resetAt, compact = false }: { resetAt: Date; compact?: boolean }) {
  const countdown = formatReset(+resetAt - Date.now())
  const label = "Resets in " + countdown
  return (
    <time
      dateTime={resetAt.toISOString()}
      title={compact ? undefined : resetAt.toLocaleString(undefined, { timeZoneName: "short" })}
      aria-label={compact ? label : undefined}
      className={cn(
        compact
          ? "whitespace-nowrap tabular-nums text-foreground/65"
          : "block text-[11px] text-muted-foreground",
      )}
    >
      {compact ? countdown : label}
    </time>
  )
}

function QuotaBar({ window, className }: { window: RemainingQuotaWindow; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn("block h-0.5 overflow-hidden rounded-full bg-foreground/20", className)}
    >
      <span
        className={cn("block h-full rounded-full", meterFillClass[window.severity])}
        style={{ width: `${window.percentLeft}%` }}
      />
    </span>
  )
}

export function QuotaValue({
  window,
  showLeft = false,
  showPercentage = false,
  showStaleTooltip = true,
}: {
  window: Pick<RemainingQuotaWindow, "displayValue" | "percentLeft" | "severity" | "stale">
  showLeft?: boolean
  showPercentage?: boolean
  showStaleTooltip?: boolean
}) {
  return (
    <span
      title={showStaleTooltip && window.stale ? "Last known quota" : undefined}
      className={cn(
        "inline-flex shrink-0 items-center justify-end gap-1 font-semibold tabular-nums",
        valueColor[window.severity],
      )}
    >
      {window.severity === "critical" && (
        <>
          <AlertTriangle aria-hidden="true" className="size-3 shrink-0" />
          <span className="sr-only">Low quota</span>
        </>
      )}
      <span>
        {showPercentage && window.percentLeft != null
          ? window.percentLeft + "%"
          : window.displayValue}
        {showLeft && " left"}
      </span>
    </span>
  )
}

export function QuotaMeter({ window }: { window: RemainingQuotaWindow }) {
  return (
    <span className="inline-grid grid-cols-[auto_1fr] items-baseline gap-x-1.5 gap-y-0.5 whitespace-nowrap text-[11px] leading-3">
      <span className="text-left font-medium text-foreground">{window.windowLabel}</span>
      <QuotaValue window={window} />
      {window.percentLeft != null && <QuotaBar window={window} className="col-span-2" />}
    </span>
  )
}

export function AgentQuotaPill({
  provider,
  modelId,
  onOpenUsage,
}: {
  provider: string
  modelId?: string | null
  onOpenUsage: () => void
}) {
  const [open, setOpen] = useState(false)
  const { selectQuota, quotaMessage } = useRemainingQuota(supportsRemainingQuota(provider))
  const quota = selectQuota(provider, modelId)
  const isGemini = provider === "antigravity"
  const message = quota ? null : quotaMessage(provider)
  if (!quota && !isGemini && !message) return null
  const effective = quota?.effective
  const windows = quota?.windows ?? []
  const meters = meterWindows.flatMap(({ label, name }) => {
    const window = windows.find(
      (window) => window.scope === "shared-provider" && window.windowLabel === label,
    )
    return window?.percentLeft == null ? [] : [{ name, window }]
  })
  const quotaLabel = meters.length
    ? meters.map(({ name, window }) => `${name} ${window.displayValue} left`).join(", ")
    : effective && `${effective.displayValue} left`
  const displayedWindows = meters.length
    ? meters.map(({ window }) => window)
    : effective
      ? [effective]
      : []
  const hasLowQuota = displayedWindows.some((window) => window.severity === "critical")
  const hasStaleQuota = displayedWindows.some((window) => window.stale)

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={
            quotaLabel
              ? `Remaining quota, ${quotaLabel}${hasLowQuota ? ", low quota" : ""}${hasStaleQuota ? ", last known" : ""}`
              : isGemini
                ? "Gemini quota in Antigravity CLI"
                : "Usage limits"
          }
          className="min-h-7 shrink-0 whitespace-nowrap rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:bg-accent focus-visible:outline focus-visible:outline-ring"
        >
          {displayedWindows.length ? (
            <span aria-hidden="true" className="grid gap-0.5 text-[11px] leading-3">
              {displayedWindows.map((window) => (
                <span key={window.key} className="flex items-baseline justify-between gap-2">
                  <span className="font-medium text-foreground">{window.windowLabel}</span>
                  <QuotaValue window={window} />
                </span>
              ))}
            </span>
          ) : isGemini ? (
            "Quota in CLI"
          ) : (
            "Usage"
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        forceDark={false}
        aria-label="Remaining quota"
        className="w-64 max-w-[calc(100vw-1rem)] p-3 text-xs"
      >
        {quota ? (
          <QuotaWindowList windows={windows} className="max-h-56" />
        ) : (
          <p className="text-muted-foreground">{isGemini ? <AntigravityQuotaNote /> : message}</p>
        )}
        {!isGemini && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t pt-2">
            {effective && (
              <span className="text-muted-foreground">
                {effective.stale ? "Last known · " : "Updated "}
                <time
                  dateTime={effective.capturedAt.toISOString()}
                  title={effective.capturedAt.toLocaleString()}
                >
                  {effective.capturedAt.toLocaleTimeString([], {
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </time>
              </span>
            )}
            <button
              type="button"
              className="rounded-sm font-medium hover:underline focus-visible:outline focus-visible:outline-ring"
              onClick={() => {
                setOpen(false)
                onOpenUsage()
              }}
            >
              Usage settings
            </button>
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

function formatReset(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000))
  if (minutes < 60) return minutes + "m"
  if (minutes < 1_440) return Math.floor(minutes / 60) + "h " + (minutes % 60) + "m"
  return Math.floor(minutes / 1_440) + "d " + Math.floor((minutes % 1_440) / 60) + "h"
}
