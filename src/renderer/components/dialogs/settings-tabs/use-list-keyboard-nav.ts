import { useCallback, useRef } from "react"

export function useListKeyboardNav<T extends string>({
  items,
  selectedItem,
  onSelect,
}: {
  items: T[]
  selectedItem: T | null
  onSelect: (item: T) => void
}) {
  const containerRef = useRef<HTMLDivElement>(null)

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return
      if (items.length === 0) return

      e.preventDefault()

      const currentIndex = selectedItem ? items.indexOf(selectedItem) : -1
      let nextIndex: number

      if (e.key === "ArrowDown") {
        nextIndex = currentIndex < items.length - 1 ? currentIndex + 1 : currentIndex
      } else {
        nextIndex = currentIndex > 0 ? currentIndex - 1 : 0
      }

      if (nextIndex === currentIndex && currentIndex !== -1) return

      const nextItem = items[nextIndex]!
      onSelect(nextItem)

      requestAnimationFrame(() => {
        const el = containerRef.current?.querySelector<HTMLElement>(
          `[data-item-id="${CSS.escape(nextItem)}"]`,
        )
        if (el) {
          el.focus()
          el.scrollIntoView({ block: "nearest" })
        }
      })
    },
    [items, selectedItem, onSelect],
  )

  return { containerRef, onKeyDown }
}
