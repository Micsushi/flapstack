import type { UsageEngine } from "./engine"
import { getUsageSettings } from "./settings"

export interface SchedulerOptions {
  getCadenceSeconds?: () => number
  onTickError?: (err: unknown) => void
  onTickComplete?: () => void
}

export class UsageScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null
  private running = false
  private stopped = false

  constructor(
    private readonly engine: UsageEngine,
    private readonly options: SchedulerOptions = {},
  ) {}

  private cadenceMs(): number {
    const seconds = this.options.getCadenceSeconds?.() ?? getUsageSettings().cadenceSeconds
    return Math.max(30, seconds) * 1000
  }

  start(): void {
    if (this.timer || this.running) return
    this.stopped = false
    this.scheduleNext(0)
  }

  stop(): void {
    this.stopped = true
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
  }

  async stopAndWait(): Promise<void> {
    this.stop()
    while (this.running) await new Promise<void>((resolve) => setTimeout(resolve, 10))
  }

  private scheduleNext(delayMs: number): void {
    if (this.stopped) return
    this.timer = setTimeout(() => void this.tick(), delayMs)
  }

  async tick(): Promise<void> {
    if (this.running || this.stopped) return
    if (this.timer) {
      clearTimeout(this.timer)
      this.timer = null
    }
    this.running = true
    try {
      await this.engine.runOnce("poll")
      this.options.onTickComplete?.()
    } catch (err) {
      this.options.onTickError?.(err)
    } finally {
      this.running = false
      this.scheduleNext(this.cadenceMs())
    }
  }
}
