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

  /**
   * Build extended PATH with all common tool locations
   * @param currentPath - Current PATH value
   * @returns Extended PATH string
   */
  buildExtendedPath(currentPath?: string): string

  /**
   * Get the default shell for this platform
   * @returns Path to default shell executable
   */
  getDefaultShell(): string

  /**
   * Detect user's preferred shell (async, may spawn processes)
   * @returns Promise resolving to shell path
   */
  detectShell(): Promise<string>

  /**
   * Detect system locale
   * @returns Promise resolving to locale string (e.g., "en_US.UTF-8")
   */
  detectLocale(): Promise<string>

  /**
   * Build environment variables for shell/process execution
   * @param baseEnv - Base environment to extend
   * @returns Environment object with platform-specific additions
   */
  buildEnvironment(baseEnv?: Record<string, string>): Record<string, string>

  /**
   * Install CLI command to system
   * @param sourcePath - Path to CLI script source
   * @returns Promise with success status and optional error
   */
  installCli(sourcePath: string): Promise<{ success: boolean; error?: string }>

  /**
   * Uninstall CLI command from system
   * @returns Promise with success status and optional error
   */
  uninstallCli(): Promise<{ success: boolean; error?: string }>

  /**
   * Check if CLI command is installed
   * @param sourcePath - Path to CLI script source (for symlink verification)
   * @returns Whether CLI is properly installed
   */
  isCliInstalled(sourcePath: string): boolean

  /**
   * Execute a command and get output
   * Used for shell detection, locale detection, etc.
   * @param command - Command to execute
   * @param args - Command arguments
   * @param options - Execution options
   * @returns Promise with stdout and stderr
   */
  execCommand(
    command: string,
    args: string[],
    options?: { timeout?: number; env?: Record<string, string> },
  ): Promise<{ stdout: string; stderr: string }>
}
