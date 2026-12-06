"use client"

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  type ReactNode,
} from "react"

export type TextSelectionSource =
  | { type: "assistant-message" | "user-message"; messageId: string; subChatId?: string }
  | { type: "diff"; filePath: string; lineNumber?: number; lineType?: "old" | "new" }
  | { type: "tool-edit"; filePath: string; isWrite: boolean }
  | { type: "plan"; planPath: string }
  | { type: "file-viewer"; filePath: string }

export type InlineChatChip = {
  element: HTMLElement
  text: string
  kind: "snippet" | "path" | "location"
}

export function readInlineChatChip(element: Element | null): InlineChatChip | undefined {
  const chip = element?.closest<HTMLElement>("[data-chat-chip]")
  const text = chip?.dataset.chatChip
  if (!chip || !text) return
  const path = chip.dataset.chatPath
  return {
    element: chip,
    text,
    kind: path === "location" ? "location" : path == null ? "snippet" : "path",
  }
}

export function readChatSelectionSource(element: Element | null, end?: Node) {
  const selector = "[data-assistant-message-id], [data-user-message-id]"
  const message = element?.closest<HTMLElement>(selector)
  if (!message) return
  const area = message.closest<HTMLElement>("[data-side-question-chat]")
  if (end && !message.contains(end)) {
    const endElement = end instanceof Element ? end : end.parentElement
    if (!area || endElement?.closest(selector)?.closest("[data-side-question-chat]") !== area)
      return
  }
  const userMessageId = message.dataset.userMessageId
  const messageId = userMessageId ?? message.dataset.assistantMessageId
  if (!messageId) return
  return {
    type: userMessageId ? ("user-message" as const) : ("assistant-message" as const),
    messageId,
    subChatId: area?.dataset.sideQuestionChat,
  }
}

export interface TextSelectionState {
  selectedText: string | null
  source: TextSelectionSource | null
  selectionRect: DOMRect | null
  chip?: InlineChatChip
}

interface TextSelectionContextValue extends TextSelectionState {
  clearSelection: () => void
  selectedMessageId: string | null
}

const TextSelectionContext = createContext<TextSelectionContextValue | null>(null)

export function useTextSelection(): TextSelectionContextValue {
  const ctx = useContext(TextSelectionContext)
  if (!ctx) {
    throw new Error("useTextSelection must be used within TextSelectionProvider")
  }
  return ctx
}

interface TextSelectionProviderProps {
  children: ReactNode
}

function getDiffShadowRoots(): ShadowRoot[] {
  const roots: ShadowRoot[] = []
  document.querySelectorAll("diffs-container").forEach((el) => {
    const sr = (el as HTMLElement).shadowRoot
    if (sr) roots.push(sr)
  })
  return roots
}

function toLiveRange(staticRange: StaticRange): Range | null {
  try {
    const range = document.createRange()
    range.setStart(staticRange.startContainer, staticRange.startOffset)
    range.setEnd(staticRange.endContainer, staticRange.endOffset)
    return range
  } catch {
    return null
  }
}

