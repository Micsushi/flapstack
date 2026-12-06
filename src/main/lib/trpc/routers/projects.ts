import { z } from "zod"
import { router, publicProcedure } from "../index"
import { getDatabase, projects } from "../../db"
import { eq, desc, isNull, isNotNull } from "drizzle-orm"
import { dialog, app } from "electron"
import { basename, join } from "path"
import { exec } from "node:child_process"
import { randomUUID } from "node:crypto"
import { promisify } from "node:util"
import { existsSync } from "node:fs"
import { mkdir, copyFile, unlink } from "node:fs/promises"
import { extname } from "node:path"
import { registerProjectDirectory } from "../../projects/register-project"
import { getGitRemoteInfo } from "../../git"
import { sleep } from "../../../../shared/sleep"
import {
  assertRegisteredWorktree,
  bindFilesystemRootIdentity,
  bindRegisteredFilesystemRoot,
} from "../../git/security/path-validation"
import { trackProjectOpened } from "../../analytics"
import { getLaunchDirectory } from "../../cli"
import {
  parseCustomPermissionToggles,
  permissionModes,
  type CustomPermissionToggles,
} from "../../permissions"
import {
  findProjectByCanonicalPath,
  resolveCanonicalProjectPath,
} from "../../projects/project-path"

const execAsync = promisify(exec)
const permissionModeSchema = z.enum(permissionModes)
const customPermissionsSchema = z.custom<CustomPermissionToggles>(
  (value) => parseCustomPermissionToggles(value) !== null,
  "Expected complete versioned custom permission capabilities",
)

function prepareOpenedProject(project: typeof projects.$inferSelect) {
  trackProjectOpened({ id: project.id, hasGitRemote: !!project.gitRemoteUrl })
  if (project.archivedAt || project.defaultPermissionMode === "read-only") return
  void import("../../checkpoints")
    .then(({ prepareCheckpointOriginals }) => {
      prepareCheckpointOriginals(assertRegisteredWorktree(project.path).canonicalPath, randomUUID())
    })
    .catch(() => {})
}

async function openProjectDirectory(path: string) {
  const { project } = await registerProjectDirectory(getDatabase(), path)
  prepareOpenedProject(project)
  return project
}

