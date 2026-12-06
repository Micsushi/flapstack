import type { ChangedFile } from "../../../../../shared/changes-types"
import type { ChangesViewMode } from "../../types"
import { FileListGrouped } from "./file-list-grouped"
import { FileListTree } from "./file-list-tree"

interface FileListProps {
  files: ChangedFile[]
  viewMode: ChangesViewMode
  selectedFile: ChangedFile | null
  selectedCommitHash: string | null
  onFileSelect: (file: ChangedFile) => void
  onFileDoubleClick?: (file: ChangedFile) => void
  showStats?: boolean
  showCheckbox?: boolean
  isStaged?: boolean
  onStage?: (file: ChangedFile) => void
  onUnstage?: (file: ChangedFile) => void
  isActioning?: boolean
  worktreePath?: string
  onDiscard?: (file: ChangedFile) => void
}

export function FileList({
  files,
  viewMode,
  selectedFile,
  selectedCommitHash,
  onFileSelect,
  onFileDoubleClick,
  showStats = true,
  showCheckbox = false,
  isStaged = false,
  onStage,
  onUnstage,
  isActioning,
  worktreePath,
  onDiscard,
}: FileListProps) {
  if (files.length === 0) {
    return null
  }

  if (viewMode === "tree") {
    return (
      <FileListTree
        files={files}
        selectedFile={selectedFile}
        selectedCommitHash={selectedCommitHash}
        onFileSelect={onFileSelect}
        onFileDoubleClick={onFileDoubleClick}
        showStats={showStats}
        showCheckbox={showCheckbox}
        isStaged={isStaged}
        onStage={onStage}
        onUnstage={onUnstage}
        isActioning={isActioning}
        worktreePath={worktreePath}
        onDiscard={onDiscard}
      />
    )
  }

  return (
    <FileListGrouped
      files={files}
      selectedFile={selectedFile}
      selectedCommitHash={selectedCommitHash}
      onFileSelect={onFileSelect}
      onFileDoubleClick={onFileDoubleClick}
      showStats={showStats}
      showCheckbox={showCheckbox}
      isStaged={isStaged}
      onStage={onStage}
      onUnstage={onUnstage}
      isActioning={isActioning}
      worktreePath={worktreePath}
      onDiscard={onDiscard}
    />
  )
}
