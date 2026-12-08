import fs from "node:fs/promises"
import path from "node:path"
import { z } from "zod"
import { router, publicProcedure, type Context } from "../index"
import { observable } from "@trpc/server/observable"
import { terminalManager } from "../../terminal/manager"
import { createTerminalOutputBatcher } from "../../terminal/output-batcher"
import type { TerminalEvent } from "../../terminal/types"
import { TerminalViewAdmission, type ViewAddress } from "../../terminal/view-admission"
import { TRPCError } from "@trpc/server"
import { app } from "electron"
import { isAppShutdownStarted } from "../../app-shutdown"
import { assertRegisteredWorktree } from "../../git/security/path-validation"
import { resolveInsideRoot } from "../../path-safety"
import { isBetaFeatureEnabled } from "../../beta-features/settings"
import {
  MAX_TERMINAL_COLS,
  MAX_TERMINAL_ROWS,
  type TerminalReplayEvent,
} from "../../../../shared/terminal-replay"

const views = new TerminalViewAdmission()
const viewAddress = z.object({
  paneId: z.string().min(1).max(4096),
  viewId: z.string().uuid(),
})

function assertTerminalActionsAvailable(): void {
  if (isAppShutdownStarted(app)) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "Flapstack is shutting down.",
    })
  }
}

function liveView(ctx: Context, input: ViewAddress) {
  const lease = views.requireReady(ctx.getWindow(), input)
  if (!terminalManager.terminalViewMatches(lease.paneId, lease.scopeKey, lease.workspaceId)) {
    throw new TRPCError({
      code: "PRECONDITION_FAILED",
      message: "The terminal session changed.",
    })
  }
  return lease
}

