"use client"

import { useEffect, useState } from "react"

function readVisibility(): boolean {
  if (typeof document === "undefined") return true
  return document.visibilityState === "visible"
}

export function useDocumentVisible(): boolean {
  const [visible, setVisible] = useState(readVisibility)

  useEffect(() => {
    if (typeof document === "undefined") return

    const onVisibilityChange = () => setVisible(readVisibility())

    onVisibilityChange()
    document.addEventListener("visibilitychange", onVisibilityChange)
    return () => document.removeEventListener("visibilitychange", onVisibilityChange)
  }, [])

  return visible
}
