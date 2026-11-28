/** Path-free phase timestamps for supervised launch diagnosis. */
export function isStartupTraceEnabled(): boolean {
  return process.env.FLAPSTACK_STARTUP_TRACE === "1"
}

export function traceStartupPhase(phase: string, windowId?: number): void {
  if (!isStartupTraceEnabled()) return
  console.info(
    "[StartupTrace]",
    JSON.stringify({ phase, atEpochMs: performance.timeOrigin + performance.now(), windowId }),
  )
}
