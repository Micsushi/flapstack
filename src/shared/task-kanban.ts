import type { TaskWorkflowStatus } from "./plan-kanban"

export interface TaskKanbanCard {
  id: string
  projectId: string
  project: {
    id: string
    name: string
    path: string
    gitRemoteUrl: string | null
    gitProvider: string | null
    gitOwner: string | null
    gitRepo: string | null
  }
  name: string
  description: string | null
  status: TaskWorkflowStatus
  boardOrder: string
  version: number
  primaryWorktreePath: string | null
  primaryBranch: string | null
  sourceType: string | null
  sourcePath: string | null
  createdAt: Date | null
  updatedAt: Date | null
  chats: {
    total: number
    active: number
    latestId: string | null
    latestName: string | null
    latestUpdatedAt: Date | null
  }
  runs: {
    total: number
    running: number
    latestStatus: string | null
    latestStartedAt: Date | null
  }
}

const ORDER_STEP = 1024

export function createRebalancedBoardOrders(taskIds: readonly string[]): Map<string, string> {
  return new Map(
    taskIds.map((taskId, index) => [
      taskId,
      `a${((index + 1) * ORDER_STEP).toString(36).padStart(8, "0")}`,
    ]),
  )
}
