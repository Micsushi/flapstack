import { observable } from "@trpc/server/observable"
import { z } from "zod"
import type { WorkspaceInventory } from "../../../../shared/workspace-inventory"
import { acquireConfiguredAppDatabaseOperation } from "../../db/access"
import { scanWorkspaceInventory } from "../../workspace-inventory/service"
import { publicProcedure, router } from "../index"
import { readInventoryPeerHosts } from "./mobile-client"

type ScanEvent = { result: WorkspaceInventory } | { error: string }
let activeScans = 0

export const workspaceInventoryRouter = router({
  scan: publicProcedure
    .input(z.object({ projectId: z.string().min(1).max(200) }).strict())
    .subscription(({ input }) =>
      observable<ScanEvent>((emit) => {
        if (activeScans >= 4) {
          emit.next({ error: "Too many workspace scans are running. Try again shortly." })
          emit.complete()
          return
        }
        activeScans++
        const controller = new AbortController()
        async function scan() {
          let release: (() => void) | undefined
          try {
            release = acquireConfiguredAppDatabaseOperation()
            const result = await scanWorkspaceInventory(
              input.projectId,
              controller.signal,
              readInventoryPeerHosts,
            )
            if (!controller.signal.aborted) emit.next({ result })
          } catch {
            if (!controller.signal.aborted)
              emit.next({ error: "Could not read this workspace inventory. Refresh to try again." })
          } finally {
            release?.()
            activeScans--
            if (!controller.signal.aborted) emit.complete()
          }
        }
        void scan().catch(() => controller.abort())
        return () => controller.abort()
      }),
    ),
})
