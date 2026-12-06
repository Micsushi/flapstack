import { execFile } from "node:child_process"
import { promisify } from "node:util"
import os from "node:os"
import pidtree from "pidtree"

const execFileAsync = promisify(execFile)

export interface PortInfo {
  port: number
  pid: number
  address: string
  processName: string
}

const portCache = new Map<string, { ports: PortInfo[]; timestamp: number }>()
const PORT_CACHE_TTL = 2000

const processNameCache = new Map<number, { name: string; timestamp: number }>()
const PROCESS_NAME_CACHE_TTL = 10000

const MAX_CACHE_ENTRIES = 64

function setCacheEntry<K, V extends { timestamp: number }>(
  cache: Map<K, V>,
  key: K,
  value: V,
  ttl: number,
): void {
  cache.set(key, value)
  if (cache.size <= MAX_CACHE_ENTRIES) return

  const now = Date.now()
  for (const [existingKey, existing] of cache) {
    if (now - existing.timestamp >= ttl) cache.delete(existingKey)
  }

  for (const existingKey of cache.keys()) {
    if (cache.size <= MAX_CACHE_ENTRIES) break
    if (existingKey !== key) cache.delete(existingKey)
  }
}

export async function getProcessTrees(rootPids: number[]): Promise<Map<number, number[]>> {
  const trees = new Map<number, number[]>()
  for (const rootPid of rootPids) trees.set(rootPid, [rootPid])
  if (rootPids.length === 0) return trees

  let processes: Array<{ pid: number; ppid: number }>
  try {
    processes = await pidtree(-1, { advanced: true })
  } catch {
    return trees
  }

  const childrenByParent = new Map<number, number[]>()
  for (const { pid, ppid } of processes) {
    const siblings = childrenByParent.get(ppid)
    if (siblings) siblings.push(pid)
    else childrenByParent.set(ppid, [pid])
  }

  for (const rootPid of trees.keys()) {
    const descendants = trees.get(rootPid)!
    const visited = new Set<number>([rootPid])
    for (let i = 0; i < descendants.length; i++) {
      const children = childrenByParent.get(descendants[i]!)
      if (!children) continue
      for (const child of children) {
        if (visited.has(child)) continue
        visited.add(child)
        descendants.push(child)
      }
    }
  }

  return trees
}

export async function getListeningPortsForPids(pids: number[]): Promise<PortInfo[]> {
  if (pids.length === 0) return []

  const cacheKey = [...pids].sort((a, b) => a - b).join(",")
  const cached = portCache.get(cacheKey)
  if (cached && Date.now() - cached.timestamp < PORT_CACHE_TTL) {
    return cached.ports
  }

  const platform = os.platform()
  let ports: PortInfo[] = []

  if (platform === "darwin") {
    ports = await getListeningPortsLsof(pids)
  } else if (platform === "linux") {
    ports = await getListeningPortsLinux(pids)
  } else if (platform === "win32") {
    ports = await getListeningPortsWindows(pids)
  }

  setCacheEntry(portCache, cacheKey, { ports, timestamp: Date.now() }, PORT_CACHE_TTL)
  return ports
}

