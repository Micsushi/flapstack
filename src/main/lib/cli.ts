import { app } from "electron"
import { join } from "path"
import { platform } from "./platform"
import { queueLaunchDirectoryFromArgv, takePendingLaunchDirectory } from "./cli-launch"

export function getLaunchDirectory(): string | null {
  return takePendingLaunchDirectory()
}

export function parseLaunchDirectory(): void {
  const directory = queueLaunchDirectoryFromArgv(process.argv, {
    defaultApp: Boolean(process.defaultApp),
  })
  if (directory) console.log("[CLI] Launch directory:", directory)
}

function getCliSourcePath(): string {
  const cliName = platform.getCliConfig().scriptName
  if (app.isPackaged) {
    return join(process.resourcesPath, "cli", cliName)
  }
  return join(__dirname, "..", "..", "resources", "cli", cliName)
}

export function isCliInstalled(): boolean {
  return platform.isCliInstalled(getCliSourcePath())
}

export async function installCli(): Promise<{
  success: boolean
  error?: string
}> {
  return platform.installCli(getCliSourcePath())
}

export async function uninstallCli(): Promise<{
  success: boolean
  error?: string
}> {
  return platform.uninstallCli()
}
