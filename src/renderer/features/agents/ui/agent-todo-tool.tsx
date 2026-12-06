"use client"

import { memo, useState, useMemo, useEffect, useRef, useCallback } from "react"
import { useAtom, useAtomValue } from "jotai"
import { TextShimmer } from "../../../components/ui/text-shimmer"
import {
  IconSpinner,
  ExpandIcon,
  CollapseIcon,
  CheckIcon,
  PlanIcon,
  IconDoubleChevronRight,
  IconArrowRight,
} from "../../../components/ui/icons"
import { getToolStatus } from "./agent-tool-registry"
import { areToolPropsEqual } from "./agent-tool-utils"
import { cn } from "../../../lib/utils"
import { Circle } from "lucide-react"
import { AgentToolCall } from "./agent-tool-call"
import { currentTodosAtomFamily } from "../atoms"
import { alwaysExpandTodoListAtom } from "../../../lib/atoms"

export interface TodoItem {
  content: string
  status: "pending" | "in_progress" | "completed"
  activeForm?: string
}

interface AgentTodoToolProps {
  part: {
    type: string
    toolCallId: string
    state?: string
    input?: {
      todos?: TodoItem[]
    }
    output?: {
      oldTodos?: TodoItem[]
      newTodos?: TodoItem[]
    }
  }
  chatStatus?: string
  subChatId?: string
}

interface TodoChange {
  todo: TodoItem
  oldStatus?: TodoItem["status"]
  newStatus: TodoItem["status"]
  index: number
}

type ChangeType = "creation" | "single" | "multiple"

interface DetectedChanges {
  type: ChangeType
  items: TodoChange[]
}

function detectChanges(oldTodos: TodoItem[], newTodos: TodoItem[]): DetectedChanges {
  if (!oldTodos || oldTodos.length === 0) {
    return {
      type: "creation",
      items: newTodos.map((todo, index) => ({
        todo,
        newStatus: todo.status,
        index,
      })),
    }
  }

  const changes: TodoChange[] = []
  newTodos.forEach((newTodo, index) => {
    const oldTodo = oldTodos[index]
    if (!oldTodo || oldTodo.status !== newTodo.status) {
      changes.push({
        todo: newTodo,
        oldStatus: oldTodo?.status,
        newStatus: newTodo.status,
        index,
      })
    }
  })

  if (changes.length === 1) {
    return { type: "single", items: changes }
  }

  return { type: "multiple", items: changes }
}

function getStatusVerb(status: TodoItem["status"], content: string): string {
  switch (status) {
    case "in_progress":
      return `Started: ${content}`
    case "completed":
      return `Finished: ${content}`
    case "pending":
      return `Created: ${content}`
    default:
      return content
  }
}

function getStatusIconComponent(status: TodoItem["status"]) {
  switch (status) {
    case "completed":
      return CheckIcon
    case "in_progress":
      return IconSpinner
    default:
      return Circle
  }
}

const ProgressCircle = ({
  completed,
  total,
  size = 16,
  className,
}: {
  completed: number
  total: number
  size?: number
  className?: string
}) => {
  const cx = size / 2
  const cy = size / 2
  const outerRadius = (size - 1) / 2
  const innerRadius = outerRadius - 1.5

  const segments = []
  for (let i = 0; i < total; i++) {
    const startAngle = (i / total) * 360 - 90
    const endAngle = ((i + 1) / total) * 360 - 90
    const gap = total > 1 ? 4 : 0
    const adjustedStartAngle = startAngle + gap / 2
    const adjustedEndAngle = endAngle - gap / 2

    const startRad = (adjustedStartAngle * Math.PI) / 180
    const endRad = (adjustedEndAngle * Math.PI) / 180

    const x1 = cx + innerRadius * Math.cos(startRad)
    const y1 = cy + innerRadius * Math.sin(startRad)
    const x2 = cx + innerRadius * Math.cos(endRad)
    const y2 = cy + innerRadius * Math.sin(endRad)

    const largeArcFlag = endAngle - startAngle > 180 ? 1 : 0
    const pathData = `M ${cx} ${cy} L ${x1} ${y1} A ${innerRadius} ${innerRadius} 0 ${largeArcFlag} 1 ${x2} ${y2} Z`

    segments.push(
      <path
        key={i}
        d={pathData}
        fill={i < completed ? "currentColor" : "transparent"}
        opacity={i < completed ? 0.7 : 0.15}
      />,
    )
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className={cn("text-muted-foreground", className)}
    >
      <circle
        cx={cx}
        cy={cy}
        r={outerRadius}
        fill="none"
        stroke="currentColor"
        strokeWidth={0.5}
        opacity={0.3}
      />
      {segments}
    </svg>
  )
}

