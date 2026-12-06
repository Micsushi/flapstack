"use client"

import { useAtom, useSetAtom } from "jotai"
import { ChevronDown } from "lucide-react"
import { AnimatePresence, motion } from "motion/react"
import { memo, useMemo, useState } from "react"
import { Button } from "../../../components/ui/button"
import { useFileChangeListener } from "../../../lib/hooks/use-file-change-listener"
import { trpc } from "../../../lib/trpc"
import { cn } from "../../../lib/utils"
import {
  agentsFocusedDiffFileAtom,
  diffSidebarOpenAtomFamily,
  filteredDiffFilesAtom,
  filteredSubChatIdAtom,
  selectedDiffFilePathAtom,
  type SubChatFileChange,
} from "../atoms"
import { getFileIconByExtension } from "../mentions/agents-file-mention"

interface SubChatStatusCardProps {
  chatId: string
  subChatId: string
  isStreaming: boolean
  isCompacting?: boolean
  changedFiles: SubChatFileChange[]
  worktreePath?: string | null
  hasQueueCardAbove?: boolean
}

export const SubChatStatusCard = memo(function SubChatStatusCard({
  chatId,
  subChatId,
  isStreaming,
  isCompacting,
  changedFiles,
  worktreePath,
  hasQueueCardAbove = false,
}: SubChatStatusCardProps) {
  const isBusy = isStreaming || isCompacting
  const [isExpanded, setIsExpanded] = useState(false)
  const diffSidebarAtom = useMemo(() => diffSidebarOpenAtomFamily(chatId), [chatId])
  const [, setDiffSidebarOpen] = useAtom(diffSidebarAtom)
  const setFilteredDiffFiles = useSetAtom(filteredDiffFilesAtom)
  const setFilteredSubChatId = useSetAtom(filteredSubChatIdAtom)
  const setFocusedDiffFile = useSetAtom(agentsFocusedDiffFileAtom)
  const setSelectedFilePath = useSetAtom(selectedDiffFilePathAtom)

  useFileChangeListener(worktreePath)

  const { data: gitStatus } = trpc.changes.getStatus.useQuery(
    { worktreePath: worktreePath || "", defaultBranch: "main" },
    {
      enabled: !!worktreePath && changedFiles.length > 0 && !isBusy,
      staleTime: 30000,
      placeholderData: (prev) => prev,
    },
  )

  const uncommittedFiles = useMemo(() => {
    if (!gitStatus || !worktreePath || isBusy) {
      return changedFiles
    }

    const uncommittedPaths = new Set<string>()
    if (gitStatus.staged) {
      for (const file of gitStatus.staged) {
        uncommittedPaths.add(file.path)
      }
    }
    if (gitStatus.unstaged) {
      for (const file of gitStatus.unstaged) {
        uncommittedPaths.add(file.path)
      }
    }
    if (gitStatus.untracked) {
      for (const file of gitStatus.untracked) {
        uncommittedPaths.add(file.path)
      }
    }

    return changedFiles.filter((file) => uncommittedPaths.has(file.displayPath))
  }, [changedFiles, gitStatus, worktreePath, isBusy])

  const totals = useMemo(() => {
    let additions = 0
    let deletions = 0
    for (const file of uncommittedFiles) {
      additions += file.additions
      deletions += file.deletions
    }
    return { additions, deletions, fileCount: uncommittedFiles.length }
  }, [uncommittedFiles])

  if (uncommittedFiles.length === 0) {
    return null
  }

  const handleReview = () => {
    setFilteredDiffFiles(uncommittedFiles.map((file) => file.displayPath))
    setFilteredSubChatId(subChatId)
    setDiffSidebarOpen(true)
  }

  return (
    <div
      className={cn(
        "border border-border bg-muted/30 overflow-hidden flex flex-col border-b-0 pb-6",
        hasQueueCardAbove ? "rounded-none" : "rounded-t-xl",
      )}
    >
      <div
        role="button"
        tabIndex={0}
        onClick={() => setIsExpanded(!isExpanded)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault()
            setIsExpanded(!isExpanded)
          }
        }}
        aria-expanded={isExpanded}
        aria-label={`${isExpanded ? "Collapse" : "Expand"} status details`}
        className="flex h-8 cursor-pointer items-center justify-between rounded-sm pr-1 pl-3 transition-colors duration-150 hover:bg-muted/50 focus:outline-none"
      >
        <div className="flex items-center gap-2 text-xs flex-1 min-w-0">
          <ChevronDown
            className={cn(
              "w-4 h-4 text-muted-foreground transition-transform duration-200",
              !isExpanded && "-rotate-90",
            )}
          />

          <span className="text-xs text-muted-foreground">
            {totals.fileCount} {totals.fileCount === 1 ? "file" : "files"}
            {(totals.additions > 0 || totals.deletions > 0) && (
              <>
                {" "}
                <span className="text-green-600 dark:text-green-400">+{totals.additions}</span>{" "}
                <span className="text-red-600 dark:text-red-400">-{totals.deletions}</span>
              </>
            )}
          </span>
        </div>

        <Button
          variant="secondary"
          size="sm"
          onClick={(e) => {
            e.stopPropagation()
            handleReview()
          }}
          className="h-6 px-3 text-xs font-medium rounded-md transition-transform duration-150 active:scale-[0.97] shrink-0"
        >
          Review
        </Button>
      </div>

      <AnimatePresence initial={false}>
        {isExpanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
            className="overflow-hidden"
          >
            <div className="border-t border-border max-h-[200px] overflow-y-auto">
              {uncommittedFiles.map((file) => {
                const FileIcon = getFileIconByExtension(file.displayPath)

                const handleFileClick = () => {
                  setSelectedFilePath(file.displayPath)
                  setFilteredDiffFiles([file.displayPath])
                  setFocusedDiffFile(file.displayPath)
                  setDiffSidebarOpen(true)
                }

                const handleKeyDown = (e: React.KeyboardEvent) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault()
                    handleFileClick()
                  }
                }

                return (
                  <div
                    key={file.filePath}
                    role="button"
                    tabIndex={0}
                    onClick={handleFileClick}
                    onKeyDown={handleKeyDown}
                    aria-label={`View diff for ${file.displayPath}`}
                    className="flex items-center gap-2 px-3 py-1.5 text-xs hover:bg-muted/50 transition-colors cursor-pointer focus:outline-none rounded-sm"
                  >
                    {FileIcon && (
                      <FileIcon className="w-4 h-4 flex-shrink-0 text-muted-foreground" />
                    )}
                    <span className="truncate flex-1 text-foreground">{file.displayPath}</span>
                    <span className="flex-shrink-0 text-green-600 dark:text-green-400">
                      +{file.additions}
                    </span>
                    <span className="flex-shrink-0 text-red-600 dark:text-red-400">
                      -{file.deletions}
                    </span>
                  </div>
                )
              })}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
})
