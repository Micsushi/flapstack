import { z } from "zod"
import { TRPCError } from "@trpc/server"
import { isUtf8 } from "node:buffer"
import { router, publicProcedure, betaProcedure } from "../index"
import type {
  WorkspaceFileResult,
  WorkspaceFileSearchEvent,
} from "../../../../shared/workspace-search"
import { realpathSync } from "node:fs"
import { lstat, opendir, realpath } from "node:fs/promises"
import { join, relative, basename, extname, isAbsolute, resolve, sep } from "node:path"
import { app, shell } from "electron"
import { watch as watchFiles } from "chokidar"
import { observable } from "@trpc/server/observable"
import { eq } from "drizzle-orm"
import { getDatabase, subChats } from "../../db"
import {
  actOnPathInsideRoot,
  readFileInsideRoot,
  readFilePrefixInsideRoot,
  RootedReadTooLargeError,
  renamePathInsideRoot,
  writeFileInsideRoot,
} from "../../path-safety"
import { assertRegisteredWorktree } from "../../git/security/path-validation"
import { rasterPreviewFailure } from "../../raster-preview"
import { pdfCopyByteLimit, pdfPreviewLimits } from "../../../../shared/pdf-preview"
import { ripgrepFileHints } from "./file-discovery-ripgrep"

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "release",
  ".next",
  ".nuxt",
  ".output",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
  ".cache",
  ".turbo",
  ".vercel",
  ".netlify",
  "out",
  ".svelte-kit",
  ".astro",
])

function decodeTextPreview(buffer: Buffer) {
  const byteLength = buffer.byteLength
  if (buffer.includes(0)) return { ok: false as const, reason: "binary" as const, byteLength }
  if (!isUtf8(buffer))
    return { ok: false as const, reason: "unsupported-encoding" as const, byteLength }
  return { ok: true as const, content: buffer.toString("utf8"), byteLength }
}

const IGNORED_FILES = new Set([".DS_Store", "Thumbs.db", ".gitkeep"])

const IGNORED_EXTENSIONS = new Set([
  ".log",
  ".lock",
  ".pyc",
  ".pyo",
  ".class",
  ".o",
  ".obj",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
])

const ALLOWED_LOCK_FILES = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lockb",
])

interface FileEntry {
  path: string
  type: "file" | "folder"
}

interface FileScanFlight {
  controller: AbortController
  users: number
  promise: Promise<FileEntry[]>
  partial: FileEntry[]
  listeners: Set<(entries: FileEntry[]) => void>
  hints?: Promise<FileEntry[]>
}

const MAX_CACHE_ENTRIES = 20
const fileListCache = new Map<string, { entries: FileEntry[]; timestamp: number }>()
const CACHE_TTL = 5000
const MAX_SCAN_ENTRIES = 20_000
const MAX_SCAN_DURATION_MS = 10_000
const pendingScans = new Map<string, FileScanFlight>()

const rootedFileInput = z.object({
  rootPath: z.string().min(1),
  relativePath: z.string().min(1),
})
const subChatFileInput = z.object({
  subChatId: z.string().min(1),
  filePath: z.string().min(1),
})
const fileTargetInput = z.union([rootedFileInput, subChatFileInput])

function validateFileName(name: string): void {
  if (name.includes("/") || name.includes("\\")) {
    throw new Error("File name cannot contain path separators")
  }
  if (name.includes("\0")) {
    throw new Error("File name contains invalid characters")
  }
  if (name === "." || name === "..") {
    throw new Error("Invalid file name")
  }
}

function ignoredDirectory(name: string): boolean {
  return (
    IGNORED_DIRS.has(name) ||
    (name.startsWith(".") && !name.startsWith(".github") && !name.startsWith(".vscode"))
  )
}

function ignoredFile(name: string): boolean {
  const ext = name.includes(".") ? "." + name.split(".").pop()?.toLowerCase() : ""
  return IGNORED_FILES.has(name) || (IGNORED_EXTENSIONS.has(ext) && !ALLOWED_LOCK_FILES.has(name))
}

