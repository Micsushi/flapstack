import { z } from "zod"

export const workspaceEditMaxBytes = 2 * 1024 * 1024
export const workspaceEditScopeSchema = z.object({
  projectId: z.string().min(1).max(200),
  chatId: z.string().min(1).max(200),
})
export const workspaceEditTargetSchema = workspaceEditScopeSchema.extend({
  relativePath: z
    .string()
    .min(1)
    .max(4096)
    .refine((value) => !value.includes("\0")),
})
export const openWorkspaceDraftSchema = workspaceEditTargetSchema.extend({
  recovery: z
    .object({
      draftId: z.string().uuid(),
      leaseToken: z.string().uuid(),
      content: z.string().max(workspaceEditMaxBytes),
      pendingUpdateContent: z.string().max(workspaceEditMaxBytes).optional(),
    })
    .optional(),
})
export const saveWorkspaceEditSchema = workspaceEditTargetSchema.extend({
  id: z.string().uuid(),
  expectedSha256: z.string().regex(/^[a-f0-9]{64}$/),
  content: z.string().max(workspaceEditMaxBytes),
  intent: z.enum(["save", "autosave"]),
})
export const revertWorkspaceEditSchema = workspaceEditScopeSchema.extend({
  id: z.string().uuid(),
  operationId: z.string().uuid(),
})
export const saveAsWorkspaceEditSchema = workspaceEditTargetSchema.extend({
  id: z.string().uuid(),
  content: z.string().max(workspaceEditMaxBytes),
})
export const renameWorkspaceEditSchema = workspaceEditTargetSchema.extend({
  id: z.string().uuid(),
  expectedSha256: z.string().regex(/^[a-f0-9]{64}$/),
  newName: z
    .string()
    .min(1)
    .max(255)
    .refine((value) => value !== "." && value !== ".." && !/[\\/\0]/.test(value)),
})
export type WorkspaceEditScope = z.infer<typeof workspaceEditScopeSchema>
export type SaveWorkspaceEdit = z.infer<typeof saveWorkspaceEditSchema>

export const readWorkspaceDraftSchema = workspaceEditScopeSchema.extend({
  draftId: z.string().uuid(),
})
export const updateWorkspaceDraftSchema = workspaceEditScopeSchema.extend({
  draftId: z.string().uuid(),
  leaseToken: z.string().uuid(),
  expectedRevision: z.number().int().nonnegative(),
  content: z.string().max(workspaceEditMaxBytes),
})
export const releaseWorkspaceDraftSchema = workspaceEditScopeSchema.extend({
  draftId: z.string().uuid(),
  leaseToken: z.string().uuid(),
})
export const replaceWorkspaceDraftSchema = releaseWorkspaceDraftSchema.extend({
  expectedRevision: z.number().int().nonnegative(),
  replacement: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("discard"),
      reviewedDiskSha256: z.string().regex(/^[a-f0-9]{64}$/),
    }),
    z.object({
      kind: z.literal("restore"),
      content: z.string().max(workspaceEditMaxBytes),
      baseSha256: z.string().regex(/^[a-f0-9]{64}$/),
    }),
  ]),
})
export const workspaceDraftLinkSchema = releaseWorkspaceDraftSchema.extend({
  filePath: workspaceEditTargetSchema.shape.relativePath,
})

export const pendingWorkspaceDraftSaveSchema = z.object({
  id: z.string().uuid(),
  revision: z.number().int().nonnegative(),
  intent: z.enum(["save", "autosave"]),
  reviewedDiskSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
})
export const saveWorkspaceDraftSchema = releaseWorkspaceDraftSchema.extend({
  id: z.string().uuid(),
  expectedRevision: z.number().int().nonnegative(),
  intent: z.enum(["save", "autosave"]),
  reviewedDiskSha256: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
})
