import { createContext, createElement, useContext, useRef, useState, type RefObject } from "react"
import { Streamdown, defaultRehypePlugins, type Components } from "streamdown"

import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { FileSearchDialog } from "./file-search-dialog"

const previewLimit = 120_000
const taskMarker = /^(?:[-+*]|\d{1,9}[.)])[\t ]+\[([ xX])\][\t ]*(.*)/
const bom = "\uFEFF"
const previewRehype = [defaultRehypePlugins.sanitize]

const headingLevels = {
  h1: "text-3xl",
  h2: "text-2xl",
  h3: "text-xl",
  h4: "text-lg",
  h5: "text-base",
  h6: "text-sm",
} as const

function frontmatterEnd(content: string) {
  const opening = /^\uFEFF?(---|\+\+\+)[\t ]*(?:\r\n|\r|\n)/.exec(content)
  if (!opening) return 0
  const closing =
    opening[1] === "---"
      ? /(?:^|[\r\n])(?:---|\.\.\.)[\t ]*(?:\r\n|\r|\n|$)/
      : /(?:^|[\r\n])\+\+\+[\t ]*(?:\r\n|\r|\n|$)/
  const rest = content.slice(opening[0].length)
  const match = closing.exec(rest)
  return match ? opening[0].length + match.index + match[0].length : content.length
}

interface MarkdownViewerProps {
  content: string
  editable: boolean
  onChange: (before: string, after: string, requireConflictFree?: boolean) => boolean
  linkRoot?: string
  linkKey?: string
  getFileLink?: (path: string) => Promise<string>
}

const MarkdownViewContext = createContext<
  MarkdownViewerProps & {
    frontmatterEnd: number
    headingEditKey?: string
    focusPreviewEdit: RefObject<{ offset: number; content: string } | null>
  }
>({
  content: "",
  frontmatterEnd: 0,
  focusPreviewEdit: { current: null },
  editable: false,
  onChange: () => false,
})

const TaskItem: NonNullable<Exclude<Components["li"], string | undefined>> = ({
  node,
  className,
  children,
}) => {
  const { content, editable, onChange } = useContext(MarkdownViewContext)
  const offset = node?.position?.start.offset
  const start = offset === undefined ? undefined : offset + Number(content.startsWith(bom))
  const sourceLine =
    start === undefined ? "" : content.slice(start, start + 4096).split(/\r\n|\r|\n/, 1)[0]
  const match = className?.split(" ").includes("task-list-item") && taskMarker.exec(sourceLine)
  if (start === undefined || !match) return <li className={className}>{children}</li>
  const mark = start + match[0].indexOf("[") + 1
  return (
    <li className={className}>
      <input
        className="mr-2 align-middle"
        type="checkbox"
        aria-label={match[2].trim().slice(0, 160) || "Markdown task"}
        checked={match[1] !== " "}
        disabled={!editable}
        onChange={(event) =>
          onChange(
            content,
            content.slice(0, mark) +
              (event.currentTarget.checked ? "x" : " ") +
              content.slice(mark + 1),
          )
        }
      />
      {children}
    </li>
  )
}

type HeadingTitleEdit = CellEdit & { key: string; stale?: boolean }

function skipHeadingSpace(line: string, offset: number) {
  while (line[offset] === " " || line[offset] === "\t") offset++
  return offset
}

function headingTitleStart(line: string, markerEnd: number, title: string) {
  const start = skipHeadingSpace(line, markerEnd)
  if (start === markerEnd || !line.startsWith(title, start)) return
  const end = start + title.length
  if (end === line.length) return start
  let closing = skipHeadingSpace(line, end)
  if (closing === end) return
  while (line[closing] === "#") closing++
  if (skipHeadingSpace(line, closing) === line.length) return start
}

