import { execFile } from "node:child_process"
import { afterProcessClose } from "./closed-process"
import { randomBytes } from "node:crypto"
import { lstat, mkdir, readFile, realpath, stat, unlink } from "node:fs/promises"
import { homedir, tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { promisify } from "node:util"
import { simpleGit } from "simple-git"
import { adjectives, animals, uniqueNamesGenerator } from "unique-names-generator"
import { checkGitLfsAvailable, getShellEnvironment } from "./shell-env"
import { executeWorktreeSetup } from "./worktree-config"
import type { WorktreeSetupResult } from "./worktree-config"
import { resolveWorktreeFolderName } from "./worktree-naming"
import { bindFilesystemRootIdentity } from "./security/path-validation"

const execFileAsync = promisify(execFile)

interface ExecFileException extends Error {
  code?: number | string
  killed?: boolean
  signal?: NodeJS.Signals
  cmd?: string
  stdout?: string
  stderr?: string
}

function isExecFileException(error: unknown): error is ExecFileException {
  return error instanceof Error && ("code" in error || "signal" in error || "killed" in error)
}

async function getGitEnv(): Promise<Record<string, string>> {
  const shellEnv = await getShellEnvironment()
  const result: Record<string, string> = {}

  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value === "string") {
      result[key] = value
    }
  }

  const pathKey = process.platform === "win32" ? "Path" : "PATH"
  if (shellEnv[pathKey]) {
    result[pathKey] = shellEnv[pathKey]
  }

  return result
}

async function repoUsesLfs(repoPath: string): Promise<boolean> {
  try {
    const lfsDir = join(repoPath, ".git", "lfs")
    const stats = await stat(lfsDir)
    if (stats.isDirectory()) {
      return true
    }
  } catch (error) {
    if (!isEnoent(error)) {
      console.warn(`[git] Could not check .git/lfs directory: ${error}`)
    }
  }

  const attributeFiles = [
    join(repoPath, ".gitattributes"),
    join(repoPath, ".git", "info", "attributes"),
    join(repoPath, ".lfsconfig"),
  ]

  for (const filePath of attributeFiles) {
    try {
      const content = await readFile(filePath, "utf-8")
      if (content.includes("filter=lfs") || content.includes("[lfs]")) {
        return true
      }
    } catch (error) {
      if (!isEnoent(error)) {
        console.warn(`[git] Could not read ${filePath}: ${error}`)
      }
    }
  }

  try {
    const git = simpleGit(repoPath)
    const lsFiles = await git.raw(["ls-files"])
    const sampleFiles = lsFiles.split("\n").filter(Boolean).slice(0, 20)

    if (sampleFiles.length > 0) {
      const checkAttr = await git.raw(["check-attr", "filter", "--", ...sampleFiles])
      if (checkAttr.includes("filter: lfs")) {
        return true
      }
    }
  } catch {}

  return false
}

function isEnoent(error: unknown): boolean {
  return (
    error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "ENOENT"
  )
}

export function generateBranchName(): string {
  const name = uniqueNamesGenerator({
    dictionaries: [adjectives, animals],
    separator: "-",
    length: 2,
    style: "lowerCase",
  })
  const suffix = randomBytes(3).toString("hex")

  return `${name}-${suffix}`
}

export interface CreateWorktreeResult {
  commitHash: string
  bootstrappedEmptyRepository: boolean
}

async function createEmptyRootCommit(
  mainRepoPath: string,
  env: Record<string, string>,
): Promise<string> {
  const temporaryIndex = join(
    tmpdir(),
    `flapstack-empty-index-${process.pid}-${randomBytes(6).toString("hex")}`,
  )
  const indexEnv = { ...env, GIT_INDEX_FILE: temporaryIndex }

  try {
    await execFileAsync("git", ["-C", mainRepoPath, "read-tree", "--empty"], {
      env: indexEnv,
      timeout: 30_000,
      windowsHide: true,
    })
    const { stdout: treeOutput } = await execFileAsync("git", ["-C", mainRepoPath, "write-tree"], {
      env: indexEnv,
      encoding: "utf8",
      timeout: 30_000,
      windowsHide: true,
    })
    const { stdout: commitOutput } = await execFileAsync(
      "git",
      ["-C", mainRepoPath, "commit-tree", treeOutput.trim(), "-m", "Initialize worktree"],
      { env, encoding: "utf8", timeout: 30_000, windowsHide: true },
    )
    return commitOutput.trim()
  } finally {
    await unlink(temporaryIndex).catch(() => undefined)
  }
}

