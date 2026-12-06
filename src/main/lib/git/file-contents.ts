import type { FileContents } from "../../../shared/changes-types"
import { detectLanguage } from "../../../shared/detect-language"
import { simpleGit } from "simple-git"
import { z } from "zod"
import { publicProcedure, router } from "../trpc"
import { assertRegisteredWorktree, PathValidationError, secureFs } from "./security"
import { gitCache } from "./cache"

const MAX_FILE_SIZE = 2 * 1024 * 1024

const BINARY_CHECK_SIZE = 8192

type ReadWorkingFileResult =
  | { ok: true; content: string; truncated: boolean; byteLength: number }
  | {
      ok: false
      reason: "not-found" | "too-large" | "binary" | "outside-worktree" | "symlink-escape"
    }

function isBinaryContent(buffer: Buffer): boolean {
  const checkLength = Math.min(buffer.length, BINARY_CHECK_SIZE)
  for (let i = 0; i < checkLength; i++) {
    if (buffer[i] === 0) {
      return true
    }
  }
  return false
}

export const createFileContentsRouter = () => {
  return router({
    getFileContents: publicProcedure
      .input(
        z.object({
          worktreePath: z.string(),
          filePath: z.string(),
          oldPath: z.string().optional(),
          category: z.enum(["against-base", "committed", "staged", "unstaged"]),
          commitHash: z.string().optional(),
          defaultBranch: z.string().optional(),
        }),
      )
      .query(async ({ input }): Promise<FileContents> => {
        assertRegisteredWorktree(input.worktreePath)

        const cacheKey = `${input.filePath}:${input.category}:${input.commitHash || "working"}:${input.oldPath || ""}`

        const cached = gitCache.getFileContent(input.worktreePath, cacheKey)
        if (cached) {
          try {
            const parsed = JSON.parse(cached) as FileContents
            console.log("[getFileContents] Cache hit for:", input.filePath)
            return parsed
          } catch {}
        }

        console.log("[getFileContents] Cache miss, fetching:", input.filePath)
        const git = simpleGit(input.worktreePath)
        const defaultBranch = input.defaultBranch || "main"
        const originalPath = input.oldPath || input.filePath

        const { original, modified } = await getFileVersions(
          git,
          input.worktreePath,
          input.filePath,
          originalPath,
          input.category,
          defaultBranch,
          input.commitHash,
        )

        const result: FileContents = {
          original,
          modified,
          language: detectLanguage(input.filePath),
        }

        gitCache.setFileContent(input.worktreePath, cacheKey, JSON.stringify(result))

        return result
      }),

    saveFile: publicProcedure
      .input(
        z.object({
          worktreePath: z.string(),
          filePath: z.string(),
          content: z.string(),
        }),
      )
      .mutation(async ({ input }): Promise<{ success: boolean }> => {
        await secureFs.writeFile(input.worktreePath, input.filePath, input.content)
        return { success: true }
      }),

    readWorkingFile: publicProcedure
      .input(
        z.object({
          worktreePath: z.string(),
          filePath: z.string(),
        }),
      )
      .query(async ({ input }): Promise<ReadWorkingFileResult> => {
        try {
          const stats = await secureFs.stat(input.worktreePath, input.filePath)
          if (stats.size > MAX_FILE_SIZE) {
            return { ok: false, reason: "too-large" }
          }

          const buffer = await secureFs.readFileBuffer(input.worktreePath, input.filePath)

          if (isBinaryContent(buffer)) {
            return { ok: false, reason: "binary" }
          }

          return {
            ok: true,
            content: buffer.toString("utf-8"),
            truncated: false,
            byteLength: buffer.length,
          }
        } catch (error) {
          if (error instanceof PathValidationError) {
            if (error.code === "SYMLINK_ESCAPE") {
              return { ok: false, reason: "symlink-escape" }
            }
            return { ok: false, reason: "outside-worktree" }
          }
          return { ok: false, reason: "not-found" }
        }
      }),

    readMultipleWorkingFiles: publicProcedure
      .input(
        z.object({
          worktreePath: z.string(),
          files: z.array(
            z.object({
              key: z.string(),
              filePath: z.string(),
            }),
          ),
        }),
      )
      .query(
        async ({
          input,
        }): Promise<Record<string, { ok: true; content: string } | { ok: false }>> => {
          const results: Record<string, { ok: true; content: string } | { ok: false }> = {}

          await Promise.all(
            input.files.map(async ({ key, filePath }) => {
              try {
                const stats = await secureFs.stat(input.worktreePath, filePath)
                if (stats.size > MAX_FILE_SIZE) {
                  results[key] = { ok: false }
                  return
                }

                const buffer = await secureFs.readFileBuffer(input.worktreePath, filePath)

                if (isBinaryContent(buffer)) {
                  results[key] = { ok: false }
                  return
                }

                results[key] = {
                  ok: true,
                  content: buffer.toString("utf-8"),
                }
              } catch {
                results[key] = { ok: false }
              }
            }),
          )

          return results
        },
      ),
  })
}