const Heading: NonNullable<Exclude<Components["h1"], string | undefined>> = ({
  node,
  children,
  className,
  ...attributes
}) => {
  const { content, editable, onChange, frontmatterEnd, focusPreviewEdit, headingEditKey } =
    useContext(MarkdownViewContext)
  const [titleEdit, setTitleEdit] = useState<HeadingTitleEdit | null>(null)
  const tag = (node?.tagName ?? "h1") as keyof typeof headingLevels
  const level = Number(tag.slice(1))
  const offset = node?.position?.start.offset
  const start = offset === undefined ? -1 : offset + Number(content.startsWith(bom))
  const lineStart =
    Math.max(content.lastIndexOf("\n", start - 1), content.lastIndexOf("\r", start - 1)) + 1
  const line = content.slice(lineStart, lineStart + 4096).split(/\r\n|\r|\n/, 1)[0]
  const match = /^(\uFEFF?)(#{1,6})[\t ]+\S/.exec(line)
  const marker = lineStart + (match?.[1].length ?? 0)
  const heading = createElement(
    tag,
    {
      ...attributes,
      className: cn("mt-6 mb-2 font-semibold", headingLevels[tag], className),
      "data-streamdown": `heading-${level}`,
    },
    children,
  )
  const editableMarker =
    editable &&
    match &&
    match[2].length === level &&
    start === marker &&
    lineStart >= frontmatterEnd &&
    (lineStart === 0 || !match[1].startsWith(bom))
  const text = node?.children.length === 1 ? node.children[0] : undefined
  const rawTitle = text?.type === "text" ? text.value : ""
  const lineEnd = lineStart + line.length
  const titleOffset =
    editableMarker &&
    headingEditKey &&
    isPlainCell(rawTitle) &&
    (lineEnd === content.length || /[\r\n]/.test(content[lineEnd]))
      ? headingTitleStart(line, marker - lineStart + level, rawTitle)
      : undefined
  const editableTitle = headingEditKey && titleOffset !== undefined
  const titleStart = titleOffset === undefined ? marker : lineStart + titleOffset
  const stale =
    titleEdit &&
    (titleEdit.stale ||
      !editableTitle ||
      titleEdit.before !== content ||
      titleEdit.key !== headingEditKey ||
      titleEdit.start !== titleStart)
  if (titleEdit && stale && !titleEdit.stale) setTitleEdit({ ...titleEdit, stale: true })
  if (!editableMarker && !titleEdit) return heading
  const cancelTitle = () => {
    focusPreviewEdit.current = { offset: editableTitle ? titleStart : marker, content }
    setTitleEdit(null)
  }
  const applyTitle = () => {
    if (!titleEdit || stale || !isPlainCell(titleEdit.value) || titleEdit.value === rawTitle) return
    const after = content.slice(0, titleEdit.start) + titleEdit.value + content.slice(titleEdit.end)
    if (onChange(content, after, true)) {
      focusPreviewEdit.current = { offset: titleEdit.start, content: after }
      setTitleEdit(null)
    } else {
      setTitleEdit({ ...titleEdit, stale: true })
    }
  }
  return (
    <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3">
      {heading}
      {editableMarker && (
        <div className="flex flex-wrap items-center gap-1">
          <select
            disabled={titleEdit !== null}
            aria-label={`Heading level for ${line
              .slice(match[0].length - 1)
              .trim()
              .slice(0, 96)}`}
            className="h-7 rounded-md border border-input bg-background px-2 text-xs focus-visible:ring-2 focus-visible:ring-ring/40"
            value={level}
            ref={(select) => {
              const focus = focusPreviewEdit.current
              if (select && focus?.offset === marker && focus.content === content) {
                focusPreviewEdit.current = null
                select.focus()
              }
            }}
            onChange={(event) => {
              const next = Number(event.currentTarget.value)
              if (!Number.isInteger(next) || next < 1 || next > 6 || next === level) return
              const after =
                content.slice(0, marker) + "#".repeat(next) + content.slice(marker + level)
              if (event.currentTarget.matches(":focus"))
                focusPreviewEdit.current = { offset: marker, content: after }
              onChange(content, after)
            }}
          >
            {Object.keys(headingLevels).map((key) => (
              <option key={key} value={key.slice(1)}>
                Heading {key.slice(1)}
              </option>
            ))}
          </select>
          {editableTitle && titleEdit === null && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label={`Edit heading title ${rawTitle}`}
              ref={(button) => {
                const focus = focusPreviewEdit.current
                if (button && focus?.offset === titleStart && focus.content === content) {
                  focusPreviewEdit.current = null
                  button.focus()
                }
              }}
              onClick={() =>
                setTitleEdit({
                  key: headingEditKey,
                  before: content,
                  start: titleStart,
                  end: titleStart + rawTitle.length,
                  value: rawTitle,
                })
              }
            >
              Edit title
            </Button>
          )}
        </div>
      )}
      {titleEdit && (
        <form
          className="flex w-full flex-wrap items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault()
            applyTitle()
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return
            event.stopPropagation()
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            cancelTitle()
          }}
        >
          <input
            autoFocus
            aria-label={stale ? "Pending heading title" : "Heading title"}
            readOnly={!!stale}
            className="h-7 min-w-28 flex-1 rounded-md border border-input bg-background px-2 text-sm"
            value={titleEdit.value}
            onChange={(event) => setTitleEdit({ ...titleEdit, value: event.currentTarget.value })}
            onDragOver={(event) => {
              event.preventDefault()
              event.stopPropagation()
              event.dataTransfer.dropEffect = "none"
            }}
            onDrop={(event) => {
              event.preventDefault()
              event.stopPropagation()
            }}
          />
          {!stale && (
            <Button
              type="submit"
              size="sm"
              variant="outline"
              disabled={!isPlainCell(titleEdit.value) || titleEdit.value === rawTitle}
            >
              Apply
            </Button>
          )}
          <Button type="button" size="sm" variant="ghost" onClick={cancelTitle}>
            Cancel
          </Button>
          {stale ? (
            <span role="status" className="w-full text-xs text-muted-foreground">
              This title edit is out of date. Copy the text before closing it.
            </span>
          ) : (
            !isPlainCell(titleEdit.value) && (
              <span role="status" className="w-full text-xs text-muted-foreground">
                Use one line of plain text. Open Source to edit Markdown.
              </span>
            )
          )}
        </form>
      )}
    </div>
  )
}

