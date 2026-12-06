"use client"

import { memo, useCallback, useMemo, useState, useEffect, useRef } from "react"
import { useAtom, useAtomValue, useSetAtom } from "jotai"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { ArrowUpRight } from "lucide-react"
import { toast } from "sonner"
import { DiffIcon } from "@/components/ui/icons"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { Kbd } from "@/components/ui/kbd"
import { cn } from "@/lib/utils"
import { useResolvedHotkeyDisplay } from "@/lib/hotkeys"
import {
  viewedFilesAtomFamily,
  fileViewerOpenAtomFamily,
  diffSidebarOpenAtomFamily,
} from "@/features/agents/atoms"
import { getSyncActionKind } from "@/features/changes/utils"
import { FileListItem, getFileName, getFileDir } from "@/features/changes/components/file-list-item"
import { trpc } from "@/lib/trpc"
import { preferredEditorAtom } from "@/lib/atoms"
import { APP_META } from "../../../../shared/external-apps"
import type { ParsedDiffFile } from "../types"

interface ChangesWidgetProps {
  chatId: string
  worktreePath?: string | null
  diffStats?: { additions: number; deletions: number; fileCount: number } | null
  parsedFileDiffs?: ParsedDiffFile[] | null
  onCommit?: (selectedPaths: string[]) => void
  onCommitAndPush?: (selectedPaths: string[]) => void
  isCommitting?: boolean
  pushCount?: number
  pullCount?: number
  hasUpstream?: boolean
  isSyncStatusLoading?: boolean
  currentBranch?: string
  onExpand?: () => void
  onFileSelect?: (filePath: string) => void
  diffDisplayMode?: "side-peek" | "center-peek" | "full-page"
  summaryOnly?: boolean
}

function getFileStatus(file: ParsedDiffFile): "added" | "modified" | "deleted" | "renamed" {
  if (file.isNewFile) return "added"
  if (file.isDeletedFile) return "deleted"
  if (
    file.oldPath &&
    file.newPath &&
    file.oldPath !== "/dev/null" &&
    file.newPath !== "/dev/null" &&
    file.oldPath !== file.newPath
  ) {
    return "renamed"
  }
  return "modified"
}

function copyFilePath(filePath: string) {
  const copy = async () => navigator.clipboard.writeText(filePath)
  void copy().catch(() => toast.error("Could not copy file path"))
}

