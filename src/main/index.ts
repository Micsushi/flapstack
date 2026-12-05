import { app, BrowserWindow, dialog, Menu, nativeImage } from "electron"
import { startProjectRecordsRuntime } from "./lib/project-records/runtime"
import { existsSync, readFileSync, readlinkSync, unlinkSync } from "fs"
import { createServer } from "http"
import { basename, dirname, isAbsolute, join, resolve } from "path"
import {
  AuthManager,
  initAuthManager,
  getAuthManager as getAuthManagerFromModule,
} from "./auth-manager"
import {
  initAnalytics,
  loadAnalyticsConsent,
  shutdown as shutdownAnalytics,
  trackAppOpened,
} from "./lib/analytics"
import {
  beginDatabaseMaintenance,
  closeDatabase,
  endDatabaseMaintenance,
  getDatabasePath,
  getSqliteDatabase,
  initDatabase,
  registerDatabaseMaintenanceParticipant,
  withDatabaseOperation,
} from "./lib/db"
import {
  cancelMainRuntimeRunsForShutdown,
  getMainRuntimeLaunchService,
  hasActiveMainRuntimeRuns,
} from "./lib/main-run-launcher"
import { waitForCheckpointFinalization } from "./lib/run-checkpoint-boundary"
import { initializeSleepPrevention, stopSleepPrevention } from "./lib/sleep-prevention/service"
import { terminalManager } from "./lib/terminal"
import {
  CrossProviderDelegationService,
  nextRuntimeRecoverySchedule,
} from "./lib/agent-runtime/cross-provider-delegation"
import { createAgentOrchestrationService } from "./lib/agent-orchestration/service"
import {
  advancePendingWorkflows,
  recoverOrchestrationOperations,
  registerMainRuntimeOperations,
  registerWorkflowAgentMaterializer,
} from "./lib/agent-orchestration/operations-runtime"
import { createLazyAgentProfileWorkflowMaterializerPort } from "./lib/agent-profiles/workflow-binding"
import { CronAutomationNextFireCalculator } from "./lib/automation/cron"
import { createAutomationExecutionDispatcher } from "./lib/automation/runtime"
import { AutomationScheduler } from "./lib/automation/scheduler"
import { AutomationTriggerRuntime } from "./lib/automation/trigger-runtime"
import { reconcileOperationWorkspaces } from "./lib/saved-workspaces/operations"
import { startProductMcpRuntime } from "./lib/mcp-control/desktop-invocation"
import { drainPendingMcpRuns, recoverInterruptedMcpRuns } from "./lib/run-launch-service"
import { advanceChatWaits } from "./lib/chat-waits"
import { reconcileVoiceHistory } from "./lib/speech/history"
import { runStartupCatchUp } from "./lib/usage/catch-up"
import { startDevMcpServer, type DevMcpServerHandle } from "./lib/mcp-test-control/server"
import {
  isDevTestControlEnabled,
  isPreviewExecutable,
  isStage6PerformanceProfile,
  isHeadlessPerformanceProfile,
  resolveFlapstackProtocol,
  resolvePreviewUserDataName,
} from "./lib/mcp-test-control/lifecycle"
import {
  broadcastProductInvalidationToWindows,
  type ProductMcpInvalidationBridge,
} from "./lib/mcp-control/invalidation-bridge"
import { getAppUsageSecret } from "./lib/usage/app-secrets"
import {
  describeRequiredStartupFailure,
  runIsolatedStartupTasks,
  runRequiredStartup,
} from "./lib/startup-gate"
import {
  abortAndWaitForShutdownIdle,
  installBeforeQuitShutdown,
  runAppShutdown,
} from "./lib/app-shutdown"
import {
  createDefaultMobileBridgeService,
  setAppMobileBridgeService,
  type MobileBridgeService,
} from "./lib/mobile-bridge"
import { MobileControlRuntime, setAppMobileControlRuntime } from "./lib/mobile-events"
import { getUsageSecret } from "./lib/usage/secrets"
import {
  recordRunningRunUsageBudgetStop,
  stopRunningRunsOverUsageBudget,
} from "./lib/usage/budgets"
import { isCliInstalled, installCli, uninstallCli, parseLaunchDirectory } from "./lib/cli"
import { VisualArtifactStore } from "./lib/visual-capture/artifact-store"
import { shutdownAppVisualCapturePendingStore } from "./lib/visual-capture/pending-store"
import { closeProjectVaultGraphWatchers } from "./lib/project-vaults/graph-index"
import { closeAgentPersonalityWatchers } from "./lib/trpc/routers/agent-personalities"
import { buildSingleInstanceLaunchData, dispatchSecondInstanceLaunch } from "./lib/cli-launch"
import {
  recordProtocolReceipt,
  recordProtocolDispatch,
  type ProtocolReceiptSource,
} from "./lib/protocol-receipt"
import { cleanupGitWatchers } from "./lib/git/watcher"
import { APP_COMMAND_CHANNEL, type AppCommand } from "../shared/app-command"
import { recoverInterruptedImports } from "./lib/portability/importer"
import { beginExclusivePortabilityOperation } from "./lib/portability/operations"
import { cancelAllPendingOAuth, handleMcpOAuthCallback } from "./lib/mcp-auth"
import { migrateClaudeMcpSecretFiles } from "./lib/mcp-secrets"
import {
  getAllMcpConfigHandler,
  hasActiveClaudeSessions,
  abortAllClaudeSessions,
  cancelActiveClaudeSession,
} from "./lib/trpc/routers/claude"
import {
  getAllCodexMcpConfigHandler,
  hasActiveCodexStreams,
  abortAllCodexStreams,
  cancelActiveCodexRun,
} from "./lib/trpc/routers/codex"
import {
  abortAllCursorStreams,
  cancelActiveCursorRun,
  hasActiveCursorStreams,
} from "./lib/trpc/routers/cursor"
import {
  abortAllOpencodeStreams,
  cancelActiveOpencodeRun,
  hasActiveOpencodeStreams,
} from "./lib/trpc/routers/opencode"
import {
  notifyNativeWorkbenchWindowCreationBlocked,
  restoreNextDormantWorkbenchWindow,
  restoreWorkbenchWindows,
  tryCreateWindowWithRendererChoice,
  getWindow,
  getAllWindows,
  setIsQuitting,
  setWindowsTaskbarDetails,
} from "./windows/main"
import { windowManager } from "./windows/window-manager"
import {
  getBetaFeatureSettings,
  isBetaFeatureEnabled,
  subscribeBetaFeatureSettings,
} from "./lib/beta-features/settings"

import { IS_DEV, AUTH_SERVER_PORT } from "./constants"
import { traceStartupPhase } from "./lib/startup-trace"

traceStartupPhase("main-entry")

let devMcpServer: DevMcpServerHandle | null = null
let productMcpInvalidationBridge: ProductMcpInvalidationBridge | null = null
let mobileBridgeService: MobileBridgeService | null = null
let mobileControlRuntime: MobileControlRuntime | null = null

function createAppMobileControlRuntime(): MobileControlRuntime {
  const databasePath = getDatabasePath()
  return new MobileControlRuntime(initDatabase(), {
    databasePath,
    bridgeEnabled: () => mobileBridgeService?.getStatus().state === "running",
    runState: (runId) => getMainRuntimeLaunchService(databasePath).coordinator.runState(runId),
  })
}
let automationScheduler: AutomationScheduler | null = null
let automationTriggerRuntime: AutomationTriggerRuntime | null = null
let visualRetentionTimer: ReturnType<typeof setInterval> | null = null
let unsubscribeBetaFeatureSettings: (() => void) | null = null
let orchestrationBetaInitialized = false
let operationWorkspaceBetaInitialized = false
let automationBetaTransition = Promise.resolve()

