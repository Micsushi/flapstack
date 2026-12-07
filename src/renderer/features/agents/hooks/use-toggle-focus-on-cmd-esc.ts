import { useEffect, type RefObject } from "react"

export function useToggleFocusOnCmdEsc(
  editorRef: RefObject<{ focus: () => void; blur: () => void } | null>,
  enabled = true,
) {
  useEffect(() => {
    if (!enabled) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey) {
        return
      }

      e.preventDefault()
      e.stopPropagation()

      const editor = editorRef.current
      if (!editor) return

      const activeElement = document.activeElement
      const isInputFocused =
        activeElement instanceof HTMLInputElement ||
        activeElement instanceof HTMLTextAreaElement ||
        activeElement?.getAttribute("contenteditable") === "true" ||
        (activeElement?.hasAttribute("contenteditable") &&
          activeElement.getAttribute("contenteditable") !== "false")

      if (isInputFocused) {
        editor.blur()
      } else {
        editor.focus()
      }
    }

    window.addEventListener("keydown", handleKeyDown, { capture: true })
    return () => window.removeEventListener("keydown", handleKeyDown, { capture: true })
  }, [editorRef, enabled])
}
