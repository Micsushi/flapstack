import type { MouseEvent } from "react"
import { Button } from "../../../components/ui/button"
import type { ComposerRunIssue, RunErrorPresentation } from "./run-error-presentation"

export function RunErrorNotice({
  issue,
  presentation,
  checking,
  onCheckStatus,
  onRetry,
}: {
  issue: ComposerRunIssue
  presentation: RunErrorPresentation
  checking: boolean
  onCheckStatus: () => void
  onRetry: (event: MouseEvent<HTMLButtonElement>) => void
}) {
  return (
    <div
      role={issue === "completed" ? "status" : "alert"}
      className="mx-1 rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-300"
    >
      <div className="font-medium">{presentation.title}</div>
      <div className="mt-0.5 text-xs opacity-90">{presentation.message}</div>
      {issue === "failed" && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-2 h-7 border-red-500/35 bg-background/60 px-2.5 text-xs hover:bg-red-500/10"
          aria-label="Retry failed message"
          onClick={onRetry}
        >
          Retry
        </Button>
      )}
      {issue === "uncertain" && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="mt-2 h-7"
          onClick={onCheckStatus}
          disabled={checking}
        >
          Check run status
        </Button>
      )}
      {presentation.technicalDetail && (
        <details className="mt-1 text-xs opacity-80">
          <summary className="cursor-pointer select-none">Technical details</summary>
          <div className="mt-1 break-words font-mono">{presentation.technicalDetail}</div>
        </details>
      )}
    </div>
  )
}
