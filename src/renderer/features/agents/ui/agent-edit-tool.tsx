"use client"

import { memo, useState, useEffect, useMemo, useCallback, useRef } from "react"
import { useAtomValue, useSetAtom } from "jotai"
import { useCodeTheme } from "../../../lib/hooks/use-code-theme"
import { highlightCode } from "../../../lib/themes/shiki-theme-loader"
import { IconSpinner, ExpandIcon, CollapseIcon } from "../../../components/ui/icons"
import { TextShimmer } from "../../../components/ui/text-shimmer"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../../components/ui/tooltip"
import { getDisplayPath, getToolStatus } from "./agent-tool-registry"
import { AgentToolInterrupted } from "./agent-tool-interrupted"
import { areToolPropsEqual } from "./agent-tool-utils"
import { getFileIconByExtension } from "../mentions/agents-file-mention"
import { useFileOpen } from "../mentions"
import { agentsDiffSidebarOpenAtom, agentsFocusedDiffFileAtom, selectedProjectAtom } from "../atoms"
import { cn } from "../../../lib/utils"

interface AgentEditToolProps {
  part: any
  messageId?: string
  partIndex?: number
  chatStatus?: string
}

function getLanguageFromFilename(filename: string): string {
  const ext = filename.split(".").pop()?.toLowerCase() || ""
  const langMap: Record<string, string> = {
    ts: "typescript",
    tsx: "tsx",
    js: "javascript",
    jsx: "jsx",
    py: "python",
    go: "go",
    rs: "rust",
    html: "html",
    css: "css",
    json: "json",
    md: "markdown",
    sh: "bash",
    bash: "bash",
  }
  return langMap[ext] || "plaintext"
}

function calculateDiffStatsFromPatch(
  patches: Array<{ lines?: string[] }>,
): { addedLines: number; removedLines: number } | null {
  if (!patches || patches.length === 0) return null

  let addedLines = 0
  let removedLines = 0

  for (const patch of patches) {
    if (!patch.lines) continue
    for (const line of patch.lines) {
      if (line.startsWith("+")) addedLines++
      else if (line.startsWith("-")) removedLines++
    }
  }

  return { addedLines, removedLines }
}

type DiffLine = { type: "added" | "removed" | "context"; content: string }

function getDiffLines(patches: Array<{ lines: string[] }>): DiffLine[] {
  const result: DiffLine[] = []

  if (!patches) return result

  for (const patch of patches) {
    for (const line of patch.lines) {
      if (line.startsWith("+")) {
        result.push({ type: "added", content: line.slice(1) })
      } else if (line.startsWith("-")) {
        result.push({ type: "removed", content: line.slice(1) })
      } else if (line.startsWith(" ")) {
        result.push({ type: "context", content: line.slice(1) })
      }
    }
  }

  return result
}

