"use client"

import { useEffect, useRef, useCallback } from "react"
import { useAtom } from "jotai"
import { atomWithStorage } from "jotai/utils"
import { isDesktopApp } from "../../../lib/utils/platform"

const pendingNotificationsAtom = atomWithStorage<number>("desktop-pending-notifications", 0)

let isWindowFocused = true

function warnBadgeUpdateFailure() {
  console.warn("[DesktopNotifications] Could not update the badge")
}

function warnNotificationFailure() {
  console.warn("[DesktopNotifications] Could not show the notification")
}

function generateBadgeIcon(count: number): string {
  const size = 32
  const canvas = document.createElement("canvas")
  canvas.width = size
  canvas.height = size
  const ctx = canvas.getContext("2d")

  if (!ctx) return ""

  ctx.fillStyle = "#FF4444"
  ctx.beginPath()
  ctx.arc(size / 2, size / 2, size / 2 - 2, 0, Math.PI * 2)
  ctx.fill()

  ctx.strokeStyle = "#FFFFFF"
  ctx.lineWidth = 2
  ctx.stroke()

  ctx.fillStyle = "#FFFFFF"
  ctx.font = "bold 18px Arial"
  ctx.textAlign = "center"
  ctx.textBaseline = "middle"

  const displayText = count > 9 ? "9+" : String(count)
  ctx.fillText(displayText, size / 2, size / 2)

  return canvas.toDataURL("image/png")
}

export function useDesktopNotifications() {
  const [pendingCount, setPendingCount] = useAtom(pendingNotificationsAtom)
  const isInitialized = useRef(false)

  useEffect(() => {
    if (!isDesktopApp() || typeof window === "undefined") return

    isWindowFocused = document.hasFocus()

    const handleFocus = () => {
      isWindowFocused = true
      setPendingCount(0)
      window.desktopApi?.setBadge(null).catch(warnBadgeUpdateFailure)
    }

    const handleBlur = () => {
      isWindowFocused = false
    }

    window.addEventListener("focus", handleFocus)
    window.addEventListener("blur", handleBlur)

    const unsubscribe = window.desktopApi?.onFocusChange?.((focused) => {
      if (focused) {
        handleFocus()
      } else {
        handleBlur()
      }
    })

    isInitialized.current = true

    return () => {
      window.removeEventListener("focus", handleFocus)
      window.removeEventListener("blur", handleBlur)
      unsubscribe?.()
    }
  }, [setPendingCount])

  useEffect(() => {
    if (!isDesktopApp() || typeof window === "undefined") return

    if (pendingCount > 0) {
      window.desktopApi?.setBadge(pendingCount).catch(warnBadgeUpdateFailure)

      if (window.desktopApi?.platform === "win32" && window.desktopApi?.setBadgeIcon) {
        const badgeImage = generateBadgeIcon(pendingCount)
        window.desktopApi.setBadgeIcon(badgeImage).catch(warnBadgeUpdateFailure)
      }
    } else {
      window.desktopApi?.setBadge(null).catch(warnBadgeUpdateFailure)
      if (window.desktopApi?.platform === "win32" && window.desktopApi?.setBadgeIcon) {
        window.desktopApi.setBadgeIcon(null).catch(warnBadgeUpdateFailure)
      }
    }
  }, [pendingCount])

  const notifyAgentComplete = useCallback(
    (agentName: string) => {
      if (!isDesktopApp() || typeof window === "undefined") return

      if (!isWindowFocused) {
        setPendingCount((prev) => prev + 1)

        window.desktopApi
          ?.showNotification({
            title: "Agent finished",
            body: `${agentName} completed the task`,
          })
          .catch(warnNotificationFailure)
      }
    },
    [setPendingCount],
  )

  const isAppFocused = useCallback(() => {
    return isWindowFocused
  }, [])

  return {
    notifyAgentComplete,
    isAppFocused,
    pendingCount,
    clearBadge: () => {
      setPendingCount(0)
      window.desktopApi?.setBadge(null).catch(warnBadgeUpdateFailure)
    },
  }
}

export function showAgentNotification(agentName: string) {
  if (!isDesktopApp() || typeof window === "undefined") return

  if (!document.hasFocus()) {
    window.desktopApi
      ?.showNotification({
        title: "Agent finished",
        body: `${agentName} completed the task`,
      })
      .catch(warnNotificationFailure)
  }
}
