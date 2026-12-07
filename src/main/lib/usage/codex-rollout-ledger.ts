import { lstat, open, opendir } from "node:fs/promises"
import { homedir, hostname } from "node:os"
import { isAbsolute, join } from "node:path"
import { CODEX_ROLLOUT_STANDARD_PRICE, estimateWithModelPricing } from "./pricing"

const MAX_ENTRIES = 10_000
const MAX_FILES = 1_000
const MAX_DEPTH = 4
const MAX_FILE_BYTES = 16 * 1024 * 1024
const MAX_SCAN_BYTES = 128 * 1024 * 1024
const ROOTS = ["sessions", "archived_sessions"] as const
const CORE_TOKEN_FIELDS = ["input_tokens", "output_tokens", "total_tokens"] as const

type Tokens = Record<(typeof CORE_TOKEN_FIELDS)[number], number> & {
  cached_input_tokens: number | null
  reasoning_output_tokens: number | null
}
type Window = { fromMs: number; toMs: number }
type Coverage = { state: "read" | "missing" | "partial"; files: number; skipped: number }

const emptyTokens = (): Tokens => ({
  input_tokens: 0,
  cached_input_tokens: 0,
  output_tokens: 0,
  reasoning_output_tokens: 0,
  total_tokens: 0,
})

function readTokens(value: unknown): Tokens | null {
  if (!value || typeof value !== "object") return null
  const counters = value as Tokens
  if (
    CORE_TOKEN_FIELDS.some((key) => !Number.isSafeInteger(counters[key]) || counters[key] < 0) ||
    counters.total_tokens !== counters.input_tokens + counters.output_tokens
  ) {
    return null
  }
  return {
    input_tokens: counters.input_tokens,
    output_tokens: counters.output_tokens,
    total_tokens: counters.total_tokens,
    cached_input_tokens: readSplitCounter(counters.cached_input_tokens, counters.input_tokens),
    reasoning_output_tokens: readSplitCounter(
      counters.reasoning_output_tokens,
      counters.output_tokens,
    ),
  }
}

function readSplitCounter(value: unknown, maximum: number): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= maximum
    ? value
    : null
}

function splitDelta(
  current: number | null,
  previous: number | null,
  maximum: number,
): number | null {
  if (current === null || previous === null) return null
  return readSplitCounter(current - previous, maximum)
}

