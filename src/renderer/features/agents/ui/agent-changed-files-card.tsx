"use client"

import { ChevronRight, FileDiff, RotateCcw } from "lucide-react"
import { useRef, useState } from "react"
import { toast } from "sonner"
import { Button } from "../../../components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../../components/ui/dialog"
import { cn } from "../../../lib/utils"
import { trpc } from "../../../lib/trpc"
import { StoredPatchView } from "./stored-patch-view"

interface AgentChangedFilesCardProps {
  runId?: string
}

const INITIAL_VISIBLE_FILES = 3

export function AgentChangedFilesCard({ runId }: AgentChangedFilesCardProps) {
  const reviewButtonRef = useRef<HTMLButtonElement>(null)
  const reviewDiffRef = useRef<HTMLDivElement>(null)
  const [isExpanded, setIsExpanded] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [isReviewOpen, setIsReviewOpen] = useState(false)
  const [reviewFilePath, setReviewFilePath] = useState<string | undefined>()
  const [conflicts, setConflicts] = useState<Array<{ filePath: string; reason: string }>>([])
  const utils = trpc.useUtils()
  const { data, isFetching, isError, refetch } = trpc.runs.getChangeSet.useQuery(
    { runId: runId ?? "" },
    { enabled: Boolean(runId), refetchOnMount: "always" },
  )
  const {
    data: reviewData,
    isLoading: isReviewLoading,
    isFetching: isReviewFetching,
    isError: isReviewError,
    refetch: refetchReview,
  } = trpc.runs.getChangeReview.useQuery(
    { runId: runId ?? "", filePath: reviewFilePath },
    { enabled: Boolean(runId && isReviewOpen) },
  )
  const undoMutation = trpc.runs.undoChangeSet.useMutation({
    onSuccess: async (result, variables) => {
      if (result.success) {
        utils.runs.getChangeSet.setData({ runId: variables.runId }, (current) =>
          current ? { ...current, undone: true } : current,
        )
        const subChatId = data?.run.subChatId
        if (subChatId) {
          utils.runs.undoneForSubChat.setData({ subChatId }, (ids) => [
            ...new Set([...(ids ?? []), variables.runId]),
          ])
          utils.runs.undoneForSubChat.invalidate({ subChatId }).catch(() => {
            console.warn("Could not refresh the sub-chat undo status")
          })
        }
        utils.chats.getFileStats.invalidate().catch(() => {
          console.warn("Could not refresh changed file totals")
        })
        toast.success(
          result.alreadyUndone
            ? "These changes were already undone"
            : `Undid changes to ${result.files.length} file${result.files.length === 1 ? "" : "s"}`,
        )
        void utils.runs.getChangeSet.invalidate({ runId: variables.runId }).catch(() => undefined)
        return
      }
      toast.error("Undo needs review", {
        description: "Later changes overlap this response. No files were changed.",
      })
      setConflicts(result.conflicts)
      openReview(result.conflicts[0]?.filePath)
    },
    onError: (error) => toast.error("Could not undo changes", { description: error.message }),
  })

  if (!runId || !data || data.fileCount === 0) return null

  const changeSetRunId = runId
  const isUndone = isError ? null : data.undone
  const isRecoverable = data.recoverable
  const hiddenCount = Math.max(0, data.files.length - INITIAL_VISIBLE_FILES)
  const visibleFiles = showAll ? data.files : data.files.slice(0, INITIAL_VISIBLE_FILES)

  function openReview(filePath?: string) {
    setReviewFilePath(filePath)
    setIsReviewOpen(true)
  }

  function undo(event: React.MouseEvent) {
    event.stopPropagation()
    if (isError) {
      if (!isFetching) void refetch().catch(() => undefined)
      return
    }
    if (!isRecoverable || data?.undone !== false || isFetching) return
    undoMutation.mutate({ runId: changeSetRunId })
  }

  return (
    <>
      <div
        className="mx-2 overflow-hidden rounded-lg border border-border bg-muted/45"
        data-dev-carryover-surface="run-change"
        data-run-id={runId}
        data-expanded={isExpanded ? "true" : "false"}
        data-review-open={isReviewOpen ? "true" : "false"}
        data-undone={isUndone ? "true" : "false"}
        data-file-count={data.fileCount}
      >
        <div
          role="button"
          data-dev-carryover-action="toggle"
          tabIndex={0}
          aria-expanded={isExpanded}
          onClick={() => setIsExpanded((expanded) => !expanded)}
          onKeyDown={(event) => {
            if (event.target !== event.currentTarget) return
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault()
              setIsExpanded((expanded) => !expanded)
            }
          }}
          className="flex min-h-10 cursor-pointer flex-wrap items-center gap-2 px-3 py-2 transition-colors hover:bg-muted/60"
        >
          <FileDiff className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className="text-sm font-medium">
            {data.fileCount} file{data.fileCount === 1 ? "" : "s"}
            {isUndone ? " · changes undone" : " changed"}
          </span>
          {!isUndone && (
            <>
              <span className="text-sm text-emerald-500">+{data.additions}</span>
              <span className="text-sm text-red-500">-{data.deletions}</span>
            </>
          )}
          <div className="flex-1" />
          {isRecoverable && !isUndone && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={undo}
              disabled={undoMutation.isPending || isFetching || (isUndone === null && !isError)}
              className="h-7 gap-1.5 px-2 text-xs"
              title={
                isError
                  ? "Check this run's undo status again"
                  : isUndone === null
                    ? "Restore access to this run's worktree to check undo status"
                    : "Undo this response's file changes"
              }
              data-dev-carryover-action="undo"
            >
              {isError
                ? "Check undo status"
                : isUndone === null
                  ? "Undo unavailable"
                  : undoMutation.isPending
                    ? "Undoing..."
                    : "Undo"}
              <RotateCcw className="h-3.5 w-3.5" />
            </Button>
          )}
          <Button
            ref={reviewButtonRef}
            type="button"
            variant="outline"
            size="sm"
            onClick={(event) => {
              event.stopPropagation()
              openReview()
            }}
            className="h-7 px-2.5 text-xs"
            data-dev-carryover-action="open-review"
          >
            Review
          </Button>
          <ChevronRight
            className={cn(
              "h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200",
              isExpanded && "rotate-90",
            )}
          />
        </div>

        {isExpanded && (
          <div className="border-t border-border/70">
            {visibleFiles.map((file) => (
              <button
                key={file.id}
                type="button"
                onClick={() => openReview(file.filePath)}
                className="flex w-full items-center gap-3 border-b border-border/50 px-3 py-2 text-left text-sm last:border-b-0 hover:bg-muted/55"
              >
                <span className="min-w-0 flex-1 truncate text-muted-foreground">
                  {file.filePath}
                </span>
                <span className="text-emerald-500">+{file.additions}</span>
                <span className="text-red-500">-{file.deletions}</span>
              </button>
            ))}
            {!showAll && hiddenCount > 0 && (
              <button
                type="button"
                onClick={() => setShowAll(true)}
                className="flex w-full items-center justify-center gap-1.5 px-3 py-2 text-sm text-muted-foreground hover:bg-muted/55 hover:text-foreground"
                data-dev-carryover-action="show-all"
              >
                Show {hiddenCount} more file{hiddenCount === 1 ? "" : "s"}
                <ChevronRight className="h-3.5 w-3.5 rotate-90" />
              </button>
            )}
          </div>
        )}
      </div>

      <Dialog
        open={isReviewOpen}
        onOpenChange={(open) => {
          setIsReviewOpen(open)
          if (!open) {
            setReviewFilePath(undefined)
            setConflicts([])
          }
        }}
      >
        <DialogContent
          className="flex h-[80vh] w-[min(1000px,calc(100%-2rem))] max-w-none flex-col gap-3 overflow-hidden p-4"
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            if (reviewButtonRef.current?.isConnected) reviewButtonRef.current.focus()
          }}
        >
          <DialogHeader>
            <DialogTitle>
              Review {data.fileCount} changed file{data.fileCount === 1 ? "" : "s"}
            </DialogTitle>
            <DialogDescription>
              <span className="text-emerald-500">+{data.additions}</span>{" "}
              <span className="text-red-500">-{data.deletions}</span>
              {reviewFilePath ? ` · ${reviewFilePath}` : ""}
            </DialogDescription>
          </DialogHeader>
          {conflicts.length > 0 && (
            <div className="rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm">
              Undo changed nothing because later edits overlap:{" "}
              {conflicts.map((item) => item.filePath).join(", ")}.
            </div>
          )}
          {isReviewError && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <p role="alert" className="min-w-0 flex-1 text-destructive">
                {reviewData
                  ? "Could not refresh stored diff. Showing the previous result."
                  : "Could not load stored diff."}
              </p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isReviewFetching}
                onClick={(event) => {
                  const button = event.currentTarget
                  void refetchReview()
                    .then((result) => {
                      if (
                        !result.isError &&
                        (document.activeElement === button ||
                          (!button.isConnected && document.activeElement === document.body))
                      )
                        reviewDiffRef.current?.focus()
                    })
                    .catch(() => undefined)
                }}
              >
                {isReviewFetching ? "Retrying..." : "Retry"}
              </Button>
            </div>
          )}
          <div
            ref={reviewDiffRef}
            tabIndex={0}
            aria-label="Stored diff"
            className="min-h-0 flex-1 overflow-auto rounded-lg border bg-muted/35 text-xs leading-5"
          >
            {reviewData ? (
              reviewData.diff != null ? (
                <StoredPatchView patch={reviewData.diff} />
              ) : (
                <p className="p-3">Stored historical diff is unavailable for this older run.</p>
              )
            ) : isReviewLoading ? (
              "Loading stored diff..."
            ) : null}
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}