function useBatchHighlight(
  lines: DiffLine[],
  language: string,
  themeId: string,
  isStreaming: boolean = false,
): Map<number, string> {
  const [highlightedMap, setHighlightedMap] = useState<Map<number, string>>(() => new Map())

  const linesKey = useMemo(
    () => (isStreaming ? "" : lines.map((l) => l.content).join("\n")),
    [lines, isStreaming],
  )

  useEffect(() => {
    if (isStreaming) {
      return
    }

    if (lines.length === 0) {
      setHighlightedMap(new Map())
      return
    }

    let cancelled = false

    const highlightAll = async () => {
      const results = new Map<number, string>()
      for (let i = 0; i < lines.length; i++) {
        if (cancelled) return
        const content = lines[i].content || " "
        const highlighted = await highlightCode(content, language, themeId)
        results.set(i, highlighted)
      }

      if (!cancelled) {
        setHighlightedMap(results)
      }
    }

    const timer = setTimeout(() => {
      highlightAll().catch((error) => {
        console.error("Failed to highlight code:", error)
        if (!cancelled) {
          setHighlightedMap(new Map())
        }
      })
    }, 50)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [linesKey, language, themeId, lines.length, isStreaming])

  return highlightedMap
}

const DiffLineRow = memo(
  function DiffLineRow({
    line,
    highlightedHtml,
  }: {
    line: DiffLine
    highlightedHtml: string | undefined
  }) {
    return (
      <div
        className={cn(
          "px-2.5 py-0.5",
          line.type === "removed" &&
            "bg-red-500/10 dark:bg-red-500/15 border-l-2 border-red-500/50",
          line.type === "added" &&
            "bg-green-500/10 dark:bg-green-500/15 border-l-2 border-green-500/50",
          line.type === "context" && "border-l-2 border-transparent",
        )}
      >
        {highlightedHtml ? (
          <span
            className="whitespace-pre-wrap break-all [&_.shiki]:bg-transparent [&_pre]:bg-transparent [&_code]:bg-transparent"
            dangerouslySetInnerHTML={{ __html: highlightedHtml }}
          />
        ) : (
          <span
            className={cn(
              "whitespace-pre-wrap break-all",
              line.type === "removed" && "text-red-700 dark:text-red-300",
              line.type === "added" && "text-green-700 dark:text-green-300",
              line.type === "context" && "text-muted-foreground",
            )}
          >
            {line.content || " "}
          </span>
        )}
      </div>
    )
  },
  (prevProps, nextProps) =>
    prevProps.line.type === nextProps.line.type &&
    prevProps.line.content === nextProps.line.content &&
    prevProps.highlightedHtml === nextProps.highlightedHtml,
)

export const AgentEditTool = memo(function AgentEditTool({
  part,
  messageId,
  partIndex,
  chatStatus,
}: AgentEditToolProps) {
  const [isOutputExpanded, setIsOutputExpanded] = useState(false)
  const { isPending, isInterrupted } = getToolStatus(part, chatStatus)
  const codeTheme = useCodeTheme()

  const setDiffSidebarOpen = useSetAtom(agentsDiffSidebarOpenAtom)
  const setFocusedDiffFile = useSetAtom(agentsFocusedDiffFileAtom)
  const selectedProject = useAtomValue(selectedProjectAtom)
  const projectPath = selectedProject?.path
  const onOpenFile = useFileOpen()

  const isWriteMode = part.type === "tool-Write"
  const toolPrefix = isWriteMode ? "tool-Write" : "tool-Edit"

  const isActivelyStreaming = chatStatus === "streaming" || chatStatus === "submitted"
  const isInputStreaming = part.state === "input-streaming" && isActivelyStreaming

  const filePath = part.input?.file_path || ""
  const oldString = part.input?.old_string || ""
  const newString = part.input?.new_string || ""

  const writeContent = part.input?.content || ""

  const structuredPatch = part.output?.structuredPatch

  const filename = filePath ? filePath.split("/").pop() || "file" : ""

  const displayPath = useMemo(() => {
    return getDisplayPath(filePath, projectPath)
  }, [filePath, projectPath])

  const handleOpenInDiff = useCallback(() => {
    if (!displayPath) return
    setDiffSidebarOpen(true)
    setFocusedDiffFile(displayPath)
  }, [displayPath, setDiffSidebarOpen, setFocusedDiffFile])

  const handleHeaderClick = useCallback(() => {
    if (!isPending && !isInputStreaming) {
      setIsOutputExpanded((prev) => !prev)
    }
  }, [isPending, isInputStreaming])

  const handleFilenameClick = useCallback(
    (e: React.MouseEvent) => {
      if (filePath && onOpenFile) {
        e.stopPropagation()
        onOpenFile(filePath)
      }
    },
    [filePath, onOpenFile],
  )

  const handleExpandButtonClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation()
    setIsOutputExpanded((prev) => !prev)
  }, [])

  const handleContentClick = useCallback(() => {
    if (!isOutputExpanded && !isPending && !isInputStreaming) {
      setIsOutputExpanded(true)
    }
  }, [isOutputExpanded, isPending, isInputStreaming])

  const FileIcon = filename ? getFileIconByExtension(filename, true) : null
  const language = filename ? getLanguageFromFilename(filename) : "plaintext"

  const diffStats = useMemo(() => {
    if (isWriteMode) {
      const content = writeContent || part.output?.content || ""
      const addedLines = content ? content.split("\n").length : 0
      return { addedLines, removedLines: 0 }
    }
    if (structuredPatch) {
      return calculateDiffStatsFromPatch(structuredPatch)
    }
    if (newString) {
      return { addedLines: newString.split("\n").length, removedLines: 0 }
    }
    return null
  }, [structuredPatch, isWriteMode, writeContent, part.output?.content, newString])

  const diffLines = useMemo(() => {
    if (isWriteMode) {
      const content = writeContent || part.output?.content || ""
      if (!content) return []
      return content.split("\n").map((line: string) => ({
        type: "added" as const,
        content: line,
      }))
    }
    if (structuredPatch) {
      return getDiffLines(structuredPatch)
    }
    if (newString) {
      return newString.split("\n").map((line: string) => ({
        type: "added" as const,
        content: line,
      }))
    }
    return []
  }, [structuredPatch, isWriteMode, writeContent, part.output?.content, newString])

  const streamingContent = useMemo(() => {
    if (!isInputStreaming) return null
    if (isWriteMode) {
      return writeContent
    }
    return newString
  }, [isInputStreaming, isWriteMode, writeContent, newString])

  const [throttledStreamingContent, setThrottledStreamingContent] = useState<string | null>(null)
  const lastStreamingUpdateRef = useRef<number>(0)

  useEffect(() => {
    if (!isInputStreaming) {
      setThrottledStreamingContent(null)
      return
    }

    const now = Date.now()
    const timeSinceLastUpdate = now - lastStreamingUpdateRef.current

    if (timeSinceLastUpdate >= 100) {
      lastStreamingUpdateRef.current = now
      setThrottledStreamingContent(streamingContent)
    } else {
      const timer = setTimeout(() => {
        lastStreamingUpdateRef.current = Date.now()
        setThrottledStreamingContent(streamingContent)
      }, 100 - timeSinceLastUpdate)
      return () => clearTimeout(timer)
    }
  }, [streamingContent, isInputStreaming])

  const { streamingLines, shouldAlignBottom } = useMemo(() => {
    const content = throttledStreamingContent
    if (!content) return { streamingLines: [], shouldAlignBottom: false }
    const lines = content.split("\n")
    const totalLines = lines.length
    const displayedLines = totalLines <= 3 ? lines : lines.slice(-15)
    return {
      streamingLines: displayedLines.map((line: string) => ({
        type: "added" as const,
        content: line,
      })),
      shouldAlignBottom: totalLines > 3,
    }
  }, [throttledStreamingContent])

  const activeLines = useMemo(
    () => (isInputStreaming && streamingLines.length > 0 ? streamingLines : diffLines),
    [isInputStreaming, streamingLines, diffLines],
  )

  const firstChangeIndex = useMemo(() => {
    const firstAdded = activeLines.findIndex((line: DiffLine) => line.type === "added")
    if (firstAdded !== -1) return firstAdded
    return activeLines.findIndex((line: DiffLine) => line.type === "removed")
  }, [activeLines])

  const displayLines = useMemo(
    () =>
      !isOutputExpanded && firstChangeIndex > 0
        ? [...activeLines.slice(firstChangeIndex), ...activeLines.slice(0, firstChangeIndex)]
        : activeLines,
    [activeLines, isOutputExpanded, firstChangeIndex],
  )

  const highlightedMap = useBatchHighlight(displayLines, language, codeTheme, isInputStreaming)

  const hasVisibleContent =
    displayLines.length > 0 ||
    (isInputStreaming && (throttledStreamingContent || newString || writeContent))

  const headerAction = useMemo(() => {
    if (isWriteMode) {
      return isInputStreaming ? "Creating" : "Created"
    }
    return isInputStreaming ? "Editing" : "Edited"
  }, [isWriteMode, isInputStreaming])

  if (!filePath) {
    if (isInterrupted) {
      return <AgentToolInterrupted toolName={isWriteMode ? "Write" : "Edit"} />
    }
    return (
      <div className="flex items-center gap-1.5 px-2 py-0.5">
        <span className="text-xs text-muted-foreground">
          {isPending ? (
            <TextShimmer as="span" duration={1.2}>
              {headerAction}
            </TextShimmer>
          ) : (
            headerAction
          )}
        </span>
      </div>
    )
  }

  return (
    <div
      data-message-id={messageId}
      data-part-index={partIndex}
      data-part-type={toolPrefix}
      data-tool-file-path={displayPath}
      className="rounded-lg border border-border bg-muted/30 overflow-hidden mx-2"
    >
      {}
      <div
        onClick={hasVisibleContent ? handleHeaderClick : undefined}
        className={cn(
          "flex items-center justify-between pl-2.5 pr-0.5 h-7",
          hasVisibleContent &&
            !isPending &&
            !isInputStreaming &&
            "cursor-pointer hover:bg-muted/50 transition-colors duration-150",
        )}
      >
        <div
          onClick={handleFilenameClick}
          className={cn(
            "flex items-center gap-1.5 text-xs truncate flex-1 min-w-0",
            displayPath && "cursor-pointer hover:text-foreground",
          )}
        >
          {FileIcon && <FileIcon className="w-2.5 h-2.5 flex-shrink-0 text-muted-foreground" />}
          {}
          <Tooltip>
            <TooltipTrigger asChild>
              {isPending || isInputStreaming ? (
                <TextShimmer as="span" duration={1.2} className="truncate">
                  {filename}
                </TextShimmer>
              ) : (
                <span className="truncate text-foreground">{filename}</span>
              )}
            </TooltipTrigger>
            <TooltipContent
              side="top"
              className="px-2 py-1.5 max-w-none flex items-center justify-center"
            >
              <span className="font-mono text-[10px] text-muted-foreground whitespace-nowrap leading-none">
                {displayPath}
              </span>
            </TooltipContent>
          </Tooltip>
        </div>

        {}
        <div className="flex items-center gap-1.5 flex-shrink-0 ml-2">
          {}
          {!isPending && !isInputStreaming && diffStats && (
            <div className="flex items-center gap-1.5 text-xs">
              <span className="text-green-600 dark:text-green-400">+{diffStats.addedLines}</span>
              {diffStats.removedLines > 0 && (
                <span className="text-red-600 dark:text-red-400">-{diffStats.removedLines}</span>
              )}
            </div>
          )}

          {}
          <div className="w-6 h-6 flex items-center justify-center">
            {isPending || isInputStreaming ? (
              <IconSpinner className="w-3 h-3" />
            ) : hasVisibleContent ? (
              <button
                onClick={handleExpandButtonClick}
                className="p-1 rounded-md hover:bg-accent transition-[background-color,transform] duration-150 ease-out active:scale-95"
              >
                <div className="relative w-4 h-4">
                  <ExpandIcon
                    className={cn(
                      "absolute inset-0 w-4 h-4 text-muted-foreground transition-[opacity,transform] duration-200 ease-out",
                      isOutputExpanded ? "opacity-0 scale-75" : "opacity-100 scale-100",
                    )}
                  />
                  <CollapseIcon
                    className={cn(
                      "absolute inset-0 w-4 h-4 text-muted-foreground transition-[opacity,transform] duration-200 ease-out",
                      isOutputExpanded ? "opacity-100 scale-100" : "opacity-0 scale-75",
                    )}
                  />
                </div>
              </button>
            ) : null}
          </div>
        </div>
      </div>

      {}
      {hasVisibleContent && (
        <div
          onClick={handleContentClick}
          className={cn(
            "border-t border-border transition-colors duration-150 font-mono text-xs",
            isOutputExpanded ? "max-h-[200px] overflow-y-auto" : "h-[72px] overflow-hidden",
            !isOutputExpanded &&
              !isPending &&
              !isInputStreaming &&
              "cursor-pointer hover:bg-muted/50",
            isInputStreaming && shouldAlignBottom && "flex flex-col justify-end",
          )}
        >
          {}
          {displayLines.length > 0 ? (
            <div className={cn(isInputStreaming && shouldAlignBottom && "flex-shrink-0")}>
              {displayLines.map((line: DiffLine, idx: number) => (
                <DiffLineRow
                  key={`${line.type}-${idx}`}
                  line={line}
                  highlightedHtml={highlightedMap.get(idx)}
                />
              ))}
            </div>
          ) : throttledStreamingContent || newString ? (
            <div
              className={cn(
                "px-2.5 py-1.5 text-green-700 dark:text-green-300 whitespace-pre-wrap break-all",
                isInputStreaming && shouldAlignBottom && "flex-shrink-0",
              )}
            >
              {isInputStreaming && !isOutputExpanded
                ? (throttledStreamingContent || newString).slice(-500)
                : throttledStreamingContent || newString}
            </div>
          ) : null}
        </div>
      )}
    </div>
  )
}, areToolPropsEqual)
