import React, { useCallback } from "react"
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent,
} from "../../../components/ui/context-menu"
import { isDesktopApp } from "../../../lib/utils/platform"
import type { SubChatMeta } from "../stores/sub-chat-store"
import { exportChat, copyChat, type ExportFormat } from "../lib/export-chat"
import { toast } from "sonner"
import {
  asWorkbenchWindowCreationFailure,
  showWorkbenchWindowCreationFeedback,
} from "../../../lib/workbench-window-limit"

const openInNewWindow = async (chatId: string, subChatId: string) => {
  const result = await window.desktopApi?.newWindow({ chatId, subChatId })
  if (result?.blocked) {
    const creationFailure = asWorkbenchWindowCreationFailure(result)
    if (creationFailure) {
      showWorkbenchWindowCreationFeedback(creationFailure)
      return
    }
    if (result.reason === "already-open") {
      toast.info("This chat is already open in another window", {
        description: "Switching to the existing window.",
        duration: 3000,
      })
    }
  }
}

interface SubChatContextMenuProps {
  subChat: SubChatMeta
  isPinned: boolean
  onTogglePin: (subChatId: string) => void
  onRename: (subChat: SubChatMeta) => void
  onArchive: (subChatId: string) => void
  onArchiveOthers: (subChatId: string) => void
  onArchiveAllBelow?: (subChatId: string) => void
  isOnlyChat: boolean
  currentIndex?: number
  totalCount?: number
  showCloseTabOptions?: boolean
  onCloseTab?: (subChatId: string) => void
  onCloseOtherTabs?: (subChatId: string) => void
  onCloseTabsToRight?: (subChatId: string, visualIndex: number) => void
  visualIndex?: number
  hasTabsToRight?: boolean
  canCloseOtherTabs?: boolean
  chatId?: string | null
  onOpenInSplit?: (subChatId: string) => void
  onCloseSplit?: () => void
  isActiveTab?: boolean
  isSplitTab?: boolean
  onRemoveFromSplit?: (subChatId: string) => void
  splitPaneCount?: number
}

export function SubChatContextMenu({
  subChat,
  isPinned,
  onTogglePin,
  onRename,
  onArchive,
  onArchiveOthers,
  onArchiveAllBelow,
  isOnlyChat,
  currentIndex,
  totalCount,
  showCloseTabOptions = false,
  onCloseTab,
  onCloseOtherTabs,
  onCloseTabsToRight,
  visualIndex = 0,
  hasTabsToRight = false,
  canCloseOtherTabs = false,
  chatId,
  onOpenInSplit,
  onCloseSplit,
  isActiveTab = false,
  isSplitTab = false,
  onRemoveFromSplit,
  splitPaneCount = 0,
}: SubChatContextMenuProps) {
  const handleExport = useCallback(
    (format: ExportFormat) => {
      if (!chatId) return
      void exportChat({ chatId, subChatId: subChat.id, format }).catch(() =>
        toast.error("Could not export this chat"),
      )
    },
    [chatId, subChat.id],
  )

  const handleCopy = useCallback(
    (format: ExportFormat) => {
      if (!chatId) return
      void copyChat({ chatId, subChatId: subChat.id, format }).catch(() =>
        toast.error("Could not copy this chat"),
      )
    },
    [chatId, subChat.id],
  )

  return (
    <ContextMenuContent className="w-48">
      <ContextMenuItem onClick={() => onTogglePin(subChat.id)}>
        {isPinned ? "Unpin chat" : "Pin chat"}
      </ContextMenuItem>
      <ContextMenuItem onClick={() => onRename(subChat)}>Rename chat</ContextMenuItem>
      {chatId && (
        <ContextMenuSub>
          <ContextMenuSubTrigger>Export chat</ContextMenuSubTrigger>
          <ContextMenuSubContent sideOffset={6} alignOffset={-4}>
            <ContextMenuItem onClick={() => handleExport("markdown")}>
              Download as Markdown
            </ContextMenuItem>
            <ContextMenuItem onClick={() => handleExport("json")}>Download as JSON</ContextMenuItem>
            <ContextMenuItem onClick={() => handleExport("text")}>Download as Text</ContextMenuItem>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={() => handleCopy("markdown")}>
              Copy as Markdown
            </ContextMenuItem>
            <ContextMenuItem onClick={() => handleCopy("json")}>Copy as JSON</ContextMenuItem>
            <ContextMenuItem onClick={() => handleCopy("text")}>Copy as Text</ContextMenuItem>
          </ContextMenuSubContent>
        </ContextMenuSub>
      )}
      {isDesktopApp() && chatId && (
        <ContextMenuItem
          onClick={() => {
            void openInNewWindow(chatId, subChat.id).catch(() =>
              toast.error("Could not open this chat in a new window"),
            )
          }}
        >
          Open in new window
        </ContextMenuItem>
      )}
      {isSplitTab ? (
        <>
          {splitPaneCount > 2 && onRemoveFromSplit && (
            <ContextMenuItem onClick={() => onRemoveFromSplit(subChat.id)}>
              Remove from split
            </ContextMenuItem>
          )}
          {onCloseSplit && <ContextMenuItem onClick={onCloseSplit}>Separate chats</ContextMenuItem>}
        </>
      ) : onOpenInSplit ? (
        <ContextMenuItem
          onClick={() => onOpenInSplit(subChat.id)}
          disabled={isActiveTab || isOnlyChat || splitPaneCount >= 4}
        >
          Add as split
        </ContextMenuItem>
      ) : null}
      <ContextMenuSeparator />

      {showCloseTabOptions ? (
        <>
          <ContextMenuItem
            onClick={() => onCloseTab?.(subChat.id)}
            className="justify-between"
            disabled={isOnlyChat}
          >
            Close chat
          </ContextMenuItem>
          <ContextMenuItem
            onClick={() => onCloseOtherTabs?.(subChat.id)}
            disabled={!canCloseOtherTabs}
          >
            Close other chats
          </ContextMenuItem>
          <ContextMenuItem
            onClick={() => onCloseTabsToRight?.(subChat.id, visualIndex)}
            disabled={!hasTabsToRight}
          >
            Close chats to the right
          </ContextMenuItem>
        </>
      ) : (
        <>
          <ContextMenuItem
            onClick={() => onArchive(subChat.id)}
            className="justify-between"
            disabled={isOnlyChat}
          >
            Archive chat
          </ContextMenuItem>
          <ContextMenuItem
            onClick={() => onArchiveAllBelow?.(subChat.id)}
            disabled={currentIndex === undefined || currentIndex >= (totalCount || 0) - 1}
          >
            Archive chats below
          </ContextMenuItem>
          <ContextMenuItem onClick={() => onArchiveOthers(subChat.id)} disabled={isOnlyChat}>
            Archive other chats
          </ContextMenuItem>
        </>
      )}
    </ContextMenuContent>
  )
}
