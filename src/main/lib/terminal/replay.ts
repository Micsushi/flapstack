import { randomUUID } from "node:crypto"
import { Terminal, type ITerminalAddon } from "@xterm/headless"
import { SerializeAddon } from "@xterm/addon-serialize"
import { createTerminalOutputBatcher } from "./output-batcher"
import {
  MAX_TERMINAL_COLS,
  MAX_TERMINAL_ROWS,
  type TerminalReplayEvent,
  type TerminalReplayPayload,
} from "../../../shared/terminal-replay"

const MAX_QUEUED_BYTES = 4 * 1024 * 1024
const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024
const MAX_SUBSCRIBERS = 8
const SCROLLBACK_ROWS = 10_000
const PARK_IDLE_MS = 5000
const MIN_PARK_CELLS = 4800
const MAX_PARK_HISTORY_BYTES = 4 * 1024
const MAX_PARK_HISTORY_OPS = 8

type ReplayOperation =
  | { type: "data"; data: string }
  | { type: "resize"; cols: number; rows: number }
  | { type: "clear" }

type LiveTerminal = { terminal: Terminal; serializer: SerializeAddon }

type Subscriber = {
  next: (event: TerminalReplayEvent) => void
  error: (error: Error) => void
  complete: () => void
  deliveryId: number
  pending: boolean
  dirty: boolean
  scheduled: boolean
  canStream: boolean
  timer?: ReturnType<typeof setTimeout>
}

export class TerminalReplay {
  private retain?: (value: { data: string; cols: number; rows: number }) => void
  private retainTimer?: ReturnType<typeof setTimeout>
  private live: LiveTerminal | undefined
  private parkTimer?: ReturnType<typeof setTimeout>
  private history: ReplayOperation[] | undefined
  private historyBytes = 0
  private jobs: Array<(live: LiveTerminal) => Promise<void> | void> = []
  private running = false
  private disposed = false
  private failure: Error | null = null
  private queuedBytes = 0
  private paused = false
  private subscribers = new Map<string, Subscriber>()
  private exit: { type: "exit"; exitCode: number; signal?: number } | null = null
  private ending = false
  private batcher = createTerminalOutputBatcher((data) => this.queueData(data))

  constructor(
    private readonly initialCols: number,
    private readonly initialRows: number,
    private readonly flow: { pause: () => void; resume: () => void },
  ) {
    assertTerminalGeometry(initialCols, initialRows)
    this.live = this.createTerminal()
    if (initialCols * initialRows >= MIN_PARK_CELLS) this.history = []
  }

  private createTerminal(): LiveTerminal {
    const terminal = new Terminal({
      cols: this.initialCols,
      rows: this.initialRows,
      scrollback: SCROLLBACK_ROWS,
      allowProposedApi: true,
    })
    const serializer = new SerializeAddon()
    terminal.loadAddon(serializer as unknown as ITerminalAddon)
    return { terminal, serializer }
  }

  private remember(operation: ReplayOperation): void {
    if (!this.history) return
    const cost = 32 + (operation.type === "data" ? operation.data.length * 2 : 0)
    if (
      this.history.length === MAX_PARK_HISTORY_OPS ||
      this.historyBytes + cost > MAX_PARK_HISTORY_BYTES
    ) {
      this.history = undefined
      this.cancelPark()
      return
    }
    this.historyBytes += cost
    this.history.push(operation)
  }

  private cancelPark(): void {
    if (this.parkTimer) clearTimeout(this.parkTimer)
    this.parkTimer = undefined
  }

  private schedulePark(): void {
    if (
      !this.history ||
      !this.live ||
      this.parkTimer ||
      this.retainTimer ||
      this.subscribers.size ||
      this.running ||
      this.disposed ||
      this.failure ||
      this.ending
    )
      return
    this.parkTimer = setTimeout(() => {
      this.parkTimer = undefined
      this.batcher.flush()
      if (
        !this.history ||
        !this.live ||
        this.retainTimer ||
        this.subscribers.size ||
        this.running ||
        this.disposed ||
        this.failure ||
        this.ending
      )
        return
      this.live.terminal.dispose()
      this.live = undefined
    }, PARK_IDLE_MS)
    this.parkTimer.unref()
  }

