import { useEffect, useRef, useState } from "react"

/**
 * VS Code style overflow detection hook
 *
 * Detects when an element's content overflows its container using ResizeObserver.
 * This approach avoids layout thrashing by:
 * - Using ResizeObserver instead of window resize events
 * - Batching measurements with requestAnimationFrame
 * - Proper cleanup through dispose pattern
 *
 * @param contentRef - Ref to the element to observe
 * @param deps - Additional dependencies that should trigger a re-measurement
 * @returns boolean indicating if the element has overflow
 *
 * @example
 * ```tsx
 * const contentRef = useRef<HTMLDivElement>(null)
 * const hasOverflow = useOverflowDetection(contentRef, [textContent])
 *
 * return (
 *   <div ref={contentRef} className="max-h-[100px] overflow-hidden">
 *     {textContent}
 *   </div>
 *   {hasOverflow && <div className="gradient-overlay" />}
 * )
 * ```
 */
export function useOverflowDetection(
  contentRef: React.RefObject<HTMLElement | null>,
  deps: unknown[] = [],
): boolean {
  const [hasOverflow, setHasOverflow] = useState(false)
  const rafIdRef = useRef<number>(0)

  useEffect(() => {
    const element = contentRef.current
    if (!element) return

    let disposed = false

    const measureOverflow = () => {
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current)
      }

      rafIdRef.current = requestAnimationFrame(() => {
        if (disposed || !contentRef.current) return

        const el = contentRef.current
        const overflows = el.scrollHeight > el.clientHeight
        setHasOverflow(overflows)
      })
    }

    measureOverflow()

    const observer = new ResizeObserver(measureOverflow)
    observer.observe(element)

    return () => {
      disposed = true
      observer.disconnect()
      if (rafIdRef.current) {
        cancelAnimationFrame(rafIdRef.current)
      }
    }
  }, deps)

  return hasOverflow
}
