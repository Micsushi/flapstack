"use client"

import { useEffect, useRef, useState } from "react"
import { cn } from "../../../lib/utils"

export function TrafficLights({
  isFullscreen = null,
  isDesktop = false,
  className = "",
}: {
  isFullscreen?: boolean | null
  isDesktop?: boolean
  className?: string
}) {
  if (!isDesktop || isFullscreen === true) return null

  return (
    <div
      className={cn("relative", className)}
      style={{
        WebkitAppRegion: "no-drag",
      }}
      data-sidebar-content
    >
      <div className="flex items-center gap-2" data-sidebar-content>
        <div className="w-3 h-3" />
        <div className="w-3 h-3" />
        <div className="w-3 h-3" />
      </div>
    </div>
  )
}

export function TrafficLightSpacer({
  isFullscreen = null,
  isDesktop = false,
  className = "",
}: {
  isFullscreen?: boolean | null
  isDesktop?: boolean
  className?: string
}) {
  const prevFullscreenRef = useRef(isFullscreen)
  const [shouldAnimate, setShouldAnimate] = useState(false)

  useEffect(() => {
    if (
      isFullscreen !== null &&
      prevFullscreenRef.current !== null &&
      prevFullscreenRef.current !== isFullscreen
    ) {
      setShouldAnimate(true)
    }
    prevFullscreenRef.current = isFullscreen
  }, [isFullscreen])

  const shouldShow = isDesktop && isFullscreen !== true

  return (
    <div
      className={cn(
        "w-full shrink-0 overflow-hidden",
        shouldAnimate && "transition-[height] duration-200 ease-out",
        className,
      )}
      style={{ height: shouldShow ? 32 : 0 }}
    />
  )
}

export function NoDrag({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        WebkitAppRegion: "no-drag",
      }}
    >
      {children}
    </div>
  )
}
