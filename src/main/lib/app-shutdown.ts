type BeforeQuitEvent = {
  preventDefault(): void
}

export type QuitApp = {
  on(event: "before-quit", listener: (event: BeforeQuitEvent) => void): void
  exit(code?: number): void
}

export type AppShutdownSteps = {
  persistProviderSessions(): void | Promise<void>
  cancelPendingOAuth(): void | Promise<void>
  stopAutomationScheduler(): void | Promise<void>
  stopDevMcpServer(): void | Promise<void>
  stopProductMcpBridge(): void | Promise<void>
  stopMobileBridge(): void | Promise<void>
  closeProjectVaultWatchers(): void | Promise<void>
  purgePendingVisualCaptures?(): void | Promise<void>
  cleanupGitWatchers(): void | Promise<void>
  shutdownAnalytics(): void | Promise<void>
  drainTerminals?(): void | Promise<void>
  closeDatabase(): void | Promise<void>
}

export type ShutdownWaitOptions = {
  isIdle: () => boolean
  timeoutMs: number
  pollMs?: number
  now?: () => number
  sleep?: (milliseconds: number) => Promise<void>
}

export type AbortAndWaitOptions = ShutdownWaitOptions & {
  abort(): void
}

export async function waitForShutdownIdle(options: ShutdownWaitOptions): Promise<boolean> {
  const now = options.now ?? Date.now
  const sleep =
    options.sleep ??
    ((milliseconds: number) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, milliseconds)
      }))
  const deadline = now() + options.timeoutMs

  while (!options.isIdle()) {
    if (now() >= deadline) return false
    await sleep(Math.min(options.pollMs ?? 10, Math.max(0, deadline - now())))
  }
  return true
}

export async function abortAndWaitForShutdownIdle(options: AbortAndWaitOptions): Promise<boolean> {
  options.abort()
  return waitForShutdownIdle(options)
}

export async function runAppShutdown(steps: AppShutdownSteps): Promise<void> {
  const errors: unknown[] = []
  const run = async (step: () => void | Promise<void>) => {
    try {
      await step()
    } catch (error) {
      errors.push(error)
    }
  }

  await run(steps.persistProviderSessions)
  await run(steps.cancelPendingOAuth)
  await run(steps.stopAutomationScheduler)
  await run(steps.stopDevMcpServer)
  await run(steps.stopProductMcpBridge)
  await run(steps.stopMobileBridge)
  await run(steps.closeProjectVaultWatchers)
  await run(steps.purgePendingVisualCaptures ?? (() => undefined))
  await run(steps.cleanupGitWatchers)
  await run(steps.shutdownAnalytics)
  if (steps.drainTerminals) await run(steps.drainTerminals)
  await run(steps.closeDatabase)

  if (errors.length > 0) throw new AggregateError(errors, "Application shutdown was incomplete")
}

const shuttingDownApps = new WeakSet<QuitApp>()

export function isAppShutdownStarted(app: QuitApp): boolean {
  return shuttingDownApps.has(app)
}

export function installBeforeQuitShutdown(input: {
  app: QuitApp
  shutdown: () => Promise<void>
  reportError?: (error: unknown) => void
}): void {
  const shutdown = async () => {
    try {
      await input.shutdown()
    } catch (error) {
      try {
        input.reportError?.(error)
      } catch (reportingError) {
        console.error("[App] Could not report shutdown failure:", reportingError)
      }
      input.app.exit(1)
      return
    }

    input.app.exit(0)
  }

  input.app.on("before-quit", (event) => {
    event.preventDefault()
    if (isAppShutdownStarted(input.app)) return
    shuttingDownApps.add(input.app)
    shutdown().catch((error) => {
      console.error("[App] Could not exit after shutdown", error)
    })
  })
}