const TodoStatusIcon = ({
  status,
  isPending,
}: {
  status: TodoItem["status"]
  isPending?: boolean
}) => {
  if (isPending && status === "in_progress") {
    return (
      <div className="w-3.5 h-3.5 rounded-full bg-foreground flex items-center justify-center flex-shrink-0">
        <IconArrowRight className="w-2 h-2 text-background" />
      </div>
    )
  }

  switch (status) {
    case "completed":
      return (
        <div
          className="w-3.5 h-3.5 rounded-full bg-muted flex items-center justify-center flex-shrink-0"
          style={{ border: "0.5px solid hsl(var(--border))" }}
        >
          <CheckIcon className="w-2 h-2 text-muted-foreground" />
        </div>
      )
    case "in_progress":
      return (
        <div className="w-3.5 h-3.5 rounded-full bg-foreground flex items-center justify-center flex-shrink-0">
          <IconArrowRight className="w-2 h-2 text-background" />
        </div>
      )
    default:
      return (
        <div
          className="w-3.5 h-3.5 rounded-full flex items-center justify-center flex-shrink-0"
          style={{ border: "0.5px solid hsl(var(--muted-foreground) / 0.3)" }}
        />
      )
  }
}

const STATUS_ICONS = {
  completed: CheckIcon,
  in_progress: IconDoubleChevronRight,
  pending: Circle,
} as const

const TOOL_CALL_ICONS = {
  completed: CheckIcon,
  in_progress: IconSpinner,
  pending: Circle,
} as const

const TodoChangeItem = memo(function TodoChangeItem({
  change,
  showSeparator,
}: {
  change: TodoChange
  showSeparator: boolean
}) {
  const StatusIcon = STATUS_ICONS[change.newStatus] || STATUS_ICONS.pending
  return (
    <div className="flex items-center gap-1 flex-shrink-0">
      <StatusIcon className="w-3 h-3" />
      <span className="truncate">{change.todo.content}</span>
      {showSeparator && <span className="mx-0.5">,</span>}
    </div>
  )
})

const TodoListItem = memo(function TodoListItem({
  todo,
  isPending,
  isLast,
}: {
  todo: TodoItem
  isPending: boolean
  isLast: boolean
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-2 px-2.5 py-1.5",
        !isLast && "border-b border-border/30",
      )}
    >
      <TodoStatusIcon status={todo.status} isPending={isPending} />
      <span
        className={cn(
          "text-xs truncate",
          isPending
            ? "text-muted-foreground"
            : todo.status === "completed"
              ? "line-through text-muted-foreground"
              : todo.status === "pending"
                ? "text-muted-foreground"
                : "text-foreground",
        )}
      >
        {todo.content}
      </span>
    </div>
  )
})

