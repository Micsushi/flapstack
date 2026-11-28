import type { AgentRuntimePreference } from "../../../../shared/agent-runtime"
import { Check, ChevronDown, Settings2 } from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../../components/ui/dropdown-menu"
import { productRuntime, runtimePreferenceLabel } from "./runtime-settings-model"

export function RuntimeSelector({
  harness,
  preference,
  onSelectDefault,
  disabled = false,
  started = false,
}: {
  harness: string
  preference: AgentRuntimePreference
  onSelectDefault?: () => void
  disabled?: boolean
  started?: boolean
}) {
  const defaultRuntime = productRuntime(harness)
  const archived = preference !== "auto" && preference !== defaultRuntime
  const label = archived ? `Archived: ${runtimePreferenceLabel(preference)}` : "Default"

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          data-tour="runtime"
          type="button"
          aria-label={`Runtime: ${label}`}
          disabled={disabled}
          className="flex h-7 max-w-[200px] items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground outline-offset-2 hover:bg-muted/50 hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring/70 disabled:opacity-50"
        >
          <Settings2 className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="truncate">{label}</span>
          <ChevronDown className="size-3 shrink-0 opacity-50" aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={6} className="min-w-[160px]">
        <DropdownMenuItem
          className="justify-between gap-3"
          disabled={archived && !onSelectDefault}
          onSelect={onSelectDefault}
        >
          <span className="flex flex-col">
            <span>{archived && started ? "Continue with Default" : "Default"}</span>
            <span className="text-xs text-muted-foreground">
              {harness === "antigravity" ? "Antigravity" : runtimePreferenceLabel(defaultRuntime)}
            </span>
          </span>
          {!archived && <Check className="size-3.5 shrink-0" aria-label="Selected" />}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
