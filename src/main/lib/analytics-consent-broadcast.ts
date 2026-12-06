export type AnalyticsConsentWindow = {
  isDestroyed: () => boolean
  webContents: {
    isDestroyed: () => boolean
    send: (channel: string, consentGranted: boolean) => void
  }
}

export function broadcastAnalyticsConsent(
  windows: readonly AnalyticsConsentWindow[],
  consentGranted: boolean,
): void {
  for (const window of windows) {
    if (window.isDestroyed() || window.webContents.isDestroyed()) continue
    try {
      window.webContents.send("analytics:consent-changed", consentGranted)
    } catch {}
  }
}
