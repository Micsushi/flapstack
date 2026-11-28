const prefix = "flapstack:new-chat:"

export const startupTraceEnabled =
  import.meta.env.DEV &&
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("startupTrace") === "1"

export function markNewChatPhase(phase: string, detail?: object) {
  if (startupTraceEnabled) performance.mark(prefix + phase, { detail })
}

export function observeFirstVisibleNewChatText(container: HTMLElement, chatId: string) {
  const phase = "first-visible-text"
  if (
    !startupTraceEnabled ||
    !performance
      .getEntriesByName(prefix + "create-acknowledged", "mark")
      .some((entry) => (entry as PerformanceMark).detail?.chatId === chatId) ||
    performance
      .getEntriesByName(prefix + phase, "mark")
      .some((entry) => (entry as PerformanceMark).detail?.chatId === chatId)
  )
    return

  let frame = 0
  let layoutRetry = 0
  let lastVisibleText: HTMLElement | null = null

  const check = () => {
    frame = 0
    const viewport = container.getBoundingClientRect()
    const visibleText = Array.from(
      container.querySelectorAll<HTMLElement>("[data-assistant-text]"),
    ).find((text) => {
      if (
        !text.textContent?.trim() ||
        !text.checkVisibility({
          contentVisibilityAuto: true,
          opacityProperty: true,
          visibilityProperty: true,
        })
      )
        return false

      const bounds = text.getBoundingClientRect()
      return (
        Math.min(bounds.right, viewport.right, window.innerWidth) >
          Math.max(bounds.left, viewport.left, 0) &&
        Math.min(bounds.bottom, viewport.bottom, window.innerHeight) >
          Math.max(bounds.top, viewport.top, 0)
      )
    })
    if (visibleText && lastVisibleText === visibleText) {
      markNewChatPhase(phase, { chatId })
      stop()
      return
    }
    lastVisibleText = visibleText ?? null
    // Let a frame pass while the text is visible before recording it.
    if (visibleText) schedule()
  }
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(check)
  }
  const observer = new MutationObserver(schedule)
  const expiration = window.setTimeout(stop, 120_000)
  function stop() {
    cancelAnimationFrame(frame)
    observer.disconnect()
    window.clearInterval(layoutRetry)
    window.clearTimeout(expiration)
  }
  observer.observe(container, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  })
  // Layout or ancestor visibility can change independently of the transcript.
  layoutRetry = window.setInterval(schedule, 100)
  schedule()
  return stop
}
