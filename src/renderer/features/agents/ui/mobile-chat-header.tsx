"use client"

import {
  lazy,
  Suspense,
  type ReactNode,
  type RefObject,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { useAtomValue } from "jotai"
import { loadingSubChatsAtom } from "../atoms"
import { Play, AlignJustify, Copy, Ellipsis, FolderDown, History } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogClose,
} from "../../../components/ui/dialog"
import {
  IconSpinner,
  PlanIcon,
  AgentIcon,
  DiffIcon,
  CustomTerminalIcon,
  IconTextUndo,
} from "../../../components/ui/icons"
import { Button } from "../../../components/ui/button"
import { useBetaFeatures } from "../../settings/use-beta-features"
import {
  getAppActionHistorySnapshot,
  subscribeAppActionHistory,
  undoAppAction,
  redoAppAction,
} from "../../../lib/app-action-history"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../../components/ui/dropdown-menu"
import { useAgentSubChatStore } from "../stores/sub-chat-store"

interface DiffStats {
  fileCount: number
  additions: number
  deletions: number
  isLoading: boolean
  hasChanges: boolean
}

type ReviewScopeProps = {
  projectId?: string | null
  taskId?: string | null
  onNavigate?: (chatId: string) => void
}

interface MobileChatHeaderProps extends ReviewScopeProps {
  hideTitle?: boolean
  historyChatId?: string
  onCopy?: () => void
  pinnedAction?: ReactNode
  menuActions?: (trigger: RefObject<HTMLButtonElement | null>) => ReactNode
  onBackToChats?: () => void
  onOpenPreview?: () => void
  canOpenPreview?: boolean
  onOpenDiff?: () => void
  canOpenDiff?: boolean
  diffStats?: DiffStats
  onOpenTerminal?: () => void
  canOpenTerminal?: boolean
  isTerminalOpen?: boolean
  isArchived?: boolean
  onRestore?: () => void
  onOpenLocally?: () => void
  showOpenLocally?: boolean
}

