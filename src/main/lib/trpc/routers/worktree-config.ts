import { z } from "zod"
import { router, publicProcedure } from "../index"
import { chats, getDatabase, projects } from "../../db"
import { and, eq, inArray, min, ne } from "drizzle-orm"
import { TRPCError } from "@trpc/server"
import { basename } from "node:path"
import { assertRegisteredFilesystemRoot } from "../../git/security/path-validation"
import {
  previewSparseCheckout,
  sparseCheckoutPresetSchema,
  SparseCheckoutPreviewError,
  sparseWorktreeGitIdentity,
} from "../../git/sparse-checkout"
import {
  changeSparsePreset,
  readSparsePresets,
  sameSparsePreset,
  sparsePresetIdSchema,
  sparsePresetScope,
  SparsePresetStoreError,
} from "../../git/sparse-preset-store"
import { acquireConfiguredAppDatabaseOperation } from "../../db/access"
import {
  detectWorktreeConfig,
  saveWorktreeConfig,
  getAvailableConfigPaths,
  type WorktreeConfig,
} from "../../git/worktree-config"

const WorktreeConfigSchema = z.object({
  "setup-worktree-unix": z.union([z.array(z.string()), z.string()]).optional(),
  "setup-worktree-windows": z.union([z.array(z.string()), z.string()]).optional(),
  "setup-worktree": z.union([z.array(z.string()), z.string()]).optional(),
})

const projectKey = z.string().min(1).max(200)
let activePreviews = 0
const maxWorktrees = 100

const sparseTargetSchema = z
  .object({ projectId: projectKey, chatId: projectKey.nullable() })
  .strict()
type SparseTarget = z.infer<typeof sparseTargetSchema>

function resolveSparseTarget({ projectId, chatId }: SparseTarget) {
  const db = getDatabase()
  const target =
    chatId === null
      ? db.select({ path: projects.path }).from(projects).where(eq(projects.id, projectId)).get()
      : db
          .select({ path: chats.worktreePath })
          .from(chats)
          .where(and(eq(chats.projectId, projectId), eq(chats.id, chatId)))
          .get()
  if (!target?.path) {
    throw new TRPCError({ code: "NOT_FOUND", message: "The selected worktree is unavailable." })
  }
  return assertRegisteredFilesystemRoot(target.path, db)
}

async function resolveSparseScope(target: SparseTarget) {
  const root = resolveSparseTarget(target)
  if (root.deviceId === null || root.inodeId === null) {
    throw new SparsePresetStoreError("The selected worktree has no durable filesystem identity.")
  }
  const gitIdentity = await sparseWorktreeGitIdentity(root.canonicalPath)
  const current = resolveSparseTarget(target)
  if (
    current.path !== root.path ||
    current.canonicalPath !== root.canonicalPath ||
    current.deviceId !== root.deviceId ||
    current.inodeId !== root.inodeId
  )
    throw new SparsePresetStoreError("The selected worktree changed. Reload it and try again.")
  return sparsePresetScope([
    target.projectId,
    root.canonicalPath,
    root.deviceId,
    root.inodeId,
    ...gitIdentity,
  ])
}

function sparseRouterError(error: unknown, fallback: string): never {
  if (error instanceof TRPCError) throw error
  throw new TRPCError({
    code: "PRECONDITION_FAILED",
    message:
      error instanceof SparseCheckoutPreviewError || error instanceof SparsePresetStoreError
        ? error.message
        : fallback,
  })
}

