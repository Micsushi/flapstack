import { Terminal as XTerm } from "xterm"
import { FitAddon } from "@xterm/addon-fit"
import { WebglAddon } from "@xterm/addon-webgl"
import { CanvasAddon } from "@xterm/addon-canvas"
import { SerializeAddon } from "@xterm/addon-serialize"
import { WebLinksAddon } from "@xterm/addon-web-links"
import type { ITheme } from "xterm"
import {
  TERMINAL_OPTIONS,
  TERMINAL_THEME_DARK,
  TERMINAL_THEME_LIGHT,
  getTerminalTheme,
} from "./config"
import { FilePathLinkProvider } from "./link-providers"
import {
  isMac,
  isModifierPressed,
  showLinkPopup,
  removeLinkPopup,
} from "./link-providers/link-popup"
import { suppressQueryResponses } from "./suppressQueryResponses"
import { createTerminalFitScheduler } from "./terminal-fit-scheduler"
import { hotPathConsole as console } from "../../lib/hot-path-console"

export function getDefaultTerminalBg(isDark = true): string {
  const theme = isDark ? TERMINAL_THEME_DARK : TERMINAL_THEME_LIGHT
  return theme?.background ?? (isDark ? "#121212" : "#fafafa")
}

function loadRenderer(xterm: XTerm): { dispose: () => void } {
  let renderer: WebglAddon | CanvasAddon | null = null

  console.log("[Terminal:loadRenderer] Attempting to load WebGL addon...")

  try {
    const webglAddon = new WebglAddon()
    console.log("[Terminal:loadRenderer] WebglAddon created")

    webglAddon.onContextLoss(() => {
      console.log("[Terminal:loadRenderer] WebGL context lost, switching to Canvas")
      webglAddon.dispose()
      try {
        renderer = new CanvasAddon()
        xterm.loadAddon(renderer)
        console.log("[Terminal:loadRenderer] Canvas fallback loaded after context loss")
      } catch {
        console.log("[Terminal:loadRenderer] Canvas fallback failed")
      }
    })

    xterm.loadAddon(webglAddon)
    renderer = webglAddon
    console.log("[Terminal:loadRenderer] WebGL addon loaded successfully")
  } catch (err) {
    console.log("[Terminal:loadRenderer] WebGL failed:", err)
    try {
      renderer = new CanvasAddon()
      xterm.loadAddon(renderer)
      console.log("[Terminal:loadRenderer] Canvas addon loaded as fallback")
    } catch (canvasErr) {
      console.log("[Terminal:loadRenderer] Canvas addon also failed:", canvasErr)
    }
  }

  return {
    dispose: () => renderer?.dispose(),
  }
}

export interface CreateTerminalOptions {
  cwd?: string
  initialTheme?: ITheme | null
  isDark?: boolean
  onFileLinkClick?: (path: string, line?: number, column?: number) => void
  onUrlClick?: (url: string) => void
}

export interface TerminalInstance {
  xterm: XTerm
  fitAddon: FitAddon
  serializeAddon: SerializeAddon
  cleanup: () => void
}

