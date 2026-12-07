import { shell } from "electron"
import { execFile } from "node:child_process"
import { stat } from "node:fs/promises"
import { isAbsolute, join } from "node:path"
import { promisify } from "node:util"
import {
  providerSignInBrowserLabels,
  type ProviderSignInBrowser,
} from "../../shared/provider-sign-in-browser"
import { spawnExternalCommand } from "./external/app-launch"

const exec = promisify(execFile)

const browsers = {
  brave: {
    windows: "BraveSoftware/Brave-Browser/Application/brave.exe",
    mac: "com.brave.Browser",
    linux: "brave-browser",
  },
  chrome: {
    windows: "Google/Chrome/Application/chrome.exe",
    mac: "com.google.Chrome",
    linux: "google-chrome",
  },
  edge: {
    windows: "Microsoft/Edge/Application/msedge.exe",
    mac: "com.microsoft.edgemac",
    linux: "microsoft-edge",
  },
  firefox: {
    windows: "Mozilla Firefox/firefox.exe",
    mac: "org.mozilla.firefox",
    linux: "firefox",
  },
}

async function findWindowsBrowser(relativePath: string): Promise<string | undefined> {
  for (const directory of [
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    process.env.LOCALAPPDATA,
  ]) {
    if (!directory || !isAbsolute(directory)) continue
    const path = join(directory, relativePath)
    const info = await stat(path).catch(() => undefined)
    if (info?.isFile()) return path
  }
}

export async function openProviderSignInBrowser(
  url: string,
  browser: ProviderSignInBrowser = "system",
  shouldOpen?: () => boolean,
): Promise<void> {
  const target = URL.parse(url)
  if (!target || target.protocol !== "https:" || target.username || target.password) {
    throw new Error("The provider returned an invalid sign-in link.")
  }
  if (shouldOpen && !shouldOpen()) return
  if (browser === "system") {
    try {
      await shell.openExternal(target.href)
    } catch {
      throw new Error("Couldn't open the system default browser. Select another browser.")
    }
    return
  }

  const app = browsers[browser]
  try {
    if (process.platform === "win32") {
      const executable = await findWindowsBrowser(app.windows)
      if (shouldOpen && !shouldOpen()) return
      if (!executable) throw new Error("Browser executable not found")
      await spawnExternalCommand(process.platform, executable, [target.href])
    } else if (process.platform === "darwin") {
      await exec("/usr/bin/open", ["-b", app.mac, target.href])
    } else {
      await spawnExternalCommand(process.platform, app.linux, [target.href])
    }
  } catch {
    throw new Error(
      `Couldn't open ${providerSignInBrowserLabels[browser]}. Select System default or another browser.`,
    )
  }
}