async function resolveWorktreeStartCommit(
  mainRepoPath: string,
  startPoint: string,
  env: Record<string, string>,
): Promise<{ commitHash: string; bootstrappedEmptyRepository: boolean }> {
  const git = simpleGit(mainRepoPath)
  const candidates = [...new Set([startPoint, startPoint.replace(/^origin\//, "")])]

  for (const candidate of candidates) {
    try {
      return {
        commitHash: (await git.revparse([`${candidate}^{commit}`])).trim(),
        bootstrappedEmptyRepository: false,
      }
    } catch {}
  }

  try {
    await git.revparse(["HEAD^{commit}"])
    throw new Error(`Base branch not found: ${startPoint}`)
  } catch (error) {
    if (error instanceof Error && error.message === `Base branch not found: ${startPoint}`) {
      throw error
    }
  }

  try {
    return {
      commitHash: await createEmptyRootCommit(mainRepoPath, env),
      bootstrappedEmptyRepository: true,
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const lowerMessage = message.toLowerCase()
    if (
      lowerMessage.includes("author identity unknown") ||
      lowerMessage.includes("unable to auto-detect email address")
    ) {
      throw new Error(
        "This repository has no commits, and Git user.name/user.email are not configured. Configure your Git identity or make the first commit, then retry.",
      )
    }
    throw error
  }
}

export async function createWorktree(
  mainRepoPath: string,
  branch: string,
  worktreePath: string,
  startPoint = "origin/main",
): Promise<CreateWorktreeResult> {
  const usesLfs = await repoUsesLfs(mainRepoPath)

  try {
    const parentDir = join(worktreePath, "..")
    await mkdir(parentDir, { recursive: true })

    const env = await getGitEnv()

    if (usesLfs) {
      const lfsAvailable = await checkGitLfsAvailable(env)
      if (!lfsAvailable) {
        throw new Error(
          `This repository uses Git LFS, but git-lfs was not found. ` +
            `Please install git-lfs (e.g., 'brew install git-lfs') and run 'git lfs install'.`,
        )
      }
    }

    const { commitHash, bootstrappedEmptyRepository } = await resolveWorktreeStartCommit(
      mainRepoPath,
      startPoint,
      env,
    )

    await execFileAsync(
      "git",
      ["-C", mainRepoPath, "worktree", "add", worktreePath, "-b", branch, commitHash],
      { env, timeout: 120_000, windowsHide: true },
    )
    bindFilesystemRootIdentity(worktreePath)
    return { commitHash, bootstrappedEmptyRepository }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error)
    const lowerError = errorMessage.toLowerCase()

    const isLockError =
      lowerError.includes("could not lock") ||
      lowerError.includes("unable to lock") ||
      (lowerError.includes(".lock") && lowerError.includes("file exists"))

    if (isLockError) {
      console.error(`Git lock file error during worktree creation: ${errorMessage}`)
      throw new Error(
        `Failed to create worktree: The git repository is locked by another process. ` +
          `This usually happens when another git operation is in progress, or a previous operation crashed. ` +
          `Please wait for the other operation to complete, or manually remove the lock file ` +
          `(e.g., .git/config.lock or .git/index.lock) if you're sure no git operations are running.`,
      )
    }

    const isLfsError =
      lowerError.includes("git-lfs") ||
      lowerError.includes("filter-process") ||
      lowerError.includes("smudge filter") ||
      (lowerError.includes("lfs") && lowerError.includes("not")) ||
      (lowerError.includes("lfs") && usesLfs)

    if (isLfsError) {
      console.error(`Git LFS error during worktree creation: ${errorMessage}`)
      throw new Error(
        `Failed to create worktree: This repository uses Git LFS, but git-lfs was not found or failed. ` +
          `Please install git-lfs (e.g., 'brew install git-lfs') and run 'git lfs install'.`,
      )
    }

    console.error(`Failed to create worktree: ${errorMessage}`)
    throw new Error(`Failed to create worktree: ${errorMessage}`)
  }
}

export async function removeWorktree(
  mainRepoPath: string,
  worktreePath: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const env = await getGitEnv()

    await execFileAsync(
      "git",
      ["-C", mainRepoPath, "worktree", "remove", worktreePath, "--force"],
      { env, timeout: 60_000, windowsHide: true },
    )

    return { success: true }
  } catch (error) {
    try {
      await lstat(worktreePath)
    } catch (pathError) {
      if ((pathError as NodeJS.ErrnoException).code === "ENOENT") {
        try {
          await stat(mainRepoPath)
        } catch (repoError) {
          if ((repoError as NodeJS.ErrnoException).code === "ENOENT") return { success: true }
          throw repoError
        }
        try {
          const env = await getGitEnv()
          await execFileAsync("git", ["-C", mainRepoPath, "worktree", "prune"], {
            env,
            timeout: 60_000,
            windowsHide: true,
          })
          return { success: true }
        } catch (pruneError) {
          const pruneMessage = pruneError instanceof Error ? pruneError.message : String(pruneError)
          console.error(`Failed to prune missing worktree metadata: ${pruneMessage}`)
          return { success: false, error: pruneMessage }
        }
      }
      const pathMessage = pathError instanceof Error ? pathError.message : String(pathError)
      console.error(`Failed to inspect worktree after cleanup error: ${pathMessage}`)
      return { success: false, error: pathMessage }
    }
    const errorMessage = error instanceof Error ? error.message : String(error)
    console.error(`Failed to remove worktree: ${errorMessage}`)
    return { success: false, error: errorMessage }
  }
}

export async function getGitRoot(path: string): Promise<string> {
  try {
    const git = simpleGit(path)
    const root = await git.revparse(["--show-toplevel"])
    return root.trim()
  } catch (_error) {
    throw new Error(`Not a git repository: ${path}`)
  }
}

export async function worktreeExists(mainRepoPath: string, worktreePath: string): Promise<boolean> {
  try {
    const git = simpleGit(mainRepoPath)
    const worktrees = await git.raw(["worktree", "list", "--porcelain"])

    const lines = worktrees.split("\n")
    const worktreePrefix = `worktree ${worktreePath}`
    return lines.some((line) => line.trim() === worktreePrefix)
  } catch (error) {
    console.error(`Failed to check worktree existence: ${error}`)
    throw error
  }
}

export async function hasOriginRemote(mainRepoPath: string): Promise<boolean> {
  try {
    const git = simpleGit(mainRepoPath)
    const remotes = await git.getRemotes()
    return remotes.some((r) => r.name === "origin")
  } catch {
    return false
  }
}

export async function getDefaultBranch(mainRepoPath: string): Promise<string> {
  const git = simpleGit(mainRepoPath)

  const hasRemote = await hasOriginRemote(mainRepoPath)

  if (hasRemote) {
    try {
      const headRef = await git.raw(["symbolic-ref", "refs/remotes/origin/HEAD"])
      const match = headRef.trim().match(/refs\/remotes\/origin\/(.+)/)
      if (match) return match[1]
    } catch {}

    try {
      const branches = await git.branch(["-r"])
      const remoteBranches = branches.all.map((b) => b.replace("origin/", ""))

      for (const candidate of ["main", "master", "develop", "trunk"]) {
        if (remoteBranches.includes(candidate)) {
          return candidate
        }
      }
    } catch {}

    try {
      const result = await git.raw(["ls-remote", "--symref", "origin", "HEAD"])
      const symrefMatch = result.match(/ref:\s+refs\/heads\/(.+?)\tHEAD/)
      if (symrefMatch) {
        return symrefMatch[1]
      }
    } catch {}
  }

  try {
    const currentBranch = await getCurrentBranch(mainRepoPath)
    if (currentBranch) return currentBranch
  } catch {}

  try {
    const localBranches = await git.branchLocal()
    for (const candidate of ["main", "master", "develop", "trunk"]) {
      if (localBranches.all.includes(candidate)) return candidate
    }
    if (localBranches.all.length > 0) return localBranches.all[0]
  } catch {}

  return "main"
}

export async function fetchDefaultBranch(
  mainRepoPath: string,
  defaultBranch: string,
): Promise<string> {
  const git = simpleGit(mainRepoPath)
  await git.fetch("origin", defaultBranch)
  const commit = await git.revparse(`origin/${defaultBranch}`)
  return commit.trim()
}

/**
 * Refreshes the local origin/HEAD symref from the remote and returns the current default branch.
 * This detects when the remote repository's default branch has changed (e.g., master -> main).
 * @param mainRepoPath - Path to the main repository
 * @returns The current default branch name, or null if unable to determine
 */
export async function refreshDefaultBranch(mainRepoPath: string): Promise<string | null> {
  const git = simpleGit(mainRepoPath)

  const hasRemote = await hasOriginRemote(mainRepoPath)
  if (!hasRemote) {
    return null
  }

  try {
    await git.remote(["set-head", "origin", "--auto"])

    const headRef = await git.raw(["symbolic-ref", "refs/remotes/origin/HEAD"])
    const match = headRef.trim().match(/refs\/remotes\/origin\/(.+)/)
    if (match) {
      return match[1]
    }
  } catch {
    try {
      const result = await git.raw(["ls-remote", "--symref", "origin", "HEAD"])
      const symrefMatch = result.match(/ref:\s+refs\/heads\/(.+?)\tHEAD/)
      if (symrefMatch) {
        return symrefMatch[1]
      }
    } catch {}
  }

  return null
}

export async function checkNeedsRebase(
  worktreePath: string,
  defaultBranch: string,
): Promise<boolean> {
  const git = simpleGit(worktreePath)
  const behindCount = await git.raw(["rev-list", "--count", `HEAD..origin/${defaultBranch}`])
  return Number.parseInt(behindCount.trim(), 10) > 0
}

export async function hasUncommittedChanges(worktreePath: string): Promise<boolean> {
  const git = simpleGit(worktreePath)
  const status = await git.status()
  return !status.isClean()
}

export async function hasUnpushedCommits(worktreePath: string): Promise<boolean> {
  const git = simpleGit(worktreePath)
  try {
    const aheadCount = await git.raw(["rev-list", "--count", "@{upstream}..HEAD"])
    return Number.parseInt(aheadCount.trim(), 10) > 0
  } catch {
    try {
      const localCommits = await git.raw(["rev-list", "--count", "HEAD", "--not", "--remotes"])
      return Number.parseInt(localCommits.trim(), 10) > 0
    } catch {
      return false
    }
  }
}

export type BranchExistsResult =
  { status: "exists" } | { status: "not_found" } | { status: "error"; message: string }

const GIT_EXIT_CODES = {
  SUCCESS: 0,
  NO_MATCHING_REFS: 2,
  FATAL_ERROR: 128,
} as const

const GIT_ERROR_PATTERNS = {
  network: [
    "could not resolve host",
    "unable to access",
    "connection refused",
    "network is unreachable",
    "timed out",
    "ssl",
    "could not read from remote",
  ],
  auth: [
    "authentication",
    "permission denied",
    "403",
    "401",
    "permission denied (publickey)",
    "host key verification failed",
  ],
  remoteNotConfigured: [
    "does not appear to be a git repository",
    "no such remote",
    "repository not found",
    "remote origin not found",
  ],
} as const

function categorizeGitError(errorMessage: string): BranchExistsResult {
  const lowerMessage = errorMessage.toLowerCase()

  if (GIT_ERROR_PATTERNS.network.some((p) => lowerMessage.includes(p))) {
    return {
      status: "error",
      message: "Cannot connect to remote. Check your network connection.",
    }
  }

  if (GIT_ERROR_PATTERNS.auth.some((p) => lowerMessage.includes(p))) {
    return {
      status: "error",
      message: "Authentication failed. Check your Git credentials.",
    }
  }

  if (GIT_ERROR_PATTERNS.remoteNotConfigured.some((p) => lowerMessage.includes(p))) {
    return {
      status: "error",
      message: "Remote 'origin' is not configured or the repository was not found.",
    }
  }

  return {
    status: "error",
    message: `Failed to verify branch: ${errorMessage}`,
  }
}

export async function branchExistsOnRemote(
  worktreePath: string,
  branchName: string,
): Promise<BranchExistsResult> {
  const env = await getGitEnv()

  try {
    await execFileAsync(
      "git",
      ["-C", worktreePath, "ls-remote", "--exit-code", "--heads", "origin", branchName],
      { env, timeout: 30_000, windowsHide: true },
    )
    return { status: "exists" }
  } catch (error) {
    if (!isExecFileException(error)) {
      return {
        status: "error",
        message: `Unexpected error: ${error instanceof Error ? error.message : String(error)}`,
      }
    }

    if (typeof error.code === "string") {
      if (error.code === "ENOENT") {
        return {
          status: "error",
          message: "Git is not installed or not found in PATH.",
        }
      }
      if (error.code === "ETIMEDOUT") {
        return {
          status: "error",
          message: "Git command timed out. Check your network connection.",
        }
      }
      return {
        status: "error",
        message: `System error: ${error.code}`,
      }
    }

    if (error.killed || error.signal) {
      return {
        status: "error",
        message: "Git command timed out. Check your network connection.",
      }
    }

    if (error.code === GIT_EXIT_CODES.NO_MATCHING_REFS) {
      return { status: "not_found" }
    }

    const errorText = error.stderr || error.message || ""
    return categorizeGitError(errorText)
  }
}

export async function detectBaseBranch(
  worktreePath: string,
  currentBranch: string,
  defaultBranch: string,
): Promise<string | null> {
  const git = simpleGit(worktreePath)

  const candidates = [defaultBranch, "main", "master", "develop", "development"].filter(
    (b, i, arr) => arr.indexOf(b) === i,
  )

  let bestCandidate: string | null = null
  let bestAheadCount = Number.POSITIVE_INFINITY

  for (const candidate of candidates) {
    if (candidate === currentBranch) continue

    try {
      const remoteBranch = `origin/${candidate}`
      await git.raw(["rev-parse", "--verify", remoteBranch])

      const mergeBase = await git.raw(["merge-base", "HEAD", remoteBranch])
      const aheadCount = await git.raw(["rev-list", "--count", `${mergeBase.trim()}..HEAD`])

      const count = Number.parseInt(aheadCount.trim(), 10)
      if (count < bestAheadCount) {
        bestAheadCount = count
        bestCandidate = candidate
      }
    } catch {}
  }

  return bestCandidate
}

/**
 * Lists all local and remote branches in a repository
 * @param repoPath - Path to the repository
 * @param options.fetch - Whether to fetch and prune remote refs first (default: false)
 * @returns Object with local and remote branch arrays
 */
export async function listBranches(
  repoPath: string,
  options?: { fetch?: boolean },
): Promise<{ local: string[]; remote: string[] }> {
  const git = simpleGit(repoPath)

  if (options?.fetch) {
    try {
      await git.fetch(["--prune"])
    } catch {}
  }

  const localResult = await git.branchLocal()
  const local = localResult.all

  const remoteResult = await git.branch(["-r"])
  const remote = remoteResult.all
    .filter((b) => b.startsWith("origin/") && !b.includes("->"))
    .map((b) => b.replace("origin/", ""))

  return { local, remote }
}

/**
 * Gets the current branch name (HEAD)
 * @param repoPath - Path to the repository
 * @returns The current branch name, or null if in detached HEAD state
 */
export async function getCurrentBranch(repoPath: string): Promise<string | null> {
  const git = simpleGit(repoPath)
  try {
    const branch = await git.revparse(["--abbrev-ref", "HEAD"])
    const trimmed = branch.trim()
    return trimmed === "HEAD" ? null : trimmed
  } catch {
    return null
  }
}

export interface CheckoutSafetyResult {
  safe: boolean
  error?: string
  hasUncommittedChanges?: boolean
  hasUntrackedFiles?: boolean
}

/**
 * Performs safety checks before a branch checkout:
 * 1. Checks for uncommitted changes (staged/unstaged/created/renamed)
 * 2. Checks for untracked files that might be overwritten
 * 3. Runs git fetch --prune to clean up stale remote refs
 * @param repoPath - Path to the repository
 * @returns Safety check result indicating if checkout is safe
 */
export async function checkBranchCheckoutSafety(repoPath: string): Promise<CheckoutSafetyResult> {
  const git = simpleGit(repoPath)

  try {
    const status = await git.status()

    const hasUncommittedChanges =
      status.staged.length > 0 ||
      status.modified.length > 0 ||
      status.deleted.length > 0 ||
      status.created.length > 0 ||
      status.renamed.length > 0 ||
      status.conflicted.length > 0

    const hasUntrackedFiles = status.not_added.length > 0

    if (hasUncommittedChanges) {
      return {
        safe: false,
        error:
          "Cannot switch branches: you have uncommitted changes. Please commit or stash your changes first.",
        hasUncommittedChanges: true,
        hasUntrackedFiles,
      }
    }

    if (hasUntrackedFiles) {
      return {
        safe: false,
        error:
          "Cannot switch branches: you have untracked files that may be overwritten. Please commit, stash, or remove them first.",
        hasUncommittedChanges: false,
        hasUntrackedFiles: true,
      }
    }

    try {
      await git.fetch(["--prune"])
    } catch {}

    return {
      safe: true,
      hasUncommittedChanges: false,
      hasUntrackedFiles: false,
    }
  } catch (error) {
    return {
      safe: false,
      error: `Failed to check repository status: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

/**
 * Checks out a branch in a repository.
 * If the branch only exists on remote, creates a local tracking branch.
 * @param repoPath - Path to the repository
 * @param branch - The branch name to checkout
 */
export async function checkoutBranch(repoPath: string, branch: string): Promise<void> {
  const git = simpleGit(repoPath)

  const localBranches = await git.branchLocal()
  if (localBranches.all.includes(branch)) {
    await git.checkout(branch)
    return
  }

  const remoteBranches = await git.branch(["-r"])
  const remoteBranchName = `origin/${branch}`
  if (remoteBranches.all.includes(remoteBranchName)) {
    await git.checkout(["-b", branch, "--track", remoteBranchName])
    return
  }

  await git.checkout(branch)
}

/**
 * Safe branch checkout that performs safety checks first.
 * This is the preferred method for branch workspaces.
 * @param repoPath - Path to the repository
 * @param branch - Branch to checkout
 * @throws Error if safety checks fail or checkout fails
 */
/**
 * Checks if a git ref exists locally (without network access).
 * Uses --verify --quiet to only check exit code without output.
 * @param repoPath - Path to the repository
 * @param ref - The ref to check (e.g., "main", "origin/main")
 * @returns true if the ref exists locally, false otherwise
 */
export async function refExistsLocally(repoPath: string, ref: string): Promise<boolean> {
  const git = simpleGit(repoPath)
  try {
    await git.raw(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`])
    return true
  } catch {
    return false
  }
}

/**
 * Sanitizes git error messages for user display.
 * Strips "fatal:" prefixes, excessive newlines, and other git plumbing text.
 * @param message - Raw git error message
 * @returns Cleaned message suitable for UI display
 */
export function sanitizeGitError(message: string): string {
  return message
    .replace(/^fatal:\s*/i, "")
    .replace(/^error:\s*/i, "")
    .replace(/\n+/g, " ")
    .trim()
}

export async function safeCheckoutBranch(repoPath: string, branch: string): Promise<void> {
  const currentBranch = await getCurrentBranch(repoPath)
  if (currentBranch === branch) {
    return
  }

  const safety = await checkBranchCheckoutSafety(repoPath)
  if (!safety.safe) {
    throw new Error(safety.error)
  }

  await checkoutBranch(repoPath, branch)

  const verifyBranch = await getCurrentBranch(repoPath)
  if (verifyBranch !== branch) {
    throw new Error(
      `Branch checkout verification failed: expected "${branch}" but HEAD is on "${verifyBranch ?? "detached HEAD"}"`,
    )
  }
}

export interface WorktreeResult {
  success: boolean
  worktreePath?: string
  branch?: string
  baseBranch?: string
  error?: string
}

export interface CreateWorktreeForChatOptions {
  onSetupComplete?: (result: WorktreeSetupResult) => void
  worktreeName?: string
  parentDirectory?: string
}

/**
 * Create a git worktree for a chat (wrapper for chats.ts)
 * @param projectPath - Path to the main repository
 * @param projectSlug - Sanitized project name for worktree directory
 * @param chatId - Chat ID (used for logging)
 * @param selectedBaseBranch - Optional branch to base the worktree off (defaults to auto-detected default branch)
 */
export async function createWorktreeForChat(
  projectPath: string,
  projectSlug: string,
  chatId: string,
  selectedBaseBranch?: string,
  branchType?: "local" | "remote",
  options?: CreateWorktreeForChatOptions,
): Promise<WorktreeResult> {
  try {
    const git = simpleGit(projectPath)
    const isRepo = await git.checkIsRepo()

    if (!isRepo) {
      return { success: true, worktreePath: projectPath }
    }

    const baseBranch = selectedBaseBranch || (await getDefaultBranch(projectPath))

    const branch = generateBranchName()
    const worktreesDir = join(homedir(), ".flapstack", "worktrees")
    const defaultParentDirectory = join(worktreesDir, projectSlug)
    let parentDirectory = defaultParentDirectory
    if (options?.parentDirectory) {
      const requestedParent = resolve(options.parentDirectory)
      const parentStats = await stat(requestedParent).catch(() => null)
      if (!parentStats?.isDirectory()) {
        throw new Error("Choose an existing folder for the worktree location.")
      }
      parentDirectory = await realpath(requestedParent)
    }
    const folderName = resolveWorktreeFolderName(parentDirectory, options?.worktreeName)
    const worktreePath = join(parentDirectory, folderName)

    const startPoint = branchType === "local" ? baseBranch : `origin/${baseBranch}`

    const creation = await createWorktree(projectPath, branch, worktreePath, startPoint)

    executeWorktreeSetup(worktreePath, projectPath)
      .then((setupResult) => {
        options?.onSetupComplete?.(setupResult)
        if (!setupResult.success) {
          console.warn(`[worktree] Setup completed with errors: ${setupResult.errors.join(", ")}`)
        } else {
          console.log(`[worktree] Setup completed successfully for ${chatId}`)
        }
      })
      .catch((setupError) => {
        const errorMsg = setupError instanceof Error ? setupError.message : String(setupError)
        options?.onSetupComplete?.({
          success: false,
          commandsRun: 0,
          output: [`[error] ${errorMsg}`],
          errors: [errorMsg],
        })
        console.warn(`[worktree] Setup failed: ${errorMsg}`)
      })

    return {
      success: true,
      worktreePath,
      branch,
      baseBranch: creation.bootstrappedEmptyRepository ? undefined : baseBranch,
    }
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    }
  }
}

async function getBoundedUncommittedDiff(
  worktreePath: string,
  signal?: AbortSignal,
): Promise<string> {
  const limit = 8 * 1024 * 1024
  let remaining = limit
  const deadline = Date.now() + 30_000
  const run = async (args: string[], allowDifference = false) => {
    signal?.throwIfAborted()
    const timeout = deadline - Date.now()
    if (timeout <= 0) throw new Error("Review diff reached the 30 second collection limit")
    if (remaining <= 0) throw new Error("Review diff exceeds the 8 MiB collection limit")
    let output: { stdout: string; stderr: string }
    try {
      output = await afterProcessClose(
        execFileAsync("git", ["--no-pager", "-c", "core.fsmonitor=false", ...args], {
          cwd: worktreePath,
          env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
          encoding: "utf8",
          windowsHide: true,
          maxBuffer: remaining,
          signal,
          timeout,
          killSignal: "SIGKILL",
        }),
      )
    } catch (error) {
      if (
        allowDifference &&
        isExecFileException(error) &&
        error.code === 1 &&
        !error.killed &&
        !error.signal &&
        error.stdout?.startsWith("diff --git ")
      ) {
        output = { stdout: error.stdout, stderr: error.stderr ?? "" }
      } else if (isExecFileException(error) && error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
        throw new Error("Review diff exceeds the 8 MiB collection limit")
      } else if (isExecFileException(error) && error.killed) {
        throw new Error("Review diff reached the 30 second collection limit")
      } else {
        throw new Error("Review diff collection failed; refresh before reviewing")
      }
    }
    remaining -= Buffer.byteLength(output.stdout) + Buffer.byteLength(output.stderr)
    if (remaining < 0) throw new Error("Review diff exceeds the 8 MiB collection limit")
    return output.stdout
  }
  if (!(await run(["status", "--porcelain=v1", "-z", "--untracked-files=all"]))) return ""
  const diffArgs = ["diff", "--no-color", "--no-ext-diff", "--no-textconv"]
  const parts = [
    await run([
      ...diffArgs,
      "HEAD",
      "--",
      ":!*.lock",
      ":!*-lock.*",
      ":!package-lock.json",
      ":!pnpm-lock.yaml",
      ":!yarn.lock",
    ]),
  ]
  const untracked = await run(["ls-files", "--others", "--exclude-standard", "-z"])
  for (const file of untracked.split("\0")) {
    if (
      !file ||
      file.endsWith(".lock") ||
      file.includes("-lock.") ||
      file.endsWith("package-lock.json") ||
      file.endsWith("pnpm-lock.yaml") ||
      file.endsWith("yarn.lock")
    )
      continue
    parts.push(await run([...diffArgs, "--no-index", "--", "/dev/null", file], true))
  }
  const diff = parts.filter(Boolean).join("\n")
  if (Buffer.byteLength(diff) > limit)
    throw new Error("Review diff exceeds the 8 MiB collection limit")
  return diff
}

export async function getWorktreeDiff(
  worktreePath: string,
  baseBranch?: string,
  options?: { onlyUncommitted?: boolean; signal?: AbortSignal },
): Promise<{ success: boolean; diff?: string; error?: string }> {
  try {
    if (options?.onlyUncommitted) {
      return { success: true, diff: await getBoundedUncommittedDiff(worktreePath, options.signal) }
    }
    const git = simpleGit(worktreePath)
    const status = await git.status()

    if (!status.isClean()) {
      const exclusionArgs = [
        ":!*.lock",
        ":!*-lock.*",
        ":!package-lock.json",
        ":!pnpm-lock.yaml",
        ":!yarn.lock",
      ]

      const workingDiff = await git.diff(["HEAD", "--no-color", "--", ...exclusionArgs])

      const untrackedFiles = status.not_added.filter((file) => {
        if (file.endsWith(".lock")) return false
        if (file.includes("-lock.")) return false
        if (file.endsWith("package-lock.json")) return false
        if (file.endsWith("pnpm-lock.yaml")) return false
        if (file.endsWith("yarn.lock")) return false
        return true
      })

      const untrackedDiffs: string[] = []
      for (const file of untrackedFiles) {
        try {
          const fileDiff = await git.raw([
            "diff",
            "--no-color",
            "--no-index",
            "--",
            "/dev/null",
            file,
          ])
          if (fileDiff) {
            untrackedDiffs.push(fileDiff)
          }
        } catch (error: unknown) {
          const gitError = error as { message?: string }
          if (gitError.message && gitError.message.includes("diff --git")) {
            const diffStart = gitError.message.indexOf("diff --git")
            if (diffStart !== -1) {
              untrackedDiffs.push(gitError.message.substring(diffStart))
            }
          }
        }
      }
      const untrackedDiff = untrackedDiffs.join("\n")

      const combinedDiff = [workingDiff, untrackedDiff].filter(Boolean).join("\n")

      return { success: true, diff: combinedDiff }
    }

    const targetBranch = baseBranch || (await getDefaultBranch(worktreePath))

    const baseRef = (await refExistsLocally(worktreePath, `origin/${targetBranch}`))
      ? `origin/${targetBranch}`
      : targetBranch

    try {
      const diff = await git.diff([
        `${baseRef}...HEAD`,
        "--no-color",
        "--",
        ":!*.lock",
        ":!*-lock.*",
        ":!package-lock.json",
        ":!pnpm-lock.yaml",
        ":!yarn.lock",
      ])
      return { success: true, diff: diff || "" }
    } catch {
      return { success: true, diff: "" }
    }
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    }
  }
}