// Deep link protocol (must match package.json build.protocols.schemes)
// Use different protocol in dev to avoid conflicts with production app
const IS_PREVIEW = !IS_DEV && isPreviewExecutable()
const IS_STAGE6_PERFORMANCE = !app.isPackaged && isStage6PerformanceProfile()
let IS_HEADLESS_PERFORMANCE = false
try {
  IS_HEADLESS_PERFORMANCE = isHeadlessPerformanceProfile(app.isPackaged)
} catch {
  console.error("[App] Hidden runtime profile validation failed.")
  app.exit(1)
}
const IS_ISOLATED_VERIFICATION = IS_STAGE6_PERFORMANCE || IS_HEADLESS_PERFORMANCE
const IS_CONTROL_DEV = IS_DEV || IS_STAGE6_PERFORMANCE
const PROTOCOL = resolveFlapstackProtocol(IS_CONTROL_DEV, IS_PREVIEW)
const APP_DISPLAY_NAME = IS_CONTROL_DEV
  ? "Flapstack Dev"
  : IS_PREVIEW
    ? "Flapstack Preview"
    : "Flapstack"
const WINDOWS_INSTALLED_APP_ID = "dev.flapstack.app.installed"
let installedWindowsLauncher: string | undefined

if (process.platform === "darwin" && IS_DEV) {
  const expectedCheckout = process.env.FLAPSTACK_DEV_CHECKOUT?.trim()
  if (!expectedCheckout || resolve(expectedCheckout) !== resolve(app.getAppPath())) {
    console.error("[Dev] Refusing unverified macOS launch. Start with: npm run dev")
    app.exit(1)
  }
}

function hasActiveAgentSessions(): boolean {
  return (
    hasActiveClaudeSessions() ||
    hasActiveCodexStreams() ||
    hasActiveCursorStreams() ||
    hasActiveOpencodeStreams()
  )
}

function abortAllAgentSessions(): void {
  abortAllClaudeSessions()
  abortAllCodexStreams()
  abortAllCursorStreams()
  abortAllOpencodeStreams()
}

async function abortAndWaitForAgentSessions(): Promise<void> {
  if (pendingRunTimer) clearInterval(pendingRunTimer)
  pendingRunTimer = null
  const stopped = await abortAndWaitForShutdownIdle({
    abort: () => {
      abortAllAgentSessions()
      void cancelMainRuntimeRunsForShutdown().catch((error) =>
        console.error("[App] Could not stop a direct run", error),
      )
    },
    isIdle: () =>
      !pendingRunDrainActive &&
      !workflowAdvanceActive &&
      !hasActiveAgentSessions() &&
      !hasActiveMainRuntimeRuns(),
    timeoutMs: 10_000,
  })
  if (!stopped) {
    throw new Error("Timed out waiting for agent sessions to stop during shutdown")
  }
  await waitForCheckpointFinalization()
}

async function startAutomationBetaServices(): Promise<void> {
  if (automationTriggerRuntime || automationScheduler) return
  automationTriggerRuntime = new AutomationTriggerRuntime({
    databasePath: getDatabasePath(),
    onError: (error) => console.error("[App] Automation trigger runtime failed:", error),
  })
  automationScheduler = new AutomationScheduler({
    databasePath: getDatabasePath(),
    owner: `desktop-${process.pid}`,
    nextFireCalculator: new CronAutomationNextFireCalculator(),
    dispatch: createAutomationExecutionDispatcher(getDatabasePath()),
    maxSleepMs: 500,
    onError: (error) => console.error("[App] Automation scheduler failed:", error),
  })
  try {
    await automationTriggerRuntime.start()
    await automationScheduler.start()
  } catch (error) {
    await stopAutomationBetaServices()
    throw error
  }
}

async function stopAutomationBetaServices(): Promise<void> {
  const triggerRuntime = automationTriggerRuntime
  const scheduler = automationScheduler
  automationTriggerRuntime = null
  automationScheduler = null
  await triggerRuntime?.stop()
  await scheduler?.stop()
}

function queueAutomationBetaTransition(enabled: boolean): void {
  automationBetaTransition = automationBetaTransition
    .then(() => (enabled ? startAutomationBetaServices() : stopAutomationBetaServices()))
    .catch((error) => console.error("[App] Beta automation transition failed:", error))
}

function initializeOrchestrationBetaServices(): void {
  if (orchestrationBetaInitialized) return
  orchestrationBetaInitialized = true
  const databasePath = getDatabasePath()
  registerMainRuntimeOperations(databasePath, getMainRuntimeLaunchService(databasePath))
  registerWorkflowAgentMaterializer(createLazyAgentProfileWorkflowMaterializerPort(initDatabase))
  recoverOrchestrationOperations(databasePath)
}

function initializeOperationWorkspaceBetaServices(): void {
  if (operationWorkspaceBetaInitialized) return
  operationWorkspaceBetaInitialized = true
  reconcileOperationWorkspaces(getDatabasePath())
}

// Set dev mode userData path BEFORE requestSingleInstanceLock()
// This ensures dev and prod have separate instance locks
if (IS_CONTROL_DEV) {
  const { join } = require("path")
  const instance = process.env.FLAPSTACK_DEV_INSTANCE?.trim()
  const suffix = instance
    ? `Flapstack Dev ${instance.replace(/[^a-zA-Z0-9_-]/g, "-")}`
    : "Flapstack Dev"
  const devUserData = join(app.getPath("userData"), "..", suffix)
  app.setPath("userData", devUserData)
  app.setName(APP_DISPLAY_NAME)
  console.log("[Dev] Using separate userData path:", devUserData)
} else if (IS_PREVIEW) {
  const instance = process.env.FLAPSTACK_PREVIEW_INSTANCE?.trim()
  const explicitProfile = app.commandLine.getSwitchValue("user-data-dir")
  const hasExplicitProfile = !instance && isAbsolute(explicitProfile)
  let previewUserData = join(app.getPath("userData"), "..", resolvePreviewUserDataName(instance))
  if (hasExplicitProfile) previewUserData = explicitProfile
  if (!instance && process.platform === "win32") {
    const launcherDir = join(dirname(process.execPath), "..", "Launcher")
    const configPath = join(launcherDir, "launch-config.json")
    if (existsSync(configPath)) {
      try {
        const config = JSON.parse(readFileSync(configPath, "utf8").replace(/^\uFEFF/, ""))
        if (
          typeof config.selection?.executable === "string" &&
          resolve(config.selection.executable).toLowerCase() ===
            resolve(process.execPath).toLowerCase()
        ) {
          if (typeof config.profile !== "string" || !isAbsolute(config.profile)) {
            throw new Error("The installed Flapstack launcher has no absolute profile path.")
          }
          if (!hasExplicitProfile) previewUserData = config.profile
          const launcher = join(launcherDir, "Flapstack.exe")
          if (
            resolve(previewUserData).toLowerCase() === resolve(config.profile).toLowerCase() &&
            existsSync(launcher)
          ) {
            installedWindowsLauncher = launcher
          }
        }
      } catch (error) {
        if (!hasExplicitProfile) throw error
      }
    }
  }
  app.setPath("userData", previewUserData)
  app.setName(APP_DISPLAY_NAME)
  console.log("[Preview] Using separate userData path:", previewUserData)
}

// Increase V8 old-space limit for renderer/main processes to reduce OOM frequency
// under heavy multi-chat workloads. Must be set before app readiness/window creation.
app.commandLine.appendSwitch("js-flags", "--max-old-space-size=8192")

// Flapstack is local-first; no hosted desktop account backend is configured.
export function getBaseUrl(): string {
  return ""
}

