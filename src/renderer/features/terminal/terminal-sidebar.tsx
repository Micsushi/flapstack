import { allowTerminalLaunch } from "./launch-intent"
import { useEffect, useCallback, useMemo, useRef, useState } from "react"
import { useAtom, useAtomValue } from "jotai"
import { useTheme } from "next-themes"
import { fullThemeDataAtom } from "@/lib/atoms"
import { motion } from "motion/react"
import { ResizableSidebar } from "@/components/ui/resizable-sidebar"
import { Button } from "@/components/ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { IconDoubleChevronRight } from "@/components/ui/icons"
import { AlignJustify, ChevronsDown } from "lucide-react"
import { Kbd } from "@/components/ui/kbd"
import { useResolvedHotkeyDisplay } from "@/lib/hotkeys"
import { Terminal } from "./terminal"
import { TerminalTabs } from "./terminal-tabs"
import { getDefaultTerminalBg } from "./helpers"
import {
  terminalSidebarOpenAtomFamily,
  terminalSidebarWidthAtom,
  terminalDisplayModeAtom,
  terminalsForScopeAtomFamily,
  activeTerminalForScopeAtomFamily,
  terminalCwdAtom,
} from "./atoms"
import type { TerminalInstance } from "./types"
import { useTerminalClose, useTerminalDiscovery } from "./use-terminal-actions"

const SIDEBAR_ANIMATION_DURATION_SECONDS = 0
const SIDEBAR_ANIMATION_DURATION_MS = 0
const ANIMATION_BUFFER_MS = 0

interface TerminalSidebarProps {
  chatId: string
  scopeKey: string
  cwd: string
  workspaceId: string
  tabId?: string
  initialCommands?: string[]
  isMobileFullscreen?: boolean
  onClose?: () => void
}

function generateTerminalId(): string {
  return crypto.randomUUID().slice(0, 8)
}

function generatePaneId(scopeKey: string, terminalId: string): string {
  return `${scopeKey}:term:${terminalId}`
}

function getNextTerminalName(terminals: TerminalInstance[]): string {
  const existingNumbers = terminals
    .map((t) => {
      const match = t.name.match(/^Terminal (\d+)$/)
      return match ? parseInt(match[1], 10) : 0
    })
    .filter((n) => n > 0)

  const maxNumber = existingNumbers.length > 0 ? Math.max(...existingNumbers) : 0
  return `Terminal ${maxNumber + 1}`
}

