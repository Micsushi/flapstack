import type { ITerminalOptions, ITheme } from "xterm"
import { extractTerminalTheme } from "@/lib/themes/terminal-theme-mapper"

const TERMINAL_FONT_FAMILY = [
  "Geist Mono",
  "MesloLGM Nerd Font",
  "MesloLGM NF",
  "MesloLGS NF",
  "MesloLGS Nerd Font",
  "Hack Nerd Font",
  "FiraCode Nerd Font",
  "JetBrainsMono Nerd Font",
  "CaskaydiaCove Nerd Font",
  "Menlo",
  "Monaco",
  '"Courier New"',
  "monospace",
].join(", ")

export const TERMINAL_THEME_DARK: ITheme = {
  background: "#121212",
  foreground: "#f4f4f5",

  cursor: "#f4f4f5",
  cursorAccent: "#121212",

  selectionBackground: "#3f3f46",
  selectionForeground: "#ffffff",

  black: "#18181b",
  red: "#ef4444",
  green: "#22c55e",
  yellow: "#eab308",
  blue: "#0034FF",
  magenta: "#a855f7",
  cyan: "#06b6d4",
  white: "#f4f4f5",

  brightBlack: "#71717a",
  brightRed: "#f87171",
  brightGreen: "#4ade80",
  brightYellow: "#facc15",
  brightBlue: "#3b82f6",
  brightMagenta: "#c084fc",
  brightCyan: "#22d3ee",
  brightWhite: "#fafafa",
}

export const TERMINAL_THEME_LIGHT: ITheme = {
  background: "#fafafa",
  foreground: "#0a0a0a",

  cursor: "#0a0a0a",
  cursorAccent: "#fafafa",

  selectionBackground: "#d4d4d8",
  selectionForeground: "#0a0a0a",

  black: "#18181b",
  red: "#dc2626",
  green: "#16a34a",
  yellow: "#ca8a04",
  blue: "#0034FF",
  magenta: "#9333ea",
  cyan: "#0891b2",
  white: "#f4f4f5",

  brightBlack: "#52525b",
  brightRed: "#ef4444",
  brightGreen: "#22c55e",
  brightYellow: "#eab308",
  brightBlue: "#3b82f6",
  brightMagenta: "#a855f7",
  brightCyan: "#06b6d4",
  brightWhite: "#fafafa",
}

/** @deprecated Use TERMINAL_THEME_DARK instead */
export const TERMINAL_THEME = TERMINAL_THEME_DARK

export function getTerminalTheme(isDark: boolean): ITheme {
  return isDark ? TERMINAL_THEME_DARK : TERMINAL_THEME_LIGHT
}

export function getTerminalThemeFromVSCode(
  themeColors: Record<string, string> | null | undefined,
  isDark: boolean,
): ITheme {
  if (!themeColors) {
    return getTerminalTheme(isDark)
  }
  return extractTerminalTheme(themeColors)
}

export const TERMINAL_OPTIONS: ITerminalOptions = {
  cursorBlink: true,
  fontSize: 13,
  lineHeight: 1.4,
  fontFamily: TERMINAL_FONT_FAMILY,
  theme: TERMINAL_THEME_DARK,
  allowProposedApi: true,
  scrollback: 10000,
  macOptionIsMeta: true,
  cursorStyle: "block",
  cursorInactiveStyle: "outline",
  fastScrollModifier: "alt",
  fastScrollSensitivity: 5,
  letterSpacing: 0,
}

export const RESIZE_DEBOUNCE_MS = 150
