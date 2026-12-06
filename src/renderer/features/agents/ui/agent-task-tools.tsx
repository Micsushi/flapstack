"use client"

import { ChevronsUpDown } from "lucide-react"
import { useSetAtom } from "jotai"
import { memo, useEffect, useMemo, useState } from "react"
import { CheckIcon, PlanIcon } from "../../../components/ui/icons"
import { TextShimmer } from "../../../components/ui/text-shimmer"
import { cn } from "../../../lib/utils"
import { currentTaskToolsAtomFamily } from "../atoms"
import { getToolStatus } from "./agent-tool-registry"

/**
 * Format a task subject with its ID prefix.
 * Returns "1. Subject" format for consistent display across the app.
 *
 * @param taskId - The task ID (usually a number as string)
 * @param subject - The task subject/title
 * @returns Formatted string like "1. Subject"
 */
export function formatTaskSubject(taskId: string, subject: string): string {
  return `${taskId}. ${subject}`
}

interface TaskChange {
  id: string
  subject: string
  description?: string
  activeForm?: string
  changeType: "created" | "status_changed" | "updated" | "deleted"
  oldStatus?: "pending" | "in_progress" | "completed"
  newStatus?: "pending" | "in_progress" | "completed"
  updatedFields?: string[]
  blockedByIds?: string[]
  blocksIds?: string[]
}

interface TaskSnapshot {
  id: string
  subject: string
  description?: string
  activeForm?: string
  status: "pending" | "in_progress" | "completed"
  blockedBy?: string[]
  blocks?: string[]
}

const snapshotHistoryCache = new Map<string, Map<string, Map<string, TaskSnapshot>>>()

const groupOrderCache = new Map<string, string[]>()

const MAX_CACHED_SUBCHATS = 20

function evictOldestCaches() {
  if (snapshotHistoryCache.size > MAX_CACHED_SUBCHATS) {
    const keys = Array.from(snapshotHistoryCache.keys())
    for (const key of keys.slice(0, keys.length - MAX_CACHED_SUBCHATS)) {
      snapshotHistoryCache.delete(key)
      groupOrderCache.delete(key)
    }
  }
}

export function clearTaskSnapshotCache(subChatId: string) {
  snapshotHistoryCache.delete(subChatId)
  groupOrderCache.delete(subChatId)
}

interface TaskInfo {
  id: string
  subject: string
  rawSubject?: string
  description?: string
  status: "pending" | "in_progress" | "completed"
  blockedBy?: string[]
  blocks?: string[]
  owner?: string
}

interface AgentTaskToolsGroupProps {
  parts: any[]
  chatStatus?: string
  isStreaming: boolean
  subChatId: string
}

function mergeArrays(existing?: string[], toAdd?: string[]): string[] | undefined {
  if (!existing && !toAdd) return undefined
  const result = new Set([...(existing || []), ...(toAdd || [])])
  return result.size > 0 ? Array.from(result) : undefined
}

