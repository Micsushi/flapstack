import type { PlatformProvider } from "./types"
import { WindowsPlatformProvider } from "./windows"
import { DarwinPlatformProvider } from "./darwin"
import { LinuxPlatformProvider } from "./linux"

export type { PlatformProvider } from "./types"

let windowsProvider: WindowsPlatformProvider | null = null
let darwinProvider: DarwinPlatformProvider | null = null
let linuxProvider: LinuxPlatformProvider | null = null

function getPlatformProvider(platformId: "win32" | "darwin" | "linux"): PlatformProvider {
  switch (platformId) {
    case "win32":
      if (!windowsProvider) {
        windowsProvider = new WindowsPlatformProvider()
      }
      return windowsProvider
    case "darwin":
      if (!darwinProvider) {
        darwinProvider = new DarwinPlatformProvider()
      }
      return darwinProvider
    case "linux":
      if (!linuxProvider) {
        linuxProvider = new LinuxPlatformProvider()
      }
      return linuxProvider
    default:
      throw new Error(`Unsupported platform: ${platformId}`)
  }
}

function getCurrentPlatformProvider(): PlatformProvider {
  const platformId = process.platform as "win32" | "darwin" | "linux"
  return getPlatformProvider(platformId)
}

export const platform = getCurrentPlatformProvider()

export function getDefaultShell(): string {
  return platform.getDefaultShell()
}

export async function detectShell(): Promise<string> {
  return platform.detectShell()
}

export async function detectLocale(): Promise<string> {
  return platform.detectLocale()
}

export function isWindows(): boolean {
  return platform.platform === "win32"
}