export const AgentTodoTool = memo(function AgentTodoTool({
  part,
  chatStatus,
  subChatId,
}: AgentTodoToolProps) {
  const alwaysExpandTodoList = useAtomValue(alwaysExpandTodoListAtom)

  const todosAtom = useMemo(() => currentTodosAtomFamily(subChatId || "default"), [subChatId])
  const [todoState, setTodoState] = useAtom(todosAtom)
  const syncedTodos = todoState.todos
  const creationToolCallId = todoState.creationToolCallId

  const syncedTodosRef = useRef(syncedTodos)
  syncedTodosRef.current = syncedTodos

  const creationToolCallIdRef = useRef(creationToolCallId)
  creationToolCallIdRef.current = creationToolCallId

  const rawOldTodos = part.output?.oldTodos || []
  const newTodos = part.input?.todos || part.output?.newTodos || []

  const isStreaming = part.state === "input-streaming"

  const hasOutputWithEmptyOldTodos =
    part.output !== undefined &&
    "oldTodos" in part.output &&
    Array.isArray(part.output.oldTodos) &&
    part.output.oldTodos.length === 0
  const isNewGeneration =
    hasOutputWithEmptyOldTodos &&
    newTodos.length > 0 &&
    syncedTodos.length > 0 &&
    creationToolCallId !== null &&
    creationToolCallId !== part.toolCallId
  const isCreationToolCall =
    creationToolCallId === null || creationToolCallId === part.toolCallId || isNewGeneration

  const oldTodos = useMemo(() => {
    if (rawOldTodos.length > 0) {
      return rawOldTodos
    }
    if (syncedTodos.length > 0 && !isCreationToolCall) {
      return syncedTodos
    }
    return []
  }, [rawOldTodos, syncedTodos, isCreationToolCall])

  const changes = useMemo(() => detectChanges(oldTodos, newTodos), [oldTodos, newTodos])

  const [isExpanded, setIsExpanded] = useState(alwaysExpandTodoList)
  const { isPending } = getToolStatus(part, chatStatus)

  useEffect(() => {
    if (alwaysExpandTodoList && !isExpanded) {
      setIsExpanded(true)
    }
  }, [alwaysExpandTodoList])

  const handleToggleExpand = useCallback(() => {
    setIsExpanded((prev) => !prev)
  }, [])

  const handleExpand = useCallback(() => {
    setIsExpanded(true)
  }, [])

  const handleCollapse = useCallback(() => {
    setIsExpanded(false)
  }, [])

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault()
      setIsExpanded((prev) => !prev)
    }
  }, [])

  useEffect(() => {
    if (newTodos.length > 0) {
      const currentSyncedTodos = syncedTodosRef.current
      const currentCreationToolCallId = creationToolCallIdRef.current

      const hasOutputWithEmptyOldTodos =
        part.output !== undefined &&
        "oldTodos" in part.output &&
        Array.isArray(part.output.oldTodos) &&
        part.output.oldTodos.length === 0

      const isNewGenerationLocal =
        hasOutputWithEmptyOldTodos &&
        newTodos.length > 0 &&
        currentSyncedTodos.length > 0 &&
        currentCreationToolCallId !== null &&
        currentCreationToolCallId !== part.toolCallId

      const isCreationToolCallLocal =
        currentCreationToolCallId === null ||
        currentCreationToolCallId === part.toolCallId ||
        isNewGenerationLocal

      const shouldUpdate = isCreationToolCallLocal || newTodos.length >= currentSyncedTodos.length

      const newCreationId = isNewGenerationLocal
        ? part.toolCallId
        : currentCreationToolCallId === null
          ? part.toolCallId
          : currentCreationToolCallId

      if (shouldUpdate) {
        const newTodosJson = JSON.stringify(newTodos)
        const syncedTodosJson = JSON.stringify(currentSyncedTodos)

        if (newTodosJson !== syncedTodosJson || currentCreationToolCallId !== newCreationId) {
          setTodoState({ todos: newTodos, creationToolCallId: newCreationId })
        }
      }
    }
  }, [newTodos, setTodoState, part.toolCallId, part.output])

  if (!isCreationToolCall && isStreaming) {
    return (
      <div className="flex items-start gap-1.5 py-0.5 rounded-md px-2">
        <div className="flex-1 min-w-0 flex items-center gap-1.5">
          <div className="text-xs text-muted-foreground flex items-center gap-1.5 min-w-0">
            <span className="font-medium whitespace-nowrap flex-shrink-0">
              <TextShimmer
                as="span"
                duration={1.2}
                className="inline-flex items-center text-xs leading-none h-4 m-0"
              >
                Updating to-dos...
              </TextShimmer>
            </span>
          </div>
        </div>
      </div>
    )
  }

  if (newTodos.length === 0 || (isStreaming && !part.input?.todos)) {
    if (!isCreationToolCall) {
      return null
    }

    return (
      <div
        className="mx-2 sticky z-[5] bg-background"
        style={{ top: "calc(var(--user-message-height, 28px) - 29px)" }}
      >
        <div className="rounded-lg border border-border bg-muted/30 px-2.5 py-1.5">
          <div className="flex items-center gap-1.5">
            <PlanIcon className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
            <span className="text-xs font-medium whitespace-nowrap flex-shrink-0">
              {isPending ? (
                <TextShimmer
                  as="span"
                  duration={1.2}
                  className="inline-flex items-center text-xs leading-none h-4 m-0"
                >
                  Creating to-do list...
                </TextShimmer>
              ) : (
                "Creating to-do list..."
              )}
            </span>
          </div>
        </div>
      </div>
    )
  }

  if (changes.type === "single" && !(alwaysExpandTodoList && isCreationToolCall)) {
    const change = changes.items[0]
    const IconComponent = TOOL_CALL_ICONS[change.newStatus] || TOOL_CALL_ICONS.pending

    const titleText =
      change.newStatus === "in_progress" && change.todo.activeForm
        ? change.todo.activeForm
        : change.todo.content

    return (
      <AgentToolCall
        icon={IconComponent}
        title={getStatusVerb(change.newStatus, titleText)}
        isPending={isPending}
        isError={false}
      />
    )
  }

  if (changes.type === "multiple" && !(alwaysExpandTodoList && isCreationToolCall)) {
    const completedChanges = changes.items.filter((c) => c.newStatus === "completed").length
    const startedChanges = changes.items.filter((c) => c.newStatus === "in_progress").length

    let summaryTitle = "Updated to-dos"
    if (completedChanges > 0 && startedChanges === 0) {
      summaryTitle = `Finished ${completedChanges} ${completedChanges === 1 ? "task" : "tasks"}`
    } else if (startedChanges > 0 && completedChanges === 0) {
      summaryTitle = `Started ${startedChanges} ${startedChanges === 1 ? "task" : "tasks"}`
    } else if (completedChanges > 0 && startedChanges > 0) {
      summaryTitle = `Updated ${changes.items.length} ${changes.items.length === 1 ? "task" : "tasks"}`
    }

    const MAX_VISIBLE_ITEMS = 3
    const visibleItems = changes.items.slice(0, MAX_VISIBLE_ITEMS)
    const remainingCount = changes.items.length - MAX_VISIBLE_ITEMS

    return (
      <div className="flex items-start gap-1.5 py-0.5 rounded-md px-2">
        <div className="flex-1 min-w-0 flex items-center gap-1.5">
          <div className="text-xs text-muted-foreground flex items-center gap-1.5 min-w-0">
            <span className="font-medium whitespace-nowrap flex-shrink-0">
              {isPending ? (
                <TextShimmer
                  as="span"
                  duration={1.2}
                  className="inline-flex items-center text-xs leading-none h-4 m-0"
                >
                  {summaryTitle}
                </TextShimmer>
              ) : (
                summaryTitle
              )}
            </span>
            <div className="flex items-center gap-1 text-muted-foreground/60 font-normal truncate min-w-0">
              {visibleItems.map((c, idx) => (
                <TodoChangeItem
                  key={idx}
                  change={c}
                  showSeparator={idx < visibleItems.length - 1}
                />
              ))}
              {remainingCount > 0 && (
                <span className="text-muted-foreground/60 whitespace-nowrap flex-shrink-0">
                  +{remainingCount} more
                </span>
              )}
            </div>
          </div>
        </div>
      </div>
    )
  }

  const displayTodos = syncedTodos.length > 0 ? syncedTodos : newTodos
  const completedCount = displayTodos.filter((t) => t.status === "completed").length
  const inProgressCount = displayTodos.filter((t) => t.status === "in_progress").length
  const totalTodos = displayTodos.length

  const visualProgress = completedCount + inProgressCount

  const currentTask =
    displayTodos.find((t) => t.status === "in_progress") ||
    displayTodos.find((t) => t.status === "pending")

  const currentTaskIndex = currentTask
    ? displayTodos.findIndex((t) => t === currentTask) + 1
    : completedCount

  return (
    <div
      className={cn("mx-2", isCreationToolCall && "sticky z-[5] bg-background")}
      style={
        isCreationToolCall
          ? {
              top: "calc(var(--user-message-height, 28px) - 29px)",
            }
          : undefined
      }
    >
      <div
        className="rounded-t-lg border border-b-0 border-border bg-muted/30 px-2.5 py-1.5 cursor-pointer hover:bg-muted/40 transition-colors duration-150"
        onClick={handleToggleExpand}
        role="button"
        aria-expanded={isExpanded}
        aria-label={`To-do list with ${totalTodos} items. Click to ${isExpanded ? "collapse" : "expand"}`}
        tabIndex={0}
        onKeyDown={handleKeyDown}
      >
        <div className="flex items-center gap-1.5">
          <PlanIcon className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
          <span className="text-xs font-medium text-foreground">To-dos</span>
          <span className="text-xs text-muted-foreground truncate flex-1">
            {displayTodos[0]?.content || "To-do list"}
          </span>
          <div className="relative w-4 h-4 flex-shrink-0">
            <ExpandIcon
              className={cn(
                "absolute inset-0 w-4 h-4 text-muted-foreground transition-[opacity,transform] duration-200 ease-out",
                isExpanded ? "opacity-0 scale-75" : "opacity-100 scale-100",
              )}
            />
            <CollapseIcon
              className={cn(
                "absolute inset-0 w-4 h-4 text-muted-foreground transition-[opacity,transform] duration-200 ease-out",
                isExpanded ? "opacity-100 scale-100" : "opacity-0 scale-75",
              )}
            />
          </div>
        </div>
      </div>

      <div className="rounded-b-lg border border-border bg-muted/20 shadow-xl shadow-background">
        {!isExpanded && (
          <div
            className="flex items-center gap-2.5 px-2.5 py-1.5 cursor-pointer hover:bg-muted/30 transition-colors duration-150"
            onClick={handleExpand}
          >
            {completedCount === totalTodos && totalTodos > 0 ? (
              <div
                className="w-4 h-4 rounded-full bg-muted flex items-center justify-center flex-shrink-0"
                style={{ border: "0.5px solid hsl(var(--border))" }}
              >
                <CheckIcon className="w-2.5 h-2.5 text-muted-foreground" />
              </div>
            ) : (
              <ProgressCircle
                completed={visualProgress}
                total={totalTodos}
                size={16}
                className="flex-shrink-0"
              />
            )}

            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              {currentTask && (
                <span className="text-xs text-muted-foreground truncate">
                  {currentTask.status === "in_progress"
                    ? currentTask.activeForm || currentTask.content
                    : currentTask.content}
                </span>
              )}
              {!currentTask && completedCount === totalTodos && totalTodos > 0 && (
                <span className="text-xs text-muted-foreground truncate">
                  {displayTodos[totalTodos - 1]?.content}
                </span>
              )}
            </div>

            <span className="text-xs text-muted-foreground tabular-nums flex-shrink-0">
              {currentTaskIndex}/{totalTodos}
            </span>
          </div>
        )}

        {isExpanded && (
          <div className="max-h-[300px] overflow-y-auto cursor-pointer" onClick={handleCollapse}>
            {displayTodos.map((todo, idx) => (
              <TodoListItem
                key={idx}
                todo={todo}
                isPending={isPending}
                isLast={idx === displayTodos.length - 1}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}, areToolPropsEqual)
