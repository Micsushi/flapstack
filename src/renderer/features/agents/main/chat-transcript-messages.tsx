import { useEffect, useRef, type ComponentProps } from "react"
import { IsolatedMessagesSection } from "./isolated-messages-section"
import { AgentUserMessageBubble } from "../ui/agent-user-message-bubble"
import { AgentToolCall } from "../ui/agent-tool-call"
import { AgentToolRegistry } from "../ui/agent-tool-registry"

type TranscriptProps = Omit<
  ComponentProps<typeof IsolatedMessagesSection>,
  "UserBubbleComponent" | "ToolCallComponent" | "MessageGroupWrapper" | "toolRegistry"
>

export function ChatTranscriptMessages(props: TranscriptProps) {
  return (
    <IsolatedMessagesSection
      {...props}
      UserBubbleComponent={AgentUserMessageBubble}
      ToolCallComponent={AgentToolCall}
      MessageGroupWrapper={MessageGroup}
      toolRegistry={AgentToolRegistry}
    />
  )
}

interface MessageGroupProps {
  children: React.ReactNode
  isLastGroup?: boolean
}

function MessageGroup({ children, isLastGroup }: MessageGroupProps) {
  const groupRef = useRef<HTMLDivElement>(null)
  const userMessageRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const groupEl = groupRef.current
    if (!groupEl) return

    const bubbleEl = groupEl.querySelector("[data-user-bubble]") as HTMLDivElement | null
    if (!bubbleEl) return

    userMessageRef.current = bubbleEl

    const updateHeight = () => {
      const height = bubbleEl.offsetHeight
      groupEl.style.setProperty("--user-message-height", `${height}px`)
    }

    updateHeight()

    const observer = new ResizeObserver(updateHeight)
    observer.observe(bubbleEl)

    return () => observer.disconnect()
  }, [])

  return (
    <div
      ref={groupRef}
      className="relative"
      style={{
        ...(!isLastGroup && {
          contentVisibility: "auto",
          containIntrinsicSize: "auto 200px",
        }),
      }}
      data-last-group={isLastGroup || undefined}
    >
      {children}
    </div>
  )
}
