import { useEffect, useRef, useState, useCallback, useMemo } from "react"
import type { Terminal as XTerm } from "xterm"
import type { FitAddon } from "@xterm/addon-fit"
import type { SearchAddon } from "@xterm/addon-search"
import { useTheme } from "next-themes"
import { useSetAtom, useAtomValue } from "jotai"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { trpc } from "@/lib/trpc"
import { terminalCwdAtom, terminalsAtom, activeTerminalIdAtom } from "./atoms"
import { fullThemeDataAtom } from "@/lib/atoms"
import {
  createTerminalInstance,
  getDefaultTerminalBg,
  setupClickToMoveCursor,
  setupContextMenuHandler,
  setupFocusListener,
  setupKeyboardHandler,
  setupPasteHandler,
  setupResizeHandlers,
} from "./helpers"
import { getTerminalThemeFromVSCode } from "./config"
import { parseCwd } from "./parseCwd"
import { sanitizeForTitle } from "./commandBuffer"
import { shellEscapePaths } from "./utils"
import { TerminalSearch } from "./TerminalSearch"
import type { TerminalProps, TerminalStreamEvent } from "./types"
import type { TerminalReplayEvent } from "../../../shared/terminal-replay"
import { takeTerminalLaunch } from "./launch-intent"
import { createTerminalReplayConsumer } from "./replay-consumer"
import { hotPathConsole as console } from "../../lib/hot-path-console"
import {
  incrementPerformanceCounter,
  measurePerformanceNextFrame,
} from "../../lib/performance-counters"
import "xterm/css/xterm.css"