type DiffCategory = "against-base" | "committed" | "staged" | "unstaged"

interface FileVersions {
  original: string
  modified: string
}

async function getFileVersions(
  git: ReturnType<typeof simpleGit>,
  worktreePath: string,
  filePath: string,
  originalPath: string,
  category: DiffCategory,
  defaultBranch: string,
  commitHash?: string,
): Promise<FileVersions> {
  switch (category) {
    case "against-base":
      return getAgainstBaseVersions(git, filePath, originalPath, defaultBranch)

    case "committed":
      if (!commitHash) {
        throw new Error("commitHash required for committed category")
      }
      return getCommittedVersions(git, filePath, originalPath, commitHash)

    case "staged":
      return getStagedVersions(git, filePath, originalPath)

    case "unstaged":
      return getUnstagedVersions(git, worktreePath, filePath, originalPath)
  }
}

async function safeGitShow(git: ReturnType<typeof simpleGit>, spec: string): Promise<string> {
  if (spec.startsWith("-")) return ""
  try {
    try {
      const sizeOutput = await git.raw(["cat-file", "-s", spec])
      const blobSize = Number.parseInt(sizeOutput.trim(), 10)
      if (!Number.isNaN(blobSize) && blobSize > MAX_FILE_SIZE) {
        return `[File content truncated - exceeds ${MAX_FILE_SIZE / 1024 / 1024}MB limit]`
      }
    } catch {}

    const content = await git.show([spec])
    return content
  } catch {
    return ""
  }
}

async function getAgainstBaseVersions(
  git: ReturnType<typeof simpleGit>,
  filePath: string,
  originalPath: string,
  defaultBranch: string,
): Promise<FileVersions> {
  const [original, modified] = await Promise.all([
    safeGitShow(git, `origin/${defaultBranch}:${originalPath}`),
    safeGitShow(git, `HEAD:${filePath}`),
  ])

  return { original, modified }
}

async function getCommittedVersions(
  git: ReturnType<typeof simpleGit>,
  filePath: string,
  originalPath: string,
  commitHash: string,
): Promise<FileVersions> {
  const [original, modified] = await Promise.all([
    safeGitShow(git, `${commitHash}^:${originalPath}`),
    safeGitShow(git, `${commitHash}:${filePath}`),
  ])

  return { original, modified }
}

async function getStagedVersions(
  git: ReturnType<typeof simpleGit>,
  filePath: string,
  originalPath: string,
): Promise<FileVersions> {
  const [original, modified] = await Promise.all([
    safeGitShow(git, `HEAD:${originalPath}`),
    safeGitShow(git, `:0:${filePath}`),
  ])

  return { original, modified }
}

async function getUnstagedVersions(
  git: ReturnType<typeof simpleGit>,
  worktreePath: string,
  filePath: string,
  originalPath: string,
): Promise<FileVersions> {
  let original = await safeGitShow(git, `:0:${originalPath}`)
  if (!original) {
    original = await safeGitShow(git, `HEAD:${originalPath}`)
  }

  let modified = ""
  try {
    const stats = await secureFs.stat(worktreePath, filePath)
    if (stats.size <= MAX_FILE_SIZE) {
      modified = await secureFs.readFile(worktreePath, filePath)
    } else {
      modified = `[File content truncated - exceeds ${MAX_FILE_SIZE / 1024 / 1024}MB limit]`
    }
  } catch {
    modified = ""
  }

  return { original, modified }
}