  private async restore(): Promise<void> {
    const history = this.history
    this.history = undefined
    if (!history) throw new Error("Parked terminal history is unavailable.")
    const live = this.createTerminal()
    const chunks: string[] = []
    const flushChunks = async () => {
      const last = chunks.pop()
      if (last === undefined) return
      for (const data of chunks) live.terminal.write(data)
      chunks.length = 0
      await new Promise<void>((resolve) => live.terminal.write(last, resolve))
    }
    try {
      for (const operation of history) {
        if (this.disposed || this.failure) return
        if (operation.type === "data") {
          chunks.push(operation.data)
        } else {
          await flushChunks()
          if (this.disposed || this.failure) return
          if (operation.type === "resize") live.terminal.resize(operation.cols, operation.rows)
          else live.terminal.clear()
        }
      }
      await flushChunks()
      if (!this.disposed && !this.failure) this.live = live
    } finally {
      if (this.live !== live) live.terminal.dispose()
    }
  }

  write(data: string): void {
    if (!this.disposed && !this.failure && !this.ending) this.batcher.push(data)
  }

  retainOutput(save: NonNullable<TerminalReplay["retain"]>): void {
    this.retain = save
    this.scheduleRetention()
  }

  async flushRetainedOutput(): Promise<void> {
    if (!this.retain || this.disposed || this.failure) return
    this.batcher.flush()
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(resolve, 1000)
      this.enqueue(() => {
        this.saveOutput()
        clearTimeout(timeout)
        resolve()
      })
    })
  }

  private scheduleRetention(): void {
    if (!this.retain || this.retainTimer) return
    this.retainTimer = setTimeout(() => {
      this.retainTimer = undefined
      this.enqueue(() => this.saveOutput())
    }, 1000)
    this.retainTimer.unref()
  }

  private saveOutput(): void {
    const live = this.live
    if (!this.retain || !live) return
    try {
      this.retain({
        data: live.serializer.serialize({ scrollback: 1000 }),
        cols: live.terminal.cols,
        rows: live.terminal.rows,
      })
    } catch (error) {
      console.warn("[Terminal] Could not snapshot retained output:", error)
    }
  }

  private queueData(data: string): void {
    const bytes = Buffer.byteLength(data)
    if (this.queuedBytes + bytes > MAX_QUEUED_BYTES) {
      this.fail(
        new Error(
          "Terminal recovery exceeded its input limit. Restart this terminal to restore recovery.",
        ),
      )
      return
    }
    this.queuedBytes += bytes
    if (this.queuedBytes >= 256 * 1024 && !this.paused) {
      try {
        this.flow.pause()
        this.paused = true
      } catch {}
    }
    this.enqueue(
      (live) =>
        new Promise<void>((resolve) => {
          live.terminal.write(data, () => {
            this.remember({ type: "data", data })
            this.queuedBytes -= bytes
            if (this.paused && this.queuedBytes < 64 * 1024) this.resume()
            this.broadcast({ type: "data", data })
            this.scheduleRetention()
            resolve()
          })
        }),
    )
  }

  resize(cols: number, rows: number): void {
    assertTerminalGeometry(cols, rows)
    this.batcher.flush()
    this.enqueue(({ terminal }) => {
      terminal.resize(cols, rows)
      this.remember({ type: "resize", cols, rows })
      this.scheduleRetention()
      this.invalidateSubscribers()
    })
  }

  clear(): void {
    this.batcher.flush()
    this.enqueue(({ terminal }) => {
      terminal.clear()
      this.remember({ type: "clear" })
      this.saveOutput()
      this.invalidateSubscribers()
    })
  }

  finish(exitCode: number, signal?: number): void {
    this.batcher.flush()
    this.ending = true
    this.enqueue(() => {
      this.exit = { type: "exit", exitCode, signal }
      this.saveOutput()
      for (const [id, subscriber] of this.subscribers) {
        if (!subscriber.pending && !subscriber.dirty) this.deliver(id, subscriber, this.exit!)
      }
    })
  }

  subscribe(observer: Pick<Subscriber, "next" | "error" | "complete">): () => void {
    if (this.disposed || this.failure) {
      observer.error(this.failure ?? new Error("Terminal recovery is closed."))
      return () => {}
    }
    if (this.subscribers.size >= MAX_SUBSCRIBERS) {
      observer.error(new Error("Too many views are attached to this terminal."))
      return () => {}
    }
    const id = randomUUID()
    const subscriber: Subscriber = {
      ...observer,
      deliveryId: 0,
      pending: false,
      dirty: true,
      scheduled: true,
      canStream: false,
    }
    this.subscribers.set(id, subscriber)
    this.batcher.flush()
    this.snapshot(id, subscriber)
    return () => this.remove(id)
  }

  acknowledge(subscriptionId: string, deliveryId: number): void {
    const subscriber = this.subscribers.get(subscriptionId)
    if (!subscriber?.pending || subscriber.deliveryId !== deliveryId) return
    subscriber.pending = false
    if (subscriber.timer) clearTimeout(subscriber.timer)
    subscriber.timer = undefined
    if (subscriber.dirty) {
      this.scheduleSnapshot(subscriptionId, subscriber)
    } else if (this.exit) this.deliver(subscriptionId, subscriber, this.exit)
  }

  private scheduleSnapshot(id: string, subscriber: Subscriber): void {
    if (subscriber.scheduled) return
    subscriber.scheduled = true
    subscriber.timer = setTimeout(() => {
      subscriber.timer = undefined
      this.snapshot(id, subscriber)
    }, 100)
    subscriber.timer.unref()
  }

  private snapshot(id: string, subscriber: Subscriber): void {
    subscriber.scheduled = true
    this.enqueue(({ terminal, serializer }) => {
      if (this.subscribers.get(id) !== subscriber) return
      const data = serializer.serialize()
      if (Buffer.byteLength(data) > MAX_SNAPSHOT_BYTES) {
        this.remove(id)
        subscriber.error(new Error("Terminal screen exceeds the recovery size limit."))
        return
      }
      subscriber.dirty = false
      subscriber.scheduled = false
      subscriber.canStream = canStreamAfterTerminalSnapshot(terminal)
      this.deliver(id, subscriber, {
        type: "snapshot",
        data,
        cols: terminal.cols,
        rows: terminal.rows,
      })
    })
  }

  private broadcast(payload: TerminalReplayPayload): void {
    for (const [id, subscriber] of this.subscribers) {
      if (subscriber.pending || subscriber.scheduled) subscriber.dirty = true
      else if (!subscriber.canStream) {
        subscriber.dirty = true
        this.scheduleSnapshot(id, subscriber)
      } else this.deliver(id, subscriber, payload)
    }
  }

  private invalidateSubscribers(): void {
    for (const [id, subscriber] of this.subscribers) {
      subscriber.dirty = true
      if (!subscriber.pending && !subscriber.scheduled) this.snapshot(id, subscriber)
    }
  }

  private deliver(id: string, subscriber: Subscriber, payload: TerminalReplayPayload): void {
    if (this.subscribers.get(id) !== subscriber) return
    subscriber.pending = true
    subscriber.deliveryId++
    subscriber.timer = setTimeout(() => {
      this.remove(id)
      subscriber.error(
        new Error("Terminal view stopped acknowledging output. Reopen the view to recover."),
      )
    }, 30_000)
    subscriber.timer.unref()
    try {
      if (payload.type === "exit") this.remove(id)
      subscriber.next({ ...payload, subscriptionId: id, deliveryId: subscriber.deliveryId })
      if (payload.type === "exit") subscriber.complete()
    } catch {
      this.remove(id)
    }
  }

  private enqueue(job: (live: LiveTerminal) => Promise<void> | void): void {
    if (this.disposed || this.failure) return
    this.cancelPark()
    if (this.jobs.length >= 4096) {
      this.fail(new Error("Terminal recovery exceeded its operation limit."))
      return
    }
    this.jobs.push(job)
    if (!this.running) {
      this.drain().catch(() =>
        console.warn("Could not finish processing terminal recovery output."),
      )
    }
  }

  private async drain(): Promise<void> {
    this.running = true
    try {
      while (!this.disposed && !this.failure && this.jobs.length) {
        if (!this.live) await this.restore()
        if (this.live && !this.disposed && !this.failure) await this.jobs.shift()!(this.live)
      }
    } catch {
      this.fail(
        new Error(
          "Terminal recovery could not process output. Restart this terminal to restore recovery.",
        ),
      )
    } finally {
      this.running = false
      this.schedulePark()
    }
  }

  private remove(id: string): void {
    const subscriber = this.subscribers.get(id)
    if (subscriber?.timer) clearTimeout(subscriber.timer)
    this.subscribers.delete(id)
    this.schedulePark()
  }

  private resume(): void {
    if (!this.paused) return
    this.paused = false
    try {
      this.flow.resume()
    } catch {}
  }

  private fail(error: Error): void {
    this.failure = error
    this.cancelPark()
    this.history = undefined
    for (const [id, subscriber] of this.subscribers) {
      this.remove(id)
      try {
        subscriber.error(error)
      } catch {}
    }
    this.jobs = []
    this.resume()
  }

  dispose(): void {
    if (this.disposed) return
    if (this.retainTimer) clearTimeout(this.retainTimer)
    this.cancelPark()
    this.history = undefined
    this.saveOutput()
    this.disposed = true
    this.batcher.dispose()
    this.jobs = []
    for (const [id, subscriber] of this.subscribers) {
      this.remove(id)
      subscriber.complete()
    }
    this.resume()
    this.live?.terminal.dispose()
    this.live = undefined
  }
}

