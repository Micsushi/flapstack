import { atom, useAtomValue } from "jotai"
import { useEffect, useState, useMemo } from "react"
import type { MentionProvider, MentionProviderId } from "./types"

type RegistryListener = () => void

class MentionProviderRegistry {
  private providers = new Map<MentionProviderId, MentionProvider>()
  private listeners = new Set<RegistryListener>()
  private activationPromises = new Map<MentionProviderId, Promise<void>>()

  private cachedProviders: MentionProvider[] | null = null
  private cachedByTrigger = new Map<string, MentionProvider[]>()
  private cachedCategories: Array<{ id: string; label: string; priority: number }> | null = null
  private cacheVersion = 0

  /**
   * Register a provider
   *
   * @param provider - Provider to register
   * @returns Unregister function
   */
  register(provider: MentionProvider): () => void {
    if (this.providers.has(provider.id)) {
      console.warn(`[MentionRegistry] Provider "${provider.id}" already registered, replacing`)
      const existing = this.providers.get(provider.id)
      existing?.deactivate?.()
    }

    this.providers.set(provider.id, provider)

    if (provider.activate) {
      const activationPromise = provider.activate().catch((error) => {
        console.error(`[MentionRegistry] Failed to activate provider "${provider.id}":`, error)
      })
      this.activationPromises.set(provider.id, activationPromise)
    }

    this.notifyListeners()

    return () => this.unregister(provider.id)
  }

  registerAll(providers: MentionProvider[]): () => void {
    const unregisterFns = providers.map((p) => this.register(p))
    return () => unregisterFns.forEach((fn) => fn())
  }

  unregister(id: MentionProviderId): void {
    const provider = this.providers.get(id)
    if (provider) {
      provider.deactivate?.()
      this.providers.delete(id)
      this.activationPromises.delete(id)
      this.notifyListeners()
    }
  }

  getAll(): MentionProvider[] {
    if (this.cachedProviders !== null) {
      return this.cachedProviders
    }

    this.cachedProviders = Array.from(this.providers.values()).sort(
      (a, b) => b.priority - a.priority,
    )
    return this.cachedProviders
  }

  getByTrigger(char: string): MentionProvider[] {
    const cached = this.cachedByTrigger.get(char)
    if (cached !== undefined) {
      return cached
    }

    const result = this.getAll().filter((p) => p.trigger.char === char)
    this.cachedByTrigger.set(char, result)
    return result
  }

  get(id: MentionProviderId): MentionProvider | undefined {
    return this.providers.get(id)
  }

  has(id: MentionProviderId): boolean {
    return this.providers.has(id)
  }

  getAvailable(context: { projectPath?: string; sessionId?: string }): MentionProvider[] {
    return this.getAll().filter((p) => p.isAvailable?.(context) ?? true)
  }

  getTriggers(): string[] {
    const triggers = new Set<string>()
    Array.from(this.providers.values()).forEach((provider) => {
      triggers.add(provider.trigger.char)
    })
    return Array.from(triggers)
  }

  getCategories(): Array<{ id: string; label: string; priority: number }> {
    if (this.cachedCategories !== null) {
      return this.cachedCategories
    }

    const categories = new Map<string, { id: string; label: string; priority: number }>()

    Array.from(this.providers.values()).forEach((provider) => {
      if (!categories.has(provider.category.id)) {
        categories.set(provider.category.id, {
          id: provider.category.id,
          label: provider.category.label,
          priority: provider.category.priority,
        })
      }
    })

    this.cachedCategories = Array.from(categories.values()).sort((a, b) => b.priority - a.priority)
    return this.cachedCategories
  }

  async waitForActivation(): Promise<void> {
    await Promise.all(Array.from(this.activationPromises.values()))
  }

  subscribe(listener: RegistryListener): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  clear(): void {
    Array.from(this.providers.values()).forEach((provider) => {
      provider.deactivate?.()
    })
    this.providers.clear()
    this.activationPromises.clear()
    this.notifyListeners()
  }

  private invalidateCache(): void {
    this.cachedProviders = null
    this.cachedByTrigger.clear()
    this.cachedCategories = null
    this.cacheVersion++
  }

  private notifyListeners(): void {
    this.invalidateCache()

    Array.from(this.listeners).forEach((listener) => {
      try {
        listener()
      } catch (error) {
        console.error("[MentionRegistry] Listener error:", error)
      }
    })
  }
}

export const mentionRegistry = new MentionProviderRegistry()

export const mentionProvidersAtom = atom<MentionProvider[]>([])

const registryVersionAtom = atom(0)

export const syncedMentionProvidersAtom = atom(
  (get) => {
    get(registryVersionAtom)
    return mentionRegistry.getAll()
  },
  (_, set) => {
    set(registryVersionAtom, (v) => v + 1)
  },
)

export function useMentionProviders(): MentionProvider[] {
  const [providers, setProviders] = useState(() => mentionRegistry.getAll())

  useEffect(() => {
    return mentionRegistry.subscribe(() => {
      setProviders(mentionRegistry.getAll())
    })
  }, [])

  return providers
}

export function useMentionProvidersByTrigger(trigger: string): MentionProvider[] {
  const [providers, setProviders] = useState(() => mentionRegistry.getByTrigger(trigger))

  useEffect(() => {
    return mentionRegistry.subscribe(() => {
      setProviders(mentionRegistry.getByTrigger(trigger))
    })
  }, [trigger])

  return providers
}

export function useAvailableMentionProviders(context: {
  projectPath?: string
  sessionId?: string
}): MentionProvider[] {
  const providers = useMentionProviders()

  return providers.filter((p) => p.isAvailable?.(context) ?? true)
}

export function useMentionCategories(): Array<{
  id: string
  label: string
  priority: number
}> {
  const [categories, setCategories] = useState(() => mentionRegistry.getCategories())

  useEffect(() => {
    return mentionRegistry.subscribe(() => {
      setCategories(mentionRegistry.getCategories())
    })
  }, [])

  return categories
}

export function useMentionProvider(id: MentionProviderId): MentionProvider | undefined {
  const derivedAtom = useMemo(
    () =>
      atom((get) => {
        get(registryVersionAtom)
        return mentionRegistry.get(id)
      }),
    [id],
  )

  return useAtomValue(derivedAtom)
}