export function TerminalSidebar({
  chatId,
  scopeKey,
  cwd,
  workspaceId,
  tabId,
  initialCommands,
  isMobileFullscreen = false,
  onClose,
}: TerminalSidebarProps) {
  const terminalSidebarAtom = useMemo(() => terminalSidebarOpenAtomFamily(chatId), [chatId])
  const [isOpen, setIsOpen] = useAtom(terminalSidebarAtom)
  const [displayMode] = useAtom(terminalDisplayModeAtom)
  const terminalsAtom = useMemo(() => terminalsForScopeAtomFamily(scopeKey), [scopeKey])
  const activeTerminalAtom = useMemo(() => activeTerminalForScopeAtomFamily(scopeKey), [scopeKey])
  const [terminals, setTerminals] = useAtom(terminalsAtom)
  const [activeTerminalId, setActiveTerminalId] = useAtom(activeTerminalAtom)
  const terminalCwds = useAtomValue(terminalCwdAtom)

  const { resolvedTheme } = useTheme()
  const isDark = resolvedTheme === "dark"

  const toggleTerminalHotkey = useResolvedHotkeyDisplay("toggle-terminal")
  const fullThemeData = useAtomValue(fullThemeDataAtom)

  const terminalBg = useMemo(() => {
    if (fullThemeData?.colors?.["terminal.background"]) {
      return fullThemeData.colors["terminal.background"]
    }
    if (fullThemeData?.colors?.["editor.background"]) {
      return fullThemeData.colors["editor.background"]
    }
    return getDefaultTerminalBg(isDark)
  }, [isDark, fullThemeData])

  const activeTerminal = useMemo(
    () => terminals.find((t) => t.id === activeTerminalId) || null,
    [terminals, activeTerminalId],
  )

  const closeTerminals = useTerminalClose(scopeKey)

  const scopeKeyRef = useRef(scopeKey)
  scopeKeyRef.current = scopeKey
  const terminalsRef = useRef(terminals)
  terminalsRef.current = terminals

  const createTerminal = useCallback(() => {
    const currentScopeKey = scopeKeyRef.current
    const currentTerminals = terminalsRef.current

    const id = generateTerminalId()
    const paneId = generatePaneId(currentScopeKey, id)
    const name = getNextTerminalName(currentTerminals)

    const newTerminal: TerminalInstance = {
      id,
      paneId,
      name,
      createdAt: Date.now(),
    }

    allowTerminalLaunch(paneId)
    setTerminals((current) => [...current, newTerminal])

    setActiveTerminalId(id)
  }, [setTerminals, setActiveTerminalId])

  const selectTerminal = useCallback(
    (id: string) => {
      setActiveTerminalId(id)
    },
    [setActiveTerminalId],
  )

  const closeTerminal = useCallback(
    (id: string) => {
      closeTerminals([id])
    },
    [closeTerminals],
  )

  const renameTerminal = useCallback(
    (id: string, name: string) => {
      setTerminals((current) => current.map((t) => (t.id === id ? { ...t, name } : t)))
    },
    [setTerminals],
  )

  const closeOtherTerminals = useCallback(
    (id: string) => {
      const current = terminalsRef.current
      if (!current.some((terminal) => terminal.id === id)) return
      setActiveTerminalId(id)
      closeTerminals(
        current.filter((terminal) => terminal.id !== id).map((terminal) => terminal.id),
      )
    },
    [closeTerminals, setActiveTerminalId],
  )

  const closeTerminalsToRight = useCallback(
    (id: string) => {
      const current = terminalsRef.current
      const index = current.findIndex((terminal) => terminal.id === id)
      if (index >= 0) closeTerminals(current.slice(index + 1).map((terminal) => terminal.id))
    },
    [closeTerminals],
  )

  const closeSidebar = useCallback(() => {
    setIsOpen(false)
  }, [setIsOpen])

  const [canRenderTerminal, setCanRenderTerminal] = useState(false)
  const wasOpenRef = useRef(false)

  useEffect(() => {
    if (isOpen && !wasOpenRef.current) {
      setCanRenderTerminal(false)
      const timer = setTimeout(() => {
        setCanRenderTerminal(true)
      }, SIDEBAR_ANIMATION_DURATION_MS + ANIMATION_BUFFER_MS)
      wasOpenRef.current = true
      return () => clearTimeout(timer)
    } else if (!isOpen) {
      wasOpenRef.current = false
      setCanRenderTerminal(false)
    }
  }, [isOpen])

  const discovery = useTerminalDiscovery(scopeKey, isOpen, terminals.length, createTerminal)

  const handleMobileClose = useCallback(() => {
    setIsOpen(false)
    onClose?.()
  }, [setIsOpen, onClose])

  if (isMobileFullscreen) {
    return (
      <div className="flex flex-col h-full w-full bg-background">
        <div
          className="flex items-center gap-1.5 px-2 py-2 flex-shrink-0 border-b"
          style={{
            backgroundColor: terminalBg,
            WebkitAppRegion: "drag",
            borderBottomWidth: "0.5px",
          }}
        >
          <Button
            variant="ghost"
            size="icon"
            onClick={handleMobileClose}
            className="h-7 w-7 p-0 hover:bg-foreground/10 transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] flex-shrink-0 rounded-md"
            aria-label="Back to chat"
            style={{
              WebkitAppRegion: "no-drag",
            }}
          >
            <AlignJustify className="h-4 w-4" />
          </Button>

          <div className="flex items-center gap-1 flex-1 min-w-0">
            {terminals.length > 0 && (
              <TerminalTabs
                terminals={terminals}
                activeTerminalId={activeTerminalId}
                cwds={terminalCwds}
                initialCwd={cwd}
                terminalBg={terminalBg}
                onSelectTerminal={selectTerminal}
                onCloseTerminal={closeTerminal}
                onCloseOtherTerminals={closeOtherTerminals}
                onCloseTerminalsToRight={closeTerminalsToRight}
                onCreateTerminal={createTerminal}
                onRenameTerminal={renameTerminal}
              />
            )}
          </div>
        </div>

        <div
          className="flex-1 min-h-0 min-w-0 overflow-hidden"
          style={{ backgroundColor: terminalBg }}
        >
          {discovery.error ? (
            <TerminalDiscoveryError {...discovery} />
          ) : activeTerminal && canRenderTerminal ? (
            <motion.div
              key={activeTerminal.paneId}
              className="h-full"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0 }}
            >
              <Terminal
                requireLaunchIntent
                paneId={activeTerminal.paneId}
                cwd={cwd}
                workspaceId={workspaceId}
                scopeKey={scopeKey}
                tabId={tabId}
                initialCommands={initialCommands}
                initialCwd={cwd}
              />
            </motion.div>
          ) : (
            <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
              {!canRenderTerminal ? "" : "No terminal open"}
            </div>
          )}
        </div>
      </div>
    )
  }

  if (displayMode === "bottom") {
    return null
  }

  return (
    <ResizableSidebar
      isOpen={isOpen}
      onClose={closeSidebar}
      widthAtom={terminalSidebarWidthAtom}
      side="right"
      minWidth={300}
      maxWidth={800}
      animationDuration={SIDEBAR_ANIMATION_DURATION_SECONDS}
      initialWidth={0}
      exitWidth={0}
      showResizeTooltip={true}
      className="bg-background border-l"
      style={{ borderLeftWidth: "0.5px", overflow: "hidden" }}
    >
      <div className="flex flex-col h-full min-w-0 overflow-hidden">
        <div
          className="flex items-center gap-1 pl-1 pr-2 py-1.5 flex-shrink-0"
          style={{ backgroundColor: terminalBg }}
        >
          <div className="flex items-center flex-shrink-0 gap-0.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={closeSidebar}
                  className="h-6 w-6 p-0 hover:bg-foreground/10 transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] text-foreground flex-shrink-0 rounded-md"
                  aria-label="Close terminal"
                >
                  <IconDoubleChevronRight className="h-4 w-4" />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="bottom">
                Close terminal
                {toggleTerminalHotkey && <Kbd>{toggleTerminalHotkey}</Kbd>}
              </TooltipContent>
            </Tooltip>
          </div>

          {terminals.length > 0 && (
            <TerminalTabs
              terminals={terminals}
              activeTerminalId={activeTerminalId}
              cwds={terminalCwds}
              initialCwd={cwd}
              terminalBg={terminalBg}
              onSelectTerminal={selectTerminal}
              onCloseTerminal={closeTerminal}
              onCloseOtherTerminals={closeOtherTerminals}
              onCloseTerminalsToRight={closeTerminalsToRight}
              onCreateTerminal={createTerminal}
              onRenameTerminal={renameTerminal}
            />
          )}
        </div>

        <div
          className="flex-1 min-h-0 min-w-0 overflow-hidden"
          style={{ backgroundColor: terminalBg }}
        >
          {discovery.error ? (
            <TerminalDiscoveryError {...discovery} />
          ) : activeTerminal && canRenderTerminal ? (
            <motion.div
              key={activeTerminal.paneId}
              className="h-full"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0 }}
            >
              <Terminal
                requireLaunchIntent
                paneId={activeTerminal.paneId}
                cwd={cwd}
                workspaceId={workspaceId}
                scopeKey={scopeKey}
                tabId={tabId}
                initialCommands={initialCommands}
                initialCwd={cwd}
              />
            </motion.div>
          ) : (
            <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
              {!canRenderTerminal ? "" : "No terminal open"}
            </div>
          )}
        </div>
      </div>
    </ResizableSidebar>
  )
}

