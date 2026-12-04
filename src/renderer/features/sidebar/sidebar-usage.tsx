import type { ReactNode } from "react"
import { atom, useAtom } from "jotai"
import { atomWithStorage } from "jotai/utils"
import { Activity, SlidersHorizontal } from "lucide-react"
import { AGENT_HARNESSES, type AgentHarness } from "../../../shared/harness-types"
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "../../components/ui/collapsible"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../components/ui/tooltip"
import { recordAppAction } from "../../lib/app-action-history"
import { trpc } from "../../lib/trpc"
import { cn } from "../../lib/utils"
import { ProviderChipIcon } from "../agents/components/provider-chip-icon"
import { QuotaResetTime, QuotaValue } from "../agents/components/agent-quota-pill"
import { getHarnessChipMeta } from "../agents/constants"
import {
  quotaSeverity,
  supportsRemainingQuota,
  useRemainingQuota,
} from "../agents/lib/remaining-quota"

const defaults: AgentHarness[] = ["claude-code", "codex", "antigravity"]
const providers = [...defaults, ...AGENT_HARNESSES.filter((harness) => !defaults.includes(harness))]
const sidebarUsageOpen = atom(true)
const storedProviders = atomWithStorage<AgentHarness[]>(
  "preferences:sidebar-usage-providers",
  defaults,
  undefined,
  { getOnInit: true },
)

function providerName(harness: AgentHarness) {
  return harness === "antigravity" ? "Antigravity" : getHarnessChipMeta(harness).name
}

const visibleProviders = atom(
  (get) => {
    const saved = get(storedProviders)
    return providers.filter((harness) =>
      (Array.isArray(saved) ? saved : defaults).includes(harness),
    )
  },
  (get, set, harness: AgentHarness, show: boolean) => {
    const previous = get(visibleProviders)
    if (show === previous.includes(harness)) return
    const next = show ? [...previous, harness] : previous.filter((item) => item !== harness)
    set(storedProviders, next)
    recordAppAction({
      label: (show ? "Show " : "Hide ") + providerName(harness) + " usage",
      undo: () => set(storedProviders, previous),
      redo: () => set(storedProviders, next),
    })
  },
)

const control =
  "rounded-md hover:bg-muted/50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring/70"
const iconControl = cn(
  control,
  "grid size-7 shrink-0 place-items-center text-muted-foreground hover:text-foreground",
)

