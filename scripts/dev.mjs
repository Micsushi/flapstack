import { spawn, spawnSync } from "node:child_process"
import { existsSync } from "node:fs"
import net from "node:net"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  findOwnedWindowsProcessIds,
  queryWindowsProcesses,
  windowsTaskkillArgs,
} from "./lib/windows-processes.mjs"
import { linuxDevNeedsNoSandbox } from "./lib/linux-electron-sandbox.mjs"

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)))
const LOCAL_ENV_FILE = resolve(ROOT, ".env.local")

if (existsSync(LOCAL_ENV_FILE) && typeof process.loadEnvFile === "function") {
  process.loadEnvFile(LOCAL_ENV_FILE)
}

const DEV_PORT = Number(process.env.FLAPSTACK_DEV_PORT ?? 5173)
const IS_WIN = process.platform === "win32"
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const STALE_PATTERNS = [
  `${ROOT}/node_modules/.bin/electron-vite`,
  `${ROOT}/node_modules/electron-vite/bin/electron-vite.js`,
  `${ROOT}/node_modules/electron/dist`,
  `${ROOT}/release/.*/Flapstack.app/Contents/MacOS/Flapstack`,
  `${ROOT}/release-preview/.*/Flapstack Preview.app/Contents/MacOS/Flapstack Preview`,
  `${ROOT}/release/linux-.*unpacked/`,
  `${ROOT}/release-preview/linux-.*unpacked/`,
]

delete process.env.ELECTRON_RUN_AS_NODE

if (
  process.env.NO_SANDBOX === undefined &&
  linuxDevNeedsNoSandbox({
    sandboxPath: resolve(ROOT, "node_modules/electron/dist/chrome-sandbox"),
  })
) {
  process.env.NO_SANDBOX = "1"
  console.warn("[dev] Linux Electron SUID sandbox unavailable; using --no-sandbox for development.")
}

function stalePids() {
  if (IS_WIN) {
    return findOwnedWindowsProcessIds(queryWindowsProcesses(), {
      root: ROOT,
      selfPid: process.pid,
    })
  }
  const found = new Set()
  for (const pattern of STALE_PATTERNS) {
    const res = spawnSync("pgrep", ["-f", pattern], { encoding: "utf8" })
    if (res.stdout) {
      for (const line of res.stdout.trim().split("\n")) {
        const pid = Number(line)
        if (pid && pid !== process.pid) found.add(pid)
      }
    }
  }
  return [...found]
}

async function killStaleAndWait() {
  let pids = stalePids()
  if (pids.length === 0) return
  console.log(`[dev] Stopping ${pids.length} stale Flapstack dev process(es)...`)
  for (const pid of pids) {
    try {
      if (IS_WIN) {
        spawnSync("taskkill.exe", windowsTaskkillArgs(pid), { windowsHide: true })
      } else {
        process.kill(pid, "SIGTERM")
      }
    } catch {}
  }
  const deadline = Date.now() + 3000
  while (Date.now() < deadline) {
    await sleep(200)
    if (stalePids().length === 0) {
      console.log("[dev] Stale instance stopped.")
      return
    }
  }
  for (const pid of stalePids()) {
    try {
      if (IS_WIN) {
        spawnSync("taskkill.exe", windowsTaskkillArgs(pid, true), { windowsHide: true })
      } else {
        process.kill(pid, "SIGKILL")
      }
    } catch {}
  }
  await sleep(400)
  pids = stalePids()
  if (pids.length) {
    console.error(`[dev] Could not stop stale process(es): ${pids.join(", ")}. Aborting.`)
    process.exit(1)
  }
  console.log("[dev] Stale instance stopped (forced).")
}

function portFree(port) {
  return new Promise((res) => {
    const srv = net.createServer()
    srv.once("error", () => res(false))
    srv.once("listening", () => srv.close(() => res(true)))
    srv.listen(port, "127.0.0.1")
  })
}

async function waitForPortFree(port, timeoutMs) {
  const deadline = Date.now() + timeoutMs
  do {
    if (await portFree(port)) return true
    await new Promise((r) => setTimeout(r, 250))
  } while (Date.now() < deadline)
  return portFree(port)
}

await killStaleAndWait()

if (!(await waitForPortFree(DEV_PORT, 4000))) {
  console.error(
    `\n[dev] Port ${DEV_PORT} is still in use after cleanup - refusing to start a` +
      ` second dev server on a different port.\n` +
      `[dev] Something outside this checkout is holding it. Free it and retry:\n` +
      (IS_WIN
        ? `[dev]   Get-NetTCPConnection -LocalPort ${DEV_PORT} | Select-Object OwningProcess\n`
        : `[dev]   lsof -ti :${DEV_PORT} | xargs kill -9\n`),
  )
  process.exit(1)
}

const bin = resolve(ROOT, "node_modules/electron-vite/bin/electron-vite.js")
const child = spawn(process.execPath, [bin, "dev"], {
  cwd: ROOT,
  stdio: "inherit",
  env: { ...process.env, FLAPSTACK_DEV_CHECKOUT: ROOT },
})
child.on("error", (error) => {
  console.error(`[dev] Could not start electron-vite: ${error.message}`)
  process.exit(1)
})
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => child.kill(sig))
}
child.on("exit", (code, signal) => {
  process.exit(code ?? (signal ? 1 : 0))
})
