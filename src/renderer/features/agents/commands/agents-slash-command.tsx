"use client"

import { cn } from "../../../lib/utils"
import { trpc } from "../../../lib/trpc"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, memo } from "react"
import { createPortal } from "react-dom"
import { IconSpinner } from "../../../components/ui/icons"
import type { SlashCommandOption, SlashTriggerPayload } from "./types"
import { BUILTIN_SLASH_COMMANDS } from "./builtin-commands"
import type { AgentMode } from "../atoms"

interface AgentsSlashCommandProps {
  isOpen: boolean
  onClose: () => void
  onSelect: (command: SlashCommandOption) => void
  searchText: string
  position: { top: number; left: number }
  projectPath?: string
  mode?: AgentMode
  disabledCommands?: string[]
}

export const AgentsSlashCommand = memo(function AgentsSlashCommand({
  isOpen,
  onClose,
  onSelect,
  searchText,
  position,
  projectPath,
  mode,
  disabledCommands,
}: AgentsSlashCommandProps) {
  const dropdownRef = useRef<HTMLDivElement>(null)
  const [selectedIndex, setSelectedIndex] = useState(0)
  const placementRef = useRef<"above" | "below" | null>(null)

  const { data: fileCommands = [], isLoading } = trpc.commands.list.useQuery(
    { projectPath },
    {
      enabled: isOpen,
      staleTime: 30_000,
      refetchOnWindowFocus: false,
    },
  )

  const customCommands: SlashCommandOption[] = useMemo(() => {
    return fileCommands.map((cmd) => ({
      id: `custom:${cmd.source}:${cmd.name}`,
      name: cmd.name,
      command: `/${cmd.name}`,
      description: cmd.description || `Custom command from ${cmd.source}`,
      category: "repository" as const,
      path: cmd.path,
      argumentHint: cmd.argumentHint,
    }))
  }, [fileCommands])

  const [isLoadingContent, setIsLoadingContent] = useState(false)
  const selectionRequest = useRef(0)

  const trpcUtils = trpc.useUtils()

  useLayoutEffect(() => {
    setIsLoadingContent(false)
    return () => {
      selectionRequest.current += 1
    }
  }, [isOpen, projectPath, searchText])

  const dismiss = useCallback(() => {
    selectionRequest.current += 1
    setIsLoadingContent(false)
    onClose()
  }, [onClose])

  const selectCommand = useCallback(
    async (option: SlashCommandOption) => {
      const request = ++selectionRequest.current
      if (option.category === "builtin" || !option.path) {
        setIsLoadingContent(false)
        onSelect(option)
        return
      }

      setIsLoadingContent(true)
      try {
        const result = await trpcUtils.commands.getContent.fetch({ path: option.path, projectPath })
        if (selectionRequest.current === request) {
          onSelect({
            ...option,
            prompt: result.content,
          })
        }
      } catch {
        if (selectionRequest.current === request) {
          console.error("Could not load the repository command")
          dismiss()
        }
      } finally {
        if (selectionRequest.current === request) {
          setIsLoadingContent(false)
        }
      }
    },
    [dismiss, onSelect, projectPath, trpcUtils],
  )

  const handleSelect = useCallback(
    (option: SlashCommandOption) => {
      void selectCommand(option).catch(() => console.error("Could not select the slash command"))
    },
    [selectCommand],
  )

  const options: SlashCommandOption[] = useMemo(() => {
    let builtinFiltered = filterSlashCommands(BUILTIN_SLASH_COMMANDS, searchText)

    if (mode !== undefined) {
      builtinFiltered = builtinFiltered.filter((cmd) => {
        if ((mode === "plan" || mode === "planner") && cmd.name === "plan") return false
        if (mode === "write" && cmd.name === "write") return false
        if ((mode === "review" || mode === "reviewer") && cmd.name === "review") return false
        return true
      })
    }

    if (disabledCommands?.length) {
      builtinFiltered = builtinFiltered.filter((cmd) => !disabledCommands.includes(cmd.name))
    }

    const customFiltered = filterSlashCommands(customCommands, searchText)

    return rankSlashCommands([...customFiltered, ...builtinFiltered], searchText)
  }, [searchText, customCommands, mode, disabledCommands])

  const prevIsOpenRef = useRef(isOpen)
  const prevSearchRef = useRef(searchText)

  useLayoutEffect(() => {
    const didJustOpen = isOpen && !prevIsOpenRef.current
    const didSearchChange = searchText !== prevSearchRef.current

    if (didJustOpen || didSearchChange) {
      setSelectedIndex(0)
    } else if (options.length > 0 && selectedIndex >= options.length) {
      setSelectedIndex(Math.max(0, options.length - 1))
    }

    prevIsOpenRef.current = isOpen
    prevSearchRef.current = searchText
  }, [isOpen, searchText, options.length, selectedIndex])

  useEffect(() => {
    if (!isOpen) {
      placementRef.current = null
    }
  }, [isOpen])

  useLayoutEffect(() => {
    if (!isOpen) return

    const handleKeyDown = (e: KeyboardEvent) => {
      switch (e.key) {
        case "ArrowDown":
          e.preventDefault()
          e.stopPropagation()
          e.stopImmediatePropagation()
          if (options.length > 0) {
            setSelectedIndex((prev) => (prev + 1) % options.length)
          }
          break
        case "ArrowUp":
          e.preventDefault()
          e.stopPropagation()
          e.stopImmediatePropagation()
          if (options.length > 0) {
            setSelectedIndex((prev) => (prev - 1 + options.length) % options.length)
          }
          break
        case "Enter":
          if (e.shiftKey) return
          e.preventDefault()
          e.stopPropagation()
          e.stopImmediatePropagation()
          if (options[selectedIndex]) {
            handleSelect(options[selectedIndex])
          }
          break
        case "Escape":
          e.preventDefault()
          e.stopPropagation()
          e.stopImmediatePropagation()
          dismiss()
          break
        case "Tab":
          e.preventDefault()
          e.stopPropagation()
          e.stopImmediatePropagation()
          if (options[selectedIndex]) {
            handleSelect(options[selectedIndex])
          }
          break
      }
    }

    window.addEventListener("keydown", handleKeyDown, { capture: true })
    return () => window.removeEventListener("keydown", handleKeyDown, { capture: true })
  }, [isOpen, options, selectedIndex, handleSelect, dismiss])

  useEffect(() => {
    if (!isOpen || !dropdownRef.current) return

    if (selectedIndex === 0) {
      dropdownRef.current.scrollTo({ top: 0, behavior: "auto" })
      return
    }

    const elements = dropdownRef.current.querySelectorAll("[data-option-index]")
    const selectedElement = elements[selectedIndex] as HTMLElement
    if (selectedElement) {
      selectedElement.scrollIntoView({ block: "nearest" })
    }
  }, [selectedIndex, isOpen])

  useLayoutEffect(() => {
    if (!isOpen) return

    const handleClickOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        dismiss()
      }
    }

    document.addEventListener("mousedown", handleClickOutside)
    return () => document.removeEventListener("mousedown", handleClickOutside)
  }, [dismiss, isOpen])

  if (!isOpen) return null

  const dropdownWidth = 320
  const itemHeight = 28
  const headerHeight = 24
  const headersCount = options.length > 0 ? 1 : 0
  const requestedHeight = Math.min(
    options.length * itemHeight + headersCount * headerHeight + 8,
    200,
  )
  const gap = 8

  const safeMargin = 10
  const caretOffsetBelow = 20
  const availableBelow = window.innerHeight - (position.top + caretOffsetBelow) - safeMargin
  const availableAbove = position.top - safeMargin

  if (placementRef.current === null) {
    const condition1 = availableAbove >= requestedHeight && availableBelow < requestedHeight
    const condition2 = availableAbove > availableBelow && availableAbove >= requestedHeight
    const shouldPlaceAbove = condition1 || condition2
    placementRef.current = shouldPlaceAbove ? "above" : "below"
  }
  const placeAbove = placementRef.current === "above"

  let finalTop = placeAbove ? position.top - gap : position.top + gap + caretOffsetBelow

  const leftOffset = -4
  let finalLeft = position.left + leftOffset

  if (finalLeft + dropdownWidth > window.innerWidth - safeMargin) {
    finalLeft = window.innerWidth - dropdownWidth - safeMargin
  }
  if (finalLeft < safeMargin) {
    finalLeft = safeMargin
  }

  const computedMaxHeight = Math.max(
    80,
    Math.min(requestedHeight, placeAbove ? availableAbove - gap : availableBelow - gap),
  )
  const transformY = placeAbove ? "translateY(-100%)" : "translateY(0)"

  return createPortal(
    <div
      ref={dropdownRef}
      className="fixed z-[99999] overflow-y-auto rounded-[10px] border border-border bg-popover py-1 text-xs text-popover-foreground shadow-lg dark [&::-webkit-scrollbar]:hidden"
      style={
        {
          top: finalTop,
          left: finalLeft,
          width: `${dropdownWidth}px`,
          maxHeight: `${computedMaxHeight}px`,
          transform: transformY,
          scrollbarWidth: "none",
          msOverflowStyle: "none",
        } as React.CSSProperties
      }
    >
      {options.length > 0 && (
        <>
          <div className="px-2.5 py-1.5 mx-1 text-xs font-medium text-muted-foreground">
            Commands
          </div>
          {options.map((option, index) => {
            const isSelected = selectedIndex === index
            return (
              <div
                key={option.id}
                data-option-index={index}
                onMouseDown={(e) => {
                  e.preventDefault()
                  e.stopPropagation()
                  handleSelect(option)
                }}
                onMouseEnter={() => setSelectedIndex(index)}
                className={cn(
                  "group inline-flex w-[calc(100%-8px)] mx-1 items-center whitespace-nowrap outline-none",
                  "h-7 px-1.5 justify-start text-xs rounded-md",
                  "transition-colors cursor-pointer select-none",
                  isSelected
                    ? "dark:bg-neutral-800 bg-accent text-foreground"
                    : "text-muted-foreground dark:hover:bg-neutral-800 hover:bg-accent hover:text-foreground",
                )}
              >
                <span className="flex items-center gap-1 w-full min-w-0">
                  <span className="shrink-0 whitespace-nowrap font-medium">{option.command}</span>
                  <span className="text-muted-foreground flex-1 min-w-0 ml-2 overflow-hidden text-[10px] truncate">
                    {option.description}
                  </span>
                </span>
              </div>
            )
          })}
        </>
      )}

      {isLoading && (
        <div className="flex items-center gap-1.5 h-7 px-1.5 mx-1 text-xs text-muted-foreground">
          <IconSpinner className="h-3.5 w-3.5" />
          <span>Loading commands...</span>
        </div>
      )}

      {!isLoading && options.length === 0 && (
        <div className="h-7 px-1.5 mx-1 flex items-center text-xs text-muted-foreground">
          {searchText ? `No commands matching "${searchText}"` : "No commands available"}
        </div>
      )}
    </div>,
    document.body,
  )
})

