import { app, BrowserWindow } from "electron"

export function bringToFront(win?: BrowserWindow | null) {
  const w = win ?? BrowserWindow.getAllWindows().find((x) => !x.isDestroyed())
  if (!w || w.isDestroyed()) return

  if (!w.isVisible()) w.show()

  if (w.isMinimized()) w.restore()

  if (process.platform === "darwin") {
    app.focus({ steal: true })
  }

  w.focus()

  if (process.platform === "win32") {
    w.setAlwaysOnTop(true)
    setTimeout(() => w.setAlwaysOnTop(false), 200)
  }
}
