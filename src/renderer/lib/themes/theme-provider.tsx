"use client"

import { createContext, useContext, useEffect, useMemo, useCallback, type ReactNode } from "react"
import { useAtom, useAtomValue, useSetAtom } from "jotai"
import { useTheme } from "next-themes"
import type { ITheme } from "xterm"

import {
  selectedFullThemeIdAtom,
  fullThemeDataAtom,
  systemLightThemeIdAtom,
  systemDarkThemeIdAtom,
  importedThemesAtom,
  type VSCodeFullTheme,
} from "../atoms"
import {
  generateCSSVariables,
  applyCSSVariables,
  removeCSSVariables,
  getThemeTypeFromColors,
} from "./vscode-to-css-mapping"
import { extractTerminalTheme } from "./terminal-theme-mapper"
import {
  BUILTIN_THEMES,
  getBuiltinThemeById,
  DEFAULT_DARK_THEME_ID,
  DEFAULT_LIGHT_THEME_ID,
} from "./builtin-themes"

interface ThemeContextValue {
  currentTheme: VSCodeFullTheme | null
  currentThemeId: string | null

  isDark: boolean

  terminalTheme: ITheme

  allThemes: VSCodeFullTheme[]

  setThemeById: (id: string | null) => void

  shikiThemeName: string
}

const ThemeContext = createContext<ThemeContextValue | null>(null)

export function useVSCodeTheme(): ThemeContextValue {
  const context = useContext(ThemeContext)
  if (!context) {
    throw new Error("useVSCodeTheme must be used within a VSCodeThemeProvider")
  }
  return context
}

const DEFAULT_TERMINAL_THEME_DARK: ITheme = {
  background: "#121212",
  foreground: "#f4f4f5",
  cursor: "#f4f4f5",
  cursorAccent: "#121212",
  selectionBackground: "#3f3f46",
  black: "#18181b",
  red: "#ef4444",
  green: "#22c55e",
  yellow: "#eab308",
  blue: "#3b82f6",
  magenta: "#a855f7",
  cyan: "#06b6d4",
  white: "#f4f4f5",
  brightBlack: "#71717a",
  brightRed: "#f87171",
  brightGreen: "#4ade80",
  brightYellow: "#facc15",
  brightBlue: "#60a5fa",
  brightMagenta: "#c084fc",
  brightCyan: "#22d3ee",
  brightWhite: "#fafafa",
}

const DEFAULT_TERMINAL_THEME_LIGHT: ITheme = {
  background: "#fafafa",
  foreground: "#0a0a0a",
  cursor: "#0a0a0a",
  cursorAccent: "#fafafa",
  selectionBackground: "#d4d4d8",
  black: "#18181b",
  red: "#dc2626",
  green: "#16a34a",
  yellow: "#ca8a04",
  blue: "#2563eb",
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

interface VSCodeThemeProviderProps {
  children: ReactNode
}

export function VSCodeThemeProvider({ children }: VSCodeThemeProviderProps) {
  const { resolvedTheme, setTheme: setNextTheme } = useTheme()

  const [selectedThemeId, setSelectedThemeId] = useAtom(selectedFullThemeIdAtom)
  const [fullThemeData, setFullThemeData] = useAtom(fullThemeDataAtom)
  const systemLightThemeId = useAtomValue(systemLightThemeIdAtom)
  const systemDarkThemeId = useAtomValue(systemDarkThemeIdAtom)
  const importedThemes = useAtomValue(importedThemesAtom)

  const allThemes = useMemo(() => [...BUILTIN_THEMES, ...importedThemes], [importedThemes])

  const isDark = useMemo(() => {
    if (fullThemeData) {
      return fullThemeData.type === "dark"
    }
    return resolvedTheme === "dark"
  }, [fullThemeData, resolvedTheme])

  const currentTheme = useMemo(() => {
    if (selectedThemeId === null) {
      const systemThemeId = resolvedTheme === "dark" ? systemDarkThemeId : systemLightThemeId
      return (
        allThemes.find((t) => t.id === systemThemeId) || getBuiltinThemeById(systemThemeId) || null
      )
    }
    return allThemes.find((t) => t.id === selectedThemeId) || null
  }, [selectedThemeId, allThemes, resolvedTheme, systemLightThemeId, systemDarkThemeId])

  useEffect(() => {
    if (currentTheme) {
      setFullThemeData(currentTheme)
    } else {
      setFullThemeData(null)
    }
  }, [currentTheme, setFullThemeData])

  useEffect(() => {
    if (fullThemeData?.colors) {
      const cssVars = generateCSSVariables(fullThemeData.colors)
      applyCSSVariables(cssVars)

      if (selectedThemeId === null) {
        setNextTheme("system")
      } else {
        const themeType = getThemeTypeFromColors(fullThemeData.colors)
        if (themeType === "dark") {
          document.documentElement.classList.add("dark")
          document.documentElement.classList.remove("light")
        } else {
          document.documentElement.classList.remove("dark")
          document.documentElement.classList.add("light")
        }
        setNextTheme(themeType)
      }
    } else {
      removeCSSVariables()
    }

    return () => {
      removeCSSVariables()
    }
  }, [fullThemeData, selectedThemeId, setNextTheme])

  const terminalTheme = useMemo((): ITheme => {
    if (fullThemeData?.colors) {
      return extractTerminalTheme(fullThemeData.colors)
    }
    return isDark ? DEFAULT_TERMINAL_THEME_DARK : DEFAULT_TERMINAL_THEME_LIGHT
  }, [fullThemeData, isDark])

  const shikiThemeName = useMemo(() => {
    if (fullThemeData) {
      if (fullThemeData.source === "builtin") {
        return fullThemeData.id
      }
      return fullThemeData.type === "dark" ? "github-dark" : "github-light"
    }
    return isDark ? "github-dark" : "github-light"
  }, [fullThemeData, isDark])

  const setThemeById = useCallback(
    (id: string | null) => {
      setSelectedThemeId(id)
    },
    [setSelectedThemeId],
  )

  const contextValue = useMemo(
    (): ThemeContextValue => ({
      currentTheme: fullThemeData,
      currentThemeId: selectedThemeId,
      isDark,
      terminalTheme,
      allThemes,
      setThemeById,
      shikiThemeName,
    }),
    [
      fullThemeData,
      selectedThemeId,
      isDark,
      terminalTheme,
      allThemes,
      setThemeById,
      shikiThemeName,
    ],
  )

  return <ThemeContext.Provider value={contextValue}>{children}</ThemeContext.Provider>
}

export function useTerminalTheme(): ITheme {
  const { terminalTheme } = useVSCodeTheme()
  return terminalTheme
}

export function useShikiTheme(): string {
  const { shikiThemeName } = useVSCodeTheme()
  return shikiThemeName
}