function updateTaskSnapshotFromParts(
  parts: any[],
  existingSnapshot: Map<string, TaskSnapshot>,
): Map<string, TaskSnapshot> {
  const tasks = new Map(existingSnapshot)

  for (const part of parts) {
    if (part?.state === "input-streaming") continue

    if (part?.type === "tool-TaskCreate") {
      const id = part.output?.task?.id
      if (id) {
        tasks.set(id, {
          id,
          subject: part.input?.subject ?? "Task",
          description: part.input?.description,
          activeForm: part.input?.activeForm,
          status: "pending",
        })
      }
    }

    if (part?.type === "tool-TaskUpdate") {
      const taskId = part.input?.taskId
      if (!taskId) continue

      if (part.input?.status === "deleted") {
        tasks.delete(taskId)
        continue
      }

      const existing = tasks.get(taskId)
      const statusChange = part.output?.statusChange

      tasks.set(taskId, {
        id: taskId,
        subject: part.input?.subject ?? existing?.subject ?? `Task #${taskId}`,
        description: part.input?.description ?? existing?.description,
        activeForm: part.input?.activeForm ?? existing?.activeForm,
        status: statusChange?.to ?? part.input?.status ?? existing?.status ?? "pending",
        blockedBy: mergeArrays(existing?.blockedBy, part.input?.addBlockedBy),
        blocks: mergeArrays(existing?.blocks, part.input?.addBlocks),
      })
    }

    if (part?.type === "tool-TaskList" && Array.isArray(part.output?.tasks)) {
      for (const task of part.output.tasks) {
        const id = task.id
        if (id) {
          const existing = tasks.get(id)
          tasks.set(id, {
            id,
            subject: task.subject ?? "Task",
            description: task.description ?? existing?.description,
            activeForm: task.activeForm ?? existing?.activeForm,
            status: task.status ?? "pending",
            blockedBy: task.blockedBy,
            blocks: task.blocks,
          })
        }
      }
    }

    if (part?.type === "tool-TaskGet" && part.output?.task) {
      const task = part.output.task
      const id = task.id
      if (id) {
        const existing = tasks.get(id)
        tasks.set(id, {
          id,
          subject: task.subject ?? "Task",
          description: task.description ?? existing?.description,
          activeForm: task.activeForm ?? existing?.activeForm,
          status: task.status ?? "pending",
          blockedBy: task.blockedBy,
          blocks: task.blocks,
        })
      }
    }
  }

  return tasks
}

function compareTaskIds(a: string, b: string): number {
  const numA = parseInt(a, 10)
  const numB = parseInt(b, 10)
  if (!isNaN(numA) && !isNaN(numB)) {
    return numA - numB
  }
  return a.localeCompare(b)
}

interface ExtractedChanges {
  changes: TaskChange[]
  taskSubjects: Map<string, string>
}

interface ExtractedReadData {
  taskList: TaskInfo[] | null
  taskGet: TaskInfo | null
}

/**
 * Extract changes from parts array - only shows what ACTUALLY changed in this group
 * Does NOT build a full task list - just the diffs
 * Also returns taskSubjects map for resolving dependency names within this group
 *
 * @param snapshotSubjects - Optional map of task subjects from snapshot history (for cross-group resolution)
 */
