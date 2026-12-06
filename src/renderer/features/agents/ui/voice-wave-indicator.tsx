"use client"

import { memo, useEffect, useRef } from "react"
import { cn } from "../../../lib/utils"

interface VoiceWaveIndicatorProps {
  isRecording: boolean
  audioLevel: number
  className?: string
}

export const VoiceWaveIndicator = memo(function VoiceWaveIndicator({
  isRecording,
  audioLevel,
  className,
}: VoiceWaveIndicatorProps) {
  const barsRef = useRef<HTMLDivElement[]>([])

  useEffect(() => {
    if (!isRecording) {
      barsRef.current.forEach((bar) => {
        if (bar) bar.style.height = "15%"
      })
      return
    }

    barsRef.current.forEach((bar, index) => {
      if (!bar) return

      const centerFactor = [0.45, 0.7, 1, 0.7, 0.45][index] ?? 1

      const randomVariation = 0.9 + Math.random() * 0.2

      const baseHeight = 10
      const maxHeight = 100
      const levelHeight = audioLevel * (maxHeight - baseHeight) * centerFactor * randomVariation
      const finalHeight = baseHeight + levelHeight

      bar.style.height = `${finalHeight}%`
    })
  }, [isRecording, audioLevel])

  if (!isRecording) return null

  return (
    <div className={cn("flex items-center justify-center gap-[3px] h-5 px-2", className)}>
      {[0, 1, 2, 3, 4].map((i) => (
        <div
          key={i}
          ref={(el) => {
            if (el) barsRef.current[i] = el
          }}
          className="w-[3px] bg-foreground rounded-full transition-[height] duration-75 ease-out"
          style={{ height: "15%" }}
        />
      ))}
    </div>
  )
})