const alignments = {
  default: ["", ""],
  left: [":", ""],
  center: [":", ":"],
  right: ["", ":"],
} as const

const alignmentCell = /^([ \t]*)(:?)(-+)(:?)([ \t]*)$/

function tableDelimiter(content: string, from: number, to: number) {
  if (from > Number(content.startsWith(bom)) && !/[\r\n]/.test(content[from - 1])) return null
  const limit = Math.min(to, from + 8192)
  const rows = /^([^\r\n]+)(\r\n|\r|\n)([^\r\n]+)/.exec(content.slice(from, limit))
  if (!rows || (limit < to && from + rows[0].length === limit)) return null
  const fromDelimiter = from + rows[1].length + rows[2].length
  const cells = rows[3].split("|")
  const first = cells[0].trim() ? 0 : 1
  const last = cells.at(-1)?.trim() ? cells.length : cells.length - 1
  if (first >= last) return null
  const columns = cells.slice(first, last).map((cell) => alignmentCell.exec(cell))
  if (columns.some((column) => !column)) return null
  return { fromDelimiter, toDelimiter: from + rows[0].length, cells, first, last, columns }
}

const cellText = /^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .,'’!?()-]{0,119}$/u

function isPlainCell(value: string) {
  return (
    value.length <= 120 && cellText.test(value) && !/\bwww\./i.test(value) && value === value.trim()
  )
}

function isPlainTextDrop(data: DataTransfer) {
  return data.types.length === 1 && data.types[0] === "text/plain" && data.files.length === 0
}

interface CellSelection {
  draft: CellEdit | null
  select: (draft: CellEdit | null) => void
}

interface CellEdit {
  before: string
  start: number
  end: number
  value: string
}

const CellSelectionContext = createContext<CellSelection | null>(null)

