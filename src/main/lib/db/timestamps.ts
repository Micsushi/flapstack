export function nowEpochSeconds(now: () => number = Date.now): number {
  return millisecondsToEpochSeconds(now())
}

export function millisecondsToEpochSeconds(value: number): number {
  return Math.floor(value / 1_000)
}

export function epochSecondsToMilliseconds(value: unknown): number | null {
  if (value === null || value === undefined) return null
  const seconds = Number(value)
  return Number.isFinite(seconds) ? seconds * 1_000 : null
}
