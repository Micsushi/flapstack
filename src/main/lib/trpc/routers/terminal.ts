import fs from "node:fs/promises"
import path from "node:path"
import { z } from "zod"
import { router, publicProcedure } from "../index"
import { observable } from "@trpc/server/observable"
import { terminalManager } from "../../terminal/manager"
import { createTerminalOutputBatcher } from "../../terminal/output-batcher"
import type { TerminalEvent } from "../../terminal/types"
import { TRPCError } from "@trpc/server"
import { assertRegisteredWorktree } from "../../git/security/path-validation"
import { resolveInsideRoot } from "../../path-safety"
import { isBetaFeatureEnabled } from "../../beta-features/settings"
import {
  MAX_TERMINAL_COLS,
  MAX_TERMINAL_ROWS,
  type TerminalReplayEvent,
} from "../../../../shared/terminal-replay"

export const terminalRouter = router({
  createOrAttach: publicProcedure
    .input(
      z.object({
        paneId: z.string().min(1),
        tabId: z.string().optional(),
        workspaceId: z.string().optional(),
        scopeKey: z.string().optional(),
        cols: z.number().int().positive().max(MAX_TERMINAL_COLS).optional(),
        rows: z.number().int().positive().max(MAX_TERMINAL_ROWS).optional(),
        cwd: z.string().optional(),
        initialCommands: z.array(z.string()).optional(),
        restart: z.boolean().optional(),
        attachOnly: z.boolean().optional(),
      }),
    )
    .mutation(async ({ input }) => {
      try {
        const result = await terminalManager.createOrAttach(
          input,
          isBetaFeatureEnabled("terminalRecovery"),
        )
        return {
          paneId: input.paneId,
          isNew: result.isNew,
          serializedState: result.serializedState,
          replayEnabled: result.replayEnabled ?? false,
          recoveredOutput: result.recoveredOutput,
          unavailable: result.unavailable,
        }
      } catch (err) {
        console.error("[TerminalRouter] createOrAttach error:", err)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: err instanceof Error ? err.message : "Failed to create terminal",
        })
      }
    }),

  write: publicProcedure
    .input(
      z.object({
        paneId: z.string().min(1),
        data: z.string(),
      }),
    )
    .mutation(({ input }) => {
      terminalManager.write(input)
    }),

  resize: publicProcedure
    .input(
      z.object({
        paneId: z.string().min(1),
        cols: z.number().int().positive().max(MAX_TERMINAL_COLS),
        rows: z.number().int().positive().max(MAX_TERMINAL_ROWS),
      }),
    )
    .mutation(({ input }) => {
      terminalManager.resize(input)
    }),

  signal: publicProcedure
    .input(
      z.object({
        paneId: z.string().min(1),
        signal: z.string().optional(),
      }),
    )
    .mutation(({ input }) => {
      terminalManager.signal(input)
    }),

  kill: publicProcedure
    .input(
      z.object({
        paneId: z.string().min(1),
      }),
    )
    .mutation(async ({ input }) => {
      await terminalManager.kill(input)
    }),

  detach: publicProcedure
    .input(
      z.object({
        paneId: z.string().min(1),
        serializedState: z.string().optional(),
      }),
    )
    .mutation(({ input }) => {
      terminalManager.detach(input)
    }),

  clearScrollback: publicProcedure
    .input(z.object({ paneId: z.string().min(1), scopeKey: z.string().optional() }))
    .mutation(({ input }) => {
      terminalManager.clearScrollback(input)
    }),

  getSession: publicProcedure.input(z.string().min(1)).query(({ input: paneId }) => {
    return terminalManager.getSession(paneId)
  }),

  getActiveSessionCount: publicProcedure
    .input(z.object({ workspaceId: z.string() }))
    .query(({ input }) => {
      return terminalManager.getSessionCountByWorkspaceId(input.workspaceId)
    }),

  listSessionsByScopeKey: publicProcedure
    .input(z.object({ scopeKey: z.string() }))
    .query(({ input }) => {
      return terminalManager.getSessionsByScopeKey(input.scopeKey)
    }),

  getWorkspaceCwd: publicProcedure.input(z.string()).query(({ input }) => {
    return null
  }),

  listDirectory: publicProcedure
    .input(z.object({ rootPath: z.string(), relativePath: z.string().default(".") }))
    .query(async ({ input }) => {
      const registeredRoot = assertRegisteredWorktree(input.rootPath)
      const dirPath = resolveInsideRoot(registeredRoot.canonicalPath, input.relativePath)

      try {
        const info = await fs.lstat(dirPath)
        if (info.isSymbolicLink() || !info.isDirectory()) throw new Error("Unsafe directory")
        const resolvedDirectory = await fs.realpath(dirPath)
        if (
          resolvedDirectory !== registeredRoot.canonicalPath &&
          !resolvedDirectory.startsWith(registeredRoot.canonicalPath + path.sep)
        ) {
          throw new Error("Directory escapes registered root")
        }
        const entries = await fs.readdir(dirPath, { withFileTypes: true })
        assertRegisteredWorktree(input.rootPath)

        const items = entries
          .filter((entry) => !entry.name.startsWith("."))
          .map((entry) => ({
            name: entry.name,
            path: path.join(dirPath, entry.name),
            isDirectory: entry.isDirectory(),
          }))
          .sort((a, b) => {
            if (a.isDirectory && !b.isDirectory) return -1
            if (!a.isDirectory && b.isDirectory) return 1
            return a.name.localeCompare(b.name)
          })

        const parentPath = path.dirname(dirPath)
        const hasParent = parentPath !== dirPath

        return {
          currentPath: dirPath,
          parentPath: hasParent ? parentPath : null,
          items,
        }
      } catch {
        return {
          currentPath: dirPath,
          parentPath: null,
          items: [],
          error: "Unable to read directory",
        }
      }
    }),

  replay: publicProcedure
    .input(z.object({ paneId: z.string().min(1), view: z.number().int().nonnegative() }))
    .subscription(({ input }) =>
      observable<TerminalReplayEvent>((emit) =>
        terminalManager.subscribeReplay(input.paneId, emit),
      ),
    ),

  acknowledgeReplay: publicProcedure
    .input(
      z.object({
        paneId: z.string().min(1),
        subscriptionId: z.string().uuid(),
        deliveryId: z.number().int().positive(),
      }),
    )
    .mutation(({ input }) =>
      terminalManager.acknowledgeReplay(input.paneId, input.subscriptionId, input.deliveryId),
    ),

  stream: publicProcedure.input(z.string().min(1)).subscription(({ input: paneId }) => {
    return observable<TerminalEvent>((emit) => {
      const batcher = createTerminalOutputBatcher((data) => {
        emit.next({ type: "data", data })
      })

      const onData = (data: string) => {
        batcher.push(data)
      }

      let completed = false

      const onExit = (exitCode: number, signal?: number) => {
        batcher.flush()
        completed = true
        emit.next({ type: "exit", exitCode, signal })
        emit.complete()
      }

      terminalManager.on(`data:${paneId}`, onData)
      terminalManager.on(`exit:${paneId}`, onExit)

      return () => {
        terminalManager.off(`data:${paneId}`, onData)
        terminalManager.off(`exit:${paneId}`, onExit)
        if (!completed) batcher.flush()
        batcher.dispose()
      }
    })
  }),
})
