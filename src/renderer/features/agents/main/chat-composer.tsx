import type { ComponentProps } from "react"
import { PromptInput, PromptInputContextItems } from "../../../components/ui/prompt-input"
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
