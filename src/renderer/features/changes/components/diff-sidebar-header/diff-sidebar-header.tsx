import { Button } from "../../../../components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
} from "../../../../components/ui/dropdown-menu"
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "../../../../components/ui/context-menu"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../../../components/ui/tooltip"
import {
  IconCloseSidebarRight,
  IconFetch,
  IconForcePush,
  IconSpinner,
  AgentIcon,
  CircleFilterIcon,
  IconReview,
  ExternalLinkIcon,
} from "../../../../components/ui/icons"
import { DiffViewModeSwitcher } from "./diff-view-mode-switcher"
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { CreateBranchDialog } from "../../../agents/components/create-branch-dialog"
import { HiArrowPath, HiChevronDown } from "react-icons/hi2"
import { LuGitBranch } from "react-icons/lu"
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronsDownUp,
  ChevronsUpDown,
  Columns2,
  Eye,
  GitMerge,
  GitPullRequest,
  MoreHorizontal,
  RefreshCw,
  Rows2,
  Square,
  Upload,
  X,
} from "lucide-react"
import { trpc } from "../../../../lib/trpc"
import { cn } from "../../../../lib/utils"
import { writeClipboardText } from "../../../../lib/clipboard"
import { usePRStatus } from "../../../../hooks/usePRStatus"
import { PRIcon } from "../pr-icon"
import { toast } from "sonner"
import type { DiffViewMode } from "@/features/agents/ui/agent-diff-view"
import { getSyncActionKind } from "../../utils/sync-actions"
import { usePushAction } from "../../hooks/use-push-action"

interface DiffStats {
  isLoading: boolean
  hasChanges: boolean
  fileCount: number
  additions: number
  deletions: number
}

interface DiffSidebarHeaderProps {
  worktreePath: string
  currentBranch: string
  diffStats: DiffStats
  sidebarWidth?: number
  pushCount?: number
  pullCount?: number
  hasUpstream?: boolean
  isSyncStatusLoading?: boolean
  aheadOfDefault?: number
  behindDefault?: number
  onReview?: () => void
  isReviewing?: boolean
  onCreatePr?: () => void
  isCreatingPr?: boolean
  onCreatePrWithAI?: () => void
  isCreatingPrWithAI?: boolean
  onMergePr?: () => void
  isMergingPr?: boolean
  onClose: () => void
  onRefresh?: () => void
  hasPrNumber?: boolean
  isPrOpen?: boolean
  hasMergeConflicts?: boolean
  onFixConflicts?: () => void
  onExpandAll?: () => void
  onCollapseAll?: () => void
  viewMode?: DiffViewMode
  onViewModeChange?: (mode: DiffViewMode) => void
  viewedCount?: number
  onMarkAllViewed?: () => void
  onMarkAllUnviewed?: () => void
  isDesktop?: boolean
  isFullscreen?: boolean
  displayMode?: "side-peek" | "center-peek" | "full-page"
  onDisplayModeChange?: (mode: "side-peek" | "center-peek" | "full-page") => void
}

function formatTimeSince(date: Date): string {
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000)
  if (seconds < 60) return "just now"
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  return `${days}d ago`
}

