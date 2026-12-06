export function subscribeCliLaunchDirectories<Project>(options: {
  subscribe(callback: () => void): () => void
  openNext(): Promise<Project | null>
  onOpened(project: Project): Promise<void> | void
  onError(error: unknown): void
}): () => void {
  let running = false
  let rerun = false
  let disposed = false

  const drain = async () => {
    if (running) {
      rerun = true
      return
    }
    running = true
    try {
      do {
        rerun = false
        while (!disposed) {
          const project = await options.openNext()
          if (disposed || !project) break
          try {
            await options.onOpened(project)
          } catch (error) {
            if (!disposed) options.onError(error)
          }
        }
      } while (!disposed && rerun)
    } catch (error) {
      if (!disposed) options.onError(error)
    } finally {
      running = false
      if (rerun) requestDrain()
    }
  }

  function requestDrain() {
    if (disposed) return
    void drain().catch(() => {
      if (!disposed) console.warn("[CLI] Could not finish opening launch directories.")
    })
  }

  const unsubscribe = options.subscribe(requestDrain)
  requestDrain()
  return () => {
    if (disposed) return
    disposed = true
    unsubscribe()
  }
}