export function getAppUrl(): string {
  return process.env.ELECTRON_RENDERER_URL || ""
}

// Auth manager singleton (use the one from auth-manager module)
let authManager: AuthManager
let pendingRunTimer: NodeJS.Timeout | null = null
let pendingRunDrainActive = false
let wakePendingRunScheduler: (() => void) | undefined
let workflowAdvanceActive = false

export function getAuthManager(): AuthManager {
  // First try to get from module, fallback to local variable for backwards compat
  return getAuthManagerFromModule() || authManager
}

// Handle auth code from deep link (exported for IPC handlers)
export async function handleAuthCode(code: string): Promise<void> {
  console.log("[Auth] Ignoring hosted app auth code; desktop sign-in is disabled", Boolean(code))
}

// Handle deep link
function handleDeepLink(url: string, source: ProtocolReceiptSource): void {
  if (IS_HEADLESS_PERFORMANCE) return
  const receipt = recordProtocolReceipt(url, PROTOCOL, source)
  if (!receipt.accepted) {
    console.warn("[DeepLink] Rejected protocol callback:", receipt.protocol ?? "invalid")
    return
  }
  try {
    const parsed = new URL(url)
    console.log("[DeepLink] Received protocol callback:", parsed.host || parsed.pathname)

    // Handle MCP OAuth callback: flapstack://mcp-oauth?code=xxx&state=yyy
    if (parsed.pathname === "/mcp-oauth" || parsed.host === "mcp-oauth") {
      const code = parsed.searchParams.get("code")
      const state = parsed.searchParams.get("state")
      if (code && state) {
        handleMcpOAuthCallback(code, state)
        return
      }
    }
  } catch (e) {
    console.error("[DeepLink] Failed to parse:", e)
  }
}

// Register protocol BEFORE app is ready
console.log("[Protocol] ========== PROTOCOL REGISTRATION ==========")
console.log("[Protocol] Protocol:", PROTOCOL)
console.log("[Protocol] Is dev mode (process.defaultApp):", process.defaultApp)
console.log("[Protocol] process.execPath:", process.execPath)
console.log("[Protocol] process argument count:", process.argv.length)

/**
 * Register the app as the handler for our custom protocol.
 * On macOS, this may not take effect immediately on first install -
 * Launch Services caches protocol handlers and may need time to update.
 */
function registerProtocol(): boolean {
  if (IS_ISOLATED_VERIFICATION) return false
  let success = false

  if (process.defaultApp) {
    // Dev mode: need to pass execPath and script path
    if (process.argv.length >= 2) {
      success = app.setAsDefaultProtocolClient(PROTOCOL, process.execPath, [process.argv[1]!])
      console.log(`[Protocol] Dev mode registration:`, success ? "success" : "failed")
    } else {
      console.warn("[Protocol] Dev mode: insufficient argv for registration")
    }
  } else {
    // Production mode
    success = app.setAsDefaultProtocolClient(PROTOCOL)
    console.log(`[Protocol] Production registration:`, success ? "success" : "failed")
  }

  return success
}

// Store initial registration result (set in app.whenReady())
let initialRegistration = false

// Verify registration (this checks if OS recognizes us as the handler)
function verifyProtocolRegistration(): void {
  const isDefault = process.defaultApp
    ? app.isDefaultProtocolClient(PROTOCOL, process.execPath, [process.argv[1]!])
    : app.isDefaultProtocolClient(PROTOCOL)

  console.log(`[Protocol] Verification - isDefaultProtocolClient: ${isDefault}`)

  if (!isDefault && initialRegistration) {
    console.warn("[Protocol] Registration returned success but verification failed.")
    console.warn(
      "[Protocol] This is common on first install - macOS Launch Services may need time to update.",
    )
    console.warn("[Protocol] The protocol should work after app restart.")
  }
}

console.log("[Protocol] =============================================")

// Note: app.on("open-url") will be registered in app.whenReady()

// SVG favicon as data URI for auth callback pages (matches web app favicon)
const FAVICON_SVG = `<svg width="32" height="32" viewBox="0 0 1024 1024" fill="none" xmlns="http://www.w3.org/2000/svg"><rect width="1024" height="1024" fill="#0033FF"/><path fill-rule="evenodd" clip-rule="evenodd" d="M800.165 148C842.048 148 876 181.952 876 223.835V686.415C876 690.606 872.606 694 868.415 694H640.915C636.729 694 633.335 697.394 633.335 701.585V868.415C633.335 872.606 629.936 876 625.75 876H223.835C181.952 876 148 842.048 148 800.165V702.59C148 697.262 150.807 692.326 155.376 689.586L427.843 526.1C434.031 522.388 431.956 513.238 425.327 512.118L423.962 512H155.585C151.394 512 148 508.606 148 504.415V337.585C148 333.394 151.394 330 155.585 330H443.75C447.936 330 451.335 326.606 451.335 322.415V155.585C451.335 151.394 454.729 148 458.915 148H800.165ZM458.915 330C454.729 330 451.335 333.394 451.335 337.585V686.415C451.335 690.606 454.729 694 458.915 694H625.75C629.936 694 633.335 690.606 633.335 686.415V337.585C633.335 333.394 629.936 330 625.75 330H458.915Z" fill="#F4F4F4"/></svg>`
const FAVICON_DATA_URI = `data:image/svg+xml,${encodeURIComponent(FAVICON_SVG)}`