function filterSlashCommands(
  commands: SlashCommandOption[],
  searchText: string,
): SlashCommandOption[] {
  const query = normalizeSlashQuery(searchText)
  if (!query) return commands

  return commands.filter((command) => getSlashCommandScore(command, query) > 0)
}

function rankSlashCommands(
  commands: SlashCommandOption[],
  searchText: string,
): SlashCommandOption[] {
  const query = normalizeSlashQuery(searchText)
  if (!query) {
    return [...commands].sort((a, b) => a.name.localeCompare(b.name))
  }

  return [...commands].sort((a, b) => {
    const scoreDelta = getSlashCommandScore(b, query) - getSlashCommandScore(a, query)
    if (scoreDelta !== 0) return scoreDelta
    return a.name.length - b.name.length || a.name.localeCompare(b.name)
  })
}

function normalizeSlashQuery(searchText: string): string {
  return searchText.trim().replace(/^\//, "").toLowerCase()
}

function getSlashCommandScore(command: SlashCommandOption, query: string): number {
  if (!query) return 1

  const name = command.name.toLowerCase()
  const commandText = command.command.replace(/^\//, "").toLowerCase()
  const description = command.description.toLowerCase()
  const tokens = tokenizeSearchTarget(`${name} ${description}`)

  if (name === query || commandText === query) return 1000
  if (name.startsWith(query) || commandText.startsWith(query)) return 900
  if (tokens.some((token) => token.startsWith(query))) return 760
  if (query.length > 1 && (name.includes(query) || commandText.includes(query))) return 560
  if (query.length > 1 && tokens.some((token) => token.includes(query))) return 420
  if (query.length > 2 && fuzzyMatch(name, query)) return 280
  if (query.length > 2 && fuzzyMatch(description, query)) return 160
  return 0
}

function tokenizeSearchTarget(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/i)
    .filter(Boolean)
}

function fuzzyMatch(value: string, query: string): boolean {
  let queryIndex = 0
  for (const char of value) {
    if (char === query[queryIndex]) {
      queryIndex += 1
      if (queryIndex === query.length) return true
    }
  }
  return false
}
