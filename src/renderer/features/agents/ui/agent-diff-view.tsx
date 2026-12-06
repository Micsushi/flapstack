"use client"

import {
  Component,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  forwardRef,
  useImperativeHandle,
  startTransition,
  useDeferredValue,
  type ReactNode,
  type ErrorInfo,
} from "react"
import { useAtom, useAtomValue, useSetAtom } from "jotai"
import {
  agentsFocusedDiffFileAtom,
  filteredDiffFilesAtom,
  viewedFilesAtomFamily,
  fileViewerOpenAtomFamily,
  diffViewDisplayModeAtom,
  diffSidebarOpenAtomFamily,
  type ViewedFileState,
} from "../atoms"
import { preferredEditorAtom } from "../../../lib/atoms"
import { APP_META } from "../../../../shared/external-apps"
import { PatchDiff, FileDiff } from "@pierre/diffs/react"
import { parseDiffFromFile, type SelectedLineRange } from "@pierre/diffs"
import { DiffComments, type DiffCommentDraft } from "./diff-comments"
import { BoundedDiffReview } from "./bounded-diff-review"
import { useAgentSubChatStore } from "../stores/sub-chat-store"
import { useBetaFeatures } from "../../settings/use-beta-features"
import { diffAnnotationAnchorSchema } from "../../../../shared/diff-annotations"
import { applyPatch, reversePatch, parsePatch } from "diff"
import { useCodeTheme } from "../../../lib/hooks/use-code-theme"
import { getShikiTheme } from "../../../lib/themes/diff-view-highlighter"
import { useTheme } from "next-themes"
import { toast } from "sonner"
import { AlertTriangle, Check, ChevronDown, Columns2, Rows2 } from "lucide-react"
import { ClipboardIcon, ExternalLinkIcon, FolderIcon, UndoIcon } from "../../../components/ui/icons"
import { useVirtualizer } from "@tanstack/react-virtual"
import { getFileIconByExtension } from "../mentions/agents-file-mention"
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "../../../components/ui/alert-dialog"
import { Button } from "../../../components/ui/button"
import {
  IconSpinner,
  PullRequestIcon,
  IconChatBubble,
  ExpandIcon,
  CollapseIcon,
} from "../../../components/ui/icons"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../../components/ui/tooltip"
import { Kbd } from "../../../components/ui/kbd"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "../../../components/ui/context-menu"
const useIsHydrated = () => true
import { cn } from "../../../lib/utils"
import { getFileManagerName, isDesktopApp } from "../../../lib/utils/platform"
import { writeClipboardText } from "../../../lib/clipboard"
import { api } from "../../../lib/mock-api"
import { trpcClient } from "../../../lib/trpc"
import { remoteApi } from "../../../lib/remote-api"
import {
  diffViewModeAtom,
  splitUnifiedDiffByFile,
  type DiffViewMode,
  type ParsedDiffFile,
} from "./agent-diff-model"
export {
  diffViewModeAtom,
  splitUnifiedDiffByFile,
  type DiffViewMode,
  type ParsedDiffFile,
} from "./agent-diff-model"

const LARGE_DIFF_LINE_THRESHOLD = 2000
const EMPTY_FILE_CONTENTS: Record<string, string> = {}

function hashString(str: string): string {
  let hash = 5381
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) + hash + str.charCodeAt(i)
  }
  return (hash >>> 0).toString(36)
}

interface DiffErrorBoundaryProps {
  children: ReactNode
  fileName: string
  rawDiff?: string
}

interface DiffErrorBoundaryState {
  hasError: boolean
  error: Error | null
  prevRawDiff: string | undefined
}

class DiffErrorBoundary extends Component<DiffErrorBoundaryProps, DiffErrorBoundaryState> {
  constructor(props: DiffErrorBoundaryProps) {
    super(props)
    this.state = { hasError: false, error: null, prevRawDiff: props.rawDiff }
  }

  static getDerivedStateFromError(error: Error): Partial<DiffErrorBoundaryState> {
    return { hasError: true, error }
  }

  static getDerivedStateFromProps(
    props: DiffErrorBoundaryProps,
    state: DiffErrorBoundaryState,
  ): Partial<DiffErrorBoundaryState> | null {
    if (props.rawDiff !== state.prevRawDiff) {
      return { hasError: false, error: null, prevRawDiff: props.rawDiff }
    }
    return null
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo) {}

  render() {
    if (this.state.hasError) {
      if (this.props.rawDiff) {
        const lines = this.props.rawDiff.split("\n")
        const firstHunkIdx = lines.findIndex((l) => l.startsWith("@@"))
        const contentLines = firstHunkIdx > 0 ? lines.slice(firstHunkIdx) : lines

        return (
          <div className="text-xs font-mono overflow-x-auto">
            {contentLines.map((line, i) => {
              let className = "block px-3 py-px min-h-[20px]"
              if (line.startsWith("+") && !line.startsWith("+++")) {
                className += " text-emerald-600 dark:text-emerald-400 bg-emerald-500/10"
              } else if (line.startsWith("-") && !line.startsWith("---")) {
                className += " text-red-600 dark:text-red-400 bg-red-500/10"
              } else if (line.startsWith("@@")) {
                className += " text-muted-foreground bg-blue-500/5 py-1 mt-1 first:mt-0"
              }
              return (
                <code key={i} className={className}>
                  {line || " "}
                </code>
              )
            })}
          </div>
        )
      }
      return (
        <div className="flex items-center gap-2 p-4 text-sm text-yellow-600 dark:text-yellow-500 bg-yellow-50 dark:bg-yellow-950/30 rounded-md">
          <AlertTriangle className="h-4 w-4 flex-shrink-0" />
          <span>
            Failed to render diff for this file. The diff format may be corrupted or truncated.
          </span>
        </div>
      )
    }

    return this.props.children
  }
}

function reconstructOldContent(newContent: string, patchText: string): string | null {
  try {
    const patches = parsePatch(patchText)
    if (patches.length === 0) return null
    const reversed = reversePatch(patches)
    const result = applyPatch(newContent, reversed[0]!)
    if (result === false) return null
    return result
  } catch {
    return null
  }
}

