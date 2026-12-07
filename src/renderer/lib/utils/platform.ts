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

export function getFileManagerName(
  platform: ReturnType<typeof getPlatform> = getPlatform(),
): string {
  if (platform === "darwin") return "Finder"
  if (platform === "win32") return "File Explorer"
  return "File Manager"
}