export const projectsRouter = router({
  openLaunchDirectory: publicProcedure.mutation(async () => {
    const launchDirectory = getLaunchDirectory()
    return launchDirectory ? openProjectDirectory(launchDirectory) : null
  }),

  list: publicProcedure.query(() => {
    const db = getDatabase()
    return db
      .select()
      .from(projects)
      .where(isNull(projects.archivedAt))
      .orderBy(desc(projects.pinnedAt), desc(projects.updatedAt))
      .all()
  }),

  listArchived: publicProcedure.query(() => {
    const db = getDatabase()
    return db
      .select()
      .from(projects)
      .where(isNotNull(projects.archivedAt))
      .orderBy(desc(projects.archivedAt))
      .all()
  }),

  get: publicProcedure.input(z.object({ id: z.string() })).query(({ input }) => {
    const db = getDatabase()
    return db.select().from(projects).where(eq(projects.id, input.id)).get()
  }),

  openFolder: publicProcedure.mutation(async ({ ctx }) => {
    const window = ctx.getWindow?.()

    if (!window) {
      console.error("[Projects] No window available for folder dialog")
      return null
    }

    if (!window.isFocused()) {
      console.log("[Projects] Window not focused, focusing before dialog...")
      window.focus()
      await sleep(100)
    }

    const result = await dialog.showOpenDialog(window, {
      properties: ["openDirectory", "createDirectory"],
      title: "Select Project Folder",
      buttonLabel: "Open Project",
    })

    if (result.canceled || result.filePaths.length === 0) {
      return null
    }

    return openProjectDirectory(result.filePaths[0]!)
  }),

  rename: publicProcedure
    .input(z.object({ id: z.string(), name: z.string().min(1) }))
    .mutation(({ input }) => {
      const db = getDatabase()
      return db
        .update(projects)
        .set({ name: input.name, updatedAt: new Date() })
        .where(eq(projects.id, input.id))
        .returning()
        .get()
    }),

  updateDefaultPermissionMode: publicProcedure
    .input(
      z.object({
        id: z.string(),
        permissionMode: permissionModeSchema,
        customPermissions: customPermissionsSchema.optional(),
      }),
    )
    .mutation(({ input }) => {
      if (input.permissionMode === "custom" && !input.customPermissions) {
        throw new Error("Custom permission mode requires explicit capability toggles.")
      }
      if (input.permissionMode !== "custom" && input.customPermissions) {
        throw new Error("Custom capability toggles require custom permission mode.")
      }
      const db = getDatabase()
      return db
        .update(projects)
        .set({
          defaultPermissionMode: input.permissionMode,
          defaultCustomPermissions: input.customPermissions
            ? JSON.stringify(input.customPermissions)
            : null,
          updatedAt: new Date(),
        })
        .where(eq(projects.id, input.id))
        .returning()
        .get()
    }),

  pin: publicProcedure.input(z.object({ id: z.string() })).mutation(({ input }) => {
    const db = getDatabase()
    return db
      .update(projects)
      .set({ pinnedAt: new Date(), updatedAt: new Date() })
      .where(eq(projects.id, input.id))
      .returning()
      .get()
  }),

  unpin: publicProcedure.input(z.object({ id: z.string() })).mutation(({ input }) => {
    const db = getDatabase()
    return db
      .update(projects)
      .set({ pinnedAt: null, updatedAt: new Date() })
      .where(eq(projects.id, input.id))
      .returning()
      .get()
  }),

  archive: publicProcedure.input(z.object({ id: z.string() })).mutation(({ input }) => {
    const db = getDatabase()
    return db
      .update(projects)
      .set({ archivedAt: new Date(), updatedAt: new Date() })
      .where(eq(projects.id, input.id))
      .returning()
      .get()
  }),

  restore: publicProcedure.input(z.object({ id: z.string() })).mutation(({ input }) => {
    const db = getDatabase()
    return db
      .update(projects)
      .set({ archivedAt: null, updatedAt: new Date() })
      .where(eq(projects.id, input.id))
      .returning()
      .get()
  }),

  delete: publicProcedure.input(z.object({ id: z.string() })).mutation(({ input }) => {
    const db = getDatabase()
    return db.delete(projects).where(eq(projects.id, input.id)).returning().get()
  }),

  refreshGitInfo: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input }) => {
      const db = getDatabase()

      const project = db.select().from(projects).where(eq(projects.id, input.id)).get()

      if (!project) {
        return null
      }

      const gitInfo = await getGitRemoteInfo(project.path)

      return db
        .update(projects)
        .set({
          updatedAt: new Date(),
          gitRemoteUrl: gitInfo.remoteUrl,
          gitProvider: gitInfo.provider,
          gitOwner: gitInfo.owner,
          gitRepo: gitInfo.repo,
        })
        .where(eq(projects.id, input.id))
        .returning()
        .get()
    }),

  cloneFromGitHub: publicProcedure
    .input(z.object({ repoUrl: z.string() }))
    .mutation(async ({ input }) => {
      const { repoUrl } = input

      let owner: string | null = null
      let repo: string | null = null

      const httpsMatch = repoUrl.match(/https?:\/\/github\.com\/([^/]+)\/([^/]+)/)
      if (httpsMatch) {
        owner = httpsMatch[1] || null
        repo = httpsMatch[2]?.replace(/\.git$/, "") || null
      }

      const sshMatch = repoUrl.match(/git@github\.com:([^/]+)\/(.+)/)
      if (sshMatch) {
        owner = sshMatch[1] || null
        repo = sshMatch[2]?.replace(/\.git$/, "") || null
      }

      const shortMatch = repoUrl.match(/^([^/]+)\/([^/]+)$/)
      if (shortMatch) {
        owner = shortMatch[1] || null
        repo = shortMatch[2]?.replace(/\.git$/, "") || null
      }

      if (!owner || !repo) {
        throw new Error("Invalid GitHub URL or repo format")
      }

      const homePath = app.getPath("home")
      const reposDir = join(homePath, ".flapstack", "repos", owner)
      const clonePath = join(reposDir, repo)

      if (existsSync(clonePath)) {
        const projectPath = resolveCanonicalProjectPath(clonePath)
        const db = getDatabase()
        const existing = findProjectByCanonicalPath(db.select().from(projects).all(), projectPath)

        if (existing) {
          bindRegisteredFilesystemRoot(projectPath)
          trackProjectOpened({
            id: existing.id,
            hasGitRemote: !!existing.gitRemoteUrl,
          })
          return existing
        }

        const gitInfo = await getGitRemoteInfo(projectPath)
        bindFilesystemRootIdentity(projectPath)
        const newProject = db
          .insert(projects)
          .values({
            name: repo,
            path: projectPath,
            gitRemoteUrl: gitInfo.remoteUrl,
            gitProvider: gitInfo.provider,
            gitOwner: gitInfo.owner,
            gitRepo: gitInfo.repo,
          })
          .returning()
          .get()

        trackProjectOpened({
          id: newProject!.id,
          hasGitRemote: !!gitInfo.remoteUrl,
        })
        return newProject
      }

      await mkdir(reposDir, { recursive: true })

      const cloneUrl = `https://github.com/${owner}/${repo}.git`
      await execAsync(`git clone "${cloneUrl}" "${clonePath}"`, { windowsHide: true })

      const db = getDatabase()
      const projectPath = resolveCanonicalProjectPath(clonePath)
      const gitInfo = await getGitRemoteInfo(projectPath)

      bindFilesystemRootIdentity(projectPath)
      const newProject = db
        .insert(projects)
        .values({
          name: repo,
          path: projectPath,
          gitRemoteUrl: gitInfo.remoteUrl,
          gitProvider: gitInfo.provider,
          gitOwner: gitInfo.owner,
          gitRepo: gitInfo.repo,
        })
        .returning()
        .get()

      trackProjectOpened({
        id: newProject!.id,
        hasGitRemote: !!gitInfo.remoteUrl,
      })

      return newProject
    }),

  locateAndAddProject: publicProcedure
    .input(
      z.object({
        expectedOwner: z.string(),
        expectedRepo: z.string(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const window = ctx.getWindow?.()

      if (!window) {
        return { success: false as const, reason: "no-window" as const }
      }

      if (!window.isFocused()) {
        window.focus()
        await sleep(100)
      }

      const result = await dialog.showOpenDialog(window, {
        properties: ["openDirectory"],
        title: `Locate ${input.expectedOwner}/${input.expectedRepo}`,
        buttonLabel: "Select",
      })

      if (result.canceled || !result.filePaths[0]) {
        return { success: false as const, reason: "canceled" as const }
      }

      const folderPath = resolveCanonicalProjectPath(result.filePaths[0])
      const gitInfo = await getGitRemoteInfo(folderPath)

      if (gitInfo.owner !== input.expectedOwner || gitInfo.repo !== input.expectedRepo) {
        return {
          success: false as const,
          reason: "wrong-repo" as const,
          found:
            gitInfo.owner && gitInfo.repo
              ? `${gitInfo.owner}/${gitInfo.repo}`
              : "not a git repository",
        }
      }

      const db = getDatabase()
      const existing = findProjectByCanonicalPath(db.select().from(projects).all(), folderPath)

      if (existing) {
        bindRegisteredFilesystemRoot(folderPath)
        const updated = db
          .update(projects)
          .set({
            updatedAt: new Date(),
            gitRemoteUrl: gitInfo.remoteUrl,
            gitProvider: gitInfo.provider,
            gitOwner: gitInfo.owner,
            gitRepo: gitInfo.repo,
          })
          .where(eq(projects.id, existing.id))
          .returning()
          .get()

        return { success: true as const, project: updated }
      }

      bindFilesystemRootIdentity(folderPath)
      const project = db
        .insert(projects)
        .values({
          name: basename(folderPath),
          path: folderPath,
          gitRemoteUrl: gitInfo.remoteUrl,
          gitProvider: gitInfo.provider,
          gitOwner: gitInfo.owner,
          gitRepo: gitInfo.repo,
        })
        .returning()
        .get()

      return { success: true as const, project }
    }),

  pickCloneDestination: publicProcedure
    .input(z.object({ suggestedName: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const window = ctx.getWindow?.()

      if (!window) {
        return { success: false as const, reason: "no-window" as const }
      }

      if (!window.isFocused()) {
        window.focus()
        await sleep(100)
      }

      const homePath = app.getPath("home")
      const defaultPath = join(homePath, ".flapstack", "repos")
      await mkdir(defaultPath, { recursive: true })

      const result = await dialog.showOpenDialog(window, {
        properties: ["openDirectory", "createDirectory"],
        title: "Choose where to clone",
        defaultPath,
        buttonLabel: "Clone Here",
      })

      if (result.canceled || !result.filePaths[0]) {
        return { success: false as const, reason: "canceled" as const }
      }

      const targetPath = join(result.filePaths[0], input.suggestedName)
      return { success: true as const, targetPath }
    }),

  uploadIcon: publicProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const window = ctx.getWindow?.()
      if (!window) return null

      if (!window.isFocused()) {
        window.focus()
        await sleep(100)
      }

      const result = await dialog.showOpenDialog(window, {
        properties: ["openFile"],
        title: "Select Project Icon",
        buttonLabel: "Set Icon",
        filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "svg", "webp", "ico"] }],
      })

      if (result.canceled || !result.filePaths[0]) return null

      const sourcePath = result.filePaths[0]
      const ext = extname(sourcePath)
      const iconsDir = join(app.getPath("userData"), "project-icons")
      await mkdir(iconsDir, { recursive: true })

      const destPath = join(iconsDir, `${input.id}${ext}`)
      await copyFile(sourcePath, destPath)

      const db = getDatabase()
      return db
        .update(projects)
        .set({ iconPath: destPath, updatedAt: new Date() })
        .where(eq(projects.id, input.id))
        .returning()
        .get()
    }),

  removeIcon: publicProcedure.input(z.object({ id: z.string() })).mutation(async ({ input }) => {
    const db = getDatabase()
    const project = db.select().from(projects).where(eq(projects.id, input.id)).get()

    if (project?.iconPath && existsSync(project.iconPath)) {
      try {
        await unlink(project.iconPath)
      } catch {}
    }

    return db
      .update(projects)
      .set({ iconPath: null, updatedAt: new Date() })
      .where(eq(projects.id, input.id))
      .returning()
      .get()
  }),
})