const PIERRE_DIFFS_THEME_CSS = `
  /* Separator expand buttons */
  [data-separator-wrapper] {
    color: hsl(var(--muted-foreground));
  }
  [data-expand-button] {
    width: 54px !important;
    height: 32px !important;
    border-radius: 4px;
    opacity: 0.5;
    transition: opacity 0.15s, background-color 0.15s;
  }
  [data-separator-wrapper][data-separator-multi-button] {
    grid-template-rows: 28px 28px !important;
  }
  [data-separator-wrapper][data-separator-multi-button] [data-expand-button] {
    height: 28px !important;
  }
  [data-expand-button] [data-icon] {
    width: 20px;
    height: 20px;
  }
  [data-expand-button]:hover {
    opacity: 1;
    background-color: hsl(var(--muted-foreground) / 0.15) !important;
  }
  [data-separator-content] {
    opacity: 0.5;
    font-size: 12px;
  }

  [data-separator="line-info"][data-separator-first] {
    margin-top: 4px;
  }
  [data-separator="line-info"][data-separator-last] {
    margin-bottom: 4px;
  }

  [data-disable-line-numbers][data-indicators='classic'] [data-column-content] {
    padding-inline-start: calc(2ch + 1ch);
  }
  [data-disable-line-numbers][data-indicators='classic'] [data-line-type='change-addition'] [data-column-content]::before,
  [data-disable-line-numbers][data-indicators='classic'] [data-line-type='change-deletion'] [data-column-content]::before {
    left: 1ch;
  }

  /* Show scrollbar only on hover */
  [data-code] {
    padding-bottom: 0 !important;
  }
  [data-code]::-webkit-scrollbar {
    height: 8px !important;
    background: transparent !important;
  }
  [data-code]::-webkit-scrollbar-track {
    background: transparent !important;
  }
  [data-code]::-webkit-scrollbar-thumb {
    background-color: transparent !important;
    border-radius: 4px !important;
  }
  [data-code]:hover::-webkit-scrollbar-thumb {
    background-color: hsl(var(--muted-foreground) / 0.3) !important;
  }

  /* Light theme overrides */
  [data-diffs][data-theme-type='light'] {
    --diffs-gap-style: none !important;
    --diffs-light-bg: hsl(var(--background)) !important;
    --diffs-bg-context-override: hsl(var(--background)) !important;
    --diffs-bg-separator-override: hsl(var(--background)) !important;
    --diffs-light-addition-color: hsl(160, 77%, 35%) !important;
    --diffs-bg-addition-override: hsl(160, 77%, 88%) !important;
    --diffs-bg-addition-number-override: hsl(160, 77%, 85%) !important;
    --diffs-bg-addition-hover-override: hsl(160, 77%, 82%) !important;
    --diffs-light-deletion-color: hsl(10, 100%, 40%) !important;
    --diffs-bg-deletion-override: hsl(10, 100%, 90%) !important;
    --diffs-bg-deletion-number-override: hsl(10, 100%, 87%) !important;
    --diffs-bg-deletion-hover-override: hsl(10, 100%, 84%) !important;
    --diffs-fg-number-override: hsl(var(--muted-foreground)) !important;
  }

  /* Dark theme overrides */
  [data-diffs][data-theme-type='dark'] {
    --diffs-gap-style: none !important;
    --diffs-dark-bg: hsl(var(--background)) !important;
    --diffs-bg-context-override: hsl(var(--background)) !important;
    --diffs-bg-separator-override: hsl(var(--background)) !important;
    --diffs-bg-hover-override: hsl(0, 0%, 22%) !important;
    --diffs-dark-addition-color: hsl(130, 50%, 50%) !important;
    --diffs-bg-addition-override: hsl(130, 30%, 20%) !important;
    --diffs-bg-addition-number-override: hsl(130, 30%, 18%) !important;
    --diffs-bg-addition-hover-override: hsl(130, 30%, 25%) !important;
    --diffs-dark-deletion-color: hsl(12, 50%, 55%) !important;
    --diffs-bg-deletion-override: hsl(12, 30%, 18%) !important;
    --diffs-bg-deletion-number-override: hsl(12, 30%, 16%) !important;
    --diffs-bg-deletion-hover-override: hsl(12, 30%, 23%) !important;
    --diffs-fg-number-override: hsl(var(--muted-foreground)) !important;
  }
`

interface FileDiffCardProps {
  onComment?: (file: ParsedDiffFile, range: SelectedLineRange) => void
  file: ParsedDiffFile
  isLight: boolean
  isCollapsed: boolean
  toggleCollapsed: (fileKey: string) => void
  isFullExpanded: boolean
  toggleFullExpanded: (fileKey: string) => void
  hasContent: boolean
  isLoadingContent: boolean
  diffMode: DiffViewMode
  fileContent?: string
  shikiTheme: string
  worktreePath?: string
  onDiscardFile?: (file: ParsedDiffFile) => void
  isViewed: boolean
  onToggleViewed: (fileKey: string, diffText: string) => void
  showViewed?: boolean
  chatId?: string
}

const fileDiffCardAreEqual = (prev: FileDiffCardProps, next: FileDiffCardProps): boolean => {
  if (prev.file.key !== next.file.key) return false
  if (prev.file.oldPath !== next.file.oldPath || prev.file.newPath !== next.file.newPath)
    return false
  if (prev.file.diffText !== next.file.diffText) return false
  if (prev.file.observedDiffHash !== next.file.observedDiffHash) return false
  if (prev.onComment !== next.onComment) return false
  if (prev.onDiscardFile !== next.onDiscardFile) return false
  if (prev.onDiscardFile && prev.file !== next.file) return false
  if (prev.isCollapsed !== next.isCollapsed) return false
  if (prev.isFullExpanded !== next.isFullExpanded) return false
  if (prev.hasContent !== next.hasContent) return false
  if (prev.isLoadingContent !== next.isLoadingContent) return false
  if (!!prev.fileContent !== !!next.fileContent) return false
  if (prev.diffMode !== next.diffMode) return false
  if (prev.isLight !== next.isLight) return false
  if (prev.shikiTheme !== next.shikiTheme) return false
  if (prev.worktreePath !== next.worktreePath) return false
  if (prev.isViewed !== next.isViewed) return false
  if (prev.showViewed !== next.showViewed) return false
  if (prev.chatId !== next.chatId) return false
  return true
}