function hintEntry(raw: string): FileEntry | null {
  const normalized = process.platform === "win32" ? raw.replaceAll("/", sep) : raw
  const path = normalized.startsWith(`.${sep}`) ? normalized.slice(2) : normalized
  const parts = path.split(sep)
  const name = parts.pop()!
  if (
    isAbsolute(path) ||
    (process.platform === "win32" && path.includes(":")) ||
    parts.length > 15 ||
    [...parts, name].some((part) => !part || part === "." || part === "..") ||
    parts.some(ignoredDirectory) ||
    ignoredFile(name)
  )
    return null
  return { path, type: "file" }
}

async function scanDirectory(
  rootPath: string,
  currentPath: string = rootPath,
  depth: number = 0,
  maxDepth: number = 15,
  budget: { remaining: number; signal: AbortSignal; onEntry?: (entry: FileEntry) => void } = {
    remaining: MAX_SCAN_ENTRIES,
    signal: AbortSignal.timeout(MAX_SCAN_DURATION_MS),
  },
): Promise<FileEntry[]> {
  budget.signal.throwIfAborted()
  if (depth > maxDepth) throw new Error("File discovery exceeded its directory depth limit")

  const entries: FileEntry[] = []

  const currentInfo = await lstat(currentPath, { bigint: true })
  budget.signal.throwIfAborted()
  if (currentInfo.isSymbolicLink() || !currentInfo.isDirectory())
    throw new Error("File discovery root changed during scanning")
  const realRoot = await realpath(rootPath)
  const realCurrent = await realpath(currentPath)
  const relativeCurrent = relative(realRoot, realCurrent)
  if (
    relativeCurrent === ".." ||
    relativeCurrent.startsWith(`..${sep}`) ||
    isAbsolute(relativeCurrent)
  ) {
    throw new Error("File discovery escaped its registered root")
  }
  budget.signal.throwIfAborted()
  const dirEntries = await opendir(currentPath)

  for await (const entry of dirEntries) {
    budget.signal.throwIfAborted()
    const liveDirectory = await lstat(currentPath, { bigint: true })
    if (
      liveDirectory.isSymbolicLink() ||
      liveDirectory.dev !== currentInfo.dev ||
      liveDirectory.ino !== currentInfo.ino ||
      (await realpath(currentPath)) !== realCurrent
    )
      throw new Error("File discovery directory changed during scanning")
    budget.signal.throwIfAborted()
    if (--budget.remaining < 0) throw new Error("File discovery exceeded its entry limit")
    const fullPath = join(currentPath, entry.name)
    const relativePath = relative(rootPath, fullPath)

    if (entry.isDirectory()) {
      if (ignoredDirectory(entry.name)) continue

      entries.push({ path: relativePath, type: "folder" })
      budget.onEntry?.(entries[entries.length - 1])

      const subEntries = await scanDirectory(rootPath, fullPath, depth + 1, maxDepth, budget)
      entries.push(...subEntries)
    } else if (entry.isFile()) {
      if (ignoredFile(entry.name)) continue

      entries.push({ path: relativePath, type: "file" })
      budget.onEntry?.(entries[entries.length - 1])
    }
  }
  if ((await realpath(currentPath)) !== realCurrent)
    throw new Error("File discovery root changed during scanning")
  budget.signal.throwIfAborted()

  return entries
}

