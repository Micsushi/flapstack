"use client"

import {
  Children,
  Fragment,
  isValidElement,
  memo,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { ChatAssignmentControl } from "./chat-assignment-control"
import { cn } from "../../../lib/utils"
import { Folder, GitBranch } from "lucide-react"
import { ProviderChipIcon } from "../components/provider-chip-icon"
import { OpenInButton } from "../../../components/open-in-button"
import { ProgressiveOverflowRow } from "../../../components/progressive-overflow-row"
import { ChatTagChip, type ChatTagView } from "../../sidebar/chat-tag-menu"
import {
  AgentChatLabelBadge,
  AgentChatWaitBadge,
  type AgentChatLabelView,
  type AgentChatWaitView,
} from "../../sidebar/agent-chat-badge"
import {
  capProjectLabel,
  resolveChatHeaderTagLayout,
  type ChatHeaderTagLayout,
  type ChatHeaderTagMode,
} from "./chat-header-responsive"

interface ChatTitleEditorProps {
  name: string
  placeholder?: string
  onSave: (newName: string) => Promise<void>
  isMobile?: boolean
  disabled?: boolean
  chatId?: string
  hasMessages?: boolean
  isSidebarOpen?: boolean
  provider?: string
  providerName?: string
  providerClassName?: string
  projectLabel?: string | null
  projectColor?: string | null
  chatTags?: ChatTagView[]
  agentLabels?: AgentChatLabelView[]
  agentWait?: AgentChatWaitView
  onDismissAgentWait?: () => void
  workspaceBranch?: string | null
  localFolderPath?: string
  headerActions?: ReactNode
  pinnedAction?: ReactNode
}

function flattenOverflowChildren(node: ReactNode): ReactNode[] {
  return Children.toArray(node).flatMap((child) => {
    if (isValidElement(child) && child.type === Fragment) {
      return flattenOverflowChildren(
        (child as ReactElement<{ children?: ReactNode }>).props.children,
      )
    }
    return [child]
  })
}

// Custom comparison to prevent re-renders during streaming
function areTitlePropsEqual(prev: ChatTitleEditorProps, next: ChatTitleEditorProps): boolean {
  return (
    prev.name === next.name &&
    prev.placeholder === next.placeholder &&
    prev.isMobile === next.isMobile &&
    prev.disabled === next.disabled &&
    prev.chatId === next.chatId &&
    prev.hasMessages === next.hasMessages &&
    prev.isSidebarOpen === next.isSidebarOpen &&
    prev.provider === next.provider &&
    prev.providerName === next.providerName &&
    prev.providerClassName === next.providerClassName &&
    prev.projectLabel === next.projectLabel &&
    prev.projectColor === next.projectColor &&
    prev.chatTags === next.chatTags &&
    prev.agentLabels === next.agentLabels &&
    prev.agentWait === next.agentWait &&
    prev.onDismissAgentWait === next.onDismissAgentWait &&
    prev.workspaceBranch === next.workspaceBranch &&
    prev.localFolderPath === next.localFolderPath &&
    prev.headerActions === next.headerActions &&
    prev.pinnedAction === next.pinnedAction
  )
}

export const ChatTitleEditor = memo(function ChatTitleEditor({
  name,
  placeholder = "New Chat",
  onSave,
  chatId,
  isMobile = false,
  disabled = false,
  hasMessages = false,
  isSidebarOpen = true,
  provider,
  providerName,
  providerClassName,
  projectLabel,
  projectColor,
  chatTags = [],
  agentLabels = [],
  agentWait,
  onDismissAgentWait,
  workspaceBranch,
  localFolderPath,
  headerActions,
  pinnedAction,
}: ChatTitleEditorProps) {
  const auxiliaryTagCount =
    chatTags.length +
    agentLabels.length +
    (agentWait ? 1 : 0) +
    (providerName ? 1 : 0) +
    (workspaceBranch ? 1 : 0)
  const [isEditing, setIsEditing] = useState(false)
  const [editValue, setEditValue] = useState(name)
  const [isSaving, setIsSaving] = useState(false)
  const [tagLayout, setTagLayout] = useState<ChatHeaderTagLayout>({
    mode: "full",
    visibleAuxiliaryTagCount: auxiliaryTagCount,
  })
  const inputRef = useRef<HTMLInputElement>(null)
  const containerRef = useRef<HTMLDivElement>(null)
  const headerTailRef = useRef<HTMLDivElement>(null)
  const fullTagsMeasureRef = useRef<HTMLDivElement>(null)
  const compactTagsMeasureRef = useRef<HTMLDivElement>(null)

  // Sync editValue when name changes externally
  useEffect(() => {
    if (!isEditing) {
      setEditValue(name)
    }
  }, [name, isEditing])

  // Auto-focus and select text when editing starts
  useEffect(() => {
    if (isEditing && inputRef.current) {
      const timeoutId = setTimeout(() => {
        if (inputRef.current) {
          inputRef.current.focus()
          inputRef.current.select()
        }
      }, 0)
      return () => clearTimeout(timeoutId)
    }
  }, [isEditing])

  const handleSave = useCallback(async () => {
    const trimmedValue = editValue.trim()

    // If empty or unchanged, just cancel
    if (!trimmedValue || trimmedValue === name) {
      setEditValue(name)
      setIsEditing(false)
      return
    }

    setIsSaving(true)
    try {
      await onSave(trimmedValue)
      setIsEditing(false)
    } catch {
      // On error, revert to original name
      setEditValue(name)
      setIsEditing(false)
    } finally {
      setIsSaving(false)
    }
  }, [editValue, name, onSave])

  const handleCancel = useCallback(() => {
    setEditValue(name)
    setIsEditing(false)
  }, [name])

  // Handle clicks outside to save
  useEffect(() => {
    if (!isEditing) return

    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        handleSave()
      }
    }

    // Add delay to avoid immediate trigger
    const timeoutId = setTimeout(() => {
      document.addEventListener("mousedown", handleClickOutside)
    }, 100)

    return () => {
      clearTimeout(timeoutId)
      document.removeEventListener("mousedown", handleClickOutside)
    }
  }, [isEditing, handleSave])

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault()
      e.stopPropagation()
      handleSave()
    } else if (e.key === "Escape") {
      e.preventDefault()
      e.stopPropagation()
      handleCancel()
    }
  }

  const hasRealName = name && name !== placeholder
  const handleClick = () => {
    // Don't allow editing if disabled or if it's a placeholder (not saved to DB yet)
    if (!disabled && !isEditing && hasRealName) {
      setIsEditing(true)
    }
  }

  // Fixed height to prevent layout shift when switching between view/edit modes
  const heightClass = isMobile ? "h-7" : "h-8"
  const hasHeaderTags = Boolean(projectLabel) || auxiliaryTagCount > 0
  const headerActionItems = flattenOverflowChildren(headerActions)
  const headerControlItems = [
    chatId
      ? { key: "assignment", node: <ChatAssignmentControl key={chatId} subChatId={chatId} /> }
      : null,
    localFolderPath
      ? {
          key: "open-in",
          node: <OpenInButton path={localFolderPath} label="Open in" />,
        }
      : null,
    ...headerActionItems.map((node, index) => ({ key: `action-${index}`, node })),
  ].filter((item): item is NonNullable<typeof item> => item !== null)
  const headerCollapseOrder = headerControlItems.map((_, index) => index).reverse()
  const projectDisplayLabel = useMemo(
    () => (projectLabel ? capProjectLabel(projectLabel) : null),
    [projectLabel],
  )
  const tagMeasurementSignature = [
    projectLabel,
    provider,
    providerName,
    workspaceBranch,
    ...chatTags.map((tag) => `${tag.id}:${tag.name}:${tag.color}:${tag.icon ?? ""}`),
    ...agentLabels.map((label) => `${label.key}:${label.confidence}`),
    agentWait ? `${agentWait.id}:${agentWait.status}:${agentWait.targetNames.join(",")}` : "",
  ].join("|")

  useLayoutEffect(() => {
    const tail = headerTailRef.current
    if (!tail) return
    const pinnedActions = tail.querySelector("[data-progressive-overflow-pinned-end]")
    const updateTagLayout = () => {
      const tailWidth = tail.getBoundingClientRect().width
      const pinnedWidth = pinnedActions?.getBoundingClientRect().width ?? 0
      const availableWidth = tailWidth - (pinnedWidth ? pinnedWidth + 8 : 0)
      const compactTagsMeasure = compactTagsMeasureRef.current
      if (availableWidth <= 0 || !compactTagsMeasure) return

      const compactTagWidths = Array.from(
        compactTagsMeasure.querySelectorAll<HTMLElement>("[data-chat-header-auxiliary-tag]"),
        (element) => element.getBoundingClientRect().width,
      )
      const projectTagWidth =
        compactTagsMeasure
          .querySelector<HTMLElement>("[data-chat-header-project-tag]")
          ?.getBoundingClientRect().width ?? 0
      const menuWidth = headerControlItems.length ? 28 : 0
      const requiredWidths = [projectTagWidth, pinnedWidth, menuWidth].filter(Boolean)
      const requiredWidth =
        requiredWidths.reduce((width, item) => width + item, 0) +
        Math.max(0, requiredWidths.length - 1) * 8
      tail.style.setProperty("--chat-header-min-tail", `${Math.ceil(requiredWidth)}px`)
      if (
        compactTagWidths.length !== auxiliaryTagCount ||
        compactTagWidths.some((width) => width <= 0) ||
        (projectLabel && projectTagWidth <= 0)
      ) {
        return
      }

      const nextLayout = resolveChatHeaderTagLayout({
        availableWidth,
        fullTagsWidth: fullTagsMeasureRef.current?.getBoundingClientRect().width ?? 0,
        compactTagWidths,
        projectTagWidth,
        controlCount: headerControlItems.length,
      })
      setTagLayout((current) =>
        current.mode === nextLayout.mode &&
        current.visibleAuxiliaryTagCount === nextLayout.visibleAuxiliaryTagCount
          ? current
          : nextLayout,
      )
    }

    updateTagLayout()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(updateTagLayout)
    observer.observe(tail)
    if (pinnedActions) observer.observe(pinnedActions)
    if (fullTagsMeasureRef.current) observer.observe(fullTagsMeasureRef.current)
    if (compactTagsMeasureRef.current) observer.observe(compactTagsMeasureRef.current)
    return () => observer.disconnect()
  }, [auxiliaryTagCount, headerControlItems.length, projectLabel, tagMeasurementSignature])

  const renderHeaderTags = (
    mode: ChatHeaderTagMode,
    visibleAuxiliaryTagCount = auxiliaryTagCount,
  ) => {
    const auxiliaryTags = [
      agentWait ? (
        <span key="agent-wait" className="inline-flex shrink-0" data-chat-header-auxiliary-tag>
          <AgentChatWaitBadge
            wait={agentWait}
            header
            compact={mode === "compact"}
            onDismiss={onDismissAgentWait}
          />
        </span>
      ) : null,
      ...agentLabels.map((label) => (
        <span
          key={`agent-label-${label.key}`}
          className="inline-flex shrink-0"
          data-chat-header-auxiliary-tag
        >
          <AgentChatLabelBadge label={label} header compact={mode === "compact"} />
        </span>
      )),
      ...chatTags.map((tag) => (
        <span key={`tag-${tag.id}`} className="inline-flex shrink-0" data-chat-header-auxiliary-tag>
          <ChatTagChip tag={tag} header iconOnly={mode === "compact"} />
        </span>
      )),
      providerName ? (
        <span key="provider" className="inline-flex shrink-0" data-chat-header-auxiliary-tag>
          <span
            title={providerName}
            className={cn(
              "inline-flex h-7 shrink-0 items-center justify-center rounded-md border text-[13px] font-medium leading-none",
              mode === "compact" ? "w-7 p-0" : "gap-1.5 px-2.5",
              providerClassName,
            )}
          >
            <ProviderChipIcon provider={provider} className="h-4 w-4 shrink-0" />
            {mode === "full" && <span>{providerName}</span>}
          </span>
        </span>
      ) : null,
      workspaceBranch ? (
        <span key="branch" className="inline-flex shrink-0" data-chat-header-auxiliary-tag>
          <span
            title={workspaceBranch}
            className={cn(
              "inline-flex h-7 shrink-0 items-center justify-center rounded-md border border-border/70 bg-muted/30 text-[13px] font-medium leading-none text-foreground/70",
              mode === "compact" ? "w-7 p-0" : "max-w-32 gap-1.5 px-2.5",
            )}
          >
            <GitBranch className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {mode === "full" && <span className="min-w-0 truncate">{workspaceBranch}</span>}
          </span>
        </span>
      ) : null,
    ].filter((tag): tag is ReactElement => tag !== null)

    return (
      <>
        {projectLabel && projectDisplayLabel && (
          <span
            title={projectLabel}
            className={cn(
              "inline-flex h-7 shrink-0 items-center justify-center rounded-md border text-[13px] font-medium leading-none",
              "max-w-28 gap-1.5 px-2.5",
            )}
            data-chat-header-project-tag
            style={{
              color: projectColor ?? undefined,
              borderColor: projectColor
                ? `color-mix(in srgb, ${projectColor} 45%, transparent)`
                : undefined,
              backgroundColor: projectColor
                ? `color-mix(in srgb, ${projectColor} 14%, transparent)`
                : undefined,
            }}
          >
            <Folder className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span className="min-w-0 truncate">{projectDisplayLabel}</span>
          </span>
        )}
        {auxiliaryTags.slice(0, visibleAuxiliaryTagCount)}
      </>
    )
  }

  return (
    <div
      ref={containerRef}
      className={cn(
        "@container/chat-title flex items-center gap-2",
        isMobile ? "max-w-2xl mx-auto px-4" : cn("w-full pr-3", isSidebarOpen ? "pl-5" : "pl-12"),
        heightClass,
      )}
    >
      {isEditing ? (
        <input
          ref={inputRef}
          type="text"
          value={editValue}
          onChange={(e) => setEditValue(e.target.value)}
          onKeyDown={handleKeyDown}
          disabled={isSaving}
          placeholder={placeholder}
          className={cn(
            "min-w-0 h-full bg-transparent border-0 outline-none",
            "flex-1",
            isMobile ? "text-base" : "text-lg",
            "font-medium leading-normal text-foreground",
          )}
          style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
        />
      ) : (
        <div
          onClick={handleClick}
          className={cn(
            "flex h-full min-w-0 items-center overflow-hidden text-left",
            isMobile ? "flex-1" : "max-w-[40%] flex-initial",
            isMobile ? "text-base" : "text-lg",
            "font-medium leading-none",
            hasRealName ? "text-foreground cursor-pointer" : "cursor-default",
          )}
          style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
        >
          <span
            className={cn(
              "block min-w-0 truncate leading-normal",
              !hasRealName && hasMessages && "text-muted-foreground/50",
            )}
            title={name}
          >
            {hasRealName ? name : hasMessages ? placeholder : ""}
          </span>
        </div>
      )}
      {!isMobile && !isEditing && (
        <div
          ref={headerTailRef}
          className="relative flex h-full min-w-[min(var(--chat-header-min-tail,0px),calc(100%-3rem))] flex-1 items-center gap-2 leading-none"
          style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
        >
          <ProgressiveOverflowRow
            usageRatio={1}
            menuLabel="More chat actions"
            className={cn(
              "min-w-0 flex-1 leading-none [&>button]:ml-auto",
              headerControlItems.length === 0 &&
                "[&>[data-progressive-overflow-pinned-end]]:ml-auto",
            )}
            contentClassName="justify-end"
            gap={8}
            collapseOrder={headerCollapseOrder}
            forceOverflow
            pinnedEnd={pinnedAction}
            pinnedStart={
              hasHeaderTags ? (
                <div className="flex shrink-0 items-center gap-2">
                  {renderHeaderTags(tagLayout.mode, tagLayout.visibleAuxiliaryTagCount)}
                </div>
              ) : null
            }
          >
            {headerControlItems.map(({ key, node }) => (
              <Fragment key={key}>{node}</Fragment>
            ))}
          </ProgressiveOverflowRow>
          <div
            ref={fullTagsMeasureRef}
            aria-hidden="true"
            className="pointer-events-none invisible absolute left-0 top-0 flex w-max items-center gap-2"
          >
            {renderHeaderTags("full", auxiliaryTagCount)}
          </div>
          <div
            ref={compactTagsMeasureRef}
            aria-hidden="true"
            className="pointer-events-none invisible absolute left-0 top-0 flex w-max items-center gap-2"
          >
            {renderHeaderTags("compact", auxiliaryTagCount)}
          </div>
        </div>
      )}
    </div>
  )
}, areTitlePropsEqual)