const FileDiffCard = memo(function FileDiffCard({
  onComment,
  file,
  isLight,
  isCollapsed,
  toggleCollapsed,
  isFullExpanded,
  toggleFullExpanded,
  hasContent,
  isLoadingContent,
  diffMode,
  fileContent,
  shikiTheme,
  worktreePath,
  onDiscardFile,
  isViewed,
  onToggleViewed,
  showViewed = true,
  chatId,
}: FileDiffCardProps) {
  const diffCardRef = useRef<HTMLDivElement>(null)
  const commentSelection = useRef<{
    hash: string | undefined
    range: SelectedLineRange | null
  } | null>(null)
  const rememberCommentSelection = (range: SelectedLineRange | null) => {
    commentSelection.current = { hash: file.observedDiffHash, range }
  }
  const renderCommentControl = onComment
    ? (getHovered: () => { lineNumber: number; side: "deletions" | "additions" } | undefined) => (
        <button
          type="button"
          aria-label="Comment on selected lines"
          onClick={() => {
            const hovered = getHovered()
            const selected =
              commentSelection.current && commentSelection.current.hash === file.observedDiffHash
                ? commentSelection.current.range
                : null
            if (selected) onComment(file, selected)
            else if (hovered)
              onComment(file, {
                start: hovered.lineNumber,
                end: hovered.lineNumber,
                side: hovered.side,
              })
          }}
        >
          <IconChatBubble className="size-3.5" />
        </button>
      )
    : undefined
  const isLargeDiff = file.additions + file.deletions >= LARGE_DIFF_LINE_THRESHOLD

  const [fileDiffMeta, setFileDiffMeta] = useState<ReturnType<typeof parseDiffFromFile> | null>(
    null,
  )
  const [isExpandLoading, setIsExpandLoading] = useState(false)

  useEffect(() => {
    if (isLargeDiff) {
      setFileDiffMeta(null)
      setIsExpandLoading(false)
      return
    }
    if (!fileContent) {
      setFileDiffMeta(null)
      return
    }
    setIsExpandLoading(true)
    const frame = requestAnimationFrame(() => {
      try {
        const oldContent = reconstructOldContent(fileContent, file.diffText)
        if (oldContent === null) {
          setFileDiffMeta(null)
          setIsExpandLoading(false)
          return
        }
        const displayPath = file.newPath || file.oldPath || "file"
        const result = parseDiffFromFile(
          { name: file.oldPath || displayPath, contents: oldContent },
          { name: file.newPath || displayPath, contents: fileContent },
        )
        setFileDiffMeta(result)
      } catch {
        setFileDiffMeta(null)
      } finally {
        setIsExpandLoading(false)
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [fileContent, file.diffText, file.oldPath, file.newPath, isLargeDiff])

  const openInFinderMutation = trpcClient.external.openInFinder.mutate
  const openInEditorMutation = trpcClient.external.openFileInEditor.mutate
  const openInAppMutation = trpcClient.external.openInApp.mutate

  const preferredEditor = useAtomValue(preferredEditorAtom)
  const editorMeta = APP_META[preferredEditor]

  const fileViewerAtom = useMemo(() => fileViewerOpenAtomFamily(chatId || ""), [chatId])
  const setFileViewerPath = useSetAtom(fileViewerAtom)

  const diffDisplayMode = useAtomValue(diffViewDisplayModeAtom)
  const diffSidebarAtom = useMemo(() => diffSidebarOpenAtomFamily(chatId || ""), [chatId])
  const setDiffSidebarOpen = useSetAtom(diffSidebarAtom)

  const displayPath =
    file.newPath && file.newPath !== "/dev/null"
      ? file.newPath
      : file.oldPath && file.oldPath !== "/dev/null"
        ? file.oldPath
        : file.key
  const fileName = displayPath.split("/").pop() || displayPath
  const dirPath = displayPath.includes("/")
    ? displayPath.substring(0, displayPath.lastIndexOf("/"))
    : null

  const isNewFile = file.oldPath === "/dev/null" && file.newPath
  const isDeletedFile = file.newPath === "/dev/null" && file.oldPath

  const absolutePath = worktreePath ? `${worktreePath}/${displayPath}` : null

  const copyPath = (path: string) => {
    writeClipboardText(path)
      .then(() => toast.success("Copied to clipboard", { description: path }))
      .catch(() => toast.error("Could not copy the file path"))
  }

  const handleCopyPath = () => {
    if (absolutePath) copyPath(absolutePath)
  }

  const handleRevealInFinder = () => {
    if (absolutePath) {
      openInFinderMutation(absolutePath).catch(() => toast.error("Could not reveal the file"))
    }
  }

  const handleOpenInEditor = () => {
    if (absolutePath && worktreePath) {
      openInEditorMutation({ path: absolutePath, cwd: worktreePath }).catch(() =>
        toast.error("Could not open the file in the editor"),
      )
    }
  }

  const handleOpenInPreferredEditor = () => {
    if (absolutePath) {
      openInAppMutation({ path: absolutePath, app: preferredEditor }).catch(() =>
        toast.error("Could not open the file in the editor"),
      )
    }
  }

  const handleOpenInFilePreview = () => {
    if (absolutePath) {
      setFileViewerPath(absolutePath)
      if (diffDisplayMode !== "side-peek") {
        setDiffSidebarOpen(false)
      }
    }
  }

  const handleDiscard = () => {
    onDiscardFile?.(file)
  }

  const headerContent = (
    <header
      className={cn(
        "group pl-3 pr-2 py-1 font-mono text-xs bg-muted cursor-pointer",
        "sticky top-0 z-10",
        "border-b transition-colors",
        "hover:bg-accent",
        isCollapsed ? "border-b-transparent" : "border-b-border",
      )}
      onClick={() => toggleCollapsed(file.key)}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault()
          toggleCollapsed(file.key)
        }
      }}
      aria-expanded={!isCollapsed}
    >
      <div className="flex items-center gap-2">
        {}
        <div className="flex-1 flex items-center gap-2 text-left min-w-0 min-h-[22px]">
          {}
          <ChevronDown
            className={cn(
              "w-3.5 h-3.5 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:text-foreground",
              isCollapsed && "-rotate-90",
            )}
          />
          {(() => {
            const FileIcon = getFileIconByExtension(fileName)
            return FileIcon ? (
              <FileIcon className="w-3.5 h-3.5 shrink-0 text-muted-foreground" />
            ) : null
          })()}

          {}
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="font-medium text-foreground shrink-0">{fileName}</span>
            {dirPath && (
              <span className="text-muted-foreground truncate text-[11px] min-w-0">{dirPath}</span>
            )}
            {isNewFile && (
              <span className="shrink-0 text-[11px] text-emerald-600 dark:text-emerald-400">
                (new)
              </span>
            )}
            {isDeletedFile && (
              <span className="shrink-0 text-[11px] text-red-600 dark:text-red-400">(deleted)</span>
            )}
          </div>

          {}
          <span className="shrink-0 font-mono text-[11px] tabular-nums whitespace-nowrap">
            {file.additions > 0 && (
              <span className="mr-1.5 text-emerald-600 dark:text-emerald-400">
                +{file.additions}
              </span>
            )}
            {file.deletions > 0 && (
              <span className="text-red-600 dark:text-red-400">-{file.deletions}</span>
            )}
          </span>
        </div>

        {}
        {!isCollapsed && !file.isBinary && !isLargeDiff && hasContent && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  toggleFullExpanded(file.key)
                }}
                className={cn(
                  "shrink-0 p-1 rounded-md hover:bg-accent transition-[background-color,transform] duration-150 ease-out active:scale-95",
                  isFullExpanded && "bg-accent",
                )}
                aria-pressed={isFullExpanded}
                disabled={isExpandLoading}
              >
                <div className="relative w-3.5 h-3.5">
                  {isExpandLoading ? (
                    <IconSpinner className="absolute inset-0 w-3.5 h-3.5 text-muted-foreground" />
                  ) : (
                    <>
                      <ExpandIcon
                        className={cn(
                          "absolute inset-0 w-3.5 h-3.5 text-muted-foreground transition-[opacity,transform] duration-200 ease-out",
                          isFullExpanded ? "opacity-0 scale-75" : "opacity-100 scale-100",
                        )}
                      />
                      <CollapseIcon
                        className={cn(
                          "absolute inset-0 w-3.5 h-3.5 text-muted-foreground transition-[opacity,transform] duration-200 ease-out",
                          isFullExpanded ? "opacity-100 scale-100" : "opacity-0 scale-75",
                        )}
                      />
                    </>
                  )}
                </div>
              </button>
            </TooltipTrigger>
            <TooltipContent side="left">
              {isExpandLoading
                ? "Expanding..."
                : isFullExpanded
                  ? "Show changes only"
                  : "Show full file"}
            </TooltipContent>
          </Tooltip>
        )}
        {}
        {!isCollapsed && !file.isBinary && !hasContent && isLoadingContent && (
          <div className="shrink-0 p-1">
            <IconSpinner className="w-3.5 h-3.5 text-muted-foreground" />
          </div>
        )}

        {onComment && file.isValid && !file.isBinary && !isLargeDiff && (
          <Button
            size="sm"
            variant="ghost"
            onClick={(event) => {
              event.stopPropagation()
              const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/m.exec(file.diffText)
              if (!hunk) return
              const side = file.isDeletedFile ? "deletions" : "additions"
              const line = Number(hunk[side === "deletions" ? 1 : 2])
              onComment(file, { start: line, end: line, side })
            }}
          >
            Comment
          </Button>
        )}
        {}
        {showViewed && (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation()
                  onToggleViewed(file.key, file.diffText)
                }}
                className={cn(
                  "shrink-0 h-6 pl-1 pr-1.5 rounded-md flex items-center gap-1 transition-all duration-150 text-xs font-medium",
                  isViewed
                    ? "bg-primary/15 text-primary"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
                aria-pressed={isViewed}
              >
                <div
                  className={cn(
                    "size-4 rounded flex items-center justify-center transition-all duration-150",
                    isViewed
                      ? "bg-primary text-primary-foreground"
                      : "border border-muted-foreground/40",
                  )}
                >
                  {isViewed && <Check className="size-3" strokeWidth={2.5} />}
                </div>
                <span>Viewed</span>
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              {isViewed ? "Mark as unviewed" : "Mark as viewed"}
              <Kbd>V</Kbd>
            </TooltipContent>
          </Tooltip>
        )}
      </div>
    </header>
  )

  return (
    <div
      ref={diffCardRef}
      className="bg-background rounded-lg border border-border overflow-clip"
      data-diff-file-path={file.newPath || file.oldPath}
    >
      {worktreePath ? (
        <ContextMenu>
          <ContextMenuTrigger asChild>{headerContent}</ContextMenuTrigger>
          <ContextMenuContent className="w-56">
            <ContextMenuItem onClick={handleCopyPath} className="text-xs">
              <ClipboardIcon className="mr-2 size-3.5" />
              Copy File Path
            </ContextMenuItem>
            <ContextMenuItem onClick={() => copyPath(displayPath)} className="text-xs">
              <ClipboardIcon className="mr-2 size-3.5" />
              Copy Relative File Path
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={handleRevealInFinder} className="text-xs">
              <FolderIcon className="mr-2 size-3.5" />
              Reveal in {getFileManagerName()}
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={handleOpenInFilePreview} className="text-xs">
              Open in File Preview
            </ContextMenuItem>
            <ContextMenuItem onClick={handleOpenInPreferredEditor} className="text-xs">
              Open in {editorMeta.label}
            </ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem
              onClick={() => onToggleViewed(file.key, file.diffText)}
              className="text-xs justify-between"
            >
              {isViewed ? "Mark as unviewed" : "Mark as viewed"}
              <Kbd>V</Kbd>
            </ContextMenuItem>
            {onDiscardFile && !isDeletedFile && (
              <>
                <ContextMenuSeparator />
                <ContextMenuItem
                  onClick={handleDiscard}
                  className="text-xs data-[highlighted]:bg-red-500/15 data-[highlighted]:text-red-400"
                >
                  Discard Changes
                </ContextMenuItem>
              </>
            )}
          </ContextMenuContent>
        </ContextMenu>
      ) : (
        headerContent
      )}

      {}
      {!isCollapsed && (
        <div>
          {file.isBinary || isLargeDiff ? (
            <BoundedDiffReview
              key={`${chatId}:${file.observedDiffHash}:${file.key}`}
              chatId={chatId}
              file={file}
              onComment={file.isBinary ? undefined : onComment}
            />
          ) : !file.isValid ? (
            <div className="flex items-center gap-2 px-3 py-2 text-xs text-yellow-600 dark:text-yellow-500 bg-yellow-50 dark:bg-yellow-950/30">
              <AlertTriangle className="h-3.5 w-3.5 flex-shrink-0" />
              <span>
                Diff format appears truncated or corrupted. Unable to render this file's changes.
              </span>
            </div>
          ) : (
            <DiffErrorBoundary fileName={file.newPath || file.oldPath} rawDiff={file.diffText}>
              {fileDiffMeta ? (
                <FileDiff
                  renderGutterUtility={renderCommentControl}
                  fileDiff={fileDiffMeta}
                  options={{
                    diffStyle: diffMode,
                    diffIndicators: "classic",
                    themeType: isLight ? "light" : "dark",
                    overflow: "scroll",
                    disableFileHeader: true,
                    expandUnchanged: isFullExpanded,
                    theme: shikiTheme,
                    unsafeCSS: PIERRE_DIFFS_THEME_CSS,
                    enableLineSelection: !!onComment,
                    enableGutterUtility: !!onComment,
                    onLineSelectionEnd: rememberCommentSelection,
                  }}
                />
              ) : (
                <PatchDiff
                  renderGutterUtility={renderCommentControl}
                  patch={file.diffText}
                  options={{
                    diffStyle: diffMode,
                    diffIndicators: "classic",
                    themeType: isLight ? "light" : "dark",
                    overflow: "scroll",
                    disableFileHeader: true,
                    theme: shikiTheme,
                    unsafeCSS: PIERRE_DIFFS_THEME_CSS,
                    enableLineSelection: !!onComment,
                    enableGutterUtility: !!onComment,
                    onLineSelectionEnd: rememberCommentSelection,
                  }}
                />
              )}
            </DiffErrorBoundary>
          )}
        </div>
      )}
    </div>
  )
}, fileDiffCardAreEqual)

