import { useAtomValue } from "jotai"
import { customHotkeysAtom } from "../atoms"
import {
  getResolvedHotkey,
  hotkeyToDisplay,
  getShortcutAction,
  keysToHotkeyString,
  migrateHotkeysConfig,
} from "./shortcut-registry"
import type { ShortcutActionId } from "./types"

export function useResolvedHotkeyDisplay(actionId: ShortcutActionId): string | null {
  const config = useAtomValue(customHotkeysAtom)
  const safeConfig = migrateHotkeysConfig(config)
  const hotkey = getResolvedHotkey(actionId, safeConfig)
  if (!hotkey) return null
  return hotkeyToDisplay(hotkey)
}

export function useResolvedHotkeyDisplayWithAlt(actionId: ShortcutActionId): {
  primary: string | null
  alt: string | null
} {
  const config = useAtomValue(customHotkeysAtom)
  const safeConfig = migrateHotkeysConfig(config)
  const hotkey = getResolvedHotkey(actionId, safeConfig)
  const action = getShortcutAction(actionId)

  const primary = hotkey ? hotkeyToDisplay(hotkey) : null

  const hasCustomBinding = safeConfig.bindings[actionId] !== undefined
  const alt =
    action?.altKeys && !hasCustomBinding
      ? hotkeyToDisplay(keysToHotkeyString(action.altKeys))
      : null

  return { primary, alt }
}
