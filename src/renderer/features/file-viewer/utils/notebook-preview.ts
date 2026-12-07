const cellLimit = 24
const perCellLimit = 4096
const totalLimit = 32_000
const sourceLimit = 2 * 1024 * 1024

interface NotebookCell {
  type: "code" | "markdown" | "raw" | "unknown"
  source: string | null
  truncated: boolean
}

type NotebookPreview =
  | { status: "ready"; cells: NotebookCell[]; totalCells: number }
  | { status: "invalid" | "unsupported" | "too-large" }

export function summarizeNotebook(content: string): NotebookPreview {
  if (new TextEncoder().encode(content).byteLength > sourceLimit) return { status: "too-large" }

  let document: { nbformat?: unknown; cells?: unknown } | null
  try {
    document = JSON.parse(content.replace(/^\uFEFF/, ""))
  } catch {
    return { status: "invalid" }
  }
  if (document?.nbformat !== 4 || !Array.isArray(document.cells)) return { status: "unsupported" }

  let remaining = totalLimit
  const cells = document.cells.slice(0, cellLimit).map((cell): NotebookCell => {
    const type = cell?.cell_type
    if (type !== "code" && type !== "markdown" && type !== "raw") {
      return { type: "unknown", source: null, truncated: false }
    }
    const value: unknown = cell?.source
    const source =
      typeof value === "string"
        ? value
        : Array.isArray(value) && value.every((part) => typeof part === "string")
          ? value.join("")
          : null
    if (source === null) return { type, source: null, truncated: false }

    const snippet = source
      .slice(0, Math.min(remaining, perCellLimit))
      .replace(/[\uD800-\uDBFF]$/, "")
    remaining -= snippet.length
    return { type, source: snippet, truncated: snippet.length < source.length }
  })
  return { status: "ready", cells, totalCells: document.cells.length }
}