export function createTerminalInstance(
  container: HTMLDivElement,
  options: CreateTerminalOptions = {},
): TerminalInstance {
  const { initialTheme, isDark = true, onFileLinkClick, onUrlClick } = options

  const rect = container.getBoundingClientRect()
  console.log("[Terminal:create] Container dimensions:", {
    width: rect.width,
    height: rect.height,
    isConnected: container.isConnected,
  })

  const theme = initialTheme ?? getTerminalTheme(isDark)
  const terminalOptions = { ...TERMINAL_OPTIONS, theme }

  console.log("[Terminal:create] Step 1: Creating XTerm instance")
  const xterm = new XTerm(terminalOptions)

  console.log("[Terminal:create] Step 2: Opening in DOM")
  xterm.open(container)

  const core = (xterm as unknown as { _core?: { _renderService?: unknown } })._core
  console.log("[Terminal:create] After open - _renderService exists:", !!core?._renderService)

  console.log("[Terminal:create] Step 3: Loading FitAddon")
  const fitAddon = new FitAddon()
  xterm.loadAddon(fitAddon)
  const serializeAddon = new SerializeAddon()
  xterm.loadAddon(serializeAddon)

  console.log("[Terminal:create] Step 5: Loading renderer")
  const renderer = loadRenderer(xterm)

  const coreAfter = (xterm as unknown as { _core?: { _renderService?: { dimensions?: unknown } } })
    ._core
  console.log(
    "[Terminal:create] After renderer - dimensions:",
    coreAfter?._renderService?.dimensions,
  )

  console.log("[Terminal:create] Step 6: Setting up query suppression")
  const cleanupQuerySuppression = suppressQueryResponses(xterm)

  if (onUrlClick) {
    console.log("[Terminal:create] Step 7: Registering WebLinksAddon")
    const webLinksAddon = new WebLinksAddon(
      (event: MouseEvent, uri: string) => {
        if (isModifierPressed(event)) {
          onUrlClick(uri)
        }
      },
      {
        hover: (event: MouseEvent, uri: string) => {
          showLinkPopup(event, uri, onUrlClick)
        },
        leave: () => {
          removeLinkPopup()
        },
      },
    )
    xterm.loadAddon(webLinksAddon)
  }

  if (onFileLinkClick) {
    console.log("[Terminal:create] Step 8: Registering file path link provider")
    const filePathLinkProvider = new FilePathLinkProvider(xterm, (_event, path, line, column) => {
      console.log("[Terminal:create] File path link clicked:", path, line, column)
      onFileLinkClick(path, line, column)
    })
    xterm.registerLinkProvider(filePathLinkProvider)
  }

  console.log("[Terminal:create] Step 9: Fitting terminal")
  try {
    fitAddon.fit()
    console.log("[Terminal:create] Fit successful - cols:", xterm.cols, "rows:", xterm.rows)
  } catch (err) {
    console.log("[Terminal:create] Fit failed:", err)
  }

  console.log("[Terminal:create] Complete!")

  return {
    xterm,
    fitAddon,
    serializeAddon,
    cleanup: () => {
      cleanupQuerySuppression()
      renderer.dispose()
    },
  }
}

export interface KeyboardHandlerOptions {
  onShiftEnter?: () => void
  onClear?: () => void
}

export function setupKeyboardHandler(
  xterm: XTerm,
  options: KeyboardHandlerOptions = {},
): () => void {
  const handler = (event: KeyboardEvent): boolean => {
    const isShiftEnter =
      event.key === "Enter" && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey

    if (isShiftEnter) {
      if (event.type === "keydown" && options.onShiftEnter) {
        options.onShiftEnter()
      }
      return false
    }

    const isClearShortcut = event.key === "k" && event.metaKey && !event.shiftKey && !event.altKey

    if (isClearShortcut) {
      if (event.type === "keydown" && options.onClear) {
        options.onClear()
      }
      return false
    }

    const isPasteShortcut =
      event.key === "v" &&
      !event.shiftKey &&
      !event.altKey &&
      (isMac() ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)

    if (isPasteShortcut) {
      return false
    }

    return true
  }

  xterm.attachCustomKeyEventHandler(handler)

  return () => {
    xterm.attachCustomKeyEventHandler(() => true)
  }
}

export interface PasteHandlerOptions {
  onPaste?: (text: string) => void
}

export function setupPasteHandler(xterm: XTerm, options: PasteHandlerOptions = {}): () => void {
  const textarea = xterm.textarea
  if (!textarea) return () => {}

  const handlePaste = (event: ClipboardEvent) => {
    const text = event.clipboardData?.getData("text/plain")
    if (!text) return

    event.preventDefault()
    event.stopImmediatePropagation()

    options.onPaste?.(text)
    xterm.paste(text)
  }

  textarea.addEventListener("paste", handlePaste, { capture: true })

  return () => {
    textarea.removeEventListener("paste", handlePaste, { capture: true })
  }
}

export function setupFocusListener(xterm: XTerm, onFocus: () => void): (() => void) | null {
  const textarea = xterm.textarea
  if (!textarea) return null

  textarea.addEventListener("focus", onFocus)

  return () => {
    textarea.removeEventListener("focus", onFocus)
  }
}

