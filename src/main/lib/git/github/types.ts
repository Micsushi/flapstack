import { z } from "zod"

export const GHCheckContextSchema = z.object({
  name: z.string().optional(),
  context: z.string().optional(),
  state: z.enum(["SUCCESS", "FAILURE", "PENDING", "ERROR"]).optional(),
  status: z.string().optional(),
  conclusion: z
    .enum([
      "SUCCESS",
      "FAILURE",
      "CANCELLED",
      "SKIPPED",
      "TIMED_OUT",
      "ACTION_REQUIRED",
      "NEUTRAL",
      "",
    ])
    .optional(),
  detailsUrl: z.string().optional(),
  targetUrl: z.string().optional(),
  startedAt: z.string().optional(),
  completedAt: z.string().optional(),
  workflowName: z.string().optional(),
})

export const GHPRResponseSchema = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
  state: z.enum(["OPEN", "CLOSED", "MERGED"]),
  isDraft: z.boolean(),
  mergedAt: z.string().nullable(),
  additions: z.number(),
  deletions: z.number(),
  reviewDecision: z.enum(["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED", ""]).nullable(),
  statusCheckRollup: z.array(GHCheckContextSchema).nullable(),
  mergeable: z.enum(["MERGEABLE", "CONFLICTING", "UNKNOWN"]).optional(),
})

export const GHRepoResponseSchema = z.object({
  url: z.string(),
})

export type GHPRResponse = z.infer<typeof GHPRResponseSchema>

export interface CheckItem {
  name: string
  status: "success" | "failure" | "pending" | "skipped" | "cancelled"
  url?: string
}

export type MergeableStatus = "MERGEABLE" | "CONFLICTING" | "UNKNOWN"

export interface GitHubStatus {
  pr: {
    number: number
    title: string
    url: string
    state: "open" | "draft" | "merged" | "closed"
    mergedAt?: number
    additions: number
    deletions: number
    reviewDecision: "approved" | "changes_requested" | "pending"
    checksStatus: "success" | "failure" | "pending" | "none"
    checks: CheckItem[]
    mergeable?: MergeableStatus
  } | null
  repoUrl: string
  branchExistsOnRemote: boolean
  lastRefreshed: number
}