async function getEntryList(
  projectPath: string,
  signal?: AbortSignal,
  onPartial?: (entries: FileEntry[]) => void,
  onHints?: (entries: FileEntry[]) => Promise<void>,
): Promise<FileEntry[]> {
  signal?.throwIfAborted()
  const cached = fileListCache.get(projectPath)
  const now = Date.now()

  if (cached && now - cached.timestamp < CACHE_TTL) {
    return cached.entries
  }

  let flight = pendingScans.get(projectPath)
  if (!flight) {
    if (pendingScans.size >= MAX_CACHE_ENTRIES)
      throw new Error("Too many file discovery scans are active")
    const controller = new AbortController()
    const created: FileScanFlight = {
      controller,
      users: 0,
      promise: Promise.resolve([] as FileEntry[]),
      partial: [] as FileEntry[],
      listeners: new Set<(entries: FileEntry[]) => void>(),
    }
    let lastProgressAt = 0
    pendingScans.set(projectPath, created)
    created.promise = scanDirectory(projectPath, projectPath, 0, 15, {
      remaining: MAX_SCAN_ENTRIES,
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(MAX_SCAN_DURATION_MS)]),
      onEntry: (entry) => {
        created.partial.push(entry)
        if (Date.now() - lastProgressAt >= 100) {
          lastProgressAt = Date.now()
          for (const listener of created.listeners) listener(created.partial)
        }
      },
    })
      .then((entries) => {
        if (pendingScans.get(projectPath) !== created || controller.signal.aborted) return entries

        if (fileListCache.size >= MAX_CACHE_ENTRIES) {
          let oldest: string | null = null
          let oldestTime = Infinity
          for (const [key, val] of fileListCache) {
            if (val.timestamp < oldestTime) {
              oldestTime = val.timestamp
              oldest = key
            }
          }
          if (oldest) fileListCache.delete(oldest)
        }

        fileListCache.set(projectPath, { entries, timestamp: Date.now() })
        return entries
      })
      .finally(() => {
        if (pendingScans.get(projectPath) === created) pendingScans.delete(projectPath)
        created.controller.abort()
      })
    flight = created
  }
  flight.users += 1
  let onAbort: (() => void) | undefined
  try {
    if (onPartial) {
      flight.listeners.add(onPartial)
      if (flight.partial.length) onPartial(flight.partial)
    }
    if (onHints) {
      flight.hints ??= ripgrepFileHints(projectPath, IGNORED_DIRS, flight.controller.signal)
        .then((paths) => paths.map(hintEntry).filter((entry): entry is FileEntry => entry !== null))
        .catch(() => [])
      const { controller } = flight
      void flight.hints
        .then(async (entries) => {
          if (!controller.signal.aborted && !signal?.aborted) await onHints(entries)
        })
        .catch(() => {})
    }
    return await new Promise<FileEntry[]>((resolve, reject) => {
      onAbort = () => reject(signal?.reason ?? new Error("File discovery cancelled"))
      signal?.addEventListener("abort", onAbort, { once: true })
      flight.promise.then(resolve, reject)
      if (signal?.aborted) onAbort()
    })
  } finally {
    if (onAbort) signal?.removeEventListener("abort", onAbort)
    if (onPartial) flight.listeners.delete(onPartial)
    flight.users -= 1
    if (flight.users === 0 && pendingScans.get(projectPath) === flight) {
      pendingScans.delete(projectPath)
      flight.controller.abort()
    }
  }
}

function filterEntries(
  entries: FileEntry[],
  query: string,
  limit: number,
  typeFilter?: "file" | "folder",
): WorkspaceFileResult[] {
  const queryLower = query.toLowerCase()

  let filtered = [...entries]
  if (typeFilter) {
    filtered = filtered.filter((entry) => entry.type === typeFilter)
  }
  if (query) {
    filtered = filtered.filter((entry) => {
      const name = basename(entry.path).toLowerCase()
      const pathLower = entry.path.toLowerCase()
      return name.includes(queryLower) || pathLower.includes(queryLower)
    })
  }

  filtered.sort((a, b) => {
    const aName = basename(a.path).toLowerCase()
    const bName = basename(b.path).toLowerCase()

    if (query) {
      const aExact = aName === queryLower
      const bExact = bName === queryLower
      if (aExact && !bExact) return -1
      if (!aExact && bExact) return 1

      const aStarts = aName.startsWith(queryLower)
      const bStarts = bName.startsWith(queryLower)
      if (aStarts && !bStarts) return -1
      if (!aStarts && bStarts) return 1

      if (aStarts && bStarts) {
        if (aName.length !== bName.length) {
          return aName.length - bName.length
        }
      }

      const aContains = aName.includes(queryLower)
      const bContains = bName.includes(queryLower)
      if (aContains && !bContains) return -1
      if (!aContains && bContains) return 1
    }

    return aName.localeCompare(bName)
  })

  const limited = filtered.slice(0, Math.min(limit, 5000))

  return limited.map((entry) => ({
    id: `${entry.type}:local:${entry.path}`,
    label: basename(entry.path),
    path: entry.path,
    repository: "local",
    type: entry.type,
  }))
}

let activeSearchStreams = 0

