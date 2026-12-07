import type { BundledTheme } from "shiki"

const THEME_TO_SHIKI_MAP: Record<string, BundledTheme> = {
  "flapstack-dark": "github-dark",
  "flapstack-light": "github-light",
  "claude-dark": "github-dark",
  "claude-light": "github-light",
  "vesper-dark": "vesper",
  "vitesse-dark": "vitesse-dark",
  "vitesse-light": "vitesse-light",
  "min-dark": "min-dark",
  "min-light": "min-light",
}

export function getShikiTheme(themeId: string, isDark: boolean): BundledTheme {
  if (themeId in THEME_TO_SHIKI_MAP) {
    return THEME_TO_SHIKI_MAP[themeId]
  }
  return isDark ? "github-dark" : "github-light"
}
