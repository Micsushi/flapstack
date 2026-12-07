import { z } from "zod"
import { router, publicProcedure } from "../index"
import { chats, getDatabase, projects } from "../../db"
import { and, eq, isNotNull } from "drizzle-orm"
import { TRPCError } from "@trpc/server"
import { basename } from "node:path"
import { assertRegisteredFilesystemRoot } from "../../git/security/path-validation"
import { previewSparseCheckout, SparseCheckoutPreviewError } from "../../git/sparse-checkout"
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
      const candidates = db
        .select({ id: chats.id, name: chats.name, path: chats.worktreePath })
        .from(chats)
        .where(and(eq(chats.projectId, input.projectId), isNotNull(chats.worktreePath)))
        .orderBy(chats.worktreePath, chats.id)
        .limit(maxWorktrees + 1)
        .all()
      const roots = new Set([project.path])
      const worktrees: Array<{ chatId: string | null; label: string }> = [
        { chatId: null, label: `Project folder (${basename(project.path)})` },
      ]
      for (const candidate of candidates.slice(0, maxWorktrees)) {
        if (!candidate.path || roots.has(candidate.path)) continue
        roots.add(candidate.path)
        worktrees.push({
          chatId: candidate.id,
          label: candidate.name
            ? `${basename(candidate.path)} (${candidate.name})`
            : basename(candidate.path),
        })
      }
      return { worktrees, limited: candidates.length > maxWorktrees }
    }),

  previewSparseCheckout: publicProcedure
    .input(
      z
        .object({
          projectId: projectKey,
          chatId: projectKey.nullable(),
          name: z.string().trim().min(1).max(80),
          mode: z.enum(["cone", "non-cone"]),
          rules: z.array(z.string().max(4096)).min(1).max(256),
        })
        .strict(),
    )
    .mutation(async ({ input }) => {
      const { projectId, chatId, ...preset } = input
      if (activePreviews >= 2)
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: "Try again after the other sparse previews finish.",
        })
      activePreviews++
      let release: (() => void) | undefined
      try {
        release = acquireConfiguredAppDatabaseOperation()
        const db = getDatabase()
        const resolveTarget = () =>
          chatId === null
            ? db
                .select({ path: projects.path })
                .from(projects)
                .where(eq(projects.id, projectId))
                .get()
            : db
                .select({ path: chats.worktreePath })
                .from(chats)
                .where(and(eq(chats.projectId, projectId), eq(chats.id, chatId)))
                .get()
        const target = resolveTarget()
        if (!target?.path)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "The selected worktree is unavailable.",
          })
        const root = assertRegisteredFilesystemRoot(target.path, db)
        const result = await previewSparseCheckout(root.canonicalPath, preset)
        if (resolveTarget()?.path !== target.path)
          throw new SparseCheckoutPreviewError(
            "invalid-worktree",
            "The selected worktree changed during the preview.",
          )
        assertRegisteredFilesystemRoot(target.path, db)
        return result
      } catch (error) {
        if (error instanceof TRPCError) throw error
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message:
            error instanceof SparseCheckoutPreviewError
              ? error.message
              : "Could not preview this registered worktree. Review its connection and try again.",
        })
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
