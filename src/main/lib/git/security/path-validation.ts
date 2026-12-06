import { isAbsolute, normalize, resolve, sep } from "node:path"
import { eq } from "drizzle-orm"
import { lstatSync, realpathSync } from "node:fs"
import { getDatabase, projects, chats, filesystemRootRegistrations } from "../../db"
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3"
import type * as schema from "../../db/schema"

export type PathValidationErrorCode =
  "ABSOLUTE_PATH" | "PATH_TRAVERSAL" | "UNREGISTERED_WORKTREE" | "INVALID_TARGET" | "SYMLINK_ESCAPE"

export type RegisteredFilesystemRoot = {
  path: string
  canonicalPath: string
  deviceId: string | null
  inodeId: string | null
}

export const REPLACED_FILESYSTEM_ROOT_MESSAGE =
  "This folder was deleted and recreated or replaced after Flapstack connected it. Review the current repository, then reconnect it before agents can access its files."

export class PathValidationError extends Error {
  constructor(
    message: string,
    public readonly code: PathValidationErrorCode,
  ) {
    super(message)
    this.name = "PathValidationError"
  }
}

/**
 * Validates that a workspace path is registered in database.
 * This is THE critical security boundary.
 *
 * Accepts:
 * - Worktree paths (from chats.worktreePath)
 * - Project paths (from projects.path)
 *
 * @throws PathValidationError if path is not registered
 */
export function assertRegisteredWorktree(workspacePath: string): RegisteredFilesystemRoot {
  const db = getDatabase()

  const chatExists = db.select().from(chats).where(eq(chats.worktreePath, workspacePath)).get()

  if (chatExists) return verifyOrBindFilesystemRoot(workspacePath)

  const projectExists = db.select().from(projects).where(eq(projects.path, workspacePath)).get()

  if (projectExists) return verifyOrBindFilesystemRoot(workspacePath)

  throw new PathValidationError(
    "Workspace path not registered in database",
    "UNREGISTERED_WORKTREE",
  )
}

export function bindRegisteredFilesystemRoot(workspacePath: string): RegisteredFilesystemRoot {
  const db = getDatabase()
  const registered =
    db
      .select({ path: chats.worktreePath })
      .from(chats)
      .where(eq(chats.worktreePath, workspacePath))
      .get() ??
    db.select({ path: projects.path }).from(projects).where(eq(projects.path, workspacePath)).get()
  if (!registered) {
    throw new PathValidationError(
      "Workspace path not registered in database",
      "UNREGISTERED_WORKTREE",
    )
  }
  return bindFilesystemRootIdentity(workspacePath)
}

export function rebindRegisteredFilesystemRoot(workspacePath: string): RegisteredFilesystemRoot {
  const database = getDatabase()
  return database.transaction((tx) => {
    const registered =
      tx
        .select({ path: chats.worktreePath })
        .from(chats)
        .where(eq(chats.worktreePath, workspacePath))
        .get() ??
      tx
        .select({ path: projects.path })
        .from(projects)
        .where(eq(projects.path, workspacePath))
        .get()
    if (!registered) {
      throw new PathValidationError(
        "Workspace path not registered in database",
        "UNREGISTERED_WORKTREE",
      )
    }

    const captured = captureFilesystemRoot(workspacePath)
    const result = tx
      .update(filesystemRootRegistrations)
      .set({
        canonicalPath: captured.canonicalPath,
        deviceId: captured.deviceId,
        inodeId: captured.inodeId,
        boundAt: new Date(),
      })
      .where(eq(filesystemRootRegistrations.path, workspacePath))
      .run()
    if (result.changes !== 1) {
      throw new PathValidationError(
        "Registered root has no durable filesystem identity",
        "UNREGISTERED_WORKTREE",
      )
    }
    return assertRegisteredFilesystemRoot(workspacePath, tx)
  })
}

export function bindFilesystemRootIdentity(
  workspacePath: string,
  database: Pick<BetterSQLite3Database<typeof schema>, "insert" | "select"> = getDatabase(),
): RegisteredFilesystemRoot {
  const captured = captureFilesystemRoot(workspacePath)
  database
    .insert(filesystemRootRegistrations)
    .values({ ...captured, boundAt: new Date() })
    .onConflictDoNothing()
    .run()
  return assertRegisteredFilesystemRoot(workspacePath, database)
}

export function backfillFilesystemRootRegistrations(
  database: Pick<BetterSQLite3Database<typeof schema>, "insert" | "select">,
): number {
  const paths = new Set<string>()
  for (const row of database.select({ path: projects.path }).from(projects).all())
    paths.add(row.path)
  for (const row of database.select({ path: chats.worktreePath }).from(chats).all()) {
    if (row.path) paths.add(row.path)
  }
  let bound = 0
  for (const path of paths) {
    const existing = database
      .select({ path: filesystemRootRegistrations.path })
      .from(filesystemRootRegistrations)
      .where(eq(filesystemRootRegistrations.path, path))
      .get()
    if (existing) continue
    try {
      bindFilesystemRootIdentity(path, database)
      bound += 1
    } catch {}
  }
  return bound
}

