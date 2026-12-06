import { app } from "electron"

const IS_DEV = !!process.env.ELECTRON_RENDERER_URL

export function getApiUrl(): string {
  return ""
}

export function isDev(): boolean {
  return IS_DEV
}