export interface DiffStats {
  fileCount: number
  additions: number
  deletions: number
  isLoading: boolean
  hasChanges: boolean
}

interface AgentDiffViewProps {
  chatId: string
  sandboxId: string
  worktreePath?: string
  repository?: string
  onStatsChange?: (stats: DiffStats) => void
  initialDiff?: string | null
  initialParsedFiles?: ParsedDiffFile[] | null
  parentDiffError?: string | null
  onRetryDiff?: () => void
  prefetchedFileContents?: Record<string, string>
  showFooter?: boolean
  onCreatePr?: () => void
  isCreatingPr?: boolean
  isMobile?: boolean
  onClose?: () => void
  onCollapsedStateChange?: (state: { allCollapsed: boolean; allExpanded: boolean }) => void
  onSelectNextFile?: (filePath: string) => void
  onViewedCountChange?: (count: number) => void
  initialSelectedFile?: string | null
}

type DiffDiscardIntent = {
  scope: object
  worktreePath: string
  filePath: string
  file: ParsedDiffFile
}

function containsDiffFile(files: ParsedDiffFile[], target: ParsedDiffFile): boolean {
  return files.some(
    (file) =>
      file.key === target.key &&
      file.oldPath === target.oldPath &&
      file.newPath === target.newPath &&
      file.observedDiffHash === target.observedDiffHash &&
      file.diffText === target.diffText,
  )
}

export interface AgentDiffViewRef {
  expandAll: () => void
  collapseAll: () => void
  isAllCollapsed: () => boolean
  isAllExpanded: () => boolean
  getViewedCount: () => number
  markAllViewed: () => void
  markAllUnviewed: () => void
}