function extractChangesFromParts(
  parts: any[],
  snapshotSubjects?: Map<string, string>,
): ExtractedChanges {
  if (!parts || !Array.isArray(parts)) return { changes: [], taskSubjects: new Map() }

  const changes: TaskChange[] = []
  const seenTaskIds = new Set<string>()

  const taskSubjects = new Map<string, string>()

  if (snapshotSubjects) {
    for (const [id, subject] of snapshotSubjects) {
      taskSubjects.set(id, subject)
    }
  }

  for (const part of parts) {
    if (part?.type === "tool-TaskCreate") {
      const id = part.output?.task?.id
      const subject = part.input?.subject
      if (id && subject) {
        taskSubjects.set(id, formatTaskSubject(id, subject))
      }
    }

    if (part?.type === "tool-TaskList" && Array.isArray(part.output?.tasks)) {
      for (const task of part.output.tasks) {
        const id = task.id
        const subject = task.subject
        if (id && subject) {
          taskSubjects.set(id, formatTaskSubject(id, subject))
        }
      }
    }

    if (part?.type === "tool-TaskGet" && part.output?.task) {
      const task = part.output.task
      const id = task.id
      const subject = task.subject
      if (id && subject) {
        taskSubjects.set(id, formatTaskSubject(id, subject))
      }
    }
  }

  for (const part of parts) {
    if (!part) continue

    if (part.type === "tool-TaskCreate") {
      const id = part.output?.task?.id

      if (!id) continue

      if (seenTaskIds.has(id)) continue
      seenTaskIds.add(id)

      const rawSubject = part.input?.subject ?? "Task"
      const formattedSubject = formatTaskSubject(id, rawSubject)

      changes.push({
        id,
        subject: formattedSubject,
        description: part.input?.description,
        activeForm: part.input?.activeForm,
        changeType: "created",
        newStatus: "pending",
      })
    }

    if (part.type === "tool-TaskUpdate") {
      const taskId = part.input?.taskId
      if (!taskId) continue

      const inputSubject = part.input?.subject
      const subject = inputSubject
        ? formatTaskSubject(taskId, inputSubject)
        : (taskSubjects.get(taskId) ?? formatTaskSubject(taskId, `Task #${taskId}`))

      let existingIdx = changes.findIndex((c) => c.id === taskId)

      if (part.input?.status === "deleted") {
        if (existingIdx !== -1) {
          changes.splice(existingIdx, 1)
        } else {
          changes.push({
            id: taskId,
            subject,
            changeType: "deleted",
          })
        }
        continue
      }

      const statusChange = part.output?.statusChange
      const updatedFields = part.output?.updatedFields ?? []
      const blockedBy = part.input?.addBlockedBy
      const blocks = part.input?.addBlocks

      if (existingIdx === -1) {
        const inputStatus = part.input?.status
        const isStatusChange = statusChange || (inputStatus && inputStatus !== "deleted")

        const newChange: TaskChange = {
          id: taskId,
          subject,
          changeType: isStatusChange ? "status_changed" : "updated",
        }
        if (statusChange) {
          newChange.oldStatus = statusChange.from
          newChange.newStatus = statusChange.to
        } else if (inputStatus && inputStatus !== "deleted") {
          newChange.newStatus = inputStatus
        }
        if (updatedFields.length > 0) {
          newChange.updatedFields = updatedFields
        }
        if (blockedBy) newChange.blockedByIds = blockedBy
        if (blocks) newChange.blocksIds = blocks

        changes.push(newChange)
      } else {
        const existing = changes[existingIdx]

        if (statusChange) {
          existing.newStatus = statusChange.to
          if (existing.changeType !== "created") {
            existing.changeType = "status_changed"
            existing.oldStatus = statusChange.from
          }
        }

        if (updatedFields.length > 0) {
          existing.updatedFields = [...(existing.updatedFields || []), ...updatedFields]
        }

        if (blockedBy) existing.blockedByIds = blockedBy
        if (blocks) existing.blocksIds = blocks
      }
    }
  }

  return { changes, taskSubjects }
}

function extractReadDataFromParts(parts: any[]): ExtractedReadData {
  if (!parts || !Array.isArray(parts)) return { taskList: null, taskGet: null }

  let taskList: TaskInfo[] | null = null
  let taskGet: TaskInfo | null = null

  for (const part of parts) {
    if (!part) continue

    if (part.type === "tool-TaskList" && Array.isArray(part.output?.tasks)) {
      taskList = part.output.tasks.map((task: any) => {
        const id = task.id ?? ""
        const rawSubject = task.subject ?? "Task"
        return {
          id,
          subject: id ? formatTaskSubject(id, rawSubject) : rawSubject,
          description: task.description,
          status: task.status ?? "pending",
          blockedBy: task.blockedBy,
          blocks: task.blocks,
          owner: task.owner,
        }
      })
    }

    if (part.type === "tool-TaskGet" && part.output?.task) {
      const task = part.output.task
      const id = task.id ?? ""
      const rawSubject = task.subject ?? "Task"
      taskGet = {
        id,
        subject: id ? formatTaskSubject(id, rawSubject) : rawSubject,
        rawSubject,
        description: task.description,
        status: task.status ?? "pending",
        blockedBy: task.blockedBy,
        blocks: task.blocks,
        owner: task.owner,
      }
    }
  }

  return { taskList, taskGet }
}

function getChangeDescription(change: TaskChange): string | null {
  switch (change.changeType) {
    case "created":
      return null
    case "deleted":
      return "Deleted"
    case "status_changed":
      if (change.newStatus === "in_progress") return "Started"
      if (change.newStatus === "completed") return "Completed"
      if (change.newStatus === "pending") return "Reset to pending"
      return "Updated"
    case "updated":
      if (change.updatedFields?.includes("blockedBy") || change.updatedFields?.includes("blocks")) {
        return null
      }
      return "Updated"
    default:
      return "Changed"
  }
}

