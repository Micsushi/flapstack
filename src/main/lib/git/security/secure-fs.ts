import type { Stats } from "node:fs"
import { lstat, readFile, readlink, realpath, rm, stat } from "node:fs/promises"
import { dirname, isAbsolute, relative, resolve, sep } from "node:path"
import { writeFileInsideRoot, type RootedWriteOptions } from "../../path-safety"
import {
  assertRegisteredWorktree,
  PathValidationError,
  resolvePathInWorktree,
} from "./path-validation"

function isPathWithinWorktree(worktreeReal: string, targetReal: string): boolean {
  if (targetReal === worktreeReal) {
    return true
  }
  const relativePath = relative(worktreeReal, targetReal)
  const escapesWorktree =
    relativePath === ".." || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)

  return !escapesWorktree
}

/**
 * Validate that the parent directory chain stays within the worktree.
 * Handles the case where the target file doesn't exist yet (ENOENT).
 *
 * This function walks up the directory tree to find the first existing
 * ancestor and validates it. It also detects dangling symlinks by checking
 * if any component is a symlink pointing outside the worktree.
 *
 * @throws PathValidationError if any ancestor escapes the worktree
 */
async function assertParentInWorktree(worktreePath: string, fullPath: string): Promise<void> {
  const worktreeReal = await realpath(worktreePath)
  let currentPath = dirname(fullPath)

  while (currentPath !== dirname(currentPath)) {
    try {
      const stats = await lstat(currentPath)

      if (stats.isSymbolicLink()) {
        const linkTarget = await readlink(currentPath)
        const resolvedTarget = isAbsolute(linkTarget)
          ? linkTarget
          : resolve(dirname(currentPath), linkTarget)

        try {
          const targetReal = await realpath(resolvedTarget)
          if (!isPathWithinWorktree(worktreeReal, targetReal)) {
            throw new PathValidationError(
              "Symlink in path resolves outside the worktree",
              "SYMLINK_ESCAPE",
            )
          }
        } catch (error) {
          if (error instanceof Error && "code" in error && error.code === "ENOENT") {
            const targetRelative = relative(worktreeReal, resolvedTarget)
            if (
              targetRelative === ".." ||
              targetRelative.startsWith(`..${sep}`) ||
              isAbsolute(targetRelative)
            ) {
              throw new PathValidationError(
                "Dangling symlink points outside the worktree",
                "SYMLINK_ESCAPE",
              )
            }
            return
          }
          if (error instanceof PathValidationError) {
            throw error
          }
          throw new PathValidationError("Cannot validate symlink target", "SYMLINK_ESCAPE")
        }
        return
      }

      const parentReal = await realpath(currentPath)
      if (!isPathWithinWorktree(worktreeReal, parentReal)) {
        throw new PathValidationError(
          "Parent directory resolves outside the worktree",
          "SYMLINK_ESCAPE",
        )
      }
      return
    } catch (error) {
      if (error instanceof PathValidationError) {
        throw error
      }
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        currentPath = dirname(currentPath)
        continue
      }
      throw new PathValidationError("Cannot validate path ancestry", "SYMLINK_ESCAPE")
    }
  }

  throw new PathValidationError(
    "Could not validate path ancestry within worktree",
    "SYMLINK_ESCAPE",
  )
}

/**
 * Check if the resolved realpath stays within the worktree boundary.
 * Prevents symlink escape attacks where a symlink points outside the worktree.
 *
 * @throws PathValidationError if realpath escapes worktree
 */
async function assertRealpathInWorktree(worktreePath: string, fullPath: string): Promise<void> {
  try {
    const real = await realpath(fullPath)
    const worktreeReal = await realpath(worktreePath)

    if (!isPathWithinWorktree(worktreeReal, real)) {
      throw new PathValidationError(
        "File is a symlink pointing outside the worktree",
        "SYMLINK_ESCAPE",
      )
    }
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      await assertDanglingSymlinkSafe(worktreePath, fullPath)
      return
    }
    if (error instanceof PathValidationError) {
      throw error
    }
    throw new PathValidationError("Cannot validate file path", "SYMLINK_ESCAPE")
  }
}

/**
 * Handle the ENOENT case: check if fullPath is a dangling symlink pointing outside
 * the worktree, or if it truly doesn't exist (in which case validate parent chain).
 *
 * Attack scenario this prevents:
 * - Repo contains `docs/config.yml` → symlink to `~/.ssh/some_new_file` (doesn't exist)
 * - realpath() fails with ENOENT (target missing)
 * - Without this check, we'd only validate parent (`docs/`) which is valid
 * - Write would follow symlink and create `~/.ssh/some_new_file`
 *
 * @throws PathValidationError if symlink escapes worktree
 */