const TableCell: NonNullable<Exclude<Components["td"], string | undefined>> = ({
  node,
  className,
  children,
  ...attributes
}) => {
  const isHeader = node?.tagName === "th"
  const Cell = isHeader ? "th" : "td"
  const selection = useContext(CellSelectionContext)
  const { content, onChange, focusPreviewEdit } = useContext(MarkdownViewContext)
  const draft = selection?.draft
  const [invalidInput, setInvalidInput] = useState(false)
  const [draggingText, setDraggingText] = useState(false)
  const leadingBom = Number(content.startsWith(bom))
  const textNode = node?.children.length === 1 ? node.children[0] : undefined
  const textPosition = textNode?.type === "text" ? textNode.position : undefined
  const cellPosition = node?.position
  const start = (textPosition?.start.offset ?? -1) + leadingBom
  const end = (textPosition?.end.offset ?? -1) + leadingBom
  const cellStart = (cellPosition?.start.offset ?? -1) + leadingBom
  const cellEnd = (cellPosition?.end.offset ?? -1) + leadingBom
  const rowStart = Math.max(
    leadingBom,
    content.lastIndexOf("\n", cellStart - 1) + 1,
    content.lastIndexOf("\r", cellStart - 1) + 1,
  )
  const raw = content.slice(start, end)
  const eligible =
    selection &&
    textNode?.type === "text" &&
    textPosition?.start.line === textPosition?.end.line &&
    cellStart >= leadingBom &&
    cellStart < start &&
    start < end &&
    end <= cellEnd &&
    cellEnd <= content.length &&
    content[rowStart] === "|" &&
    /^\|[\t ]*$/.test(content.slice(cellStart, start)) &&
    /^[\t ]*\|?$/.test(content.slice(end, cellEnd)) &&
    raw === textNode.value &&
    isPlainCell(raw)
  const editing = selection && draft && start === draft.start && draft.before === content
  const finish = (apply: boolean) => {
    if (!editing) return
    const after = apply
      ? content.slice(0, draft.start) + draft.value + content.slice(draft.end)
      : content
    focusPreviewEdit.current = { offset: draft.start, content: after }
    selection.select(null)
    if (apply) onChange(content, after)
  }
  return (
    <Cell
      {...attributes}
      className={cn(
        "px-4 py-2 text-sm",
        isHeader && "whitespace-nowrap text-left font-semibold",
        className,
      )}
      data-streamdown={isHeader ? "table-header-cell" : "table-cell"}
    >
      {editing ? (
        <form
          className="flex min-w-32 flex-wrap items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault()
            if (isPlainCell(draft.value) && draft.value !== raw) finish(true)
          }}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return
            event.stopPropagation()
            finish(false)
          }}
        >
          <input
            autoFocus
            aria-label={isHeader ? "Table header text" : "Table cell text"}
            className={cn(
              "h-7 w-full rounded-md border border-input bg-background px-2 text-xs",
              draggingText && "ring-1 ring-ring",
            )}
            maxLength={120}
            value={draft.value}
            onChange={(event) => {
              selection.select({ ...draft, value: event.currentTarget.value })
              setInvalidInput(false)
            }}
            onPaste={(event) => {
              event.stopPropagation()
              const clipboard = event.clipboardData
              const pasted = clipboard.getData("text/plain")
              const { selectionStart, selectionEnd } = event.currentTarget
              const value =
                draft.value.slice(0, selectionStart ?? 0) +
                pasted +
                draft.value.slice(selectionEnd ?? draft.value.length)
              if (
                pasted &&
                !clipboard.files.length &&
                !clipboard.types.includes("text/html") &&
                isPlainCell(value)
              )
                return
              event.preventDefault()
              setInvalidInput(true)
            }}
            onDragOver={(event) => {
              event.stopPropagation()
              event.preventDefault()
              const plain = isPlainTextDrop(event.dataTransfer)
              event.dataTransfer.dropEffect = plain ? "copy" : "none"
              setDraggingText(plain)
            }}
            onDragLeave={() => setDraggingText(false)}
            onDrop={(event) => {
              event.stopPropagation()
              event.preventDefault()
              setDraggingText(false)
              const transfer = event.dataTransfer
              const value = isPlainTextDrop(transfer) ? transfer.getData("text/plain") : ""
              if (isPlainCell(value)) {
                event.currentTarget.focus()
                selection.select({ ...draft, value })
                setInvalidInput(false)
              } else {
                setInvalidInput(true)
              }
            }}
          />
          <Button
            type="submit"
            size="sm"
            variant="outline"
            disabled={!isPlainCell(draft.value) || draft.value === raw}
          >
            Apply
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => finish(false)}>
            Cancel
          </Button>
          {draggingText ? (
            <span className="w-full text-xs text-muted-foreground" role="status">
              Drop text to replace this cell
            </span>
          ) : invalidInput || !isPlainCell(draft.value) ? (
            <span className="w-full text-xs text-muted-foreground" role="status">
              Use plain text here. Open Source for Markdown syntax.
            </span>
          ) : null}
        </form>
      ) : eligible && selection.draft === null ? (
        <button
          type="button"
          className="rounded-sm text-left underline decoration-dotted underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring/40"
          aria-label={`Edit table ${isHeader ? "header" : "cell"} ${raw}`}
          ref={(button) => {
            const focus = focusPreviewEdit.current
            if (button && focus?.offset === start && focus.content === content) {
              focusPreviewEdit.current = null
              button.focus()
            }
          }}
          onClick={() => {
            setInvalidInput(false)
            setDraggingText(false)
            selection.select({ before: content, start, end, value: raw })
          }}
        >
          {children}
        </button>
      ) : (
        children
      )}
    </Cell>
  )
}