const InProgressIcon = ({ size = 14 }: { size?: number }) => {
  const cx = size / 2
  const cy = size / 2
  const outerRadius = (size - 1) / 2
  const innerRadius = outerRadius - 1.5

  const startAngle = -90
  const endAngle = 0

  const startRad = (startAngle * Math.PI) / 180
  const endRad = (endAngle * Math.PI) / 180

  const x1 = cx + innerRadius * Math.cos(startRad)
  const y1 = cy + innerRadius * Math.sin(startRad)
  const x2 = cx + innerRadius * Math.cos(endRad)
  const y2 = cy + innerRadius * Math.sin(endRad)

  const pathData = `M ${cx} ${cy} L ${x1} ${y1} A ${innerRadius} ${innerRadius} 0 0 1 ${x2} ${y2} Z`

  return (
    <svg
      width={size}
      height={size}
      viewBox={`0 0 ${size} ${size}`}
      className="text-muted-foreground flex-shrink-0"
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
      <path d={pathData} fill="currentColor" opacity={0.7} />
    </svg>
  )
}

const ChangeStatusIcon = ({ change }: { change: TaskChange }) => {
  if (change.changeType === "status_changed" || change.changeType === "created") {
    const status = change.newStatus ?? "pending"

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
        return <InProgressIcon />
      default:
        return (
          <div
            className="w-3.5 h-3.5 rounded-full flex items-center justify-center flex-shrink-0"
            style={{ border: "1px solid hsl(var(--muted-foreground) / 0.3)" }}
          />
        )
    }
  }

  return (
    <div
      className="w-3.5 h-3.5 rounded-full flex items-center justify-center flex-shrink-0"
      style={{ border: "1px solid hsl(var(--muted-foreground) / 0.3)" }}
    />
  )
}

const TaskStatusIcon = ({ status }: { status: "pending" | "in_progress" | "completed" }) => {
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
      return <InProgressIcon />
    default:
      return (
        <div
          className="w-3.5 h-3.5 rounded-full flex items-center justify-center flex-shrink-0"
          style={{ border: "1px solid hsl(var(--muted-foreground) / 0.3)" }}
        />
      )
  }
}

const BlockingTasksList = memo(function BlockingTasksList({
  blockedByIds,
  taskSubjects,
  taskSnapshot,
}: {
  blockedByIds: string[]
  taskSubjects: Map<string, string>
  taskSnapshot: Map<string, TaskSnapshot>
}) {
  if (!blockedByIds || blockedByIds.length === 0) return null

  const sortedIds = [...blockedByIds].sort(compareTaskIds)

  return (
    <div className="mt-2 space-y-1.5">
      {sortedIds.map((id) => {
        const subject = taskSubjects.get(id) ?? `#${id}`
        const status = taskSnapshot.get(id)?.status ?? "pending"

        return (
          <div key={id} className="flex items-center gap-2">
            <TaskStatusIcon status={status} />
            <span className="text-xs text-muted-foreground/70">{subject}</span>
          </div>
        )
      })}
    </div>
  )
})

const TaskInfoItem = memo(function TaskInfoItem({
  task,
  isLast,
  taskSubjects,
  taskSnapshot,
}: {
  task: TaskInfo
  isLast: boolean
  taskSubjects: Map<string, string>
  taskSnapshot: Map<string, TaskSnapshot>
}) {
  const hasBlockedBy = task.blockedBy && task.blockedBy.length > 0

  let blocksDesc: string | null = null
  if (task.blocks && task.blocks.length > 0) {
    const deps = task.blocks.map((id) => taskSubjects.get(id) ?? `#${id}`).join(", ")
    blocksDesc = `blocks ${deps}`
  }

  return (
    <div
      className={cn("flex items-start gap-2 px-2.5 py-2", !isLast && "border-b border-border/30")}
    >
      <div className="h-4 flex items-center flex-shrink-0">
        <TaskStatusIcon status={task.status} />
      </div>
      <div className="flex-1 min-w-0 flex flex-col">
        <span className="text-xs text-muted-foreground">{task.subject}</span>
        {hasBlockedBy && (
          <BlockingTasksList
            blockedByIds={task.blockedBy!}
            taskSubjects={taskSubjects}
            taskSnapshot={taskSnapshot}
          />
        )}
        {blocksDesc && <p className="text-xs text-muted-foreground/70 mt-0.5">{blocksDesc}</p>}
        {task.owner && (
          <p className="text-xs text-muted-foreground/70 mt-0.5">owner: {task.owner}</p>
        )}
      </div>
    </div>
  )
})

