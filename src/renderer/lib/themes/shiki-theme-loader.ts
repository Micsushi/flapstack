import type { BundledLanguage, BundledTheme, Highlighter } from "shiki"
import { isBuiltinTheme } from "../vscode-themes"
import { getBuiltinThemeById } from "./builtin-themes"
import type { VSCodeFullTheme } from "../atoms"

let highlighterPromise: Promise<Highlighter> | null = null

const HIGHLIGHT_CACHE_MAX_SIZE = 500

class LRUCache<K, V> {
  private cache = new Map<K, V>()
  private maxSize: number

  constructor(maxSize: number) {
    this.maxSize = maxSize
  }

  get(key: K): V | undefined {
    const value = this.cache.get(key)
    if (value !== undefined) {
      this.cache.delete(key)
      this.cache.set(key, value)
    }
    return value
  }

  set(key: K, value: V): void {
    this.cache.delete(key)
    this.cache.set(key, value)

    if (this.cache.size > this.maxSize) {
      const firstKey = this.cache.keys().next().value
      if (firstKey !== undefined) {
        this.cache.delete(firstKey)
      }
    }
  }

  has(key: K): boolean {
    return this.cache.has(key)
  }
}

const highlightCache = new LRUCache<string, string>(HIGHLIGHT_CACHE_MAX_SIZE)

const SUPPORTED_LANGUAGES: BundledLanguage[] = [
  "typescript",
  "javascript",
  "tsx",
  "jsx",
  "html",
  "css",
  "json",
  "python",
  "go",
  "rust",
  "bash",
  "markdown",
]

const DEFAULT_THEMES: BundledTheme[] = [
  "github-dark",
  "github-light",
  "vitesse-dark",
  "vitesse-light",
  "min-dark",
  "min-light",
  "vesper",
]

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

export async function getHighlighter(): Promise<Highlighter> {
  if (!highlighterPromise) {
    highlighterPromise = import("shiki").then(({ createHighlighter }) =>
      createHighlighter({ themes: DEFAULT_THEMES, langs: SUPPORTED_LANGUAGES }),
    )
  }
  return highlighterPromise
}

const fullThemesCache = new Map<string, any>()

export async function loadFullTheme(theme: VSCodeFullTheme): Promise<void> {
  if (fullThemesCache.has(theme.id)) {
    return
  }

  const highlighter = await getHighlighter()

  try {
    const shikiTheme = {
      name: theme.id,
      type: theme.type,
      colors: theme.colors,
      tokenColors: theme.tokenColors || [],
    }

    await highlighter.loadTheme(shikiTheme)
    fullThemesCache.set(theme.id, shikiTheme)
  } catch (error) {
    console.error(`Failed to load full theme ${theme.id}:`, error)
  }
}

function isShikiBundledTheme(themeId: string): boolean {
  return DEFAULT_THEMES.includes(themeId as BundledTheme)
}

function getShikiThemeForHighlighting(themeId: string): string {
  if (themeId in THEME_TO_SHIKI_MAP) {
    return THEME_TO_SHIKI_MAP[themeId]
  }

  if (isShikiBundledTheme(themeId)) {
    return themeId
  }

  if (fullThemesCache.has(themeId)) {
    return themeId
  }

  const builtinTheme = getBuiltinThemeById(themeId)
  if (builtinTheme) {
    if (builtinTheme.tokenColors && builtinTheme.tokenColors.length > 0) {
      return themeId
    }
    return builtinTheme.type === "light" ? "github-light" : "github-dark"
  }

  return "github-dark"
}

export async function ensureThemeLoaded(themeId: string): Promise<void> {
  if (isShikiBundledTheme(themeId)) {
    return
  }

  if (fullThemesCache.has(themeId)) {
    return
  }

  const builtinFullTheme = getBuiltinThemeById(themeId)
  if (builtinFullTheme) {
    await loadFullTheme(builtinFullTheme)
    return
  }

  if (isBuiltinTheme(themeId)) {
    return
  }

  console.warn(`Theme ${themeId} not found, falling back to github-dark`)
}

function isThemeAvailable(themeId: string): boolean {
  return (
    isShikiBundledTheme(themeId) ||
    fullThemesCache.has(themeId) ||
    !!getBuiltinThemeById(themeId) ||
    isBuiltinTheme(themeId)
  )
}

export async function highlightCode(
  code: string,
  language: string,
  themeId: string,
): Promise<string> {
  const cacheKey = `${themeId}:${language}:${code}`
  const cached = highlightCache.get(cacheKey)
  if (cached !== undefined) {
    return cached
  }

  const highlighter = await getHighlighter()

  await ensureThemeLoaded(themeId)

  const shikiTheme = getShikiThemeForHighlighting(themeId)

  const loadedLangs = highlighter.getLoadedLanguages()
  const lang = loadedLangs.includes(language as BundledLanguage)
    ? (language as BundledLanguage)
    : "plaintext"

  const html = highlighter.codeToHtml(code, {
    lang,
    theme: shikiTheme,
  })

  const match = html.match(/<code[^>]*>([\s\S]*?)<\/code>/)
  const result = match ? match[1] : code

  highlightCache.set(cacheKey, result)

  return result
}

export async function getLoadedThemes(): Promise<string[]> {
  const highlighter = await getHighlighter()
  return highlighter.getLoadedThemes()
}
