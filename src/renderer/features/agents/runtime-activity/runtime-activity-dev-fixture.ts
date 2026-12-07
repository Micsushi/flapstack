export const DEV_RUNTIME_ACTIVITY_VIEW_MODES = [
  "activity",
  "live",
  "stale",
  "loading",
  "empty",
  "error",
  "corrupt",
] as const

export type DevRuntimeActivityViewMode = (typeof DEV_RUNTIME_ACTIVITY_VIEW_MODES)[number]
