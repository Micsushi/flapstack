export {
  VSCodeThemeProvider,
  useVSCodeTheme,
  useTerminalTheme,
  useShikiTheme,
} from "./theme-provider"

export {
  BUILTIN_THEMES,
  getBuiltinThemeById,
  getBuiltinThemesByType,
  DEFAULT_LIGHT_THEME_ID,
  DEFAULT_DARK_THEME_ID,
} from "./builtin-themes"

export { CURSOR_DARK, CURSOR_LIGHT, CURSOR_MIDNIGHT } from "./cursor-themes"

export {
  generateCSSVariables,
  applyCSSVariables,
  removeCSSVariables,
  hexToHSL,
  isLightColor,
  getThemeTypeFromColors,
} from "./vscode-to-css-mapping"

export { extractTerminalTheme, hasTerminalColors } from "./terminal-theme-mapper"

export {
  getHighlighter,
  loadFullTheme,
  ensureThemeLoaded,
  highlightCode,
  getLoadedThemes,
} from "./shiki-theme-loader"