export function Terminal({
  paneId,
  cwd,
  workspaceId,
  scopeKey,
  tabId,
  initialCommands,
  initialCwd,
  requireLaunchIntent = false,
}: TerminalProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const xtermRef = useRef<XTerm | null>(null)
  const fitAddonRef = useRef<FitAddon | null>(null)
  const searchAddonRef = useRef<SearchAddon | null>(null)
  const isExitedRef = useRef(false)
  const attachPending = useRef(true)
  const explicitStartRequired = useRef(requireLaunchIntent)
  const [missingTerminal, setMissingTerminal] = useState(false)
  const reconnectRef = useRef<(() => void) | null>(null)
  const [needsReconnect, setNeedsReconnect] = useState(false)
  const commandBufferRef = useRef("")

  const [isSearchOpen, setIsSearchOpen] = useState(false)
  const [replayView, setReplayView] = useState(0)
  const [replayEnabled, setReplayEnabled] = useState(false)
  const [recoveredOutput, setRecoveredOutput] = useState(false)
  const recoveredOutputRef = useRef(false)
  const [replayPane, setReplayPane] = useState<string | null>(null)
  const replayConsumerRef = useRef<ReturnType<typeof createTerminalReplayConsumer> | null>(null)
  const [terminalCwd, setTerminalCwd] = useState<string | null>(initialCwd || cwd)
  const setGlobalCwds = useSetAtom(terminalCwdAtom)

  const { resolvedTheme } = useTheme()
  const isDark = resolvedTheme === "dark"

  const fullThemeData = useAtomValue(fullThemeDataAtom)

  const terminalCwdRef = useRef(terminalCwd)
  terminalCwdRef.current = terminalCwd

  const paneIdRef = useRef(paneId)
  paneIdRef.current = paneId

  const createOrAttachMutation = trpc.terminal.createOrAttach.useMutation()
  const writeMutation = trpc.terminal.write.useMutation()
  const resizeMutation = trpc.terminal.resize.useMutation()
  const detachMutation = trpc.terminal.detach.useMutation()
  const clearScrollbackMutation = trpc.terminal.clearScrollback.useMutation()
  const acknowledgeReplayMutation = trpc.terminal.acknowledgeReplay.useMutation()
  const acknowledgeReplayRef = useRef(acknowledgeReplayMutation.mutate)
  acknowledgeReplayRef.current = acknowledgeReplayMutation.mutate

  const createOrAttachRef = useRef(createOrAttachMutation.mutate)
  const writeRef = useRef(writeMutation.mutate)
  const resizeRef = useRef(resizeMutation.mutate)
  const detachRef = useRef(detachMutation.mutate)
  const clearScrollbackRef = useRef(clearScrollbackMutation.mutate)
  createOrAttachRef.current = createOrAttachMutation.mutate
  writeRef.current = writeMutation.mutate
  resizeRef.current = resizeMutation.mutate
  detachRef.current = detachMutation.mutate
  clearScrollbackRef.current = clearScrollbackMutation.mutate

  const openFileInEditorMutation = trpc.external.openFileInEditor.useMutation()
  const openFileRef = useRef(openFileInEditorMutation.mutate)
  openFileRef.current = openFileInEditorMutation.mutate

  const setAllTerminals = useSetAtom(terminalsAtom)
  const setAllActiveIds = useSetAtom(activeTerminalIdAtom)
  const scopeKeyRef = useRef(scopeKey)
  scopeKeyRef.current = scopeKey
  const instanceId = useMemo(() => paneId.split(":term:").pop() ?? paneId, [paneId])
  const instanceIdRef = useRef(instanceId)
  instanceIdRef.current = instanceId

  const setTerminalTitleRef = useRef<(title: string) => void>(() => {})
  setTerminalTitleRef.current = (title: string) => {
    const key = scopeKeyRef.current
    if (!key) return
    setAllTerminals((prev) => {
      const list = prev[key]
      if (!list) return prev
      return {
        ...prev,
        [key]: list.map((t) => (t.id === instanceIdRef.current ? { ...t, name: title } : t)),
      }
    })
  }

  const focusPaneRef = useRef<() => void>(() => {})
  focusPaneRef.current = () => {
    const key = scopeKeyRef.current
    if (!key) return
    setAllActiveIds((prev) =>
      prev[key] === instanceIdRef.current ? prev : { ...prev, [key]: instanceIdRef.current },
    )
  }

  const updateCwdFromData = useCallback(
    (data: string) => {
      const parsedCwd = parseCwd(data)
      if (parsedCwd !== null) {
        console.log("[Terminal] Parsed cwd from OSC-7:", parsedCwd)
        setTerminalCwd(parsedCwd)
        setGlobalCwds((prev) => ({
          ...prev,
          [paneIdRef.current]: parsedCwd,
        }))
      }
    },
    [setGlobalCwds],
  )

  const updateCwdRef = useRef(updateCwdFromData)
  updateCwdRef.current = updateCwdFromData

  const handleStreamData = useCallback((event: TerminalReplayEvent) => {
    replayConsumerRef.current?.accept(event)
  }, [])

  trpc.terminal.stream.useSubscription(paneId, {
    onData: (event: TerminalStreamEvent) => {
      const terminal = xtermRef.current
      if (!terminal || explicitStartRequired.current) return
      if (event.type === "data" && event.data) {
        terminal.write(event.data)
        updateCwdRef.current(event.data)
      } else if (event.type === "exit") {
        isExitedRef.current = true
        terminal.writeln(`\r\n\r\n[Process exited with code ${event.exitCode}]`)
        terminal.writeln("[Press any key to restart]")
      }
    },
    onError: (error) =>
      xtermRef.current?.write(`\r\n\x1b[31m[Connection error: ${error.message}]\x1b[0m\r\n`),
    enabled: !(replayEnabled && replayPane === paneId),
  })
  trpc.terminal.replay.useSubscription(
    { paneId, view: replayView },
    {
      onData: handleStreamData,
      onError: (err) => {
        console.error("[Terminal] Stream error:", err)
        xtermRef.current?.write(`\r\n\x1b[31m[Connection error: ${err.message}]\x1b[0m\r\n`)
      },
      onComplete: () => {
        if (!xtermRef.current || isExitedRef.current) return
        isExitedRef.current = true
        setNeedsReconnect(true)
        xtermRef.current.writeln(
          "\r\n[Terminal stream closed before final status. Press any key to reattach.]",
        )
      },
      enabled: replayEnabled && replayView > 0 && replayPane === paneId,
    },
  )

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    incrementPerformanceCounter("terminal-open")
    measurePerformanceNextFrame("terminal-open")

    console.log("[Terminal:useEffect] MOUNT - paneId:", paneId)
    console.log("[Terminal:useEffect] Container rect:", container.getBoundingClientRect())

    let isUnmounted = false
    setNeedsReconnect(false)

    console.log("[Terminal:useEffect] Creating terminal instance...", {
      isDark,
    })
    const { xterm, fitAddon, serializeAddon, cleanup } = createTerminalInstance(container, {
      cwd: terminalCwdRef.current || cwd,
      isDark,
      onFileLinkClick: (path, line, column) => {
        console.log("[Terminal] File link clicked:", path, line, column)
        openFileRef.current({
          path,
          cwd: terminalCwdRef.current || cwd,
          ...(line ? { line } : {}),
          ...(column ? { column } : {}),
        })
      },
      onUrlClick: (url) => {
        console.log("[Terminal] URL clicked:", url)
        void window.desktopApi.openExternal(url).catch((error: unknown) => {
          console.warn("[Terminal] Failed to open link:", error)
        })
      },
    })

    xtermRef.current = xterm
    fitAddonRef.current = fitAddon
    const replayConsumer = createTerminalReplayConsumer(xterm, {
      acknowledge: (event) =>
        acknowledgeReplayRef.current({
          paneId,
          subscriptionId: event.subscriptionId,
          deliveryId: event.deliveryId,
        }),
      data: (data) => updateCwdRef.current(data),
      exit: (exitCode) => {
        isExitedRef.current = true
        xterm.writeln(`\r\n\r\n[Process exited with code ${exitCode}]`)
        xterm.writeln("[Press any key to restart]")
      },
    })
    replayConsumerRef.current = replayConsumer
    isExitedRef.current = false

    void import("@xterm/addon-search")
      .then(({ SearchAddon }) => {
        if (isUnmounted || !xtermRef.current) return
        const searchAddon = new SearchAddon()
        xtermRef.current.loadAddon(searchAddon)
        searchAddonRef.current = searchAddon
      })
      .catch((error: unknown) => {
        if (!isUnmounted) console.warn("[Terminal] Failed to load search:", error)
      })

    let usesReplay = false
    let liveAttachment = false
    const attachReplay = (result: {
      replayEnabled?: boolean
      serializedState: string
      recoveredOutput?: { cols: number; rows: number }
      unavailable?: true
    }) => {
      if (!isUnmounted) {
        attachPending.current = false
        explicitStartRequired.current = !!(result.unavailable || result.recoveredOutput)
        liveAttachment = !explicitStartRequired.current
        setMissingTerminal(!!result.unavailable)
        recoveredOutputRef.current = !!result.recoveredOutput
        setRecoveredOutput(!!result.recoveredOutput)
        isExitedRef.current = explicitStartRequired.current
        setNeedsReconnect(explicitStartRequired.current)
        usesReplay = result.replayEnabled ?? false
        setReplayEnabled(usesReplay)
        setReplayPane(paneId)
        setReplayView((view) => view + 1)
        if (result.recoveredOutput)
          xterm.resize(result.recoveredOutput.cols, result.recoveredOutput.rows)
        if (!usesReplay && result.serializedState) xterm.write(result.serializedState)
      }
    }

    const restartTerminal = () => {
      if (attachPending.current) return
      attachPending.current = true
      liveAttachment = false
      const dimensions = recoveredOutputRef.current ? fitAddon.proposeDimensions() : undefined
      isExitedRef.current = true
      xterm.clear()
      createOrAttachRef.current(
        {
          paneId,
          tabId,
          workspaceId,
          scopeKey,
          cols: dimensions?.cols ?? xterm.cols,
          rows: dimensions?.rows ?? xterm.rows,
          cwd: terminalCwdRef.current || cwd,
          restart: true,
        },
        {
          onSuccess: attachReplay,
          onError: (error) => {
            if (isUnmounted) return
            attachPending.current = false
            isExitedRef.current = true
            setNeedsReconnect(true)
            xterm.writeln(`\r\n[Reconnect failed: ${error.message}]`)
          },
        },
      )
    }

    reconnectRef.current = restartTerminal

    const handleTerminalInput = (data: string) => {
      if (attachPending.current || explicitStartRequired.current) return
      if (isExitedRef.current) {
        restartTerminal()
        return
      }
      writeRef.current({ paneId, data })
    }

    const handleKeyPress = (event: { key: string; domEvent: KeyboardEvent }) => {
      if (attachPending.current || explicitStartRequired.current) return
      const { domEvent } = event
      if (domEvent.key === "Enter") {
        const title = sanitizeForTitle(commandBufferRef.current)
        if (title) {
          setTerminalTitleRef.current(title)
        }
        commandBufferRef.current = ""
      } else if (domEvent.key === "Backspace") {
        commandBufferRef.current = commandBufferRef.current.slice(0, -1)
      } else if (domEvent.key === "c" && domEvent.ctrlKey) {
        commandBufferRef.current = ""
      } else if (domEvent.key.length === 1 && !domEvent.ctrlKey && !domEvent.metaKey) {
        commandBufferRef.current += domEvent.key
      }
    }

    attachPending.current = true
    const attachOnly = requireLaunchIntent && !takeTerminalLaunch(paneId)
    explicitStartRequired.current = attachOnly
    createOrAttachRef.current(
      {
        attachOnly,
        paneId,
        tabId,
        workspaceId,
        scopeKey,
        cols: xterm.cols,
        rows: xterm.rows,
        cwd: initialCwd || cwd,
        initialCommands: attachOnly ? undefined : initialCommands,
      },
      {
        onSuccess: (result) => {
          if (isUnmounted) return
          attachReplay(result)
          xterm.focus()
        },
        onError: (err) => {
          if (isUnmounted) return
          attachPending.current = false
          isExitedRef.current = true
          setNeedsReconnect(true)
          xterm.write(`\x1b[31m[Failed to start terminal: ${err.message}]\x1b[0m\r\n`)
        },
      },
    )

    const inputDisposable = xterm.onData(handleTerminalInput)
    const keyDisposable = xterm.onKey(handleKeyPress)

    const handleClear = () => {
      xterm.clear()
      if (!attachPending.current && !explicitStartRequired.current && !isExitedRef.current)
        clearScrollbackRef.current({ paneId, scopeKey: scopeKey || workspaceId || "" })
    }

    const handleWrite = (data: string) => {
      if (!attachPending.current && !isExitedRef.current) {
        writeRef.current({ paneId, data })
      }
    }

    const cleanupKeyboard = setupKeyboardHandler(xterm, {
      onShiftEnter: () => handleWrite("\x1b\r"),
      onClear: handleClear,
    })

    const cleanupClickToMove = setupClickToMoveCursor(xterm, {
      onWrite: handleWrite,
    })

    const cleanupFocus = setupFocusListener(xterm, () => {
      focusPaneRef.current()
    })

    const cleanupResize = setupResizeHandlers(
      container,
      xterm,
      fitAddon,
      (cols, rows) => {
        if (!attachPending.current && !isExitedRef.current)
          resizeRef.current({ paneId, cols, rows })
      },
      () => usesReplay || recoveredOutputRef.current,
    )

    const cleanupPaste = setupPasteHandler(xterm, {
      onPaste: (text) => {
        commandBufferRef.current += text
      },
    })

    const cleanupContextMenu = setupContextMenuHandler(xterm, {
      onCopy: () => {
        toast.success("Copied to clipboard")
      },
      onPaste: (text) => {
        commandBufferRef.current += text
      },
      onCopyError: () => {
        toast.error("Failed to copy to clipboard")
      },
      onPasteError: () => {
        toast.error("Failed to paste from clipboard")
      },
    })

    return () => {
      console.log("[Terminal:useEffect] UNMOUNT - paneId:", paneId)
      isUnmounted = true
      inputDisposable.dispose()
      keyDisposable.dispose()
      cleanupKeyboard()
      cleanupClickToMove()
      cleanupFocus?.()
      cleanupResize()
      cleanupPaste()
      cleanupContextMenu()
      cleanup()

      reconnectRef.current = null
      replayConsumer.dispose()
      if (replayConsumerRef.current === replayConsumer) replayConsumerRef.current = null

      if (liveAttachment) {
        detachRef.current({
          paneId,
          serializedState: usesReplay ? undefined : serializeAddon.serialize(),
        })
      }

      console.log("[Terminal:useEffect] Disposing xterm...")
      xterm.dispose()
      xtermRef.current = null
      fitAddonRef.current = null
      searchAddonRef.current = null
      console.log("[Terminal:useEffect] UNMOUNT complete")
    }
  }, [
    paneId,
    cwd,
    workspaceId,
    scopeKey,
    tabId,
    initialCwd,
    initialCommands,
    isDark,
    requireLaunchIntent,
  ])

  useEffect(() => {
    if (xtermRef.current) {
      const newTheme = getTerminalThemeFromVSCode(fullThemeData?.colors, isDark)
      xtermRef.current.options.theme = newTheme
    }
  }, [isDark, fullThemeData])

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "f" && e.metaKey && !e.shiftKey) {
        e.preventDefault()
        setIsSearchOpen((prev) => !prev)
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [])

  const handleDragOver = useCallback((event: React.DragEvent) => {
    event.preventDefault()
    event.dataTransfer.dropEffect = "copy"
  }, [])

  const handleDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault()

      const files = Array.from(event.dataTransfer.files)
      if (files.length === 0) return

      const paths = files.map((file) => {
        return window.webUtils?.getPathForFile?.(file) || file.name
      })
      const text = shellEscapePaths(paths)

      if (!attachPending.current && !isExitedRef.current) {
        writeRef.current({ paneId, data: text })
      }
    },
    [paneId],
  )

  const terminalBg = useMemo(() => {
    if (fullThemeData?.colors?.["terminal.background"]) {
      return fullThemeData.colors["terminal.background"]
    }
    if (fullThemeData?.colors?.["editor.background"]) {
      return fullThemeData.colors["editor.background"]
    }
    return getDefaultTerminalBg(isDark)
  }, [isDark, fullThemeData])

  return (
    <div
      role="application"
      className={`relative h-full w-full ${replayEnabled || recoveredOutput ? "overflow-x-auto overflow-y-hidden" : "overflow-hidden"}`}
      style={{ backgroundColor: terminalBg }}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {needsReconnect && (
        <div
          className="beta-surface absolute left-3 right-3 top-3 z-10 flex flex-wrap items-center gap-2 rounded border bg-background px-2 py-1 text-sm"
          role="status"
        >
          {recoveredOutput
            ? "Saved output. No live terminal is attached."
            : missingTerminal
              ? "No live terminal or saved output is available."
              : "Terminal unavailable"}
          <Button
            size="sm"
            variant="outline"
            disabled={createOrAttachMutation.isPending}
            onClick={() => {
              xtermRef.current?.focus()
              reconnectRef.current?.()
            }}
          >
            {createOrAttachMutation.isPending
              ? "Connecting..."
              : recoveredOutput || missingTerminal
                ? "Start new terminal"
                : "Reconnect"}
          </Button>
        </div>
      )}
      <TerminalSearch
        searchAddon={searchAddonRef.current}
        isOpen={isSearchOpen}
        onClose={() => setIsSearchOpen(false)}
      />
      <div ref={containerRef} className="h-full w-full" style={{ padding: "8px" }} />
    </div>
  )
}