const ChangeItem = memo(function ChangeItem({
  change,
  isLast,
  taskSubjects,
  taskSnapshot,
}: {
  change: TaskChange
  isLast: boolean
  taskSubjects: Map<string, string>
  taskSnapshot: Map<string, TaskSnapshot>
}) {
  const statusSuffix = getChangeDescription(change)
  const displayText =
    change.newStatus === "in_progress" && change.activeForm ? change.activeForm : change.subject

  const hasBlockedBy = change.blockedByIds && change.blockedByIds.length > 0

  let blocksDesc: string | null = null
  if (change.blocksIds && change.blocksIds.length > 0) {
    const deps = change.blocksIds.map((id) => taskSubjects.get(id) ?? `#${id}`).join(", ")
    blocksDesc = `blocks ${deps}`
  }

  return (
    <div
      className={cn("flex items-start gap-2 px-2.5 py-2", !isLast && "border-b border-border/30")}
    >
      <div className="h-4 flex items-center flex-shrink-0">
        <ChangeStatusIcon change={change} />
      </div>
      <div className="flex-1 min-w-0 flex flex-col">
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-xs text-muted-foreground">{displayText}</span>
          {statusSuffix && <span className="text-xs text-muted-foreground/60">{statusSuffix}</span>}
        </div>
        {change.description && change.changeType === "created" && (
          <p className="text-xs text-muted-foreground/70 mt-0.5 line-clamp-2">
            {change.description}
          </p>
        )}
        {hasBlockedBy && (
          <BlockingTasksList
            blockedByIds={change.blockedByIds!}
            taskSubjects={taskSubjects}
            taskSnapshot={taskSnapshot}
          />
        )}
        {blocksDesc && <p className="text-xs text-muted-foreground/70 mt-0.5">{blocksDesc}</p>}
      </div>
    </div>
  )
})