export function parseSsListeningPorts(output: string, pids: readonly number[]): PortInfo[] {
  const pidSet = new Set(pids)
  const ports: PortInfo[] = []
  for (const line of output.split(/\r?\n/)) {
    const columns = line.trim().split(/\s+/)
    if (columns.length < 6 || columns[0] !== "LISTEN") continue
    const localAddress = columns[3]!
    const addressMatch = localAddress.match(/^(?:\[([^\]]+)\]|(.+)):(\d+)$/)
    const processMatch = line.match(/users:\(\(\"([^\"]+)\",pid=(\d+),/)
    if (!addressMatch || !processMatch) continue
    const pid = Number.parseInt(processMatch[2]!, 10)
    const port = Number.parseInt(addressMatch[3]!, 10)
    if (!pidSet.has(pid) || port < 1 || port > 65535) continue
    const address = addressMatch[1] || addressMatch[2] || "*"
    ports.push({
      port,
      pid,
      address: address === "*" ? "0.0.0.0" : address,
      processName: processMatch[1]!,
    })
  }
  return ports
}

async function getListeningPortsLinux(pids: number[]): Promise<PortInfo[]> {
  try {
    const { stdout } = await execFileAsync("ss", ["-ltnpH"], {
      maxBuffer: 10 * 1024 * 1024,
      timeout: 5000,
      windowsHide: true,
    })
    const ports = parseSsListeningPorts(stdout, pids)
    if (ports.length > 0) return ports
  } catch {}
  return getListeningPortsLsof(pids)
}

async function getListeningPortsLsof(pids: number[]): Promise<PortInfo[]> {
  try {
    const pidArg = pids.join(",")
    const pidSet = new Set(pids)
    const { stdout: output } = await execFileAsync(
      "sh",
      ["-c", `lsof -p ${pidArg} -iTCP -sTCP:LISTEN -P -n 2>/dev/null || true`],
      { maxBuffer: 10 * 1024 * 1024, timeout: 5000, windowsHide: true },
    )

    if (!output.trim()) return []

    const ports: PortInfo[] = []
    const lines = output.trim().split("\n").slice(1)

    for (const line of lines) {
      if (!line.trim()) continue

      const columns = line.split(/\s+/)
      if (columns.length < 10) continue

      const processName = columns[0]
      const pid = Number.parseInt(columns[1], 10)

      if (!pidSet.has(pid)) continue

      const name = columns[columns.length - 2]

      const match = name.match(/^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/)
      if (match) {
        const address = match[1] || match[2] || "*"
        const port = Number.parseInt(match[3], 10)

        if (port < 1 || port > 65535) continue

        ports.push({
          port,
          pid,
          address: address === "*" ? "0.0.0.0" : address,
          processName,
        })
      }
    }

    return ports
  } catch {
    return []
  }
}

async function getListeningPortsWindows(pids: number[]): Promise<PortInfo[]> {
  try {
    const { stdout: output } = await execFileAsync("netstat", ["-ano"], {
      maxBuffer: 10 * 1024 * 1024,
      timeout: 5000,
      windowsHide: true,
    })

    const pidSet = new Set(pids)
    const ports: PortInfo[] = []
    const processNames = new Map<number, string>()

    const uniquePids = new Set<number>()
    const parsedLines: Array<{
      pid: number
      address: string
      port: number
    }> = []

    for (const line of output.split("\n")) {
      if (!line.includes("LISTENING")) continue

      const columns = line.trim().split(/\s+/)
      if (columns.length < 5) continue

      const pid = Number.parseInt(columns[columns.length - 1], 10)
      if (!pidSet.has(pid)) continue

      const localAddr = columns[1]
      const match = localAddr.match(/^(?:\[([^\]]+)\]|([^:]+)):(\d+)$/)
      if (match) {
        const address = match[1] || match[2] || "0.0.0.0"
        const port = Number.parseInt(match[3], 10)

        if (port < 1 || port > 65535) continue

        uniquePids.add(pid)
        parsedLines.push({ pid, address, port })
      }
    }

    await Promise.all(
      Array.from(uniquePids).map(async (pid) => {
        const name = await getProcessNameWindowsAsync(pid)
        processNames.set(pid, name)
      }),
    )

    for (const { pid, address, port } of parsedLines) {
      ports.push({
        port,
        pid,
        address,
        processName: processNames.get(pid) || "unknown",
      })
    }

    return ports
  } catch {
    return []
  }
}

let wmicUnavailable = false

export function __resetWmicAvailabilityForTests(): void {
  wmicUnavailable = false
}

async function getProcessNameWmic(pid: number): Promise<string | null> {
  if (wmicUnavailable) return null
  try {
    const { stdout: output } = await execFileAsync(
      "wmic",
      ["process", "where", `processid=${pid}`, "get", "name"],
      { timeout: 2000, windowsHide: true },
    )
    const lines = output.trim().split("\n")
    if (lines.length < 2) return null
    return lines[1].trim().replace(/\.exe$/i, "") || null
  } catch {
    wmicUnavailable = true
    return null
  }
}

async function getProcessNameTasklist(pid: number): Promise<string | null> {
  try {
    const { stdout: output } = await execFileAsync(
      "tasklist",
      ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"],
      { timeout: 2000, windowsHide: true },
    )
    const match = output.match(/^"([^"]+)"/m)
    if (!match) return null
    return match[1].replace(/\.exe$/i, "") || null
  } catch {
    return null
  }
}

async function getProcessNameWindowsAsync(pid: number): Promise<string> {
  const cached = processNameCache.get(pid)
  if (cached && Date.now() - cached.timestamp < PROCESS_NAME_CACHE_TTL) {
    return cached.name
  }

  const name = (await getProcessNameWmic(pid)) ?? (await getProcessNameTasklist(pid)) ?? "unknown"

  setCacheEntry(processNameCache, pid, { name, timestamp: Date.now() }, PROCESS_NAME_CACHE_TTL)
  return name
}

export async function getProcessName(pid: number): Promise<string> {
  const cached = processNameCache.get(pid)
  if (cached && Date.now() - cached.timestamp < PROCESS_NAME_CACHE_TTL) {
    return cached.name
  }

  const platform = os.platform()
  let name = "unknown"

  if (platform === "win32") {
    name = await getProcessNameWindowsAsync(pid)
  } else {
    try {
      const { stdout: output } = await execFileAsync(
        "sh",
        ["-c", `ps -p ${pid} -o comm= 2>/dev/null || true`],
        { timeout: 2000, windowsHide: true },
      )
      const parsedName = output.trim()
      name = parsedName || "unknown"
    } catch {
      name = "unknown"
    }
  }

  setCacheEntry(processNameCache, pid, { name, timestamp: Date.now() }, PROCESS_NAME_CACHE_TTL)
  return name
}
