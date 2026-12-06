export function isDesktopApp(): boolean {
  if (typeof window === "undefined") return false
  return !!window.desktopApi
}

export function getPlatform(): "darwin" | "win32" | "linux" | "unknown" {
  if (typeof window !== "undefined" && window.desktopApi?.platform) {
    return window.desktopApi.platform as "darwin" | "win32" | "linux"
  }
  return "unknown"
}

export function isMacOS(): boolean {
  return getPlatform() === "darwin"
}

export function isWindows(): boolean {
  return getPlatform() === "win32"
}

export function isLinux(): boolean {
  return getPlatform() === "linux"
}

export function getFileManagerName(
  platform: ReturnType<typeof getPlatform> = getPlatform(),
): string {
  if (platform === "darwin") return "Finder"
  if (platform === "win32") return "File Explorer"
  return "File Manager"
}

/**
 * Get the correct shortcut display string based on platform
 * In web browser: uses Option (⌥) modifier for shortcuts that would conflict
 * In Electron: uses simpler shortcuts without Option
 *
 * @param webShortcut - Shortcut string for web browser (e.g., "⌥⌘N")
 * @param desktopShortcut - Shortcut string for desktop app (e.g., "⌘N")
 */
export function getShortcutDisplay(webShortcut: string, desktopShortcut: string): string {
  return isDesktopApp() ? desktopShortcut : webShortcut
}

/**
 * Get the correct hotkey string for registration
 *
 * @param webHotkey - Hotkey for web browser (e.g., "opt+cmd+n")
 * @param desktopHotkey - Hotkey for desktop app (e.g., "cmd+n")
 */
export function getHotkey(webHotkey: string, desktopHotkey: string): string {
  return isDesktopApp() ? desktopHotkey : webHotkey
}

export const SHORTCUTS = {
  newAgent: {
    web: { hotkey: "opt+cmd+n", display: "⌥⌘N" },
    desktop: { hotkey: "cmd+n", display: "⌘N" },
  },
  newTab: {
    web: { hotkey: "opt+cmd+t", display: "⌥⌘T" },
    desktop: { hotkey: "cmd+t", display: "⌘T" },
  },
  closeTab: {
    web: { hotkey: "opt+cmd+w", display: "⌥⌘W" },
    desktop: { hotkey: "cmd+w", display: "⌘W" },
  },
  prevTab: {
    web: { hotkey: "opt+cmd+[", display: "⌥⌘[" },
    desktop: { hotkey: "cmd+[", display: "⌘[" },
  },
  nextTab: {
    web: { hotkey: "opt+cmd+]", display: "⌥⌘]" },
    desktop: { hotkey: "cmd+]", display: "⌘]" },
  },
  archiveAgent: {
    web: { hotkey: "opt+cmd+e", display: "⌥⌘E" },
    desktop: { hotkey: "cmd+e", display: "⌘E" },
  },
  quickSwitchAgents: {
    web: { hotkey: "opt+ctrl+tab", display: "⌥⌃Tab" },
    desktop: { hotkey: "opt+ctrl+tab", display: "⌥⌃Tab" },
  },
  quickSwitchSubChats: {
    web: { hotkey: "ctrl+tab", display: "⌃Tab" },
    desktop: { hotkey: "ctrl+tab", display: "⌃Tab" },
  },
  preview: {
    web: { hotkey: "opt+cmd+p", display: "⌥⌘P" },
    desktop: { hotkey: "cmd+p", display: "⌘P" },
  },
  toggleSidebar: {
    web: { hotkey: "cmd+backslash", display: "⌘\\" },
    desktop: { hotkey: "cmd+backslash", display: "⌘\\" },
  },
  settings: {
    web: { hotkey: "cmd+comma", display: "⌘," },
    desktop: { hotkey: "cmd+comma", display: "⌘," },
  },
  invite: {
    web: { hotkey: "cmd+shift+i", display: "⌘⇧I" },
    desktop: { hotkey: "cmd+shift+i", display: "⌘⇧I" },
  },
  focusChat: {
    web: { hotkey: "cmd+d", display: "⌘D" },
    desktop: { hotkey: "cmd+d", display: "⌘D" },
  },
  shortcuts: {
    web: { hotkey: "?", display: "?" },
    desktop: { hotkey: "?", display: "?" },
  },
  terminal: {
    web: { hotkey: "cmd+j", display: "⌘J" },
    desktop: { hotkey: "cmd+j", display: "⌘J" },
  },
} as const

export type ShortcutKey = keyof typeof SHORTCUTS

export function getShortcut(key: ShortcutKey): { hotkey: string; display: string } {
  const shortcut = SHORTCUTS[key]
  return isDesktopApp() ? shortcut.desktop : shortcut.web
}

export function getShortcutKey(key: ShortcutKey): string {
  return getShortcut(key).display
}

export function getShortcutHotkey(key: ShortcutKey): string {
  return getShortcut(key).hotkey
}

export function useShortcut(key: ShortcutKey): { hotkey: string; display: string } {
  if (typeof window === "undefined") {
    return SHORTCUTS[key].web
  }
  return getShortcut(key)
}
