import { assertRegisteredWorktree, assertValidGitPath } from "./path-validation"
import { createGit, withLockRetry } from "../git-factory"

export async function gitSwitchBranch(worktreePath: string, branch: string): Promise<void> {
  assertRegisteredWorktree(worktreePath)

  if (branch.startsWith("-")) {
    throw new Error("Invalid branch name: cannot start with -")
  }

  if (!branch.trim()) {
    throw new Error("Invalid branch name: cannot be empty")
  }

  const git = createGit(worktreePath)

  await withLockRetry(worktreePath, async () => {
    try {
      await git.raw(["switch", branch])
    } catch (switchError) {
      const errorMessage = String(switchError)
      if (errorMessage.includes("is not a git command")) {
        await git.checkout(branch)
      } else {
        throw switchError
      }
    }
  })
}

export async function gitCheckoutFile(worktreePath: string, filePath: string): Promise<void> {
  assertRegisteredWorktree(worktreePath)
  assertValidGitPath(filePath)

  const git = createGit(worktreePath)
  await withLockRetry(worktreePath, () => git.checkout(["--", filePath]))
}

export async function gitCheckoutFiles(worktreePath: string, filePaths: string[]): Promise<void> {
  assertRegisteredWorktree(worktreePath)
  for (const filePath of filePaths) {
    assertValidGitPath(filePath)
  }

  if (filePaths.length === 0) return

  const git = createGit(worktreePath)

  for (let i = 0; i < filePaths.length; i += BATCH_SIZE) {
    const batch = filePaths.slice(i, i + BATCH_SIZE)
    await withLockRetry(worktreePath, () => git.checkout(["--", ...batch]))
  }
}

export async function gitStageFile(worktreePath: string, filePath: string): Promise<void> {
  assertRegisteredWorktree(worktreePath)
  assertValidGitPath(filePath)

  const git = createGit(worktreePath)
  await withLockRetry(worktreePath, () => git.add(["--", filePath]))
}

export async function gitStageAll(worktreePath: string): Promise<void> {
  assertRegisteredWorktree(worktreePath)

  const git = createGit(worktreePath)
  await withLockRetry(worktreePath, () => git.add("-A"))
}

const BATCH_SIZE = 100

export async function gitStageFiles(worktreePath: string, filePaths: string[]): Promise<void> {
  assertRegisteredWorktree(worktreePath)
  for (const filePath of filePaths) {
    assertValidGitPath(filePath)
  }

  if (filePaths.length === 0) return

  const git = createGit(worktreePath)

  for (let i = 0; i < filePaths.length; i += BATCH_SIZE) {
    const batch = filePaths.slice(i, i + BATCH_SIZE)
    await withLockRetry(worktreePath, () => git.add(["--", ...batch]))
  }
}

export async function gitUnstageFile(worktreePath: string, filePath: string): Promise<void> {
  assertRegisteredWorktree(worktreePath)
  assertValidGitPath(filePath)

  const git = createGit(worktreePath)
  await withLockRetry(worktreePath, () => git.reset(["HEAD", "--", filePath]))
}

export async function gitUnstageAll(worktreePath: string): Promise<void> {
  assertRegisteredWorktree(worktreePath)

  const git = createGit(worktreePath)
  await withLockRetry(worktreePath, () => git.reset(["HEAD"]))
}

export async function gitUnstageFiles(worktreePath: string, filePaths: string[]): Promise<void> {
  assertRegisteredWorktree(worktreePath)
  for (const filePath of filePaths) {
    assertValidGitPath(filePath)
  }

  if (filePaths.length === 0) return

  const git = createGit(worktreePath)

  for (let i = 0; i < filePaths.length; i += BATCH_SIZE) {
    const batch = filePaths.slice(i, i + BATCH_SIZE)
    await withLockRetry(worktreePath, () => git.reset(["HEAD", "--", ...batch]))
  }
}