export async function collectCodexRolloutLedger(
  window: Window,
  home = process.env.CODEX_HOME?.trim() || join(homedir(), ".codex"),
) {
  let entries = 0
  let files = 0
  let bytes = 0
  const sessions = new Set<string>()
  const events = new Map<
    string,
    {
      fingerprint: string
      cachedInput: number | null
      reasoningOutput: number | null
      pricedTokens: number
      costUsd: number
    }
  >()
  const totals = emptyTokens()

  function readRollout(text: string, coverage: Coverage) {
    let sessionId: string | null = null
    let model: unknown
    let previous = emptyTokens()
    for (const line of text.split("\n")) {
      if (!line.trim()) continue
      let record
      try {
        record = JSON.parse(line)
      } catch {
        coverage.state = "partial"
        break
      }
      if (record?.type === "session_meta" && !sessionId) {
        const id = record.payload?.id
        if (typeof id === "string" && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) {
          sessionId = id.toLowerCase()
        }
      }
      if (record?.type === "turn_context") model = record.payload?.model
      if (record?.type === "event_msg" && record.payload?.type === "task_complete") model = null
      if (record?.type !== "event_msg" || record.payload?.type !== "token_count") continue
      if (record.payload.info == null) continue
      const counters = readTokens(record.payload.info.total_token_usage)
      const timestamp = typeof record.timestamp === "string" ? Date.parse(record.timestamp) : NaN
      if (!sessionId || !counters || !Number.isFinite(timestamp)) {
        coverage.state = "partial"
        break
      }
      if (CORE_TOKEN_FIELDS.some((key) => counters[key] < previous[key])) {
        coverage.state = "partial"
        break
      }
      if (
        counters.total_tokens > previous.total_tokens &&
        timestamp >= window.fromMs &&
        timestamp < window.toMs
      ) {
        const key = `${sessionId}|${counters.total_tokens}`
        const delta = CORE_TOKEN_FIELDS.map((field) => counters[field] - previous[field])
        const fingerprint = `${timestamp}|${delta.join("|")}`
        const cachedInput = splitDelta(
          counters.cached_input_tokens,
          previous.cached_input_tokens,
          counters.input_tokens - previous.input_tokens,
        )
        const reasoningOutput = splitDelta(
          counters.reasoning_output_tokens,
          previous.reasoning_output_tokens,
          counters.output_tokens - previous.output_tokens,
        )
        if (cachedInput === null || reasoningOutput === null) coverage.state = "partial"
        const last = readTokens(record.payload.info.last_token_usage)
        const estimate =
          model === CODEX_ROLLOUT_STANDARD_PRICE.model &&
          last &&
          cachedInput !== null &&
          reasoningOutput !== null &&
          last.cached_input_tokens === cachedInput &&
          last.reasoning_output_tokens === reasoningOutput &&
          CORE_TOKEN_FIELDS.every((field, index) => last[field] === delta[index])
            ? estimateWithModelPricing(CODEX_ROLLOUT_STANDARD_PRICE, {
                inputTokens: last.input_tokens - cachedInput,
                cachedInputTokens: cachedInput,
                outputTokens: last.output_tokens,
              })
            : null
        const knownEvent = events.get(key)
        const nextTotal = totals.total_tokens + (counters.total_tokens - previous.total_tokens)
        if (knownEvent === undefined && Number.isSafeInteger(nextTotal)) {
          events.set(key, {
            fingerprint,
            cachedInput,
            reasoningOutput,
            pricedTokens: estimate ? counters.total_tokens - previous.total_tokens : 0,
            costUsd: estimate?.costUsd ?? 0,
          })
          sessions.add(sessionId)
          for (const field of CORE_TOKEN_FIELDS) totals[field] += counters[field] - previous[field]
        } else if (knownEvent) {
          const sameUsage = knownEvent.fingerprint === fingerprint
          const sameCache = knownEvent.cachedInput === cachedInput
          const sameReasoning = knownEvent.reasoningOutput === reasoningOutput
          if (!sameUsage || !sameCache || !sameReasoning) coverage.state = "partial"
          if (!sameUsage || !sameCache) knownEvent.cachedInput = null
          if (!sameUsage || !sameReasoning) knownEvent.reasoningOutput = null
          if (
            !sameUsage ||
            !sameCache ||
            !sameReasoning ||
            knownEvent.costUsd !== (estimate?.costUsd ?? 0)
          ) {
            knownEvent.costUsd = 0
            knownEvent.pricedTokens = 0
          }
        } else {
          coverage.state = "partial"
        }
      }
      previous = counters
    }
    if (!sessionId) coverage.state = "partial"
  }

  async function visit(directory: string, depth: number, coverage: Coverage) {
    const stream = await opendir(directory)
    for await (const entry of stream) {
      if (++entries > MAX_ENTRIES || files >= MAX_FILES || bytes >= MAX_SCAN_BYTES) {
        coverage.state = "partial"
        break
      }
      const path = join(directory, entry.name)
      if (entry.isDirectory() && depth < MAX_DEPTH) {
        try {
          if ((await lstat(path)).isDirectory()) await visit(path, depth + 1, coverage)
          else coverage.state = "partial"
        } catch {
          coverage.state = "partial"
        }
      } else if (entry.isFile() && /^rollout-.*\.jsonl$/.test(entry.name)) {
        files++
        try {
          const stat = await lstat(path)
          if (!stat.isFile() || stat.size > MAX_FILE_BYTES || stat.size > MAX_SCAN_BYTES - bytes) {
            throw new Error("Rollout cannot be scanned within the file limits")
          }
          bytes += stat.size
          const file = await open(path, "r")
          let text: string
          try {
            const opened = await file.stat()
            if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) {
              throw new Error("Rollout changed while opening")
            }
            const buffer = Buffer.alloc(stat.size)
            let offset = 0
            while (offset < buffer.length) {
              const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset)
              if (bytesRead === 0) break
              offset += bytesRead
            }
            if (offset < buffer.length) coverage.state = "partial"
            text = buffer.toString("utf8", 0, offset)
          } finally {
            await file.close()
          }
          readRollout(text, coverage)
          coverage.files++
        } catch {
          coverage.state = "partial"
          coverage.skipped++
        }
      } else if (entry.isDirectory() || entry.isSymbolicLink()) {
        coverage.state = "partial"
      }
    }
  }

  const coverage: Record<(typeof ROOTS)[number], Coverage> = {
    sessions: { state: "read", files: 0, skipped: 0 },
    archived_sessions: { state: "read", files: 0, skipped: 0 },
  }
  const validHome = isAbsolute(home)
  let homeState: Coverage["state"] = "read"
  try {
    if (!validHome || !(await lstat(home)).isDirectory()) homeState = "partial"
  } catch (error) {
    homeState = (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "partial"
  }
  for (const root of ROOTS) {
    entries = 0
    files = 0
    bytes = 0
    const status = coverage[root]
    if (homeState !== "read") {
      status.state = homeState
      continue
    }
    const directory = join(home, root)
    try {
      if (!(await lstat(directory)).isDirectory()) status.state = "partial"
      else await visit(directory, 0, status)
    } catch (error) {
      status.state = (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "partial"
    }
  }

  let pricedTokens = 0
  let costUsd = 0
  let cachedInputTokens: number | null = 0
  let reasoningOutputTokens: number | null = 0
  for (const event of events.values()) {
    pricedTokens += event.pricedTokens
    costUsd += event.costUsd
    cachedInputTokens =
      cachedInputTokens === null || event.cachedInput === null
        ? null
        : cachedInputTokens + event.cachedInput
    reasoningOutputTokens =
      reasoningOutputTokens === null || event.reasoningOutput === null
        ? null
        : reasoningOutputTokens + event.reasoningOutput
  }

  return {
    ...window,
    provider: "codex" as const,
    host: hostname(),
    account: null,
    collectedAtMs: Date.now(),
    sessionCount: sessions.size,
    eventCount: events.size,
    reportedInputTokens: totals.input_tokens,
    inputTokens: cachedInputTokens === null ? null : totals.input_tokens - cachedInputTokens,
    cachedInputTokens,
    outputTokens: totals.output_tokens,
    reasoningOutputTokens,
    totalTokens: totals.total_tokens,
    apiEquivalent: {
      costUsd: pricedTokens > 0 ? costUsd : null,
      quality: pricedTokens > 0 ? ("estimated" as const) : ("unknown" as const),
      pricedTokens,
      unpricedTokens: totals.total_tokens - pricedTokens,
      rate: CODEX_ROLLOUT_STANDARD_PRICE,
      reportedSpeed: null,
      longContextRate: null,
    },
    coverage,
  }
}
