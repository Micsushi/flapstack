import { toast } from "sonner"

export const LARGE_PASTE_THRESHOLD = 5_000

const MAX_PASTE_LENGTH = 10_000

const VERY_LARGE_THRESHOLD = 1_000_000

export type AddPastedTextFn = (text: string) => Promise<void>

/**
 * Insert text at the current cursor position in a contentEditable element.
 * Truncates large text to prevent browser freeze.
 * Also accounts for existing content to prevent total size from exceeding limit.
 * Uses execCommand to preserve browser's undo history.
 *
 * @param text - The text to insert
 * @param editableElement - The contentEditable element (used for size calculation)
 */
export function insertTextAtCursor(text: string, editableElement: Element): void {
  const existingLength = editableElement?.textContent?.length || 0
  const availableSpace = Math.max(0, MAX_PASTE_LENGTH - existingLength)

  let textToInsert = text
  const effectiveLimit = Math.min(text.length, availableSpace)

  if (text.length > effectiveLimit) {
    textToInsert = text.slice(0, effectiveLimit)
    const originalKB = Math.round(text.length / 1024)

    if (availableSpace === 0) {
      toast.warning("Cannot paste: input is full", {
        description: "Please clear some text or attach content as a file instead.",
      })
      return
    } else if (text.length > VERY_LARGE_THRESHOLD) {
      const originalMB = (text.length / 1_000_000).toFixed(1)
      toast.warning(`Text truncated`, {
        description: `Original text was ${originalMB}MB. Please attach as a file instead.`,
      })
    } else {
      const truncatedKB = Math.round(effectiveLimit / 1024)
      toast.warning(`Text truncated to ${truncatedKB}KB`, {
        description: `Original text was ${originalKB}KB. Consider attaching as a file instead.`,
      })
    }
  }

  document.execCommand("insertText", false, textToInsert)
}

/**
 * Handle paste event for contentEditable elements.
 * Extracts images and passes them to handleAddAttachments.
 * For large text (>LARGE_PASTE_THRESHOLD), saves as a file attachment.
 * For smaller text, pastes as plain text only (prevents HTML).
 *
 * @param e - The clipboard event
 * @param handleAddAttachments - Callback to handle image attachments
 * @param addPastedText - Optional callback to save large text as a file
 */
export function handlePasteEvent(
  e: React.ClipboardEvent,
  handleAddAttachments: (files: File[]) => void,
  addPastedText?: AddPastedTextFn,
): void {
  const files = Array.from(e.clipboardData.items)
    .filter((item) => item.type.startsWith("image/"))
    .map((item) => item.getAsFile())
    .filter(Boolean) as File[]

  if (files.length > 0) {
    e.preventDefault()
    handleAddAttachments(files)
  } else {
    const text = e.clipboardData.getData("text/plain")
    if (text) {
      e.preventDefault()

      if (text.length > LARGE_PASTE_THRESHOLD && addPastedText) {
        addPastedText(text).catch(() => toast.error("Could not paste this content."))
        return
      }

      const target = e.currentTarget as HTMLElement
      const editableElement = target.closest('[contenteditable="true"]') || target
      insertTextAtCursor(text, editableElement)
    }
  }
}