export const filesRouter = router({
  searchStream: betaProcedure("streamedFileSearch")
    .input(
      z.object({
        requestId: z.string().uuid(),
        projectPath: z.string().min(1),
        query: z.string().max(512).default(""),
        limit: z.number().int().min(1).max(500).default(50),
        typeFilter: z.enum(["file", "folder"]).optional(),
      }),
    )
    .subscription(({ input }) =>
      observable<WorkspaceFileSearchEvent>((emit) => {
        const identity = { requestId: input.requestId, provider: "filesystem" as const }
        if (activeSearchStreams >= 20) {
          emit.next({
            ...identity,
            status: "error",
            code: "failed",
            message: "Too many file searches are active. Retry after closing another search.",
          })
          emit.complete()
          return
        }
        activeSearchStreams += 1
        const controller = new AbortController()
        let disposed = false
        const dispose = () => {
          if (disposed) return
          disposed = true
          activeSearchStreams -= 1
          controller.abort()
        }
        const searchResult = (entries: FileEntry[], status: "partial" | "complete") => {
          assertRegisteredWorktree(input.projectPath)
          return {
            ...identity,
            status,
            results: filterEntries(entries, input.query, input.limit, input.typeFilter),
          }
        }
        let walked: FileEntry[] = []
        let hints: FileEntry[] = []
        const publishPartial = (entries: FileEntry[]) => {
          if (disposed) return
          walked = entries
          try {
            const known = new Set(entries.map((entry) => entry.path))
            const combined = [...entries, ...hints.filter((entry) => !known.has(entry.path))]
            emit.next(searchResult(combined, "partial"))
          } catch (error) {
            controller.abort(error)
          }
        }
        const publishHints = async (
          entries: FileEntry[],
          root: ReturnType<typeof assertRegisteredWorktree>,
        ) => {
          const candidates = filterEntries(entries, input.query, Math.min(input.limit, 10), "file")
          const verified: FileEntry[] = []
          for (const { path } of candidates) {
            if (disposed || controller.signal.aborted) return
            const regular = await actOnPathInsideRoot(root.canonicalPath, path, async (target) =>
              (await lstat(target)).isFile(),
            ).catch(() => false)
            if (regular) verified.push({ path, type: "file" })
          }
          if (!verified.length || disposed || controller.signal.aborted) return
          const current = assertRegisteredWorktree(input.projectPath)
          if (
            current.canonicalPath !== root.canonicalPath ||
            current.deviceId !== root.deviceId ||
            current.inodeId !== root.inodeId
          )
            return
          hints = verified
          publishPartial(walked)
        }
        const search = async () => {
          let terminalEvent: WorkspaceFileSearchEvent
          try {
            const root = assertRegisteredWorktree(input.projectPath)
            const entries = await getEntryList(
              root.canonicalPath,
              controller.signal,
              publishPartial,
              input.typeFilter === "file" ? (entries) => publishHints(entries, root) : undefined,
            )
            controller.signal.throwIfAborted()
            terminalEvent = searchResult(entries, "complete")
          } catch (error) {
            const cancelled = error instanceof Error && error.name === "AbortError"
            terminalEvent = {
              ...identity,
              status: "error",
              code: cancelled ? "cancelled" : "failed",
              message: cancelled
                ? "File discovery was cancelled. Retry to start a fresh search."
                : "File discovery failed. Check that the folder is readable and connected, then retry.",
            }
          }
          if (disposed) return
          try {
            emit.next(terminalEvent)
          } finally {
            try {
              if (!disposed) emit.complete()
            } finally {
              dispose()
            }
          }
        }
        search().catch(() => console.warn("[files] File discovery subscriber failed"))
        return dispose
      }),
    ),
  search: publicProcedure
    .input(
      z.object({
        projectPath: z.string(),
        query: z.string().default(""),
        limit: z.number().min(1).max(5000).default(50),
        typeFilter: z.enum(["file", "folder"]).optional(),
      }),
    )
    .query(async ({ input, signal }) => {
      const { projectPath, query, limit, typeFilter } = input

      if (!projectPath) {
        return []
      }

      try {
        const registeredRoot = assertRegisteredWorktree(projectPath)

        const entries = await getEntryList(registeredRoot.canonicalPath, signal)
        assertRegisteredWorktree(projectPath)

        return filterEntries(entries, query, limit, typeFilter)
      } catch (error) {
        if (!signal?.aborted) console.error(`[files] Error searching files:`, error)
        throw error
      }
    }),

  clearCache: publicProcedure.input(z.object({ projectPath: z.string() })).mutation(({ input }) => {
    const registeredRoot = assertRegisteredWorktree(input.projectPath)
    fileListCache.delete(registeredRoot.canonicalPath)
    pendingScans.get(registeredRoot.canonicalPath)?.controller.abort()
    pendingScans.delete(registeredRoot.canonicalPath)
    return { success: true }
  }),

  readFile: publicProcedure.input(fileTargetInput).query(async ({ input }) => {
    try {
      const target = resolveDurableFileTarget(input)
      const content = await readFileInsideRoot(target.rootPath, target.relativePath, {
        maxBytes: 2 * 1024 * 1024,
      })
      target.verifyAfterRead()
      const decoded = decodeTextPreview(content)
      if (!decoded.ok)
        throw new Error(
          decoded.reason === "binary" ? "Cannot display binary file" : "File is not valid UTF-8",
        )
      return decoded.content
    } catch (error) {
      if (error instanceof RootedReadTooLargeError)
        throw new Error("Plan exceeds the 2 MiB preview limit.")
      console.error("[files] Error reading rooted file:", error)
      throw new Error(
        `Failed to read file: ${error instanceof Error ? error.message : "Unknown error"}`,
      )
    }
  }),

  readTextFile: publicProcedure.input(fileTargetInput).query(async ({ input }) => {
    const MAX_SIZE = 2 * 1024 * 1024

    try {
      const target = resolveDurableFileTarget(input)
      const buffer = await readFileInsideRoot(target.rootPath, target.relativePath, {
        maxBytes: MAX_SIZE,
      })
      target.verifyAfterRead()
      if (buffer.byteLength > MAX_SIZE) {
        return { ok: false as const, reason: "too-large" as const, byteLength: buffer.byteLength }
      }

      return decodeTextPreview(buffer)
    } catch (error) {
      if (error instanceof RootedReadTooLargeError) {
        return { ok: false as const, reason: "too-large" as const, byteLength: error.byteLength }
      }
      const msg = error instanceof Error ? error.message : "Unknown error"
      if (msg.includes("ENOENT") || msg.includes("no such file")) {
        return { ok: false as const, reason: "not-found" as const, byteLength: 0 }
      }
      throw new Error(`Failed to read file: ${msg}`)
    }
  }),

  revealFileInFolder: publicProcedure
    .input(rootedFileInput.strict())
    .mutation(async ({ input, ctx }) => {
      const window = ctx.getWindow()
      if (!window || window.isDestroyed())
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "An active desktop window is required.",
        })
      try {
        const root = assertRegisteredWorktree(input.rootPath)
        await actOnPathInsideRoot(
          root.canonicalPath,
          input.relativePath,
          async (filePath) => {
            const current = assertRegisteredWorktree(input.rootPath)
            if (
              ctx.getWindow() !== window ||
              window.isDestroyed() ||
              current.canonicalPath !== root.canonicalPath ||
              current.deviceId !== root.deviceId ||
              current.inodeId !== root.inodeId
            )
              throw new Error("Preview scope changed")
            shell.showItemInFolder(filePath)
          },
          {
            beforeCommit: async (filePath) => {
              const info = await lstat(filePath)
              if (info.isSymbolicLink() || !info.isFile())
                throw new Error("A regular file is required")
            },
          },
        )
        return { success: true }
      } catch {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Couldn’t show this file in its folder.",
        })
      }
    }),

  readFileBytePreview: publicProcedure.input(rootedFileInput).query(async ({ input }) => {
    try {
      const target = resolveDurableFileTarget(input)
      const { bytes, truncated } = await readFilePrefixInsideRoot(
        target.rootPath,
        target.relativePath,
      )
      target.verifyAfterRead()
      return { hex: bytes.toString("hex"), truncated }
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
        throw new TRPCError({ code: "NOT_FOUND", message: "File not found." })
      }
      throw error
    }
  }),

  readPdfPreview: publicProcedure
    .input(fileTargetInput)
    .query(({ input }) => readRootedPdf(input, pdfPreviewLimits.bytes)),

  readPdfCopy: publicProcedure
    .input(fileTargetInput)
    .query(({ input }) => readRootedPdf(input, pdfCopyByteLimit)),

  readBinaryFile: publicProcedure.input(fileTargetInput).query(async ({ input }) => {
    const MAX_SIZE = 20 * 1024 * 1024

    try {
      const target = resolveDurableFileTarget(input)
      const buffer = await readFileInsideRoot(target.rootPath, target.relativePath, {
        maxBytes: MAX_SIZE,
      })
      target.verifyAfterRead()
      if (buffer.byteLength > MAX_SIZE) {
        return { ok: false as const, reason: "too-large" as const, byteLength: buffer.byteLength }
      }
      const ext = extname(target.relativePath).toLowerCase()

      const mimeMap: Record<string, string> = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".gif": "image/gif",
        ".svg": "image/svg+xml",
        ".webp": "image/webp",
        ".ico": "image/x-icon",
        ".bmp": "image/bmp",
      }
      const mimeType = mimeMap[ext] || "application/octet-stream"
      if (["image/png", "image/jpeg", "image/gif", "image/webp"].includes(mimeType)) {
        const reason = await rasterPreviewFailure(buffer, mimeType)
        target.verifyAfterRead()
        if (reason) return { ok: false as const, reason, byteLength: buffer.byteLength }
      }

      return {
        ok: true as const,
        data: buffer.toString("base64"),
        mimeType,
        byteLength: buffer.byteLength,
      }
    } catch (error) {
      if (error instanceof RootedReadTooLargeError) {
        return { ok: false as const, reason: "too-large" as const, byteLength: error.byteLength }
      }
      const msg = error instanceof Error ? error.message : "Unknown error"
      if (msg.includes("ENOENT") || msg.includes("no such file")) {
        return { ok: false as const, reason: "not-found" as const, byteLength: 0 }
      }
      throw new Error(`Failed to read binary file: ${msg}`)
    }
  }),

  watchChanges: publicProcedure
    .input(z.object({ projectPath: z.string() }))
    .subscription(({ input }) => {
      const registeredRoot = assertRegisteredWorktree(input.projectPath)
      return observable<{ filename: string; eventType: string }>((emit) => {
        const watcher = watchFiles(registeredRoot.canonicalPath, {
          followSymlinks: false,
          ignoreInitial: true,
        })
        let closed = false
        const warnCloseFailure = () => console.warn("[files] Could not close file watcher")
        const closeWatcher = () => {
          if (closed) return
          closed = true
          try {
            watcher.close().catch(warnCloseFailure)
          } catch {
            warnCloseFailure()
          }
        }
        watcher.on("all", (eventType, changedPath) => {
          if (closed) return
          try {
            assertRegisteredWorktree(input.projectPath)
            const filename = relative(registeredRoot.canonicalPath, changedPath)
            if (
              filename &&
              filename !== ".." &&
              !filename.startsWith(`..${sep}`) &&
              !isAbsolute(filename)
            ) {
              emit.next({ filename, eventType })
            }
          } catch (error) {
            closeWatcher()
            emit.error(error instanceof Error ? error : new Error("Registered root changed"))
          }
        })
        watcher.on("error", (error) => {
          if (closed) return
          try {
            emit.error(error)
          } finally {
            closeWatcher()
          }
        })

        return closeWatcher
      })
    }),

  writePastedText: publicProcedure
    .input(
      z.object({
        subChatId: z.string(),
        text: z.string(),
        filename: z.string().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      const { subChatId, text, filename } = input

      const subChat = getDatabase()
        .select({ id: subChats.id })
        .from(subChats)
        .where(eq(subChats.id, subChatId))
        .get()
      if (!subChat) throw new Error("Sub-chat not found")
      validateFileName(subChat.id)

      const userDataRoot = app.getPath("userData")

      const finalFilename = filename || `pasted_${Date.now()}.txt`

      validateFileName(finalFilename)

      const { targetPath: filePath } = await writeFileInsideRoot(
        userDataRoot,
        join("claude-sessions", subChat.id, "pasted", finalFilename),
        { data: text },
        { overwrite: true },
      )

      console.log(`[files] Wrote pasted text to ${filePath} (${text.length} bytes)`)

      return {
        filePath,
        filename: finalFilename,
        size: text.length,
      }
    }),

  renameFile: publicProcedure
    .input(
      z.object({
        worktreePath: z.string(),
        relativePath: z.string(),
        newName: z.string().min(1),
      }),
    )
    .mutation(async ({ input }) => {
      assertRegisteredWorktree(input.worktreePath)
      const { newPath } = await renamePathInsideRoot(
        input.worktreePath,
        input.relativePath,
        input.newName,
      )
      return { success: true, newPath }
    }),

  deleteFile: publicProcedure
    .input(
      z.object({
        worktreePath: z.string(),
        relativePath: z.string(),
      }),
    )
    .mutation(async ({ input }) => {
      assertRegisteredWorktree(input.worktreePath)
      await actOnPathInsideRoot(input.worktreePath, input.relativePath, (targetPath) =>
        shell.trashItem(targetPath),
      )
      return { success: true }
    }),
})