export function setupResizeHandlers(
  container: HTMLDivElement,
  xterm: XTerm,
  fitAddon: FitAddon,
  onResize: (cols: number, rows: number) => void,
  usesReplay: () => boolean = () => false,
): () => void {
  const scheduler = createTerminalFitScheduler({
    fit: () => fitAddon.fit(),
    readSize: () => ({ cols: xterm.cols, rows: xterm.rows }),
    onResize,
    proposeSize: () => (usesReplay() ? (fitAddon.proposeDimensions() ?? null) : undefined),
  })
  const resizeObserver = new ResizeObserver(() => scheduler.schedule())
  resizeObserver.observe(container)

  return () => {
    resizeObserver.disconnect()
    scheduler.cancel()
  }
}

export interface ClickToMoveOptions {
  onWrite: (data: string) => void
}

function getTerminalCoordsFromEvent(
  xterm: XTerm,
  event: MouseEvent,
): { col: number; row: number } | null {
  const element = xterm.element
  if (!element) return null

  const rect = element.getBoundingClientRect()
  const x = event.clientX - rect.left
  const y = event.clientY - rect.top

  const dimensions = (
    xterm as unknown as {
      _core?: {
        _renderService?: {
          dimensions?: { css: { cell: { width: number; height: number } } }
        }
      }
    }
  )._core?._renderService?.dimensions

  if (!dimensions?.css?.cell) return null

  const cellWidth = dimensions.css.cell.width
  const cellHeight = dimensions.css.cell.height

  if (cellWidth <= 0 || cellHeight <= 0) return null

  const col = Math.max(0, Math.min(xterm.cols - 1, Math.floor(x / cellWidth)))
  const row = Math.max(0, Math.min(xterm.rows - 1, Math.floor(y / cellHeight)))

  return { col, row }
}

export function setupClickToMoveCursor(xterm: XTerm, options: ClickToMoveOptions): () => void {
  const handleClick = (event: MouseEvent) => {
    if (xterm.buffer.active !== xterm.buffer.normal) return
    if (event.button !== 0) return
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    if (xterm.hasSelection()) return

    const coords = getTerminalCoordsFromEvent(xterm, event)
    if (!coords) return

    const buffer = xterm.buffer.active
    const clickBufferRow = coords.row + buffer.viewportY

    if (clickBufferRow !== buffer.cursorY + buffer.viewportY) return

    const delta = coords.col - buffer.cursorX
    if (delta === 0) return

    const arrowKey = delta > 0 ? "\x1b[C" : "\x1b[D"
    options.onWrite(arrowKey.repeat(Math.abs(delta)))
  }

  xterm.element?.addEventListener("click", handleClick)

  return () => {
    xterm.element?.removeEventListener("click", handleClick)
  }
}

export interface ContextMenuHandlerOptions {
  onCopy?: (text: string) => void
  onPaste?: (text: string) => void
  onCopyError?: (error: unknown) => void
  onPasteError?: (error: unknown) => void
}

export function setupContextMenuHandler(
  xterm: XTerm,
  options: ContextMenuHandlerOptions = {},
): () => void {
  const element = xterm.element
  if (!element) {
    return () => {}
  }

  let disposed = false
  const updateClipboard = async () => {
    const selection = xterm.getSelection()

    if (selection) {
      try {
        await navigator.clipboard.writeText(selection)
        if (disposed) return
        options.onCopy?.(selection)
        xterm.clearSelection()
      } catch (err) {
        console.warn("[Terminal] Failed to copy to clipboard:", err)
        if (!disposed) options.onCopyError?.(err)
      }
    } else {
      try {
        const text = await navigator.clipboard.readText()
        if (!disposed && text) {
          options.onPaste?.(text)
          xterm.paste(text)
        }
      } catch (err) {
        console.warn("[Terminal] Failed to paste from clipboard:", err)
        if (!disposed) options.onPasteError?.(err)
      }
    }
  }

  const handleContextMenu = (event: MouseEvent) => {
    event.preventDefault()
    void updateClipboard().catch((error: unknown) => {
      console.warn("[Terminal] Clipboard action failed:", error)
    })
  }

  element.addEventListener("contextmenu", handleContextMenu)

  return () => {
    disposed = true
    element.removeEventListener("contextmenu", handleContextMenu)
  }
}