export const worktreeConfigRouter = router({
  sparseWorktrees: publicProcedure
    .input(z.object({ projectId: projectKey }).strict())
    .query(({ input }) => {
      const db = getDatabase()
      const project = db
        .select({ path: projects.path })
        .from(projects)
        .where(eq(projects.id, input.projectId))
        .get()
      if (!project) throw new TRPCError({ code: "NOT_FOUND", message: "Project is unavailable." })
      const representativeChats = db
        .select({ id: min(chats.id) })
        .from(chats)
        .where(
          and(
            eq(chats.projectId, input.projectId),
            ne(chats.worktreePath, project.path),
            ne(chats.worktreePath, ""),
          ),
        )
        .groupBy(chats.worktreePath)
        .orderBy(chats.worktreePath)
        .limit(maxWorktrees + 1)
      const candidates = db
        .select({ id: chats.id, name: chats.name, path: chats.worktreePath })
        .from(chats)
        .where(inArray(chats.id, representativeChats))
        .orderBy(chats.worktreePath)
        .all()
      const worktrees: Array<{ chatId: string | null; label: string }> = [
        { chatId: null, label: `Project folder (${basename(project.path)})` },
      ]
      for (const candidate of candidates.slice(0, maxWorktrees)) {
        if (!candidate.path) continue
        worktrees.push({
          chatId: candidate.id,
          label: candidate.name
            ? `${basename(candidate.path)} (${candidate.name})`
            : basename(candidate.path),
        })
      }
      return { worktrees, limited: candidates.length > maxWorktrees }
    }),

  sparsePresets: publicProcedure.input(sparseTargetSchema).query(async ({ input }) => {
    const release = acquireConfiguredAppDatabaseOperation()
    try {
      const scope = await resolveSparseScope(input)
      const presets = readSparsePresets({ projectId: input.projectId, scope })
      return { scope, presets }
    } catch (error) {
      sparseRouterError(error, "Could not load saved presets for this worktree.")
    } finally {
      release()
    }
  }),

  changeSparsePreset: publicProcedure
    .input(
      sparseTargetSchema.extend({
        scope: z.string().regex(/^[0-9a-f]{64}$/),
        id: sparsePresetIdSchema,
        expected: sparseCheckoutPresetSchema.nullable(),
        replacement: sparseCheckoutPresetSchema.nullable(),
      }),
    )
    .mutation(async ({ input }) => {
      const { projectId, chatId, scope, id, expected, replacement } = input
      const target = { projectId, chatId }
      const release = acquireConfiguredAppDatabaseOperation()
      try {
        if ((await resolveSparseScope(target)) !== scope) {
          throw new SparsePresetStoreError(
            "The selected worktree changed. Reload it and try again.",
          )
        }
        return changeSparsePreset({ projectId, scope }, id, expected, replacement)
      } catch (error) {
        sparseRouterError(
          error,
          "Could not change the saved preset. Reload saved presets and try again.",
        )
      } finally {
        release()
      }
    }),

  previewSparseCheckout: publicProcedure
    .input(
      z.union([
        sparseTargetSchema.merge(sparseCheckoutPresetSchema),
        sparseTargetSchema.extend({
          scope: z.string().regex(/^[0-9a-f]{64}$/),
          presetId: sparsePresetIdSchema,
          expected: sparseCheckoutPresetSchema,
        }),
      ]),
    )
    .mutation(async ({ input }) => {
      const { projectId, chatId } = input
      const target = { projectId, chatId }
      if (activePreviews >= 2)
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Try again after the other sparse previews finish.",
        })
      activePreviews++
      let release: (() => void) | undefined
      try {
        release = acquireConfiguredAppDatabaseOperation()
        const root = resolveSparseTarget(target)
        const saved = "presetId" in input ? input : null
        let preset: z.infer<typeof sparseCheckoutPresetSchema>
        if ("presetId" in input) {
          const scope = await resolveSparseScope(target)
          if (scope !== input.scope) {
            throw new SparsePresetStoreError(
              "The selected worktree changed. Reload it and try again.",
            )
          }
          const found = readSparsePresets({ projectId, scope }).find(
            ({ id }) => id === input.presetId,
          )
          if (!found || !sameSparsePreset(found, input.expected)) {
            throw new SparsePresetStoreError("This saved preset changed. Reload it and try again.")
          }
          preset = found
        } else {
          preset = input
        }
        const result = await previewSparseCheckout(root.canonicalPath, preset)
        const current = resolveSparseTarget(target)
        if (
          current.path !== root.path ||
          current.deviceId !== root.deviceId ||
          current.inodeId !== root.inodeId ||
          (saved && (await resolveSparseScope(target)) !== saved.scope)
        ) {
          throw new SparseCheckoutPreviewError(
            "invalid-worktree",
            "The selected worktree changed during the preview.",
          )
        }
        return result
      } catch (error) {
        sparseRouterError(
          error,
          "Could not preview this registered worktree. Review its connection and try again.",
        )
      } finally {
        release?.()
        activePreviews--
      }
    }),

  get: publicProcedure.input(z.object({ projectId: z.string() })).query(async ({ input }) => {
    const db = getDatabase()
    const project = db.select().from(projects).where(eq(projects.id, input.projectId)).get()

    if (!project) {
      throw new Error("Project not found")
    }

    const detected = await detectWorktreeConfig(project.path)
    const available = await getAvailableConfigPaths(project.path)

    return {
      config: detected.config,
      path: detected.path,
      source: detected.source,
      available,
      projectPath: project.path,
    }
  }),

  save: publicProcedure
    .input(
      z.object({
        projectId: z.string(),
        config: WorktreeConfigSchema,
        target: z.enum(["cursor", "flapstack"]).or(z.string()).default("flapstack"),
      }),
    )
    .mutation(async ({ input }) => {
      const db = getDatabase()
      const project = db.select().from(projects).where(eq(projects.id, input.projectId)).get()

      if (!project) {
        throw new Error("Project not found")
      }

      const result = await saveWorktreeConfig(
        project.path,
        input.config as WorktreeConfig,
        input.target,
      )

      return result
    }),

  getAvailablePaths: publicProcedure
    .input(z.object({ projectId: z.string() }))
    .query(async ({ input }) => {
      const db = getDatabase()
      const project = db.select().from(projects).where(eq(projects.id, input.projectId)).get()

      if (!project) {
        throw new Error("Project not found")
      }

      return getAvailableConfigPaths(project.path)
    }),
})
