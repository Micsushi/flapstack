"use client"

import { useEffect, useLayoutEffect, useCallback, useState, useRef } from "react"
import { createPortal } from "react-dom"
import {
  readChatSelectionSource,
  readInlineChatChip,
  useTextSelection,
  type InlineChatChip,
  type TextSelectionSource,
} from "../context/text-selection-context"
import { useSideQuestionControls } from "../main/side-question-panel"
import { sideQuestionQuoteLimit } from "../../../../shared/side-questions"
import { toast } from "sonner"

interface TextSelectionPopoverProps {
  onAddToContext: (text: string, source: TextSelectionSource) => void
  onQuickComment?: (text: string, source: TextSelectionSource, rect: DOMRect) => void
  onFocusInput?: () => void
}

const copyChipLabel: Record<InlineChatChip["kind"], string> = {
  snippet: "Copy snippet",
  path: "Copy path",
  location: "Copy file location",
}

export function TextSelectionPopover({
  onAddToContext,
  onQuickComment,
  onFocusInput,
}: TextSelectionPopoverProps) {
  const selection = useTextSelection()
  const { clearSelection } = selection
  const controls = useSideQuestionControls()
  const [activatedChip, setActivatedChip] = useState<{
    selectedText: string
    source: TextSelectionSource
    selectionRect: DOMRect
    chip: InlineChatChip
  } | null>(null)
  const { selectedText, source, selectionRect, chip } = selection.selectedText
    ? selection
    : (activatedChip ?? selection)
  const [isVisible, setIsVisible] = useState(false)
  const [isMouseDown, setIsMouseDown] = useState(false)
  const popoverRef = useRef<HTMLDivElement>(null)
  const focusMenu = useRef(false)
  const isChatMessage = source?.type === "assistant-message" || source?.type === "user-message"
  const askInSideChat =
    isChatMessage && controls?.subChatId === source.subChatId ? controls?.openWithQuote : undefined
  const quoteTooLong = !!askInSideChat && (selectedText?.length ?? 0) > sideQuestionQuoteLimit

  const dismiss = useCallback(() => {
    setActivatedChip(null)
    clearSelection()
    setIsVisible(false)
  }, [clearSelection])

  const handleAddToContext = useCallback(() => {
    if (selectedText && source) {
      onAddToContext(selectedText, source)
      dismiss()
      // Focus the chat input after adding to context
      requestAnimationFrame(() => {
        onFocusInput?.()
      })
    }
  }, [selectedText, source, onAddToContext, dismiss, onFocusInput])

  const handleQuickComment = useCallback(() => {
    if (selectedText && source && selectionRect && onQuickComment) {
      onQuickComment(selectedText, source, selectionRect)
      setIsVisible(false)
      // Don't clear selection - QuickCommentInput will handle it after submit
    }
  }, [selectedText, source, selectionRect, onQuickComment])

  // Track mouse down/up to know when selection is complete
  useEffect(() => {
    const handleMouseDown = (e: MouseEvent) => {
      // Ignore clicks on the popover itself
      if (popoverRef.current?.contains(e.target as Node)) {
        return
      }
      setActivatedChip(null)
      setIsMouseDown(true)
      setIsVisible(false) // Hide while selecting
    }

    const handleMouseUp = (e: MouseEvent) => {
      // Ignore clicks on the popover itself
      if (popoverRef.current?.contains(e.target as Node)) {
        return
      }
      setIsMouseDown(false)
    }

    document.addEventListener("mousedown", handleMouseDown)
    document.addEventListener("mouseup", handleMouseUp)

    return () => {
      document.removeEventListener("mousedown", handleMouseDown)
      document.removeEventListener("mouseup", handleMouseUp)
    }
  }, [])

  useEffect(() => {
    const activate = (event: MouseEvent | KeyboardEvent) => {
      const keyboard = event instanceof KeyboardEvent
      if (
        keyboard
          ? event.key !== "Enter" && event.key !== " "
          : event.button !== 0 || event.detail > 1
      )
        return
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
      const target = event.target instanceof Element ? event.target : null
      const chip = readInlineChatChip(target)
      const source = readChatSelectionSource(target)
      if (!chip || !source || !source.subChatId || source.subChatId !== controls?.subChatId) return
      if (window.getSelection()?.toString().trim()) {
        event.preventDefault()
        event.stopPropagation()
        if (keyboard) {
          popoverRef.current?.querySelector("button")?.focus()
        }
        return
      }
      event.preventDefault()
      event.stopPropagation()
      clearSelection()
      focusMenu.current = keyboard
      setActivatedChip({
        selectedText: chip.text,
        source,
        selectionRect: chip.element.getBoundingClientRect(),
        chip,
      })
    }
    document.addEventListener("click", activate, true)
    document.addEventListener("keydown", activate)
    return () => {
      document.removeEventListener("click", activate, true)
      document.removeEventListener("keydown", activate)
    }
  }, [clearSelection, controls?.subChatId])

  // Show popover only when mouse is up and we have a valid selection
  useEffect(() => {
    if (!isMouseDown && selectedText && source && selectionRect) {
      setIsVisible(true)
    } else if (!selectedText || !source || !selectionRect) {
      setIsVisible(false)
    }
  }, [isMouseDown, selectedText, source, selectionRect])

  useLayoutEffect(() => {
    const menu = popoverRef.current
    if (!menu || !selectionRect) return
    const place = () => {
      const { offsetWidth: width, offsetHeight: height } = menu
      const center = selectionRect.left + selectionRect.width / 2
      const below = selectionRect.bottom + 6
      const above = selectionRect.top - height - 6
      menu.style.left = `${Math.max(8, Math.min(center - width / 2, innerWidth - width - 8))}px`
      menu.style.top = `${Math.max(8, Math.min(above >= 8 ? above : below, innerHeight - height - 8))}px`
    }
    place()
    if (focusMenu.current) {
      focusMenu.current = false
      menu.querySelector("button")?.focus()
    }
    window.addEventListener("resize", place)
    return () => window.removeEventListener("resize", place)
  }, [isVisible, selectionRect, askInSideChat, quoteTooLong, chip])

  // File selections use their own menu. A chat quote belongs to its own workspace.
  if (
    !isVisible ||
    !selectedText ||
    !source ||
    !selectionRect ||
    source.type === "file-viewer" ||
    (isChatMessage && source.subChatId && !askInSideChat)
  )
    return null

  const buttonClass =
    "rounded px-2 py-1.5 text-xs font-medium text-popover-foreground hover:bg-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"

  const popoverContent = (
    <div
      ref={popoverRef}
      role="group"
      aria-label="Selected text actions"
      className="fixed z-[100000] w-max max-w-[calc(100vw-1rem)] rounded-md border border-border bg-popover p-0.5 shadow-lg"
      onMouseDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation()
          dismiss()
          chip?.element.focus()
        }
      }}
    >
      <div className="flex flex-wrap items-center gap-0.5">
        <button type="button" onClick={handleAddToContext} className={buttonClass}>
          {isChatMessage ? "Add to chat" : "Add to context"}
        </button>
        {askInSideChat && (
          <button
            type="button"
            className={buttonClass}
            disabled={quoteTooLong}
            onClick={() => {
              askInSideChat(selectedText, chip?.element)
              dismiss()
            }}
          >
            Ask in side chat
          </button>
        )}
        {chip && (
          <button
            type="button"
            className={buttonClass}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(chip.text)
                toast.success("Copied")
              } catch {
                toast.error("Could not copy to the clipboard.")
              }
            }}
          >
            {copyChipLabel[chip.kind]}
          </button>
        )}
        {/* Quick comment button shows for diff and tool-edit selections */}
        {onQuickComment && (source.type === "diff" || source.type === "tool-edit") && (
          <>
            <div className="w-px h-3 bg-border" />
            <button type="button" onClick={handleQuickComment} className={buttonClass}>
              Reply
            </button>
          </>
        )}
      </div>
      {quoteTooLong && (
        <p className="px-2 pb-1 text-xs text-muted-foreground">
          Select a shorter quote to ask in side chat.
        </p>
      )}
    </div>
  )

  return createPortal(popoverContent, document.body)
}
