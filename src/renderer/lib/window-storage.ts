import { atomWithStorage, createJSONStorage } from "jotai/utils"
import { getWindowId } from "../contexts/WindowContext"

const migratedKeys = new Set<string>()

function migrateFromNumericWindowId(key: string, targetWindowKey: string): string | null {
  if (!targetWindowKey.startsWith("main:")) return null

  if (migratedKeys.has(targetWindowKey)) return null

  for (let i = 0; i < localStorage.length; i++) {
    const storageKey = localStorage.key(i)
    if (!storageKey) continue

    const match = storageKey.match(/^(\d+):(.+)$/)
    if (match && match[2] === key) {
      const value = localStorage.getItem(storageKey)
      if (value !== null) {
        console.log(`[WindowStorage] Migrated from numeric ID: ${storageKey} to ${targetWindowKey}`)
        migratedKeys.add(targetWindowKey)
        return value
      }
    }
  }

  migratedKeys.add(targetWindowKey)
  return null
}

function createWindowScopedStorage<T>() {
  return createJSONStorage<T>(() => ({
    getItem: (key: string) => {
      const windowKey = `${getWindowId()}:${key}`
      let value = localStorage.getItem(windowKey)

      if (value === null && !migratedKeys.has(windowKey)) {
        const migratedValue = migrateFromNumericWindowId(key, windowKey)
        if (migratedValue !== null) {
          try {
            localStorage.setItem(windowKey, migratedValue)
          } catch (e) {
            console.warn(`[WindowStorage] Failed to save migrated value for ${windowKey}:`, e)
          }
          value = migratedValue
        }

        if (value === null) {
          const legacyValue = localStorage.getItem(key)
          if (legacyValue !== null) {
            try {
              localStorage.setItem(windowKey, legacyValue)
              console.log(`[WindowStorage] Migrated ${key} to ${windowKey}`)
            } catch (e) {
              console.warn(`[WindowStorage] Failed to save migrated value for ${windowKey}:`, e)
            }
            value = legacyValue
          }
          migratedKeys.add(windowKey)
        }
      }

      return value
    },
    setItem: (key: string, value: string) => {
      const windowKey = `${getWindowId()}:${key}`
      try {
        localStorage.setItem(windowKey, value)
      } catch (e) {
        console.error(`[WindowStorage] Failed to save ${windowKey}:`, e)
      }
    },
    removeItem: (key: string) => {
      const windowKey = `${getWindowId()}:${key}`
      localStorage.removeItem(windowKey)
    },
  }))
}

/**
 * Atom with storage that is scoped to the current window.
 * Each Electron window has its own isolated storage namespace.
 *
 * Use this for state that should be different per window, like:
 * - Selected chat ID
 * - Selected project
 * - Sidebar open/close states
 * - Terminal states
 *
 * For shared preferences (sidebar width, model settings, etc.),
 * use the regular atomWithStorage instead.
 *
 * @example
 * export const selectedChatIdAtom = atomWithWindowStorage<string | null>(
 *   "agents:selectedChatId",
 *   null,
 *   { getOnInit: true }
 * )
 */
export function atomWithWindowStorage<T>(
  key: string,
  initialValue: T,
  options?: { getOnInit?: boolean },
) {
  return atomWithStorage<T>(key, initialValue, createWindowScopedStorage<T>(), options)
}
