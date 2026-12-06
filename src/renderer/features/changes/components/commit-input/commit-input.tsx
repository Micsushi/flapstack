import { Button } from "../../../../components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../../../components/ui/tooltip"
import { useLayoutEffect, useRef, useState } from "react"
import { cn } from "../../../../lib/utils"
import { IconSpinner } from "../../../../components/ui/icons"
import { useCommitActions } from "./use-commit-actions"
import { toast } from "sonner"

interface CommitInputProps {
  worktreePath: string
  readOnly?: boolean
  hasStagedChanges: boolean
  onRefresh: () => void
  onCommitSuccess?: () => void
  stagedCount?: number
  currentBranch?: string
  selectedFilePaths?: string[]
  chatId?: string
}

export function CommitInput({
  worktreePath,
  readOnly = false,
  hasStagedChanges,
  onRefresh,
  onCommitSuccess,
  stagedCount,
  currentBranch,
  selectedFilePaths,
  chatId,
}: CommitInputProps) {
  const [summary, setSummary] = useState("")
  const [description, setDescription] = useState("")
  const draftRevision = useRef({ summary: 0, description: 0 })
  const pendingDraft = useRef<typeof draftRevision.current | null>(null)
  const summaryRef = useRef<HTMLInputElement>(null)
  const commitButtonRef = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (readOnly && document.activeElement === commitButtonRef.current) summaryRef.current?.focus()
  }, [readOnly])
  const { commit, isPending, isGenerating } = useCommitActions({
    worktreePath,
    readOnly,
    chatId,
    onRefresh,
    onCommitSuccess: () => {
      const submitted = pendingDraft.current
      if (submitted?.summary === draftRevision.current.summary) setSummary("")
      if (submitted?.description === draftRevision.current.description) setDescription("")
      onCommitSuccess?.()
    },
    onMessageGenerated: (message) => {
      if (pendingDraft.current?.summary === draftRevision.current.summary) setSummary(message)
    },
  })

  const getCommitMessage = () => {
    const trimmedSummary = summary.trim()
    const trimmedDescription = description.trim()
    if (trimmedDescription) {
      return `${trimmedSummary}\n\n${trimmedDescription}`
    }
    return trimmedSummary
  }

  const canCommit = !readOnly && hasStagedChanges

  const handleCommit = () => {
    if (!canCommit || isPending || pendingDraft.current) return

    const commitMessage = getCommitMessage()
    const submitted = { ...draftRevision.current }
    pendingDraft.current = submitted
    void commit({ message: commitMessage, filePaths: selectedFilePaths })
      .finally(() => {
        if (pendingDraft.current === submitted) pendingDraft.current = null
      })
      .catch(() => {
        toast.error("Could not finish the commit action")
      })
  }

  const getCommitLabel = () => {
    if (stagedCount && stagedCount > 0 && currentBranch) {
      return `Commit ${stagedCount} to ${currentBranch}`
    }
    if (currentBranch) {
      return `Commit to ${currentBranch}`
    }
    return "Commit"
  }

  const getTooltip = () => {
    if (readOnly) return "Restore this workspace to commit"
    if (!hasStagedChanges) return "No staged changes"
    if (!summary.trim()) return "AI will generate commit message"
    return "Commit staged changes"
  }

  return (
    <div className="flex flex-col gap-2 p-2 border-t border-border/50 bg-background">
      <input
        ref={summaryRef}
        type="text"
        placeholder="Commit message"
        value={summary}
        readOnly={readOnly}
        onChange={(e) => {
          draftRevision.current.summary++
          setSummary(e.target.value)
        }}
        className={cn(
          "w-full px-2 py-1.5 text-xs rounded-md",
          "bg-background border border-input",
          "placeholder:text-muted-foreground",
          "focus:outline-none focus:ring-1 focus:ring-ring",
        )}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canCommit) {
            e.preventDefault()
            handleCommit()
          }
        }}
      />

      <textarea
        placeholder="Description"
        value={description}
        readOnly={readOnly}
        onChange={(e) => {
          draftRevision.current.description++
          setDescription(e.target.value)
        }}
        className={cn(
          "w-full px-2 py-1.5 text-xs rounded-md resize-none",
          "bg-background border border-input",
          "placeholder:text-muted-foreground",
          "focus:outline-none focus:ring-1 focus:ring-ring",
          "min-h-[60px]",
        )}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && canCommit) {
            e.preventDefault()
            handleCommit()
          }
        }}
      />

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            ref={commitButtonRef}
            variant="default"
            size="sm"
            className="w-full h-7 text-xs overflow-hidden"
            onClick={handleCommit}
            disabled={!canCommit || isPending}
          >
            {isPending ? (
              <>
                <IconSpinner className="h-3 w-3 mr-1.5 animate-spin" />
                <span className="truncate">{isGenerating ? "Generating..." : "Committing..."}</span>
              </>
            ) : (
              <span className="truncate">{getCommitLabel()}</span>
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top">{getTooltip()}</TooltipContent>
      </Tooltip>
    </div>
  )
}
