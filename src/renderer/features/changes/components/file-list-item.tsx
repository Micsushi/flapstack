"use client"

import { memo } from "react"
import { Eye } from "lucide-react"
import { Checkbox } from "@/components/ui/checkbox"
import { Kbd } from "@/components/ui/kbd"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import { cn } from "@/lib/utils"
import { getFileManagerName } from "@/lib/utils/platform"
import { getStatusIndicator } from "../utils/status"
import type { FileStatus } from "../../../../shared/changes-types"

export interface FileListItemProps {
  filePath: string
  fileName: string
  dirPath: string
  status: FileStatus
  isSelected?: boolean
  isChecked: boolean
  isViewed: boolean
  isUntracked: boolean
  onSelect: () => void
  onDoubleClick?: () => void
  onCheckboxChange: () => void
  onCopyPath?: () => void
  onCopyRelativePath?: () => void
  onRevealInFinder?: () => void
  onOpenInFilePreview?: () => void
  onOpenInEditor?: () => void
  editorLabel?: string
  onToggleViewed?: () => void
  onDiscard?: () => void
  showContextMenu?: boolean
}

export const FileListItem = memo(function FileListItem({
  filePath,
  fileName,
  dirPath,
  status,
  isSelected = false,
  isChecked,
  isViewed,
  isUntracked,
  onSelect,
  onDoubleClick,
  onCheckboxChange,
  onCopyPath,
  onCopyRelativePath,
  onRevealInFinder,
  onOpenInFilePreview,
  onOpenInEditor,
  editorLabel,
  onToggleViewed,
  onDiscard,
  showContextMenu = true,
}: FileListItemProps) {
  const content = (
    <div
      data-file-item
      className={cn(
        "flex items-center gap-2 px-2 py-1 cursor-pointer",
        "hover:bg-muted/80 transition-colors",
        isSelected && "bg-muted",
      )}
      onClick={onSelect}
      onDoubleClick={onDoubleClick}
    >
      <Checkbox
        checked={isChecked}
        onCheckedChange={onCheckboxChange}
        onClick={(e) => e.stopPropagation()}
        className="size-4 shrink-0 border-muted-foreground/50"
      />
      <div className="flex-1 min-w-0 flex items-center overflow-hidden">
        {dirPath && (
          <span className="text-xs text-muted-foreground truncate flex-shrink min-w-0">
            {dirPath}/
          </span>
        )}
        <span className="text-xs font-medium flex-shrink-0 whitespace-nowrap">{fileName}</span>
      </div>
      <div className="shrink-0 flex items-center gap-1.5">
        {isViewed && (
          <div className="size-4 rounded bg-emerald-500/20 flex items-center justify-center">
            <Eye className="size-2.5 text-emerald-500" />
          </div>
        )}
        {getStatusIndicator(status)}
      </div>
    </div>
  )

  if (!showContextMenu) {
    return content
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{content}</ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        {onCopyPath && <ContextMenuItem onClick={onCopyPath}>Copy Path</ContextMenuItem>}
        {onCopyRelativePath && (
          <ContextMenuItem onClick={onCopyRelativePath}>Copy Relative Path</ContextMenuItem>
        )}
        {(onCopyPath || onCopyRelativePath) && onRevealInFinder && <ContextMenuSeparator />}
        {onRevealInFinder && (
          <ContextMenuItem onClick={onRevealInFinder}>
            Reveal in {getFileManagerName()}
          </ContextMenuItem>
        )}
        {(onOpenInFilePreview || onOpenInEditor) && <ContextMenuSeparator />}
        {onOpenInFilePreview && (
          <ContextMenuItem onClick={onOpenInFilePreview}>Open in File Preview</ContextMenuItem>
        )}
        {onOpenInEditor && (
          <ContextMenuItem onClick={onOpenInEditor}>
            Open in {editorLabel || "Editor"}
          </ContextMenuItem>
        )}
        {onToggleViewed && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onClick={onToggleViewed} className="justify-between">
              {isViewed ? "Mark as unviewed" : "Mark as viewed"}
              <Kbd>V</Kbd>
            </ContextMenuItem>
          </>
        )}
        {onDiscard && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              onClick={onDiscard}
              className="data-[highlighted]:bg-red-500/15 data-[highlighted]:text-red-400"
            >
              {isUntracked ? "Delete File..." : "Discard Changes..."}
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  )
})

export function getFileName(path: string): string {
  const parts = path.split("/")
  return parts[parts.length - 1] || path
}

export function getFileDir(path: string): string {
  const parts = path.split("/")
  if (parts.length <= 1) return ""
  return parts.slice(0, -1).join("/")
}
