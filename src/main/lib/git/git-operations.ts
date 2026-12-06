import { openExternalSafe } from "../open-external"
import { simpleGit } from "simple-git"
import { z } from "zod"
import { publicProcedure, router } from "../trpc"
import { isUpstreamMissingError } from "./git-utils"
import { assertRegisteredWorktree } from "./security"
import { fetchGitHubPRStatus } from "./github"
import { gitCache } from "./cache"
import {
  createGit,
  createGitForNetwork,
  withGitLock,
  withLockRetry,
  hasUncommittedChanges,
  getRepositoryState,
  GIT_TIMEOUTS,
} from "./git-factory"

export { isUpstreamMissingError }

async function hasUpstreamBranch(git: ReturnType<typeof simpleGit>): Promise<boolean> {
  try {
    await git.raw(["rev-parse", "--abbrev-ref", "@{upstream}"])
    return true
  } catch {
    return false
  }
}

const PROTECTED_BRANCHES = ["main", "master", "develop", "production", "staging"]

function invalidateGitStateCaches(worktreePath: string): void {
  gitCache.invalidateStatus(worktreePath)
  gitCache.invalidateParsedDiff(worktreePath)
  gitCache.invalidateAllFileContents(worktreePath)
}

export const createGitOperationsRouter = () => {
  return router({
    fetch: publicProcedure
      .input(
        z.object({
          worktreePath: z.string(),
        }),
      )
      .mutation(async ({ input }): Promise<{ success: boolean }> => {
        assertRegisteredWorktree(input.worktreePath)

        return withGitLock(input.worktreePath, async () => {
          const git = createGitForNetwork(input.worktreePath)
          await withLockRetry(input.worktreePath, () => git.fetch(["--all", "--prune"]))
          invalidateGitStateCaches(input.worktreePath)
          return { success: true }
        })
      }),

    checkout: publicProcedure
      .input(
        z.object({
          worktreePath: z.string(),
          branch: z.string(),
        }),
      )
      .mutation(async ({ input }): Promise<{ success: boolean }> => {
        assertRegisteredWorktree(input.worktreePath)

        return withGitLock(input.worktreePath, async () => {
          if (await hasUncommittedChanges(input.worktreePath)) {
            throw new Error(
              "Cannot switch branches: you have uncommitted changes. Please commit or stash your changes first.",
            )
          }

          const git = createGit(input.worktreePath)
          await withLockRetry(input.worktreePath, () => git.checkout(input.branch))
          invalidateGitStateCaches(input.worktreePath)
          return { success: true }
        })
      }),

    getHistory: publicProcedure
      .input(
        z.object({
          worktreePath: z.string(),
          limit: z.number().optional().default(50),
        }),
      )
      .query(
        async ({
          input,
        }): Promise<
          Array<{
            hash: string
            shortHash: string
            message: string
            author: string
            email: string
            date: Date
            tags: string[]
          }>
        > => {
          assertRegisteredWorktree(input.worktreePath)

          const git = createGit(input.worktreePath)
          const logOutput = await git.raw([
            "log",
            `-${input.limit}`,
            "--format=%H|%h|%s|%an|%ae|%aI|%D",
          ])

          if (!logOutput.trim()) return []

          return logOutput
            .trim()
            .split("\n")
            .map((line) => {
              const [hash, shortHash, message, author, email, dateStr, refs] = line.split("|")
              const tags = (refs || "")
                .split(",")
                .map((r) => r.trim())
                .filter((r) => r.startsWith("tag: "))
                .map((r) => r.replace("tag: ", ""))
              return {
                hash: hash || "",
                shortHash: shortHash || "",
                message: message || "",
                author: author || "",
                email: email || "",
                date: new Date(dateStr || ""),
                tags,
              }
            })
        },
      ),

    commit: publicProcedure
      .input(
        z.object({
          worktreePath: z.string(),
          message: z.string(),
        }),
      )
      .mutation(async ({ input }): Promise<{ success: boolean; hash: string }> => {
        assertRegisteredWorktree(input.worktreePath)

        if (!input.message.trim()) {
          throw new Error("Commit message cannot be empty")
        }

        return withGitLock(input.worktreePath, async () => {
          const git = createGit(input.worktreePath)

          const status = await git.status()
          if (status.staged.length === 0) {
            throw new Error("No files staged for commit")
          }

          const result = await withLockRetry(input.worktreePath, () => git.commit(input.message))
          invalidateGitStateCaches(input.worktreePath)
          return { success: true, hash: result.commit }
        })
      }),

    atomicCommit: publicProcedure
      .input(
        z.object({
          worktreePath: z.string(),
          filePaths: z.array(z.string()),
          message: z.string(),
        }),
      )
      .mutation(async ({ input }): Promise<{ success: boolean; hash: string }> => {
        assertRegisteredWorktree(input.worktreePath)

        if (!input.message.trim()) {
          throw new Error("Commit message cannot be empty")
        }

        if (input.filePaths.length === 0) {
          throw new Error("No files selected for commit")
        }

        return withGitLock(input.worktreePath, async () => {
          const git = createGit(input.worktreePath)

          await withLockRetry(input.worktreePath, () => git.reset(["HEAD"]))

          await withLockRetry(input.worktreePath, () => git.add(["--", ...input.filePaths]))

          const status = await git.status()
          if (status.staged.length === 0) {
            throw new Error("Failed to stage files for commit")
          }

          const result = await withLockRetry(input.worktreePath, () => git.commit(input.message))

          invalidateGitStateCaches(input.worktreePath)
          return { success: true, hash: result.commit }
        })
      }),

    push: publicProcedure
      .input(
        z.object({
          worktreePath: z.string(),
          setUpstream: z.boolean().optional(),
        }),
      )
      .mutation(async ({ input }): Promise<{ success: boolean }> => {
        assertRegisteredWorktree(input.worktreePath)

        return withGitLock(input.worktreePath, async () => {
          const git = createGitForNetwork(input.worktreePath)
          const hasUpstream = await hasUpstreamBranch(git)

          if (input.setUpstream && !hasUpstream) {
            const branch = await git.revparse(["--abbrev-ref", "HEAD"])
            await withLockRetry(input.worktreePath, () =>
              git.push(["--set-upstream", "origin", branch.trim()]),
            )
          } else {
            await withLockRetry(input.worktreePath, () => git.push())
          }
          await git.fetch()
          invalidateGitStateCaches(input.worktreePath)
          return { success: true }
        })
      }),

    pull: publicProcedure
      .input(
        z.object({
          worktreePath: z.string(),
          autoStash: z.boolean().optional().default(false),
        }),
      )
      .mutation(async ({ input }): Promise<{ success: boolean }> => {
        assertRegisteredWorktree(input.worktreePath)

        return withGitLock(input.worktreePath, async () => {
          const git = createGitForNetwork(input.worktreePath)

          const hasChanges = await hasUncommittedChanges(input.worktreePath)
          if (hasChanges && !input.autoStash) {
            throw new Error(
              "Cannot pull with uncommitted changes. Please commit or stash your changes first, or enable auto-stash.",
            )
          }

          const repoState = await getRepositoryState(input.worktreePath)
          if (repoState.isRebasing || repoState.isMerging) {
            throw new Error(
              "Cannot pull: a rebase or merge is in progress. Please complete or abort it first.",
            )
          }

          try {
            if (input.autoStash && hasChanges) {
              await git.stash(["push", "-m", "Auto-stash before pull"])
            }

            await withLockRetry(input.worktreePath, () => git.pull(["--rebase"]))

            if (input.autoStash && hasChanges) {
              try {
                await git.stash(["pop"])
              } catch (stashError) {
                throw new Error(
                  "Pull succeeded but failed to restore your stashed changes. Your changes are saved in git stash. Run 'git stash pop' to restore them.",
                )
              }
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            if (isUpstreamMissingError(message)) {
              throw new Error(
                "No upstream branch to pull from. The remote branch may have been deleted.",
              )
            }
            if (message.includes("CONFLICT") || message.includes("could not apply")) {
              await git.rebase(["--abort"]).catch(() => {})
              throw new Error(
                "Pull failed due to conflicts. The operation has been aborted. Please resolve conflicts manually or try a different approach.",
              )
            }
            throw error
          }
          invalidateGitStateCaches(input.worktreePath)
          return { success: true }
        })
      }),

    sync: publicProcedure
      .input(
        z.object({
          worktreePath: z.string(),
          autoStash: z.boolean().optional().default(false),
        }),
      )
      .mutation(async ({ input }): Promise<{ success: boolean }> => {
        assertRegisteredWorktree(input.worktreePath)

        return withGitLock(input.worktreePath, async () => {
          const git = createGitForNetwork(input.worktreePath)

          const hasChanges = await hasUncommittedChanges(input.worktreePath)
          if (hasChanges && !input.autoStash) {
            throw new Error(
              "Cannot sync with uncommitted changes. Please commit or stash your changes first.",
            )
          }

          const repoState = await getRepositoryState(input.worktreePath)
          if (repoState.isRebasing || repoState.isMerging) {
            throw new Error(
              "Cannot sync: a rebase or merge is in progress. Please complete or abort it first.",
            )
          }

          try {
            if (input.autoStash && hasChanges) {
              await git.stash(["push", "-m", "Auto-stash before sync"])
            }

            await withLockRetry(input.worktreePath, () => git.pull(["--rebase"]))

            if (input.autoStash && hasChanges) {
              try {
                await git.stash(["pop"])
              } catch {
                throw new Error(
                  "Sync pull succeeded but failed to restore your stashed changes. Your changes are saved in git stash.",
                )
              }
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            if (isUpstreamMissingError(message)) {
              const branch = await git.revparse(["--abbrev-ref", "HEAD"])
              await withLockRetry(input.worktreePath, () =>
                git.push(["--set-upstream", "origin", branch.trim()]),
              )
              await git.fetch()
              invalidateGitStateCaches(input.worktreePath)
              return { success: true }
            }
            if (message.includes("CONFLICT") || message.includes("could not apply")) {
              await git.rebase(["--abort"]).catch(() => {})
              throw new Error(
                "Sync failed due to conflicts. The operation has been aborted. Please resolve conflicts manually.",
              )
            }
            throw error
          }
          await withLockRetry(input.worktreePath, () => git.push())
          await git.fetch()
          invalidateGitStateCaches(input.worktreePath)
          return { success: true }
        })
      }),

    forcePush: publicProcedure
      .input(
        z.object({
          worktreePath: z.string(),
          confirmProtectedBranch: z.boolean().optional().default(false),
        }),
      )
      .mutation(async ({ input }): Promise<{ success: boolean }> => {
        assertRegisteredWorktree(input.worktreePath)

        return withGitLock(input.worktreePath, async () => {
          const git = createGitForNetwork(input.worktreePath)

          const branch = (await git.revparse(["--abbrev-ref", "HEAD"])).trim()

          if (PROTECTED_BRANCHES.includes(branch) && !input.confirmProtectedBranch) {
            throw new Error(
              `Cannot force push to protected branch '${branch}'. This action requires explicit confirmation.`,
            )
          }

          await withLockRetry(input.worktreePath, () => git.push(["--force-with-lease"]))
          await git.fetch()
          invalidateGitStateCaches(input.worktreePath)
          return { success: true }
        })
      }),

    mergeFromDefault: publicProcedure
      .input(
        z.object({
          worktreePath: z.string(),
          useRebase: z.boolean().optional().default(false),
        }),
      )
      .mutation(async ({ input }): Promise<{ success: boolean }> => {
        assertRegisteredWorktree(input.worktreePath)

        return withGitLock(input.worktreePath, async () => {
          const git = createGitForNetwork(input.worktreePath)

          if (await hasUncommittedChanges(input.worktreePath)) {
            throw new Error(
              "Cannot merge/rebase with uncommitted changes. Please commit or stash your changes first.",
            )
          }

          const repoState = await getRepositoryState(input.worktreePath)
          if (repoState.isRebasing || repoState.isMerging) {
            throw new Error(
              "Cannot merge/rebase: another merge or rebase is in progress. Please complete or abort it first.",
            )
          }

          await withLockRetry(input.worktreePath, () => git.fetch(["--all"]))

          let defaultBranch = "main"
          try {
            await git.raw(["rev-parse", "--verify", "origin/main"])
          } catch {
            try {
              await git.raw(["rev-parse", "--verify", "origin/master"])
              defaultBranch = "master"
            } catch {
              throw new Error("Could not find default branch (main or master)")
            }
          }

          try {
            if (input.useRebase) {
              await withLockRetry(input.worktreePath, () => git.rebase([`origin/${defaultBranch}`]))
            } else {
              await withLockRetry(input.worktreePath, () =>
                git.merge([`origin/${defaultBranch}`, "--no-edit"]),
              )
            }
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)

            if (
              message.includes("CONFLICT") ||
              message.includes("could not apply") ||
              message.includes("merge failed")
            ) {
              if (input.useRebase) {
                await git.rebase(["--abort"]).catch(() => {})
              } else {
                await git.merge(["--abort"]).catch(() => {})
              }
              throw new Error(
                `${input.useRebase ? "Rebase" : "Merge"} failed due to conflicts. The operation has been aborted. Please resolve conflicts manually or use a different strategy.`,
              )
            }
            throw error
          }

          invalidateGitStateCaches(input.worktreePath)
          return { success: true }
        })
      }),

    abortRebase: publicProcedure
      .input(
        z.object({
          worktreePath: z.string(),
        }),
      )
      .mutation(async ({ input }): Promise<{ success: boolean }> => {
        assertRegisteredWorktree(input.worktreePath)

        return withGitLock(input.worktreePath, async () => {
          const git = createGit(input.worktreePath)
          await git.rebase(["--abort"])
          invalidateGitStateCaches(input.worktreePath)
          return { success: true }
        })
      }),

    abortMerge: publicProcedure
      .input(
        z.object({
          worktreePath: z.string(),
        }),
      )
      .mutation(async ({ input }): Promise<{ success: boolean }> => {
        assertRegisteredWorktree(input.worktreePath)

        return withGitLock(input.worktreePath, async () => {
          const git = createGit(input.worktreePath)
          await git.merge(["--abort"])
          invalidateGitStateCaches(input.worktreePath)
          return { success: true }
        })
      }),

    getRepositoryState: publicProcedure
      .input(
        z.object({
          worktreePath: z.string(),
        }),
      )
      .query(async ({ input }) => {
        assertRegisteredWorktree(input.worktreePath)
        return getRepositoryState(input.worktreePath)
      }),

    createPR: publicProcedure
      .input(
        z.object({
          worktreePath: z.string(),
        }),
      )
      .mutation(async ({ input }): Promise<{ success: boolean; url: string }> => {
        assertRegisteredWorktree(input.worktreePath)

        return withGitLock(input.worktreePath, async () => {
          const git = createGitForNetwork(input.worktreePath)
          const branch = (await git.revparse(["--abbrev-ref", "HEAD"])).trim()
          const hasUpstream = await hasUpstreamBranch(git)

          if (!hasUpstream) {
            await withLockRetry(input.worktreePath, () =>
              git.push(["--set-upstream", "origin", branch]),
            )
          } else {
            await withLockRetry(input.worktreePath, () => git.push())
          }

          const remoteUrl = (await git.remote(["get-url", "origin"])) || ""
          const repoMatch = remoteUrl.trim().match(/github\.com[:/](.+?)(?:\.git)?$/)

          if (!repoMatch) {
            throw new Error("Could not determine GitHub repository URL")
          }

          const repo = repoMatch[1].replace(/\.git$/, "")
          const url = `https://github.com/${repo}/compare/${branch}?expand=1`

          await openExternalSafe(url)
          await git.fetch()
          invalidateGitStateCaches(input.worktreePath)

          return { success: true, url }
        })
      }),

    getGitHubStatus: publicProcedure
      .input(
        z.object({
          worktreePath: z.string(),
        }),
      )
      .query(async ({ input }) => {
        assertRegisteredWorktree(input.worktreePath)
        return await fetchGitHubPRStatus(input.worktreePath)
      }),
  })
}
