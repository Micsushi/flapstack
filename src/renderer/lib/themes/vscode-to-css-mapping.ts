export const VSCODE_TO_CSS_MAP: Record<string, string[]> = {
  "--background": ["editor.background", "editorPane.background"],
  "--foreground": ["editor.foreground", "foreground"],

  "--primary": [
    "button.background",
    "focusBorder",
    "textLink.foreground",
    "activityBarBadge.background",
  ],
  "--primary-foreground": ["button.foreground", "activityBarBadge.foreground"],

  "--card": ["sideBar.background", "panel.background", "editor.background"],
  "--card-foreground": ["sideBar.foreground", "foreground"],

  "--popover": [
    "dropdown.background",
    "menu.background",
    "editorWidget.background",
    "editor.background",
  ],
  "--popover-foreground": [
    "dropdown.foreground",
    "menu.foreground",
    "editorWidget.foreground",
    "foreground",
  ],

  "--secondary": ["button.secondaryBackground", "tab.inactiveBackground", "sideBar.background"],
  "--secondary-foreground": ["button.secondaryForeground", "sideBar.foreground", "foreground"],

  "--muted": ["tab.inactiveBackground", "editorGroupHeader.tabsBackground", "sideBar.background"],
  "--muted-foreground": [
    "tab.inactiveForeground",
    "descriptionForeground",
    "editorLineNumber.foreground",
  ],

  "--accent": [
    "list.hoverBackground",
    "list.activeSelectionBackground",
    "editor.selectionBackground",
  ],

  "--selection": ["editor.selectionBackground", "selection.background"],
  "--accent-foreground": ["list.activeSelectionForeground", "list.hoverForeground", "foreground"],

  "--border": [
    "panel.border",
    "sideBar.border",
    "editorGroup.border",
    "input.border",
    "editorIndentGuide.activeBackground1",
    "tree.indentGuidesStroke",
    "editorRuler.foreground",
    "contrastBorder",
  ],

  "--input": ["input.border", "panel.border", "sideBar.border", "contrastBorder"],

  "--input-background": ["input.background", "editorWidget.background", "dropdown.background"],

  "--ring": ["focusBorder", "button.background"],

  "--destructive": ["errorForeground", "editorError.foreground", "inputValidation.errorBorder"],
  "--destructive-foreground": ["editorError.background", "inputValidation.errorBackground"],

  "--tl-background": ["sideBar.background", "panel.background", "editor.background"],
}

/**
 * Convert HEX color to HSL values string (without hsl() wrapper)
 * Returns format: "H S% L%" for use in CSS variables
 * Note: Alpha is NOT included - Tailwind handles opacity via modifiers like /50
 *
 * @param hex - Hex color (3, 6, or 8 characters, with or without #)
 * @param backgroundHex - Optional background to blend with for transparent colors
 * @param preserveAlpha - If true, output alpha as "H S% L% / A%" instead of blending
 */
export function hexToHSL(hex: string, backgroundHex?: string, preserveAlpha?: boolean): string {
  hex = hex.replace(/^#/, "")

  if (hex.length === 3) {
    hex = hex
      .split("")
      .map((c) => c + c)
      .join("")
  }

  let r: number, g: number, b: number
  let outputAlpha: number | null = null

  if (hex.length === 8) {
    const alpha = parseInt(hex.slice(6, 8), 16) / 255
    const fgR = parseInt(hex.slice(0, 2), 16)
    const fgG = parseInt(hex.slice(2, 4), 16)
    const fgB = parseInt(hex.slice(4, 6), 16)

    if (preserveAlpha && alpha < 1) {
      r = fgR / 255
      g = fgG / 255
      b = fgB / 255
      outputAlpha = alpha
    } else if (backgroundHex && alpha < 1) {
      const bg = backgroundHex.replace(/^#/, "")
      const bgR = parseInt(bg.slice(0, 2), 16)
      const bgG = parseInt(bg.slice(2, 4), 16)
      const bgB = parseInt(bg.slice(4, 6), 16)

      r = (fgR * alpha + bgR * (1 - alpha)) / 255
      g = (fgG * alpha + bgG * (1 - alpha)) / 255
      b = (fgB * alpha + bgB * (1 - alpha)) / 255
    } else {
      r = fgR / 255
      g = fgG / 255
      b = fgB / 255
    }
  } else {
    r = parseInt(hex.slice(0, 2), 16) / 255
    g = parseInt(hex.slice(2, 4), 16) / 255
    b = parseInt(hex.slice(4, 6), 16) / 255
  }

  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2

  let h = 0
  let s = 0

  if (max !== min) {
    const d = max - min
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min)

    switch (max) {
      case r:
        h = ((g - b) / d + (g < b ? 6 : 0)) / 6
        break
      case g:
        h = ((b - r) / d + 2) / 6
        break
      case b:
        h = ((r - g) / d + 4) / 6
        break
    }
  }

  const hsl = `${Math.round(h * 360)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%`

  if (outputAlpha !== null) {
    return `${hsl} / ${Math.round(outputAlpha * 100)}%`
  }

  return hsl
}

export function isLightColor(hex: string): boolean {
  hex = hex.replace(/^#/, "")
  if (hex.length === 3) {
    hex = hex
      .split("")
      .map((c) => c + c)
      .join("")
  }
  if (hex.length === 8) {
    hex = hex.slice(0, 6)
  }

  const r = parseInt(hex.slice(0, 2), 16)
  const g = parseInt(hex.slice(2, 4), 16)
  const b = parseInt(hex.slice(4, 6), 16)

  const brightness = r * 0.2126 + g * 0.7152 + b * 0.0722
  return brightness > 128
}

function getColorFromTheme(colors: Record<string, string>, priorityKeys: string[]): string | null {
  for (const key of priorityKeys) {
    if (colors[key]) {
      return colors[key]
    }
  }
  return null
}

const PRESERVE_ALPHA_VARS = new Set(["--selection"])

export function generateCSSVariables(themeColors: Record<string, string>): Record<string, string> {
  const cssVariables: Record<string, string> = {}

  const backgroundColor =
    themeColors["editor.background"] || themeColors["editorPane.background"] || "#000000"

  for (const [cssVar, priorityKeys] of Object.entries(VSCODE_TO_CSS_MAP)) {
    const color = getColorFromTheme(themeColors, priorityKeys)
    if (color) {
      const preserveAlpha = PRESERVE_ALPHA_VARS.has(cssVar)
      cssVariables[cssVar] = hexToHSL(color, backgroundColor, preserveAlpha)
    }
  }

  return cssVariables
}

export function applyCSSVariables(
  variables: Record<string, string>,
  element: HTMLElement = document.documentElement,
): void {
  for (const [name, value] of Object.entries(variables)) {
    element.style.setProperty(name, value)
  }
}

export function removeCSSVariables(element: HTMLElement = document.documentElement): void {
  for (const cssVar of Object.keys(VSCODE_TO_CSS_MAP)) {
    element.style.removeProperty(cssVar)
  }
}

export function getThemeTypeFromColors(colors: Record<string, string>): "light" | "dark" {
  const bgColor = colors["editor.background"] || colors["editorPane.background"] || "#000000"
  return isLightColor(bgColor) ? "light" : "dark"
}