// Start local HTTP server for auth callbacks
// This catches http://localhost:{AUTH_SERVER_PORT}/auth/callback?code=xxx and /callback (for MCP OAuth)
const server = createServer((req, res) => {
  const url = new URL(req.url || "", `http://localhost:${AUTH_SERVER_PORT}`)

  // Serve favicon
  if (url.pathname === "/favicon.ico" || url.pathname === "/favicon.svg") {
    res.writeHead(200, { "Content-Type": "image/svg+xml" })
    res.end(FAVICON_SVG)
    return
  }

  if (url.pathname === "/auth/callback") {
    const code = url.searchParams.get("code")
    console.log("[Auth Server] Received hosted auth callback:", Boolean(code))

    if (code) {
      // Handle the auth code
      handleAuthCode(code)

      // Send success response and close the browser tab
      res.writeHead(200, { "Content-Type": "text/html" })
      res.end(`<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <link rel="icon" type="image/svg+xml" href="${FAVICON_DATA_URI}">
  <title>Flapstack - Authentication</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    :root {
      --bg: #09090b;
      --text: #fafafa;
      --text-muted: #71717a;
    }
    @media (prefers-color-scheme: light) {
      :root {
        --bg: #ffffff;
        --text: #09090b;
        --text-muted: #71717a;
      }
    }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      background: var(--bg);
      color: var(--text);
    }
    .container {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
    }
    .logo {
      width: 24px;
      height: 24px;
      margin-bottom: 8px;
    }
    h1 {
      font-size: 14px;
      font-weight: 500;
      margin-bottom: 4px;
    }
    p {
      font-size: 12px;
      color: var(--text-muted);
    }
  </style>
</head>
<body>
  <div class="container">
    <svg class="logo" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path fill-rule="evenodd" clip-rule="evenodd" d="M14.3333 0C15.2538 0 16 0.746192 16 1.66667V11.8333C16 11.9254 15.9254 12 15.8333 12H10.8333C10.7413 12 10.6667 12.0746 10.6667 12.1667V15.8333C10.6667 15.9254 10.592 16 10.5 16H1.66667C0.746192 16 0 15.2538 0 14.3333V12.1888C0 12.0717 0.0617409 11.9632 0.162081 11.903L6.15043 8.30986C6.28644 8.22833 6.24077 8.02716 6.09507 8.00256L6.06511 8H0.166667C0.0746186 8 0 7.92538 0 7.83333V4.16667C0 4.07462 0.0746193 4 0.166667 4H6.5C6.59205 4 6.66667 3.92538 6.66667 3.83333V0.166667C6.66667 0.0746193 6.74129 0 6.83333 0H14.3333ZM6.83333 4C6.74129 4 6.66667 4.07462 6.66667 4.16667V11.8333C6.66667 11.9254 6.74129 12 6.83333 12H10.5C10.592 12 10.6667 11.9254 10.6667 11.8333V4.16667C10.6667 4.07462 10.592 4 10.5 4H6.83333Z" fill="#0033FF"/>
    </svg>
    <h1>Authentication successful</h1>
    <p>You can close this tab</p>
  </div>
  <script>setTimeout(() => window.close(), 1000)</script>
</body>
</html>`)
    } else {
      res.writeHead(400, { "Content-Type": "text/plain" })
      res.end("Missing code parameter")
    }
  } else if (url.pathname === "/callback") {
    // Handle MCP OAuth callback
    const code = url.searchParams.get("code")
    const state = url.searchParams.get("state")
    console.log("[Auth Server] Received MCP OAuth callback:", Boolean(code && state))

    if (code && state) {
      // Handle the MCP OAuth callback
      handleMcpOAuthCallback(code, state)

      // Send success response and close the browser tab
      res.writeHead(200, { "Content-Type": "text/html" })
      res.end(`<!DOCTYPE html>
<html>
<head>
  <meta charset="UTF-8">
  <link rel="icon" type="image/svg+xml" href="${FAVICON_DATA_URI}">
  <title>Flapstack - MCP Authentication</title>
  <style>
    * { margin: 0; padding: 0; box-sizing: border-box; }
    :root {
      --bg: #09090b;
      --text: #fafafa;
      --text-muted: #71717a;
    }
    @media (prefers-color-scheme: light) {
      :root {
        --bg: #ffffff;
        --text: #09090b;
        --text-muted: #71717a;
      }
    }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      background: var(--bg);
      color: var(--text);
    }
    .container {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 8px;
    }
    .logo {
      width: 24px;
      height: 24px;
      margin-bottom: 8px;
    }
    h1 {
      font-size: 14px;
      font-weight: 500;
      margin-bottom: 4px;
    }
    p {
      font-size: 12px;
      color: var(--text-muted);
    }
  </style>
</head>
<body>
  <div class="container">
    <svg class="logo" viewBox="0 0 16 16" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path fill-rule="evenodd" clip-rule="evenodd" d="M14.3333 0C15.2538 0 16 0.746192 16 1.66667V11.8333C16 11.9254 15.9254 12 15.8333 12H10.8333C10.7413 12 10.6667 12.0746 10.6667 12.1667V15.8333C10.6667 15.9254 10.592 16 10.5 16H1.66667C0.746192 16 0 15.2538 0 14.3333V12.1888C0 12.0717 0.0617409 11.9632 0.162081 11.903L6.15043 8.30986C6.28644 8.22833 6.24077 8.02716 6.09507 8.00256L6.06511 8H0.166667C0.0746186 8 0 7.92538 0 7.83333V4.16667C0 4.07462 0.0746193 4 0.166667 4H6.5C6.59205 4 6.66667 3.92538 6.66667 3.83333V0.166667C6.66667 0.0746193 6.74129 0 6.83333 0H14.3333ZM6.83333 4C6.74129 4 6.66667 4.07462 6.66667 4.16667V11.8333C6.66667 11.9254 6.74129 12 6.83333 12H10.5C10.592 12 10.6667 11.9254 10.6667 11.8333V4.16667C10.6667 4.07462 10.592 4 10.5 4H6.83333Z" fill="#0033FF"/>
    </svg>
    <h1>MCP Server authenticated</h1>
    <p>You can close this tab</p>
  </div>
  <script>setTimeout(() => window.close(), 1000)</script>
</body>
</html>`)
    } else {
      res.writeHead(400, { "Content-Type": "text/plain" })
      res.end("Missing code or state parameter")
    }
  } else {
    res.writeHead(404, { "Content-Type": "text/plain" })
    res.end("Not found")
  }
})

server.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EADDRINUSE") {
    console.warn(
      `[Auth Server] Port ${AUTH_SERVER_PORT} is already in use; auth callback server is disabled for this process.`,
    )
    return
  }

  console.error("[Auth Server] Failed:", error)
})

server.listen(AUTH_SERVER_PORT, "127.0.0.1", () => {
  console.log(`[Auth Server] Listening on http://127.0.0.1:${AUTH_SERVER_PORT}`)
})

// Clean up stale lock files from crashed instances
// Returns true if locks were cleaned, false otherwise
function cleanupStaleLocks(): boolean {
  const userDataPath = app.getPath("userData")
  const lockPath = join(userDataPath, "SingletonLock")

  if (!existsSync(lockPath)) return false

  try {
    // SingletonLock is a symlink like "hostname-pid"
    const lockTarget = readlinkSync(lockPath)
    const match = lockTarget.match(/-(\d+)$/)
    if (match) {
      const pid = parseInt(match[1], 10)
      try {
        // Check if process is running (signal 0 doesn't kill, just checks)
        process.kill(pid, 0)
        // Process exists, lock is valid
        console.log("[App] Lock held by running process:", pid)
        return false
      } catch {
        // Process doesn't exist, clean up stale locks
        console.log("[App] Cleaning stale locks (pid", pid, "not running)")
        const filesToRemove = ["SingletonLock", "SingletonSocket", "SingletonCookie"]
        for (const file of filesToRemove) {
          const filePath = join(userDataPath, file)
          if (existsSync(filePath)) {
            try {
              unlinkSync(filePath)
            } catch (e) {
              console.warn("[App] Failed to remove", file, e)
            }
          }
        }
        return true
      }
    }
  } catch (e) {
    console.warn("[App] Failed to check lock file:", e)
  }
  return false
}

// Prevent multiple instances. Automation launch metadata must come from the
// incoming process because its environment is not visible to the primary app.
const singleInstanceLaunchData = buildSingleInstanceLaunchData(process.argv, process.env)
let gotTheLock = app.requestSingleInstanceLock(singleInstanceLaunchData)

if (!gotTheLock) {
  // Maybe stale lock - try cleanup and retry once
  const cleaned = cleanupStaleLocks()
  if (cleaned) {
    gotTheLock = app.requestSingleInstanceLock(singleInstanceLaunchData)
  }
  if (!gotTheLock) {
    app.quit()
  }
}

