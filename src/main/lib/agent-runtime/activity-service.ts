import { BrowserWindow } from "electron"
import type { AgentActivityInvalidation } from "../../../shared/agent-activity"
import { getDatabase } from "../db"
import { createAgentActivityStore, type AgentActivityStore } from "./activity-store"

export function getAgentActivityStore(): AgentActivityStore {
  return createAgentActivityStore(getDatabase(), {
    onInvalidated: broadcastAgentActivityInvalidation,
  })
}

export function broadcastAgentActivityInvalidation(invalidation: AgentActivityInvalidation): void {
  if (typeof BrowserWindow?.getAllWindows !== "function") return
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed()) continue
    try {
      window.webContents.send("agent-activity:invalidated", invalidation)
    } catch {
      // A closing renderer must not fail an already committed activity write.
      continue
    }
  }
}
