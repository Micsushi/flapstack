import type { BrowserWindow } from "electron"
import { TRPCError } from "@trpc/server"
import { CHAT_WORKBENCH_MAX_TERMINALS } from "../../../shared/chat-workbench"

export type ViewAddress = { paneId: string; viewId: string }
export type ViewBinding = ViewAddress & {
  scopeKey: string
  workspaceId: string
  placement: "terminal" | "workbench"
  existingOnly: boolean
}

type Lease = ViewBinding & {
  closeListeners: Set<() => void>
  ready: boolean
  attaching: boolean
  replayEnabled: boolean
  owner: BrowserWindow
}

export class TerminalViewAdmission {
  private readonly leases = new Map<string, Lease>()
  private readonly watched = new WeakSet<BrowserWindow>()

  private forget(lease: Lease) {
    this.leases.delete(lease.paneId)
    for (const close of lease.closeListeners) close()
    lease.closeListeners.clear()
  }

  reserve(owner: BrowserWindow | null, binding: ViewBinding) {
    if (!owner || owner.isDestroyed()) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "A desktop window is required.",
      })
    }
    if (this.leases.has(binding.paneId)) {
      throw new TRPCError({
        code: "CONFLICT",
        message: "This terminal already has an active view.",
      })
    }
    if (
      binding.placement === "workbench" &&
      [...this.leases.values()].filter(
        (lease) => lease.owner === owner && lease.placement === "workbench",
      ).length >= CHAT_WORKBENCH_MAX_TERMINALS
    ) {
      throw new TRPCError({
        code: "CONFLICT",
        message: "The workbench terminal view limit is reached.",
      })
    }
    if (!this.watched.has(owner)) {
      this.watched.add(owner)
      const revoke = () => {
        for (const lease of this.leases.values()) if (lease.owner === owner) this.forget(lease)
      }
      owner.once("closed", revoke)
      owner.webContents.on("render-process-gone", revoke)
      owner.webContents.on("did-frame-navigate", (_event, _url, _code, _status, mainFrame) => {
        if (mainFrame) revoke()
      })
      owner.webContents.on("did-start-navigation", (_event, _url, inPlace, mainFrame) => {
        if (mainFrame && !inPlace) revoke()
      })
    }
    this.leases.set(binding.paneId, {
      ...binding,
      owner,
      ready: false,
      attaching: false,
      replayEnabled: false,
      closeListeners: new Set(),
    })
  }

  require(owner: BrowserWindow | null, input: ViewAddress) {
    const lease = this.leases.get(input.paneId)
    if (!owner || owner.isDestroyed() || lease?.owner !== owner || lease.viewId !== input.viewId) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "The terminal view is no longer active.",
      })
    }
    return lease
  }

  current(lease: Lease) {
    return this.leases.get(lease.paneId) === lease && !lease.owner.isDestroyed()
  }

  requireReady(owner: BrowserWindow | null, input: ViewAddress) {
    const lease = this.require(owner, input)
    if (!lease.ready)
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "No live terminal is attached.",
      })
    return lease
  }

  release(owner: BrowserWindow | null, input: ViewAddress) {
    const lease = this.leases.get(input.paneId)
    if (!lease || lease.owner !== owner || lease.viewId !== input.viewId) return null
    this.forget(lease)
    return lease
  }
}
