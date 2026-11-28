import ReactDOM from "react-dom/client"
import { App } from "./App"
import { observeStage6StartupReadiness } from "./lib/stage6-electron-performance-control"
import "./styles/globals.css"

if (import.meta.env.DEV && import.meta.env.VITE_PROFILE_RENDERS === "true") {
  void import("./wdyr")
}

// Suppress ResizeObserver loop error - this is a non-fatal browser warning
// that can occur when layout changes trigger observation callbacks
// Common with virtualization libraries and diff viewers
const resizeObserverErr = /ResizeObserver loop/

// Handle both error event and unhandledrejection
window.addEventListener("error", (e) => {
  if (e.message && resizeObserverErr.test(e.message)) {
    e.stopImmediatePropagation()
    e.preventDefault()
    return false
  }
})

// Also override window.onerror for broader coverage
const originalOnError = window.onerror
window.onerror = (message, source, lineno, colno, error) => {
  if (typeof message === "string" && resizeObserverErr.test(message)) {
    return true // Suppress the error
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
