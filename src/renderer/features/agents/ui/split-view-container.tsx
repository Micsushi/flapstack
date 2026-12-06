"use client"

import { Fragment, useCallback, useEffect, useRef, useState } from "react"
import { getDefaultRatios } from "../atoms"
import { useAgentSubChatStore } from "../stores/sub-chat-store"
import { resizeSplitPair } from "../../../lib/split-ratios"

const MIN_PANE_WIDTH = 350

interface SplitViewContainerProps {
  panes: Array<{ id: string; content: React.ReactNode }>
  hiddenTabs?: React.ReactNode
}

export function SplitViewContainer({ panes, hiddenTabs }: SplitViewContainerProps) {
  const splitRatios = useAgentSubChatStore((s) => s.splitRatios)
  const setSplitRatios = useAgentSubChatStore((s) => s.setSplitRatios)
  const [localRatios, setLocalRatios] = useState<number[] | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const ratiosRef = useRef(splitRatios)

  const currentRatios = (() => {
    if (localRatios && localRatios.length === panes.length) return localRatios
    if (splitRatios.length === panes.length) return splitRatios
    return getDefaultRatios(panes.length)
  })()
  ratiosRef.current = currentRatios

  useEffect(() => {
    if (splitRatios.length !== panes.length && panes.length >= 2) {
      setSplitRatios(getDefaultRatios(panes.length))
    }
  }, [panes.length, splitRatios.length, setSplitRatios])

  return (
    <div ref={containerRef} className="flex h-full w-full relative">
      {panes.map((pane, i) => (
        <Fragment key={pane.id}>
          <div
            style={{ width: `${currentRatios[i] * 100}%` }}
            className="h-full overflow-hidden relative flex flex-col"
          >
            {pane.content}
          </div>

          {i < panes.length - 1 && (
            <SplitDivider
              index={i}
              containerRef={containerRef}
              ratiosRef={ratiosRef}
              onLocalRatiosChange={setLocalRatios}
              onCommitRatios={setSplitRatios}
            />
          )}
        </Fragment>
      ))}

      {hiddenTabs}
    </div>
  )
}

interface SplitDividerProps {
  index: number
  containerRef: React.RefObject<HTMLDivElement | null>
  ratiosRef: React.RefObject<number[]>
  onLocalRatiosChange: (ratios: number[] | null) => void
  onCommitRatios: (ratios: number[]) => void
}

function SplitDivider({
  index,
  containerRef,
  ratiosRef,
  onLocalRatiosChange,
  onCommitRatios,
}: SplitDividerProps) {
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    return () => {
      if (abortRef.current) {
        abortRef.current.abort()
        abortRef.current = null
      }
    }
  }, [])

  const handlePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()

      const container = containerRef.current
      if (!container) return

      const startX = event.clientX
      const startRatios = [...ratiosRef.current]
      const containerWidth = container.getBoundingClientRect().width
      if (!Number.isFinite(containerWidth) || containerWidth <= 0) return
      const pointerId = event.pointerId
      const target = event.currentTarget

      target.setPointerCapture(pointerId)

      if (abortRef.current) abortRef.current.abort()
      const controller = new AbortController()
      abortRef.current = controller
      const { signal } = controller

      let hasMoved = false
      let finalRatios = startRatios

      const minRatio = MIN_PANE_WIDTH / containerWidth

      const onMove = (e: PointerEvent) => {
        const deltaX = e.clientX - startX
        if (!hasMoved && Math.abs(deltaX) < 3) return
        hasMoved = true

        const deltaRatio = deltaX / containerWidth
        const newRatios = resizeSplitPair(startRatios, index, deltaRatio, minRatio, minRatio)
        if (!newRatios) return
        finalRatios = newRatios
        onLocalRatiosChange(newRatios)
      }

      const finish = () => {
        controller.abort()
        if (target.hasPointerCapture(pointerId)) {
          target.releasePointerCapture(pointerId)
        }
        if (hasMoved) {
          onCommitRatios(finalRatios)
        }
        onLocalRatiosChange(null)
      }

      document.addEventListener("pointermove", onMove, { signal })
      document.addEventListener("pointerup", finish, { once: true, signal })
      document.addEventListener("pointercancel", finish, { once: true, signal })
    },
    [index, containerRef, ratiosRef, onLocalRatiosChange, onCommitRatios],
  )

  return (
    <div className="relative flex-shrink-0 z-10" style={{ width: "1px", touchAction: "none" }}>
      <div className="absolute inset-0 transition-colors duration-100 bg-border" />

      <div
        className="absolute top-0 bottom-0 cursor-col-resize"
        style={{ left: "-4px", width: "9px" }}
        onPointerDown={handlePointerDown}
      />
    </div>
  )
}