const Table: NonNullable<Exclude<Components["table"], string | undefined>> = ({
  node,
  children,
  className,
  ...attributes
}) => {
  const { content, editable, onChange, frontmatterEnd, focusPreviewEdit } =
    useContext(MarkdownViewContext)
  const [editCells, setEditCells] = useState(false)
  const [selected, setSelected] = useState<CellEdit | null>(null)
  const restoreCellModeFocus = useRef(false)
  const stale = selected && (!editable || selected.before !== content)
  const cancelStaleEdit = () => {
    restoreCellModeFocus.current = editable
    setSelected(null)
  }
  const leadingBom = Number(content.startsWith(bom))
  const start = (node?.position?.start.offset ?? -1) + leadingBom
  const end = (node?.position?.end.offset ?? -1) + leadingBom
  const firstRow = node?.children.find(
    (child) => child.type === "element" && child.tagName === "thead",
  )
  const header =
    firstRow?.type === "element"
      ? firstRow.children.find((child) => child.type === "element" && child.tagName === "tr")
      : undefined
  const headerCount =
    header?.type === "element"
      ? header.children.filter((child) => child.type === "element" && child.tagName === "th").length
      : 0
  const delimiter =
    start >= leadingBom && start >= frontmatterEnd && end > start
      ? tableDelimiter(content, start, end)
      : null
  const valid = delimiter && delimiter.columns.length === headerCount
  const markers = valid
    ? delimiter.columns.map((column) => (column?.[2] ?? "") + "|" + (column?.[4] ?? ""))
    : []
  const uniform = markers.length > 0 && markers.every((marker) => marker === markers[0])
  const alignment = uniform
    ? Object.entries(alignments).find(([, pair]) => pair.join("|") === markers[0])?.[0]
    : ""
  // Why: Streamdown can retain old cells after a source edit. Refresh the table without moving its controls.
  const tableKey = valid ? `${start}:${content.slice(start, end)}` : undefined

  return (
    <div
      className="my-4 flex flex-col gap-2 rounded-lg border border-border bg-sidebar p-2"
      data-streamdown="table-wrapper"
    >
      {valid && editable && (
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            ref={(button) => {
              if (button && restoreCellModeFocus.current) {
                restoreCellModeFocus.current = false
                button.focus()
              }
            }}
            aria-pressed={editCells}
            disabled={selected !== null}
            onClick={() => {
              setEditCells(!editCells)
              setSelected(null)
            }}
          >
            Edit plain cells
          </Button>
          <select
            className="h-7 max-w-full rounded-md border border-input bg-background px-2 text-xs focus-visible:ring-2 focus-visible:ring-ring/40"
            aria-label="Align all table columns"
            disabled={selected !== null}
            value={alignment}
            ref={(select) => {
              const focus = focusPreviewEdit.current
              if (select && focus?.offset === start && focus.content === content) {
                focusPreviewEdit.current = null
                select.focus()
              }
            }}
            onChange={(event) => {
              const next = event.currentTarget.value
              if (!Object.hasOwn(alignments, next) || next === alignment) return
              const [left, right] = alignments[next as keyof typeof alignments]
              const row = delimiter.cells.map((cell, index) =>
                index < delimiter.first || index >= delimiter.last
                  ? cell
                  : cell.replace(
                      alignmentCell,
                      (_, lead, _left, dashes, _right, trail) =>
                        lead + left + dashes + right + trail,
                    ),
              )
              const after =
                content.slice(0, delimiter.fromDelimiter) +
                row.join("|") +
                content.slice(delimiter.toDelimiter)
              if (event.currentTarget.matches(":focus"))
                focusPreviewEdit.current = { offset: start, content: after }
              onChange(content, after)
            }}
          >
            <option value="" disabled>
              Mixed column alignment
            </option>
            <option value="default">Default alignment</option>
            <option value="left">Align columns left</option>
            <option value="center">Center columns</option>
            <option value="right">Align columns right</option>
          </select>
        </div>
      )}
      {stale && (
        <div
          className="flex flex-wrap items-center gap-2 px-2"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return
            event.stopPropagation()
            cancelStaleEdit()
          }}
        >
          <p className="w-full text-xs text-muted-foreground" role="status">
            This cell edit is out of date. Copy the text or cancel and reopen the cell.
          </p>
          <input
            autoFocus
            readOnly
            aria-label="Pending table cell text"
            className="h-7 min-w-32 flex-1 rounded-md border border-input bg-background px-2 text-xs"
            value={selected.value}
          />
          <Button type="button" size="sm" variant="ghost" onClick={cancelStaleEdit}>
            Cancel edit
          </Button>
        </div>
      )}
      <div className="overflow-auto rounded-md border border-border">
        <table
          key={tableKey}
          {...attributes}
          className={cn("w-full border-collapse border border-border", className)}
          data-streamdown="table"
        >
          <CellSelectionContext.Provider
            value={
              valid && editable && editCells && !stale
                ? { draft: selected, select: setSelected }
                : null
            }
          >
            {children}
          </CellSelectionContext.Provider>
        </table>
      </div>
    </div>
  )
}