function getSelectionRange(
  selection: Selection,
): { range: Range; element: Element | null; text: string } | null {
  const composedSelection = selection as Selection & {
    getComposedRanges?: (options?: { shadowRoots?: ShadowRoot[] }) => StaticRange[]
  }
  if (typeof composedSelection.getComposedRanges === "function") {
    const shadowRoots = getDiffShadowRoots()
    try {
      const ranges = composedSelection.getComposedRanges({ shadowRoots })
      if (ranges.length > 0) {
        const staticRange = ranges[0]!
        if (
          staticRange.startContainer === staticRange.endContainer &&
          staticRange.startOffset === staticRange.endOffset
        ) {
          return null
        }
        const liveRange = toLiveRange(staticRange)
        if (!liveRange) return null

        const container = staticRange.startContainer
        const element =
          container.nodeType === Node.TEXT_NODE ? container.parentElement : (container as Element)
        const text =
          element?.getRootNode() instanceof ShadowRoot ? liveRange.toString() : selection.toString()
        return { range: liveRange, element, text }
      }
    } catch {}
  }

  if (selection.rangeCount === 0 || selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  const container = range.startContainer
  const element =
    container.nodeType === Node.TEXT_NODE ? container.parentElement : (container as Element)
  const text = selection.toString()
  return { range, element, text }
}

// @pierre/diffs uses data-line and data-line-type attributes on line rows
function extractDiffLineInfo(element: Element): { lineNumber?: number; lineType?: "old" | "new" } {
  const lineRow = element.closest?.("[data-line]") as HTMLElement | null
  if (!lineRow) return {}

  const lineNum = lineRow.getAttribute("data-line")
  const lineType = lineRow.getAttribute("data-line-type")

  let lineNumber: number | undefined
  let type: "old" | "new" | undefined

  if (lineNum) {
    lineNumber = parseInt(lineNum, 10)
  }

  if (lineType) {
    if (lineType === "change-deletion") {
      type = "old"
    } else if (lineType === "change-addition") {
      type = "new"
    } else {
      type = "new"
    }
  }

  return { lineNumber, lineType: type }
}

export function TextSelectionProvider({ children }: TextSelectionProviderProps) {
  const [state, setState] = useState<TextSelectionState>({
    selectedText: null,
    source: null,
    selectionRect: null,
  })

  const clearSelection = useCallback(() => {
    window.getSelection()?.removeAllRanges()
    setState({
      selectedText: null,
      source: null,
      selectionRect: null,
    })
  }, [])

  useEffect(() => {
    let rafId: number | null = null

    const handleSelectionChange = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId)
      }

      rafId = requestAnimationFrame(() => {
        rafId = null

        const selection = window.getSelection()
        if (!selection) {
          setState({ selectedText: null, source: null, selectionRect: null })
          return
        }

        const result = getSelectionRange(selection)
        if (!result) {
          setState({ selectedText: null, source: null, selectionRect: null })
          return
        }

        const { range, element, text: rawText } = result
        const text = rawText.trim()
        if (!text) {
          setState({ selectedText: null, source: null, selectionRect: null })
          return
        }

        let source: TextSelectionSource | null = null

        if (element) {
          const fileViewerElement = element.closest?.(
            "[data-file-viewer-path]",
          ) as HTMLElement | null

          const planElement = element.closest?.("[data-plan-path]") as HTMLElement | null

          const toolEditElement = element.closest?.(
            '[data-part-type="tool-Edit"], [data-part-type="tool-Write"]',
          ) as HTMLElement | null

          const diffCard = (() => {
            let node: Node | null = element
            while (node) {
              if (node instanceof HTMLElement) {
                const card = node.closest("[data-diff-file-path]")
                if (card) return card as HTMLElement
              }
              const root = node.getRootNode()
              if (root instanceof ShadowRoot) {
                node = root.host
                continue
              }
              break
            }
            return null
          })()

          if (fileViewerElement) {
            const filePath = fileViewerElement.getAttribute("data-file-viewer-path") || "unknown"
            source = { type: "file-viewer", filePath }
          }

          if (!source && planElement) {
            const planPath = planElement.getAttribute("data-plan-path") || "unknown"
            source = { type: "plan", planPath }
          }

          if (!source && toolEditElement) {
            const partType = toolEditElement.getAttribute("data-part-type")
            const isWrite = partType === "tool-Write"
            const filePath = toolEditElement.getAttribute("data-tool-file-path") || "unknown"
            source = { type: "tool-edit", filePath, isWrite }
          }

          if (!source && diffCard) {
            const filePath = diffCard.getAttribute("data-diff-file-path")
            if (filePath) {
              const lineInfo = extractDiffLineInfo(element)
              source = {
                type: "diff",
                filePath,
                lineNumber: lineInfo.lineNumber,
                lineType: lineInfo.lineType,
              }
            }
          }

          source ??= readChatSelectionSource(element, range.endContainer) ?? null
        }

        if (!source) {
          setState({
            selectedText: null,
            source: null,
            selectionRect: null,
          })
          return
        }

        const rect = range.getBoundingClientRect()
        const chip =
          source.type === "assistant-message" || source.type === "user-message"
            ? readInlineChatChip(element)
            : undefined

        const containedChip = chip?.element.contains(range.endContainer) ? chip : undefined
        setState({
          selectedText: containedChip ? rawText : text,
          source,
          selectionRect: rect,
          chip: containedChip,
        })
      })
    }

    document.addEventListener("selectionchange", handleSelectionChange)

    const handleMonacoSelection = (e: Event) => {
      const detail = (e as CustomEvent).detail as {
        text: string | null
        source: TextSelectionSource | null
        rect: DOMRect | null
      }
      if (!detail.text) {
        setState({ selectedText: null, source: null, selectionRect: null })
      } else {
        setState({
          selectedText: detail.text,
          source: detail.source,
          selectionRect: detail.rect,
        })
      }
    }

    window.addEventListener("monaco-selection-change", handleMonacoSelection)

    return () => {
      document.removeEventListener("selectionchange", handleSelectionChange)
      window.removeEventListener("monaco-selection-change", handleMonacoSelection)
      if (rafId !== null) {
        cancelAnimationFrame(rafId)
      }
    }
  }, [])

  const selectedMessageId =
    state.source?.type === "assistant-message" ? state.source.messageId : null

  const contextValue = useMemo<TextSelectionContextValue>(
    () => ({
      ...state,
      clearSelection,
      selectedMessageId,
    }),
    [state, clearSelection, selectedMessageId],
  )

  return (
    <TextSelectionContext.Provider value={contextValue}>{children}</TextSelectionContext.Provider>
  )
}
