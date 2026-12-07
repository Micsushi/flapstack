export type {
  ShortcutActionId,
  ShortcutCategory,
  ShortcutAction,
  CustomHotkeysConfig,
} from "./types"

export {
  ALL_SHORTCUT_ACTIONS,
  getShortcutsByCategory,
  hotkeyStringToKeys,
  getResolvedHotkey,
  detectConflicts,
  keyToDisplay,
  CATEGORY_LABELS,
  getShortcutPlatform,
  parseHotkeysConfig,
  buildShortcutState,
  mutateShortcutConfig,
} from "./shortcut-registry"

export {
  useResolvedHotkeyDisplay,
  useResolvedHotkeyDisplayWithAlt,
} from "./use-resolved-hotkey-display"
