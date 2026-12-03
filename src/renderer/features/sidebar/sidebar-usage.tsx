import { useState } from "react"
import { atom, useAtom } from "jotai"
import { atomWithStorage } from "jotai/utils"
import { Activity, ChevronDown, SlidersHorizontal } from "lucide-react"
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
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu"
import { recordAppAction } from "../../lib/app-action-history"
import { trpc } from "../../lib/trpc"
import { cn } from "../../lib/utils"
import { ProviderChipIcon } from "../agents/components/provider-chip-icon"
import {
  AntigravityQuotaNote,
  QuotaValue,
  QuotaWindowList,
} from "../agents/components/agent-quota-pill"
import { getHarnessChipMeta } from "../agents/constants"
import { supportsRemainingQuota, useRemainingQuota } from "../agents/lib/remaining-quota"

const defaults: AgentHarness[] = ["claude-code", "codex", "antigravity"]
const providers = [...defaults, ...AGENT_HARNESSES.filter((harness) => !defaults.includes(harness))]
const storedProviders = atomWithStorage<AgentHarness[]>(
  "preferences:sidebar-usage-providers",
  defaults,
  undefined,
  { getOnInit: true },
)
const sidebarUsageOpen = atomWithStorage("preferences:sidebar-usage-open", true, undefined, {
  getOnInit: true,
})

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

export function SidebarUsage({ onOpenSettings }: { onOpenSettings: () => void }) {
  const [open, setOpen] = useAtom(sidebarUsageOpen)
  const [visible, setVisible] = useAtom(visibleProviders)
  const [expanded, setExpanded] = useState<AgentHarness | null>(null)
  const { selectQuota, quotaMessage } = useRemainingQuota(
    open && visible.some(supportsRemainingQuota),
  )
  const rows = visible.map((harness) => ({ harness, quota: selectQuota(harness) }))
  const counts = trpc.usage.sidebarRunCounts.useQuery(undefined, {
    enabled: open && rows.some(({ quota }) => !quota),
    staleTime: 60_000,
    refetchInterval: 60_000,
  })

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="mb-2"
      role="region"
      aria-label="Provider usage"
    >
      <div className="flex items-center gap-1">
        <CollapsibleTrigger
          className={cn(
            control,
            "flex h-7 min-w-0 flex-1 items-center gap-2 px-2 text-left text-xs font-medium group",
          )}
        >
          <Activity className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="flex-1">Usage</span>
          <ChevronDown
            aria-hidden="true"
            className="size-3.5 shrink-0 text-muted-foreground group-data-[state=open]:rotate-180"
          />
        </CollapsibleTrigger>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className={cn(
                control,
                "grid size-7 shrink-0 place-items-center text-muted-foreground",
              )}
              aria-label="Choose usage providers"
              title="Choose usage providers"
            >
              <SlidersHorizontal className="size-3.5" aria-hidden="true" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" side="top" className="w-48" aria-label="Usage providers">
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
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onOpenSettings}>Usage settings</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <CollapsibleContent className="max-h-[35vh] overflow-y-auto">
        {rows.length === 0 && (
          <p className="px-2 py-1 text-xs text-muted-foreground">No providers selected</p>
        )}
        {rows.map(({ harness, quota }) => {
          const window = quota?.effective
          const runs = counts.data?.find((row) => row.harness === harness)?.runs ?? 0
          const summary = counts.isError
            ? "Unavailable"
            : counts.data
              ? runs + (runs === 1 ? " run" : " runs") + " · 7d"
              : "…"
          const message = quota ? null : quotaMessage(harness)
          return (
            <Collapsible
              key={harness}
              open={expanded === harness}
              onOpenChange={(next) => setExpanded(next ? harness : null)}
            >
              <CollapsibleTrigger
                className={cn(
                  control,
                  "group flex min-h-7 w-full items-center gap-2 px-2 text-left text-xs",
                )}
              >
                <span aria-hidden="true" className="shrink-0">
                  <ProviderChipIcon provider={harness} className="size-3.5" />
                </span>
                <span className="min-w-0 flex-1 truncate">{providerName(harness)}</span>
                {window ? (
                  <span
                    className="flex shrink-0 items-baseline gap-1"
                    title={window.stale ? "Last known quota" : undefined}
                  >
                    <span className="text-muted-foreground">{window.windowLabel}</span>
                    <QuotaValue window={window} showLeft />
                  </span>
                ) : (
                  <span
                    className="shrink-0 tabular-nums text-muted-foreground"
                    title={
                      counts.data ? "Flapstack runs on this device in the last 7 days" : undefined
                    }
                  >
                    {summary}
                  </span>
                )}
                <ChevronDown
                  aria-hidden="true"
                  className="size-3 shrink-0 text-muted-foreground group-data-[state=open]:rotate-180"
                />
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-1 px-2 pb-2 pl-[1.875rem] pt-1 text-xs text-muted-foreground">
                {quota ? (
                  <>
                    <QuotaWindowList windows={quota.windows} showBars />
                    {window?.stale && <p>Last known quota</p>}
                  </>
                ) : (
                  <>
                    {counts.data && <p>Last 7 days · This device</p>}
                    {harness === "antigravity" ? (
                      <p>
                        <AntigravityQuotaNote />
                      </p>
                    ) : message ? (
                      <p>{message}</p>
                    ) : null}
                  </>
                )}
              </CollapsibleContent>
            </Collapsible>
          )
        })}
      </CollapsibleContent>
    </Collapsible>
  )
}
