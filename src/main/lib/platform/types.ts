export interface ShellConfig {
  executable: string
  loginArgs: string[]
  execArgs: (command: string) => string[]
}

export interface PathConfig {
  separator: string
  commonPaths: string[]
  localBin: string
  packageManagerPaths: string[]
}

export interface CliConfig {
  installPath: string
  scriptName: string
  requiresAdmin: boolean
}

export interface EnvironmentConfig {
  homeVar: string
  userVar: string
  additionalVars: Record<string, string>
}

export interface PlatformProvider {
  readonly platform: "win32" | "darwin" | "linux"

  readonly displayName: string

  getShellConfig(): ShellConfig

  getPathConfig(): PathConfig

  getCliConfig(): CliConfig

  getEnvironmentConfig(): EnvironmentConfig

  buildExtendedPath(currentPath?: string): string

  getDefaultShell(): string

  detectShell(): Promise<string>

  detectLocale(): Promise<string>

  buildEnvironment(baseEnv?: Record<string, string>): Record<string, string>

  installCli(sourcePath: string): Promise<{ success: boolean; error?: string }>

  uninstallCli(): Promise<{ success: boolean; error?: string }>

  isCliInstalled(sourcePath: string): boolean

  execCommand(
    command: string,
    args: string[],
    options?: { timeout?: number; env?: Record<string, string> },
  ): Promise<{ stdout: string; stderr: string }>
}