function ParagraphLink({
  raw,
  offset,
  restoreFocus,
}: {
  raw: string
  offset: number
  restoreFocus: (pickerFocus: Element | null, button: HTMLButtonElement | null) => void
}) {
  const { content, linkRoot, linkKey, getFileLink, onChange } = useContext(MarkdownViewContext)
  const [open, setOpen] = useState<boolean | null>(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const snapshot = useRef(content)
  const trigger = useRef<HTMLButtonElement>(null)
  const current = useRef({ content, linkKey })
  current.current = { content, linkKey }
  if (!linkRoot || !getFileLink) return null
  return (
    <>
      {" "}
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={pending}
        ref={trigger}
        aria-label={`Link file after ${raw}`}
        onClick={() => {
          snapshot.current = content
          setError("")
          setOpen(true)
        }}
      >
        Add link here
      </Button>
      {open !== null && (
        <FileSearchDialog
          open={open === true}
          onOpenChange={setOpen}
          projectPath={linkRoot}
          linkMode
          onSelectFile={(path) => {
            const before = snapshot.current
            const pickerFocus = document.activeElement
            const button = trigger.current
            setPending(true)
            void getFileLink(path)
              .then((link) => {
                if (!trigger.current) return
                if (current.current.content !== before || current.current.linkKey !== linkKey) {
                  setError("The paragraph changed. Open the picker again.")
                  return
                }
                if (
                  onChange(
                    before,
                    before.slice(0, offset) + " " + link + before.slice(offset),
                    true,
                  )
                ) {
                  restoreFocus(pickerFocus, button)
                } else {
                  setError("The draft changed. Open the picker again.")
                }
              })
              .catch(() => {
                if (trigger.current)
                  setError("This file is unavailable. Select another workspace file.")
              })
              .finally(() => {
                if (trigger.current) {
                  setPending(false)
                  restoreFocus(pickerFocus, button)
                }
              })
          }}
        />
      )}
      {error && (
        <span role="status" className="block text-xs text-muted-foreground">
          {error}
        </span>
      )}
    </>
  )
}

const Paragraph: NonNullable<Exclude<Components["p"], string | undefined>> = ({
  node,
  children,
  className,
  ...attributes
}) => {
  const { content, linkKey, frontmatterEnd } = useContext(MarkdownViewContext)
  const paragraph = useRef<HTMLParagraphElement>(null)
  const activeLinkKey = useRef(linkKey)
  activeLinkKey.current = linkKey
  const restoreFocus = (pickerFocus: Element | null, button: HTMLButtonElement | null) => {
    const anchor = paragraph.current
    requestAnimationFrame(() => {
      if (activeLinkKey.current !== linkKey || paragraph.current !== anchor) return
      const focused = document.activeElement
      if (focused === document.body || focused === pickerFocus || focused === button)
        anchor?.focus()
    })
  }
  const leadingBom = Number(content.startsWith(bom))
  const from = (node?.position?.start.offset ?? -1) + leadingBom
  const to = (node?.position?.end.offset ?? -1) + leadingBom
  const textNode = node?.children.length === 1 ? node.children[0] : undefined
  const raw = content.slice(from, to)
  const eligible =
    linkKey &&
    from >= Math.max(leadingBom, frontmatterEnd) &&
    (from === leadingBom || /[\r\n]/.test(content[from - 1])) &&
    (to === content.length || /[\r\n]/.test(content[to])) &&
    textNode?.type === "text" &&
    textNode.value === raw &&
    /^[\p{L}\p{N}][\p{L}\p{M}\p{N} .,!?’'-]{0,239}$/u.test(raw)
  if (
    textNode?.type === "element" &&
    (textNode.tagName === "img" ||
      (textNode.tagName === "code" && "dataBlock" in textNode.properties))
  )
    return <>{children}</>
  return (
    <p {...attributes} ref={paragraph} tabIndex={linkKey ? -1 : undefined} className={className}>
      {children}
      {eligible && (
        <ParagraphLink key={linkKey} raw={raw} offset={to} restoreFocus={restoreFocus} />
      )}
    </p>
  )
}

const components: Components = {
  p: Paragraph,
  table: Table,
  th: TableCell,
  td: TableCell,
  h1: Heading,
  h2: Heading,
  h3: Heading,
  h4: Heading,
  h5: Heading,
  h6: Heading,
  a: ({ children }) => <span className="underline">{children}</span>,
  img: ({ alt }) => <span className="text-muted-foreground">[Image{alt ? ` · ${alt}` : ""}]</span>,
  code: ({ children, className }) => <code className={className}>{children}</code>,
  pre: ({ children }) => <pre className="overflow-auto rounded-md bg-muted p-3">{children}</pre>,
  input: () => null,
  li: TaskItem,
  // Why: Streamdown memoizes these parents by line and column, which can retain stale child offsets.
  ol: ({ node: _node, className, ...attributes }) => (
    <ol
      {...attributes}
      className={cn("list-inside list-decimal whitespace-normal [li_&]:pl-6", className)}
      data-streamdown="ordered-list"
    />
  ),
  ul: ({ node: _node, className, ...attributes }) => (
    <ul
      {...attributes}
      className={cn("list-inside list-disc whitespace-normal [li_&]:pl-6", className)}
      data-streamdown="unordered-list"
    />
  ),
  blockquote: ({ node: _node, className, ...attributes }) => (
    <blockquote
      {...attributes}
      className={cn(
        "my-4 border-muted-foreground/30 border-l-4 pl-4 text-muted-foreground italic",
        className,
      )}
      data-streamdown="blockquote"
    />
  ),
}

export function MarkdownViewer(props: MarkdownViewerProps) {
  const [linkModeKey, setLinkModeKey] = useState<string | null>(null)
  if (linkModeKey !== null && linkModeKey !== props.linkKey) setLinkModeKey(null)
  const linkMode = !!props.linkKey && linkModeKey === props.linkKey
  const focusPreviewEdit = useRef<{ offset: number; content: string } | null>(null)
  return (
    <section className="h-full overflow-auto px-4 py-3" aria-label="Rendered Markdown">
      {props.content.length > previewLimit ? (
        <p className="text-sm text-muted-foreground">
          This document is too large to render. Open Source to read or edit it.
        </p>
      ) : (
        <MarkdownViewContext.Provider
          value={{
            ...props,
            headingEditKey: props.linkKey,
            linkKey: linkMode ? props.linkKey : undefined,
            frontmatterEnd: frontmatterEnd(props.content),
            focusPreviewEdit,
          }}
        >
          {props.linkKey && (
            <div className="mb-2 flex justify-end">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="min-h-8"
                aria-pressed={linkMode}
                onClick={() => setLinkModeKey(linkMode ? null : (props.linkKey ?? null))}
              >
                Link file
              </Button>
            </div>
          )}
          <Streamdown
            mode="static"
            className="space-y-3 break-words text-sm"
            controls={false}
            skipHtml
            normalizeHtmlIndentation={false}
            parseIncompleteMarkdown={false}
            rehypePlugins={previewRehype}
            components={components}
          >
            {props.content}
          </Streamdown>
        </MarkdownViewContext.Provider>
      )}
    </section>
  )
}
