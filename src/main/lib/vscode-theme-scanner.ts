import * as fs from "fs/promises"
import * as path from "path"
import * as os from "os"
import { ipcMain } from "electron"
import { parse as parseJsonc } from "jsonc-parser"

export type EditorSource = "vscode" | "vscode-insiders" | "cursor" | "windsurf"

export interface DiscoveredTheme {
  id: string
  name: string
  type: "light" | "dark"
  extensionId: string
  extensionName: string
  path: string
  source: EditorSource
}

export interface VSCodeThemeData {
  id: string
  name: string
  type: "light" | "dark"
  colors: Record<string, string>
  tokenColors?: any[]
  semanticHighlighting?: boolean
  semanticTokenColors?: Record<string, any>
  source: "imported"
  path: string
}

const EXTENSION_PATHS: { path: string; source: EditorSource }[] = [
  { path: path.join(os.homedir(), ".vscode", "extensions"), source: "vscode" },
  { path: path.join(os.homedir(), ".vscode-insiders", "extensions"), source: "vscode-insiders" },
  { path: path.join(os.homedir(), ".cursor", "extensions"), source: "cursor" },
  { path: path.join(os.homedir(), ".windsurf", "extensions"), source: "windsurf" },
]

async function directoryExists(dirPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(dirPath)
    return stat.isDirectory()
  } catch {
    return false
  }
}

function detectThemeType(colors: Record<string, string> | undefined): "light" | "dark" {
  if (!colors) return "dark"

  const bgColor = colors["editor.background"] || colors["editorPane.background"] || "#000000"
  const hex = bgColor.replace(/^#/, "")

  let r: number, g: number, b: number
  if (hex.length === 3) {
    r = parseInt(hex[0] + hex[0], 16)
    g = parseInt(hex[1] + hex[1], 16)
    b = parseInt(hex[2] + hex[2], 16)
  } else if (hex.length >= 6) {
    r = parseInt(hex.slice(0, 2), 16)
    g = parseInt(hex.slice(2, 4), 16)
    b = parseInt(hex.slice(4, 6), 16)
  } else {
    return "dark"
  }

  const brightness = r * 0.2126 + g * 0.7152 + b * 0.0722
  return brightness > 128 ? "light" : "dark"
}

function mapUiTheme(uiTheme: string | undefined): "light" | "dark" {
  if (!uiTheme) return "dark"
  return uiTheme === "vs" || uiTheme === "hc-light" ? "light" : "dark"
}

async function scanExtensionsDir(
  extensionsDir: string,
  source: EditorSource,
): Promise<DiscoveredTheme[]> {
  const themes: DiscoveredTheme[] = []

  if (!(await directoryExists(extensionsDir))) {
    return themes
  }

  try {
    const lsEntries = await fs.readdir(extensionsDir)

    const entries_final = await Promise.all(
      lsEntries.map(async (name: string) => {
        const fullPath = path.join(extensionsDir, name)
        try {
          const stat = await fs.stat(fullPath)
          return {
            name,
            isDirectory: () => stat.isDirectory(),
          }
        } catch {
          return { name, isDirectory: () => false }
        }
      }),
    )

    for (const entry of entries_final) {
      if (!entry.isDirectory()) continue

      const extDir = entry.name
      const packageJsonPath = path.join(extensionsDir, extDir, "package.json")

      try {
        const packageJsonContent = await fs.readFile(packageJsonPath, "utf-8")
        const manifest = JSON.parse(packageJsonContent)

        const themeContributions = manifest.contributes?.themes || []

        for (const theme of themeContributions) {
          if (!theme.path) continue

          const themePath = path.join(extensionsDir, extDir, theme.path)
          let actualThemeName: string | undefined
          try {
            const themeContent = await fs.readFile(themePath, "utf-8")
            const themeData = parseJsonc(themeContent)
            actualThemeName = themeData.name
          } catch {
            continue
          }

          const themeName =
            actualThemeName || theme.label || theme.id || path.basename(theme.path, ".json")
          const fileBasename = path.basename(theme.path, ".json")
          const themeId = `vscode-${extDir}-${fileBasename}`.replace(/[^a-zA-Z0-9-_]/g, "-")

          themes.push({
            id: themeId,
            name: themeName,
            type: mapUiTheme(theme.uiTheme),
            extensionId: extDir,
            extensionName: manifest.displayName || manifest.name || extDir,
            path: themePath,
            source,
          })
        }
      } catch {
        continue
      }
    }
  } catch (error) {
    console.error(`Error scanning extensions directory ${extensionsDir}:`, error)
  }

  return themes
}

export async function scanVSCodeThemes(): Promise<DiscoveredTheme[]> {
  const allThemes: DiscoveredTheme[] = []
  const seenPaths = new Set<string>()

  for (const { path: extensionsDir, source } of EXTENSION_PATHS) {
    const themes = await scanExtensionsDir(extensionsDir, source)
    for (const theme of themes) {
      const uniqueKey = `${theme.extensionId}-${path.basename(theme.path)}`
      if (!seenPaths.has(uniqueKey)) {
        seenPaths.add(uniqueKey)
        allThemes.push(theme)
      }
    }
  }

  allThemes.sort((a, b) => {
    const extCompare = a.extensionName.localeCompare(b.extensionName)
    if (extCompare !== 0) return extCompare
    return a.name.localeCompare(b.name)
  })

  return allThemes
}

export async function loadThemeFromPath(themePath: string): Promise<VSCodeThemeData> {
  const content = await fs.readFile(themePath, "utf-8")

  const theme = parseJsonc(content)

  const id = `imported-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

  return {
    id,
    name: theme.name || path.basename(themePath, ".json"),
    type: detectThemeType(theme.colors),
    colors: theme.colors || {},
    tokenColors: theme.tokenColors,
    semanticHighlighting: theme.semanticHighlighting,
    semanticTokenColors: theme.semanticTokenColors,
    source: "imported",
    path: themePath,
  }
}

let ipcRegistered = false
export function registerThemeScannerIPC(): void {
  if (ipcRegistered) {
    return
  }
  ipcRegistered = true

  ipcMain.handle("vscode:scan-themes", async () => {
    try {
      const themes = await scanVSCodeThemes()
      return themes
    } catch (error) {
      console.error("Error scanning VS Code themes:", error)
      throw error
    }
  })

  ipcMain.handle("vscode:load-theme", async (_, themePath: string) => {
    try {
      const normalizedPath = path.normalize(themePath)
      const isAllowedPath = EXTENSION_PATHS.some(({ path: allowedDir }) => {
        const normalizedAllowed = path.normalize(allowedDir)
        return (
          normalizedPath.startsWith(normalizedAllowed + path.sep) ||
          normalizedPath.startsWith(normalizedAllowed)
        )
      })

      if (!isAllowedPath) {
        throw new Error("Theme path is not within allowed directories")
      }

      return await loadThemeFromPath(normalizedPath)
    } catch (error) {
      console.error("Error loading VS Code theme:", error)
      throw error
    }
  })
}
