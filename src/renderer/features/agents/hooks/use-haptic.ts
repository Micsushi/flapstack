import { useCallback } from "react"

type HapticStyle = "light" | "medium" | "heavy"

export function useHaptic() {
  const trigger = useCallback((style: HapticStyle = "light") => {
    if (typeof navigator !== "undefined" && "vibrate" in navigator) {
      const duration = style === "light" ? 10 : style === "medium" ? 20 : 30
      try {
        navigator.vibrate(duration)
      } catch {}
    }
  }, [])

  return { trigger }
}