function verifyOrBindFilesystemRoot(workspacePath: string): RegisteredFilesystemRoot {
  return assertRegisteredFilesystemRoot(workspacePath, getDatabase())
}

export function assertRegisteredFilesystemRoot(
  workspacePath: string,
  db: Pick<BetterSQLite3Database<typeof schema>, "select"> = getDatabase(),
): RegisteredFilesystemRoot {
  const existing = db
    .select()
    .from(filesystemRootRegistrations)
    .where(eq(filesystemRootRegistrations.path, workspacePath))
    .get()

  if (!existing) {
    throw new PathValidationError(
      "Registered root has no durable filesystem identity",
      "UNREGISTERED_WORKTREE",
    )
  }
  const registration = {
    path: existing.path,
    canonicalPath: existing.canonicalPath,
    deviceId: existing.deviceId,
    inodeId: existing.inodeId,
  }
  verifyFilesystemRootIdentity(registration)
  return registration
}

function captureFilesystemRoot(workspacePath: string): RegisteredFilesystemRoot {
  try {
    const lexicalPath = resolve(workspacePath)
    const info = lstatSync(lexicalPath, { bigint: true })
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new PathValidationError("Registered root must be a real directory", "SYMLINK_ESCAPE")
    }
    const canonicalPath = realpathSync(lexicalPath)
    return {
      path: workspacePath,
      canonicalPath,
      deviceId: info.dev === 0n && info.ino === 0n ? null : info.dev.toString(),
      inodeId: info.dev === 0n && info.ino === 0n ? null : info.ino.toString(),
    }
  } catch (error) {
    if (error instanceof PathValidationError) throw error
    throw new PathValidationError("Registered root identity cannot be captured", "SYMLINK_ESCAPE")
  }
}

function verifyFilesystemRootIdentity(registration: RegisteredFilesystemRoot): void {
  try {
    const lexicalPath = resolve(registration.path)
    const info = lstatSync(lexicalPath, { bigint: true })
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new PathValidationError("Registered root was replaced or symlinked", "SYMLINK_ESCAPE")
    }
    if (realpathSync(lexicalPath) !== registration.canonicalPath) {
      throw new PathValidationError("Registered root canonical path changed", "SYMLINK_ESCAPE")
    }
    if (!matchesRegisteredFilesystemIdentity(registration, info)) {
      throw new PathValidationError("Registered root filesystem identity changed", "SYMLINK_ESCAPE")
    }
  } catch (error) {
    if (error instanceof PathValidationError) throw error
    throw new PathValidationError("Registered root identity cannot be verified", "SYMLINK_ESCAPE")
  }
}

export function matchesRegisteredFilesystemIdentity(
  registration: Pick<RegisteredFilesystemRoot, "deviceId" | "inodeId">,
  observed: { dev: bigint; ino: bigint },
): boolean {
  if (registration.deviceId === null || registration.inodeId === null) return true
  return (
    observed.dev.toString() === registration.deviceId &&
    observed.ino.toString() === registration.inodeId
  )
}

/**
 * Gets the chat record if registered. Returns record for updates.
 *
 * @throws PathValidationError if chat is not registered
 */
export function getRegisteredChat(worktreePath: string): typeof chats.$inferSelect {
  const db = getDatabase()
  const chat = db.select().from(chats).where(eq(chats.worktreePath, worktreePath)).get()

  if (!chat) {
    throw new PathValidationError("Chat not registered in database", "UNREGISTERED_WORKTREE")
  }

  return chat
}

export interface ValidatePathOptions {
  allowRoot?: boolean
}

/**
 * Validates a relative file path for safety.
 * Rejects absolute paths and path traversal attempts.
 *
 * @throws PathValidationError if path is invalid
 */
export function validateRelativePath(filePath: string, options: ValidatePathOptions = {}): void {
  const { allowRoot = false } = options

  if (isAbsolute(filePath) || /^[a-zA-Z]:/.test(filePath)) {
    throw new PathValidationError("Absolute paths are not allowed", "ABSOLUTE_PATH")
  }

  const normalized = normalize(filePath)
  const segments = normalized.split(sep)

  if (segments.includes("..")) {
    throw new PathValidationError("Path traversal not allowed", "PATH_TRAVERSAL")
  }

  if (!allowRoot && (normalized === "" || normalized === ".")) {
    throw new PathValidationError("Cannot target worktree root", "INVALID_TARGET")
  }
}

/**
 * Validates and resolves a path within a worktree. Sync, simple.
 *
 * @param worktreePath - The worktree base path
 * @param filePath - The relative file path to validate
 * @param options - Validation options
 * @returns The resolved full path
 * @throws PathValidationError if path is invalid
 */
export function resolvePathInWorktree(
  worktreePath: string,
  filePath: string,
  options: ValidatePathOptions = {},
): string {
  validateRelativePath(filePath, options)
  return resolve(worktreePath, normalize(filePath))
}

/**
 * Validates a path for git commands. Lighter check that allows root.
 *
 * @throws PathValidationError if path is invalid
 */
export function assertValidGitPath(filePath: string): void {
  validateRelativePath(filePath, { allowRoot: true })
}
