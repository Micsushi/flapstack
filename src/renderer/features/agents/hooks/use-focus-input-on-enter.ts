import { useEffect, type RefObject } from "react"

/**
 * Hook to focus an input element when Enter key is pressed (without modifiers)
 * and no other input is currently focused.
 *
 * @param editorRef - Ref to the editor/input element that should be focused
 */
export function useFocusInputOnEnter(
  editorRef: RefObject<{ focus: () => void } | null>,
  enabled = true,
) {
  useEffect(() => {
    if (!enabled) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        e.defaultPrevented ||
        e.key !== "Enter" ||
        e.shiftKey ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey
      ) {
        return
      }

      const target = e.target instanceof Element ? e.target : null
      if (!target) return
      const isInsideOverlay = target.closest(
        '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper], [data-state="open"]',
      )
      if (isInsideOverlay) {
        return
      }

      if (
        target.closest(
          'button, a[href], input, textarea, select, summary, [contenteditable="true"], [role="button"], [role="link"], [role="menuitem"], [role="option"], [role="tab"], [role="treeitem"]',
        )
      ) {
        return
      }

      const activeElement = document.activeElement
      const isInputFocused =
        activeElement instanceof HTMLInputElement ||
        activeElement instanceof HTMLTextAreaElement ||
        activeElement?.getAttribute("contenteditable") === "true" ||
        activeElement?.closest('[contenteditable="true"]')

      if (isInputFocused) {
        return
      }

      e.preventDefault()
      editorRef.current?.focus()
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [editorRef, enabled])
}
