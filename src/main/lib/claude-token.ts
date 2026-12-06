import { execSync, spawn, spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { buildExtendedPath, isWindows } from "./platform"

interface ClaudeCredentials {
  claudeAiOauth?: {
    accessToken: string
    refreshToken?: string
    expiresAt?: number
    scopes?: string[]
  }
}

export interface ClaudeOAuthCredential {
  accessToken: string
  refreshToken?: string
  expiresAt?: number
  scopes?: string[]
}

function readFromKeychain(): ClaudeOAuthCredential | null {
  if (process.platform === "darwin") {
    return readFromMacOSKeychain()
  } else if (process.platform === "win32") {
    return readFromWindowsCredentialManager()
  } else if (process.platform === "linux") {
    return readFromLinuxSecretService()
  }
  return null
}

function readFromMacOSKeychain(): ClaudeOAuthCredential | null {
  try {
    const result = execSync('security find-generic-password -s "Claude Code-credentials" -w', {
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    }).trim()

    if (result) {
      const credentials: ClaudeCredentials = JSON.parse(result)
      if (credentials.claudeAiOauth) {
        return {
          accessToken: credentials.claudeAiOauth.accessToken,
          refreshToken: credentials.claudeAiOauth.refreshToken,
          expiresAt: credentials.claudeAiOauth.expiresAt,
          scopes: credentials.claudeAiOauth.scopes,
        }
      }
    }
  } catch {}
  return null
}

function readFromWindowsCredentialManager(): ClaudeOAuthCredential | null {
  try {
    const credentialsPath = join(homedir(), ".claude", ".credentials.json")
    if (existsSync(credentialsPath)) {
      const content = readFileSync(credentialsPath, "utf-8")
      const credentials: ClaudeCredentials = JSON.parse(content)
      if (credentials.claudeAiOauth) {
        return {
          accessToken: credentials.claudeAiOauth.accessToken,
          refreshToken: credentials.claudeAiOauth.refreshToken,
          expiresAt: credentials.claudeAiOauth.expiresAt,
          scopes: credentials.claudeAiOauth.scopes,
        }
      }
    }
  } catch {}
  return null
}

function readFromLinuxSecretService(): ClaudeOAuthCredential | null {
  try {
    const result = spawnSync(
      "secret-tool",
      ["lookup", "service", "Claude Code", "account", "credentials"],
      {
        encoding: "utf-8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 10_000,
        windowsHide: true,
      },
    ).stdout.trim()

    if (result) {
      const credentials: ClaudeCredentials = JSON.parse(result)
      if (credentials.claudeAiOauth) {
        return {
          accessToken: credentials.claudeAiOauth.accessToken,
          refreshToken: credentials.claudeAiOauth.refreshToken,
          expiresAt: credentials.claudeAiOauth.expiresAt,
          scopes: credentials.claudeAiOauth.scopes,
        }
      }
    }
  } catch {}

  try {
    const result = spawnSync("pass", ["show", "claude-code/credentials"], {
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 10_000,
      windowsHide: true,
    }).stdout.trim()

    if (result) {
      const credentials: ClaudeCredentials = JSON.parse(result)
      if (credentials.claudeAiOauth) {
        return {
          accessToken: credentials.claudeAiOauth.accessToken,
          refreshToken: credentials.claudeAiOauth.refreshToken,
          expiresAt: credentials.claudeAiOauth.expiresAt,
          scopes: credentials.claudeAiOauth.scopes,
        }
      }
    }
  } catch {}

  return null
}

function readFromCredentialsFile(): ClaudeOAuthCredential | null {
  const credentialsPath = join(homedir(), ".claude", ".credentials.json")

  try {
    if (existsSync(credentialsPath)) {
      const content = readFileSync(credentialsPath, "utf-8")
      const credentials: ClaudeCredentials = JSON.parse(content)
      if (credentials.claudeAiOauth) {
        return {
          accessToken: credentials.claudeAiOauth.accessToken,
          refreshToken: credentials.claudeAiOauth.refreshToken,
          expiresAt: credentials.claudeAiOauth.expiresAt,
          scopes: credentials.claudeAiOauth.scopes,
        }
      }
    }
  } catch {}
  return null
}

export function getExistingClaudeCredentials(): ClaudeOAuthCredential | null {
  const keychainCreds = readFromKeychain()
  if (keychainCreds) {
    return keychainCreds
  }

  return readFromCredentialsFile()
}

/**
 * Get existing Claude OAuth token from keychain or credentials file
 * @deprecated Use getExistingClaudeCredentials() to get full credentials with refresh token
 */
export function getExistingClaudeToken(): string | null {
  const creds = getExistingClaudeCredentials()
  return creds?.accessToken || null
}

export async function refreshClaudeToken(refreshToken: string): Promise<{
  accessToken: string
  refreshToken?: string
  expiresAt?: number
}> {
  const params = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: "claude-desktop",
  })

  const response = await fetch("https://api.anthropic.com/v1/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  })

  if (!response.ok) {
    const error = await response.text()
    throw new Error(`Failed to refresh Claude token: ${error}`)
  }

  const data = (await response.json()) as {
    access_token: string
    refresh_token?: string
    expires_in?: number
    token_type?: string
  }

  return {
    accessToken: data.access_token,
    refreshToken: data.refresh_token || refreshToken,
    expiresAt: data.expires_in ? Date.now() + data.expires_in * 1000 : undefined,
  }
}

