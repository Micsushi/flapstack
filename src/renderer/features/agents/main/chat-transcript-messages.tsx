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

// Message group wrapper - measures user message height for sticky todo positioning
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

    // Find the actual bubble element (not the wrapper which includes gradient)
    const bubbleEl = groupEl.querySelector("[data-user-bubble]") as HTMLDivElement | null
    if (!bubbleEl) return

    userMessageRef.current = bubbleEl

    const updateHeight = () => {
      const height = bubbleEl.offsetHeight
      // Set CSS variable directly on DOM - no React state, no re-renders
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
        // content-visibility: auto - браузер пропускает layout/paint для элементов вне viewport
        // Это ОГРОМНАЯ оптимизация для длинных чатов - рендерится только видимое
        // НЕ применяем к последней группе: она всегда видна и активно стримится,
        // content-visibility на ней мешает корректному scrollHeight во время стриминга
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