export function SidebarUsage({ children }: { children: ReactNode }) {
  const [open, setOpen] = useAtom(sidebarUsageOpen)
  const [visible, setVisible] = useAtom(visibleProviders)
  const { selectQuota, quotaMessage } = useRemainingQuota(
    open && visible.some(supportsRemainingQuota),
  )
  const antigravity = trpc.usage.antigravitySubscriptionQuota.useQuery(undefined, {
    enabled: open && visible.includes("antigravity"),
    staleTime: 4 * 60_000,
    refetchInterval: 5 * 60_000,
    retry: false,
  })
  const geminiWindows = (antigravity.data ?? []).map((window) => ({
    ...window,
    windowLabel: window.key === "five_hour" ? "5h" : "7d",
    displayValue: window.percentLeft + "%",
    severity: quotaSeverity(window.percentLeft),
    stale: false,
  }))
  const rows = visible.map((harness) => ({ harness, quota: selectQuota(harness) }))
  const counts = trpc.usage.sidebarRunCounts.useQuery(undefined, {
    enabled: open && rows.some(({ harness, quota }) => harness !== "antigravity" && !quota),
    staleTime: 60_000,
    refetchInterval: 60_000,
  })

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div
        className={cn(
          "grid motion-safe:transition-[grid-template-rows] motion-safe:duration-150 motion-safe:ease-out",
          open ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
      >
        <CollapsibleContent
          forceMount
          inert={!open}
          role="region"
          aria-label="Provider usage"
          className="@container min-h-0 max-h-[40vh] overflow-y-auto bg-foreground/[0.025]"
        >
          {rows.length === 0 ? (
            <p className="border-t border-foreground/10 px-3 py-2 text-xs text-muted-foreground">
              No providers selected
            </p>
          ) : (
            <ul className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-x-1 gap-y-0.5 border-t border-foreground/10 px-2 py-1">
              {rows.map(({ harness, quota }) => {
                const name = providerName(harness)
                const isGemini = harness === "antigravity"
                const windows = isGemini ? geminiWindows : (quota?.windows ?? [])
                const short = windows.find((window) => window.key === "five_hour")
                const weekly = windows.find((window) => window.key === "seven_day")
                const cells = [short, weekly ?? (!short ? quota?.effective : undefined)].map(
                  (window) =>
                    window && {
                      window,
                      label:
                        window.key === "five_hour"
                          ? "5-hour"
                          : window.key === "seven_day"
                            ? "7-day"
                            : window.windowLabel,
                    },
                )
                const runs = counts.data?.find((row) => row.harness === harness)?.runs ?? 0
                const summary = isGemini
                  ? antigravity.isPending
                    ? "…"
                    : "Quota in CLI"
                  : counts.isError
                    ? "Unavailable"
                    : counts.data
                      ? runs + (runs === 1 ? " run" : " runs") + " · 7d"
                      : "…"
                const hint = isGemini
                  ? "Check Gemini quota with /usage in Antigravity CLI."
                  : quotaMessage(harness)
                return (
                  <Tooltip key={harness}>
                    <TooltipTrigger asChild>
                      <li
                        tabIndex={0}
                        className="col-span-3 grid min-h-7 cursor-default grid-cols-subgrid items-center rounded-sm px-0.5 py-1 text-[11px] hover:bg-foreground/[0.04] focus-visible:outline focus-visible:outline-1 focus-visible:outline-ring"
                      >
                        <span className="flex min-w-0 items-center gap-1">
                          <span aria-hidden="true" className="shrink-0">
                            <ProviderChipIcon provider={harness} className="size-3" />
                          </span>
                          <span className="sr-only">{name}</span>
                          <span aria-hidden="true" className="hidden truncate @[14rem]:block">
                            {name}
                          </span>
                        </span>
                        {windows.length > 0 ? (
                          <ul
                            aria-label={name + " quota"}
                            className="col-span-2 grid grid-cols-subgrid text-[11px] leading-4 @[16rem]:text-[10px] [@media(hover:none)]:text-[10px]"
                          >
                            {cells.map((cell, index) => {
                              if (!cell) return <li key={index} aria-hidden="true" />
                              const { window, label } = cell
                              return (
                                <li
                                  key={index}
                                  className={cn(
                                    "flex items-baseline gap-1 whitespace-nowrap",
                                    index === 0 ? "justify-end" : "justify-start",
                                    index === 1 &&
                                      short &&
                                      weekly &&
                                      "border-l border-foreground/15 pl-0.5",
                                  )}
                                >
                                  <span className="sr-only">{label + " limit: "}</span>
                                  <QuotaValue
                                    window={window}
                                    showPercentage
                                    showStaleTooltip={false}
                                  />
                                  <span className="sr-only"> left</span>
                                  {window.resetAt && (
                                    <span className="hidden @[16rem]:inline [@media(hover:none)]:inline">
                                      <QuotaResetTime resetAt={window.resetAt} compact />
                                    </span>
                                  )}
                                </li>
                              )
                            })}
                          </ul>
                        ) : (
                          <span className="col-span-2 justify-self-end tabular-nums text-muted-foreground">
                            {summary}
                          </span>
                        )}
                      </li>
                    </TooltipTrigger>
                    <TooltipContent
                      side="top"
                      collisionPadding={8}
                      className="max-w-[calc(100vw-1rem)] gap-1 px-2 py-1.5 motion-reduce:!animate-none"
                    >
                      <span className="font-medium">{name}</span>
                      {windows.length > 0 ? (
                        <>
                          <ul className="grid grid-cols-[auto_auto_auto] gap-x-2 gap-y-0.5 text-[11px]">
                            {cells.map(
                              (cell) =>
                                cell && (
                                  <li
                                    key={cell.window.key}
                                    className="col-span-3 grid grid-cols-subgrid items-baseline whitespace-nowrap"
                                  >
                                    <span>{cell.label}</span>
                                    <QuotaValue
                                      window={cell.window}
                                      showLeft
                                      showPercentage
                                      showStaleTooltip={false}
                                    />
                                    {cell.window.resetAt ? (
                                      <QuotaResetTime resetAt={cell.window.resetAt} />
                                    ) : (
                                      <span className="text-muted-foreground">
                                        Reset unavailable
                                      </span>
                                    )}
                                  </li>
                                ),
                            )}
                          </ul>
                          {cells.some((cell) => cell?.window.stale) && (
                            <span className="text-[11px] text-muted-foreground">
                              Last known quota
                            </span>
                          )}
                        </>
                      ) : (
                        <span>
                          {hint ??
                            (counts.data
                              ? "Flapstack runs on this device in the last 7 days"
                              : summary)}
                        </span>
                      )}
                    </TooltipContent>
                  </Tooltip>
                )
              })}
            </ul>
          )}
        </CollapsibleContent>
      </div>
      <div className="flex items-center gap-1 border-t-2 border-border/70 p-2">
        {children}
        <div className="relative ml-auto">
          <div inert={!open} className="absolute inset-y-0 right-full overflow-x-clip pl-0.5 pr-1">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className={cn(
                    iconControl,
                    "motion-safe:transition-[opacity,transform] motion-safe:duration-150 motion-safe:ease-out",
                    !open && "translate-x-full opacity-0",
                  )}
                  aria-label="Customize usage providers"
                  title="Customize usage providers"
                >
                  <SlidersHorizontal className="size-4" aria-hidden="true" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                side="top"
                className="w-48"
                aria-label="Usage providers"
              >
                {providers.map((harness) => (
                  <DropdownMenuCheckboxItem
                    key={harness}
                    checked={visible.includes(harness)}
                    onSelect={(event) => event.preventDefault()}
                    onCheckedChange={(show) => setVisible(harness, show)}
                  >
                    {providerName(harness)}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <CollapsibleTrigger
            aria-label="Usage"
            title="Usage"
            className={cn(
              iconControl,
              "border border-transparent data-[state=open]:border-foreground/25 data-[state=open]:bg-foreground/5 data-[state=open]:text-foreground",
            )}
          >
            <Activity className="size-4" aria-hidden="true" />
          </CollapsibleTrigger>
        </div>
      </div>
    </Collapsible>
  )
}
