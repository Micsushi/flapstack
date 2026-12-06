"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useAtom, useAtomValue } from "jotai"
import { useTheme } from "next-themes"
import { fullThemeDataAtom } from "@/lib/atoms"
import { motion } from "motion/react"
import { Button } from "@/components/ui/button"
import { Plus } from "lucide-react"
import { Terminal } from "@/features/terminal/terminal"
import { TerminalTabs } from "@/features/terminal/terminal-tabs"
import { getDefaultTerminalBg } from "@/features/terminal/helpers"
import {
  terminalSidebarOpenAtomFamily,
  terminalsForScopeAtomFamily,
  activeTerminalForScopeAtomFamily,
  terminalCwdAtom,
} from "@/features/terminal/atoms"
import { trpc } from "@/lib/trpc"
import type { TerminalInstance } from "@/features/terminal/types"

interface TerminalSectionProps {
  chatId: string
  cwd: string
  workspaceId: string
  isExpanded?: boolean
  renderHeader?: (header: React.ReactNode) => void
  onTerminalBgChange?: (bg: string) => void
}

function generateTerminalId(): string {
  return crypto.randomUUID().slice(0, 8)
}

function generatePaneId(chatId: string, terminalId: string): string {
  return `${chatId}:term:${terminalId}`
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

export function TerminalSection({
  chatId,
  cwd,
  workspaceId,
  isExpanded = false,
  renderHeader,
  onTerminalBgChange,
}: TerminalSectionProps) {
  const terminalsAtom = useMemo(() => terminalsForScopeAtomFamily(chatId), [chatId])
  const activeTerminalAtom = useMemo(() => activeTerminalForScopeAtomFamily(chatId), [chatId])
  const [terminals, setTerminals] = useAtom(terminalsAtom)
  const [activeTerminalId, setActiveTerminalId] = useAtom(activeTerminalAtom)
  const terminalCwds = useAtomValue(terminalCwdAtom)

  const { resolvedTheme } = useTheme()
  const isDark = resolvedTheme === "dark"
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

  useEffect(() => {
    onTerminalBgChange?.(terminalBg)
  }, [terminalBg, onTerminalBgChange])

  const activeTerminal = useMemo(
    () => terminals.find((t) => t.id === activeTerminalId) || null,
    [terminals, activeTerminalId],
  )

  const killMutation = trpc.terminal.kill.useMutation()

  const chatIdRef = useRef(chatId)
  chatIdRef.current = chatId
  const terminalsRef = useRef(terminals)
  terminalsRef.current = terminals
  const activeTerminalIdRef = useRef(activeTerminalId)
  activeTerminalIdRef.current = activeTerminalId

  const createTerminal = useCallback(() => {
    const currentChatId = chatIdRef.current
    const currentTerminals = terminalsRef.current

    const id = generateTerminalId()
    const paneId = generatePaneId(currentChatId, id)
    const name = getNextTerminalName(currentTerminals)

    const newTerminal: TerminalInstance = {
      id,
      paneId,
      name,
      createdAt: Date.now(),
    }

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
      const currentTerminals = terminalsRef.current
      const currentActiveId = activeTerminalIdRef.current

      const terminal = currentTerminals.find((t) => t.id === id)
      if (!terminal) return

      killMutation.mutate({ paneId: terminal.paneId })

      const newTerminals = currentTerminals.filter((t) => t.id !== id)
      setTerminals(newTerminals)

      if (currentActiveId === id) {
        const newActive = newTerminals[newTerminals.length - 1]?.id || null
        setActiveTerminalId(newActive)
      }
    },
    [setTerminals, setActiveTerminalId, killMutation],
  )

  const renameTerminal = useCallback(
    (id: string, name: string) => {
      setTerminals((current) => current.map((t) => (t.id === id ? { ...t, name } : t)))
    },
    [setTerminals],
  )

  const closeOtherTerminals = useCallback(
    (id: string) => {
      const currentTerminals = terminalsRef.current

      currentTerminals.forEach((terminal) => {
        if (terminal.id !== id) {
          killMutation.mutate({ paneId: terminal.paneId })
        }
      })

      const remainingTerminal = currentTerminals.find((t) => t.id === id)
      setTerminals(remainingTerminal ? [remainingTerminal] : [])
      setActiveTerminalId(id)
    },
    [setTerminals, setActiveTerminalId, killMutation],
  )

  const closeTerminalsToRight = useCallback(
    (id: string) => {
      const currentTerminals = terminalsRef.current

      const index = currentTerminals.findIndex((t) => t.id === id)
      if (index === -1) return

      const terminalsToClose = currentTerminals.slice(index + 1)
      terminalsToClose.forEach((terminal) => {
        killMutation.mutate({ paneId: terminal.paneId })
      })

      const remainingTerminals = currentTerminals.slice(0, index + 1)
      setTerminals(remainingTerminals)

      const currentActiveId = activeTerminalIdRef.current
      if (currentActiveId && !remainingTerminals.find((t) => t.id === currentActiveId)) {
        setActiveTerminalId(remainingTerminals[remainingTerminals.length - 1]?.id || null)
      }
    },
    [setTerminals, setActiveTerminalId, killMutation],
  )

  useEffect(() => {
    if (terminals.length === 0) {
      createTerminal()
    }
  }, [terminals.length, createTerminal])

  const [canRenderTerminal, setCanRenderTerminal] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => {
      setCanRenderTerminal(true)
    }, 50)
    return () => clearTimeout(timer)
  }, [])

  const tabsHeader =
    terminals.length > 0 ? (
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
    ) : null

  useEffect(() => {
    renderHeader?.(tabsHeader)
  }, [renderHeader, tabsHeader])

  if (renderHeader) {
    return (
      <div
        className="min-h-0 overflow-hidden"
        style={{ backgroundColor: terminalBg, height: "200px" }}
      >
        {activeTerminal && canRenderTerminal ? (
          <motion.div
            key={activeTerminal.paneId}
            className="h-full"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0 }}
          >
            <Terminal
              paneId={activeTerminal.paneId}
              cwd={cwd}
              workspaceId={workspaceId}
              initialCwd={cwd}
            />
          </motion.div>
        ) : (
          <div className="flex items-center justify-center h-full text-muted-foreground text-sm">
            {!canRenderTerminal ? "" : "No terminal open"}
          </div>
        )}
      </div>
    )
  }

  return (
    <div
      className="flex flex-col"
      style={{ minHeight: isExpanded ? "400px" : "200px", height: isExpanded ? "100%" : undefined }}
    >
      <div
        className="flex items-center gap-1 px-1 py-1 flex-shrink-0"
        style={{ backgroundColor: terminalBg }}
      >
        {tabsHeader}
      </div>

      <div
        className="flex-1 min-h-0 overflow-hidden"
        style={{ backgroundColor: terminalBg, height: isExpanded ? "100%" : "200px" }}
      >
        {activeTerminal && canRenderTerminal ? (
          <motion.div
            key={activeTerminal.paneId}
            className="h-full"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0 }}
          >
            <Terminal
              paneId={activeTerminal.paneId}
              cwd={cwd}
              workspaceId={workspaceId}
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