function canStreamAfterTerminalSnapshot(terminal: unknown): boolean {
  const core = (
    terminal as {
      _core?: {
        _charsetService?: { glevel?: unknown; _charsets?: unknown[] }
        _bufferService?: {
          buffer?: {
            scrollTop?: unknown
            scrollBottom?: unknown
            _rows?: unknown
            _cols?: unknown
            tabs?: Record<string, unknown>
            savedX?: unknown
            savedY?: unknown
            savedCharset?: unknown
            savedCurAttrData?: {
              fg?: unknown
              bg?: unknown
              extended?: { _ext?: unknown; _urlId?: unknown }
            }
          }
        }
        _inputHandler?: {
          _parser?: { currentState?: unknown }
          _stringDecoder?: { _interim?: unknown }
        }
      }
    } | null
  )?._core
  const input = core?._inputHandler
  const charset = core?._charsetService
  const buffer = core?._bufferService?.buffer
  return (
    input?._parser?.currentState === 0 &&
    input?._stringDecoder?._interim === 0 &&
    charset?.glevel === 0 &&
    Array.isArray(charset._charsets) &&
    charset._charsets.every((value) => value == null) &&
    buffer?.scrollTop === 0 &&
    typeof buffer._rows === "number" &&
    buffer.scrollBottom === buffer._rows - 1 &&
    buffer.savedX === 0 &&
    buffer.savedY === 0 &&
    buffer.savedCharset == null &&
    buffer.savedCurAttrData?.fg === 0 &&
    buffer.savedCurAttrData?.bg === 0 &&
    buffer.savedCurAttrData?.extended?._ext === 0 &&
    buffer.savedCurAttrData?.extended?._urlId === 0 &&
    typeof buffer._cols === "number" &&
    !!buffer.tabs &&
    Object.keys(buffer.tabs).every(
      (column) => Number(column) % 8 === 0 && buffer.tabs![column] === true,
    ) &&
    Array.from({ length: Math.ceil(buffer._cols / 8) }, (_, index) => index * 8).every(
      (column) => buffer.tabs![column] === true,
    )
  )
}

export function assertTerminalGeometry(cols: number, rows: number): void {
  if (
    !Number.isInteger(cols) ||
    !Number.isInteger(rows) ||
    cols < 1 ||
    rows < 1 ||
    cols > MAX_TERMINAL_COLS ||
    rows > MAX_TERMINAL_ROWS
  ) {
    throw new Error("Terminal dimensions must be within 500 columns and 200 rows.")
  }
}
