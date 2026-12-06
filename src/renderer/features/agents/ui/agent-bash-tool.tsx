"use client"

import { memo, useMemo, useState } from "react"
import { BookOpen, ChevronRight, FileSearch, FileText, Files } from "lucide-react"
import { CustomTerminalIcon, IconSpinner } from "../../../components/ui/icons"
import { TextShimmer } from "../../../components/ui/text-shimmer"
import { cn } from "../../../lib/utils"
import { getToolStatus } from "./agent-tool-registry"
import { AgentToolInterrupted } from "./agent-tool-interrupted"
import { areToolPropsEqual } from "./agent-tool-utils"
import { commandStep, formatSavedCommandStep } from "../../../../shared/command-step"

interface AgentBashToolProps {
  part: any
  messageId?: string
  partIndex?: number
  chatStatus?: string
}

function getSkillReadName(command: string): string | undefined {
  const shellCommand = command
    .trim()
    .replace(
      /^(?:"[^"\r\n]*[\\/](?:pwsh|powershell)(?:\.exe)?"|(?:pwsh|powershell)(?:\.exe)?)\s+-Command\s+"([^\r\n]*)"$/i,
      "$1",
    )
  const read = shellCommand.match(
    /^(?:Get-Content(?:\s+-(?:LiteralPath|Path|Raw))*|cat(?:\s+--)?)\s+(?:'([^'\r\n]+)'|"([^"\r\n]+)"|([^\s"';&|<>]+))$/i,
  )
  const path = read?.[1] ?? read?.[2] ?? read?.[3] ?? ""
  return path.match(/(?:^|[\\/])([a-z0-9][a-z0-9._-]*)[\\/]SKILL\.md$/i)?.[1]
}

export const AgentBashTool = memo(
  function AgentBashTool({ part, messageId, partIndex, chatStatus }: AgentBashToolProps) {
    const [isExpanded, setIsExpanded] = useState(false)

    const { isPending, isError, isInterrupted } = getToolStatus(part, chatStatus)
    const rawCommand = part.input?.command
    const command =
      typeof rawCommand === "string" ? rawCommand : rawCommand ? String(rawCommand) : ""
    const skillName = useMemo(() => getSkillReadName(command), [command])

    if (isPending && part.state === "input-streaming") {
      return (
        <div className="flex min-h-7 items-center gap-2 px-2 text-xs text-muted-foreground">
          <CustomTerminalIcon aria-hidden="true" className="size-3.5 shrink-0" />
          <TextShimmer as="span" duration={1.2} className="text-xs">
            Generating command
          </TextShimmer>
        </div>
      )
    }

    if (!command) return <AgentToolInterrupted toolName="Command" />

    const exitCode = part.output?.exitCode ?? part.output?.exit_code
    const failed = isError || (exitCode != null && exitCode !== 0)
    const step = part.input?.step
    let label =
      (typeof step === "string" && !/^(?:Ran|Running) a shell command$/.test(step)
        ? formatSavedCommandStep(step, isPending)
        : undefined) ||
      (skillName
        ? isPending
          ? "Reading skill"
          : "Read skill"
        : commandStep(command, isPending, part.input?.commandActions))
    let Icon: typeof CustomTerminalIcon | typeof BookOpen = CustomTerminalIcon
    if (skillName) Icon = BookOpen
    else if (/^Search(?:ed|ing)\b/.test(label)) Icon = FileSearch
    else if (/^List(?:ed|ing) files\b/.test(label)) Icon = Files
    else if (/^(?:Read|Reading)\b/.test(label)) Icon = FileText
    if (isInterrupted) label = skillName ? "Skill read interrupted" : "Command interrupted"
    if (failed) label = skillName ? "Skill read failed" : "Command failed"

    const stdout =
      typeof part.output === "string"
        ? part.output
        : part.output?.stdout || part.output?.output || part.output?.summary || ""
    const stderr = part.output?.stderr || part.errorText || ""

    return (
      <div
        data-message-id={messageId}
        data-part-index={partIndex}
        data-part-type="tool-Bash"
        className="min-w-0"
      >
        <button
          type="button"
          aria-expanded={isExpanded}
          onClick={() => setIsExpanded((expanded) => !expanded)}
          className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-muted-foreground hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring sm:min-h-7"
        >
          <Icon aria-hidden="true" className="size-3.5 shrink-0" />
          <span className={cn("min-w-0 truncate", failed && "text-destructive")}>
            {label}
            {skillName && <span className="font-medium"> {skillName}</span>}
          </span>
          {isPending && <IconSpinner aria-hidden="true" className="size-3 shrink-0" />}
          <ChevronRight
            aria-hidden="true"
            className={cn("size-3.5 shrink-0", isExpanded && "rotate-90")}
          />
        </button>

        {isExpanded && (
          <div
            data-command-details
            className="ml-4 border-l border-border py-1 pl-3 pr-2 font-mono text-xs"
          >
            <pre className="whitespace-pre-wrap break-words text-foreground">{command}</pre>
            {stdout && (
              <pre className="mt-1.5 whitespace-pre-wrap break-words text-muted-foreground">
                {stdout}
              </pre>
            )}
            {stderr && (
              <pre
                className={cn(
                  "mt-1.5 whitespace-pre-wrap break-words",
                  failed ? "text-destructive" : "text-muted-foreground",
                )}
              >
                {stderr}
              </pre>
            )}
            {failed && exitCode != null && (
              <p className="mt-1.5 text-destructive">Exit code {exitCode}</p>
            )}
          </div>
        )}
      </div>
    )
  },
  (prev, next) =>
    prev.partIndex === next.partIndex &&
    prev.part.errorText === next.part.errorText &&
    areToolPropsEqual(prev, next),
)