export function MobileChatHeader({
  hideTitle,
  historyChatId,
  onCopy,
  pinnedAction,
  menuActions,
  projectId,
  taskId,
  onNavigate,
  onBackToChats,
  onOpenPreview,
  canOpenPreview = false,
  onOpenDiff,
  canOpenDiff = false,
  diffStats,
  onOpenTerminal,
  canOpenTerminal = false,
  isTerminalOpen = false,
  isArchived = false,
  onRestore,
  onOpenLocally,
  showOpenLocally = false,
}: MobileChatHeaderProps) {
  const activeSubChatId = useAgentSubChatStore((state) => state.activeSubChatId)
  const allSubChats = useAgentSubChatStore((state) => state.allSubChats)
  const loadingSubChatsAtomValue = useAtomValue(loadingSubChatsAtom)

  // Find active sub-chat metadata
  const activeSubChat = useMemo(() => {
    return allSubChats.find((sc) => sc.id === activeSubChatId)
  }, [allSubChats, activeSubChatId])

  const isLoading = activeSubChatId ? loadingSubChatsAtomValue.has(activeSubChatId) : false
  const mode = activeSubChat?.mode || "write"
  const menuTrigger = useRef<HTMLButtonElement>(null)
  const [historyOpen, setHistoryOpen] = useState(false)

  return (
    <div
      className="flex h-8 w-full min-w-0 items-center gap-1.5"
      style={{
        // @ts-expect-error - WebKit-specific property for Electron window dragging
        WebkitAppRegion: "drag",
      }}
    >
      {/* Burger button - opens all projects */}
      {!hideTitle && onBackToChats && (
        <Button
          variant="ghost"
          size="icon"
          onClick={onBackToChats}
          className="h-7 w-7 p-0 hover:bg-foreground/10 transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] flex-shrink-0 rounded-md"
          aria-label="All projects"
          style={{
            // @ts-expect-error - WebKit-specific property
            WebkitAppRegion: "no-drag",
          }}
        >
          <AlignJustify className="h-4 w-4" />
        </Button>
      )}

      <div className="flex min-w-0 flex-1 items-center gap-1.5 px-2 text-sm">
        {!hideTitle && (
          <>
            {isLoading ? (
              <IconSpinner className="size-3.5 shrink-0 text-muted-foreground" />
            ) : mode === "plan" ? (
              <PlanIcon className="size-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <AgentIcon className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span className="truncate" title={activeSubChat?.name ?? undefined}>
              {activeSubChat?.name || "New Chat"}
            </span>
          </>
        )}
      </div>

      <div
        className="flex shrink-0 items-center gap-1"
        style={{ WebkitAppRegion: "no-drag" } as React.CSSProperties}
      >
        {pinnedAction}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              ref={menuTrigger}
              type="button"
              variant="ghost"
              size="icon"
              className="size-8"
              aria-label="More chat actions"
            >
              <Ellipsis className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {onCopy && (
              <DropdownMenuItem onSelect={onCopy}>
                <Copy aria-hidden="true" /> Copy full chat
              </DropdownMenuItem>
            )}
            {menuActions?.(menuTrigger)}
            {!hideTitle && historyChatId && (
              <DropdownMenuItem onSelect={() => requestAnimationFrame(() => setHistoryOpen(true))}>
                <History aria-hidden="true" /> Run history
              </DropdownMenuItem>
            )}
            {!hideTitle && showOpenLocally && onOpenLocally && (
              <DropdownMenuItem onSelect={onOpenLocally}>
                <FolderDown aria-hidden="true" /> Open locally
              </DropdownMenuItem>
            )}
            {!hideTitle && onOpenTerminal && canOpenTerminal && !isTerminalOpen && (
              <DropdownMenuItem onSelect={onOpenTerminal}>
                <CustomTerminalIcon aria-hidden="true" /> Open terminal
              </DropdownMenuItem>
            )}
            {!hideTitle && onOpenDiff && canOpenDiff && (
              <DropdownMenuItem
                onSelect={onOpenDiff}
                disabled={!diffStats?.hasChanges || diffStats?.isLoading}
              >
                <DiffIcon aria-hidden="true" /> View changes
              </DropdownMenuItem>
            )}
            {!hideTitle && onOpenPreview && canOpenPreview && (
              <DropdownMenuItem onSelect={onOpenPreview}>
                <Play aria-hidden="true" /> Open preview
              </DropdownMenuItem>
            )}
            {!hideTitle && isArchived && onRestore && (
              <DropdownMenuItem onSelect={onRestore}>
                <IconTextUndo aria-hidden="true" /> Restore
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {!hideTitle && historyChatId && (
          <MobileRunHistory
            key={historyChatId}
            chatId={historyChatId}
            projectId={projectId}
            taskId={taskId}
            onNavigate={onNavigate}
            open={historyOpen}
            onOpenChange={setHistoryOpen}
            trigger={menuTrigger}
          />
        )}
      </div>
    </div>
  )
}

const RunHistoryWidget = lazy(() =>
  import("../../details-sidebar/sections/run-history-widget").then((module) => ({
    default: module.RunHistoryWidget,
  })),
)

const ReviewPanel = lazy(() =>
  import("./orchestration-review-panel").then((module) => ({
    default: module.OrchestrationReviewPanel,
  })),
)

const WorktreeAccess = lazy(() =>
  import("./mobile-worktree-access").then((module) => ({ default: module.MobileWorktreeAccess })),
)

/** The caller keys this local disclosure by chat, so an open history never follows a chat switch. */
function MobileRunHistory({
  chatId,
  projectId,
  taskId,
  onNavigate,
  open,
  onOpenChange,
  trigger,
}: {
  chatId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  trigger: RefObject<HTMLButtonElement | null>
} & ReviewScopeProps) {
  const [view, setView] = useState<"history" | "reviews" | "worktree">("history")
  const beta = useBetaFeatures()
  const canReview = Boolean(beta.orchestration && projectId && taskId && onNavigate)
  const worktreeOpen = view === "worktree" && canReview
  const reviewsOpen = view === "reviews" && canReview
  const history = useSyncExternalStore(
    subscribeAppActionHistory,
    getAppActionHistorySnapshot,
    getAppActionHistorySnapshot,
  )
  const [historyError, setHistoryError] = useState<string | null>(null)
  const applyHistory = async (redo: boolean) => {
    setHistoryError(null)
    try {
      await (redo ? redoAppAction() : undoAppAction())
    } catch (error) {
      setHistoryError(
        `${redo ? "Redo" : "Undo"} failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[calc(100dvh-2rem)] flex-col gap-3 p-4"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          trigger.current?.focus()
        }}
      >
        <DialogTitle className="pr-6">Run history</DialogTitle>
        <DialogDescription>Saved runs and their recorded evidence for this chat.</DialogDescription>
        {canReview && (
          <div role="group" aria-label="Run history view" className="flex flex-wrap gap-2">
            <Button
              variant={reviewsOpen || worktreeOpen ? "outline" : "secondary"}
              aria-pressed={!reviewsOpen && !worktreeOpen}
              onClick={() => setView("history")}
            >
              History
            </Button>
            <Button
              variant={reviewsOpen ? "secondary" : "outline"}
              aria-pressed={reviewsOpen}
              onClick={() => setView("reviews")}
            >
              Run reviews
            </Button>
            <Button
              variant={worktreeOpen ? "secondary" : "outline"}
              aria-pressed={worktreeOpen}
              onClick={() => setView("worktree")}
            >
              Worktree access
            </Button>
          </div>
        )}
        {(reviewsOpen || worktreeOpen) && (
          <div className="space-y-2">
            <div role="group" aria-label="Shared action history" className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                className="h-auto whitespace-normal break-words text-left"
                disabled={!history.canUndo}
                onClick={() => void applyHistory(false)}
              >
                {history.undoLabel ? `Undo ${history.undoLabel}` : "Undo"}
              </Button>
              <Button
                variant="outline"
                className="h-auto whitespace-normal break-words text-left"
                disabled={!history.canRedo}
                onClick={() => void applyHistory(true)}
              >
                {history.redoLabel ? `Redo ${history.redoLabel}` : "Redo"}
              </Button>
            </div>
            {historyError && (
              <p role="alert" className="text-sm break-words">
                {historyError}
              </p>
            )}
          </div>
        )}
        <div className="min-h-0 min-w-0 overflow-y-auto overscroll-contain break-words">
          {open && (
            <Suspense fallback={<p role="status">Loading run history…</p>}>
              {worktreeOpen && projectId && taskId && onNavigate ? (
                <WorktreeAccess
                  key={JSON.stringify([projectId, taskId])}
                  projectId={projectId}
                  taskId={taskId}
                  onNavigate={(target) => {
                    onOpenChange(false)
                    onNavigate(target)
                  }}
                />
              ) : reviewsOpen && projectId && taskId && onNavigate ? (
                <ReviewPanel
                  key={JSON.stringify([projectId, taskId])}
                  projectId={projectId}
                  taskId={taskId}
                  onNavigate={(target) => {
                    onOpenChange(false)
                    onNavigate(target)
                  }}
                />
              ) : (
                <RunHistoryWidget chatId={chatId} />
              )}
            </Suspense>
          )}
        </div>
        <DialogClose asChild>
          <Button variant="outline" className="shrink-0">
            Back to chat
          </Button>
        </DialogClose>
      </DialogContent>
    </Dialog>
  )
}
