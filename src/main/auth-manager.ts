import { AuthStore, AuthData, AuthUser } from "./auth-store"
import { app, BrowserWindow } from "electron"

export class AuthManager {
  private store: AuthStore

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

  async getValidToken(): Promise<string | null> {
    return null
  }

  async refresh(): Promise<boolean> {
    return false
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