export async function commitWorktreeChanges(
  worktreePath: string,
  message: string,
): Promise<{ success: boolean; commitHash?: string; error?: string }> {
  try {
    const git = simpleGit(worktreePath)

    await git.add("-A")

    const status = await git.status()
    const hasChanges = status.staged.length > 0 || status.files.length > 0

    if (!hasChanges) {
      return { success: false, error: "No changes to commit" }
    }

    const result = await git.commit(message)

    return { success: true, commitHash: result.commit }
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    }
  }
}

export async function mergeWorktreeToMain(
  projectPath: string,
  worktreeBranch: string,
  baseBranch: string,
): Promise<{ success: boolean; error?: string }> {
  const git = simpleGit(projectPath)

  try {
    await git.checkout(baseBranch)
    await git.merge([worktreeBranch, "--no-edit"])

    return { success: true }
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : "Unknown error"

    if (errorMsg.includes("CONFLICT") || errorMsg.includes("merge failed")) {
      await git.merge(["--abort"]).catch(() => {})
      return {
        success: false,
        error: "Merge conflicts detected. Please resolve manually.",
      }
    }

    return { success: false, error: errorMsg }
  }
}

export async function pushWorktreeBranch(
  worktreePath: string,
  branch: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const git = simpleGit(worktreePath)

    const remotes = await git.getRemotes()
    if (remotes.length === 0) {
      return { success: false, error: "No remote repository configured" }
    }

    await git.push(["-u", "origin", branch])

    return { success: true }
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Unknown error",
    }
  }
}

export async function getGitStatus(worktreePath: string): Promise<{
  hasUncommittedChanges: boolean
  hasUnpushedCommits: boolean
  currentBranch: string
  error?: string
}> {
  try {
    const git = simpleGit(worktreePath)
    const status = await git.status()

    return {
      hasUncommittedChanges: !status.isClean(),
      hasUnpushedCommits: status.ahead > 0,
      currentBranch: status.current || "",
    }
  } catch (error) {
    return {
      hasUncommittedChanges: false,
      hasUnpushedCommits: false,
      currentBranch: "",
      error: error instanceof Error ? error.message : "Unknown error",
    }
  }
}