export const AgentDiffView = forwardRef<AgentDiffViewRef, AgentDiffViewProps>(
  function AgentDiffView(
    {
      chatId,
      sandboxId,
      worktreePath,
      repository,
      onStatsChange,
      initialDiff,
      initialParsedFiles,
      parentDiffError,
      onRetryDiff,
      prefetchedFileContents,
      showFooter = true,
      onCreatePr: externalOnCreatePr,
      isCreatingPr: externalIsCreatingPr,
      isMobile = false,
      onClose,
      onCollapsedStateChange,
      onSelectNextFile,
      onViewedCountChange,
      initialSelectedFile,
    },
    ref,
  ) {
    const { resolvedTheme } = useTheme()
    const beta = useBetaFeatures()
    const commentsEnabled = beta.diffAnnotations && !!worktreePath && !!chatId
    const feedbackTarget = useAgentSubChatStore((state) =>
      state.chatId === chatId
        ? state.allSubChats.find((chat) => chat.id === state.activeSubChatId)
        : undefined,
    )
    const [commentState, setCommentState] = useState<Record<string, DiffCommentDraft | null>>({})
    const commentDraft = commentState[chatId] ?? null
    const setCommentDraft = useCallback(
      (draft: DiffCommentDraft | null) =>
        setCommentState((current) => ({ ...current, [chatId]: draft })),
      [chatId],
    )
    const commentBusy = useRef(new Set<string>())
    const setCommentBusy = useCallback(
      (busy: boolean) => {
        if (busy) commentBusy.current.add(chatId)
        else commentBusy.current.delete(chatId)
      },
      [chatId],
    )
    const handleComment = useCallback(
      (file: ParsedDiffFile, range: SelectedLineRange) => {
        if (commentBusy.current.has(chatId)) {
          toast.error("Wait for the comment operation to finish.")
          return
        }
        if (range.endSide && range.endSide !== range.side) {
          toast.error("Select lines on one side of the diff.")
          return
        }
        const side = range.side === "deletions" ? "left" : "right"
        const anchor = diffAnnotationAnchorSchema.safeParse({
          diffHash: file.observedDiffHash,
          filePath: side === "left" ? file.oldPath : file.newPath,
          side,
          startLine: Math.min(range.start, range.end),
          endLine: Math.max(range.start, range.end),
        })
        if (!anchor.success) {
          toast.error("Refresh this diff and select up to 1,000 loaded lines.")
          return
        }
        setCommentState((current) => ({
          ...current,
          [chatId]: current[chatId]
            ? { ...current[chatId], anchor: anchor.data }
            : { id: crypto.randomUUID(), anchor: anchor.data, body: "" },
        }))
      },
      [chatId],
    )
    const isHydrated = useIsHydrated()

    const discardScope = useMemo(
      () => ({ chatId, sandboxId, worktreePath }),
      [chatId, sandboxId, worktreePath],
    )
    const currentDiscardContext = useRef<{ scope: object; files: ParsedDiffFile[] } | null>(null)
    const [diffSnapshot, setDiffSnapshot] = useState({
      content: initialDiff ?? null,
      scope: discardScope,
    })
    const diff = diffSnapshot.scope === discardScope ? diffSnapshot.content : null
    const [isDiffLoading, setIsLoadingDiff] = useState(
      initialDiff === undefined || (initialDiff === null && !Array.isArray(initialParsedFiles)),
    )

    const [diffError, setDiffError] = useState<string | null>(null)
    const visibleDiffError = parentDiffError ?? diffError
    const isLoadingDiff = !visibleDiffError && isDiffLoading
    const [collapsedByFileKey, setCollapsedByFileKey] = useState<Record<string, boolean>>({})
    const [fullExpandedByFileKey, setFullExpandedByFileKey] = useState<Record<string, boolean>>({})
    const [diffMode, setDiffMode] = useAtom(diffViewModeAtom)

    const [discardIntent, setDiscardIntent] = useState<DiffDiscardIntent | null>(null)
    const currentDiscardIntent = useRef<DiffDiscardIntent | null>(null)
    const discardPending = useRef(false)
    const [discardBusy, setDiscardBusy] = useState(false)

    const [viewedFiles, setViewedFiles] = useAtom(viewedFilesAtomFamily(chatId))

    const viewedUndoStackRef = useRef<
      Array<{ fileKey: string; previousState: ViewedFileState | undefined }>
    >([])

    const isFileViewed = useCallback(
      (fileKey: string, diffText: string): boolean => {
        const viewedState = viewedFiles[fileKey]
        if (!viewedState?.viewed) return false
        return viewedState.contentHash === hashString(diffText)
      },
      [viewedFiles],
    )

    const [fileContentsSnapshot, setFileContentsSnapshot] = useState({
      contents: prefetchedFileContents ?? EMPTY_FILE_CONTENTS,
      scope: discardScope,
    })
    const fileContents =
      fileContentsSnapshot.scope === discardScope
        ? fileContentsSnapshot.contents
        : EMPTY_FILE_CONTENTS
    const [isLoadingFileContents, setIsLoadingFileContents] = useState(false)

    useEffect(() => {
      if (prefetchedFileContents && Object.keys(prefetchedFileContents).length > 0) {
        setFileContentsSnapshot({ contents: prefetchedFileContents, scope: discardScope })
      }
    }, [discardScope, prefetchedFileContents])

    const focusedDiffFile = useAtomValue(agentsFocusedDiffFileAtom)
    const setFocusedDiffFile = useSetAtom(agentsFocusedDiffFileAtom)
    const scrollContainerRef = useRef<HTMLDivElement>(null)

    const COLLAPSED_HEIGHT = 44
    const EXPANDED_HEIGHT_ESTIMATE = 300

    const refreshDiff = useCallback(async () => {
      if (currentDiscardContext.current?.scope !== discardScope) return
      setIsLoadingDiff(true)
      setDiffError(null)

      try {
        let diffContent = ""

        if (chatId && (worktreePath || !sandboxId)) {
          const result = await trpcClient.chats.getDiff.query({
            chatId,
            expectedWorktreePath: worktreePath,
          })
          if ("error" in result && result.error) throw new Error(result.error)
          diffContent = result.diff || ""
        } else if (sandboxId) {
          const response = await fetch(`/api/agents/sandbox/${sandboxId}/diff`)
          if (!response.ok) {
            throw new Error(`Failed to fetch diff: ${response.statusText}`)
          }
          const data = await response.json()
          diffContent = data.diff || ""
        } else {
          throw new Error("Sandbox ID is required")
        }

        if (currentDiscardContext.current?.scope === discardScope) {
          setDiffSnapshot({ content: diffContent.trim() ? diffContent : "", scope: discardScope })
        }
      } catch (error) {
        if (currentDiscardContext.current?.scope === discardScope) {
          setDiffError(error instanceof Error ? error.message : "Failed to fetch diff")
        }
      } finally {
        if (currentDiscardContext.current?.scope === discardScope) {
          setIsLoadingDiff(false)
        }
      }
    }, [chatId, sandboxId, worktreePath, discardScope])

    const handleRefresh = useCallback(() => {
      refreshDiff().catch(() => {
        if (currentDiscardContext.current?.scope === discardScope) {
          setDiffError("Failed to fetch diff")
          setIsLoadingDiff(false)
        }
      })
    }, [discardScope, refreshDiff])
    const retryDiff = parentDiffError && onRetryDiff ? onRetryDiff : handleRefresh

    useEffect(() => {
      if (initialDiff === undefined) {
        handleRefresh()
        return
      }

      setDiffError(null)
      setDiffSnapshot({ content: initialDiff, scope: discardScope })
      const parentStillLoading = initialDiff === null && !Array.isArray(initialParsedFiles)
      setIsLoadingDiff(parentStillLoading)
    }, [discardScope, handleRefresh, initialDiff, initialParsedFiles])

    const isLight = isHydrated ? resolvedTheme !== "dark" : true
    const codeThemeId = useCodeTheme()
    const shikiTheme = getShikiTheme(codeThemeId, !isLight)

    const filteredDiffFiles = useAtomValue(filteredDiffFilesAtom)
    const setFilteredDiffFiles = useSetAtom(filteredDiffFilesAtom)

    useEffect(() => {
      return () => {
        setFilteredDiffFiles(null)
      }
    }, [setFilteredDiffFiles])

    const allFileDiffs = useMemo(() => {
      if (initialParsedFiles && initialParsedFiles.length > 0) {
        return initialParsedFiles
      }
      if (!diff) return []
      try {
        return splitUnifiedDiffByFile(diff)
      } catch {
        return []
      }
    }, [diff, initialParsedFiles])

    const effectiveFilter =
      filteredDiffFiles ?? (initialSelectedFile ? [initialSelectedFile] : null)

    const fileDiffs = useMemo(() => {
      const validFiles = allFileDiffs.filter((file) => {
        if (file.key.startsWith("file-") && !file.oldPath && !file.newPath) {
          return false
        }
        if (file.oldPath === "/dev/null" && file.newPath === "/dev/null") {
          return false
        }
        return true
      })

      const validFilterPaths = effectiveFilter?.filter((p) => p && p !== "/dev/null") || []

      if (validFilterPaths.length === 0) {
        return validFiles
      }
      return validFiles.filter((file) => {
        const filePath = file.newPath !== "/dev/null" ? file.newPath : file.oldPath
        return validFilterPaths.some(
          (filterPath) =>
            filePath === filterPath ||
            filePath.endsWith(filterPath) ||
            filterPath.endsWith(filePath),
        )
      })
    }, [allFileDiffs, effectiveFilter])

    const hasCurrentDiffSource =
      !visibleDiffError && (!!initialParsedFiles?.length || diffSnapshot.scope === discardScope)
    useLayoutEffect(() => {
      currentDiscardContext.current = {
        scope: discardScope,
        files: hasCurrentDiffSource ? fileDiffs : [],
      }
      return () => {
        currentDiscardContext.current = null
      }
    }, [discardScope, fileDiffs, hasCurrentDiffSource])

    const handleDiscardFile = useCallback(
      (file: ParsedDiffFile) => {
        const context = currentDiscardContext.current
        const filePath = file.newPath || file.oldPath
        if (
          !worktreePath ||
          !filePath ||
          filePath === "/dev/null" ||
          context?.scope !== discardScope ||
          !context.files.includes(file)
        )
          return

        const intent = { scope: discardScope, worktreePath, filePath, file }
        currentDiscardIntent.current = intent
        setDiscardIntent(intent)
      },
      [discardScope, worktreePath],
    )

    const closeDiscard = useCallback((intent: DiffDiscardIntent | null) => {
      if (!intent || currentDiscardIntent.current !== intent) return
      currentDiscardIntent.current = null
      setDiscardIntent(null)
    }, [])

    const handleConfirmDiscard = useCallback(async () => {
      const context = currentDiscardContext.current
      if (
        !discardIntent ||
        currentDiscardIntent.current !== discardIntent ||
        context?.scope !== discardIntent.scope ||
        discardPending.current
      )
        return
      if (!containsDiffFile(context.files, discardIntent.file)) {
        closeDiscard(discardIntent)
        toast.error("Review the current diff before discarding changes")
        return
      }

      discardPending.current = true
      setDiscardBusy(true)
      const isActiveIntent = () =>
        currentDiscardContext.current?.scope === discardIntent.scope &&
        currentDiscardIntent.current === discardIntent
      const target = { worktreePath: discardIntent.worktreePath, filePath: discardIntent.filePath }
      try {
        if (discardIntent.file.oldPath === "/dev/null") {
          await trpcClient.changes.deleteUntracked.mutate(target)
        } else {
          await trpcClient.changes.discardChanges.mutate(target)
        }
        if (isActiveIntent()) {
          toast.success("Changes discarded")
          handleRefresh()
        }
      } catch (error) {
        if (isActiveIntent()) {
          toast.error(
            `Failed to discard: ${error instanceof Error ? error.message : "Unknown error"}`,
          )
        }
      } finally {
        if (isActiveIntent()) closeDiscard(discardIntent)
        discardPending.current = false
        if (currentDiscardContext.current) setDiscardBusy(false)
      }
    }, [discardIntent, closeDiscard, handleRefresh])

    const expandAll = useCallback(() => {
      if (fileDiffs.length <= 10) {
        startTransition(() => {
          const expandedState: Record<string, boolean> = {}
          for (const file of fileDiffs) {
            expandedState[file.key] = false
          }
          setCollapsedByFileKey(expandedState)
        })
        return
      }

      const BATCH_SIZE = 5
      let currentBatch = 0

      const expandBatch = () => {
        const start = currentBatch * BATCH_SIZE
        const end = Math.min(start + BATCH_SIZE, fileDiffs.length)

        if (start >= fileDiffs.length) return

        startTransition(() => {
          setCollapsedByFileKey((prev) => {
            const next = { ...prev }
            for (let i = start; i < end; i++) {
              const file = fileDiffs[i]
              if (file) next[file.key] = false
            }
            return next
          })
        })

        currentBatch++
        if (currentBatch * BATCH_SIZE < fileDiffs.length) {
          requestAnimationFrame(() => setTimeout(expandBatch, 0))
        }
      }

      expandBatch()
    }, [fileDiffs])

    const collapseAll = useCallback(() => {
      startTransition(() => {
        const collapsedState: Record<string, boolean> = {}
        for (const file of fileDiffs) {
          collapsedState[file.key] = true
        }
        setCollapsedByFileKey(collapsedState)
      })
    }, [fileDiffs])

    const isAllCollapsed = useCallback(() => {
      if (fileDiffs.length === 0) return true
      return fileDiffs.every((file) => collapsedByFileKey[file.key] === true)
    }, [fileDiffs, collapsedByFileKey])

    const isAllExpanded = useCallback(() => {
      if (fileDiffs.length === 0) return true
      return fileDiffs.every((file) => !collapsedByFileKey[file.key])
    }, [fileDiffs, collapsedByFileKey])

    const getViewedCount = useCallback(() => {
      return fileDiffs.filter((file) => isFileViewed(file.key, file.diffText)).length
    }, [fileDiffs, isFileViewed])

    const markAllViewed = useCallback(() => {
      const newViewedState: Record<string, ViewedFileState> = {}
      const newCollapsedState: Record<string, boolean> = {}
      for (const file of fileDiffs) {
        newViewedState[file.key] = {
          viewed: true,
          contentHash: hashString(file.diffText),
        }
        newCollapsedState[file.key] = true
      }
      setViewedFiles(newViewedState)
      setCollapsedByFileKey(newCollapsedState)
    }, [fileDiffs, setViewedFiles])

    const markAllUnviewed = useCallback(() => {
      setViewedFiles({})
      const newCollapsedState: Record<string, boolean> = {}
      for (const file of fileDiffs) {
        newCollapsedState[file.key] = false
      }
      setCollapsedByFileKey(newCollapsedState)
    }, [setViewedFiles, fileDiffs])

    useImperativeHandle(
      ref,
      () => ({
        expandAll,
        collapseAll,
        isAllCollapsed,
        isAllExpanded,
        getViewedCount,
        markAllViewed,
        markAllUnviewed,
      }),
      [
        expandAll,
        collapseAll,
        isAllCollapsed,
        isAllExpanded,
        getViewedCount,
        markAllViewed,
        markAllUnviewed,
      ],
    )

    const prevCollapseStateRef = useRef<{ allCollapsed: boolean; allExpanded: boolean } | null>(
      null,
    )
    useEffect(() => {
      const newState = {
        allCollapsed: isAllCollapsed(),
        allExpanded: isAllExpanded(),
      }
      if (
        prevCollapseStateRef.current?.allCollapsed !== newState.allCollapsed ||
        prevCollapseStateRef.current?.allExpanded !== newState.allExpanded
      ) {
        prevCollapseStateRef.current = newState
        onCollapsedStateChange?.(newState)
      }
    }, [collapsedByFileKey, fileDiffs])

    useEffect(() => {
      if (fileDiffs.length === 0) return

      const keysToInvalidate: string[] = []
      for (const file of fileDiffs) {
        const viewedState = viewedFiles[file.key]
        if (viewedState?.viewed && viewedState.contentHash !== hashString(file.diffText)) {
          keysToInvalidate.push(file.key)
        }
      }

      if (keysToInvalidate.length > 0) {
        const updated = { ...viewedFiles }
        for (const key of keysToInvalidate) {
          updated[key] = { viewed: false, contentHash: "" }
        }
        setViewedFiles(updated)
      }
    }, [fileDiffs, viewedFiles, setViewedFiles])

    const prevViewedCountRef = useRef<number | null>(null)
    useEffect(() => {
      const count = getViewedCount()
      if (prevViewedCountRef.current !== count) {
        prevViewedCountRef.current = count
        onViewedCountChange?.(count)
      }
    }, [fileDiffs, viewedFiles])

    const prevFileKeysRef = useRef<string>("")
    const isExpandingRef = useRef(false)

    useEffect(() => {
      const currentFileKeys = fileDiffs.map((f) => f.key).join(",")

      if (currentFileKeys !== prevFileKeysRef.current && !isExpandingRef.current) {
        prevFileKeysRef.current = currentFileKeys

        if (fileDiffs.length <= 10) {
          startTransition(() => {
            const expandedState: Record<string, boolean> = {}
            for (const file of fileDiffs) {
              expandedState[file.key] = false
            }
            setCollapsedByFileKey(expandedState)
          })
          return
        }

        isExpandingRef.current = true
        const BATCH_SIZE = 5
        let currentBatch = 0

        const expandBatch = () => {
          const start = currentBatch * BATCH_SIZE
          const end = Math.min(start + BATCH_SIZE, fileDiffs.length)

          if (start >= fileDiffs.length) {
            isExpandingRef.current = false
            return
          }

          startTransition(() => {
            setCollapsedByFileKey((prev) => {
              const next = { ...prev }
              for (let i = start; i < end; i++) {
                const file = fileDiffs[i]
                if (file) next[file.key] = false
              }
              return next
            })
          })

          currentBatch++
          if (currentBatch * BATCH_SIZE < fileDiffs.length) {
            requestAnimationFrame(() => setTimeout(expandBatch, 0))
          } else {
            isExpandingRef.current = false
          }
        }

        expandBatch()
      }
    }, [fileDiffs])

    const deferredFileDiffs = useDeferredValue(fileDiffs)
    const isDiffStale = deferredFileDiffs !== fileDiffs

    const MAX_PREFETCH_FILES = 20

    useEffect(() => {
      if (fileDiffs.length === 0 || isLoadingFileContents) return
      if (worktreePath || !sandboxId) return
      const existingContentCount = Object.keys(fileContents).length
      if (existingContentCount >= Math.min(fileDiffs.length, MAX_PREFETCH_FILES)) return

      const fetchAllContents = async () => {
        setIsLoadingFileContents(true)

        try {
          const filesToProcess = fileDiffs
            .filter((file) => file.additions + file.deletions < LARGE_DIFF_LINE_THRESHOLD)
            .slice(0, MAX_PREFETCH_FILES)

          const filesToFetch = filesToProcess
            .map((file) => {
              const filePath =
                file.newPath && file.newPath !== "/dev/null" ? file.newPath : file.oldPath
              if (!filePath || filePath === "/dev/null") return null
              return { key: file.key, filePath }
            })
            .filter((f): f is { key: string; filePath: string } => f !== null)
            .filter((f) => fileContents[f.key] === undefined)

          if (filesToFetch.length === 0) {
            setIsLoadingFileContents(false)
            return
          }

          if (sandboxId) {
            const results = await Promise.allSettled(
              filesToFetch.map(async ({ key, filePath }) => {
                if (isDesktopApp()) {
                  const data = await remoteApi.getSandboxFile(sandboxId, filePath)
                  return { key, content: data.content }
                } else {
                  const response = await Promise.race([
                    fetch(
                      `/api/agents/sandbox/${sandboxId}/files?path=${encodeURIComponent(filePath)}`,
                    ),
                    new Promise<never>((_, reject) =>
                      setTimeout(() => reject(new Error("Timeout")), 5000),
                    ),
                  ])
                  if (!response.ok) throw new Error("Failed to fetch file")
                  const data = await response.json()
                  return { key, content: data.content }
                }
              }),
            )

            const newContents: Record<string, string> = {}
            for (const result of results) {
              if (result.status === "fulfilled" && result.value?.content) {
                newContents[result.value.key] = result.value.content
              }
            }
            if (currentDiscardContext.current?.scope === discardScope) {
              setFileContentsSnapshot((prev) => ({
                contents: {
                  ...(prev.scope === discardScope ? prev.contents : EMPTY_FILE_CONTENTS),
                  ...newContents,
                },
                scope: discardScope,
              }))
            }
          }
        } catch (error) {
          console.error("Failed to prefetch file contents:", error)
        } finally {
          setIsLoadingFileContents(false)
        }
      }

      fetchAllContents().catch(() => {
        setIsLoadingFileContents(false)
        console.warn("Could not prefetch diff file contents")
      })
    }, [discardScope, fileDiffs, sandboxId, worktreePath, prefetchedFileContents])

    const toggleFileCollapsed = useCallback((fileKey: string) => {
      setCollapsedByFileKey((prev) => ({
        ...prev,
        [fileKey]: !prev[fileKey],
      }))
    }, [])

    const toggleFileFullExpanded = useCallback((fileKey: string) => {
      setFullExpandedByFileKey((prev) => ({
        ...prev,
        [fileKey]: !prev[fileKey],
      }))
    }, [])

    const virtualizer = useVirtualizer({
      count: deferredFileDiffs.length,
      getScrollElement: () => scrollContainerRef.current,
      estimateSize: (index) => {
        const file = deferredFileDiffs[index]
        if (!file) return COLLAPSED_HEIGHT
        const isCollapsed = !!collapsedByFileKey[file.key]
        if (isCollapsed) {
          return COLLAPSED_HEIGHT
        }
        const lineCount = file.additions + file.deletions
        return Math.min(Math.max(lineCount * 22 + COLLAPSED_HEIGHT, 150), 800)
      },
      overscan: 3,
    })

    const handleToggleViewed = useCallback(
      (fileKey: string, diffText: string) => {
        const currentHash = hashString(diffText)
        const isCurrentlyViewed = isFileViewed(fileKey, diffText)
        const willBeViewed = !isCurrentlyViewed

        viewedUndoStackRef.current.push({
          fileKey,
          previousState: viewedFiles[fileKey],
        })
        if (viewedUndoStackRef.current.length > 50) {
          viewedUndoStackRef.current.shift()
        }

        const newViewedFiles = {
          ...viewedFiles,
          [fileKey]: {
            viewed: willBeViewed,
            contentHash: currentHash,
          },
        }
        setViewedFiles(newViewedFiles)

        const isFileViewedWithNewState = (fKey: string, fDiffText: string): boolean => {
          const viewedState = newViewedFiles[fKey]
          if (!viewedState?.viewed) return false
          return viewedState.contentHash === hashString(fDiffText)
        }

        if (willBeViewed && onSelectNextFile) {
          const currentIndex = allFileDiffs.findIndex((f) => f.key === fileKey)
          if (currentIndex === -1) return

          let nextUnviewedFile: ParsedDiffFile | null = null
          for (let i = currentIndex + 1; i < allFileDiffs.length; i++) {
            const file = allFileDiffs[i]
            if (file && !isFileViewedWithNewState(file.key, file.diffText)) {
              nextUnviewedFile = file
              break
            }
          }

          if (!nextUnviewedFile) {
            for (let i = 0; i < currentIndex; i++) {
              const file = allFileDiffs[i]
              if (file && !isFileViewedWithNewState(file.key, file.diffText)) {
                nextUnviewedFile = file
                break
              }
            }
          }

          if (nextUnviewedFile) {
            const filePath =
              nextUnviewedFile.newPath && nextUnviewedFile.newPath !== "/dev/null"
                ? nextUnviewedFile.newPath
                : nextUnviewedFile.oldPath
            if (filePath && filePath !== "/dev/null") {
              onSelectNextFile(filePath)
            }
          }
        }
      },
      [isFileViewed, setViewedFiles, viewedFiles, allFileDiffs, onSelectNextFile],
    )

    const undoLastViewed = useCallback(() => {
      const lastAction = viewedUndoStackRef.current.pop()
      if (!lastAction) return false

      const { fileKey, previousState } = lastAction
      if (previousState === undefined) {
        const newViewedFiles = { ...viewedFiles }
        delete newViewedFiles[fileKey]
        setViewedFiles(newViewedFiles)
      } else {
        setViewedFiles({
          ...viewedFiles,
          [fileKey]: previousState,
        })
      }

      const file = allFileDiffs.find((f) => f.key === fileKey)
      if (file && onSelectNextFile) {
        const filePath = file.newPath && file.newPath !== "/dev/null" ? file.newPath : file.oldPath
        if (filePath && filePath !== "/dev/null") {
          onSelectNextFile(filePath)
        }
      }

      return true
    }, [viewedFiles, setViewedFiles, allFileDiffs, onSelectNextFile])

    const totalAdditions = allFileDiffs.reduce((sum, f) => sum + f.additions, 0)
    const totalDeletions = allFileDiffs.reduce((sum, f) => sum + f.deletions, 0)

    const prevStatsRef = useRef<{
      fileCount: number
      additions: number
      deletions: number
      isLoading: boolean
    } | null>(null)
    useEffect(() => {
      if (filteredDiffFiles && filteredDiffFiles.length > 0) {
        return
      }
      if (allFileDiffs.length === 0 && !isLoadingDiff) {
        return
      }
      if (
        prevStatsRef.current?.fileCount === allFileDiffs.length &&
        prevStatsRef.current?.additions === totalAdditions &&
        prevStatsRef.current?.deletions === totalDeletions &&
        prevStatsRef.current?.isLoading === isLoadingDiff
      ) {
        return
      }
      prevStatsRef.current = {
        fileCount: allFileDiffs.length,
        additions: totalAdditions,
        deletions: totalDeletions,
        isLoading: isLoadingDiff,
      }
      onStatsChange?.({
        fileCount: allFileDiffs.length,
        additions: totalAdditions,
        deletions: totalDeletions,
        isLoading: isLoadingDiff,
        hasChanges: allFileDiffs.length > 0,
      })
    }, [allFileDiffs.length, totalAdditions, totalDeletions, isLoadingDiff, filteredDiffFiles])

    useEffect(() => {
      if (!focusedDiffFile || isLoadingDiff) {
        return
      }

      let fileIndex = -1

      fileIndex = fileDiffs.findIndex(
        (f) => f.newPath === focusedDiffFile || f.oldPath === focusedDiffFile,
      )

      if (fileIndex === -1) {
        fileIndex = fileDiffs.findIndex((f) => {
          const path = f.newPath || f.oldPath || ""
          return path.endsWith(focusedDiffFile) || focusedDiffFile.endsWith(path)
        })
      }

      if (fileIndex >= 0) {
        const file = fileDiffs[fileIndex]
        if (file && collapsedByFileKey[file.key]) {
          setCollapsedByFileKey((prev) => ({
            ...prev,
            [file.key]: false,
          }))
        }

        virtualizer.scrollToIndex(fileIndex, { align: "start" })

        setTimeout(() => {
          const container = scrollContainerRef.current
          if (container) {
            const fileCard = container.querySelector(
              `[data-diff-file-path="${focusedDiffFile}"]`,
            ) as HTMLElement | null

            if (fileCard) {
              fileCard.style.transition = "box-shadow 0.3s ease"
              fileCard.style.boxShadow =
                "0 0 0 2px hsl(var(--primary)), 0 0 12px hsl(var(--primary) / 0.3)"
              setTimeout(() => {
                fileCard.style.boxShadow = ""
              }, 1500)
            }
          }
        }, 100)
      }

      setFocusedDiffFile(null)
    }, [focusedDiffFile, isLoadingDiff, setFocusedDiffFile, fileDiffs, collapsedByFileKey])

    useEffect(() => {
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.code !== "KeyV") return
        if (e.metaKey || e.ctrlKey || e.altKey) return

        const target = e.target as HTMLElement
        if (
          target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable
        ) {
          return
        }

        const visibleItems = virtualizer.getVirtualItems()
        if (visibleItems.length === 0) return

        const firstVisibleIndex = visibleItems[0]?.index ?? -1
        if (firstVisibleIndex < 0) return

        const file = deferredFileDiffs[firstVisibleIndex]
        if (file) {
          e.preventDefault()
          handleToggleViewed(file.key, file.diffText)
        }
      }

      window.addEventListener("keydown", handleKeyDown)
      return () => window.removeEventListener("keydown", handleKeyDown)
    }, [virtualizer, deferredFileDiffs, handleToggleViewed])

    useEffect(() => {
      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.code !== "KeyZ") return
        if (!e.metaKey || e.shiftKey || e.altKey) return

        const target = e.target as HTMLElement
        if (
          target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable
        ) {
          return
        }

        if (undoLastViewed()) {
          e.preventDefault()
          e.stopPropagation()
        }
      }

      window.addEventListener("keydown", handleKeyDown)
      return () => window.removeEventListener("keydown", handleKeyDown)
    }, [undoLastViewed])

    if (!isHydrated) {
      return (
        <div className="flex h-full items-center justify-center">
          <IconSpinner className="w-4 h-4" />
        </div>
      )
    }

    return (
      <div
        className={cn(
          "flex flex-col bg-background overflow-hidden min-w-0",
          isMobile ? "h-full w-full" : "h-full",
        )}
      >
        {}
        {isMobile && (
          <div
            className="flex-shrink-0 bg-background/95 backdrop-blur border-b h-11 min-h-[44px] max-h-[44px]"
            data-mobile-diff-header
            style={{
              WebkitAppRegion: "drag",
            }}
          >
            <div
              className="flex h-full items-center px-2 gap-2"
              style={{
                WebkitAppRegion: "no-drag",
              }}
            >
              {}
              <Button
                variant="ghost"
                size="icon"
                onClick={onClose}
                className="h-7 w-7 p-0 hover:bg-foreground/10 transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] flex-shrink-0 rounded-md"
              >
                <IconChatBubble className="h-4 w-4" />
                <span className="sr-only">Back to chat</span>
              </Button>

              {}
              <div className="flex-1 flex items-center justify-center gap-2 text-xs text-muted-foreground">
                {!isLoadingDiff && fileDiffs.length > 0 && (
                  <>
                    <span className="font-mono">
                      {fileDiffs.length} file{fileDiffs.length !== 1 ? "s" : ""}
                    </span>
                    {(totalAdditions > 0 || totalDeletions > 0) && (
                      <>
                        <span className="text-emerald-600 dark:text-emerald-400">
                          +{totalAdditions}
                        </span>
                        <span className="text-red-600 dark:text-red-400">-{totalDeletions}</span>
                      </>
                    )}
                  </>
                )}
              </div>

              {}
              <div className="relative bg-muted rounded-md h-7 p-0.5 flex">
                <div
                  className="absolute inset-y-0.5 rounded bg-background shadow transition-all duration-200 ease-in-out"
                  style={{
                    width: "calc(50% - 2px)",
                    left: diffMode === "split" ? "2px" : "calc(50%)",
                  }}
                />
                <button
                  onClick={() => setDiffMode("split")}
                  className="relative z-[2] px-1.5 flex items-center justify-center transition-colors duration-200 rounded text-muted-foreground"
                  title="Split view"
                >
                  <Columns2 className="h-3.5 w-3.5" />
                </button>
                <button
                  onClick={() => setDiffMode("unified")}
                  className="relative z-[2] px-1.5 flex items-center justify-center transition-colors duration-200 rounded text-muted-foreground"
                  title="Unified view"
                >
                  <Rows2 className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}

        {}
        <div ref={scrollContainerRef} className="relative flex-1 overflow-auto p-2 select-text">
          {}
          <div
            className="sticky top-0 left-0 right-0 h-0 z-20 pointer-events-none"
            aria-hidden="true"
          >
            <div className="absolute -top-2 left-0 right-0 h-2 bg-background" />
          </div>

          {visibleDiffError ? (
            <div className="flex flex-col items-center justify-center h-full text-center px-4">
              <p className="text-sm text-red-500 mb-2" role="alert">
                {visibleDiffError}
              </p>
              <Button variant="outline" size="sm" onClick={retryDiff}>
                Try again
              </Button>
            </div>
          ) : isLoadingDiff || (isLoadingFileContents && fileDiffs.length === 0) ? (
            <div className="flex items-center justify-center h-full">
              <IconSpinner className="w-4 h-4" />
            </div>
          ) : deferredFileDiffs.length > 0 ? (
            <div
              style={{
                height: virtualizer.getTotalSize(),
                width: "100%",
                position: "relative",
                opacity: isDiffStale ? 0.7 : 1,
                transition: "opacity 150ms ease-out",
              }}
            >
              {virtualizer.getVirtualItems().map((virtualRow) => {
                const file = deferredFileDiffs[virtualRow.index]!
                return (
                  <div
                    key={file.key}
                    data-index={virtualRow.index}
                    ref={virtualizer.measureElement}
                    style={{
                      position: "absolute",
                      top: 0,
                      left: 0,
                      width: "100%",
                      transform: `translateY(${virtualRow.start}px)`,
                    }}
                  >
                    <div className="pb-2">
                      <FileDiffCard
                        onComment={
                          commentsEnabled && file.observedDiffHash ? handleComment : undefined
                        }
                        file={file}
                        isLight={isLight}
                        isCollapsed={!!collapsedByFileKey[file.key]}
                        toggleCollapsed={toggleFileCollapsed}
                        isFullExpanded={!!fullExpandedByFileKey[file.key]}
                        toggleFullExpanded={toggleFileFullExpanded}
                        hasContent={!!fileContents[file.key]}
                        isLoadingContent={isLoadingFileContents}
                        diffMode={diffMode}
                        fileContent={fileContents[file.key]}
                        shikiTheme={shikiTheme}
                        worktreePath={worktreePath}
                        onDiscardFile={
                          worktreePath && hasCurrentDiffSource ? handleDiscardFile : undefined
                        }
                        isViewed={isFileViewed(file.key, file.diffText)}
                        onToggleViewed={handleToggleViewed}
                        showViewed={!!worktreePath}
                        chatId={chatId}
                      />
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center text-muted-foreground text-sm px-4 text-center h-full">
              No changes detected
            </div>
          )}
        </div>

        {commentsEnabled && (
          <DiffComments
            key={chatId}
            chatId={chatId}
            draft={commentDraft}
            setDraft={setCommentDraft}
            onBusyChange={setCommentBusy}
            displayedDiffHash={allFileDiffs[0]?.observedDiffHash ?? null}
            feedbackTarget={feedbackTarget}
          />
        )}

        {}
        <AlertDialog
          open={discardIntent?.scope === discardScope}
          onOpenChange={(open) => !open && closeDiscard(discardIntent)}
        >
          <AlertDialogContent className="w-[340px]">
            <AlertDialogHeader>
              <AlertDialogTitle>
                Discard changes to "{discardIntent?.filePath.split("/").pop()}"?
              </AlertDialogTitle>
            </AlertDialogHeader>
            <AlertDialogDescription className="px-5 pb-5">
              This will revert all changes to this file. This action cannot be undone.
            </AlertDialogDescription>
            <AlertDialogFooter>
              <Button variant="outline" size="sm" onClick={() => closeDiscard(discardIntent)}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                size="sm"
                disabled={discardBusy}
                onClick={() => {
                  handleConfirmDiscard().catch(() => toast.error("Could not discard changes"))
                }}
              >
                Discard
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </div>
    )
  },
)
