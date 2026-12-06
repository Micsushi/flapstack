export const TERMINAL_FLUSH_MS = 8

export const TERMINAL_FLUSH_BYTES = 32 * 1024

export interface TerminalOutputBatcher {
  push: (data: string) => void
  flush: () => void
  dispose: () => void
}

export function createTerminalOutputBatcher(
  onFlush: (data: string) => void,
  options: { flushMs?: number; maxBytes?: number } = {},
): TerminalOutputBatcher {
  const flushMs = options.flushMs ?? TERMINAL_FLUSH_MS
  const maxBytes = options.maxBytes ?? TERMINAL_FLUSH_BYTES

  let pending: string[] = []
  let pendingLength = 0
  let flushTimer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = () => {
    if (flushTimer !== null) {
      clearTimeout(flushTimer)
      flushTimer = null
    }
  }

  const flush = () => {
    clearTimer()
    if (pendingLength === 0) return
    const data = pending.length === 1 ? pending[0] : pending.join("")
    pending = []
    pendingLength = 0
    onFlush(data)
  }

  return {
    push: (data: string) => {
      if (data.length === 0) return
      pending.push(data)
      pendingLength += data.length
      if (pendingLength >= maxBytes) {
        flush()
        return
      }
      if (flushTimer === null) {
        flushTimer = setTimeout(flush, flushMs)
      }
    },
    flush,
    dispose: () => {
      clearTimer()
      pending = []
      pendingLength = 0
    },
  }
}