export function isTokenExpired(expiresAt?: number): boolean {
  if (!expiresAt) {
    return false
  }
  const bufferMs = 5 * 60 * 1000
  return Date.now() + bufferMs >= expiresAt
}

function getExtendedPath(): string {
  return buildExtendedPath(process.env.PATH)
}

export function isClaudeCliInstalled(): boolean {
  try {
    const command = isWindows() ? "where.exe" : "which"
    const fullPath = getExtendedPath()

    const result = spawnSync(command, ["claude"], {
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, PATH: fullPath },
      timeout: 5_000,
      windowsHide: true,
    })
    return result.status === 0
  } catch {
    return false
  }
}

export function runClaudeSetupToken(
  onStatus: (message: string) => void,
): Promise<{ success: boolean; token?: string; error?: string }> {
  return new Promise((resolve) => {
    onStatus("Starting Claude login...")

    const fullPath = getExtendedPath()

    const child = spawn("claude", ["auth", "login"], {
      stdio: ["ignore", "pipe", "pipe"],
      shell: shouldUseShellForClaudeSetup(process.platform),
      env: { ...process.env, PATH: fullPath },
      windowsHide: true,
    })

    let stdout = ""
    let stderr = ""

    child.stdout?.on("data", (data: Buffer) => {
      const text = data.toString()
      stdout += text
      onStatus(text.trim())
    })

    child.stderr?.on("data", (data: Buffer) => {
      stderr += data.toString()
    })

    const timeout = setTimeout(() => {
      child.kill()
      resolve({
        success: false,
        error: "Authentication timed out after 2 minutes. Please try again.",
      })
    }, 120000)

    child.on("error", (err) => {
      clearTimeout(timeout)
      resolve({
        success: false,
        error: `Failed to start claude auth login: ${err.message}`,
      })
    })

    child.on("close", (code) => {
      clearTimeout(timeout)

      if (code === 0) {
        setTimeout(() => {
          const token = getExistingClaudeToken()
          if (token) {
            resolve({ success: true, token })
          } else {
            resolve({
              success: false,
              error: "Token not found after setup. The authentication may have failed.",
            })
          }
        }, 500)
      } else {
        const errorDetail = stderr.trim() || `Process exited with code ${code}`
        resolve({
          success: false,
          error: errorDetail,
        })
      }
    })
  })
}

export function shouldUseShellForClaudeSetup(platform: NodeJS.Platform): boolean {
  return platform === "win32"
}
