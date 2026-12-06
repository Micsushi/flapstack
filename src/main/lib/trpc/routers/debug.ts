import { router, publicProcedure } from "../index"
import { getDatabase, projects, chats, subChats } from "../../db"
import { app, shell } from "electron"
import { getAuthManager } from "../../../index"
import { z } from "zod"
import { clearNetworkCache } from "../../ollama/network-detector"
import {
  getRuntimeActivityFixtureSettings,
  isRuntimeActivityFixtureAvailable,
  setRuntimeActivityFixtureSettings,
} from "../../agent-runtime/activity-fixture-settings"
import { isPreviewExecutable, resolveFlapstackProtocol } from "../../mcp-test-control/lifecycle"

const IS_DEV = !!process.env.ELECTRON_RENDERER_URL
const PROTOCOL = resolveFlapstackProtocol(IS_DEV, !IS_DEV && isPreviewExecutable())

let simulateOfflineMode = false

export function isOfflineSimulated(): boolean {
  return simulateOfflineMode
}

export const debugRouter = router({
  getRuntimeActivityFixtureSettings: publicProcedure.query(() => {
    return {
      ...getRuntimeActivityFixtureSettings(),
      available: isRuntimeActivityFixtureAvailable(app.isPackaged, IS_DEV),
    }
  }),

  setRuntimeActivityFixtureSettings: publicProcedure
    .input(z.object({ enabled: z.boolean() }).strict())
    .mutation(({ input }) => {
      if (!isRuntimeActivityFixtureAvailable(app.isPackaged, IS_DEV)) {
        throw new Error("Runtime activity test controls are available only in development builds.")
      }
      return { ...setRuntimeActivityFixtureSettings(input), available: true }
    }),

  getSystemInfo: publicProcedure.query(() => {
    let protocolRegistered = false
    try {
      protocolRegistered = process.defaultApp
        ? app.isDefaultProtocolClient(PROTOCOL, process.execPath, [process.argv[1]!])
        : app.isDefaultProtocolClient(PROTOCOL)
    } catch {
      protocolRegistered = false
    }

    return {
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      isDev: IS_DEV,
      userDataPath: app.getPath("userData"),
      protocolRegistered,
    }
  }),

  getDbStats: publicProcedure.query(() => {
    const db = getDatabase()
    const projectCount = db.select().from(projects).all().length
    const chatCount = db.select().from(chats).all().length
    const subChatCount = db.select().from(subChats).all().length

    return {
      projects: projectCount,
      chats: chatCount,
      subChats: subChatCount,
    }
  }),

  clearChats: publicProcedure.mutation(() => {
    const db = getDatabase()
    db.delete(subChats).run()
    db.delete(chats).run()
    console.log("[Debug] Cleared all chats and sub-chats")
    return { success: true }
  }),

  clearAllData: publicProcedure.mutation(() => {
    const db = getDatabase()
    db.delete(subChats).run()
    db.delete(chats).run()
    db.delete(projects).run()
    console.log("[Debug] Cleared all database data")
    return { success: true }
  }),

  logout: publicProcedure.mutation(() => {
    const authManager = getAuthManager()
    authManager.logout()
    console.log("[Debug] User logged out")
    return { success: true }
  }),

  openUserDataFolder: publicProcedure.mutation(async () => {
    const userDataPath = app.getPath("userData")
    const opened = await shell.openPath(userDataPath).then(
      (error) => error === "",
      () => false,
    )
    if (!opened) throw new Error("Could not open the app data folder.")
    return { success: true }
  }),

  getOfflineSimulation: publicProcedure.query(() => {
    return { enabled: simulateOfflineMode }
  }),

  setOfflineSimulation: publicProcedure
    .input(z.object({ enabled: z.boolean() }))
    .mutation(({ input }) => {
      simulateOfflineMode = input.enabled
      clearNetworkCache()
      console.log(`[Debug] Offline simulation ${input.enabled ? "enabled" : "disabled"}`)
      return { success: true, enabled: simulateOfflineMode }
    }),
})