interface TerminalBottomPanelContentProps {
  chatId: string
  scopeKey: string
  cwd: string
  workspaceId: string
  tabId?: string
  initialCommands?: string[]
  onClose: () => void
}

export function TerminalBottomPanelContent({
  chatId,
  scopeKey,
  cwd,
  workspaceId,
  tabId,
  initialCommands,
  onClose,
}: TerminalBottomPanelContentProps) {
  const terminalsAtom = useMemo(() => terminalsForScopeAtomFamily(scopeKey), [scopeKey])
  const activeTerminalAtom = useMemo(() => activeTerminalForScopeAtomFamily(scopeKey), [scopeKey])
  const [terminals, setTerminals] = useAtom(terminalsAtom)
  const [activeTerminalId, setActiveTerminalId] = useAtom(activeTerminalAtom)
  const terminalCwds = useAtomValue(terminalCwdAtom)

  const { resolvedTheme } = useTheme()
  const isDark = resolvedTheme === "dark"
  const toggleTerminalHotkey = useResolvedHotkeyDisplay("toggle-terminal")
  const fullThemeData = useAtomValue(fullThemeDataAtom)

  const terminalBg = useMemo(() => {
    if (fullThemeData?.colors?.["terminal.background"]) {
      return fullThemeData.colors["terminal.background"]
    }
    if (fullThemeData?.colors?.["editor.background"]) {
      return fullThemeData.colors["editor.background"]
    }
    return getDefaultTerminalBg(isDark)
  }, [isDark, fullThemeData])

  const activeTerminal = useMemo(
    () => terminals.find((t) => t.id === activeTerminalId) || null,
    [terminals, activeTerminalId],
  )

  const closeTerminals = useTerminalClose(scopeKey)

  const scopeKeyRef = useRef(scopeKey)
  scopeKeyRef.current = scopeKey
  const terminalsRef = useRef(terminals)
  terminalsRef.current = terminals

  const createTerminal = useCallback(() => {
    const currentScopeKey = scopeKeyRef.current
    const currentTerminals = terminalsRef.current
    const id = generateTerminalId()
    const paneId = generatePaneId(currentScopeKey, id)
    const name = getNextTerminalName(currentTerminals)
    const newTerminal: TerminalInstance = { id, paneId, name, createdAt: Date.now() }
    allowTerminalLaunch(paneId)
    setTerminals((current) => [...current, newTerminal])
    setActiveTerminalId(id)
  }, [setTerminals, setActiveTerminalId])

  const selectTerminal = useCallback(
    (id: string) => {
      setActiveTerminalId(id)
    },
    [setActiveTerminalId],
  )

  const closeTerminal = useCallback(
    (id: string) => {
      closeTerminals([id])
    },
    [closeTerminals],
  )

  const renameTerminal = useCallback(
    (id: string, name: string) => {
      setTerminals((current) => current.map((t) => (t.id === id ? { ...t, name } : t)))
    },
    [setTerminals],
  )

  const closeOtherTerminals = useCallback(
    (id: string) => {
      const current = terminalsRef.current
      if (!current.some((terminal) => terminal.id === id)) return
      setActiveTerminalId(id)
      closeTerminals(
        current.filter((terminal) => terminal.id !== id).map((terminal) => terminal.id),
      )
    },
    [closeTerminals, setActiveTerminalId],
  )

  const closeTerminalsToRight = useCallback(
    (id: string) => {
      const current = terminalsRef.current
      const index = current.findIndex((terminal) => terminal.id === id)
      if (index >= 0) closeTerminals(current.slice(index + 1).map((terminal) => terminal.id))
    },
    [closeTerminals],
  )

  const discovery = useTerminalDiscovery(scopeKey, true, terminals.length, createTerminal)

  return (
    <div className="flex flex-col h-full min-w-0 overflow-hidden">
      <div
        className="flex items-center gap-1 pl-1 pr-2 py-1.5 flex-shrink-0 border-t"
        style={{ backgroundColor: terminalBg, borderTopWidth: "0.5px" }}
      >
        <div className="flex items-center flex-shrink-0 gap-0.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={onClose}
                className="h-6 w-6 p-0 hover:bg-foreground/10 transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] text-foreground flex-shrink-0 rounded-md"
                aria-label="Close terminal"
              >
                <ChevronsDown className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">
              Close terminal
              {toggleTerminalHotkey && <Kbd>{toggleTerminalHotkey}</Kbd>}
            </TooltipContent>
          </Tooltip>
        </div>

        {terminals.length > 0 && (
          <TerminalTabs
            terminals={terminals}
            activeTerminalId={activeTerminalId}
            cwds={terminalCwds}
            initialCwd={cwd}
            terminalBg={terminalBg}
            onSelectTerminal={selectTerminal}
            onCloseTerminal={closeTerminal}
            onCloseOtherTerminals={closeOtherTerminals}
            onCloseTerminalsToRight={closeTerminalsToRight}
            onCreateTerminal={createTerminal}
            onRenameTerminal={renameTerminal}
          />
        )}
      </div>

      <div
        className="flex-1 min-h-0 min-w-0 overflow-hidden"
        style={{ backgroundColor: terminalBg }}
      >
        {discovery.error ? (
          <TerminalDiscoveryError {...discovery} />
        ) : activeTerminal ? (
          <motion.div
            key={activeTerminal.paneId}
            className="h-full"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0 }}
          >
            <Terminal
              requireLaunchIntent
              paneId={activeTerminal.paneId}
              cwd={cwd}
              workspaceId={workspaceId}
              scopeKey={scopeKey}
              tabId={tabId}
              initialCommands={initialCommands}
              initialCwd={cwd}
            />
          </motion.div>
        ) : (
          <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
            No terminal open
          </div>
        )}
      </div>
    </div>
  )
}

function TerminalDiscoveryError({ error, retry }: { error: string | null; retry: () => void }) {
  return (
    <div
      role="alert"
      className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center text-sm"
    >
      <p className="break-words text-muted-foreground">Could not load terminals: {error}</p>
      <Button variant="outline" size="sm" onClick={retry}>
        Retry
      </Button>
    </div>
  )
}
