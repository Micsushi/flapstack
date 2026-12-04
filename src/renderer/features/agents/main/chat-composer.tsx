import type { ComponentProps } from "react"
import {
  PromptInput,
  PromptInputActions,
  PromptInputContextItems,
} from "../../../components/ui/prompt-input"
import { Plus } from "lucide-react"
import { Button } from "../../../components/ui/button"
import { cn } from "../../../lib/utils"
import { AgentsMentionsEditor } from "../mentions/agents-mentions-editor"

export function ChatComposer({
  className,
  children,
  ...props
}: ComponentProps<typeof PromptInput>) {
  return (
    <PromptInput
      {...props}
      maxHeight={200}
      className={cn(
        "relative z-10 rounded-xl border bg-input-background p-2 transition-[border-color,box-shadow] duration-150 focus-within:border-primary/60",
        className,
      )}
    >
      <PromptInputContextItems />
      {children}
    </PromptInput>
  )
}

export function ChatComposerEditor({
  className,
  ...props
}: ComponentProps<typeof AgentsMentionsEditor>) {
  return (
    <div className="relative">
      <AgentsMentionsEditor
        {...props}
        className={cn("max-h-[200px] overflow-y-auto bg-transparent p-1", className)}
      />
    </div>
  )
}

export function ChatComposerActions({ children }: ComponentProps<typeof PromptInputActions>) {
  return <PromptInputActions className="w-full min-w-0 gap-2">{children}</PromptInputActions>
}

export function ChatComposerTools({ children }: { children: React.ReactNode }) {
  return <div className="ml-auto flex shrink-0 items-center gap-1">{children}</div>
}

export function ChatComposerAdd(props: ComponentProps<typeof Button>) {
  return (
    <Button
      {...props}
      variant="ghost"
      size="icon"
      className="size-7 rounded-sm"
      aria-label="Add to chat"
    >
      <Plus className="size-4" aria-hidden="true" />
    </Button>
  )
}

export function ChatComposerUsage({ className, ...props }: ComponentProps<"button">) {
  return (
    <button
      type="button"
      {...props}
      className={cn(
        "min-h-7 shrink-0 whitespace-nowrap rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:bg-accent focus-visible:outline focus-visible:outline-ring",
        className,
      )}
    />
  )
}
