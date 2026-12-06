import os from "node:os"
import {
  platform,
  getDefaultShell as platformGetDefaultShell,
  detectShell as platformDetectShell,
  detectLocale as platformDetectLocale,
} from "../platform"

export const FALLBACK_SHELL = platform.platform === "win32" ? "cmd.exe" : "/bin/sh"
export const SHELL_CRASH_THRESHOLD_MS = 1000

function cacheEnvDetection(detect: () => Promise<string>, setting: "shell" | "locale") {
  let detecting = false
  let cached: string | undefined
  return () => {
    if (!detecting && cached === undefined) {
      detecting = true
      void detect().then(
        (value) => {
          cached = value
          detecting = false
        },
        () => {
          detecting = false
          console.warn(`[Terminal] Could not detect ${setting}`)
        },
      )
    }
    return cached
  }
}

const readDetectedShell = cacheEnvDetection(platformDetectShell, "shell")
const readDetectedLocale = cacheEnvDetection(platformDetectLocale, "locale")

export function getDefaultShell(): string {
  if (platform.platform !== "win32" && process.env.SHELL) {
    return process.env.SHELL
  }

  return readDetectedShell() || platformGetDefaultShell()
}

export function getLocale(baseEnv: Record<string, string>): string {
  if (baseEnv.LANG?.includes("UTF-8")) {
    return baseEnv.LANG
  }

  if (baseEnv.LC_ALL?.includes("UTF-8")) {
    return baseEnv.LC_ALL
  }

  return readDetectedLocale() || "en_US.UTF-8"
}

export function prewarmEnvCaches(): void {
  readDetectedShell()
  readDetectedLocale()
}

export function sanitizeEnv(env: NodeJS.ProcessEnv): Record<string, string> | undefined {
  const sanitized: Record<string, string> = {}

  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string") {
      sanitized[key] = value
    }
  }

  return Object.keys(sanitized).length > 0 ? sanitized : undefined
}

const ALLOWED_ENV_VARS = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TERM",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LC_MESSAGES",
  "LC_COLLATE",
  "LC_MONETARY",
  "LC_NUMERIC",
  "LC_TIME",
  "TZ",

  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
  "DBUS_SESSION_BUS_ADDRESS",
  "PULSE_SERVER",
  "PIPEWIRE_REMOTE",
  "COLORTERM",
  "TERM_PROGRAM",
  "TERM_PROGRAM_VERSION",
  "COLUMNS",
  "LINES",

  "SSH_AUTH_SOCK",
  "SSH_AGENT_PID",

  "HTTP_PROXY",
  "HTTPS_PROXY",
  "http_proxy",
  "https_proxy",
  "NO_PROXY",
  "no_proxy",
  "ALL_PROXY",
  "all_proxy",
  "FTP_PROXY",
  "ftp_proxy",

  "NVM_DIR",
  "NVM_BIN",
  "NVM_INC",
  "NVM_CD_FLAGS",
  "NVM_RC_VERSION",
  "PYENV_ROOT",
  "PYENV_SHELL",
  "PYENV_VERSION",
  "RBENV_ROOT",
  "RBENV_SHELL",
  "RBENV_VERSION",
  "GOPATH",
  "GOROOT",
  "GOBIN",
  "CARGO_HOME",
  "RUSTUP_HOME",
  "DENO_DIR",
  "DENO_INSTALL",
  "BUN_INSTALL",
  "PNPM_HOME",
  "VOLTA_HOME",
  "ASDF_DIR",
  "ASDF_DATA_DIR",
  "FNM_DIR",
  "FNM_MULTISHELL_PATH",
  "FNM_NODE_DIST_MIRROR",
  "SDKMAN_DIR",

  "HOMEBREW_PREFIX",
  "HOMEBREW_CELLAR",
  "HOMEBREW_REPOSITORY",

  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_STATE_HOME",
  "XDG_RUNTIME_DIR",

  "EDITOR",
  "VISUAL",
  "PAGER",

  "__CF_USER_TEXT_ENCODING",
  "Apple_PubSub_Socket_Render",

  "COMSPEC",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "SYSTEMROOT",
  "WINDIR",
  "TEMP",
  "TMP",
  "PATHEXT",

  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "REQUESTS_CA_BUNDLE",

  "GIT_SSH_COMMAND",
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
  "GIT_EDITOR",
  "GIT_PAGER",

  "AWS_PROFILE",
  "AWS_DEFAULT_REGION",
  "AWS_REGION",
  "AWS_CONFIG_FILE",
  "AWS_SHARED_CREDENTIALS_FILE",

  "DOCKER_HOST",
  "DOCKER_CONFIG",
  "DOCKER_CERT_PATH",
  "DOCKER_TLS_VERIFY",
  "COMPOSE_PROJECT_NAME",

  "KUBECONFIG",
  "KUBE_CONFIG_PATH",

  "CLOUDSDK_CONFIG",
  "AZURE_CONFIG_DIR",

  "JAVA_HOME",
  "ANDROID_HOME",
  "ANDROID_SDK_ROOT",
  "FLUTTER_ROOT",
  "DOTNET_ROOT",
])

const ALLOWED_PREFIXES = ["AGENTS_", "LC_"]

function isAllowedVar(key: string, isWindows: boolean): boolean {
  if (isWindows) {
    return ALLOWED_ENV_VARS.has(key.toUpperCase())
  }
  return ALLOWED_ENV_VARS.has(key)
}

function hasAllowedPrefix(key: string, isWindows: boolean): boolean {
  const keyToCheck = isWindows ? key.toUpperCase() : key
  return ALLOWED_PREFIXES.some((prefix) => keyToCheck.startsWith(prefix))
}

export function buildSafeEnv(
  env: Record<string, string>,
  options?: { platform?: NodeJS.Platform },
): Record<string, string> {
  const currentPlatform = options?.platform ?? os.platform()
  const isWindows = currentPlatform === "win32"
  const safe: Record<string, string> = {}

  for (const [key, value] of Object.entries(env)) {
    if (isAllowedVar(key, isWindows)) {
      safe[key] = value
      continue
    }

    if (hasAllowedPrefix(key, isWindows)) {
      safe[key] = value
    }
  }

  return safe
}

export function buildTerminalEnv(params: {
  shell: string
  paneId: string
  tabId?: string
  workspaceId?: string
  workspaceName?: string
  workspacePath?: string
  rootPath?: string
}): Record<string, string> {
  const { shell, paneId, tabId, workspaceId, workspaceName, workspacePath, rootPath } = params

  const rawBaseEnv = sanitizeEnv(process.env) || {}
  const baseEnv = buildSafeEnv(rawBaseEnv)
  const locale = getLocale(rawBaseEnv)

  const env: Record<string, string> = {
    ...baseEnv,
    SHELL: shell,
    TERM: "xterm-256color",
    TERM_PROGRAM: "Flapstack",
    TERM_PROGRAM_VERSION: process.env.npm_package_version || "1.0.0",
    COLORTERM: "truecolor",
    LANG: locale,
    AGENTS_PANE_ID: paneId,
    AGENTS_TAB_ID: tabId || "",
    AGENTS_WORKSPACE_ID: workspaceId || "",
    AGENTS_WORKSPACE_NAME: workspaceName || "",
    AGENTS_WORKSPACE_PATH: workspacePath || "",
    AGENTS_ROOT_PATH: rootPath || "",
  }

  return env
}
