import type { ChangeCategory, ChangedFile } from "../../../shared/changes-types"
import { ChangesView } from "./changes-view"
import type { SubChatFilterItem } from "./components/changes-file-filter"
import type { CommitInfo } from "./components/history-view"

interface ChangesPanelProps {
  worktreePath: string
  readOnly?: boolean
  activeTab?: "changes" | "history"
  selectedFilePath?: string | null
  onFileSelect?: (file: ChangedFile, category: ChangeCategory) => void
  onFileOpenPinned?: (file: ChangedFile, category: ChangeCategory) => void
  onCreatePr?: () => void
  onCommitSuccess?: () => void
  onDiscardSuccess?: () => void
  subChats?: SubChatFilterItem[]
  initialSubChatFilter?: string | null
  chatId?: string
  selectedCommitHash?: string | null
  onCommitSelect?: (commit: CommitInfo | null) => void
  onCommitFileSelect?: (file: ChangedFile, commitHash: string) => void
  onActiveTabChange?: (tab: "changes" | "history") => void
  pushCount?: number
}

export function ChangesPanel({
  worktreePath,
  readOnly = false,
  activeTab,
  selectedFilePath,
  onFileSelect,
  onFileOpenPinned,
  onCreatePr,
  onCommitSuccess,
  onDiscardSuccess,
  subChats,
  initialSubChatFilter,
  chatId,
  selectedCommitHash,
  onCommitSelect,
  onCommitFileSelect,
  onActiveTabChange,
  pushCount,
}: ChangesPanelProps) {
  if (!worktreePath) {
    return (
      <div className="flex-1 flex items-center justify-center text-muted-foreground text-sm p-4">
        No worktree path available
      </div>
    )
  }

  return (
    <div className="flex flex-col h-full overflow-hidden">
      <ChangesView
        worktreePath={worktreePath}
        readOnly={readOnly}
        activeTab={activeTab}
        selectedFilePath={selectedFilePath}
        onFileSelect={onFileSelect}
        onFileOpenPinned={onFileOpenPinned}
        onCreatePr={onCreatePr}
        onCommitSuccess={onCommitSuccess}
        onDiscardSuccess={onDiscardSuccess}
        subChats={subChats}
        initialSubChatFilter={initialSubChatFilter}
        chatId={chatId}
        selectedCommitHash={selectedCommitHash}
        onCommitSelect={onCommitSelect}
        onCommitFileSelect={onCommitFileSelect}
        onActiveTabChange={onActiveTabChange}
        pushCount={pushCount}
      />
    </div>
  )
}