export const terminalRouter = router({
  reserveView: publicProcedure
    .input(
      viewAddress
        .extend({
          scopeKey: z.string().max(4096),
          workspaceId: z.string().max(200),
          placement: z.enum(["terminal", "workbench"]),
          existingOnly: z.boolean(),
        })
        .strict(),
    )
    .mutation(({ ctx, input }) => {
      assertTerminalActionsAvailable()
      if (terminalManager.terminalViewConflicts(input.paneId, input.scopeKey, input.workspaceId)) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Terminal belongs to a different workspace.",
        })
      }
      views.reserve(ctx.getWindow(), input)
    }),

  createOrAttach: publicProcedure
    .input(
      viewAddress.extend({
        tabId: z.string().optional(),
        cols: z.number().int().positive().max(MAX_TERMINAL_COLS).optional(),
        rows: z.number().int().positive().max(MAX_TERMINAL_ROWS).optional(),
        cwd: z.string().optional(),
        initialCommands: z.array(z.string()).optional(),
        restart: z.boolean().optional(),
        attachOnly: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      assertTerminalActionsAvailable()
      const lease = views.require(ctx.getWindow(), input)
      if (lease.attaching)
        throw new TRPCError({
          code: "CONFLICT",
          message: "A terminal attach is pending.",
        })
      if (
        lease.existingOnly &&
        (!input.attachOnly || input.restart || input.initialCommands?.length)
      ) {
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "This view can attach only to an existing terminal.",
        })
      }
      lease.attaching = true
      lease.ready = false
      try {
        const result = await terminalManager.createOrAttach(
          {
            ...input,
            scopeKey: lease.scopeKey,
            workspaceId: lease.workspaceId,
          },
          isBetaFeatureEnabled("terminalRecovery"),
        )
        if (!views.current(lease)) {
          throw new TRPCError({
            code: "PRECONDITION_FAILED",
            message: "The terminal view was closed.",
          })
        }
        assertTerminalActionsAvailable()
        lease.ready = !result.unavailable && !result.recoveredOutput
        lease.replayEnabled = !!result.replayEnabled
        return {
          paneId: input.paneId,
          isNew: result.isNew,
          serializedState: result.serializedState,
          replayEnabled: result.replayEnabled ?? false,
          recoveredOutput: result.recoveredOutput,
          unavailable: result.unavailable,
        }
      } catch (err) {
        if (err instanceof TRPCError) throw err
        console.error("[TerminalRouter] createOrAttach error:", err)
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: err instanceof Error ? err.message : "Failed to create terminal",
        })
      } finally {
        lease.attaching = false
      }
    }),

  write: publicProcedure
    .input(
      viewAddress.extend({
        data: z.string(),
      }),
    )
    .mutation(({ ctx, input }) => {
      assertTerminalActionsAvailable()
      liveView(ctx, input)
      terminalManager.write(input)
    }),

  resize: publicProcedure
    .input(
      viewAddress.extend({
        cols: z.number().int().positive().max(MAX_TERMINAL_COLS),
        rows: z.number().int().positive().max(MAX_TERMINAL_ROWS),
      }),
    )
    .mutation(({ ctx, input }) => {
      assertTerminalActionsAvailable()
      liveView(ctx, input)
      terminalManager.resize(input)
    }),

  signal: publicProcedure
    .input(
      viewAddress.extend({
        signal: z.string().optional(),
      }),
    )
    .mutation(({ ctx, input }) => {
      assertTerminalActionsAvailable()
      liveView(ctx, input)
      terminalManager.signal(input)
    }),

  kill: publicProcedure
    .input(
      z.object({
        paneId: z.string().min(1),
      }),
    )
    .mutation(async ({ input }) => {
      assertTerminalActionsAvailable()
      await terminalManager.kill(input)
    }),

  detach: publicProcedure
    .input(viewAddress.extend({ serializedState: z.string().optional() }))
    .mutation(({ ctx, input }) => {
      const lease = views.release(ctx.getWindow(), input)
      if (
        lease?.ready &&
        terminalManager.terminalViewMatches(lease.paneId, lease.scopeKey, lease.workspaceId)
      ) {
        terminalManager.detach(input)
      }
    }),

  clearScrollback: publicProcedure.input(viewAddress).mutation(({ ctx, input }) => {
    assertTerminalActionsAvailable()
    const lease = liveView(ctx, input)
    terminalManager.clearScrollback({
      paneId: lease.paneId,
      scopeKey: lease.scopeKey,
    })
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
    .input(viewAddress.extend({ view: z.number().int().nonnegative() }))
    .subscription(({ ctx, input }) => {
      const lease = liveView(ctx, input)
      return observable<TerminalReplayEvent & { viewId: string }>((emit) => {
        const complete = () => emit.complete()
        lease.closeListeners.add(complete)
        const dispose = terminalManager.subscribeReplay(input.paneId, {
          next: (event) => {
            if (
              views.current(lease) &&
              terminalManager.terminalViewMatches(lease.paneId, lease.scopeKey, lease.workspaceId)
            )
              emit.next({ ...event, viewId: lease.viewId })
          },
          error: (error) => emit.error(error),
          complete,
        })
        return () => {
          lease.closeListeners.delete(complete)
          dispose()
        }
      })
    }),

  acknowledgeReplay: publicProcedure
    .input(
      viewAddress.extend({
        subscriptionId: z.string().uuid(),
        deliveryId: z.number().int().positive(),
      }),
    )
    .mutation(({ ctx, input }) => {
      liveView(ctx, input)
      terminalManager.acknowledgeReplay(input.paneId, input.subscriptionId, input.deliveryId)
    }),

  stream: publicProcedure.input(viewAddress).subscription(({ ctx, input }) => {
    const lease = views.require(ctx.getWindow(), input)
    const { paneId } = input
    return observable<(TerminalEvent | { type: "ready" }) & { viewId: string }>((emit) => {
      const complete = () => emit.complete()
      const batcher = createTerminalOutputBatcher((data) => {
        if (views.current(lease) && !lease.replayEnabled)
          emit.next({ type: "data", data, viewId: lease.viewId })
      })
      const onData = (data: string, scopeKey: string, workspaceId: string) => {
        if (
          views.current(lease) &&
          !lease.replayEnabled &&
          scopeKey === lease.scopeKey &&
          (scopeKey.startsWith("path:") || workspaceId === lease.workspaceId)
        )
          batcher.push(data)
      }
      const onExit = (exitCode: number, signal?: number) => {
        if (
          !views.current(lease) ||
          !terminalManager.terminalViewMatches(paneId, lease.scopeKey, lease.workspaceId)
        )
          return
        batcher.flush()
        if (!lease.replayEnabled)
          emit.next({ type: "exit", exitCode, signal, viewId: lease.viewId })
      }
      lease.closeListeners.add(complete)
      terminalManager.on(`data:${paneId}`, onData)
      terminalManager.on(`exit:${paneId}`, onExit)
      emit.next({ type: "ready", viewId: lease.viewId })
      return () => {
        lease.closeListeners.delete(complete)
        terminalManager.off(`data:${paneId}`, onData)
        terminalManager.off(`exit:${paneId}`, onExit)
        batcher.dispose()
      }
    })
  }),
})
