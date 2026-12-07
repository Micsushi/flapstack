export const providerSignInBrowsers = ["system", "brave", "chrome", "edge", "firefox"] as const

export type ProviderSignInBrowser = (typeof providerSignInBrowsers)[number]

export const providerSignInBrowserLabels: Record<ProviderSignInBrowser, string> = {
  system: "System default",
  brave: "Brave",
  chrome: "Chrome",
  edge: "Edge",
  firefox: "Firefox",
}
