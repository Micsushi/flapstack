import { useEffect, useRef, useState } from "react"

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
