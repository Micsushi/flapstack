import ReactDOM from "react-dom/client"
import { App } from "./App"
import { observeStage6StartupReadiness } from "./lib/stage6-electron-performance-control"
import "./styles/globals.css"

if (import.meta.env.DEV && import.meta.env.VITE_PROFILE_RENDERS === "true") {
  void import("./wdyr").catch(() => console.warn("Could not start renderer profiling"))
}

const resizeObserverErr = /ResizeObserver loop/

window.addEventListener("error", (e) => {
  if (e.message && resizeObserverErr.test(e.message)) {
    e.stopImmediatePropagation()
    e.preventDefault()
    return false
  }
})

const originalOnError = window.onerror
window.onerror = (message, source, lineno, colno, error) => {
  if (typeof message === "string" && resizeObserverErr.test(message)) {
    return true
  }
  if (originalOnError) {
    return originalOnError(message, source, lineno, colno, error)
  }
  return false
}

const rootElement = document.getElementById("root")

if (rootElement) {
  observeStage6StartupReadiness()
  ReactDOM.createRoot(rootElement).render(<App />)
}
