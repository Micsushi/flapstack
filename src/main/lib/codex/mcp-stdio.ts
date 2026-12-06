import { isAbsolute, resolve } from "node:path"

type CodexStdioTransport = {
  command?: string | null
  args?: string[] | null
  cwd?: string | null
}

export type ResolvedCodexStdioLaunch = {
  command: string | undefined
  args: string[]
  cwd: string | undefined
}

function isExplicitRelativePath(value: string): boolean {
  return value.startsWith("./") || value.startsWith("../")
}

export function resolveCodexStdioLaunch(transport: CodexStdioTransport): ResolvedCodexStdioLaunch {
  const configuredCwd = transport.cwd?.trim() || undefined
  const absoluteCwd = configuredCwd && isAbsolute(configuredCwd) ? configuredCwd : undefined
  const configuredCommand = transport.command?.trim() || undefined

  return {
    command:
      configuredCommand && absoluteCwd && isExplicitRelativePath(configuredCommand)
        ? resolve(absoluteCwd, configuredCommand)
        : configuredCommand,
    args: (transport.args || []).map((argument) =>
      absoluteCwd && isExplicitRelativePath(argument) ? resolve(absoluteCwd, argument) : argument,
    ),
    cwd: absoluteCwd,
  }
}