async function assertDanglingSymlinkSafe(worktreePath: string, fullPath: string): Promise<void> {
  const worktreeReal = await realpath(worktreePath)

  try {
    const stats = await lstat(fullPath)

    if (stats.isSymbolicLink()) {
      const linkTarget = await readlink(fullPath)
      const resolvedTarget = isAbsolute(linkTarget)
        ? linkTarget
        : resolve(dirname(fullPath), linkTarget)

      const targetRelative = relative(worktreeReal, resolvedTarget)
      if (
        targetRelative === ".." ||
        targetRelative.startsWith(`..${sep}`) ||
        isAbsolute(targetRelative)
      ) {
        throw new PathValidationError(
          "Dangling symlink points outside the worktree",
          "SYMLINK_ESCAPE",
        )
      }
      return
    }

    await assertParentInWorktree(worktreePath, fullPath)
  } catch (error) {
    if (error instanceof PathValidationError) {
      throw error
    }
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      await assertParentInWorktree(worktreePath, fullPath)
      return
    }
    throw new PathValidationError("Cannot validate path", "SYMLINK_ESCAPE")
  }
}
export const secureFs = {
  /**
   * Read a file within a worktree.
   *
   * SECURITY: Enforces symlink-escape check. If the file is a symlink
   * pointing outside the worktree, this will throw PathValidationError.
   *
   * @throws PathValidationError with code "SYMLINK_ESCAPE" if file escapes worktree
   */
  async readFile(
    worktreePath: string,
    filePath: string,
    encoding: BufferEncoding = "utf-8",
  ): Promise<string> {
    assertRegisteredWorktree(worktreePath)
    const fullPath = resolvePathInWorktree(worktreePath, filePath)

    await assertRealpathInWorktree(worktreePath, fullPath)

    return readFile(fullPath, encoding)
  },

  /**
   * Read a file as a Buffer within a worktree.
   *
   * SECURITY: Enforces symlink-escape check. If the file is a symlink
   * pointing outside the worktree, this will throw PathValidationError.
   *
   * @throws PathValidationError with code "SYMLINK_ESCAPE" if file escapes worktree
   */
  async readFileBuffer(worktreePath: string, filePath: string): Promise<Buffer> {
    assertRegisteredWorktree(worktreePath)
    const fullPath = resolvePathInWorktree(worktreePath, filePath)

    await assertRealpathInWorktree(worktreePath, fullPath)

    return readFile(fullPath)
  },

  /**
   * Write content to a file within a worktree.
   *
   * SECURITY: Blocks writes if the file is a symlink pointing outside
   * the worktree. This prevents malicious repos from tricking users
   * into overwriting sensitive files like ~/.bashrc.
   *
   * @throws PathValidationError with code "SYMLINK_ESCAPE" if target escapes worktree
   */
  async writeFile(
    worktreePath: string,
    filePath: string,
    content: string,
    options: Pick<RootedWriteOptions, "beforeCommit"> = {},
  ): Promise<void> {
    assertRegisteredWorktree(worktreePath)
    resolvePathInWorktree(worktreePath, filePath)
    try {
      await writeFileInsideRoot(
        worktreePath,
        filePath,
        { data: content },
        {
          overwrite: true,
          beforeCommit: options.beforeCommit,
        },
      )
    } catch (error) {
      if (
        error instanceof Error &&
        /(symbolic link|escaped root|changed during commit|inode changed)/i.test(error.message)
      ) {
        throw new PathValidationError(error.message, "SYMLINK_ESCAPE")
      }
      throw error
    }
  },

  async delete(worktreePath: string, filePath: string): Promise<void> {
    assertRegisteredWorktree(worktreePath)
    const fullPath = resolvePathInWorktree(worktreePath, filePath, {
      allowRoot: false,
    })

    let stats: Stats
    try {
      stats = await lstat(fullPath)
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") {
        return
      }
      throw error
    }

    if (stats.isSymbolicLink()) {
      await rm(fullPath)
      return
    }

    await assertRealpathInWorktree(worktreePath, fullPath)

    await rm(fullPath, { recursive: true, force: true })
  },

  async stat(worktreePath: string, filePath: string): Promise<Stats> {
    assertRegisteredWorktree(worktreePath)
    const fullPath = resolvePathInWorktree(worktreePath, filePath)
    await assertRealpathInWorktree(worktreePath, fullPath)
    return stat(fullPath)
  },

  async lstat(worktreePath: string, filePath: string): Promise<Stats> {
    assertRegisteredWorktree(worktreePath)
    const fullPath = resolvePathInWorktree(worktreePath, filePath)
    await assertParentInWorktree(worktreePath, fullPath)
    const stats = await lstat(fullPath)
    await assertParentInWorktree(worktreePath, fullPath)
    return stats
  },

  async exists(worktreePath: string, filePath: string): Promise<boolean> {
    try {
      assertRegisteredWorktree(worktreePath)
      const fullPath = resolvePathInWorktree(worktreePath, filePath)
      await assertRealpathInWorktree(worktreePath, fullPath)
      await stat(fullPath)
      return true
    } catch {
      return false
    }
  },

  /**
   * Check if a file is a symlink that points outside the worktree.
   *
   * WARNING: This is a best-effort helper for UI warnings only.
   * It returns `false` on errors, so it is NOT suitable as a security gate.
   * For security enforcement, use the read/write methods which call
   * assertRealpathInWorktree internally.
   *
   * @returns true if the file is definitely a symlink escaping the worktree,
   *          false if not escaping OR if we can't determine (errors)
   */
  async isSymlinkEscaping(worktreePath: string, filePath: string): Promise<boolean> {
    try {
      assertRegisteredWorktree(worktreePath)
      const fullPath = resolvePathInWorktree(worktreePath, filePath)

      const stats = await lstat(fullPath)
      if (!stats.isSymbolicLink()) {
        return false
      }

      const real = await realpath(fullPath)
      const worktreeReal = await realpath(worktreePath)

      return !isPathWithinWorktree(worktreeReal, real)
    } catch {
      return false
    }
  },
}
