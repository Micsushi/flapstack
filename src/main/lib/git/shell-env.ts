import { type ExecFileOptionsWithStringEncoding, execFile } from "node:child_process"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"

const execFileAsync = promisify(execFile)

let cachedEnv: Record<string, string> | null = null
let cacheTime = 0
let isFallbackCache = false
const CACHE_TTL_MS = 60_000
const FALLBACK_CACHE_TTL_MS = 10_000

let pathFixAttempted = false
let pathFixSucceeded = false

export function shouldRecoverMissingCommandWithShellEnv(
  platform: NodeJS.Platform,
  error: unknown,
): boolean {
  return (
    (platform === "darwin" || platform === "linux") &&
    error instanceof Error &&
    "code" in error &&
    error.code === "ENOENT"
  )
}

function buildWindowsPath(): string {
  const paths: string[] = []
  const pathSeparator = ";"

  if (process.env.PATH) {
    paths.push(...process.env.PATH.split(pathSeparator).filter(Boolean))
  }

  const commonPaths = [
    path.join(os.homedir(), ".local", "bin"),
    "C:\\Program Files\\Git\\cmd",
    "C:\\Program Files\\Git\\bin",
    path.join(process.env.SystemRoot || "C:\\Windows", "System32"),
    path.join(process.env.SystemRoot || "C:\\Windows"),
  ]

  for (const commonPath of commonPaths) {
    const normalizedPath = path.normalize(commonPath)
    const normalizedLower = normalizedPath.toLowerCase()
    const alreadyExists = paths.some((p) => path.normalize(p).toLowerCase() === normalizedLower)
    if (!alreadyExists) {
      paths.push(normalizedPath)
    }
  }

  return paths.join(pathSeparator)
}

export async function getShellEnvironment(): Promise<Record<string, string>> {
  const now = Date.now()
  const ttl = isFallbackCache ? FALLBACK_CACHE_TTL_MS : CACHE_TTL_MS
  if (cachedEnv && now - cacheTime < ttl) {
    return { ...cachedEnv }
  }

  if (process.platform === "win32") {
    console.log("[shell-env] Windows detected, deriving PATH without shell invocation")
    const env: Record<string, string> = {
      ...process.env,
      PATH: buildWindowsPath(),
      HOME: os.homedir(),
      USER: os.userInfo().username,
      USERPROFILE: os.homedir(),
    }

    const stringEnv: Record<string, string> = {}
    for (const [key, value] of Object.entries(env)) {
      if (typeof value === "string") {
        stringEnv[key] = value
      }
    }

    cachedEnv = stringEnv
    cacheTime = now
    isFallbackCache = false
    console.log(`[shell-env] Built Windows environment with ${Object.keys(stringEnv).length} vars`)
    return { ...stringEnv }
  }

  const shell = process.env.SHELL || (process.platform === "darwin" ? "/bin/zsh" : "/bin/bash")

  try {
    const { stdout } = await execFileAsync(shell, ["-lc", "env"], {
      timeout: 10_000,
      env: {
        ...process.env,
        HOME: os.homedir(),
      },
      windowsHide: true,
    })

    const env: Record<string, string> = {}
    for (const line of stdout.split("\n")) {
      const idx = line.indexOf("=")
      if (idx > 0) {
        const key = line.substring(0, idx)
        const value = line.substring(idx + 1)
        env[key] = value
      }
    }

    cachedEnv = env
    cacheTime = now
    isFallbackCache = false
    return { ...env }
  } catch (error) {
    console.warn(
      `[shell-env] Failed to get shell environment: ${error}. Falling back to process.env`,
    )
    const fallback: Record<string, string> = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (typeof value === "string") {
        fallback[key] = value
      }
    }
    cachedEnv = fallback
    cacheTime = now
    isFallbackCache = true
    return { ...fallback }
  }
}

export async function checkGitLfsAvailable(env: Record<string, string>): Promise<boolean> {
  try {
    await execFileAsync("git", ["lfs", "version"], {
      timeout: 5_000,
      env,
      windowsHide: true,
    })
    return true
  } catch {
    return false
  }
}

export function clearShellEnvCache(): void {
  cachedEnv = null
  cacheTime = 0
  isFallbackCache = false
}

export async function execWithShellEnv(
  cmd: string,
  args: string[],
  options?: Omit<ExecFileOptionsWithStringEncoding, "encoding">,
): Promise<{ stdout: string; stderr: string }> {
  try {
    return await execFileAsync(cmd, args, {
      ...options,
      encoding: "utf8",
      windowsHide: true,
    })
  } catch (error) {
    if (
      !shouldRecoverMissingCommandWithShellEnv(process.platform, error) ||
      pathFixSucceeded ||
      pathFixAttempted
    ) {
      throw error
    }

    pathFixAttempted = true
    console.log("[shell-env] Command not found, deriving shell environment")

    try {
      const shellEnv = await getShellEnvironment()

      if (shellEnv.PATH) {
        process.env.PATH = shellEnv.PATH
        pathFixSucceeded = true
        console.log("[shell-env] Fixed process.env.PATH for GUI app")
      }

      const retryEnv = shellEnv.PATH
        ? { ...shellEnv, ...options?.env, PATH: shellEnv.PATH }
        : { ...shellEnv, ...options?.env }

      return await execFileAsync(cmd, args, {
        ...options,
        encoding: "utf8",
        env: retryEnv,
        windowsHide: true,
      })
    } catch (retryError) {
      pathFixAttempted = false
      console.error("[shell-env] Retry failed:", retryError)
      throw retryError
    }
  }
}
