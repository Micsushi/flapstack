type HapticIntensity = "light" | "medium" | "heavy" | "selection" | "success" | "warning" | "error"

export function useHaptic() {
  return {
    trigger: (_intensity?: HapticIntensity) => {},
  }
}