if (gotTheLock) {
  // Queue a cold-start directory before any renderer can ask to consume it.
  parseLaunchDirectory()

  // Handle second instance launch (also handles deep links on Windows/Linux)
  app.on("second-instance", (_event, commandLine, workingDirectory, additionalData) => {
    if (IS_HEADLESS_PERFORMANCE) return
    // Check for deep link in command line args
    const url = commandLine.find((arg) => arg.startsWith(`${PROTOCOL}://`))
    if (url) {
      handleDeepLink(url, "second-instance")
    }

    const dispatch = dispatchSecondInstanceLaunch({
      commandLine,
      defaultApp: Boolean(process.defaultApp),
      workingDirectory,
      additionalData:
        typeof additionalData === "object" &&
        additionalData !== null &&
        "flapstackNoFocus" in additionalData &&
        additionalData.flapstackNoFocus === true
          ? { flapstackNoFocus: true }
          : {},
      windows: getAllWindows(),
      createWindow: () => tryCreateWindowWithRendererChoice(),
      notifyBlocked: notifyNativeWorkbenchWindowCreationBlocked,
    })
    if (dispatch.blocked) {
      console.warn(`[App] Second-instance window creation blocked: ${dispatch.reason}`)
    }
    if (url) recordProtocolDispatch(dispatch.activated, getAllWindows().length)
  })

  app.on("before-quit", () => {
    setIsQuitting(true)
    stopSleepPrevention()
  })

  // App ready
  app.whenReady().then(async () => {
    traceStartupPhase("electron-ready")
    try {
      const stopRecords = await startProjectRecordsRuntime({
        userData: app.getPath("userData"),
        snapshotPath: app.isPackaged
          ? join(process.resourcesPath, "project-records-runtime.json.gz")
          : join(app.getAppPath(), "resources", "project-records-runtime.json.gz"),
      })
      app.once("will-quit", stopRecords)
    } catch (error) {
      // Keep the app usable, but explicit Records mode still blocks legacy writes.
      console.error("[Records] Startup failed; no fallback task store was opened:", error)
    }
    traceStartupPhase("records-settled")
    try {
      initDatabase()
    } catch (error) {
      console.error("[DB] Startup stopped before accepting runs:", error)
      if (!IS_ISOLATED_VERIFICATION && !IS_HEADLESS_PERFORMANCE)
        dialog.showErrorBox(
          "Flapstack could not open its database",
          "The database upgrade could not finish. Close other Flapstack processes and reopen the app.",
        )
      app.exit(1)
      return
    }
    traceStartupPhase("database-initialized")
    if (IS_HEADLESS_PERFORMANCE) app.dock?.hide()
    if (!IS_ISOLATED_VERIFICATION) {
      initializeSleepPrevention(() => ({
        agentWork: hasActiveAgentSessions() || hasActiveMainRuntimeRuns(),
        terminals: terminalManager.getLiveSessionCount(),
      }))
    }
    if (IS_CONTROL_DEV) {
      app.setName(APP_DISPLAY_NAME)
    }

    try {
      const migration = IS_ISOLATED_VERIFICATION
        ? { migrated: 0, deferred: 0 }
        : await migrateClaudeMcpSecretFiles()
      if (migration.migrated > 0) {
        console.info(`[MCP] Protected ${migration.migrated} plaintext credential bundle(s).`)
      }
      if (migration.deferred > 0) {
        console.warn(
          `[MCP] Deferred ${migration.deferred} credential migration(s) because secure persistence is unavailable.`,
        )
      }
    } catch (error) {
      console.error(
        "[MCP] Credential migration stopped; unprocessed config sources are unchanged:",
        error,
      )
    }

    traceStartupPhase("credential-migration-settled")

    // Register protocol handler (must be after app is ready)
    initialRegistration = registerProtocol()

    // Handle deep link on macOS (app already running)
    app.on("open-url", (event, url) => {
      console.log("[Protocol] open-url event received:", url)
      event.preventDefault()
      handleDeepLink(url, "open-url")
    })

    // Keep the Installed launcher and standalone Preview in separate taskbar groups.
    if (process.platform === "win32") {
      app.setAppUserModelId(
        installedWindowsLauncher
          ? WINDOWS_INSTALLED_APP_ID
          : IS_CONTROL_DEV
            ? "dev.flapstack.app.dev"
            : IS_PREVIEW
              ? "dev.flapstack.app.preview"
              : "dev.flapstack.app",
      )
      if (installedWindowsLauncher) {
        const launcherIcon = join(dirname(installedWindowsLauncher), "Flapstack.ico")
        setWindowsTaskbarDetails({
          appId: WINDOWS_INSTALLED_APP_ID,
          appIconPath: existsSync(launcherIcon) ? launcherIcon : installedWindowsLauncher,
          relaunchCommand: `"${installedWindowsLauncher}"`,
          relaunchDisplayName: "Flapstack",
        })
      }
    }

    console.log(`[App] Starting ${APP_DISPLAY_NAME}...`)

    // Verify protocol registration after app is ready
    // This helps diagnose first-install issues where the protocol isn't recognized yet
    verifyProtocolRegistration()

    // Get Claude Code version for About panel
    let claudeCodeVersion = "unknown"
    try {
      const isDev = !app.isPackaged
      const versionPath = isDev
        ? join(app.getAppPath(), "resources/bin/VERSION")
        : join(process.resourcesPath, "bin/VERSION")

      if (existsSync(versionPath)) {
        const versionContent = readFileSync(versionPath, "utf-8")
        claudeCodeVersion = versionContent.split("\n")[0]?.trim() || "unknown"
      }
    } catch (error) {
      console.warn("[App] Failed to read Claude Code version:", error)
    }

    // Set About panel options with Claude Code version
    app.setAboutPanelOptions({
      applicationName: APP_DISPLAY_NAME,
      applicationVersion: app.getVersion(),
      version: `Claude Code ${claudeCodeVersion}`,
      copyright: "Copyright © 2026 Flapstack contributors",
    })

    // Track devtools unlock state (hidden feature - 5 clicks on Beta tab)
    let devToolsUnlocked = false

    // Menu icons: PNG template for settings (auto light/dark via "Template" suffix),
    // macOS native SF Symbol for terminal
    const settingsMenuIcon = nativeImage.createFromPath(
      join(__dirname, "../../build/settingsTemplate.png"),
    )
    const terminalMenuIcon =
      process.platform === "darwin"
        ? nativeImage.createFromNamedImage("terminal")?.resize({ width: 12, height: 12 })
        : null

    // Function to build and set application menu
    const buildMenu = () => {
      // Show devtools menu item only in dev mode or when unlocked
      const showDevTools = !app.isPackaged || devToolsUnlocked
      const sendAppCommand = (command: AppCommand) => {
        const win = BrowserWindow.getFocusedWindow() ?? getWindow()
        if (win && !win.isDestroyed()) win.webContents.send(APP_COMMAND_CHANNEL, command)
      }
      const template: Electron.MenuItemConstructorOptions[] = [
        {
          label: APP_DISPLAY_NAME,
          submenu: [
            {
              label: `About ${APP_DISPLAY_NAME}`,
              click: () => app.showAboutPanel(),
            },
            { type: "separator" },
            {
              label: "Settings...",
              ...(settingsMenuIcon && { icon: settingsMenuIcon }),
              accelerator: "CmdOrCtrl+,",
              click: () => {
                const win = getWindow()
                if (win) {
                  win.webContents.send("shortcut:open-settings")
                }
              },
            },
            {
              label: "External Harness Connections…",
              accelerator: "CmdOrCtrl+Alt+Shift+M",
              click: async () => {
                try {
                  const { manageExternalMcpRegistration } =
                    await import("./lib/mcp-control/external-registration-menu")
                  await manageExternalMcpRegistration(
                    getDatabasePath(),
                    __dirname,
                    installedWindowsLauncher
                      ? {
                          configPath: join(dirname(installedWindowsLauncher), "launch-config.json"),
                          profilePath: app.getPath("userData"),
                        }
                      : undefined,
                  )
                } catch (error) {
                  dialog.showErrorBox(
                    "External harness connection",
                    error instanceof Error ? error.message : "Could not change this connection.",
                  )
                }
              },
            },
            ...(!IS_PREVIEW
              ? ([
                  { type: "separator" },
                  {
                    label: isCliInstalled()
                      ? "Uninstall 'flapstack' Command..."
                      : "Install 'flapstack' Command in PATH...",
                    ...(terminalMenuIcon && { icon: terminalMenuIcon }),
                    click: async () => {
                      const { dialog } = await import("electron")
                      if (isCliInstalled()) {
                        const result = await uninstallCli()
                        if (result.success) {
                          dialog.showMessageBox({
                            type: "info",
                            message: "CLI command uninstalled",
                            detail:
                              "The 'flapstack' command was removed. Any PATH entry that existed before installation was preserved.",
                          })
                          buildMenu()
                        } else {
                          dialog.showErrorBox(
                            "Uninstallation Failed",
                            result.error || "Unknown error",
                          )
                        }
                      } else {
                        const result = await installCli()
                        if (result.success) {
                          dialog.showMessageBox({
                            type: "info",
                            message: "CLI command installed",
                            detail:
                              "Open a new terminal, then use 'flapstack .' to open Flapstack in that directory.",
                          })
                          buildMenu()
                        } else {
                          dialog.showErrorBox(
                            "Installation Failed",
                            result.error || "Unknown error",
                          )
                        }
                      }
                    },
                  },
                ] satisfies Electron.MenuItemConstructorOptions[])
              : []),
            { type: "separator" },
            { role: "services" },
            { type: "separator" },
            { role: "hide" },
            { role: "hideOthers" },
            { role: "unhide" },
            { type: "separator" },
            {
              label: "Quit",
              accelerator: "CmdOrCtrl+Q",
              click: async () => {
                if (hasActiveAgentSessions()) {
                  const { dialog } = await import("electron")
                  const { response } = await dialog.showMessageBox({
                    type: "warning",
                    buttons: ["Cancel", "Quit Anyway"],
                    defaultId: 0,
                    cancelId: 0,
                    title: "Active Sessions",
                    message: "There are active agent sessions running.",
                    detail: "Quitting now will interrupt them. Are you sure you want to quit?",
                  })
                  if (response === 1) {
                    abortAllAgentSessions()
                    setIsQuitting(true)
                    app.quit()
                  }
                } else {
                  app.quit()
                }
              },
            },
          ],
        },
        {
          label: "File",
          submenu: [
            {
              label: "New Chat",
              accelerator: "CmdOrCtrl+N",
              click: () => {
                console.log("[Menu] New Chat clicked (Cmd+N)")
                const win = getWindow()
                if (win) {
                  console.log("[Menu] Sending shortcut:new-agent to renderer")
                  win.webContents.send("shortcut:new-agent")
                } else {
                  console.log("[Menu] No window found!")
                }
              },
            },
            {
              label: "New Window",
              accelerator: "CmdOrCtrl+Shift+N",
              click: () => {
                console.log("[Menu] New Window clicked (Cmd+Shift+N)")
                tryCreateWindowWithRendererChoice()
              },
            },
            { type: "separator" },
            {
              label: "Close Window",
              accelerator: "CmdOrCtrl+W",
              click: () => {
                const win = getWindow()
                if (win) {
                  win.close()
                }
              },
            },
          ],
        },
        {
          label: "Edit",
          submenu: [
            ...(process.platform === "darwin"
              ? ([
                  {
                    label: "Undo",
                    accelerator: "Cmd+Z",
                    click: () => sendAppCommand("history-undo"),
                  },
                  {
                    label: "Redo",
                    accelerator: "Cmd+Shift+Z",
                    click: () => sendAppCommand("history-redo"),
                  },
                ] satisfies Electron.MenuItemConstructorOptions[])
              : ([
                  { role: "undo" },
                  { role: "redo" },
                ] satisfies Electron.MenuItemConstructorOptions[])),
            { type: "separator" },
            { role: "cut" },
            { role: "copy" },
            { role: "paste" },
            { role: "selectAll" },
          ],
        },
        {
          label: "View",
          submenu: [
            // Cmd+R is disabled to prevent accidental page refresh
            // Cmd+Shift+R reloads but warns if there are active streams
            {
              label: "Force Reload",
              accelerator: "CmdOrCtrl+Shift+R",
              click: () => {
                const win = BrowserWindow.getFocusedWindow()
                if (!win) return
                if (hasActiveAgentSessions()) {
                  dialog
                    .showMessageBox(win, {
                      type: "warning",
                      buttons: ["Cancel", "Reload Anyway"],
                      defaultId: 0,
                      cancelId: 0,
                      title: "Active Sessions",
                      message: "There are active agent sessions running.",
                      detail:
                        "Reloading will interrupt them. The current progress will be saved. Are you sure you want to reload?",
                    })
                    .then(({ response }) => {
                      if (response === 1) {
                        abortAllAgentSessions()
                        win.webContents.reloadIgnoringCache()
                      }
                    })
                } else {
                  win.webContents.reloadIgnoringCache()
                }
              },
            },
            // Only show DevTools in dev mode or when unlocked via hidden feature
            ...(showDevTools ? [{ role: "toggleDevTools" as const }] : []),
            { type: "separator" },
            { role: "resetZoom" },
            { role: "zoomIn" },
            { role: "zoomOut" },
            { type: "separator" },
            { role: "togglefullscreen" },
          ],
        },
        ...(process.platform === "darwin"
          ? ([
              {
                label: "Go",
                submenu: [
                  {
                    label: "Back",
                    accelerator: "Cmd+[",
                    click: () => sendAppCommand("navigate-back"),
                  },
                  {
                    label: "Forward",
                    accelerator: "Cmd+]",
                    click: () => sendAppCommand("navigate-forward"),
                  },
                ],
              },
            ] satisfies Electron.MenuItemConstructorOptions[])
          : []),
        {
          label: "Window",
          submenu: [
            { role: "minimize" },
            { role: "zoom" },
            { type: "separator" },
            { role: "front" },
          ],
        },
        {
          role: "help",
          submenu: [
            {
              label: "Learn More",
              click: async () => {
                const { shell } = await import("electron")
                await shell.openExternal("https://flapstack.dev")
              },
            },
          ],
        },
      ]
      Menu.setApplicationMenu(Menu.buildFromTemplate(template))
      if (process.platform === "win32") {
        for (const window of BrowserWindow.getAllWindows()) {
          window.setAutoHideMenuBar(true)
          window.setMenuBarVisibility(false)
        }
      }
    }

    // macOS: Set dock menu (right-click on dock icon)
    if (process.platform === "darwin") {
      const dockIconPath = join(__dirname, "../../build/icon.png")
      if (existsSync(dockIconPath)) {
        const dockIcon = nativeImage.createFromBuffer(readFileSync(dockIconPath))
        if (!dockIcon.isEmpty()) {
          app.dock?.setIcon(dockIcon)
        }
      }

      const dockMenu = Menu.buildFromTemplate([
        {
          label: "New Window",
          click: () => {
            console.log("[Dock] New Window clicked")
            tryCreateWindowWithRendererChoice()
          },
        },
      ])
      app.dock?.setMenu(dockMenu)
    }

    // Unlock devtools and rebuild menu (called from renderer via IPC)
    const unlockDevTools = () => {
      if (!devToolsUnlocked) {
        devToolsUnlocked = true
        console.log("[App] DevTools unlocked via hidden feature")
        buildMenu()
      }
    }

    // Expose unlockDevTools globally for IPC handler
    ;(global as any).__unlockDevTools = unlockDevTools

    // Build initial menu
    buildMenu()

    // Initialize auth manager (uses singleton from auth-manager module)
    authManager = initAuthManager(!!process.env.ELECTRON_RENDERER_URL)
    console.log("[App] Auth manager initialized")

    // Load durable consent before constructing any hosted analytics client.
    loadAnalyticsConsent()
    await initAnalytics().catch((error) => {
      console.warn("[Analytics] Hosted client initialization failed:", error)
    })

    // Track app opened without hosted account identity.
    trackAppOpened()

    traceStartupPhase("required-startup-begin")
    const startupReady = await runRequiredStartup({
      initialize: async () => {
        const releasePortability = await beginExclusivePortabilityOperation()
        let portabilityRecovery: Awaited<ReturnType<typeof recoverInterruptedImports>>
        try {
          portabilityRecovery = await recoverInterruptedImports(
            join(app.getPath("userData"), "data", "portability"),
            getDatabasePath(),
            {
              beforeApply: () => beginDatabaseMaintenance("portability-startup-recovery"),
              afterApply: () => endDatabaseMaintenance("portability-startup-recovery"),
            },
          )
        } finally {
          releasePortability()
        }
        traceStartupPhase("portability-recovery-complete")
        const recovered = portabilityRecovery.filter((entry) => entry.action === "rolled-back")
        if (recovered.length > 0) {
          console.warn(
            `[Portability] Recovered ${recovered.length} interrupted import operation(s).`,
          )
        }
        mobileControlRuntime = createAppMobileControlRuntime()
        setAppMobileControlRuntime(mobileControlRuntime)
        registerDatabaseMaintenanceParticipant("mobile-control", {
          pause: async () => {
            await mobileBridgeService?.stop("database-maintenance")
            mobileControlRuntime?.stop()
            mobileControlRuntime = null
            setAppMobileControlRuntime(null)
          },
          resume: async () => {
            mobileControlRuntime = createAppMobileControlRuntime()
            setAppMobileControlRuntime(mobileControlRuntime)
            await mobileBridgeService?.startFromSettings()
          },
        })
        console.log("[App] Database initialized")
      },
      continueStartup: async () => {
        traceStartupPhase("required-startup-complete")
        await runIsolatedStartupTasks(
          [
            {
              name: "Voice history reconciliation",
              run: reconcileVoiceHistory,
            },
            {
              name: "Product MCP invalidation bridge",
              run: async () => {
                productMcpInvalidationBridge = await startProductMcpRuntime(
                  getDatabasePath(),
                  (payload) => {
                    if (payload.domains.includes("runs") && pendingRunTimer)
                      wakePendingRunScheduler?.()
                    mobileControlRuntime?.ingestInvalidation(payload)
                    broadcastProductInvalidationToWindows(payload, BrowserWindow.getAllWindows())
                  },
                )
              },
            },
            {
              name: "Mobile bridge",
              run: async () => {
                mobileBridgeService = createDefaultMobileBridgeService({
                  onRequest: (request, response) => {
                    if (!mobileControlRuntime) {
                      response.writeHead(503, {
                        "cache-control": "no-store",
                        "content-length": "0",
                      })
                      response.end()
                      return
                    }
                    return mobileControlRuntime.handleRequest(request, response)
                  },
                  onWebSocket: (session) => {
                    if (!mobileControlRuntime) {
                      session.close(1013, "database-maintenance")
                      return
                    }
                    mobileControlRuntime.handleWebSocket(session)
                  },
                })
                setAppMobileBridgeService(mobileBridgeService)
                await mobileBridgeService.startFromSettings()
              },
            },
            {
              name: "Dev MCP server",
              run: async () => {
                const devMcpInput = {
                  enabled: isDevTestControlEnabled(IS_CONTROL_DEV, IS_PREVIEW),
                  userDataPath: app.getPath("userData"),
                  checkout: app.getAppPath(),
                  profile: basename(app.getPath("userData")),
                  rendererUrl: process.env.ELECTRON_RENDERER_URL,
                }
                devMcpServer = await startDevMcpServer(devMcpInput)
                registerDatabaseMaintenanceParticipant("dev-mcp-server", {
                  pause: async () => {
                    await devMcpServer?.stop()
                    devMcpServer = null
                  },
                  resume: async () => {
                    devMcpServer = await startDevMcpServer(devMcpInput)
                  },
                })
              },
            },
            {
              name: "Interrupted MCP run recovery",
              run: () => {
                const databasePath = getDatabasePath()
                return recoverInterruptedMcpRuns(
                  databasePath,
                  getMainRuntimeLaunchService(databasePath),
                )
              },
            },
            {
              name: "Multi-agent operations projection and control recovery",
              run: () => {
                if (!isBetaFeatureEnabled("orchestration")) return
                initializeOrchestrationBetaServices()
              },
            },
            {
              name: "Automation services",
              run: async () => {
                registerDatabaseMaintenanceParticipant("automation-services", {
                  pause: async () => {
                    await automationBetaTransition
                    await stopAutomationBetaServices()
                  },
                  resume: async () => {
                    if (isBetaFeatureEnabled("automations")) await startAutomationBetaServices()
                  },
                })
                if (!isBetaFeatureEnabled("automations")) return
                await startAutomationBetaServices()
              },
            },
            {
              name: "Operation workspace reconciliation",
              run: () => {
                if (!isBetaFeatureEnabled("savedWorkspaces")) return
                initializeOperationWorkspaceBetaServices()
              },
            },
            {
              name: "Pending run scheduler",
              run: () => {
                const databasePath = getDatabasePath()
                const runtimeLaunchService = getMainRuntimeLaunchService(databasePath)
                const pendingRunLauncher = runtimeLaunchService.launch
                const orchestrationService = createAgentOrchestrationService(databasePath)
                const runtimeComposition = new CrossProviderDelegationService(
                  databasePath,
                  runtimeLaunchService,
                )
                let nextRuntimeCompositionRecoveryAt = 0
                let runtimeCompositionRecoveryPending = true
                const launchPendingRuns = async () => {
                  if (pendingRunDrainActive) return
                  pendingRunDrainActive = true
                  try {
                    if (
                      runtimeCompositionRecoveryPending &&
                      Date.now() >= nextRuntimeCompositionRecoveryAt
                    ) {
                      nextRuntimeCompositionRecoveryAt = Date.now() + 5_000
                      const recovery = await runtimeComposition.recoverRunningAttempts()
                      const schedule = nextRuntimeRecoverySchedule(recovery, Date.now())
                      runtimeCompositionRecoveryPending = schedule.pending
                      nextRuntimeCompositionRecoveryAt = schedule.nextAttemptAt
                      if (recovery.failed > 0) {
                        console.error(
                          `[App] ${recovery.failed}/${recovery.attempted} Runtime composition recoveries failed.`,
                        )
                      }
                      if (!schedule.pending && recovery.quarantined > 0) {
                        console.error(
                          `[App] ${recovery.quarantined} Runtime composition attempt(s) stayed running after repeated failed recovery; retrying on the next app start.`,
                        )
                      }
                    }
                    if (isBetaFeatureEnabled("orchestration")) {
                      initializeOrchestrationBetaServices()
                      orchestrationService.tickAll()
                    }
                    if (isBetaFeatureEnabled("orchestration") && !workflowAdvanceActive) {
                      workflowAdvanceActive = true
                      void advancePendingWorkflows(databasePath)
                        .then((result) => {
                          if (result.failed > 0)
                            console.error(
                              `[App] ${result.failed}/${result.attempted} workflow advances failed.`,
                            )
                        })
                        .catch((error) => console.error("[App] Workflow advance failed:", error))
                        .finally(() => {
                          workflowAdvanceActive = false
                        })
                    }
                    if (isBetaFeatureEnabled("orchestration")) {
                      for (const request of orchestrationService.listCancellationRequests()) {
                        const handled = await runtimeLaunchService.cancel(
                          request.runId,
                          "orchestration-cancelled",
                        )
                        if (handled) {
                          orchestrationService.acknowledgeCancellationRequest(request.runId)
                        }
                      }
                    }
                    const usageDatabase = initDatabase()
                    for (const request of stopRunningRunsOverUsageBudget(usageDatabase)) {
                      const handled = await runtimeLaunchService.cancel(
                        request.runId,
                        "usage-budget-exceeded",
                      )
                      if (handled) recordRunningRunUsageBudgetStop(usageDatabase, request)
                    }
                    advanceChatWaits(getSqliteDatabase())
                    await drainPendingMcpRuns(databasePath, pendingRunLauncher)
                  } catch (error) {
                    console.error("[App] Pending run launch failed:", error)
                  } finally {
                    pendingRunDrainActive = false
                  }
                }
                wakePendingRunScheduler = () => void launchPendingRuns()
                const resumePendingRunScheduler = () => {
                  if (!pendingRunTimer)
                    pendingRunTimer = setInterval(() => void launchPendingRuns(), 500)
                }
                registerDatabaseMaintenanceParticipant("pending-run-scheduler", {
                  pause: abortAndWaitForAgentSessions,
                  resume: resumePendingRunScheduler,
                })
                resumePendingRunScheduler()
                void launchPendingRuns()
              },
            },
            {
              name: "Visual artifact retention cleanup",
              run: () => {
                const cleanup = () =>
                  withDatabaseOperation(() =>
                    new VisualArtifactStore(
                      getSqliteDatabase(),
                      join(app.getPath("userData"), "visual-artifacts"),
                    ).cleanupExpired(),
                  ).catch((error) =>
                    console.warn("[Visual Capture] Retention cleanup failed:", error),
                  )
                const pause = () => {
                  if (visualRetentionTimer) clearInterval(visualRetentionTimer)
                  visualRetentionTimer = null
                }
                const resume = () => {
                  if (!visualRetentionTimer) {
                    visualRetentionTimer = setInterval(() => void cleanup(), 6 * 60 * 60 * 1_000)
                  }
                }
                registerDatabaseMaintenanceParticipant("visual-artifact-retention", {
                  pause,
                  resume,
                })
                resume()
                void cleanup()
              },
            },
            {
              name: "Usage startup catch-up",
              run: () => {
                if (IS_ISOLATED_VERIFICATION) return
                void withDatabaseOperation(() =>
                  runStartupCatchUp({
                    db: initDatabase(),
                    getSecret: getAppUsageSecret,
                  }),
                ).catch((error) => console.warn("[Usage] Startup catch-up failed:", error))
              },
            },
          ],
          (name, error) => console.error(`[App] ${name} failed:`, error),
        )
        let previousBetaSettings = getBetaFeatureSettings()
        unsubscribeBetaFeatureSettings = subscribeBetaFeatureSettings((settings) => {
          if (settings.automations !== previousBetaSettings.automations) {
            queueAutomationBetaTransition(settings.automations)
          }
          if (settings.orchestration && !previousBetaSettings.orchestration) {
            initializeOrchestrationBetaServices()
          }
          if (settings.savedWorkspaces && !previousBetaSettings.savedWorkspaces) {
            initializeOperationWorkspaceBetaServices()
          }
          previousBetaSettings = settings
        })
        traceStartupPhase("window-restore-begin")
        restoreWorkbenchWindows()
        traceStartupPhase("window-restore-enqueued")
      },
      cleanup: async () => {
        if (pendingRunTimer) clearInterval(pendingRunTimer)
        pendingRunTimer = null
        unsubscribeBetaFeatureSettings?.()
        unsubscribeBetaFeatureSettings = null
        await automationBetaTransition
        await stopAutomationBetaServices()
        await devMcpServer?.stop()
        devMcpServer = null
        await productMcpInvalidationBridge?.stop()
        productMcpInvalidationBridge = null
        await mobileBridgeService?.stop("startup-cleanup")
        mobileBridgeService = null
        setAppMobileBridgeService(null)
        mobileControlRuntime?.stop()
        mobileControlRuntime = null
        setAppMobileControlRuntime(null)
        closeDatabase()
      },
      exit: (code) => app.exit(code),
      report: (error) => {
        console.error("[App] Failed required startup:", error)
        if (IS_HEADLESS_PERFORMANCE) return
        const notice = describeRequiredStartupFailure(error, getDatabasePath())
        dialog.showMessageBoxSync({
          type: "error",
          title: notice.title,
          message: notice.message,
          detail: notice.detail,
          buttons: ["Quit"],
          defaultId: 0,
          noLink: true,
        })
      },
    })
    if (!startupReady) return
    void import("./lib/checkpoint-preparation")
      .then(({ sweepAbandonedCheckpointPreparations }) =>
        sweepAbandonedCheckpointPreparations(dirname(getDatabasePath())),
      )
      .catch(() => {})

    // Hosted auto-update is disabled for local-first Flapstack builds.

    // Warm up MCP cache 3 seconds after startup (background, non-blocking)
    // This populates the cache so all future sessions can use filtered MCP servers
    setTimeout(async () => {
      if (IS_ISOLATED_VERIFICATION) return
      try {
        const results = await Promise.allSettled([
          getAllMcpConfigHandler(),
          getAllCodexMcpConfigHandler(),
        ])

        if (results[0].status === "rejected") {
          console.error("[App] Claude MCP warmup failed:", results[0].reason)
        }
        if (results[1].status === "rejected") {
          console.error("[App] Codex MCP warmup failed:", results[1].reason)
        }
      } catch (error) {
        console.error("[App] MCP warmup failed:", error)
      }
    }, 3000)

    // Handle deep link from app launch (Windows/Linux)
    const deepLinkUrl = process.argv.find((arg) => arg.startsWith(`${PROTOCOL}://`))
    if (deepLinkUrl) {
      handleDeepLink(deepLinkUrl, "initial-argv")
    }

    // macOS: Re-create window when dock icon is clicked
    app.on("activate", () => {
      if (IS_HEADLESS_PERFORMANCE) return
      if (BrowserWindow.getAllWindows().length === 0) {
        restoreNextDormantWorkbenchWindow() ?? tryCreateWindowWithRendererChoice()
      }
    })
  })

  // Quit when all windows are closed (except on macOS)
  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") {
      app.quit()
    }
  })

  // Electron does not await async event listeners. Hold quit until one guarded
  // shutdown promise has finished, with SQLite closed only after stream
  // finalizers and services can no longer write to it.
  installBeforeQuitShutdown({
    app,
    shutdown: () =>
      runAppShutdown({
        persistProviderSessions: abortAndWaitForAgentSessions,
        cancelPendingOAuth: () => cancelAllPendingOAuth(),
        stopAutomationScheduler: async () => {
          unsubscribeBetaFeatureSettings?.()
          unsubscribeBetaFeatureSettings = null
          await automationBetaTransition
          await stopAutomationBetaServices()
        },
        stopDevMcpServer: async () => {
          await devMcpServer?.stop()
          devMcpServer = null
        },
        stopProductMcpBridge: async () => {
          await productMcpInvalidationBridge?.stop()
          productMcpInvalidationBridge = null
        },
        stopMobileBridge: async () => {
          await mobileBridgeService?.stop("app-quit")
          mobileBridgeService = null
          setAppMobileBridgeService(null)
          mobileControlRuntime?.stop()
          mobileControlRuntime = null
          setAppMobileControlRuntime(null)
        },
        closeProjectVaultWatchers: () =>
          Promise.all([
            closeProjectVaultGraphWatchers(initDatabase()),
            closeAgentPersonalityWatchers(),
          ]).then(() => undefined),
        purgePendingVisualCaptures: shutdownAppVisualCapturePendingStore,
        cleanupGitWatchers,
        shutdownAnalytics,
        closeDatabase,
      }),
    reportError: (error) => console.error("[App] Shutdown error:", error),
  })

  // Handle uncaught exceptions
  process.on("uncaughtException", (error) => {
    console.error("[App] Uncaught exception:", error)
  })

  process.on("unhandledRejection", (reason, promise) => {
    console.error("[App] Unhandled rejection at:", promise, "reason:", reason)
  })
}
