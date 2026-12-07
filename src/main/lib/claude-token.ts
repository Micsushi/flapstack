import { execSync, spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
interface ClaudeCredentials {
  claudeAiOauth?: {
    accessToken: string
    refreshToken?: string
    expiresAt?: number
    scopes?: string[]
  }
}

interface ClaudeOAuthCredential {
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

function getExistingClaudeCredentials(): ClaudeOAuthCredential | null {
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
