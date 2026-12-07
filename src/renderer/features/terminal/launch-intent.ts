const newPanes = new Set<string>()
const maxPendingPanes = 256

export function allowTerminalLaunch(paneId: string): void {
  if (newPanes.size >= maxPendingPanes) {
    const oldest = newPanes.values().next()
    if (!oldest.done) newPanes.delete(oldest.value)
  }
  newPanes.add(paneId)
}

export function takeTerminalLaunch(paneId: string): boolean {
  return newPanes.delete(paneId)
}
