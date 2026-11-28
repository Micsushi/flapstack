"use client"

import { Check, ChevronDown, UserRound } from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../../../components/ui/dropdown-menu"
import { CHAT_ROLES, CHAT_MODE_META, type ChatMode } from "../../../../shared/chat-mode"

export function AgentModeSelector({
  value,
  onChange,
  disabled = false,
}: {
  value: ChatMode
  onChange: (role: ChatMode) => void
  disabled?: boolean
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          data-tour="mode"
          aria-label={`Role: ${CHAT_MODE_META[value].label}`}
          disabled={disabled}
          className="flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground outline-offset-2 hover:bg-muted/50 hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring/70 disabled:opacity-50"
        >
          <UserRound className="size-3.5 shrink-0" aria-hidden="true" />
          <span>{CHAT_MODE_META[value].label}</span>
          <ChevronDown className="size-3 shrink-0 opacity-50" aria-hidden="true" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" sideOffset={6}>
        {CHAT_MODE_META[value].readOnly && (
          <p className="max-w-56 px-2 py-1.5 text-xs text-muted-foreground">
            This legacy role restricts the chat to read-only. Selecting a role restores its saved
            Permissions.
          </p>
        )}
        <DropdownMenuRadioGroup value={value}>
          {CHAT_ROLES.map((role) => (
            <DropdownMenuRadioItem key={role} value={role} onSelect={() => onChange(role)}>
              <span className="flex flex-col">
                <span>{CHAT_MODE_META[role].label}</span>
                <span className="text-xs text-muted-foreground">
                  {CHAT_MODE_META[role].description}
                </span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