export const ChangesWidget = memo(function ChangesWidget({
  chatId,
  worktreePath,
  diffStats,
  parsedFileDiffs,
  onCommit,
  onCommitAndPush,
  isCommitting = false,
  pushCount = 0,
  pullCount = 0,
  hasUpstream = true,
  isSyncStatusLoading = false,
  currentBranch,
  onExpand,
  onFileSelect,
  diffDisplayMode = "side-peek",
  summaryOnly = false,
}: ChangesWidgetProps) {
  const displayFiles = parsedFileDiffs ?? []
  const displayStats = diffStats

  const hasChanges = displayStats && displayStats.fileCount > 0

  const expandTooltip =
    diffDisplayMode === "side-peek"
      ? "Open in sidebar"
      : diffDisplayMode === "center-peek"
        ? "Open in dialog"
        : "Open fullscreen"

  const openDiffHotkey = useResolvedHotkeyDisplay("open-diff")

  const [viewedFiles] = useAtom(viewedFilesAtomFamily(chatId))

  const openInFinderMutation = trpc.external.openInFinder.useMutation()
  const openInAppMutation = trpc.external.openInApp.useMutation()

  const syncActionKind = getSyncActionKind({
    hasUpstream,
    pullCount,
    pushCount,
    isSyncStatusLoading,
  })

  const shouldCommitAndPush =
    !!worktreePath &&
    !!onCommitAndPush &&
    !isSyncStatusLoading &&
    syncActionKind !== "pull" &&
    syncActionKind !== "loading"

  const preferredEditor = useAtomValue(preferredEditorAtom)
  const editorMeta = APP_META[preferredEditor]
  const fileViewerAtom = useMemo(() => fileViewerOpenAtomFamily(chatId), [chatId])
  const setFileViewerPath = useSetAtom(fileViewerAtom)

  const diffSidebarAtom = useMemo(() => diffSidebarOpenAtomFamily(chatId), [chatId])
  const setDiffSidebarOpen = useSetAtom(diffSidebarAtom)

  const [selectedForCommit, setSelectedForCommit] = useState<Set<string>>(new Set())
  const [hasInitializedSelection, setHasInitializedSelection] = useState(false)
  const prevAllPathsRef = useRef<Set<string>>(new Set())

  const getDisplayPath = useCallback((file: ParsedDiffFile): string => {
    if (file.newPath && file.newPath !== "/dev/null") {
      return file.newPath
    }
    if (file.oldPath && file.oldPath !== "/dev/null") {
      return file.oldPath
    }
    return file.newPath || file.oldPath
  }, [])

  useEffect(() => {
    const allPaths = new Set(displayFiles.map((f) => getDisplayPath(f)))

    if (!hasInitializedSelection && displayFiles.length > 0) {
      setSelectedForCommit(allPaths)
      setHasInitializedSelection(true)
      prevAllPathsRef.current = allPaths
      return
    }

    const prevPaths = prevAllPathsRef.current
    const newPaths: string[] = []
    for (const path of allPaths) {
      if (!prevPaths.has(path)) {
        newPaths.push(path)
      }
    }

    if (newPaths.length > 0) {
      setSelectedForCommit((prev) => {
        const next = new Set(prev)
        for (const path of newPaths) {
          next.add(path)
        }
        return next
      })
    }

    prevAllPathsRef.current = allPaths
  }, [displayFiles, hasInitializedSelection, getDisplayPath])

  useEffect(() => {
    if (displayFiles.length === 0) {
      setHasInitializedSelection(false)
      setSelectedForCommit(new Set())
      prevAllPathsRef.current = new Set()
    }
  }, [displayFiles.length])

  const isFileViewed = useCallback(
    (file: ParsedDiffFile): boolean => {
      const viewedState = viewedFiles[file.key]
      if (viewedState?.viewed) {
        return true
      }
      return false
    },
    [viewedFiles],
  )

  const handleCheckboxChange = useCallback((filePath: string) => {
    setSelectedForCommit((prev) => {
      const next = new Set(prev)
      if (next.has(filePath)) {
        next.delete(filePath)
      } else {
        next.add(filePath)
      }
      return next
    })
  }, [])

  const selectedCount = displayFiles.filter((f) => selectedForCommit.has(getDisplayPath(f))).length
  const allSelected = displayFiles.length > 0 && selectedCount === displayFiles.length
  const someSelected = selectedCount > 0 && selectedCount < displayFiles.length
  const commitLabelSuffix =
    selectedCount > 0 ? ` ${selectedCount} file${selectedCount !== 1 ? "s" : ""}` : ""

  const handleSelectAllChange = useCallback(() => {
    if (allSelected) {
      setSelectedForCommit(new Set())
    } else {
      const allPaths = new Set(displayFiles.map((f) => getDisplayPath(f)))
      setSelectedForCommit(allPaths)
    }
  }, [allSelected, displayFiles, getDisplayPath])

  const handleCommit = useCallback(() => {
    const selectedPaths = displayFiles
      .filter((f) => selectedForCommit.has(getDisplayPath(f)))
      .map((f) => getDisplayPath(f))
    if (shouldCommitAndPush && onCommitAndPush) {
      onCommitAndPush(selectedPaths)
    } else {
      onCommit?.(selectedPaths)
    }
  }, [
    displayFiles,
    selectedForCommit,
    onCommit,
    onCommitAndPush,
    getDisplayPath,
    shouldCommitAndPush,
  ])

  return (
    <div className="mx-2 mb-2">
      <div className={cn("rounded-lg border border-border/50 overflow-hidden")}>
        <div className="flex items-center gap-2 px-2 h-8 select-none group bg-muted/30">
          <DiffIcon className="h-3.5 w-3.5 text-muted-foreground flex-shrink-0" />

          <div className="flex items-center gap-1 min-w-0">
            <span className="text-xs font-medium text-foreground">Changes</span>
            {currentBranch && (
              <span className="text-xs text-muted-foreground flex items-center gap-1 min-w-0">
                <span className="shrink-0">on</span>
                <span className="truncate max-w-[120px] text-foreground">{currentBranch}</span>
              </span>
            )}
          </div>

          {hasChanges && displayStats && (
            <span className="text-xs text-muted-foreground">
              <span className="text-green-500">+{displayStats.additions}</span>{" "}
              <span className="text-red-500">-{displayStats.deletions}</span>
            </span>
          )}

          <div className="flex-1" />

          {onExpand && (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={onExpand}
                  className="h-5 w-5 p-0 hover:bg-foreground/10 text-muted-foreground hover:text-foreground rounded-md opacity-0 group-hover:opacity-100 transition-[background-color,opacity,transform] duration-150 ease-out active:scale-[0.97] flex-shrink-0"
                  aria-label="Expand changes"
                >
                  <ArrowUpRight className="h-3 w-3" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="left">
                {expandTooltip}
                {openDiffHotkey && <Kbd>{openDiffHotkey}</Kbd>}
              </TooltipContent>
            </Tooltip>
          )}
        </div>

        {hasChanges && summaryOnly ? (
          <div className="space-y-1 px-2 py-2 text-xs text-muted-foreground">
            <div className="text-foreground">
              {displayStats.fileCount} changed file{displayStats.fileCount === 1 ? "" : "s"}
            </div>
            <div>
              Remote summary only. Open this chat locally to inspect or commit file changes.
            </div>
          </div>
        ) : hasChanges ? (
          <>
            <div className="flex items-center gap-2 px-2 py-1.5 border-b border-border/50">
              <Checkbox
                checked={someSelected ? "indeterminate" : allSelected}
                onCheckedChange={handleSelectAllChange}
                className="size-4 border-muted-foreground/50"
              />
              <span className="text-xs text-muted-foreground">
                {selectedCount} of {displayFiles.length} file
                {displayFiles.length !== 1 ? "s" : ""} selected
              </span>
            </div>

            <div className="max-h-[300px] overflow-y-auto">
              {displayFiles.map((file) => {
                const filePath = getDisplayPath(file)
                const absolutePath = worktreePath ? `${worktreePath}/${filePath}` : null

                return (
                  <FileListItem
                    key={file.key}
                    filePath={filePath}
                    fileName={getFileName(filePath)}
                    dirPath={getFileDir(filePath)}
                    status={getFileStatus(file)}
                    isChecked={selectedForCommit.has(filePath)}
                    isViewed={isFileViewed(file)}
                    isUntracked={file.isNewFile ?? false}
                    showContextMenu={!!worktreePath}
                    onSelect={() => {
                      if (onFileSelect) {
                        onFileSelect(filePath)
                      } else {
                        onExpand?.()
                      }
                    }}
                    onCheckboxChange={() => handleCheckboxChange(filePath)}
                    onCopyPath={absolutePath ? () => copyFilePath(absolutePath) : undefined}
                    onCopyRelativePath={() => copyFilePath(filePath)}
                    onRevealInFinder={
                      absolutePath
                        ? () => {
                            openInFinderMutation.mutate(absolutePath)
                          }
                        : undefined
                    }
                    onOpenInFilePreview={
                      absolutePath
                        ? () => {
                            setFileViewerPath(absolutePath)
                            if (diffDisplayMode !== "side-peek") {
                              setDiffSidebarOpen(false)
                            }
                          }
                        : undefined
                    }
                    onOpenInEditor={
                      absolutePath
                        ? () => {
                            openInAppMutation.mutate({ path: absolutePath, app: preferredEditor })
                          }
                        : undefined
                    }
                    editorLabel={editorMeta.label}
                  />
                )
              })}
            </div>

            <div className="flex gap-2 p-2 border-t border-border/50">
              {onCommit && (
                <Button
                  variant="default"
                  size="sm"
                  className="flex-1 h-7 text-xs"
                  onClick={handleCommit}
                  disabled={isCommitting || selectedCount === 0}
                >
                  {isCommitting
                    ? shouldCommitAndPush
                      ? "Committing & pushing..."
                      : "Committing..."
                    : shouldCommitAndPush
                      ? `Commit & Push${commitLabelSuffix}`
                      : `Commit${commitLabelSuffix}`}
                </Button>
              )}

              <Button
                variant="outline"
                size="sm"
                className={cn("h-7 text-xs", onCommit ? "w-24" : "w-full")}
                onClick={() => onExpand?.()}
              >
                View Diff
              </Button>
            </div>
          </>
        ) : (
          <div className="text-xs text-muted-foreground px-2 py-2">No changes</div>
        )}
      </div>
    </div>
  )
})
