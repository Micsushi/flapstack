import { useCallback, useEffect, useRef, useState } from "react"
import { getShortcutPlatform, keyToDisplay as platformKeyToDisplay } from "./shortcut-registry"

export interface UseHotkeyRecorderOptions {
  onRecord: (hotkey: string) => void
  onCancel: () => void
  isRecording: boolean
}

export interface UseHotkeyRecorderResult {
  currentKeys: string[]
  currentDisplay: string
  recorderRef: React.RefObject<HTMLDivElement | null>
}

const KEY_MAP: Record<string, string> = {
  Meta: "cmd",
  Control: "ctrl",
  Alt: "opt",
  Shift: "shift",
  Escape: "Esc",
  Enter: "Enter",
  Backspace: "Backspace",
  Delete: "Delete",
  Tab: "Tab",
  " ": "Space",
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
}

const DISPLAY_MAP: Record<string, string> = {
  cmd: "⌘",
  ctrl: "⌃",
  opt: "⌥",
  shift: "⇧",
  Esc: "Esc",
  Enter: "↵",
  Backspace: "⌫",
  Delete: "⌦",
  Tab: "Tab",
  Space: "Space",
}

const MODIFIER_ORDER = ["cmd", "ctrl", "opt", "shift"]

function isModifier(key: string): boolean {
  return MODIFIER_ORDER.includes(key)
}

function eventKeyToInternal(e: KeyboardEvent): string {
  const mapped = KEY_MAP[e.key]
  if (mapped) return mapped

  if (e.key.length === 1) {
    return e.key.toUpperCase()
  }

  return e.key
}

function keyToDisplay(key: string): string {
  const platform = getShortcutPlatform()
  if (platform !== "darwin") return platformKeyToDisplay(key, platform)
  return DISPLAY_MAP[key] || key
}

function buildHotkeyString(modifiers: Set<string>, key: string | null): string {
  const parts: string[] = []

  for (const mod of MODIFIER_ORDER) {
    if (modifiers.has(mod)) {
      parts.push(mod)
    }
  }

  if (key) {
    parts.push(key.toLowerCase())
  }

  return parts.join("+")
}

function buildDisplayString(modifiers: Set<string>, key: string | null): string {
  const parts: string[] = []

  for (const mod of MODIFIER_ORDER) {
    if (modifiers.has(mod)) {
      parts.push(keyToDisplay(mod))
    }
  }

  if (key) {
    parts.push(keyToDisplay(key))
  }

  return parts.join(getShortcutPlatform() === "darwin" ? "" : "+")
}

export function useHotkeyRecorder({
  onRecord,
  onCancel,
  isRecording,
}: UseHotkeyRecorderOptions): UseHotkeyRecorderResult {
  const [modifiers, setModifiers] = useState<Set<string>>(new Set())
  const [mainKey, setMainKey] = useState<string | null>(null)
  const recorderRef = useRef<HTMLDivElement>(null)

  const hasRecordedRef = useRef(false)
  const composingRef = useRef(false)

  useEffect(() => {
    if (isRecording) {
      setModifiers(new Set())
      setMainKey(null)
      hasRecordedRef.current = false
      composingRef.current = false
    }
  }, [isRecording])

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (!isRecording) return
      composingRef.current = e.isComposing || e.keyCode === 229
      if (composingRef.current) return

      e.preventDefault()
      e.stopPropagation()

      const key = eventKeyToInternal(e)

      if (key === "Esc") {
        onCancel()
        return
      }

      setModifiers(
        new Set([
          ...(e.metaKey ? ["cmd"] : []),
          ...(e.ctrlKey ? ["ctrl"] : []),
          ...(e.altKey ? ["opt"] : []),
          ...(e.shiftKey ? ["shift"] : []),
        ]),
      )
      if (!isModifier(key)) {
        setMainKey(key)
      }
    },
    [isRecording, onCancel],
  )

  const handleKeyUp = useCallback(
    (e: KeyboardEvent) => {
      if (!isRecording || composingRef.current || e.isComposing || e.keyCode === 229) return
      if (hasRecordedRef.current) return

      const key = eventKeyToInternal(e)

      if (isModifier(key)) {
        if (mainKey) {
          hasRecordedRef.current = true
          const hotkey = buildHotkeyString(modifiers, mainKey)
          onRecord(hotkey)
          return
        }
        setModifiers((prev) => {
          const next = new Set(prev)
          next.delete(key)
          return next
        })
      } else {
        const validSingleKeys = ["?", "/", "Esc", "Enter", "Tab"]
        if (modifiers.size > 0 || validSingleKeys.includes(key)) {
          hasRecordedRef.current = true
          const hotkey = buildHotkeyString(modifiers, key)
          onRecord(hotkey)
        }
      }
    },
    [isRecording, mainKey, modifiers, onRecord],
  )

  useEffect(() => {
    if (!isRecording) return

    window.addEventListener("keydown", handleKeyDown, true)
    window.addEventListener("keyup", handleKeyUp, true)

    return () => {
      window.removeEventListener("keydown", handleKeyDown, true)
      window.removeEventListener("keyup", handleKeyUp, true)
    }
  }, [isRecording, handleKeyDown, handleKeyUp])

  const currentKeys: string[] = [
    ...MODIFIER_ORDER.filter((mod) => modifiers.has(mod)),
    ...(mainKey ? [mainKey] : []),
  ]

  const currentDisplay = buildDisplayString(modifiers, mainKey)

  return {
    currentKeys,
    currentDisplay,
    recorderRef,
  }
}