export const AgentTaskToolsGroup = memo(function AgentTaskToolsGroup({
  parts,
  chatStatus,
  isStreaming,
  subChatId,
}: AgentTaskToolsGroupProps) {
  const { previousSnapshot, currentSnapshot } = useMemo(() => {
    const emptySnapshot = new Map<string, TaskSnapshot>()

    if (!subChatId) {
      return { previousSnapshot: emptySnapshot, currentSnapshot: emptySnapshot }
    }

    const groupKey = parts[0]?.toolCallId ?? ""
    if (!groupKey) {
      return { previousSnapshot: emptySnapshot, currentSnapshot: emptySnapshot }
    }

    let historyMap = snapshotHistoryCache.get(subChatId)
    if (!historyMap) {
      historyMap = new Map()
      snapshotHistoryCache.set(subChatId, historyMap)
    }

    let groupOrder = groupOrderCache.get(subChatId)
    if (!groupOrder) {
      groupOrder = []
      groupOrderCache.set(subChatId, groupOrder)
    }

    let previousSnapshot = emptySnapshot
    const groupIndex = groupOrder.indexOf(groupKey)

    if (groupIndex > 0) {
      const prevGroupKey = groupOrder[groupIndex - 1]
      previousSnapshot = historyMap.get(prevGroupKey) ?? emptySnapshot
    } else if (groupIndex === -1 && groupOrder.length > 0) {
      const lastGroupKey = groupOrder[groupOrder.length - 1]
      previousSnapshot = historyMap.get(lastGroupKey) ?? emptySnapshot
    }

    const currentSnapshot = updateTaskSnapshotFromParts(parts, previousSnapshot)

    historyMap.set(groupKey, currentSnapshot)

    if (groupIndex === -1) {
      groupOrder.push(groupKey)
    }

    evictOldestCaches()

    return { previousSnapshot, currentSnapshot }
  }, [parts, subChatId])

  const taskToolsAtom = useMemo(
    () => currentTaskToolsAtomFamily(subChatId || "default"),
    [subChatId],
  )
  const setTaskToolsState = useSetAtom(taskToolsAtom)

  useEffect(() => {
    if (!subChatId) return

    const groupOrder = groupOrderCache.get(subChatId)
    const historyMap = snapshotHistoryCache.get(subChatId)
    if (!groupOrder || !historyMap || groupOrder.length === 0) return

    const lastGroupKey = groupOrder[groupOrder.length - 1]
    const fullSnapshot = historyMap.get(lastGroupKey)
    if (!fullSnapshot || fullSnapshot.size === 0) return

    const tasks = Array.from(fullSnapshot.values()).map((snap) => ({
      id: snap.id,
      subject: snap.subject,
      description: snap.description,
      activeForm: snap.activeForm,
      status: snap.status,
    }))
    tasks.sort((a, b) => {
      const numA = parseInt(a.id, 10)
      const numB = parseInt(b.id, 10)
      if (!isNaN(numA) && !isNaN(numB)) return numA - numB
      return a.id.localeCompare(b.id)
    })
    setTaskToolsState({ tasks })
  }, [currentSnapshot, subChatId, setTaskToolsState])

  const snapshotSubjects = useMemo(() => {
    const subjects = new Map<string, string>()

    for (const [id, task] of previousSnapshot) {
      subjects.set(id, formatTaskSubject(id, task.subject))
    }

    for (const [id, task] of currentSnapshot) {
      subjects.set(id, formatTaskSubject(id, task.subject))
    }

    return subjects
  }, [previousSnapshot, currentSnapshot])

  const { changes, taskSubjects } = useMemo(
    () => extractChangesFromParts(parts, snapshotSubjects),
    [parts, snapshotSubjects],
  )

  const enhancedTaskSubjects = useMemo(() => {
    const subjects = new Map(snapshotSubjects)

    for (const [id, subject] of taskSubjects) {
      subjects.set(id, subject)
    }

    return subjects
  }, [snapshotSubjects, taskSubjects])

  const { taskList, taskGet } = useMemo(() => extractReadDataFromParts(parts), [parts])

  const anyPending = useMemo(() => {
    return parts.some((part) => {
      const { isPending } = getToolStatus(part, chatStatus)
      return isPending
    })
  }, [parts, chatStatus])

  const hasChanges = changes.length > 0
  const hasTaskList = taskList !== null && taskList.length > 0
  const hasTaskGet = taskGet !== null
  const hasAnything = hasChanges || hasTaskList || hasTaskGet

  const isReadOnly = !hasChanges && (hasTaskList || hasTaskGet)
  const [isExpanded, setIsExpanded] = useState(false)

  if (!hasAnything) {
    if (isStreaming || anyPending) {
      return (
        <div className="mx-2">
          <div className="rounded-lg border border-border bg-muted/30 px-2.5 py-1.5">
            <div className="flex items-center gap-1.5">
              <PlanIcon className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
              <span className="text-xs font-medium whitespace-nowrap flex-shrink-0">
                <TextShimmer
                  as="span"
                  duration={1.2}
                  className="inline-flex items-center text-xs leading-none h-4 m-0"
                >
                  Updating tasks...
                </TextShimmer>
              </span>
            </div>
          </div>
        </div>
      )
    }
    return null
  }

  let headerText = "Tasks"

  if (hasChanges) {
    const createdCount = changes.filter((c) => c.changeType === "created").length
    const completedCount = changes.filter((c) => c.newStatus === "completed").length
    const startedCount = changes.filter((c) => c.newStatus === "in_progress").length

    if (createdCount > 0 && createdCount === changes.length) {
      headerText = `Created ${createdCount} task${createdCount > 1 ? "s" : ""}`
    } else if (completedCount > 0 && completedCount === changes.length) {
      headerText = `Completed ${completedCount} task${completedCount > 1 ? "s" : ""}`
    } else if (startedCount > 0 && startedCount === changes.length) {
      headerText = `Started ${startedCount} task${startedCount > 1 ? "s" : ""}`
    } else {
      headerText = `${changes.length} task update${changes.length > 1 ? "s" : ""}`
    }
  } else if (hasTaskList) {
    headerText = `List ${taskList!.length} task${taskList!.length > 1 ? "s" : ""}`
  } else if (hasTaskGet) {
    headerText = `__TASK_GET__${taskGet!.id}__${taskGet!.rawSubject ?? taskGet!.subject}`
  }

  const itemsToRender: Array<{ type: "change" | "task"; data: TaskChange | TaskInfo }> = []

  if (hasChanges) {
    const sortedChanges = [...changes].sort((a, b) => compareTaskIds(a.id, b.id))
    for (const change of sortedChanges) {
      itemsToRender.push({ type: "change", data: change })
    }
  } else if (hasTaskList) {
    const sortedTasks = [...taskList!].sort((a, b) => compareTaskIds(a.id, b.id))
    for (const task of sortedTasks) {
      itemsToRender.push({ type: "task", data: task })
    }
  } else if (hasTaskGet) {
    itemsToRender.push({ type: "task", data: taskGet! })
  }

  return (
    <div
      className={cn("mx-2", isStreaming && "sticky z-[5] bg-background")}
      style={isStreaming ? { top: "calc(var(--user-message-height, 28px) - 29px)" } : undefined}
    >
      <div
        className={cn(
          "border border-border bg-muted/30 px-2.5 py-1.5",
          isReadOnly && !isExpanded ? "rounded-lg" : "rounded-t-lg border-b-0",
          isReadOnly && "cursor-pointer hover:bg-muted/50 transition-colors",
        )}
        onClick={isReadOnly ? () => setIsExpanded(!isExpanded) : undefined}
      >
        <div className="flex items-center gap-1.5">
          <PlanIcon className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
          {headerText.startsWith("__TASK_GET__") ? (
            <span className="text-xs flex-1">
              <span className="font-medium text-foreground">Read task</span>
              <span className="text-muted-foreground ml-1">
                {(() => {
                  const parts = headerText.replace("__TASK_GET__", "").split("__")
                  const taskId = parts[0]
                  const taskSubject = parts.slice(1).join("__")
                  return `${taskId}. ${taskSubject}`
                })()}
              </span>
            </span>
          ) : (
            <span className="text-xs font-medium text-foreground flex-1">{headerText}</span>
          )}
          {isReadOnly && (
            <ChevronsUpDown className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
          )}
        </div>
      </div>

      {(!isReadOnly || isExpanded) && (
        <div className="rounded-b-lg border border-border bg-muted/20 shadow-xl shadow-background max-h-[400px] overflow-y-auto">
          {itemsToRender.map((item, idx) => {
            const isLast = idx === itemsToRender.length - 1
            if (item.type === "change") {
              const change = item.data as TaskChange
              return (
                <ChangeItem
                  key={`${change.id}-${change.changeType}`}
                  change={change}
                  isLast={isLast}
                  taskSubjects={enhancedTaskSubjects}
                  taskSnapshot={currentSnapshot}
                />
              )
            } else {
              const task = item.data as TaskInfo
              return (
                <TaskInfoItem
                  key={`task-${task.id}`}
                  task={task}
                  isLast={isLast}
                  taskSubjects={enhancedTaskSubjects}
                  taskSnapshot={currentSnapshot}
                />
              )
            }
          })}
        </div>
      )}
    </div>
  )
})
