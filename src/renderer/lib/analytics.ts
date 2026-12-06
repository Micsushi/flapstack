import type { ChatMode } from "../../shared/chat-mode"

let consentGranted = false
let lifecycleGeneration = 0
let initialization: Promise<void> | null = null

async function getMainConsent(): Promise<boolean> {
  try {
    return (await window.desktopApi?.getAnalyticsConsent()) === true
  } catch {
    return false
  }
}

async function initializeAnalytics(generation: number): Promise<void> {
  const granted = await getMainConsent()
  if (generation !== lifecycleGeneration) return
  consentGranted = granted
}

export function initAnalytics(): Promise<void> {
  if (initialization) return initialization
  const generation = lifecycleGeneration
  const pending = initializeAnalytics(generation).finally(() => {
    if (initialization === pending) initialization = null
  })
  initialization = pending
  return pending
}

export async function capture(
  eventName: string,
  properties?: Record<string, unknown>,
): Promise<void> {
  if (!consentGranted) return
  const generation = lifecycleGeneration
  const granted = await getMainConsent()
  if (generation !== lifecycleGeneration) return
  if (!granted) {
    await shutdown()
    return
  }
  try {
    await window.desktopApi?.captureAnalyticsEvent(eventName, properties)
  } catch {}
}

export function identify(userId: string, traits?: Record<string, unknown>): void {
  void userId
  void traits
}

export function getCurrentUserId(): string | null {
  return null
}

export function reset(): void {}

export async function shutdown(): Promise<void> {
  lifecycleGeneration += 1
  consentGranted = false
  initialization = null
}

export async function syncAnalyticsConsent(granted: boolean): Promise<void> {
  const resetConsent = shutdown()
  const generation = lifecycleGeneration
  await resetConsent
  if (granted && generation === lifecycleGeneration) await initAnalytics()
}

export function trackMessageSent(data: {
  workspaceId: string
  messageLength: number
  mode: ChatMode
}): void {
  void data.workspaceId
  void data.messageLength
  void capture("message_sent", { mode: data.mode }).catch(() => {})
}
