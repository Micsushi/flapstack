import { z } from "zod"

const taskWorkflowStatuses = ["backlog", "planned", "in-progress", "review", "done"] as const

export const taskWorkflowStatusSchema = z.enum(taskWorkflowStatuses)
export type TaskWorkflowStatus = z.infer<typeof taskWorkflowStatusSchema>

export const taskProposalTargetStatusSchema = z.enum(["backlog", "planned"])

export const taskSourceProvenanceSchema = z
  .object({
    sourceType: z.enum(["openspec", "markdown"]),
    sourcePath: z.string().trim().min(1).max(4096),
    sourceCandidateId: z.string().trim().min(1).max(512),
    sourceFingerprint: z.string().trim().min(1).max(256),
  })
  .strict()

const taskStatusTransitions: Readonly<Record<TaskWorkflowStatus, readonly TaskWorkflowStatus[]>> = {
  backlog: ["planned"],
  planned: ["backlog", "in-progress"],
  "in-progress": ["planned", "review"],
  review: ["in-progress", "done"],
  done: ["review"],
}

function isTaskStatusTransitionAllowed(from: TaskWorkflowStatus, to: TaskWorkflowStatus): boolean {
  return from === to || taskStatusTransitions[from].includes(to)
}

export function assertTaskStatusTransition(from: TaskWorkflowStatus, to: TaskWorkflowStatus): void {
  if (!isTaskStatusTransitionAllowed(from, to)) {
    throw new Error(`Invalid task status transition: ${from} -> ${to}`)
  }
}
