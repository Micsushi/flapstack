import { AuthStore, AuthData, AuthUser } from "./auth-store"
import { app, BrowserWindow } from "electron"

export class AuthManager {
  private store: AuthStore
  private refreshTimer?: NodeJS.Timeout

  constructor(isDev: boolean = false) {
    this.store = new AuthStore(app.getPath("userData"))
    if (isDev) {
      console.log("[AuthManager] Hosted desktop sign-in disabled in dev mode")
    }
  }

  setOnTokenRefresh(callback: (authData: AuthData) => void): void {
    void callback
  }

  async exchangeCode(code: string): Promise<AuthData> {
    void code
    throw new Error("Hosted desktop sign-in is disabled in Flapstack")
  }

  private getDeviceInfo(): string {
    const platform = process.platform
    const arch = process.arch
    const version = app.getVersion()
    return `Flapstack ${version} (${platform} ${arch})`
  }

  async getValidToken(): Promise<string | null> {
    return null
  }

  async refresh(): Promise<boolean> {
    return false
  }

  private scheduleRefresh(): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer)
    }

    const authData = this.store.load()
    if (!authData) return

    const expiresAt = new Date(authData.expiresAt).getTime()
    const now = Date.now()

    const refreshIn = Math.max(0, expiresAt - now - 5 * 60 * 1000)

    this.refreshTimer = setTimeout(() => {
      this.refresh().catch(() => console.warn("[AuthManager] Could not refresh hosted sign-in"))
    }, refreshIn)

    console.log(`Scheduled token refresh in ${Math.round(refreshIn / 1000 / 60)} minutes`)
  }

  isAuthenticated(): boolean {
    return false
  }

  getUser(): AuthUser | null {
    return null
  }

  getAuth(): AuthData | null {
    return null
  }

  logout(): void {
    if (this.refreshTimer) {
      clearTimeout(this.refreshTimer)
      this.refreshTimer = undefined
    }
    this.store.clear()
  }

  startAuthFlow(mainWindow: BrowserWindow | null): void {
    void mainWindow
    console.log("[AuthManager] Hosted desktop sign-in is disabled in Flapstack")
  }

  async updateUser(updates: { name?: string }): Promise<AuthUser | null> {
    void updates
    return null
  }

  async fetchUserPlan(): Promise<{ email: string; plan: string; status: string | null } | null> {
    return null
  }
}

let authManagerInstance: AuthManager | null = null

export function initAuthManager(isDev: boolean = false): AuthManager {
  if (!authManagerInstance) {
    authManagerInstance = new AuthManager(isDev)
  }
  return authManagerInstance
}

export function getAuthManager(): AuthManager | null {
  return authManagerInstance
}