export const DiffSidebarHeader = memo(function DiffSidebarHeader({
  worktreePath,
  currentBranch,
  diffStats,
  sidebarWidth = 800,
  pushCount = 0,
  pullCount = 0,
  hasUpstream = true,
  isSyncStatusLoading = false,
  aheadOfDefault = 0,
  behindDefault = 0,
  onReview,
  isReviewing = false,
  onCreatePr,
  isCreatingPr = false,
  onCreatePrWithAI,
  isCreatingPrWithAI = false,
  onMergePr,
  isMergingPr = false,
  onClose,
  onRefresh,
  hasPrNumber = false,
  isPrOpen = false,
  hasMergeConflicts = false,
  onFixConflicts,
  onExpandAll,
  onCollapseAll,
  viewMode = "unified",
  onViewModeChange,
  viewedCount = 0,
  onMarkAllViewed,
  onMarkAllUnviewed,
  isDesktop = false,
  isFullscreen = false,
  displayMode = "side-peek",
  onDisplayModeChange,
}: DiffSidebarHeaderProps) {
  const isCompact = sidebarWidth < 350
  const showViewModeToggle = sidebarWidth >= 450
  const showReviewButton = sidebarWidth >= 550

  const [lastFetchTime, setLastFetchTime] = useState<Date | null>(null)
  const [createBranchOpen, setCreateBranchOpen] = useState(false)
  const [isRefreshing, setIsRefreshing] = useState(false)
  const [displayTime, setDisplayTime] = useState<string>("")
  const timeoutRef = useRef<NodeJS.Timeout | null>(null)

  const { data: branchData, refetch: refetchBranches } = trpc.changes.getBranches.useQuery(
    { worktreePath },
    { enabled: !!worktreePath },
  )

  const refreshBranches = useCallback(() => {
    refetchBranches({ throwOnError: true }).catch(() => toast.warning("Could not refresh branches"))
  }, [refetchBranches])

  const isDefaultBranch = currentBranch === branchData?.defaultBranch

  const checkoutMutation = trpc.changes.checkout.useMutation({
    onSuccess: () => {
      refreshBranches()
      onRefresh?.()
    },
    onError: (error: { message: string }) => toast.error(`Checkout failed: ${error.message}`),
  })

  const dialogBranches = useMemo(
    () =>
      (branchData?.local ?? []).map((b) => ({
        name: b.branch,
        isDefault: b.branch === branchData?.defaultBranch,
        committedAt: b.lastCommitDate ? new Date(b.lastCommitDate).toISOString() : null,
      })),
    [branchData?.local, branchData?.defaultBranch],
  )

  const fetchMutation = trpc.changes.fetch.useMutation({
    onSuccess: () => {
      setLastFetchTime(new Date())
      refreshBranches()
      onRefresh?.()
    },
  })

  const { push: pushBranch, isPending: isPushPending } = usePushAction({
    worktreePath,
    hasUpstream,
    onSuccess: onRefresh,
  })

  const pullMutation = trpc.changes.pull.useMutation({
    onSuccess: () => {
      onRefresh?.()
    },
    onError: (error) => toast.error(`Pull failed: ${error.message}`),
  })

  const forcePushMutation = trpc.changes.forcePush.useMutation({
    onSuccess: () => {
      onRefresh?.()
    },
    onError: (error: { message: string }) => toast.error(`Force push failed: ${error.message}`),
  })

  const mergeFromDefaultMutation = trpc.changes.mergeFromDefault.useMutation({
    onSuccess: () => {
      onRefresh?.()
    },
    onError: (error: { message: string }) => toast.error(`Merge failed: ${error.message}`),
  })

  const { pr } = usePRStatus({
    worktreePath,
    refetchInterval: 30000,
  })

  useEffect(() => {
    if (!lastFetchTime) return

    const updateTime = () => {
      setDisplayTime(formatTimeSince(lastFetchTime))
    }

    updateTime()
    const interval = setInterval(updateTime, 60000)
    return () => clearInterval(interval)
  }, [lastFetchTime])

  const handleFetch = () => {
    setIsRefreshing(true)
    fetchMutation.mutate(
      { worktreePath },
      {
        onSettled: () => {
          if (timeoutRef.current) clearTimeout(timeoutRef.current)
          timeoutRef.current = setTimeout(() => setIsRefreshing(false), 600)
        },
      },
    )
  }

  const handlePush = () => {
    pushBranch()
  }

  const handlePull = () => {
    pullMutation.mutate({ worktreePath, autoStash: true })
  }

  const handleForcePush = () => {
    if (
      window.confirm("Are you sure you want to force push? This will overwrite the remote branch.")
    ) {
      forcePushMutation.mutate({ worktreePath })
    }
  }

  const handleMergeFromDefault = (useRebase = false) => {
    mergeFromDefaultMutation.mutate({ worktreePath, useRebase })
  }

  const handleOpenPR = () => {
    if (pr?.url) {
      window.open(pr.url, "_blank")
    }
  }

  const handleCopyPRLink = () => {
    if (pr?.url) {
      writeClipboardText(pr.url).catch(() => toast.error("Could not copy the PR link"))
    }
  }

  useEffect(() => {
    return () => {
      if (timeoutRef.current) clearTimeout(timeoutRef.current)
    }
  }, [])

  const isPullPending = pullMutation.isPending
  const isFetchPending = isRefreshing || fetchMutation.isPending
  const syncActionKind = getSyncActionKind({
    hasUpstream,
    pullCount,
    pushCount,
    isSyncStatusLoading,
  })

  interface ActionButton {
    label: string
    pendingLabel?: string
    icon: React.ReactNode
    handler: () => void
    tooltip: string
    badge?: string
    variant?: "default" | "ghost" | "outline"
    isPending?: boolean
    disabled?: boolean
  }

  const getPrimaryAction = (): ActionButton => {
    if (syncActionKind === "loading") {
      return {
        label: "",
        pendingLabel: "",
        icon: <IconFetch className="size-3.5" />,
        handler: () => {},
        tooltip: "Loading sync status...",
        variant: "ghost",
        isPending: true,
        disabled: true,
      }
    }

    if (syncActionKind === "publish") {
      return {
        label: "Publish",
        pendingLabel: "Publishing...",
        icon: <Upload className="size-3.5" />,
        handler: handlePush,
        tooltip: "Publish branch to remote",
        variant: "default",
        isPending: isPushPending,
      }
    }

    if (syncActionKind === "pull") {
      return {
        label: "Pull",
        pendingLabel: "Pulling...",
        icon: <ArrowDown className="size-3.5" />,
        handler: handlePull,
        tooltip: `Pull ${pullCount} commit${pullCount !== 1 ? "s" : ""} from remote`,
        badge: `↓${pullCount}`,
        variant: "default",
        isPending: isPullPending,
      }
    }

    if (syncActionKind === "push") {
      return {
        label: "Push",
        pendingLabel: "Pushing...",
        icon: <ArrowUp className="size-3.5" />,
        handler: handlePush,
        tooltip: `Push ${pushCount} commit${pushCount !== 1 ? "s" : ""} to remote`,
        badge: `↑${pushCount}`,
        variant: "default",
        isPending: isPushPending,
      }
    }

    if (pr) {
      return {
        label: "Open PR",
        icon: <ExternalLinkIcon className="size-3.5" />,
        handler: handleOpenPR,
        tooltip: `Open Pull Request #${pr.number}`,
        variant: "ghost",
      }
    }

    if (hasUpstream && !pr) {
      if (aheadOfDefault > 0 && !isDefaultBranch && onCreatePr) {
        return {
          label: "Create PR",
          pendingLabel: "Creating...",
          icon: <GitPullRequest className="size-3.5" />,
          handler: onCreatePr,
          tooltip: `Create Pull Request (${aheadOfDefault} commit${aheadOfDefault !== 1 ? "s" : ""} ahead of ${branchData?.defaultBranch || "main"})`,
          badge: `↑${aheadOfDefault}`,
          variant: "default",
          isPending: isCreatingPr,
        }
      }
      return {
        label: "Fetch",
        pendingLabel: "Fetching...",
        icon: <IconFetch className="size-3.5" />,
        handler: handleFetch,
        tooltip: lastFetchTime ? `Last fetched ${displayTime}` : "Check for updates",
        variant: "ghost",
        isPending: isFetchPending,
      }
    }

    return {
      label: "Fetch",
      pendingLabel: "Fetching...",
      icon: <IconFetch className="size-3.5" />,
      handler: handleFetch,
      tooltip: "Check for updates",
      variant: "ghost",
      isPending: isFetchPending,
    }
  }

  const primaryAction = getPrimaryAction()

  const displayAction: ActionButton =
    isFetchPending && !primaryAction.isPending
      ? {
          label: "Fetching",
          pendingLabel: "Fetching...",
          icon: <IconFetch className="size-3.5" />,
          handler: () => {},
          tooltip: "Fetching from remote...",
          variant: primaryAction.variant,
          isPending: true,
        }
      : primaryAction

  return (
    <div className="relative flex items-center justify-between h-10 px-2 border-b border-border/50 bg-background flex-shrink-0">
      {isDesktop && !isFullscreen && (
        <div
          className="absolute inset-0 z-0"
          style={{
            WebkitAppRegion: "drag",
          }}
        />
      )}
      <div
        className="relative z-10 flex items-center gap-1 min-w-0 flex-shrink"
        style={{
          WebkitAppRegion: "no-drag",
        }}
      >
        <Button
          variant="ghost"
          size="sm"
          className="h-6 w-6 p-0 flex-shrink-0 hover:bg-foreground/10"
          onClick={onClose}
        >
          {displayMode === "side-peek" ? (
            <IconCloseSidebarRight className="size-4 text-muted-foreground" />
          ) : (
            <X className="size-4 text-muted-foreground" />
          )}
        </Button>

        {onDisplayModeChange && (
          <DiffViewModeSwitcher mode={displayMode} onModeChange={onDisplayModeChange} />
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button className="h-6 px-2 gap-1 text-xs font-medium min-w-0 flex items-center rounded-md hover:bg-foreground/10 transition-colors">
              <LuGitBranch className="size-3.5 shrink-0 opacity-70" />
              <span className="truncate max-w-[120px] text-foreground">
                {currentBranch || "No branch"}
              </span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-56">
            {(branchData?.local ?? []).map((b) => (
              <DropdownMenuItem
                key={b.branch}
                onClick={() => {
                  if (b.branch !== currentBranch) {
                    checkoutMutation.mutate({ worktreePath, branch: b.branch })
                  }
                }}
                className={cn("text-xs", b.branch === currentBranch && "bg-accent")}
              >
                <LuGitBranch className="mr-2 size-3.5" />
                <span className="truncate">{b.branch}</span>
                {b.branch === branchData?.defaultBranch && (
                  <span className="ml-auto text-[10px] text-muted-foreground">default</span>
                )}
              </DropdownMenuItem>
            ))}
            {(branchData?.local?.length ?? 0) > 0 && <DropdownMenuSeparator />}
            <DropdownMenuItem onClick={() => setCreateBranchOpen(true)} className="text-xs">
              <LuGitBranch className="mr-2 size-3.5" />
              Create new branch...
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <CreateBranchDialog
          open={createBranchOpen}
          onOpenChange={setCreateBranchOpen}
          projectPath={worktreePath}
          branches={dialogBranches}
          defaultBranch={branchData?.defaultBranch ?? currentBranch}
          switchAfterCreate
          onBranchCreated={() => {
            setCreateBranchOpen(false)
            refreshBranches()
          }}
        />

        {pr && (
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <a
                href={pr.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 h-6 px-2 rounded-md hover:bg-foreground/10 transition-colors"
              >
                <PRIcon state={pr.state} className="size-3.5" />
                <span className="text-xs text-muted-foreground font-mono">#{pr.number}</span>
              </a>
            </ContextMenuTrigger>
            <ContextMenuContent>
              <ContextMenuItem onClick={handleOpenPR} className="text-xs">
                Open in browser
              </ContextMenuItem>
              <ContextMenuItem onClick={handleCopyPRLink} className="text-xs">
                Copy link
              </ContextMenuItem>
            </ContextMenuContent>
          </ContextMenu>
        )}
      </div>

      <div
        className="relative z-10 flex items-center gap-1 flex-shrink-0"
        style={{
          WebkitAppRegion: "no-drag",
        }}
      >
        {showReviewButton && diffStats.hasChanges && onReview && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                onClick={onReview}
                disabled={isReviewing}
                className="h-6 px-2 gap-1 text-xs hover:bg-foreground/10"
              >
                {isReviewing ? (
                  <IconSpinner className="size-3.5" />
                ) : (
                  <IconReview className="size-3.5" />
                )}
                <span>Review</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">Review changes with AI</TooltipContent>
          </Tooltip>
        )}

        {displayAction.label === "Fetch" ||
        displayAction.label === "Fetching" ||
        displayAction.label === "Open PR" ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                onClick={displayAction.handler}
                disabled={displayAction.isPending || displayAction.disabled}
                className={cn(
                  "inline-flex items-center justify-center whitespace-nowrap text-sm font-medium transition-colors",
                  "outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary/70",
                  "disabled:pointer-events-none disabled:opacity-50",
                  "h-6 px-2 gap-1 text-xs rounded-md focus:z-10 overflow-hidden",
                  "transition-all duration-200 ease-out",
                  displayAction.variant === "default"
                    ? "bg-primary text-primary-foreground hover:bg-primary/90 shadow-[0_0_0_0.5px_rgb(23,23,23),inset_0_0_0_1px_rgba(255,255,255,0.14)] dark:shadow-[0_0_0_0.5px_rgb(23,23,23),inset_0_0_0_1px_rgba(0,0,0,0.14)]"
                    : "hover:bg-accent hover:text-accent-foreground",
                )}
              >
                <span className="flex items-center gap-1 transition-opacity duration-150 min-w-0">
                  {displayAction.isPending ? (
                    <>
                      <IconSpinner className="size-3.5 ml-0.5 shrink-0" />
                      {displayAction.pendingLabel && (
                        <span className="mr-0.5 truncate">{displayAction.pendingLabel}</span>
                      )}
                      {displayAction.badge && (
                        <span className="text-[10px] bg-primary-foreground/20 px-1.5 py-0.5 rounded font-medium ml-1 shrink-0">
                          {displayAction.badge}
                        </span>
                      )}
                    </>
                  ) : (
                    <>
                      <span className="shrink-0">{displayAction.icon}</span>
                      {displayAction.label && (
                        <span className="truncate">{displayAction.label}</span>
                      )}
                      {displayAction.badge && (
                        <span className="text-[10px] bg-primary-foreground/20 px-1.5 py-0.5 rounded font-medium ml-1 shrink-0">
                          {displayAction.badge}
                        </span>
                      )}
                    </>
                  )}
                </span>
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom">{displayAction.tooltip}</TooltipContent>
          </Tooltip>
        ) : (
          <div className="inline-flex -space-x-px rounded-md">
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  onClick={displayAction.handler}
                  disabled={displayAction.isPending || displayAction.disabled}
                  className={cn(
                    "inline-flex items-center justify-center whitespace-nowrap text-sm font-medium transition-colors",
                    "outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary/70",
                    "disabled:pointer-events-none disabled:opacity-50",
                    "h-6 px-2 gap-1 text-xs rounded-l-md rounded-r-none focus:z-10 overflow-hidden",
                    "transition-all duration-200 ease-out",
                    displayAction.variant === "default"
                      ? "bg-primary text-primary-foreground hover:bg-primary/90 shadow-[0_0_0_0.5px_rgb(23,23,23),inset_0_0_0_1px_rgba(255,255,255,0.14)] dark:shadow-[0_0_0_0.5px_rgb(23,23,23),inset_0_0_0_1px_rgba(0,0,0,0.14)]"
                      : "hover:bg-accent hover:text-accent-foreground",
                  )}
                >
                  <span className="flex items-center gap-1 transition-opacity duration-150 min-w-0">
                    {displayAction.isPending ? (
                      <>
                        <IconSpinner className="size-3.5 ml-0.5 shrink-0" />
                        {displayAction.pendingLabel && (
                          <span className="mr-0.5 truncate">{displayAction.pendingLabel}</span>
                        )}
                        {displayAction.badge && (
                          <span className="text-[10px] bg-primary-foreground/20 px-1.5 py-0.5 rounded font-medium ml-1 shrink-0">
                            {displayAction.badge}
                          </span>
                        )}
                      </>
                    ) : (
                      <>
                        <span className="shrink-0">{displayAction.icon}</span>
                        {displayAction.label && (
                          <span className="truncate">{displayAction.label}</span>
                        )}
                        {displayAction.badge && (
                          <span className="text-[10px] bg-primary-foreground/20 px-1.5 py-0.5 rounded font-medium ml-1 shrink-0">
                            {displayAction.badge}
                          </span>
                        )}
                      </>
                    )}
                  </span>
                </button>
              </TooltipTrigger>
              <TooltipContent side="bottom">{displayAction.tooltip}</TooltipContent>
            </Tooltip>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant={displayAction.variant === "default" ? "default" : "ghost"}
                  size="sm"
                  disabled={displayAction.isPending}
                  className={cn(
                    "h-6 w-6 p-0 rounded-l-none rounded-r-md focus:z-10",
                    displayAction.variant === "ghost" &&
                      "hover:bg-accent hover:text-accent-foreground shadow-none",
                  )}
                  aria-label="More git options"
                >
                  <HiChevronDown className="size-3" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem
                  onClick={handleFetch}
                  disabled={isFetchPending}
                  className="text-xs"
                >
                  <HiArrowPath className={cn("mr-2 size-3.5", isFetchPending && "animate-spin")} />
                  <div className="flex-1">
                    <div>Fetch origin</div>
                    <div className="text-[10px] text-muted-foreground">
                      {lastFetchTime ? `Last fetched ${displayTime}` : "Check for updates"}
                    </div>
                  </div>
                </DropdownMenuItem>

                {hasUpstream && pullCount > 0 && (
                  <DropdownMenuItem
                    onClick={handleForcePush}
                    disabled={forcePushMutation.isPending}
                    className="text-xs data-[highlighted]:bg-red-500/15 data-[highlighted]:text-red-400 [&_div]:data-[highlighted]:text-red-400/70"
                  >
                    <IconForcePush className="mr-2 size-3.5" />
                    <div className="flex-1">
                      <div>Force push</div>
                      <div className="text-[10px] text-muted-foreground/70">
                        Overwrite remote (dangerous)
                      </div>
                    </div>
                  </DropdownMenuItem>
                )}

                {!isDefaultBranch && hasUpstream && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      onClick={() => handleMergeFromDefault(false)}
                      disabled={mergeFromDefaultMutation.isPending || behindDefault === 0}
                      className="text-xs"
                    >
                      <GitMerge className="mr-2 size-3.5" />
                      <div className="flex-1">
                        <div>Merge from {branchData?.defaultBranch || "main"}</div>
                        <div className="text-[10px] text-muted-foreground">
                          {behindDefault > 0
                            ? `${behindDefault} commit${behindDefault !== 1 ? "s" : ""} to merge`
                            : "Already up to date"}
                        </div>
                      </div>
                      {behindDefault > 0 && (
                        <span className="text-[10px] bg-muted px-1.5 py-0.5 rounded font-medium ml-2">
                          ↓{behindDefault}
                        </span>
                      )}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => handleMergeFromDefault(true)}
                      disabled={mergeFromDefaultMutation.isPending || behindDefault === 0}
                      className="text-xs"
                    >
                      <GitMerge className="mr-2 size-3.5" />
                      <div className="flex-1">
                        <div>Rebase on {branchData?.defaultBranch || "main"}</div>
                        <div className="text-[10px] text-muted-foreground">
                          {behindDefault > 0
                            ? `Replay on top of ${behindDefault} commit${behindDefault !== 1 ? "s" : ""}`
                            : "Already up to date"}
                        </div>
                      </div>
                      {behindDefault > 0 && (
                        <span className="text-[10px] bg-muted px-1.5 py-0.5 rounded font-medium ml-2">
                          ↓{behindDefault}
                        </span>
                      )}
                    </DropdownMenuItem>
                  </>
                )}

                {((hasUpstream &&
                  !pr &&
                  onCreatePr &&
                  !isDefaultBranch &&
                  primaryAction.label !== "Create PR") ||
                  (hasUpstream && !pr && onCreatePrWithAI && !isDefaultBranch) ||
                  pr ||
                  (hasPrNumber && isPrOpen && onMergePr)) && <DropdownMenuSeparator />}

                {hasUpstream &&
                  !pr &&
                  onCreatePr &&
                  !isDefaultBranch &&
                  primaryAction.label !== "Create PR" && (
                    <DropdownMenuItem
                      onClick={onCreatePr}
                      disabled={isCreatingPr || aheadOfDefault === 0}
                      className="text-xs"
                    >
                      <GitPullRequest className="mr-2 size-3.5" />
                      <div className="flex-1">
                        <div>{isCreatingPr ? "Creating..." : "Create Pull Request"}</div>
                        {aheadOfDefault === 0 && (
                          <div className="text-[10px] text-muted-foreground">
                            No commits to merge into {branchData?.defaultBranch || "main"}
                          </div>
                        )}
                      </div>
                      {aheadOfDefault > 0 && (
                        <span className="text-[10px] bg-muted px-1.5 py-0.5 rounded font-medium ml-2">
                          ↑{aheadOfDefault}
                        </span>
                      )}
                    </DropdownMenuItem>
                  )}

                {hasUpstream && !pr && onCreatePrWithAI && !isDefaultBranch && (
                  <DropdownMenuItem
                    onClick={onCreatePrWithAI}
                    disabled={isCreatingPrWithAI}
                    className="text-xs"
                  >
                    <GitPullRequest className="mr-2 size-3.5" />
                    <div className="flex-1">
                      <div>{isCreatingPrWithAI ? "Creating..." : "Create PR with AI"}</div>
                      <div className="text-[10px] text-muted-foreground">
                        Let AI create and push PR
                      </div>
                    </div>
                  </DropdownMenuItem>
                )}

                {pr && primaryAction.label !== "Open PR" && (
                  <DropdownMenuItem onClick={handleOpenPR} className="text-xs">
                    <ExternalLinkIcon className="mr-2 size-3.5" />
                    <span>Open Pull Request #{pr.number}</span>
                  </DropdownMenuItem>
                )}

                {hasPrNumber && isPrOpen && onMergePr && !hasMergeConflicts && (
                  <DropdownMenuItem onClick={onMergePr} disabled={isMergingPr} className="text-xs">
                    <GitMerge className="mr-2 size-3.5" />
                    <span>{isMergingPr ? "Merging..." : "Merge Pull Request"}</span>
                  </DropdownMenuItem>
                )}

                {hasPrNumber && isPrOpen && hasMergeConflicts && onFixConflicts && (
                  <DropdownMenuItem
                    onClick={onFixConflicts}
                    className="text-xs text-yellow-600 dark:text-yellow-500"
                  >
                    <GitMerge className="mr-2 size-3.5" />
                    <span>Fix Merge Conflicts</span>
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}

        {showViewModeToggle && onViewModeChange && (
          <div className="inline-flex rounded-md border border-input">
            <Button
              variant={viewMode === "split" ? "secondary" : "ghost"}
              size="sm"
              onClick={() => onViewModeChange("split")}
              className={cn(
                "h-6 w-6 p-0 rounded-r-none border-0",
                viewMode !== "split" && "hover:bg-foreground/10",
              )}
              title="Split view"
            >
              <Columns2 className="size-3.5" />
            </Button>
            <Button
              variant={viewMode === "unified" ? "secondary" : "ghost"}
              size="sm"
              onClick={() => onViewModeChange("unified")}
              className={cn(
                "h-6 w-6 p-0 rounded-l-none border-0 border-l border-input",
                viewMode !== "unified" && "hover:bg-foreground/10",
              )}
              title="Unified view"
            >
              <Rows2 className="size-3.5" />
            </Button>
          </div>
        )}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 w-6 p-0 flex-shrink-0 hover:bg-foreground/10"
            >
              <MoreHorizontal className="size-4 text-muted-foreground" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            {!showReviewButton && diffStats.hasChanges && onReview && (
              <DropdownMenuItem onClick={onReview} disabled={isReviewing} className="text-xs">
                <IconReview className="mr-2 size-3.5" />
                <span>{isReviewing ? "Reviewing..." : "Review changes"}</span>
              </DropdownMenuItem>
            )}

            {!showReviewButton && diffStats.hasChanges && onReview && <DropdownMenuSeparator />}

            {onRefresh && (
              <DropdownMenuItem onClick={onRefresh} className="text-xs">
                <RefreshCw className="mr-2 size-3.5" />
                <span>Refresh diff view</span>
              </DropdownMenuItem>
            )}

            {onRefresh && !showViewModeToggle && onViewModeChange && <DropdownMenuSeparator />}

            {!showViewModeToggle && onViewModeChange && (
              <>
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger className="text-xs">
                    <Eye className="mr-2 size-3.5" />
                    <span>View</span>
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuItem
                      onClick={() => onViewModeChange("split")}
                      className={cn("text-xs", viewMode === "split" && "bg-muted")}
                    >
                      <Columns2 className="mr-2 size-3.5" />
                      <span>Split view</span>
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      onClick={() => onViewModeChange("unified")}
                      className={cn("text-xs", viewMode === "unified" && "bg-muted")}
                    >
                      <Rows2 className="mr-2 size-3.5" />
                      <span>Unified view</span>
                    </DropdownMenuItem>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuSeparator />
              </>
            )}

            {onExpandAll && (
              <DropdownMenuItem onClick={onExpandAll} className="text-xs">
                <ChevronsUpDown className="mr-2 size-3.5" />
                <span>Expand all</span>
              </DropdownMenuItem>
            )}
            {onCollapseAll && (
              <DropdownMenuItem onClick={onCollapseAll} className="text-xs">
                <ChevronsDownUp className="mr-2 size-3.5" />
                <span>Collapse all</span>
              </DropdownMenuItem>
            )}

            {(onMarkAllViewed || onMarkAllUnviewed) && (onExpandAll || onCollapseAll) && (
              <DropdownMenuSeparator />
            )}
            {onMarkAllViewed && (
              <DropdownMenuItem onClick={onMarkAllViewed} className="text-xs">
                <Check className="mr-2 size-3.5" />
                <span>Mark all as viewed</span>
              </DropdownMenuItem>
            )}
            {onMarkAllUnviewed && viewedCount > 0 && (
              <DropdownMenuItem onClick={onMarkAllUnviewed} className="text-xs">
                <Square className="mr-2 size-3.5" />
                <span>Mark all as unviewed</span>
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  )
})
