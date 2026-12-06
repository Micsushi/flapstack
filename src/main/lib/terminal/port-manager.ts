import { EventEmitter } from "node:events"
import type { DetectedPort } from "./types"
import { getListeningPortsForPids, getProcessTrees } from "./port-scanner"
import type { TerminalSession } from "./types"

const SCAN_INTERVAL_MS = 2500

const IGNORED_PORTS = new Set([22, 80, 443, 5432, 3306, 6379, 27017])

interface RegisteredSession {
  session: TerminalSession
  workspaceId: string
}

class PortManager extends EventEmitter {
  private ports = new Map<string, DetectedPort>()
  private sessions = new Map<string, RegisteredSession>()
  private scanInterval: ReturnType<typeof setInterval> | null = null
  private pendingHintScans = new Map<string, ReturnType<typeof setTimeout>>()
  private isScanning = false

  registerSession(session: TerminalSession, workspaceId: string): void {
    this.sessions.set(session.paneId, { session, workspaceId })
    this.startPeriodicScan()
  }

  unregisterSession(paneId: string): void {
    this.sessions.delete(paneId)
    this.removePortsForPane(paneId)

    const pendingTimeout = this.pendingHintScans.get(paneId)
    if (pendingTimeout) {
      clearTimeout(pendingTimeout)
      this.pendingHintScans.delete(paneId)
    }

    if (this.sessions.size === 0) {
      this.stopPeriodicScan()
    }
  }

  private startPeriodicScan(): void {
    if (this.scanInterval) return

    this.scanInterval = setInterval(() => {
      this.scanAllSessions().catch((error) => {
        console.error("[PortManager] Scan error:", error)
      })
    }, SCAN_INTERVAL_MS)

    this.scanInterval.unref()
  }

  stopPeriodicScan(): void {
    if (this.scanInterval) {
      clearInterval(this.scanInterval)
      this.scanInterval = null
    }

    for (const timeout of this.pendingHintScans.values()) {
      clearTimeout(timeout)
    }
    this.pendingHintScans.clear()
  }

  private async scanAllSessions(): Promise<void> {
    if (this.isScanning) return
    this.isScanning = true

    try {
      const panePortMap = new Map<string, { workspaceId: string; pids: number[] }>()

      const paneRoots: Array<{ paneId: string; workspaceId: string; rootPid: number }> = []
      for (const [paneId, { session, workspaceId }] of this.sessions) {
        if (!session.isAlive) continue
        const rootPid = session.pty?.pid
        if (typeof rootPid !== "number") continue
        paneRoots.push({ paneId, workspaceId, rootPid })
      }

      if (paneRoots.length > 0) {
        const trees = await getProcessTrees(paneRoots.map((pane) => pane.rootPid))
        for (const { paneId, workspaceId, rootPid } of paneRoots) {
          const pids = trees.get(rootPid)
          if (pids && pids.length > 0) {
            panePortMap.set(paneId, { workspaceId, pids })
          }
        }
      }

      if (panePortMap.size > 0) {
        const allPids = new Set<number>()
        for (const { pids } of panePortMap.values()) {
          for (const pid of pids) allPids.add(pid)
        }

        const allPortInfos = await getListeningPortsForPids(Array.from(allPids))

        for (const [paneId, { workspaceId, pids }] of panePortMap) {
          const panePids = new Set(pids)
          this.updatePortsForPane(
            paneId,
            workspaceId,
            allPortInfos.filter((info) => panePids.has(info.pid)),
          )
        }
      }

      for (const [key, port] of this.ports) {
        if (!this.sessions.has(port.paneId)) {
          this.ports.delete(key)
          this.emit("port:remove", port)
        }
      }
    } finally {
      this.isScanning = false
    }
  }

  private updatePortsForPane(
    paneId: string,
    workspaceId: string,
    portInfos: Array<{
      port: number
      pid: number
      address: string
      processName: string
    }>,
  ): void {
    const now = Date.now()

    const validPortInfos = portInfos.filter((info) => !IGNORED_PORTS.has(info.port))

    const seenKeys = new Set<string>()

    for (const info of validPortInfos) {
      const key = this.makeKey(paneId, info.port)
      seenKeys.add(key)

      const existing = this.ports.get(key)
      if (!existing) {
        const detectedPort: DetectedPort = {
          port: info.port,
          pid: info.pid,
          processName: info.processName,
          paneId,
          workspaceId,
          detectedAt: now,
          address: info.address,
        }
        this.ports.set(key, detectedPort)
        this.emit("port:add", detectedPort)
      } else if (existing.pid !== info.pid || existing.processName !== info.processName) {
        const updatedPort: DetectedPort = {
          ...existing,
          pid: info.pid,
          processName: info.processName,
          address: info.address,
        }
        this.ports.set(key, updatedPort)
        this.emit("port:remove", existing)
        this.emit("port:add", updatedPort)
      }
    }

    for (const [key, port] of this.ports) {
      if (port.paneId === paneId && !seenKeys.has(key)) {
        this.ports.delete(key)
        this.emit("port:remove", port)
      }
    }
  }

  private makeKey(paneId: string, port: number): string {
    return `${paneId}:${port}`
  }

  removePortsForPane(paneId: string): void {
    const portsToRemove: DetectedPort[] = []

    for (const [key, port] of this.ports) {
      if (port.paneId === paneId) {
        portsToRemove.push(port)
        this.ports.delete(key)
      }
    }

    for (const port of portsToRemove) {
      this.emit("port:remove", port)
    }
  }

  getAllPorts(): DetectedPort[] {
    return Array.from(this.ports.values()).sort((a, b) => b.detectedAt - a.detectedAt)
  }

  getPortsByWorkspace(workspaceId: string): DetectedPort[] {
    return this.getAllPorts().filter((p) => p.workspaceId === workspaceId)
  }

  async forceScan(): Promise<void> {
    await this.scanAllSessions()
  }
}

export const portManager = new PortManager()
