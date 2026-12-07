import { useMemo } from "react"
import { getErrorMessage, useFileContent } from "../hooks/use-file-content"
import { summarizeNotebook } from "../utils/notebook-preview"

const cellLabels = {
  code: "Code",
  markdown: "Markdown source",
  raw: "Raw",
  unknown: "Unsupported",
}

export function NotebookViewer({
  filePath,
  projectPath,
}: {
  filePath: string
  projectPath: string
}) {
  const file = useFileContent(projectPath, filePath)
  return (
    <NotebookPreview
      content={file.content}
      unavailable={
        file.isLoading ? "Loading notebook…" : file.error ? getErrorMessage(file.error) : undefined
      }
    />
  )
}

export function NotebookPreview({
  content,
  unavailable,
}: {
  content: string | null
  unavailable?: string
}) {
  const preview = useMemo(() => (content !== null ? summarizeNotebook(content) : null), [content])

  const message =
    unavailable ??
    (preview?.status === "invalid"
      ? "This notebook is not valid JSON."
      : preview?.status === "too-large"
        ? "This notebook exceeds the preview size limit."
        : "This notebook format is unavailable. Notebook previews support version 4.")

  if (preview?.status !== "ready") {
    return (
      <section
        className="flex flex-1 items-center justify-center p-4 text-sm text-muted-foreground"
        aria-label="Notebook preview"
      >
        <p role="status">{message}</p>
      </section>
    )
  }

  return (
    <section
      className="min-h-0 flex-1 space-y-3 overflow-auto px-4 py-3"
      aria-label="Notebook preview"
    >
      <p className="text-sm text-muted-foreground">
        {preview.totalCells === 0
          ? "No cells"
          : preview.cells.length < preview.totalCells
            ? `Showing ${preview.cells.length} of ${preview.totalCells} cells`
            : `${preview.totalCells} ${preview.totalCells === 1 ? "cell" : "cells"}`}
      </p>
      {preview.cells.map((cell, index) => (
        <div key={index} className="space-y-2 rounded-md border border-border p-3">
          <h3 className="text-sm font-medium">
            {index + 1}. {cellLabels[cell.type]}
          </h3>
          {cell.source ? (
            <pre className="whitespace-pre-wrap break-words font-mono text-xs">{cell.source}</pre>
          ) : (
            <p className="text-xs text-muted-foreground">
              {cell.source === null
                ? "Cell source unavailable."
                : cell.truncated
                  ? "Cell exceeds the remaining preview limit."
                  : "Empty cell"}
            </p>
          )}
          {cell.truncated && cell.source && (
            <p className="text-xs text-muted-foreground">Source truncated.</p>
          )}
        </div>
      ))}
    </section>
  )
}