async function readRootedPdf(input: z.infer<typeof fileTargetInput>, maxBytes: number) {
  try {
    const target = resolveDurableFileTarget(input)
    if (extname(target.relativePath).toLowerCase() !== ".pdf")
      return { ok: false as const, reason: "invalid" as const }
    const buffer = await readFileInsideRoot(target.rootPath, target.relativePath, {
      maxBytes,
    })
    target.verifyAfterRead()
    if (!buffer.subarray(0, 5).equals(Buffer.from("%PDF-")))
      return { ok: false as const, reason: "invalid" as const }
    return { ok: true as const, data: buffer.toString("base64"), byteLength: buffer.byteLength }
  } catch (error) {
    if (error instanceof RootedReadTooLargeError)
      return { ok: false as const, reason: "too-large" as const, byteLength: error.byteLength }
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT")
      return { ok: false as const, reason: "not-found" as const }
    throw error
  }
}

function resolveDurableFileTarget(input: z.infer<typeof fileTargetInput>): {
  rootPath: string
  relativePath: string
  verifyAfterRead: () => void
} {
  if ("rootPath" in input) {
    const registration = assertRegisteredWorktree(input.rootPath)
    return {
      rootPath: registration.canonicalPath,
      relativePath: input.relativePath,
      verifyAfterRead: () => {
        assertRegisteredWorktree(input.rootPath)
      },
    }
  }

  const subChat = getDatabase()
    .select({ id: subChats.id, chatId: subChats.chatId })
    .from(subChats)
    .where(eq(subChats.id, input.subChatId))
    .get()
  if (!subChat) throw new Error("Sub-chat not found")
  validateFileName(subChat.id)
  validateFileName(subChat.chatId)
  if (!isAbsolute(input.filePath)) throw new Error("Sub-chat file path must be absolute")

  const lexicalUserDataRoot = resolve(app.getPath("userData"))
  const userDataRoot = realpathSync(lexicalUserDataRoot)
  const absoluteTarget = resolve(input.filePath)
  const userDataRoots = [...new Set([lexicalUserDataRoot, userDataRoot])]
  const matchedUserDataRoot = userDataRoots.find((candidateRoot) =>
    [subChat.id, subChat.chatId].some((ownerId) => {
      const candidateRelative = relative(
        join(candidateRoot, "claude-sessions", ownerId),
        absoluteTarget,
      )
      return (
        candidateRelative !== ".." &&
        !candidateRelative.startsWith(`..${sep}`) &&
        !isAbsolute(candidateRelative)
      )
    }),
  )
  if (!matchedUserDataRoot) throw new Error("File is outside the durable sub-chat namespace")

  const relativePath = relative(matchedUserDataRoot, absoluteTarget)
  return {
    rootPath: userDataRoot,
    relativePath,
    verifyAfterRead: () => {
      const durable = getDatabase()
        .select({ id: subChats.id })
        .from(subChats)
        .where(eq(subChats.id, input.subChatId))
        .get()
      if (!durable) throw new Error("Sub-chat registration changed during read")
    },
  }
}
