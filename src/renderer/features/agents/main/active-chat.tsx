import { ChatTranscriptMessages } from "./chat-transcript-messages"
;("use client")
import { parseMessageReply } from "../../../../shared/message-replies"
import {
  latestStoppedChatPromptId,
  markStoppedChatTurns,
} from "../../../../shared/stopped-chat-turn"
import { textContextMention } from "../lib/queue-utils"
import {
  ChatFilesTrigger,
  ChatWorkersTrigger,
  InterruptedWorkerNotice,
  SideQuestionTrigger,
  SideQuestionWorkspace,
} from "./side-question-panel"
import { MessageReplyContext } from "./message-reply-context"

import { stripEmojis } from "../../../components/chat-markdown-renderer"
import { formatModelDisplayName } from "../../../../shared/model-catalog"
import { Button } from "../../../components/ui/button"
import {
  AgentIcon,
  AttachIcon,
  CheckIcon,
  ClaudeCodeIcon,
  CollapseIcon,
  CopyIcon,
  CursorIcon,
  DiffIcon,
  ExpandIcon,
  IconCloseSidebarRight,
  IconOpenSidebarRight,
  IconSpinner,
  UnarchiveIcon,
} from "../../../components/ui/icons"
import { Kbd } from "../../../components/ui/kbd"
import { PromptInput, PromptInputActions } from "../../../components/ui/prompt-input"
import { ResizableSidebar } from "../../../components/ui/resizable-sidebar"
import { Tooltip, TooltipContent, TooltipTrigger } from "../../../components/ui/tooltip"
// e2b API routes are used instead of useSandboxManager for agents
import { ResizableBottomPanel } from "@/components/ui/resizable-bottom-panel"
import { Chat, useChat } from "@ai-sdk/react"
import { atom, useAtom, useAtomValue, useSetAtom } from "jotai"
import { ArrowDown, ChevronDown, GitFork, ListTree, TerminalSquare } from "lucide-react"
import { AnimatePresence, motion } from "motion/react"
import {
  createContext,
  lazy,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { createPortal, flushSync } from "react-dom"
import { toast } from "sonner"
import { useShallow } from "zustand/react/shallow"
import type { FileStatus } from "../../../../shared/changes-types"
import { ChatTranscriptOverview } from "./chat-transcript-overview"
import { buildTranscriptTurns, type TranscriptMarker } from "./chat-transcript-overview-model"
import {
  hydrateChatFromPersistedMessages,
  sanitizePersistedHarnessMessages,
  shouldAutoGenerateInitialResponse,
} from "./chat-message-hydration"
import { createPersistedMessageCache } from "./persisted-message-cache"
import { normalizePersistedMessages } from "./normalize-persisted-messages"
import { presentRunError, shouldShowPersistedRunFailure } from "./run-error-presentation"
import {
  MAX_ATTACHMENT_BYTES,
  normalizeNonImageAttachmentMimeType,
} from "../../../../shared/attachment-mime"
import { getQueryClient } from "../../../contexts/TRPCProvider"
import { trackMessageSent } from "../../../lib/analytics"
import {
  chatAutoTaggingConfidenceAtom,
  chatAutoTaggingEnabledAtom,
  chatSourceModeAtom,
  chatTitleGenerationEnabledAtom,
  chatTitleStyleAtom,
  defaultAgentModeAtom,
  isDesktopAtom,
  isFullscreenAtom,
  localModelEndpointAtom,
  selectedLocalModelIdAtom,
  sessionInfoAtom,
  selectedOllamaModelAtom,
  soundNotificationsEnabledAtom,
} from "../../../lib/atoms"
import { useFileChangeListener, useGitWatcher } from "../../../lib/hooks/use-file-change-listener"
import { useRemoteChat } from "../../../lib/hooks/use-remote-chats"
import { getResolvedHotkey, useResolvedHotkeyDisplay } from "../../../lib/hotkeys"
import { appStore } from "../../../lib/jotai-store"
import { api } from "../../../lib/mock-api"
import { recordAppAction } from "../../../lib/app-action-history"
import { matchesHotkey } from "../lib/agents-hotkeys-manager"
import { getSteerableRun } from "../lib/direct-runtime-chat-transport"
import { trpc, trpcClient } from "../../../lib/trpc"
import { prepareReplyAudio } from "../../../lib/prepare-reply-audio"
import { stopManagedSpeech } from "../../../lib/speech-playback"
import { cn } from "../../../lib/utils"
import { hotPathConsole as console } from "../../../lib/hot-path-console"
import { getPlatform, isDesktopApp } from "../../../lib/utils/platform"
import { ChangesPanel } from "../../changes"
import { useCommitActions } from "../../changes/components/commit-input"
import { DiffCenterPeekDialog } from "../../changes/components/diff-center-peek-dialog"
import { DiffFullPageView } from "../../changes/components/diff-full-page-view"
import { DiffSidebarHeader } from "../../changes/components/diff-sidebar-header"
import { usePushAction } from "../../changes/hooks/use-push-action"
import { getStatusIndicator } from "../../changes/utils/status"
import {
  detailsSidebarOpenAtomFamily,
  unifiedSidebarEnabledAtom,
  widgetVisibilityAtomFamily,
} from "../../details-sidebar/atoms"
import {
  terminalBottomHeightAtom,
  terminalDisplayModeAtom,
  terminalSidebarOpenAtomFamily,
} from "../../terminal/atoms"
import { getTerminalScopeKey } from "../../terminal/utils"
import {
  agentsChangesPanelCollapsedAtom,
  agentsChangesPanelWidthAtom,
  agentsDiffSidebarWidthAtom,
  agentsPlanSidebarWidthAtom,
  agentsPreviewSidebarOpenAtomFamily,
  agentsPreviewSidebarWidthAtom,
  agentsSubChatsSidebarModeAtom,
  openAgentChatIdsAtom,
  agentsSubChatUnseenChangesAtom,
  agentsUnseenChangesAtom,
  clearLoading,
  compactingSubChatsAtom,
  currentPlanPathAtomFamily,
  diffActiveTabAtom,
  diffSidebarOpenAtomFamily,
  diffViewDisplayModeAtom,
  expiredUserQuestionsAtom,
  fileViewerDisplayModeAtom,
  fileViewerOpenAtomFamily,
  fileViewerSidebarWidthAtom,
  filteredDiffFilesAtom,
  filteredSubChatIdAtom,
  isCreatingPrAtom,
  justCreatedIdsAtom,
  lastMessagedProjectIdAtom,
  loadingSubChatsAtom,
  claudeModelForLaunch,
  pendingAuthRetryMessageAtom,
  pendingBuildPlanSubChatIdAtom,
  pendingConflictResolutionMessageAtom,
  pendingChatHistoryAtom,
  pendingMentionAtom,
  pendingPlanApprovalsAtom,
  pendingInitialGenerationIdsAtom,
  pendingPrMessageAtom,
  pendingReviewMessageAtom,
  pendingUserQuestionsAtom,
  planEditRefetchTriggerAtomFamily,
  planSidebarOpenAtomFamily,
  QUESTIONS_SKIPPED_MESSAGE,
  SUBCHATS_SIDEBAR_PANEL_ENABLED,
  selectedAgentChatIdAtom,
  lastSelectedAgentIdAtom,
  antigravityModelSelectionsAtom,
  selectedCommitAtom,
  selectedDiffFilePathAtom,
  setLoading,
  subChatFilesAtom,
  agentsSidebarOpenAtom,
  subChatCodexModelIdAtomFamily,
  initializeSubChatModelAtom,
  subChatClaudeEffortAtomFamily,
  subChatReasoningEnabledAtomFamily,
  subChatCodexReasoningAtomFamily,
  subChatCursorModelIdAtomFamily,
  subChatOpencodeModelsAtomFamily,
  subChatModelIdAtomFamily,
  subChatModeAtomFamily,
  selectedTargetWorktreePathAtomFamily,
  suppressInputFocusAtom,
  undoStackAtom,
  workspaceDiffCacheAtomFamily,
  type AgentMode,
  type SelectedCommit,
} from "../atoms"
import { BUILTIN_SLASH_COMMANDS } from "../commands"
import { AgentSendButton } from "../components/agent-send-button"
import type { AgentProviderId } from "../components/agent-model-selector"
import { OpenLocallyDialog } from "../components/open-locally-dialog"
import { PreviewSetupHoverCard } from "../components/preview-setup-hover-card"
import type { TextSelectionSource } from "../context/text-selection-context"
import { normalizeChatMode, type ChatMode } from "../../../../shared/chat-mode"
import { TextSelectionProvider } from "../context/text-selection-context"
import { ChatDiscussionSurface } from "../../discussions/discussion-surfaces"
import { useAgentsFileUpload, type UploadedImage } from "../hooks/use-agents-file-upload"
import { useAutoImport } from "../hooks/use-auto-import"
import { useChangedFilesTracking } from "../hooks/use-changed-files-tracking"
import { useDesktopNotifications } from "../hooks/use-desktop-notifications"
import { useFocusInputOnEnter } from "../hooks/use-focus-input-on-enter"
import { useHaptic } from "../hooks/use-haptic"
import { usePastedTextFiles, type PastedTextFile } from "../hooks/use-pasted-text-files"
import { useTextContextSelection } from "../hooks/use-text-context-selection"
import { useToggleFocusOnCmdEsc } from "../hooks/use-toggle-focus-on-cmd-esc"
import { ACPChatTransport } from "../lib/acp-chat-transport"
import { handleAgentInputChunk, toPendingAgentInput } from "../lib/agent-input-transport"
import { CursorChatTransport } from "../lib/cursor-chat-transport"
import { copyChat } from "../lib/export-chat"
import { clearSubChatDraft, getSubChatDraftFull } from "../lib/drafts"
import { IPCChatTransport } from "../lib/ipc-chat-transport"
import { LocalModelChatTransport } from "../lib/local-model-chat-transport"
import { OpencodeChatTransport } from "../lib/opencode-chat-transport"
import { resolveProjectAccentColor } from "../lib/open-chat-tabs"
import { resolveCanonicalConversationId } from "../lib/canonical-conversation"
import { markChatSeen, markChatUnseen } from "../lib/chat-unseen-state"
import { resolveLocalFolder } from "../lib/resolve-local-folder"
import {
  buildQueuedMessageParts,
  createQueueItem,
  createTextPreview,
  generateQueueId,
  toQueuedFile,
  toQueuedImage,
  toQueuedTextContext,
  toQueuedDiffTextContext,
  toQueuedPastedText,
  type DiffTextContext,
  type SelectedTextContext,
} from "../lib/queue-utils"
import { upsertChatInSidebarOrder } from "../lib/chat-cache-order"
import { RemoteChatTransport } from "../lib/remote-chat-transport"
import { latestAssistantUsesDirectRuntime } from "../lib/runtime-text-chat-chunks"
import { FileOpenProvider, MENTION_PREFIXES, type AgentsMentionsEditorHandle } from "../mentions"
import { ChatSearchBar, chatSearchCurrentMatchAtom, SearchHighlightProvider } from "../search"
import { agentChatStore } from "../stores/agent-chat-store"
import { EMPTY_QUEUE, useMessageQueueStore } from "../stores/message-queue-store"
import { isRollingBackAtom, syncMessagesWithStatusAtom } from "../stores/message-store"
import { clearSubChatRuntimeCaches } from "../stores/sub-chat-runtime-cleanup"
import { useStreamingStatusStore } from "../stores/streaming-status-store"
import {
  readWorkbenchScrollPosition,
  writeWorkbenchScrollPosition,
} from "../workbench/chat-workbench-presentation-state"
import {
  AgentSubChatStoreScope,
  clearAgentSubChatStoreProjection,
  projectAgentSubChatStore,
  useAgentSubChatStore,
  useAgentSubChatStoreApi,
  type SubChatMeta,
} from "../stores/sub-chat-store"
import {
  diffViewModeAtom,
  splitUnifiedDiffByFile,
  type DiffViewMode,
  type ParsedDiffFile,
} from "../ui/agent-diff-model"
import { type AgentDiffViewRef, type DiffStats } from "../ui/agent-diff-view"
import { resolveContextUsage } from "../ui/agent-context-usage"
import { resolveChatTokenUsage, type AgentMessageMetadata } from "../ui/agent-message-usage"
import { AgentQueueIndicator } from "../ui/agent-queue-indicator"
import { isPlanFile } from "../ui/agent-tool-utils"
import { AgentInputDialog, useAgentInputDisclosure } from "../ui/agent-input-dialog"
import { useDictationSession } from "../voice/dictation-session"
import { AgentsHeaderControls } from "../ui/agents-header-controls"
import { ChatTitleEditor } from "../ui/chat-title-editor"
import { getHarnessChipMeta } from "../constants"
import { MobileChatHeader, MobileChatHeaderActions } from "../ui/mobile-chat-header"
import { QuickCommentInput } from "../ui/quick-comment-input"
import { SubChatSelector } from "../ui/sub-chat-selector"
import { SubChatStatusCard } from "../ui/sub-chat-status-card"
import { SplitViewContainer } from "../ui/split-view-container"
import { TextSelectionPopover } from "../ui/text-selection-popover"
import {
  markNewChatPhase,
  observeFirstVisibleNewChatText,
  startupTraceEnabled,
} from "../lib/new-chat-performance"
import { autoRenameAgentChat } from "../utils/auto-rename"
import { ChatTitleSuggestion } from "../ui/chat-title-suggestion"
import { useAcknowledgeChatAttention } from "../ui/chat-status-indicators"
import { isUntitledChatName } from "../../../../shared/chat-title"
import {
  generateCommitToPrMessage,
  generatePrMessage,
  generateReviewMessage,
} from "../utils/pr-message"
import { ChatInputArea } from "./chat-input-area"
import type { MessageVirtualizerHandle } from "./isolated-messages-section"
import { DropdownMenuItem } from "../../../components/ui/dropdown-menu"
import { ChatRuntimeActivity } from "../runtime-activity/chat-runtime-activity"
import { RemoteCancelApprovalDialog } from "../ui/remote-cancel-approval-dialog"
import { RuntimeActivityFixtureControls } from "../runtime-activity/runtime-activity-fixture-controls"
// import { selectedTeamIdAtom } from "@/lib/atoms/team"
const selectedTeamIdAtom = atom<string | null>(null)
const markResponseUnseenAtom = atom(null, (_get, set, chatId: string, subChatId: string) => {
  set(agentsSubChatUnseenChangesAtom, (current) => markChatUnseen(current, subChatId))
  set(agentsUnseenChangesAtom, (current) => markChatUnseen(current, chatId))
})
const AgentDiffView = lazy(() =>
  import("../ui/agent-diff-view").then((module) => ({ default: module.AgentDiffView })),
)
const AgentPreview = lazy(() =>
  import("../ui/agent-preview").then((module) => ({ default: module.AgentPreview })),
)
const AgentPlanSidebar = lazy(() =>
  import("../ui/agent-plan-sidebar").then((module) => ({ default: module.AgentPlanSidebar })),
)
const DetailsSidebar = lazy(() =>
  import("../../details-sidebar/details-sidebar").then((module) => ({
    default: module.DetailsSidebar,
  })),
)
const FileViewerSidebar = lazy(() =>
  import("../../file-viewer/components/file-viewer-sidebar").then((module) => ({
    default: module.FileViewerSidebar,
  })),
)
const TerminalSidebar = lazy(() =>
  import("../../terminal/terminal-sidebar").then((module) => ({
    default: module.TerminalSidebar,
  })),
)
const TerminalBottomPanelContent = lazy(() =>
  import("../../terminal/terminal-sidebar").then((module) => ({
    default: module.TerminalBottomPanelContent,
  })),
)
const CHAT_METADATA_STALE_TIME = 30_000
const persistedMessageCache = createPersistedMessageCache<unknown>({
  parse: JSON.parse,
  normalize: normalizePersistedMessages,
})
const persistedHydrationIdentities = new Map<string, unknown>()
// import type { PlanType } from "@/lib/config/subscription-plans"
type PlanType = string

// Module-level scroll position cache (per subChatId, session-only)
// Stores { scrollTop, scrollHeight, wasAtBottom } so we can restore position on tab switch
const scrollPositionCache = new Map<
  string,
  { scrollTop: number; scrollHeight: number; wasAtBottom: boolean }
>()
const mountedChatViewInnerCounts = new Map<string, number>()
const pendingSubChatCleanupTimers = new Map<string, ReturnType<typeof setTimeout>>()

function clearRuntimeCachesForSubChat(subChatId: string) {
  clearSubChatRuntimeCaches(subChatId)
  persistedMessageCache.delete(subChatId)
  persistedHydrationIdentities.delete(subChatId)
  scrollPositionCache.delete(subChatId)
}

// Releasing a sub-chat on unmount also drops its Chat instance and its parsed
// transcript identity, so A -> B -> A had to reparse a possibly huge transcript
// synchronously. Keep a few most-recently-viewed idle sub-chats resident and
// evict past that window, which bounds memory without thrashing tab switches.
const RETAINED_IDLE_SUB_CHATS = 3
const idleSubChatLru: string[] = []

function isSubChatReleasable(subChatId: string): boolean {
  if ((mountedChatViewInnerCounts.get(subChatId) ?? 0) > 0) return false
  if (useStreamingStatusStore.getState().isStreaming(subChatId)) return false
  if ((useMessageQueueStore.getState().queues[subChatId]?.length ?? 0) > 0) return false
  return true
}

function forgetIdleSubChat(subChatId: string) {
  const index = idleSubChatLru.indexOf(subChatId)
  if (index !== -1) idleSubChatLru.splice(index, 1)
}

/** A sub-chat became visible again: it is live, not a retention candidate. */
function markSubChatLive(subChatId: string) {
  forgetIdleSubChat(subChatId)
}

/**
 * Mark a sub-chat idle and release whatever falls out of the retention window.
 * Callers do not need to pre-check liveness: eviction re-checks at eviction time.
 */
function retireSubChat(subChatId: string) {
  forgetIdleSubChat(subChatId)
  idleSubChatLru.push(subChatId)

  while (idleSubChatLru.length > RETAINED_IDLE_SUB_CHATS) {
    const oldest = idleSubChatLru.shift()!
    // A sub-chat that became live again is simply no longer a candidate.
    if (!isSubChatReleasable(oldest)) continue
    agentChatStore.delete(oldest)
    clearRuntimeCachesForSubChat(oldest)
  }
}

import.meta.hot?.dispose(() => {
  persistedMessageCache.clear()
  persistedHydrationIdentities.clear()
  scrollPositionCache.clear()
  for (const timer of pendingSubChatCleanupTimers.values()) clearTimeout(timer)
  pendingSubChatCleanupTimers.clear()
  mountedChatViewInnerCounts.clear()
  idleSubChatLru.length = 0
})

function getScrollToLatestThreshold(container: HTMLElement) {
  return Math.max(50, container.clientHeight / 2)
}

function getDistanceFromScrollBottom(container: HTMLElement) {
  return Math.max(0, container.scrollHeight - container.scrollTop - container.clientHeight)
}

function StreamingCue({ compacting }: { compacting: boolean }) {
  return (
    <div className="flex items-center gap-2 px-1 py-2 text-sm text-muted-foreground" role="status">
      <span
        className="h-1.5 w-1.5 animate-pulse motion-reduce:animate-none rounded-full bg-blue-500"
        aria-hidden
      />
      <span>{compacting ? "Compacting…" : "Starting…"}</span>
    </div>
  )
}

function hasAssistantOutputForLatestTurn(messages: readonly any[]) {
  let lastUserIndex = -1
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") {
      lastUserIndex = index
      break
    }
  }
  return messages.slice(lastUserIndex + 1).some((message) => {
    if (message?.role !== "assistant") return false
    return (message.parts ?? []).some(
      (part: any) =>
        (part.type === "text" && typeof part.text === "string" && part.text.trim().length > 0) ||
        part.type?.startsWith("tool-") ||
        (part.type === "reasoning" && part.text?.trim()) ||
        part.type === "data-user-steer" ||
        part.type === "dynamic-tool",
    )
  })
}

import { utf8ToBase64, base64ToUtf8 } from "../utils/base64"

/** Wait for streaming to finish by subscribing to the status store.
 *  Includes a 30s safety timeout - if the store never transitions to "ready",
 *  the promise resolves anyway to prevent hanging the UI indefinitely. */
const STREAMING_READY_TIMEOUT_MS = 30_000

function waitForStreamingReady(subChatId: string): Promise<void> {
  return new Promise((resolve) => {
    if (!useStreamingStatusStore.getState().isStreaming(subChatId)) {
      resolve()
      return
    }

    const timeout = setTimeout(() => {
      console.warn(
        `[waitForStreamingReady] Timed out after ${STREAMING_READY_TIMEOUT_MS}ms for subChat ${subChatId.slice(-8)}, proceeding anyway`,
      )
      unsub()
      resolve()
    }, STREAMING_READY_TIMEOUT_MS)

    const unsub = useStreamingStatusStore.subscribe(
      (state) => state.statuses[subChatId],
      (status) => {
        if (status === "ready" || status === undefined) {
          clearTimeout(timeout)
          unsub()
          resolve()
        }
      },
    )
  })
}

// Exploring tools - these get grouped when 2+ consecutive
const EXPLORING_TOOLS = new Set([
  "tool-Read",
  "tool-Grep",
  "tool-Glob",
  "tool-WebSearch",
  "tool-WebFetch",
])

// Group consecutive exploring tools into exploring-group
function groupExploringTools(parts: any[], nestedToolIds: Set<string>): any[] {
  const result: any[] = []
  let currentGroup: any[] = []

  for (const part of parts) {
    // Skip nested tools - they shouldn't be grouped, they render inside parent
    const isNested = part.toolCallId && nestedToolIds.has(part.toolCallId)

    if (EXPLORING_TOOLS.has(part.type) && !isNested) {
      currentGroup.push(part)
    } else {
      // Flush group if 3+
      if (currentGroup.length >= 3) {
        result.push({ type: "exploring-group", parts: currentGroup })
      } else {
        result.push(...currentGroup)
      }
      currentGroup = []
      result.push(part)
    }
  }
  // Flush remaining
  if (currentGroup.length >= 3) {
    result.push({ type: "exploring-group", parts: currentGroup })
  } else {
    result.push(...currentGroup)
  }
  return result
}

// Get the ID of the first sub-chat by creation date
function getFirstSubChatId(
  subChats: Array<{ id: string; created_at?: Date | string | null }> | undefined,
): string | null {
  if (!subChats?.length) return null
  const sorted = [...subChats].sort(
    (a, b) =>
      (a.created_at ? new Date(a.created_at).getTime() : 0) -
      (b.created_at ? new Date(b.created_at).getTime() : 0),
  )
  return sorted[0]?.id ?? null
}

// Layout constants for chat header and sticky messages
const CHAT_LAYOUT = {
  // Padding top for chat content
  paddingTopSidebarOpen: "pt-12", // When sidebar open (absolute header overlay)
  paddingTopSidebarClosed: "pt-4", // When sidebar closed (regular header)
  paddingTopMobile: "pt-14", // Mobile has header
  // Leave breathing room between floating prompts and the conversation header divider.
  stickyTopSidebarOpen: "top-2",
  stickyTopSidebarClosed: "top-2",
  stickyTopMobile: "top-2",
  // Header padding when absolute
  headerPaddingSidebarOpen: "pt-2.5 pb-12 px-3 pl-2",
  headerPaddingSidebarClosed: "p-2 pt-1.5",
} as const

// Codex icon (OpenAI style)
const CodexIcon = (props: React.SVGProps<SVGSVGElement>) => (
  <svg viewBox="0 0 24 24" fill="currentColor" {...props}>
    <path d="M22.282 9.821a5.985 5.985 0 0 0-.516-4.91 6.046 6.046 0 0 0-6.51-2.9A6.065 6.065 0 0 0 4.981 4.18a5.985 5.985 0 0 0-3.998 2.9 6.046 6.046 0 0 0 .743 7.097 5.98 5.98 0 0 0 .51 4.911 6.051 6.051 0 0 0 6.515 2.9A5.985 5.985 0 0 0 13.26 24a6.056 6.056 0 0 0 5.772-4.206 5.99 5.99 0 0 0 3.997-2.9 6.056 6.056 0 0 0-.747-7.073zM13.26 22.43a4.476 4.476 0 0 1-2.876-1.04l.141-.081 4.779-2.758a.795.795 0 0 0 .392-.681v-6.737l2.02 1.168a.071.071 0 0 1 .038.052v5.583a4.504 4.504 0 0 1-4.494 4.494zM3.6 18.304a4.47 4.47 0 0 1-.535-3.014l.142.085 4.783 2.759a.771.771 0 0 0 .78 0l5.843-3.369v2.332a.08.08 0 0 1-.033.062L9.74 19.95a4.5 4.5 0 0 1-6.14-1.646zM2.34 7.896a4.485 4.485 0 0 1 2.366-1.973V11.6a.766.766 0 0 0 .388.676l5.815 3.355-2.02 1.168a.076.076 0 0 1-.071 0l-4.83-2.786A4.504 4.504 0 0 1 2.34 7.872zm16.597 3.855l-5.833-3.387L15.119 7.2a.076.076 0 0 1 .071 0l4.83 2.791a4.494 4.494 0 0 1-.676 8.105v-5.678a.79.79 0 0 0-.407-.667zm2.01-3.023l-.141-.085-4.774-2.782a.776.776 0 0 0-.785 0L9.409 9.23V6.897a.066.066 0 0 1 .028-.061l4.83-2.787a4.5 4.5 0 0 1 6.68 4.66zm-12.64 4.135l-2.02-1.164a.08.08 0 0 1-.038-.057V6.075a4.5 4.5 0 0 1 7.375-3.453l-.142.08-4.778 2.758a.795.795 0 0 0-.393.681zm1.097-2.365l2.602-1.5 2.607 1.5v2.999l-2.597 1.5-2.607-1.5z" />
  </svg>
)

// Model options for Claude Code
const claudeModels = [
  { id: "opus", name: "Opus auto" },
  { id: "sonnet", name: "Sonnet auto" },
  { id: "haiku", name: "Haiku 4.5" },
]

// Agent providers
const agents = [
  { id: "claude-code", name: "Claude Code", hasModels: true },
  { id: "cursor-agent", name: "Cursor", hasModels: true },
  { id: "codex", name: "OpenAI Codex" },
]

// Helper function to get agent icon
const getAgentIcon = (agentId: string, className?: string) => {
  switch (agentId) {
    case "claude-code":
      return <ClaudeCodeIcon className={className} />
    case "cursor-agent":
      return <CursorIcon className={className} />
    case "codex":
      return <CodexIcon className={className} />
    default:
      return null
  }
}

// Copy button component with tooltip feedback (matches project style)
function CopyButton({ onCopy, isMobile = false }: { onCopy: () => void; isMobile?: boolean }) {
  const [copied, setCopied] = useState(false)
  const { trigger: triggerHaptic } = useHaptic()

  const handleCopy = () => {
    onCopy()
    triggerHaptic("medium")
    setCopied(true)
    setTimeout(() => setCopied(false), 2000)
  }

  return (
    <button
      onClick={handleCopy}
      aria-label="Copy message"
      title="Copy message"
      className="p-1.5 rounded-md transition-[background-color,transform] duration-150 ease-out hover:bg-accent active:scale-[0.97]"
    >
      <div className="relative w-3.5 h-3.5">
        <CopyIcon
          className={cn(
            "absolute inset-0 w-3.5 h-3.5 text-muted-foreground transition-[opacity,transform] duration-200 ease-out",
            copied ? "opacity-0 scale-50" : "opacity-100 scale-100",
          )}
        />
        <CheckIcon
          className={cn(
            "absolute inset-0 w-3.5 h-3.5 text-muted-foreground transition-[opacity,transform] duration-200 ease-out",
            copied ? "opacity-100 scale-100" : "opacity-0 scale-50",
          )}
        />
      </div>
    </button>
  )
}

// Isolated scroll-to-bottom button - uses own scroll listener to avoid re-renders of parent
const ScrollToBottomButton = memo(function ScrollToBottomButton({
  containerRef,
  onScrollToBottom,
  hasUnreadUpdate = false,
  hasStackedCards = false,
  subChatId,
  isActive = true,
  isSplitPane = false,
}: {
  containerRef: React.RefObject<HTMLElement | null>
  onScrollToBottom: () => void
  hasUnreadUpdate?: boolean
  hasStackedCards?: boolean
  subChatId?: string
  isActive?: boolean
  isSplitPane?: boolean
}) {
  const [isVisible, setIsVisible] = useState(false)
  const shouldMonitor = isActive || isSplitPane

  // Keep current monitoring state in ref for scroll event handler
  const shouldMonitorRef = useRef(shouldMonitor)
  shouldMonitorRef.current = shouldMonitor

  useEffect(() => {
    // Skip scroll monitoring for tabs that are not visible (keep-alive)
    if (!shouldMonitor) return

    const container = containerRef.current
    if (!container) return

    // RAF throttle to avoid setState on every scroll event
    let rafId: number | null = null
    let lastIsVisible: boolean | null = null

    const getShouldShow = () => {
      const scrollableBuffer = 4
      const isScrollable = container.scrollHeight > container.clientHeight + scrollableBuffer
      const isPastLatestThreshold =
        getDistanceFromScrollBottom(container) > getScrollToLatestThreshold(container)
      return isScrollable && isPastLatestThreshold
    }

    const checkVisibility = () => {
      // Skip if tab is not visible or RAF already pending
      if (!shouldMonitorRef.current || rafId !== null) return

      rafId = requestAnimationFrame(() => {
        rafId = null
        // Double-check current monitoring state in RAF callback
        if (!shouldMonitorRef.current) return

        const shouldShow = getShouldShow()

        // Only update state if value actually changed
        if (lastIsVisible !== shouldShow) {
          lastIsVisible = shouldShow
          setIsVisible(shouldShow)
        }
      })
    }

    // Check initial state after a short delay to allow scroll position to be set
    // This handles the case when entering a sub-chat that's scrolled to a specific position
    const timeoutId = setTimeout(() => {
      // Skip if tab is not visible
      if (!shouldMonitorRef.current) return

      // Direct check for initial state (no RAF needed)
      const shouldShow = getShouldShow()
      lastIsVisible = shouldShow
      setIsVisible(shouldShow)
    }, 50)

    const resizeObserver = new ResizeObserver(checkVisibility)
    resizeObserver.observe(container)
    const content = container.firstElementChild
    if (content) {
      resizeObserver.observe(content)
    }

    container.addEventListener("scroll", checkVisibility, { passive: true })
    return () => {
      clearTimeout(timeoutId)
      if (rafId !== null) cancelAnimationFrame(rafId)
      resizeObserver.disconnect()
      container.removeEventListener("scroll", checkVisibility)
    }
  }, [containerRef, subChatId, shouldMonitor])

  return (
    <AnimatePresence>
      {isVisible && (
        <Tooltip delayDuration={300}>
          <TooltipTrigger asChild>
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
              className="pointer-events-none absolute inset-x-0 z-20 px-2 transition-[bottom] duration-200"
              style={{
                bottom: hasStackedCards
                  ? "calc(var(--chat-input-height, 4rem) + 4.75rem)"
                  : "calc(var(--chat-input-height, 4rem) + 0.75rem)",
              }}
            >
              <div className="mx-auto flex max-w-2xl justify-center">
                <button
                  onClick={onScrollToBottom}
                  className={cn(
                    "pointer-events-auto flex w-fit max-w-[calc(100vw-2rem)] items-center gap-2 rounded-full bg-background border border-border px-3 py-2 text-sm shadow-md hover:bg-accent active:scale-[0.97] transition-colors duration-200",
                  )}
                  aria-label="Scroll to bottom"
                >
                  <ArrowDown className="h-4 w-4 text-muted-foreground" />
                  <span className="whitespace-nowrap">
                    {hasUnreadUpdate ? "New message ready" : "Latest messages"}
                  </span>
                </button>
              </div>
            </motion.div>
          </TooltipTrigger>
          <TooltipContent side="top">
            Scroll to bottom
            <span className="inline-flex items-center gap-0.5">
              <Kbd>⌘</Kbd>
              <Kbd>
                <ArrowDown className="h-3 w-3" />
              </Kbd>
            </span>
          </TooltipContent>
        </Tooltip>
      )}
    </AnimatePresence>
  )
})

// Collapsible steps component for intermediate content before final response
interface CollapsibleStepsProps {
  stepsCount: number
  children: React.ReactNode
  defaultExpanded?: boolean
}

function CollapsibleSteps({
  stepsCount,
  children,
  defaultExpanded = false,
}: CollapsibleStepsProps) {
  const [isExpanded, setIsExpanded] = useState(defaultExpanded)

  if (stepsCount === 0) return null

  return (
    <div className="mb-2" data-collapsible-steps="true">
      {/* Header row - styled like AgentToolCall with expand icon on right */}
      <div
        className="flex items-center justify-between rounded-md py-0.5 px-2 cursor-pointer hover:bg-muted/50 transition-colors"
        onClick={() => setIsExpanded(!isExpanded)}
      >
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <ListTree className="w-3.5 h-3.5 flex-shrink-0" />
          <span className="font-medium whitespace-nowrap">
            {stepsCount} {stepsCount === 1 ? "step" : "steps"}
          </span>
        </div>
        <button
          className="p-1 rounded-md hover:bg-accent transition-[background-color,transform] duration-150 ease-out active:scale-95"
          onClick={(e) => {
            e.stopPropagation()
            setIsExpanded(!isExpanded)
          }}
        >
          <div className="relative w-4 h-4">
            <ExpandIcon
              className={cn(
                "absolute inset-0 w-4 h-4 text-muted-foreground transition-[opacity,transform] duration-200 ease-out",
                isExpanded ? "opacity-0 scale-75" : "opacity-100 scale-100",
              )}
            />
            <CollapseIcon
              className={cn(
                "absolute inset-0 w-4 h-4 text-muted-foreground transition-[opacity,transform] duration-200 ease-out",
                isExpanded ? "opacity-100 scale-100" : "opacity-0 scale-75",
              )}
            />
          </div>
        </button>
      </div>
      {isExpanded && <div className="mt-1 space-y-1.5">{children}</div>}
    </div>
  )
}

// ============================================================================
// DiffStateContext - isolates diff state management to prevent ChatView re-renders
// ============================================================================

interface DiffStateContextValue {
  selectedFilePath: string | null
  filteredSubChatId: string | null
  viewedCount: number
  handleDiffFileSelect: (file: { path: string }, category: string) => void
  handleSelectNextFile: (filePath: string) => void
  handleCommitSuccess: () => void
  handleCloseDiff: () => void
  handleViewedCountChange: (count: number) => void
  /** Ref to register a function that resets activeTab to "changes" before closing */
  resetActiveTabRef: React.MutableRefObject<(() => void) | null>
}

const DiffStateContext = createContext<DiffStateContextValue | null>(null)

function useDiffState() {
  const ctx = useContext(DiffStateContext)
  if (!ctx) throw new Error("useDiffState must be used within DiffStateProvider")
  return ctx
}

// Diff sidebar content component with responsive layout
interface DiffSidebarContentProps {
  worktreePath: string | null
  selectedFilePath: string | null
  onFileSelect: (file: { path: string }, category: string) => void
  chatId: string
  sandboxId: string | null
  repository: string | null
  diffStats: {
    isLoading: boolean
    hasChanges: boolean
    fileCount: number
    additions: number
    deletions: number
  }
  setDiffStats: (stats: {
    isLoading: boolean
    hasChanges: boolean
    fileCount: number
    additions: number
    deletions: number
  }) => void
  diffContent: string | null
  parsedFileDiffs: ParsedDiffFile[] | null
  prefetchedFileContents: Record<string, string> | undefined
  setDiffCollapseState: (state: { allCollapsed: boolean; allExpanded: boolean }) => void
  diffViewRef: React.RefObject<AgentDiffViewRef | null>
  agentChat: { prUrl?: string | null; prNumber?: number | null } | null | undefined
  // Real-time sidebar width for responsive layout during resize
  sidebarWidth: number
  // Commit with AI
  onCommitWithAI?: () => void
  isCommittingWithAI?: boolean
  // Diff view mode
  diffMode: DiffViewMode
  setDiffMode: (mode: DiffViewMode) => void
  // Create PR callback
  onCreatePr?: () => void
  // Called after successful commit to reset diff view state
  onCommitSuccess?: () => void
  // Called after discarding/deleting changes to refresh diff
  onDiscardSuccess?: () => void
  // Subchats with changed files for filtering
  subChats?: Array<{ id: string; name: string; filePaths: string[]; fileCount: number }>
  // Initial subchat filter (e.g., from Review button)
  initialSubChatFilter?: string | null
  // Callback when marking file as viewed to select next file
  onSelectNextFile?: (filePath: string) => void
}

// Memoized commit file item for History tab
const CommitFileItem = memo(function CommitFileItem({
  file,
  onClick,
}: {
  file: { path: string; status: FileStatus }
  onClick: () => void
}) {
  const fileName = file.path.split("/").pop() || file.path
  const dirPath = file.path.includes("/") ? file.path.substring(0, file.path.lastIndexOf("/")) : ""

  return (
    <div
      className={cn(
        "flex items-center gap-2 px-2 py-1 cursor-pointer transition-colors",
        "hover:bg-muted/80",
      )}
      onClick={onClick}
    >
      <div className="flex-1 min-w-0 flex items-center overflow-hidden">
        {dirPath && (
          <span className="text-xs text-muted-foreground truncate flex-shrink min-w-0">
            {dirPath}/
          </span>
        )}
        <span className="text-xs font-medium flex-shrink-0 whitespace-nowrap">{fileName}</span>
      </div>
      <div className="shrink-0">{getStatusIndicator(file.status)}</div>
    </div>
  )
})

const DiffSidebarContent = memo(function DiffSidebarContent({
  worktreePath,
  chatId,
  sandboxId,
  repository,
  diffStats,
  setDiffStats,
  diffContent,
  parsedFileDiffs,
  prefetchedFileContents,
  setDiffCollapseState,
  diffViewRef,
  agentChat,
  sidebarWidth,
  onCommitWithAI,
  isCommittingWithAI = false,
  diffMode,
  setDiffMode,
  onCreatePr,
  onDiscardSuccess,
  subChats = [],
}: Omit<
  DiffSidebarContentProps,
  | "selectedFilePath"
  | "onFileSelect"
  | "onCommitSuccess"
  | "initialSubChatFilter"
  | "onSelectNextFile"
>) {
  // Get values from context instead of props
  const {
    selectedFilePath,
    filteredSubChatId,
    handleDiffFileSelect,
    handleSelectNextFile,
    handleCommitSuccess,
    handleViewedCountChange,
    resetActiveTabRef,
  } = useDiffState()

  // Compute initial selected file synchronously for first render
  // This prevents AgentDiffView from rendering all files before filter kicks in
  const initialSelectedFile = useMemo(() => {
    if (selectedFilePath) return selectedFilePath
    if (parsedFileDiffs && parsedFileDiffs.length > 0) {
      const firstFile = parsedFileDiffs[0]
      const filePath = firstFile.newPath !== "/dev/null" ? firstFile.newPath : firstFile.oldPath
      if (filePath && filePath !== "/dev/null") {
        return filePath
      }
    }
    return null
  }, [selectedFilePath, parsedFileDiffs])
  const [changesPanelWidth, setChangesPanelWidth] = useAtom(agentsChangesPanelWidthAtom)
  const [isChangesPanelCollapsed, setIsChangesPanelCollapsed] = useAtom(
    agentsChangesPanelCollapsedAtom,
  )
  const [isResizing, setIsResizing] = useState(false)

  // Active tab state (Changes/History) - atom so external components can switch tabs
  const [activeTab, setActiveTab] = useAtom(diffActiveTabAtom)

  // Register the reset function so handleCloseDiff can reset to "changes" tab before closing
  // This prevents React 19 ref cleanup issues with HistoryView's ContextMenu components
  useEffect(() => {
    resetActiveTabRef.current = () => setActiveTab("changes")
    return () => {
      resetActiveTabRef.current = null
    }
  }, [resetActiveTabRef])

  // Selected commit for History tab
  const [selectedCommit, setSelectedCommit] = useAtom(selectedCommitAtom)

  // When sidebar is narrow (< 500px), use vertical layout
  const isNarrow = sidebarWidth < 500

  // Get diff stats for collapsed header display
  const { data: diffStatus } = trpc.changes.getStatus.useQuery(
    { worktreePath: worktreePath || "" },
    { enabled: !!worktreePath && isNarrow },
  )

  // Handle resize drag
  const handleResizePointerDown = useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return

      event.preventDefault()
      event.stopPropagation()

      const startX = event.clientX
      const startWidth = changesPanelWidth
      const pointerId = event.pointerId
      const handleElement = event.currentTarget as HTMLElement

      const minWidth = 200
      const maxWidth = 450

      const clampWidth = (width: number) => Math.max(minWidth, Math.min(maxWidth, width))

      handleElement.setPointerCapture?.(pointerId)
      setIsResizing(true)

      const handlePointerMove = (e: PointerEvent) => {
        const delta = e.clientX - startX
        const newWidth = clampWidth(startWidth + delta)
        setChangesPanelWidth(newWidth)
      }

      const handlePointerUp = () => {
        if (handleElement.hasPointerCapture?.(pointerId)) {
          handleElement.releasePointerCapture(pointerId)
        }
        document.removeEventListener("pointermove", handlePointerMove)
        document.removeEventListener("pointerup", handlePointerUp)
        setIsResizing(false)
      }

      document.addEventListener("pointermove", handlePointerMove)
      document.addEventListener("pointerup", handlePointerUp, { once: true })
    },
    [changesPanelWidth, setChangesPanelWidth],
  )

  // Handle commit selection in History tab
  const handleCommitSelect = useCallback(
    (commit: SelectedCommit) => {
      setSelectedCommit(commit)
      // Reset file selection when changing commits
      // The HistoryView will auto-select first file
    },
    [setSelectedCommit],
  )

  // Handle file selection in commit (History tab)
  const handleCommitFileSelect = useCallback(
    (file: { path: string }, commitHash: string) => {
      // Set selected file path for highlighting
      handleDiffFileSelect(file, "")
    },
    [handleDiffFileSelect],
  )

  // Fetch commit files when a commit is selected
  const { data: commitFiles } = trpc.changes.getCommitFiles.useQuery(
    {
      worktreePath: worktreePath || "",
      commitHash: selectedCommit?.hash || "",
    },
    {
      enabled: !!worktreePath && !!selectedCommit,
      staleTime: 60000, // Cache for 1 minute
    },
  )

  // Fetch commit file diff when a commit is selected
  const { data: commitFileDiff } = trpc.changes.getCommitFileDiff.useQuery(
    {
      worktreePath: worktreePath || "",
      commitHash: selectedCommit?.hash || "",
      filePath: selectedFilePath || "",
    },
    {
      enabled: !!worktreePath && !!selectedCommit && !!selectedFilePath,
      staleTime: 60000, // Cache for 1 minute
    },
  )

  // Use commit diff or regular diff based on selection
  // Only use commit data when in History tab, otherwise always use regular diff
  const shouldUseCommitDiff = activeTab === "history" && selectedCommit
  const effectiveDiff = shouldUseCommitDiff && commitFileDiff ? commitFileDiff : diffContent
  const effectiveParsedFiles = shouldUseCommitDiff ? null : parsedFileDiffs
  const effectivePrefetchedContents = shouldUseCommitDiff ? {} : prefetchedFileContents

  if (isNarrow) {
    // Count changed files for collapsed header
    const changedFilesCount = diffStatus
      ? (diffStatus.staged?.length || 0) +
        (diffStatus.unstaged?.length || 0) +
        (diffStatus.untracked?.length || 0)
      : 0
    const stagedCount = diffStatus?.staged?.length || 0

    // Vertical layout: ChangesPanel on top, diff/file list below
    return (
      <div className="flex flex-col flex-1 min-h-0 overflow-hidden">
        {/* Top: ChangesPanel (file list + commit) */}
        {worktreePath && (
          <div
            className={cn(
              "flex-shrink-0 overflow-hidden flex flex-col",
              "h-[45%] min-h-[200px] border-b border-border/50",
            )}
          >
            <ChangesPanel
              worktreePath={worktreePath}
              activeTab={activeTab}
              selectedFilePath={selectedFilePath}
              onFileSelect={handleDiffFileSelect}
              onFileOpenPinned={() => {}}
              onCreatePr={onCreatePr}
              onCommitSuccess={handleCommitSuccess}
              onDiscardSuccess={onDiscardSuccess}
              subChats={subChats}
              initialSubChatFilter={filteredSubChatId}
              chatId={chatId}
              selectedCommitHash={selectedCommit?.hash}
              onCommitSelect={handleCommitSelect}
              onCommitFileSelect={handleCommitFileSelect}
              onActiveTabChange={setActiveTab}
              pushCount={diffStatus?.pushCount}
            />
          </div>
        )}
        {/* Bottom: File list (when History tab + commit selected) or AgentDiffView (diff) */}
        {/* Both views are always mounted but hidden via CSS to prevent expensive re-mounts */}
        <div className="flex-1 overflow-hidden flex flex-col relative">
          {/* History view - files in commit */}
          <div
            className={cn(
              "absolute inset-0 overflow-y-auto",
              activeTab === "history" && selectedCommit ? "z-10" : "z-0 invisible",
            )}
          >
            {selectedCommit &&
              (!commitFiles ? (
                <div className="flex items-center justify-center h-32 text-muted-foreground text-sm">
                  Loading files...
                </div>
              ) : commitFiles.length === 0 ? (
                <div className="flex items-center justify-center h-32 text-muted-foreground text-sm">
                  No files changed in this commit
                </div>
              ) : (
                <>
                  {/* Commit message and description */}
                  <div className="px-3 py-2 border-b border-border/50">
                    <div className="flex items-start justify-between gap-2 mb-1">
                      <div className="text-sm font-medium text-foreground flex-1">
                        {selectedCommit.message}
                      </div>
                      <button
                        onClick={() => {
                          navigator.clipboard.writeText(selectedCommit.hash)
                          toast.success("Copied SHA to clipboard")
                        }}
                        className="text-xs font-mono text-muted-foreground hover:text-foreground underline cursor-pointer shrink-0"
                      >
                        {selectedCommit.shortHash}
                      </button>
                    </div>
                    {selectedCommit.description && (
                      <div className="text-xs text-foreground/80 mb-2 whitespace-pre-wrap">
                        {selectedCommit.description}
                      </div>
                    )}
                    <div className="text-xs text-muted-foreground">
                      {selectedCommit.author} •{" "}
                      {selectedCommit.date
                        ? new Date(selectedCommit.date).toLocaleString()
                        : "Unknown date"}
                    </div>
                  </div>

                  <div className="px-2 py-1.5 text-xs text-muted-foreground font-medium bg-muted/30 border-b border-border/50">
                    Files in commit ({commitFiles.length})
                  </div>
                  {commitFiles.map((file) => (
                    <CommitFileItem key={file.path} file={file} onClick={() => {}} />
                  ))}
                </>
              ))}
          </div>
          {/* Diff view - always mounted to prevent expensive re-initialization */}
          <div
            className={cn(
              "absolute inset-0 overflow-hidden",
              activeTab === "history" && selectedCommit ? "z-0 invisible" : "z-10",
            )}
          >
            <AgentDiffView
              ref={diffViewRef}
              chatId={chatId}
              sandboxId={sandboxId ?? ""}
              worktreePath={worktreePath || undefined}
              repository={repository ?? undefined}
              onStatsChange={setDiffStats}
              initialDiff={effectiveDiff}
              initialParsedFiles={effectiveParsedFiles}
              prefetchedFileContents={effectivePrefetchedContents}
              showFooter={false}
              onCollapsedStateChange={setDiffCollapseState}
              onSelectNextFile={handleSelectNextFile}
              onViewedCountChange={handleViewedCountChange}
              initialSelectedFile={initialSelectedFile}
            />
          </div>
        </div>
      </div>
    )
  }

  // Horizontal layout: files on left, diff on right
  return (
    <div className="flex flex-1 min-h-0 overflow-hidden">
      {/* Left: ChangesPanel (file list + commit) with resize handle */}
      {worktreePath && (
        <div className="h-full flex-shrink-0 relative" style={{ width: changesPanelWidth }}>
          <ChangesPanel
            worktreePath={worktreePath}
            activeTab={activeTab}
            selectedFilePath={selectedFilePath}
            onFileSelect={handleDiffFileSelect}
            onFileOpenPinned={() => {}}
            onCreatePr={onCreatePr}
            onCommitSuccess={handleCommitSuccess}
            onDiscardSuccess={onDiscardSuccess}
            subChats={subChats}
            initialSubChatFilter={filteredSubChatId}
            chatId={chatId}
            selectedCommitHash={selectedCommit?.hash}
            onCommitSelect={handleCommitSelect}
            onCommitFileSelect={handleCommitFileSelect}
            onActiveTabChange={setActiveTab}
            pushCount={diffStatus?.pushCount}
          />
          {/* Resize handle - styled like ResizableSidebar */}
          <div
            onPointerDown={handleResizePointerDown}
            className="absolute top-0 bottom-0 cursor-col-resize z-10"
            style={{
              right: 0,
              width: "4px",
              marginRight: "-2px",
            }}
          />
        </div>
      )}
      {/* Right: File list (when History tab) or AgentDiffView (when Changes tab) */}
      {/* Both views are always mounted but hidden via CSS to prevent expensive re-mounts */}
      <div
        className={cn(
          "flex-1 h-full min-w-0 overflow-hidden relative",
          "border-l border-border/50",
        )}
      >
        {/* History view - files in commit */}
        <div
          className={cn(
            "absolute inset-0 overflow-y-auto",
            activeTab === "history" && selectedCommit ? "z-10" : "z-0 invisible",
          )}
        >
          {selectedCommit &&
            (!commitFiles ? (
              <div className="flex items-center justify-center h-32 text-muted-foreground text-sm">
                Loading files...
              </div>
            ) : commitFiles.length === 0 ? (
              <div className="flex items-center justify-center h-32 text-muted-foreground text-sm">
                No files changed in this commit
              </div>
            ) : (
              <>
                {/* Commit message and description */}
                <div className="px-3 py-2 border-b border-border/50">
                  <div className="flex items-start justify-between gap-2 mb-1">
                    <div className="text-sm font-medium text-foreground flex-1">
                      {selectedCommit.message}
                    </div>
                    <button
                      onClick={() => {
                        navigator.clipboard.writeText(selectedCommit.hash)
                        toast.success("Copied SHA to clipboard")
                      }}
                      className="text-xs font-mono text-muted-foreground hover:text-foreground underline cursor-pointer shrink-0"
                    >
                      {selectedCommit.shortHash}
                    </button>
                  </div>
                  {selectedCommit.description && (
                    <div className="text-xs text-foreground/80 mb-2 whitespace-pre-wrap">
                      {selectedCommit.description}
                    </div>
                  )}
                  <div className="text-xs text-muted-foreground">
                    {selectedCommit.author} •{" "}
                    {selectedCommit.date
                      ? new Date(selectedCommit.date).toLocaleString()
                      : "Unknown date"}
                  </div>
                </div>

                <div className="px-2 py-1.5 text-xs text-muted-foreground font-medium bg-muted/30 border-b border-border/50">
                  Files in commit ({commitFiles.length})
                </div>
                {commitFiles.map((file) => (
                  <CommitFileItem key={file.path} file={file} onClick={() => {}} />
                ))}
              </>
            ))}
        </div>
        {/* Diff view - always mounted to prevent expensive re-initialization */}
        <div
          className={cn(
            "absolute inset-0 overflow-hidden",
            activeTab === "history" && selectedCommit ? "z-0 invisible" : "z-10",
          )}
        >
          <AgentDiffView
            ref={diffViewRef}
            chatId={chatId}
            sandboxId={sandboxId ?? ""}
            worktreePath={worktreePath || undefined}
            repository={repository ?? undefined}
            onStatsChange={setDiffStats}
            initialDiff={effectiveDiff}
            initialParsedFiles={effectiveParsedFiles}
            prefetchedFileContents={effectivePrefetchedContents}
            showFooter={true}
            onCollapsedStateChange={setDiffCollapseState}
            onSelectNextFile={handleSelectNextFile}
            onViewedCountChange={handleViewedCountChange}
            initialSelectedFile={initialSelectedFile}
          />
        </div>
      </div>
    </div>
  )
})

// ============================================================================
// DiffStateProvider - manages diff state in isolation from ChatView
// This prevents ChatView from re-rendering when selected file changes
// ============================================================================

interface DiffStateProviderProps {
  isDiffSidebarOpen: boolean
  parsedFileDiffs: ParsedDiffFile[] | null
  isDiffSidebarNarrow: boolean
  setIsDiffSidebarOpen: (open: boolean) => void
  setDiffStats: (stats: {
    isLoading: boolean
    hasChanges: boolean
    fileCount: number
    additions: number
    deletions: number
  }) => void
  setDiffContent: (content: string | null) => void
  setParsedFileDiffs: (files: ParsedDiffFile[] | null) => void
  setPrefetchedFileContents: (contents: Record<string, string>) => void
  fetchDiffStats: () => void
  children: React.ReactNode
}

const DiffStateProvider = memo(function DiffStateProvider({
  isDiffSidebarOpen,
  parsedFileDiffs,
  isDiffSidebarNarrow,
  setIsDiffSidebarOpen,
  setDiffStats,
  setDiffContent,
  setParsedFileDiffs,
  setPrefetchedFileContents,
  fetchDiffStats,
  children,
}: DiffStateProviderProps) {
  // Viewed count state - kept here to avoid re-rendering ChatView
  const [viewedCount, setViewedCount] = useState(0)

  // Ref for resetting activeTab to "changes" before closing
  // This prevents React 19 ref cleanup issues with HistoryView's ContextMenu components
  const resetActiveTabRef = useRef<(() => void) | null>(null)

  // All diff-related atoms are read HERE, not in ChatView
  const [selectedFilePath, setSelectedFilePath] = useAtom(selectedDiffFilePathAtom)
  const [, setFilteredDiffFiles] = useAtom(filteredDiffFilesAtom)
  const [filteredSubChatId, setFilteredSubChatId] = useAtom(filteredSubChatIdAtom)
  const isChangesPanelCollapsed = useAtomValue(agentsChangesPanelCollapsedAtom)

  // Auto-select first file when diff sidebar opens - use useLayoutEffect for synchronous update
  // This prevents the initial render from showing all 11 files before filter kicks in
  useLayoutEffect(() => {
    if (!isDiffSidebarOpen) {
      setSelectedFilePath(null)
      setFilteredDiffFiles(null)
      return
    }

    // Determine which file to select
    let fileToSelect = selectedFilePath
    if (!fileToSelect && parsedFileDiffs && parsedFileDiffs.length > 0) {
      const firstFile = parsedFileDiffs[0]
      fileToSelect = firstFile.newPath !== "/dev/null" ? firstFile.newPath : firstFile.oldPath
      if (fileToSelect && fileToSelect !== "/dev/null") {
        setSelectedFilePath(fileToSelect)
      }
    }

    // Filter logic based on layout mode
    const shouldShowAllFiles = isDiffSidebarNarrow && isChangesPanelCollapsed

    if (shouldShowAllFiles) {
      setFilteredDiffFiles(null)
    } else if (fileToSelect) {
      setFilteredDiffFiles([fileToSelect])
    } else {
      setFilteredDiffFiles(null)
    }
  }, [
    isDiffSidebarOpen,
    selectedFilePath,
    parsedFileDiffs,
    isDiffSidebarNarrow,
    isChangesPanelCollapsed,
    setFilteredDiffFiles,
    setSelectedFilePath,
  ])

  // Stable callbacks
  const handleDiffFileSelect = useCallback(
    (file: { path: string }, _category: string) => {
      setSelectedFilePath(file.path)
      setFilteredDiffFiles([file.path])
    },
    [setSelectedFilePath, setFilteredDiffFiles],
  )

  const handleSelectNextFile = useCallback(
    (filePath: string) => {
      setSelectedFilePath(filePath)
      setFilteredDiffFiles([filePath])
    },
    [setSelectedFilePath, setFilteredDiffFiles],
  )

  const handleCommitSuccess = useCallback(() => {
    setSelectedFilePath(null)
    setFilteredDiffFiles(null)
    setParsedFileDiffs(null)
    setDiffContent(null)
    setPrefetchedFileContents({})
    setDiffStats({
      fileCount: 0,
      additions: 0,
      deletions: 0,
      isLoading: true,
      hasChanges: false,
    })
    setTimeout(() => {
      fetchDiffStats()
    }, 2000)
  }, [
    setSelectedFilePath,
    setFilteredDiffFiles,
    setParsedFileDiffs,
    setDiffContent,
    setPrefetchedFileContents,
    setDiffStats,
    fetchDiffStats,
  ])

  const handleCloseDiff = useCallback(() => {
    // Use flushSync to reset activeTab synchronously before closing.
    // This unmounts HistoryView's ContextMenu components in a single commit,
    // preventing React 19 ref cleanup "Maximum update depth exceeded" error.
    flushSync(() => {
      resetActiveTabRef.current?.()
    })
    setIsDiffSidebarOpen(false)
    setFilteredSubChatId(null)
  }, [setIsDiffSidebarOpen, setFilteredSubChatId])

  const handleViewedCountChange = useCallback((count: number) => {
    setViewedCount(count)
  }, [])

  const contextValue = useMemo(
    () => ({
      selectedFilePath,
      filteredSubChatId,
      viewedCount,
      handleDiffFileSelect,
      handleSelectNextFile,
      handleCommitSuccess,
      handleCloseDiff,
      handleViewedCountChange,
      resetActiveTabRef,
    }),
    [
      selectedFilePath,
      filteredSubChatId,
      viewedCount,
      handleDiffFileSelect,
      handleSelectNextFile,
      handleCommitSuccess,
      handleCloseDiff,
      handleViewedCountChange,
    ],
  )

  return <DiffStateContext.Provider value={contextValue}>{children}</DiffStateContext.Provider>
})

// ============================================================================
// DiffSidebarRenderer - renders the diff sidebar using context for state
// This component is inside DiffStateProvider and uses useDiffState()
// ============================================================================

interface DiffSidebarRendererProps {
  worktreePath: string | null
  chatId: string
  sandboxId: string | null
  repository: string | null
  diffStats: {
    isLoading: boolean
    hasChanges: boolean
    fileCount: number
    additions: number
    deletions: number
  }
  diffContent: string | null
  parsedFileDiffs: ParsedDiffFile[] | null
  prefetchedFileContents: Record<string, string>
  setDiffCollapseState: (state: { allCollapsed: boolean; allExpanded: boolean }) => void
  diffViewRef: React.RefObject<AgentDiffViewRef | null>
  diffSidebarRef: React.RefObject<HTMLDivElement | null>
  agentChat: { prUrl?: string | null; prNumber?: number | null } | null | undefined
  branchData: { current: string } | undefined
  gitStatus:
    | {
        pushCount?: number
        pullCount?: number
        hasUpstream?: boolean
        ahead?: number
        behind?: number
        staged?: any[]
        unstaged?: any[]
        untracked?: any[]
      }
    | undefined
  isGitStatusLoading: boolean
  isDiffSidebarOpen: boolean
  diffDisplayMode: "side-peek" | "center-peek" | "full-page"
  diffSidebarWidth: number
  handleReview: () => void
  isReviewing: boolean
  handleCreatePrDirect: () => void
  handleCreatePr: () => void
  isCreatingPr: boolean
  handleMergePr: () => void
  mergePrMutation: { isPending: boolean }
  handleRefreshGitStatus: () => void
  hasPrNumber: boolean
  isPrOpen: boolean
  hasMergeConflicts: boolean
  handleFixConflicts: () => void
  handleExpandAll: () => void
  handleCollapseAll: () => void
  diffMode: DiffViewMode
  setDiffMode: (mode: DiffViewMode) => void
  handleMarkAllViewed: () => void
  handleMarkAllUnviewed: () => void
  isDesktop: boolean
  isFullscreen: boolean
  setDiffDisplayMode: (mode: "side-peek" | "center-peek" | "full-page") => void
  handleCommitToPr: (selectedPaths?: string[]) => void
  isCommittingToPr: boolean
  subChatsWithFiles: Array<{ id: string; name: string; filePaths: string[]; fileCount: number }>
  setDiffStats: (stats: {
    isLoading: boolean
    hasChanges: boolean
    fileCount: number
    additions: number
    deletions: number
  }) => void
  onDiscardSuccess?: () => void
}

const DiffSidebarRenderer = memo(function DiffSidebarRenderer({
  worktreePath,
  chatId,
  sandboxId,
  repository,
  diffStats,
  diffContent,
  parsedFileDiffs,
  prefetchedFileContents,
  setDiffCollapseState,
  diffViewRef,
  diffSidebarRef,
  agentChat,
  branchData,
  gitStatus,
  isGitStatusLoading,
  isDiffSidebarOpen,
  diffDisplayMode,
  diffSidebarWidth,
  handleReview,
  isReviewing,
  handleCreatePrDirect,
  handleCreatePr,
  isCreatingPr,
  handleMergePr,
  mergePrMutation,
  handleRefreshGitStatus,
  hasPrNumber,
  isPrOpen,
  hasMergeConflicts,
  handleFixConflicts,
  handleExpandAll,
  handleCollapseAll,
  diffMode,
  setDiffMode,
  handleMarkAllViewed,
  handleMarkAllUnviewed,
  isDesktop,
  isFullscreen,
  setDiffDisplayMode,
  handleCommitToPr,
  isCommittingToPr,
  subChatsWithFiles,
  setDiffStats,
  onDiscardSuccess,
}: DiffSidebarRendererProps) {
  // Get callbacks and state from context
  const { handleCloseDiff, viewedCount, handleViewedCountChange } = useDiffState()

  const handleReviewWithAI = useCallback(() => {
    if (diffDisplayMode !== "side-peek") {
      handleCloseDiff()
    }
    handleReview()
  }, [diffDisplayMode, handleCloseDiff, handleReview])

  const handleCreatePrWithAI = useCallback(() => {
    if (diffDisplayMode !== "side-peek") {
      handleCloseDiff()
    }
    handleCreatePr()
  }, [diffDisplayMode, handleCloseDiff, handleCreatePr])

  // Width for responsive layouts - use stored width for sidebar, fixed for dialog/fullpage
  const effectiveWidth =
    diffDisplayMode === "side-peek"
      ? diffSidebarWidth
      : diffDisplayMode === "center-peek"
        ? 1200
        : typeof window !== "undefined"
          ? window.innerWidth
          : 1200

  const diffViewContent = (
    <div ref={diffSidebarRef} className="flex flex-col h-full min-w-0 overflow-hidden">
      {/* Unified Header - branch selector, fetch, review, PR actions, close */}
      {worktreePath ? (
        <DiffSidebarHeader
          worktreePath={worktreePath}
          currentBranch={branchData?.current ?? ""}
          diffStats={diffStats}
          sidebarWidth={effectiveWidth}
          pushCount={gitStatus?.pushCount ?? 0}
          pullCount={gitStatus?.pullCount ?? 0}
          hasUpstream={gitStatus?.hasUpstream ?? true}
          isSyncStatusLoading={isGitStatusLoading}
          aheadOfDefault={gitStatus?.ahead ?? 0}
          behindDefault={gitStatus?.behind ?? 0}
          onReview={handleReviewWithAI}
          isReviewing={isReviewing}
          onCreatePr={handleCreatePrDirect}
          isCreatingPr={isCreatingPr}
          onCreatePrWithAI={handleCreatePrWithAI}
          isCreatingPrWithAI={isCreatingPr}
          onMergePr={handleMergePr}
          isMergingPr={mergePrMutation.isPending}
          onClose={handleCloseDiff}
          onRefresh={handleRefreshGitStatus}
          hasPrNumber={hasPrNumber}
          isPrOpen={isPrOpen}
          hasMergeConflicts={hasMergeConflicts}
          onFixConflicts={handleFixConflicts}
          onExpandAll={handleExpandAll}
          onCollapseAll={handleCollapseAll}
          viewMode={diffMode}
          onViewModeChange={setDiffMode}
          viewedCount={viewedCount}
          onMarkAllViewed={handleMarkAllViewed}
          onMarkAllUnviewed={handleMarkAllUnviewed}
          isDesktop={isDesktop}
          isFullscreen={isFullscreen}
          displayMode={diffDisplayMode}
          onDisplayModeChange={setDiffDisplayMode}
        />
      ) : sandboxId ? (
        <div className="flex items-center h-10 px-2 border-b border-border/50 bg-background flex-shrink-0">
          <Button
            variant="ghost"
            size="sm"
            className="h-6 w-6 p-0 flex-shrink-0 hover:bg-foreground/10"
            onClick={handleCloseDiff}
          >
            <IconCloseSidebarRight className="size-4 text-muted-foreground" />
          </Button>
          <span className="text-sm text-muted-foreground ml-2">Changes</span>
        </div>
      ) : null}

      {/* Content: file list + diff view - vertical when narrow */}
      <DiffSidebarContent
        worktreePath={worktreePath}
        chatId={chatId}
        sandboxId={sandboxId}
        repository={repository}
        diffStats={diffStats}
        setDiffStats={setDiffStats}
        diffContent={diffContent}
        parsedFileDiffs={parsedFileDiffs}
        prefetchedFileContents={prefetchedFileContents}
        setDiffCollapseState={setDiffCollapseState}
        diffViewRef={diffViewRef}
        agentChat={agentChat}
        sidebarWidth={effectiveWidth}
        onCommitWithAI={handleCommitToPr}
        isCommittingWithAI={isCommittingToPr}
        diffMode={diffMode}
        setDiffMode={setDiffMode}
        onCreatePr={handleCreatePrDirect}
        onDiscardSuccess={onDiscardSuccess}
        subChats={subChatsWithFiles}
      />
    </div>
  )

  // Render based on display mode
  if (diffDisplayMode === "side-peek") {
    return (
      <ResizableSidebar
        isOpen={isDiffSidebarOpen}
        onClose={handleCloseDiff}
        widthAtom={agentsDiffSidebarWidthAtom}
        minWidth={320}
        side="right"
        animationDuration={0}
        initialWidth={0}
        exitWidth={0}
        showResizeTooltip={true}
        className="bg-background border-l"
        style={{ borderLeftWidth: "0.5px", overflow: "hidden" }}
      >
        {diffViewContent}
      </ResizableSidebar>
    )
  }

  if (diffDisplayMode === "center-peek") {
    return (
      <DiffCenterPeekDialog isOpen={isDiffSidebarOpen} onClose={handleCloseDiff}>
        {diffViewContent}
      </DiffCenterPeekDialog>
    )
  }

  if (diffDisplayMode === "full-page") {
    return (
      <DiffFullPageView isOpen={isDiffSidebarOpen} onClose={handleCloseDiff}>
        {diffViewContent}
      </DiffFullPageView>
    )
  }

  return null
})

// Inner chat component - only rendered when chat object is ready
// Memoized to prevent re-renders when parent state changes (e.g., selectedFilePath)
const ChatViewInner = memo(function ChatViewInner({
  chat,
  subChatId,
  parentChatId,
  provider = "claude-code",
  isFirstSubChat,
  onAutoRename,
  onProviderChange,
  refreshDiff,
  teamId,
  repository,
  streamId,
  isMobile = false,
  sandboxSetupStatus = "ready",
  sandboxSetupError,
  onRetrySetup,
  isSubChatsSidebarOpen = false,
  sandboxId,
  projectPath,
  taskId,
  isArchived = false,
  onRestoreWorkspace,
  existingPrUrl,
  isActive = true,
  isSplitPane = false,
  acceptsGlobalShortcuts = true,
  workspaceName,
  workspaceBranch,
  workspaceRepoName,
  projectId,
  localFolderPath,
  headerActions,
  mobileHeader,
}: {
  chat: Chat<any>
  subChatId: string
  parentChatId: string
  provider?: AgentProviderId
  isFirstSubChat: boolean
  onAutoRename: (userMessage: string, subChatId: string) => void
  onProviderChange?: (subChatId: string, provider: AgentProviderId) => void
  refreshDiff?: () => void
  teamId?: string
  repository?: string
  streamId?: string | null
  isMobile?: boolean
  sandboxSetupStatus?: "cloning" | "ready" | "error"
  sandboxSetupError?: string
  onRetrySetup?: () => void
  isSubChatsSidebarOpen?: boolean
  sandboxId?: string
  projectPath?: string
  taskId?: string | null
  isArchived?: boolean
  onRestoreWorkspace?: () => void
  existingPrUrl?: string | null
  isActive?: boolean
  isSplitPane?: boolean
  acceptsGlobalShortcuts?: boolean
  workspaceName?: string | null
  workspaceBranch?: string | null
  workspaceRepoName?: string | null
  projectId?: string | null
  localFolderPath?: string
  headerActions?: React.ReactNode
  mobileHeader?: {
    target: HTMLDivElement
    props: React.ComponentProps<typeof MobileChatHeaderActions>
  }
}) {
  const subChatStore = useAgentSubChatStoreApi()
  const hasTriggeredRenameRef = useRef(false)
  const hasTriggeredAutoGenerateRef = useRef(false)
  const [pendingInitialGenerationIds, setPendingInitialGenerationIds] = useAtom(
    pendingInitialGenerationIdsAtom,
  )
  const pendingInitialGeneration = pendingInitialGenerationIds.has(subChatId)
  const notifiedPendingQuestionIdsRef = useRef<Set<string>>(new Set())
  const isVisiblePane = isActive || isSplitPane
  useAcknowledgeChatAttention(parentChatId, isVisiblePane)
  const { notifyAgentNeedsInput } = useDesktopNotifications()

  // Keep isActive in ref for use in callbacks (avoid stale closures)
  const isVisiblePaneRef = useRef(isVisiblePane)
  isVisiblePaneRef.current = isVisiblePane

  // Scroll management state (like canvas chat)
  // Using only ref to avoid re-renders on scroll
  const shouldAutoScrollRef = useRef(true)
  const isAutoScrollingRef = useRef(false) // Flag to ignore scroll events caused by auto-scroll
  const isInitializingScrollRef = useRef(false) // Flag to ignore scroll events during scroll initialization (content loading)
  const scrollInitializedRef = useRef(false) // Track whether initial scroll setup has run for this pane
  const hasUnapprovedPlanRef = useRef(false) // Track unapproved plan state for scroll initialization
  const chatContainerRef = useRef<HTMLElement | null>(null)
  const [transcriptOpen, setTranscriptOpen] = useState(false)
  const [remoteCancelOpen, setRemoteCancelOpen] = useState(false)
  useEffect(() => {
    if (!isActive) setRemoteCancelOpen(false)
  }, [isActive])
  const messageVirtualizerRef = useRef<MessageVirtualizerHandle>(null)
  const [hasUnreadBottomUpdate, setHasUnreadBottomUpdate] = useState(false)
  // Cleanup isAutoScrollingRef on unmount to prevent stuck state
  useEffect(() => {
    return () => {
      isAutoScrollingRef.current = false
    }
  }, [])

  const saveScrollPosition = useCallback(() => {
    // Skip cache writes for panes that never completed initial scroll setup.
    // Hidden keep-alive panes can otherwise persist default top-position values.
    if (!scrollInitializedRef.current) return

    const container = chatContainerRef.current
    if (!container) return

    const threshold = 50
    const wasAtBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight <= threshold
    const position = {
      scrollTop: container.scrollTop,
      scrollHeight: container.scrollHeight,
      wasAtBottom,
    }
    scrollPositionCache.set(subChatId, position)
    writeWorkbenchScrollPosition(localStorage, parentChatId, subChatId, position)
  }, [parentChatId, subChatId])

  // Save scroll position when tab becomes inactive or on unmount
  const pendingScrollSaveFrameRef = useRef<number | null>(null)
  const scheduleScrollPositionSave = useCallback(() => {
    if (pendingScrollSaveFrameRef.current !== null) return
    pendingScrollSaveFrameRef.current = requestAnimationFrame(() => {
      pendingScrollSaveFrameRef.current = null
      saveScrollPosition()
    })
  }, [saveScrollPosition])

  useEffect(() => {
    if (!isVisiblePane) {
      saveScrollPosition()
    }
    return () => {
      if (pendingScrollSaveFrameRef.current !== null) {
        cancelAnimationFrame(pendingScrollSaveFrameRef.current)
        pendingScrollSaveFrameRef.current = null
      }
      saveScrollPosition()
    }
  }, [isVisiblePane, saveScrollPosition])

  // Track chat container height via CSS custom property (no re-renders)
  const chatContainerObserverRef = useRef<ResizeObserver | null>(null)
  const bottomDockObserverRef = useRef<ResizeObserver | null>(null)
  const chatContainerHeightRef = useRef(0)
  const syncCompactChatHeight = useCallback(() => {
    const usableChatHeight = chatContainerHeightRef.current
    chatContainerRef.current?.toggleAttribute("data-compact-chat-height", usableChatHeight < 400)
  }, [])

  // Ref for the inner content wrapper (for ResizeObserver-based scroll-to-bottom)
  const contentWrapperRef = useRef<HTMLDivElement | null>(null)

  const editorRef = useRef<AgentsMentionsEditorHandle>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const prevChatKeyRef = useRef<string | null>(null)
  const prevSubChatIdRef = useRef<string | null>(null)

  // Consume pending mentions from external components (e.g. MCP widget in sidebar)
  const [pendingMention, setPendingMention] = useAtom(pendingMentionAtom)
  useEffect(() => {
    // Only active pane should consume a global pending mention.
    // This prevents duplicate insertion across keep-alive/split panes.
    if (!isActive || !pendingMention) return
    editorRef.current?.insertMention(pendingMention)
    editorRef.current?.focus()
    setPendingMention(null)
  }, [isActive, pendingMention, setPendingMention])

  // PR creation loading state - from atom to allow resetting after message sent
  const setIsCreatingPr = useSetAtom(isCreatingPrAtom)

  // Rollback state
  const [isRollingBack, setIsRollingBack] = useState(false)

  // Check if user is at bottom of chat (like canvas)
  const isAtBottom = useCallback(() => {
    const container = chatContainerRef.current
    if (!container) return true
    const threshold = 50 // pixels from bottom
    return getDistanceFromScrollBottom(container) <= threshold
  }, [])

  const hasUnseenResponse = useAtomValue(agentsSubChatUnseenChangesAtom).has(subChatId)
  const acknowledgeVisibleResponse = useCallback(() => {
    if (
      !isVisiblePaneRef.current ||
      !scrollInitializedRef.current ||
      !chatContainerRef.current?.clientHeight ||
      document.visibilityState !== "visible" ||
      !document.hasFocus() ||
      !(shouldAutoScrollRef.current || isAtBottom())
    ) {
      return
    }

    const unseen = appStore.get(agentsSubChatUnseenChangesAtom)
    if (!unseen.has(subChatId)) return
    const remaining = markChatSeen(unseen, subChatId)
    appStore.set(agentsSubChatUnseenChangesAtom, remaining)
    if (!subChatStore.getState().allSubChats.some((subChat) => remaining.has(subChat.id))) {
      appStore.set(agentsUnseenChangesAtom, (current) => markChatSeen(current, parentChatId))
    }
  }, [isAtBottom, parentChatId, subChatId, subChatStore])

  // Track previous scroll position to detect scroll direction
  const prevScrollTopRef = useRef(0)

  // Handle scroll events to detect user scrolling
  // Updates shouldAutoScrollRef based on scroll direction
  // Using refs only to avoid re-renders on scroll
  const handleScroll = useCallback(() => {
    // Skip scroll handling for inactive tabs (keep-alive)
    if (!isVisiblePaneRef.current) return

    const container = chatContainerRef.current
    if (!container) return

    const currentScrollTop = container.scrollTop
    const prevScrollTop = prevScrollTopRef.current
    prevScrollTopRef.current = currentScrollTop

    // Ignore scroll events during initialization (content loading)
    if (isInitializingScrollRef.current) return
    scheduleScrollPositionSave()

    // If user scrolls UP - disable auto-scroll immediately
    // This works even during auto-scroll animation (user intent takes priority)
    if (currentScrollTop < prevScrollTop) {
      shouldAutoScrollRef.current = false
      return
    }

    // Ignore other scroll direction checks during auto-scroll animation
    if (isAutoScrollingRef.current) return

    // If user scrolls DOWN and reaches bottom - enable auto-scroll
    shouldAutoScrollRef.current = isAtBottom()
    if (shouldAutoScrollRef.current) {
      setHasUnreadBottomUpdate(false)
      acknowledgeVisibleResponse()
    }
  }, [acknowledgeVisibleResponse, isAtBottom, scheduleScrollPositionSave])

  // Scroll to bottom handler with ease-in-out animation
  const scrollToBottom = useCallback(() => {
    const container = chatContainerRef.current
    if (!container) return

    isAutoScrollingRef.current = true
    shouldAutoScrollRef.current = true
    setHasUnreadBottomUpdate(false)

    const start = container.scrollTop
    const duration = 300 // ms
    const startTime = performance.now()

    // Ease-in-out cubic function
    const easeInOutCubic = (t: number) =>
      t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2

    const animateScroll = (currentTime: number) => {
      const elapsed = currentTime - startTime
      const progress = Math.min(elapsed / duration, 1)
      const easedProgress = easeInOutCubic(progress)

      // Calculate end on each frame to handle dynamic content
      const end = container.scrollHeight - container.clientHeight
      container.scrollTop = start + (end - start) * easedProgress

      if (progress < 1) {
        requestAnimationFrame(animateScroll)
      } else {
        // Ensure we're at the absolute bottom
        container.scrollTop = container.scrollHeight
        isAutoScrollingRef.current = false
        acknowledgeVisibleResponse()
      }
    }

    requestAnimationFrame(animateScroll)
  }, [acknowledgeVisibleResponse])

  // tRPC utils for cache invalidation
  const utils = api.useUtils()
  const localUtils = trpc.useUtils()

  // Get sub-chat name from store
  const storedSubChatName = useAgentSubChatStore(
    (state) => state.allSubChats.find((sc) => sc.id === subChatId)?.name || "",
  )
  const subChatName =
    isFirstSubChat && isUntitledChatName(storedSubChatName)
      ? workspaceName || storedSubChatName
      : storedSubChatName

  // Mutation for renaming sub-chat
  const renameSubChatMutation = api.agents.renameSubChat.useMutation({
    onError: (error) => {
      if (error.data?.code === "NOT_FOUND") {
        toast.error("Send a message first before renaming this chat")
      } else {
        toast.error("Failed to rename chat")
      }
    },
  })

  // Handler for renaming sub-chat
  // Using ref for mutation to avoid callback recreation
  const renameSubChatMutationRef = useRef(renameSubChatMutation)
  renameSubChatMutationRef.current = renameSubChatMutation
  const subChatNameRef = useRef(subChatName)
  subChatNameRef.current = subChatName

  const handleRenameSubChat = useCallback(
    async (newName: string) => {
      // Optimistic update in store
      subChatStore.getState().updateSubChatName(subChatId, newName)
      localUtils.chats.list.setData({}, (old) =>
        old?.map((chat) => (chat.id === parentChatId ? { ...chat, name: newName } : chat)),
      )
      localUtils.chats.get.setData({ id: parentChatId }, (old) =>
        old
          ? {
              ...old,
              name: newName,
              subChats: old.subChats.map((subChat) =>
                subChat.id === subChatId ? { ...subChat, name: newName } : subChat,
              ),
            }
          : old,
      )

      // Save to database
      try {
        await renameSubChatMutationRef.current.mutateAsync({
          subChatId,
          name: newName,
        })
      } catch {
        // Revert on error (toast shown by mutation onError)
        subChatStore.getState().updateSubChatName(subChatId, subChatNameRef.current || "New Chat")
        await Promise.all([
          localUtils.chats.list.invalidate(),
          localUtils.chats.get.invalidate({ id: parentChatId }),
        ])
      }
    },
    [localUtils.chats.get, localUtils.chats.list, parentChatId, subChatId],
  )

  const applySuggestedTitle = useCallback(
    async (name: string, expectedName: string) => {
      const rename = async (next: string, expected: string) => {
        await trpcClient.chats.rename.mutate({
          id: parentChatId,
          name: next,
          expectedName: expected,
        })
        subChatStore.getState().updateSubChatName(subChatId, next)
        localUtils.chats.list.setData({}, (old) =>
          old?.map((chat) => (chat.id === parentChatId ? { ...chat, name: next } : chat)),
        )
        void localUtils.chats.get.invalidate({ id: parentChatId })
        void localUtils.chats.getMetadata.invalidate({ id: parentChatId })
      }
      try {
        await rename(name, expectedName)
      } catch (error) {
        void localUtils.chats.getMetadata.invalidate({ id: parentChatId })
        throw error
      }
      recordAppAction({
        label: "Rename Chat",
        undo: () => rename(expectedName, name),
        redo: () => rename(name, expectedName),
      })
    },
    [localUtils, parentChatId, subChatId, subChatStore],
  )

  const projectColor = useMemo(() => {
    if (!projectId) return null
    try {
      const colors = JSON.parse(
        localStorage.getItem("flapstack-sidebar-project-colors") ?? "{}",
      ) as Record<string, string>
      return resolveProjectAccentColor(projectId, colors)
    } catch {
      return "#38bdf8"
    }
  }, [projectId])
  const { data: tagAssignments = [] } = trpc.chats.listTagAssignments.useQuery()
  const { data: agentMetadata } = trpc.chats.listAgentMetadata.useQuery(undefined, {
    refetchInterval: 2_000,
  })
  const chatTags = useMemo(
    () =>
      tagAssignments
        .filter((assignment) => assignment.chatId === parentChatId)
        .map((assignment) => assignment.tag),
    [parentChatId, tagAssignments],
  )
  const chatAgentLabels = useMemo(
    () => (agentMetadata?.labels ?? []).filter((label) => label.chatId === parentChatId),
    [agentMetadata?.labels, parentChatId],
  )
  const chatAgentWait = useMemo(
    () => (agentMetadata?.waits ?? []).find((wait) => wait.chatId === parentChatId),
    [agentMetadata?.waits, parentChatId],
  )
  const agentMetadataUtils = trpc.useUtils().chats.listAgentMetadata
  const dismissAgentWait = trpc.chats.dismissAgentWait.useMutation({
    onSuccess: () => void agentMetadataUtils.invalidate(),
  })
  const handleDismissAgentWait = useCallback(() => {
    if (chatAgentWait?.status === "failed") dismissAgentWait.mutate({ waitId: chatAgentWait.id })
  }, [chatAgentWait?.id, chatAgentWait?.status, dismissAgentWait])
  const providerMeta = getHarnessChipMeta(provider)
  const isAgentsSidebarOpen = useAtomValue(agentsSidebarOpenAtom)

  // Plan mode state (per-subChat using atomFamily)
  const [subChatMode, setSubChatMode] = useAtom(subChatModeAtomFamily(subChatId))
  const persistedModeRef = useRef<AgentMode>(subChatMode)
  const latestRequestedModeRef = useRef<AgentMode>(subChatMode)
  const modeMutationTailRef = useRef<Promise<void>>(Promise.resolve())

  // Mutation for updating sub-chat mode in database
  const updateSubChatModeMutation = api.agents.updateSubChatMode.useMutation()
  const queueModePersistence = useCallback(
    (mode: AgentMode) => {
      latestRequestedModeRef.current = mode
      if (subChatId.startsWith("temp-")) return

      modeMutationTailRef.current = modeMutationTailRef.current
        .catch(() => undefined)
        .then(async () => {
          try {
            await updateSubChatModeMutation.mutateAsync({ subChatId, mode })
            persistedModeRef.current = mode
            void utils.agents.getAgentChat.invalidate({ chatId: parentChatId })
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error)
            if (message === "Sub-chat not found") {
              console.warn("Sub-chat not found in DB, keeping local mode state")
              return
            }
            if (latestRequestedModeRef.current === mode) {
              const revertedMode = persistedModeRef.current
              setSubChatMode(revertedMode)
              subChatStore.getState().updateSubChatMode(subChatId, revertedMode)
            }
            console.error("Failed to update sub-chat mode:", message)
          }
        })
    },
    [parentChatId, setSubChatMode, subChatId, updateSubChatModeMutation, utils.agents.getAgentChat],
  )

  // Sync atomFamily mode to Zustand store on mount/subChatId change
  // This ensures the sidebar shows the correct mode icon
  useEffect(() => {
    if (subChatId) {
      // Read mode directly from atomFamily to ensure we get the correct value
      const mode = appStore.get(subChatModeAtomFamily(subChatId))
      subChatStore.getState().updateSubChatMode(subChatId, mode)
    }
  }, [subChatId])

  // NOTE: We no longer clear caches on deactivation.
  // With proper subChatId isolation, each chat's caches are separate.
  // Caches are only cleared when no ChatViewInner instance is mounted for this sub-chat.
  useEffect(() => {
    const prevCount = mountedChatViewInnerCounts.get(subChatId) ?? 0
    const nextCount = prevCount + 1
    mountedChatViewInnerCounts.set(subChatId, nextCount)
    markSubChatLive(subChatId)

    const pendingCleanup = pendingSubChatCleanupTimers.get(subChatId)
    if (pendingCleanup) {
      clearTimeout(pendingCleanup)
      pendingSubChatCleanupTimers.delete(subChatId)
    }

    return () => {
      const currentCount = mountedChatViewInnerCounts.get(subChatId) ?? 0
      const remainingCount = Math.max(0, currentCount - 1)
      if (remainingCount === 0) {
        mountedChatViewInnerCounts.delete(subChatId)
      } else {
        mountedChatViewInnerCounts.set(subChatId, remainingCount)
      }

      if (remainingCount > 0) {
        return
      }

      const existingTimeoutId = pendingSubChatCleanupTimers.get(subChatId)
      if (existingTimeoutId) {
        clearTimeout(existingTimeoutId)
      }

      const timeoutId = setTimeout(() => {
        pendingSubChatCleanupTimers.delete(subChatId)
        const mountedCountNow = mountedChatViewInnerCounts.get(subChatId) ?? 0

        if (mountedCountNow > 0) {
          return
        }

        if (useStreamingStatusStore.getState().isStreaming(subChatId)) return
        if ((useMessageQueueStore.getState().queues[subChatId]?.length ?? 0) > 0) return

        retireSubChat(subChatId)
      }, 100)

      pendingSubChatCleanupTimers.set(subChatId, timeoutId)
    }
  }, [subChatId])

  // Handle mode changes - updates atomFamily, store, and database together
  // No effect needed - this is called directly when user toggles mode
  const handleModeChange = useCallback(
    (newMode: AgentMode) => {
      // Update atomFamily (source of truth for UI)
      setSubChatMode(newMode)

      // Update Zustand store (for other components that read from store)
      subChatStore.getState().updateSubChatMode(subChatId, newMode)

      queueModePersistence(newMode)
    },
    [queueModePersistence, setSubChatMode, subChatId],
  )

  // File/image upload hook
  const {
    images,
    files,
    handleAddAttachments: handleAddPreviewAttachments,
    removeImage,
    removeFile,
    clearAll,
    isUploading,
    setImagesFromDraft,
    setFilesFromDraft,
  } = useAgentsFileUpload()

  const attachmentUtils = trpc.useUtils()
  const attachmentImportMutation = trpc.attachments.importFile.useMutation({
    onSuccess: () => {
      attachmentUtils.attachments.listByChat.invalidate({ chatId: parentChatId })
    },
    onError: (error) => {
      toast.error(error.message || "Failed to persist attachment")
    },
  })
  const attachmentTextMutation = trpc.attachments.createText.useMutation({
    onSuccess: () => {
      attachmentUtils.attachments.listByChat.invalidate({ chatId: parentChatId })
    },
    onError: (error) => {
      toast.error(error.message || "Failed to persist pasted text")
    },
  })

  const persistAttachments = useCallback(
    async (inputFiles: File[]) => {
      const storedPaths = new Map<File, string>()
      for (const file of inputFiles) {
        if (file.size > MAX_ATTACHMENT_BYTES) {
          toast.error(`Attachment exceeds the ${MAX_ATTACHMENT_BYTES}-byte size limit`)
          continue
        }
        const buffer = await file.arrayBuffer().catch(() => null)
        if (!buffer) {
          toast.error(`Could not read ${file.name}`)
          continue
        }
        const bytes = new Uint8Array(buffer)
        let binary = ""
        for (let offset = 0; offset < bytes.length; offset += 32_768) {
          binary += String.fromCharCode(...bytes.subarray(offset, offset + 32_768))
        }
        const dataBase64 = btoa(binary)
        const attachment = await attachmentImportMutation
          .mutateAsync({
            chatId: parentChatId,
            taskId: taskId ?? undefined,
            dataBase64,
            name: file.name,
            kind: file.type.startsWith("image/") ? "image" : "file",
            mimeType: file.type.startsWith("image/")
              ? file.type
              : normalizeNonImageAttachmentMimeType(file.type),
          })
          .catch(() => null)
        if (attachment?.storedPath) storedPaths.set(file, attachment.storedPath)
      }
      return storedPaths
    },
    [attachmentImportMutation, parentChatId, taskId],
  )

  const handleAddAttachments = useCallback(
    async (inputFiles: File[]) => {
      const boundedFiles = inputFiles.filter((file) => {
        if (file.size <= MAX_ATTACHMENT_BYTES) return true
        toast.error(`Attachment exceeds the ${MAX_ATTACHMENT_BYTES}-byte size limit`)
        return false
      })
      if (boundedFiles.length === 0) return
      await handleAddPreviewAttachments(boundedFiles, persistAttachments)
    },
    [handleAddPreviewAttachments, persistAttachments],
  )

  // Text context selection hook (for selecting text from assistant messages and diff)
  const {
    textContexts,
    diffTextContexts,
    addTextContext: addTextContextOriginal,
    addDiffTextContext,
    removeTextContext,
    removeDiffTextContext,
    clearTextContexts,
    clearDiffTextContexts,
    textContextsRef,
    diffTextContextsRef,
    setTextContextsFromDraft,
    setDiffTextContextsFromDraft,
  } = useTextContextSelection()

  const handleReplyToMessage = useCallback(
    (message: { id: string; role: "user" | "assistant"; text: string }) => {
      if (!message.text.trim()) return
      setTextContextsFromDraft([
        ...textContextsRef.current.filter((context) => !context.replyRole),
        {
          id: crypto.randomUUID(),
          text: message.text,
          sourceMessageId: message.id,
          replyRole: message.role,
          preview: createTextPreview(message.text),
          createdAt: new Date(),
        },
      ])
      editorRef.current?.focus()
    },
    [setTextContextsFromDraft, textContextsRef],
  )
  // Pasted text files (large pasted text saved as files)
  const {
    pastedTexts,
    addPastedText: addPastedTextFile,
    addChatHistoryFile,
    removePastedText,
    clearPastedTexts,
    pastedTextsRef,
    setPastedTextsFromDraft,
  } = usePastedTextFiles(subChatId)

  const addPastedText = useCallback(
    async (text: string) => {
      await addPastedTextFile(text)
      attachmentTextMutation.mutate({
        chatId: parentChatId,
        taskId: taskId ?? undefined,
        kind: "pasted-text",
        name: `pasted-text-${new Date().toISOString().replace(/[:.]/g, "-")}.txt`,
        contentText: text,
      })
    },
    [addPastedTextFile, attachmentTextMutation, parentChatId, taskId],
  )

  // Consume pending chat history file when this sub-chat is the target
  useEffect(() => {
    const pending = appStore.get(pendingChatHistoryAtom)
    if (pending && pending.subChatId === subChatId) {
      addChatHistoryFile(pending.file)
      appStore.set(pendingChatHistoryAtom, null)
    }
  }, [subChatId, addChatHistoryFile])

  // File contents cache - stores content for file mentions (keyed by mentionId)
  // This content gets added to the prompt when sending, without showing a separate card
  const fileContentsRef = useRef<Map<string, string>>(new Map())
  const cacheFileContent = useCallback((mentionId: string, content: string) => {
    fileContentsRef.current.set(mentionId, content)
  }, [])
  const clearFileContents = useCallback(() => {
    fileContentsRef.current.clear()
  }, [])

  // Clear file contents cache when switching subChats to prevent stale data
  useEffect(() => {
    fileContentsRef.current.clear()
  }, [subChatId])

  // Quick comment state
  const [quickCommentState, setQuickCommentState] = useState<{
    selectedText: string
    source: TextSelectionSource
    rect: DOMRect
  } | null>(null)

  // Message queue for sending messages while streaming
  const queue = useMessageQueueStore((s) => s.queues[subChatId] ?? EMPTY_QUEUE)
  const isProcessingMessage = useMessageQueueStore((s) => Boolean(s.processingQueues[subChatId]))
  const addToQueue = useMessageQueueStore((s) => s.addToQueue)
  const removeFromQueue = useMessageQueueStore((s) => s.removeFromQueue)
  const popItemFromQueue = useMessageQueueStore((s) => s.popItem)
  const reorderQueueItem = useMessageQueueStore((s) => s.reorderItem)

  // Plan approval pending state (for tool approval loading)
  const [planApprovalPending, setPlanApprovalPending] = useState<Record<string, boolean>>({})

  // Track chat changes for rename trigger reset
  const chatRef = useRef<Chat<any> | null>(null)

  if (prevSubChatIdRef.current !== subChatId) {
    hasTriggeredRenameRef.current = false // Reset on sub-chat change
    hasTriggeredAutoGenerateRef.current = false // Reset auto-generate on sub-chat change
    prevSubChatIdRef.current = subChatId
  }
  chatRef.current = chat

  // Restore draft when subChatId changes (switching between sub-chats)
  const prevSubChatIdForDraftRef = useRef<string | null>(null)
  useEffect(() => {
    // Restore full draft (text + attachments + text contexts) for new sub-chat
    const savedDraft = parentChatId ? getSubChatDraftFull(parentChatId, subChatId) : null

    if (savedDraft) {
      // Restore text
      if (savedDraft.text) {
        editorRef.current?.setValue(savedDraft.text)
      } else {
        editorRef.current?.clear()
      }
      // Restore images
      if (savedDraft.images.length > 0) {
        setImagesFromDraft(savedDraft.images)
      } else {
        clearAll()
      }
      // Restore files
      if (savedDraft.files.length > 0) {
        setFilesFromDraft(savedDraft.files)
      }
      // Restore text contexts
      if (savedDraft.textContexts.length > 0) {
        setTextContextsFromDraft(savedDraft.textContexts)
      } else {
        clearTextContexts()
      }
    } else if (prevSubChatIdForDraftRef.current && prevSubChatIdForDraftRef.current !== subChatId) {
      // Clear everything when switching to a sub-chat with no draft
      editorRef.current?.clear()
      clearAll()
      clearTextContexts()
    }

    prevSubChatIdForDraftRef.current = subChatId
  }, [
    subChatId,
    parentChatId,
    setImagesFromDraft,
    setFilesFromDraft,
    setTextContextsFromDraft,
    clearAll,
    clearTextContexts,
  ])

  // Use subChatId as stable key to prevent HMR-induced duplicate resume requests
  // resume: !!streamId to reconnect to active streams (background streaming support)
  const { messages, sendMessage, status, error, stop, regenerate, setMessages } = useChat({
    id: subChatId,
    chat,
    resume: !!streamId,
    experimental_throttle: 50, // Throttle updates to reduce re-renders during streaming
  })

  useEffect(() => {
    if (!import.meta.env.DEV) return
    const refreshPersistedMessages = (event: Event) => {
      const detail = (event as CustomEvent<{ subChatId?: string; messages?: unknown[] }>).detail
      if (detail?.subChatId !== subChatId || !Array.isArray(detail.messages)) return
      setMessages(detail.messages as Parameters<typeof setMessages>[0])
    }
    window.addEventListener("flapstack-dev-chat-refresh", refreshPersistedMessages)
    return () => window.removeEventListener("flapstack-dev-chat-refresh", refreshPersistedMessages)
  }, [setMessages, subChatId])

  // Refs for useChat functions to keep callbacks stable across renders
  const sendMessageRef = useRef(sendMessage)
  sendMessageRef.current = sendMessage
  const stopRef = useRef(stop)
  stopRef.current = stop
  const rememberMessagedProject = useCallback(() => {
    appStore.set(lastMessagedProjectIdAtom, projectId ?? null)
  }, [projectId])

  const isStreaming = status === "streaming" || status === "submitted"
  const stoppedPromptId = status === "ready" ? latestStoppedChatPromptId(messages) : null
  const { data: activityPage } = trpc.agentActivity.list.useQuery(
    {
      chatId: parentChatId,
      limit: 100,
      direction: "backward",
      corruptionMode: "redacted-placeholder",
    },
    // Polled while streaming, which is exactly when the main thread is busiest.
    // A 100-row activity list is not perceptibly staler at 0.4 Hz than at 1 Hz.
    { enabled: isActive, refetchInterval: isStreaming ? 2_500 : false },
  )
  const {
    data: latestRun,
    isFetching: isCheckingLatestRun,
    refetch: refetchLatestRun,
  } = trpc.runs.latestForSubChat.useQuery(
    { chatId: parentChatId, subChatId },
    {
      enabled: isActive,
      refetchInterval: (query) =>
        stoppedPromptId &&
        (query.state.data?.status === "pending" || query.state.data?.status === "running")
          ? 500
          : false,
    },
  )
  const isLatestRunActive = latestRun?.status === "pending" || latestRun?.status === "running"
  const retryingPersistedRunId = useRef<string | null>(null)
  useEffect(() => {
    if (isActive) void refetchLatestRun()
  }, [isActive, isStreaming, stoppedPromptId, activityPage, refetchLatestRun])
  useEffect(() => {
    if (latestRun && latestRun.id !== retryingPersistedRunId.current) {
      retryingPersistedRunId.current = null
    }
  }, [latestRun])

  // Ref for isStreaming to use in callbacks/effects that need fresh value
  const isStreamingRef = useRef(isStreaming)
  isStreamingRef.current = isStreaming

  // Track compacting status from SDK
  const compactingSubChats = useAtomValue(compactingSubChatsAtom)
  const isCompacting = compactingSubChats.has(subChatId)

  // Desktop/fullscreen state for window drag region
  const isDesktop = useAtomValue(isDesktopAtom)
  const isFullscreen = useAtomValue(isFullscreenAtom)

  const supportsManualCompact = provider === "claude-code" || provider === "antigravity"

  // Handler to trigger manual context compaction
  const handleCompact = useCallback(() => {
    if (!supportsManualCompact || isStreamingRef.current) return
    sendMessageRef.current({
      role: "user",
      parts: [{ type: "text", text: "/compact" }],
    })
    rememberMessagedProject()
  }, [rememberMessagedProject, supportsManualCompact])

  // Handler to stop streaming - memoized to prevent ChatInputArea re-renders
  const handleStop = useCallback(async () => {
    // Mark as manually aborted to prevent completion sound
    agentChatStore.setManuallyAborted(subChatId, true)
    useMessageQueueStore.getState().holdQueue(subChatId)
    await stopRef.current()
  }, [subChatId])

  // Wrapper for addTextContext that handles TextSelectionSource
  const addTextContext = useCallback(
    (text: string, source: TextSelectionSource) => {
      if (source.type === "assistant-message" || source.type === "user-message") {
        addTextContextOriginal(text, source.messageId)
      } else if (source.type === "diff") {
        addDiffTextContext(text, source.filePath, source.lineNumber, source.lineType)
      } else if (source.type === "tool-edit") {
        // Tool edit selections are treated as code selections (similar to diff)
        addDiffTextContext(text, source.filePath)
      } else if (source.type === "plan") {
        // Plan selections are treated as code selections (similar to diff)
        addDiffTextContext(text, source.planPath)
      } else if (source.type === "file-viewer") {
        // File viewer selections are treated as code selections
        addDiffTextContext(text, source.filePath)
      }
    },
    [addTextContextOriginal, addDiffTextContext],
  )

  // Focus handler for text selection popover - focus chat input after adding to context
  const handleFocusInput = useCallback(() => {
    editorRef.current?.focus()
  }, [])

  // Listen for file-viewer "Add to Context" from the custom context menu
  useEffect(() => {
    if (!isActive || !acceptsGlobalShortcuts) return

    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail as {
        text: string
        source: TextSelectionSource
      }
      if (detail.text && detail.source) {
        addTextContext(detail.text, detail.source)
        editorRef.current?.focus()
      }
    }
    window.addEventListener("file-viewer-add-to-context", handler)
    return () => window.removeEventListener("file-viewer-add-to-context", handler)
  }, [addTextContext, isActive])

  // Listen for file-tree "Add to Chat Context" - inserts file mention chip
  useEffect(() => {
    if (!isActive) return

    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail as {
        id: string
        label: string
        path: string
        repository: string
        type: string
      }
      if (detail.id && detail.label) {
        editorRef.current?.insertMention({
          id: detail.id,
          label: detail.label,
          path: detail.path,
          repository: detail.repository,
          type: detail.type as "file" | "folder",
        })
        editorRef.current?.focus()
      }
    }
    window.addEventListener("file-tree-mention", handler)
    return () => window.removeEventListener("file-tree-mention", handler)
  }, [isActive])

  // Handler for quick comment trigger from popover
  const handleQuickComment = useCallback(
    (text: string, source: TextSelectionSource, rect: DOMRect) => {
      setQuickCommentState({ selectedText: text, source, rect })
    },
    [],
  )

  // Handler for quick comment submission
  const handleQuickCommentSubmit = useCallback(
    (comment: string, selectedText: string, source: TextSelectionSource) => {
      // Format message with mention token + comment
      const preview = selectedText.slice(0, 50).replace(/[:\[\]]/g, "")
      const encodedText = utf8ToBase64(selectedText)

      let mentionToken: string
      if (source.type === "diff") {
        const lineNum = source.lineNumber || 0
        mentionToken = `@[${MENTION_PREFIXES.DIFF}${source.filePath}:${lineNum}:${preview}:${encodedText}]`
      } else if (source.type === "tool-edit") {
        // Tool edit is treated as code/diff context
        mentionToken = `@[${MENTION_PREFIXES.DIFF}${source.filePath}:0:${preview}:${encodedText}]`
      } else {
        mentionToken = `@[${MENTION_PREFIXES.QUOTE}${preview}:${encodedText}]`
      }

      const message = `${mentionToken} ${comment}`

      // If streaming, add to queue
      if (isStreamingRef.current) {
        const item = createQueueItem(generateQueueId(), message)
        addToQueue(subChatId, item)
        toast.success("Reply queued", {
          description: "Will be sent when current response completes",
        })
      } else {
        // Send directly
        sendMessageRef.current({
          role: "user",
          parts: [{ type: "text", text: message }],
        })
        toast.success("Reply sent")
      }
      rememberMessagedProject()

      // Clear state and selection
      setQuickCommentState(null)
      window.getSelection()?.removeAllRanges()
    },
    [addToQueue, rememberMessagedProject, subChatId],
  )

  // Handler for quick comment cancel
  const handleQuickCommentCancel = useCallback(() => {
    setQuickCommentState(null)
  }, [])

  // Sync loading status to atom for UI indicators
  // When streaming starts, set loading. When it stops, clear loading.
  // Unseen changes, sound notification, and sidebar refresh are handled in onFinish callback
  const setLoadingSubChats = useSetAtom(loadingSubChatsAtom)

  useEffect(() => {
    const storedParentChatId = agentChatStore.getParentChatId(subChatId)
    if (!storedParentChatId) return

    if (isStreaming) {
      setLoading(setLoadingSubChats, subChatId, storedParentChatId)
    } else {
      clearLoading(setLoadingSubChats, subChatId)
    }
  }, [isStreaming, subChatId, setLoadingSubChats])

  // Watch for pending PR message and send it
  const [pendingPrMessage, setPendingPrMessage] = useAtom(pendingPrMessageAtom)

  useEffect(() => {
    if (pendingPrMessage?.subChatId === subChatId && !isStreaming) {
      // Clear the pending message immediately to prevent double-sending
      setPendingPrMessage(null)

      // Send the message to Claude
      sendMessage({
        role: "user",
        parts: [{ type: "text", text: pendingPrMessage.message }],
      })

      // Reset creating PR state after message is sent
      setIsCreatingPr(false)

      // Ensure the target sub-chat is focused after sending
      const store = subChatStore.getState()
      store.addToOpenSubChats(subChatId)
      store.setActiveSubChat(subChatId)
    }
  }, [pendingPrMessage, isStreaming, sendMessage, setPendingPrMessage, setIsCreatingPr, subChatId])

  // Watch for pending Review message and send it
  const [pendingReviewMessage, setPendingReviewMessage] = useAtom(pendingReviewMessageAtom)

  useEffect(() => {
    if (pendingReviewMessage?.subChatId === subChatId && !isStreaming) {
      // Clear the pending message immediately to prevent double-sending
      setPendingReviewMessage(null)

      // Send the message to Claude
      sendMessage({
        role: "user",
        parts: [{ type: "text", text: pendingReviewMessage.message }],
      })
    }
  }, [pendingReviewMessage, isStreaming, sendMessage, setPendingReviewMessage, subChatId])

  // Watch for pending conflict resolution message and send it
  const [pendingConflictMessage, setPendingConflictMessage] = useAtom(
    pendingConflictResolutionMessageAtom,
  )

  useEffect(() => {
    if (pendingConflictMessage?.subChatId === subChatId && !isStreaming) {
      // Clear the pending message immediately to prevent double-sending
      setPendingConflictMessage(null)

      // Send the message to Claude
      sendMessage({
        role: "user",
        parts: [{ type: "text", text: pendingConflictMessage.message }],
      })
    }
  }, [pendingConflictMessage, isStreaming, sendMessage, setPendingConflictMessage, subChatId])

  // Handle pending "Build plan" from sidebar (atom - effect is defined after handleApprovePlan)
  const [pendingBuildPlanSubChatId, setPendingBuildPlanSubChatId] = useAtom(
    pendingBuildPlanSubChatIdAtom,
  )

  // Pending user questions from AskUserQuestion tool
  const [pendingQuestionsMap, setPendingQuestionsMap] = useAtom(pendingUserQuestionsAtom, {
    store: appStore,
  })
  // Get pending questions for this specific subChat
  const pendingQuestions = pendingQuestionsMap.get(subChatId) ?? null

  // Expired user questions (timed out but still answerable as normal messages)
  const [expiredQuestionsMap, setExpiredQuestionsMap] = useAtom(expiredUserQuestionsAtom, {
    store: appStore,
  })
  const expiredQuestions = expiredQuestionsMap.get(subChatId) ?? null
  const [agentInputHydrationError, setAgentInputHydrationError] = useState<string | null>(null)
  const [hydratedAgentInputRequestIds, setHydratedAgentInputRequestIds] = useState<string[]>([])

  useEffect(() => {
    let disposed = false
    const hydrate = () => {
      void trpcClient.agentInput.list
        .query({ chatId: subChatId })
        .then((requests) => {
          if (disposed) return
          setAgentInputHydrationError(null)
          setHydratedAgentInputRequestIds(requests.map((request) => request.requestId))
          for (const request of requests) {
            const nextPending = new Map(appStore.get(pendingUserQuestionsAtom))
            nextPending.set(
              subChatId,
              toPendingAgentInput(request, { chatId: parentChatId, subChatId }),
            )
            appStore.set(pendingUserQuestionsAtom, nextPending)

            const expired = appStore.get(expiredUserQuestionsAtom)
            if (expired.has(subChatId)) {
              const nextExpired = new Map(expired)
              nextExpired.delete(subChatId)
              appStore.set(expiredUserQuestionsAtom, nextExpired)
            }
          }
        })
        .catch((error) => {
          if (!disposed) {
            setAgentInputHydrationError(error instanceof Error ? error.message : String(error))
          }
        })
    }
    hydrate()
    return () => {
      disposed = true
    }
  }, [parentChatId, subChatId])

  useEffect(() => {
    if (!window.desktopApi?.onDevMcpAgentInput) return
    return window.desktopApi.onDevMcpAgentInput((payload) => {
      handleAgentInputChunk(payload, { chatId: parentChatId, subChatId })
    })
  }, [parentChatId, subChatId])

  // Unified display questions: prefer pending (live), fall back to expired
  const displayQuestions = pendingQuestions ?? expiredQuestions
  const questionDictation = useDictationSession()
  const isQuestionExpired = !pendingQuestions && !!expiredQuestions
  const isQuestionContinuation =
    isQuestionExpired ||
    displayQuestions?.request?.capability.mode === "continuation" ||
    displayQuestions?.request?.capability.mode === "unsupported"
  const { open: questionDialogOpen, setOpen: setQuestionDialogOpen } = useAgentInputDisclosure(
    displayQuestions?.toolUseId,
    isActive,
    displayQuestions?.request?.kind !== "permission",
  )

  useEffect(() => {
    if (!import.meta.env.DEV || !trpcClient.devMcpTestControl) return
    void trpcClient.devMcpTestControl.reportAgentInputRendererState.mutate({
      parentChatId,
      subChatId,
      pendingRequestIds: [...appStore.get(pendingUserQuestionsAtom).values()].map(
        (request) => request.toolUseId,
      ),
      hydratedRequestIds: hydratedAgentInputRequestIds,
      expiredRequestIds: [...appStore.get(expiredUserQuestionsAtom).values()].map(
        (request) => request.toolUseId,
      ),
      dialogOpen: questionDialogOpen,
      hydrationError: agentInputHydrationError,
      observedAt: Date.now(),
    })
  }, [
    agentInputHydrationError,
    hydratedAgentInputRequestIds,
    expiredQuestionsMap,
    parentChatId,
    pendingQuestionsMap,
    questionDialogOpen,
    subChatId,
  ])

  useEffect(() => {
    if (!pendingQuestions) return
    if (notifiedPendingQuestionIdsRef.current.has(pendingQuestions.toolUseId)) return

    notifiedPendingQuestionIdsRef.current.add(pendingQuestions.toolUseId)
    notifyAgentNeedsInput("", {
      chatId: parentChatId,
      subChatId,
      parentChatName: workspaceName || undefined,
      permission: pendingQuestions.request?.kind === "permission",
    })
  }, [notifyAgentNeedsInput, parentChatId, pendingQuestions, subChatId, workspaceName])

  // Track whether chat input has content (for custom text with questions)
  const [, setInputHasContent] = useState(false)

  // Memoize the last assistant message to avoid unnecessary recalculations
  const lastAssistantMessage = useMemo(
    () => messages.findLast((m) => m.role === "assistant"),
    [messages],
  )
  const previousAutoReadStreamingRef = useRef(isStreaming)

  // Starting a new run preempts playback. Completion playback is driven by the
  // Chat onFinish success boundary below, not by a generic streaming=false edge.
  useEffect(() => {
    const wasStreaming = previousAutoReadStreamingRef.current
    previousAutoReadStreamingRef.current = isStreaming
    if (isStreaming) {
      if (!wasStreaming) {
        stopManagedSpeech()
        void trpcClient.speech.stopSpeaking.mutate()
      }
    }
  }, [isStreaming])

  // Pre-compute token data for ChatInputArea to avoid passing unstable messages array.
  // Prefer the latest assistant metadata that actually includes token/context fields.
  // This keeps the indicator stable while a new assistant message is streaming.
  const runtimeUsage = useMemo(
    () => resolveContextUsage(activityPage?.events ?? [], subChatId, provider),
    [activityPage?.events, provider, subChatId],
  )
  const runtimeMessageUsage = useMemo<AgentMessageMetadata | undefined>(
    () =>
      runtimeUsage?.inputTokens != null
        ? {
            runId: runtimeUsage.runId,
            transport: `${provider}-runtime`,
            inputTokens: runtimeUsage.inputTokens,
            outputTokens: runtimeUsage.outputTokens,
            reasoningTokens: runtimeUsage.reasoningTokens,
            cacheReadInputTokens: runtimeUsage.cachedTokens,
          }
        : undefined,
    [runtimeUsage],
  )
  const messageTokenData = useMemo(() => {
    const lastAssistantWithTokenData = [...messages].reverse().find((msg) => {
      if (msg.role !== "assistant" || !msg.metadata) return false
      const metadata = msg.metadata as {
        inputTokens?: number
        outputTokens?: number
        totalTokens?: number
        cacheReadInputTokens?: number
        cacheCreationInputTokens?: number
        modelContextWindow?: number
        modelContextUsed?: number
      }

      return (
        metadata.inputTokens !== undefined ||
        metadata.outputTokens !== undefined ||
        metadata.totalTokens !== undefined ||
        metadata.cacheReadInputTokens !== undefined ||
        metadata.cacheCreationInputTokens !== undefined ||
        metadata.modelContextUsed !== undefined ||
        metadata.modelContextWindow !== undefined
      )
    })

    const metadata = lastAssistantWithTokenData?.metadata as
      | {
          inputTokens?: number
          outputTokens?: number
          totalTokens?: number
          totalCostUsd?: number
          cacheReadInputTokens?: number
          cacheCreationInputTokens?: number
          modelContextWindow?: number
          modelContextUsed?: number
        }
      | undefined

    const cacheReadInputTokens = metadata?.cacheReadInputTokens || 0
    const cacheCreationInputTokens = metadata?.cacheCreationInputTokens || 0
    const codexInputTokensFromTotal =
      metadata?.totalTokens !== undefined
        ? Math.max(0, metadata.totalTokens - (metadata?.outputTokens ?? 0))
        : undefined

    const totalInputTokens =
      runtimeUsage?.contextTokens ??
      metadata?.modelContextUsed ??
      (provider === "codex"
        ? (codexInputTokensFromTotal ?? metadata?.inputTokens ?? 0)
        : (metadata?.inputTokens || 0) + cacheReadInputTokens + cacheCreationInputTokens)
    const totalOutputTokens = metadata?.outputTokens || 0
    const totalCostUsd = metadata?.totalCostUsd || 0
    const contextWindow = runtimeUsage?.contextWindow ?? metadata?.modelContextWindow
    const totalChatTokens = resolveChatTokenUsage(messages, runtimeMessageUsage)

    // Keep this tied to rendered messages for memo comparator stability.
    const messageCount = messages.length

    return {
      totalInputTokens,
      totalOutputTokens,
      totalCostUsd,
      messageCount,
      contextWindow,
      totalChatTokens,
      autoCompactThreshold: runtimeUsage?.autoCompactThreshold,
      autoCompactEnabled: runtimeUsage?.autoCompactEnabled,
    }
  }, [messages, provider, runtimeMessageUsage, runtimeUsage])

  // Track previous streaming state to detect stream stop
  const prevIsStreamingRef = useRef(isStreaming)
  // Track if we recently stopped streaming (to prevent sync effect from restoring)
  const recentlyStoppedStreamRef = useRef(false)

  // Clear pending questions when streaming is aborted
  // This effect runs when isStreaming transitions from true to false
  useEffect(() => {
    const wasStreaming = prevIsStreamingRef.current
    prevIsStreamingRef.current = isStreaming

    // Provider-neutral requests are cleared only by lifecycle status events.
    // The legacy stream transition heuristic predates the shared owner.
    if (pendingQuestions?.request) return

    // Detect streaming stop transition
    if (wasStreaming && !isStreaming) {
      // Mark that we recently stopped streaming
      recentlyStoppedStreamRef.current = true
      // Clear the flag after a delay
      const flagTimeout = setTimeout(() => {
        recentlyStoppedStreamRef.current = false
      }, 500)

      // Streaming just stopped - if there's a pending question for this chat,
      // clear it after a brief delay (backend already handled the abort)
      if (pendingQuestions) {
        const timeout = setTimeout(() => {
          // Re-check if still showing the same question (might have been cleared by other means)
          setPendingQuestionsMap((current) => {
            if (current.has(subChatId)) {
              const newMap = new Map(current)
              newMap.delete(subChatId)
              return newMap
            }
            return current
          })
        }, 150) // Small delay to allow for race conditions with transport chunks
        return () => {
          clearTimeout(timeout)
          clearTimeout(flagTimeout)
        }
      }
      return () => clearTimeout(flagTimeout)
    }
  }, [isStreaming, subChatId, pendingQuestions, setPendingQuestionsMap])

  // Sync pending questions with messages state
  // This handles: 1) restoring on chat switch, 2) clearing when question is answered/timed out
  useEffect(() => {
    // Provider-neutral requests are authoritative even when a continuation
    // harness has no active paused stream. Status events own their cleanup.
    if (pendingQuestions?.request) return

    // Check if there's a pending AskUserQuestion in the last assistant message
    const pendingQuestionPart = lastAssistantMessage?.parts?.find(
      (part: any) =>
        part.type === "tool-AskUserQuestion" &&
        part.state !== "output-available" &&
        part.state !== "output-error" &&
        part.state !== "result" &&
        part.input?.questions,
    ) as any | undefined

    // Helper to clear pending question for this subChat
    const clearPendingQuestion = () => {
      setPendingQuestionsMap((current) => {
        if (current.has(subChatId)) {
          const newMap = new Map(current)
          newMap.delete(subChatId)
          return newMap
        }
        return current
      })
    }

    // If streaming and we already have a pending question for this chat, keep it
    // (transport will manage it via chunks)
    if (isStreaming && pendingQuestions) {
      // But if the question in messages is already answered, clear the atom
      if (!pendingQuestionPart) {
        // Check if the specific toolUseId is now answered
        const answeredPart = lastAssistantMessage?.parts?.find(
          (part: any) =>
            part.type === "tool-AskUserQuestion" &&
            part.toolCallId === pendingQuestions.toolUseId &&
            (part.state === "output-available" ||
              part.state === "output-error" ||
              part.state === "result"),
        )
        if (answeredPart) {
          clearPendingQuestion()
        }
      }
      return
    }

    // Not streaming - DON'T restore pending questions from messages
    // If stream is not active, the question is either:
    // 1. Already answered (state would be "output-available")
    // 2. Interrupted/aborted (should not show dialog)
    // 3. Timed out (should not show dialog)
    // We only show the question dialog during active streaming when
    // the backend is waiting for user response.
    if (pendingQuestionPart) {
      // Don't restore - if there's an existing pending question for this chat, clear it
      if (pendingQuestions) {
        clearPendingQuestion()
      }
    } else {
      // No pending question - clear if belongs to this sub-chat
      if (pendingQuestions) {
        clearPendingQuestion()
      }
    }
  }, [subChatId, lastAssistantMessage, isStreaming, pendingQuestions, setPendingQuestionsMap])

  // Helper to clear pending and expired questions for this subChat (used in callbacks)
  const clearPendingQuestionCallback = useCallback(() => {
    setPendingQuestionsMap((current) => {
      if (current.has(subChatId)) {
        const newMap = new Map(current)
        newMap.delete(subChatId)
        return newMap
      }
      return current
    })
    setExpiredQuestionsMap((current) => {
      if (current.has(subChatId)) {
        const newMap = new Map(current)
        newMap.delete(subChatId)
        return newMap
      }
      return current
    })
  }, [subChatId, setPendingQuestionsMap, setExpiredQuestionsMap])

  // Shared helpers for question answer handlers
  const formatAnswersAsText = useCallback(
    (answers: Record<string, string[]>): string =>
      displayQuestions?.questions
        .map((question) => `${question.question}: ${(answers[question.id] ?? []).join(", ")}`)
        .join("\n") ?? "",
    [displayQuestions],
  )

  const clearInputAndDraft = useCallback(() => {
    editorRef.current?.clear()
    if (parentChatId) {
      clearSubChatDraft(parentChatId, subChatId)
    }
  }, [parentChatId, subChatId])

  const sendUserMessage = useCallback(
    async (text: string) => {
      const queueState = useMessageQueueStore.getState()
      if (!queueState.tryAcquireProcessing(subChatId)) {
        throw new Error("Another message is already being sent for this chat")
      }
      const queueHold = queueState.getQueueHold(subChatId)
      try {
        const sendPromise = sendMessageRef.current({
          role: "user",
          parts: [{ type: "text", text }],
        })
        rememberMessagedProject()
        await sendPromise
      } finally {
        queueState.resumeQueue(subChatId, queueHold)
        queueState.releaseProcessing(subChatId)
      }
    },
    [rememberMessagedProject, subChatId],
  )

  // Handle answering questions
  const handleQuestionsAnswer = useCallback(
    async (answers: Record<string, string[]>) => {
      if (!displayQuestions) return

      try {
        if (isQuestionContinuation) {
          const questions = displayQuestions.questions
            .map((question, index) => `${index + 1}. ${question.question}`)
            .join("\n")
          await sendUserMessage(
            `${questions}\n\nAnswer (normal continuation):\n${formatAnswersAsText(answers)}`,
          )
          await trpcClient.agentInput.respond
            .mutate({
              requestId: displayQuestions.toolUseId,
              mode: "chat",
              answers,
              submittedAt: Date.now(),
            })
            .catch(() => ({ ok: false }))
          clearPendingQuestionCallback()
          return
        }

        const result = await trpcClient.agentInput.respond.mutate({
          requestId: displayQuestions.toolUseId,
          mode: "structured",
          answers,
          submittedAt: Date.now(),
        })
        if (!result.ok) throw new Error("The question request is no longer waiting.")
        clearPendingQuestionCallback()
      } catch (error) {
        toast.error("Could not submit agent answers", {
          description: error instanceof Error ? error.message : String(error),
        })
        throw error
      }
    },
    [
      displayQuestions,
      isQuestionContinuation,
      clearPendingQuestionCallback,
      sendUserMessage,
      formatAnswersAsText,
    ],
  )

  // Handle skipping questions
  const handleQuestionsSkip = useCallback(async () => {
    if (!displayQuestions) return

    if (isQuestionContinuation) {
      await trpcClient.agentInput.skip
        .mutate({
          requestId: displayQuestions.toolUseId,
          message: QUESTIONS_SKIPPED_MESSAGE,
        })
        .catch(() => ({ ok: false }))
      clearPendingQuestionCallback()
      return
    }

    try {
      const result = await trpcClient.agentInput.skip.mutate({
        requestId: displayQuestions.toolUseId,
        message: QUESTIONS_SKIPPED_MESSAGE,
      })
      if (!result.ok) throw new Error("The question request is no longer waiting.")
      clearPendingQuestionCallback()
    } catch (error) {
      toast.error("Could not skip agent questions", {
        description: error instanceof Error ? error.message : String(error),
      })
    }
  }, [displayQuestions, isQuestionContinuation, clearPendingQuestionCallback])

  // Ref to prevent double submit of question answer
  const isSubmittingQuestionAnswerRef = useRef(false)

  // Answer-in-chat uses the normal composer without starting a second turn when
  // the originating native request is still pending.
  const handleSubmitWithQuestionAnswer = useCallback(async () => {
    if (!displayQuestions) return
    if (isSubmittingQuestionAnswerRef.current) return
    isSubmittingQuestionAnswerRef.current = true

    try {
      // 1. Get custom text from input
      const customText = editorRef.current?.getValue()?.trim() || ""
      if (!customText) {
        isSubmittingQuestionAnswerRef.current = false
        return
      }

      const formattedAnswers = Object.fromEntries(
        displayQuestions.questions.map((question) => [question.id, [customText]]),
      )

      if (isQuestionContinuation) {
        await sendUserMessage(
          `${displayQuestions.questions.map((question, index) => `${index + 1}. ${question.question}`).join("\n")}\n\nAnswer (normal continuation):\n${customText}`,
        )
        await trpcClient.agentInput.respond
          .mutate({
            requestId: displayQuestions.toolUseId,
            mode: "chat",
            answers: formattedAnswers,
            submittedAt: Date.now(),
          })
          .catch(() => ({ ok: false }))
        clearPendingQuestionCallback()
        clearInputAndDraft()
      } else {
        const result = await trpcClient.agentInput.respond.mutate({
          requestId: displayQuestions.toolUseId,
          mode: "chat",
          answers: formattedAnswers,
          submittedAt: Date.now(),
        })
        if (!result.ok) throw new Error("The question request is no longer waiting.")
        clearPendingQuestionCallback()
        clearInputAndDraft()
      }
    } catch (error) {
      toast.error("Could not submit agent answer", {
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      isSubmittingQuestionAnswerRef.current = false
    }
  }, [
    displayQuestions,
    isQuestionContinuation,
    clearPendingQuestionCallback,
    clearInputAndDraft,
    sendUserMessage,
  ])

  // Memoize the callback to prevent ChatInputArea re-renders
  // Only provide callback when there's a pending or expired question for this subChat
  const submitWithQuestionAnswerCallback = useMemo(
    () => (displayQuestions ? handleSubmitWithQuestionAnswer : undefined),
    [displayQuestions, handleSubmitWithQuestionAnswer],
  )

  // Watch for pending auth retry message (after successful OAuth flow)
  const [pendingAuthRetry, setPendingAuthRetry] = useAtom(pendingAuthRetryMessageAtom)

  useEffect(() => {
    // Only retry when:
    // 1. There's a pending message
    // 2. readyToRetry is true (set by modal on OAuth success)
    // 3. We're in the correct chat
    // 4. Not currently streaming
    if (
      pendingAuthRetry &&
      pendingAuthRetry.readyToRetry &&
      pendingAuthRetry.subChatId === subChatId &&
      pendingAuthRetry.provider === provider &&
      !isStreaming
    ) {
      // Clear the pending message immediately to prevent double-sending
      setPendingAuthRetry(null)

      // Retry the existing last user turn through the transport. `regenerate`
      // reuses the current message list instead of appending another user
      // message, so auth recovery cannot create a duplicate bubble.
      void regenerate()
    }
  }, [pendingAuthRetry, provider, isStreaming, regenerate, setPendingAuthRetry, subChatId])

  const handlePlanApproval = useCallback(async (toolUseId: string, approved: boolean) => {
    if (!toolUseId) return
    setPlanApprovalPending((prev) => ({ ...prev, [toolUseId]: true }))
    try {
      await trpcClient.claude.respondToolApproval.mutate({
        toolUseId,
        approved,
      })
    } catch (error) {
      console.error("[plan-approval] Failed to respond:", error)
      toast.error("Failed to send plan approval. Please try again.")
    } finally {
      setPlanApprovalPending((prev) => {
        const next = { ...prev }
        delete next[toolUseId]
        return next
      })
    }
  }, [])

  // Handle plan approval - sends "Build plan" message and switches to Write mode.
  const handleApprovePlan = useCallback(() => {
    // Update store mode synchronously BEFORE sending (transport reads from store)
    subChatStore.getState().updateSubChatMode(subChatId, "write")

    // Sync mode to database for sidebar indicator (getPendingPlanApprovals)
    queueModePersistence("write")

    // Update atomFamily state (for UI) - this also syncs to store via effect
    setSubChatMode("write")

    const queueState = useMessageQueueStore.getState()
    if (!queueState.tryAcquireProcessing(subChatId)) return
    const queueHold = queueState.getQueueHold(subChatId)
    void sendMessageRef
      .current({
        role: "user",
        parts: [{ type: "text", text: "Implement plan" }],
      })
      .then(() => rememberMessagedProject())
      .catch((error: unknown) => {
        console.error("[handleApprovePlan] Failed to send plan approval:", error)
        toast.error("Failed to implement the plan")
      })
      .finally(() => {
        queueState.resumeQueue(subChatId, queueHold)
        queueState.releaseProcessing(subChatId)
      })
  }, [queueModePersistence, rememberMessagedProject, setSubChatMode, subChatId])

  // Handle pending "Build plan" from sidebar
  useEffect(() => {
    // Only trigger if this is the target sub-chat and we're active
    if (pendingBuildPlanSubChatId === subChatId && isActive) {
      setPendingBuildPlanSubChatId(null) // Clear immediately to prevent double-trigger
      handleApprovePlan()
    }
  }, [
    pendingBuildPlanSubChatId,
    subChatId,
    isActive,
    setPendingBuildPlanSubChatId,
    handleApprovePlan,
  ])

  // Detect PR URLs in assistant messages and store them
  // Initialize with existing PR URL to prevent duplicate toast on re-mount
  const detectedPrUrlRef = useRef<string | null>(existingPrUrl ?? null)

  useEffect(() => {
    // Only check after streaming ends
    if (isStreaming) return

    // Don't run until agentChat has loaded so we know the real existingPrUrl
    if (existingPrUrl === undefined) return

    // Sync ref when existingPrUrl loads (prevents re-detection on remount)
    if (existingPrUrl && !detectedPrUrlRef.current) {
      detectedPrUrlRef.current = existingPrUrl
    }

    // Look through messages for PR URLs
    for (const msg of messages) {
      if (msg.role !== "assistant") continue

      // Extract text content from message
      const textContent =
        msg.parts
          ?.filter((p: any) => p.type === "text")
          .map((p: any) => p.text)
          .join(" ") || ""

      // Match GitHub PR URL pattern
      const prUrlMatch = textContent.match(/https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/(\d+)/)

      if (prUrlMatch && prUrlMatch[0] !== detectedPrUrlRef.current) {
        const prUrl = prUrlMatch[0]
        const prNumber = parseInt(prUrlMatch[1], 10)

        // Store to prevent duplicate calls
        detectedPrUrlRef.current = prUrl

        // Update database
        trpcClient.chats.updatePrInfo.mutate({ chatId: parentChatId, prUrl, prNumber }).then(() => {
          // Invalidate the agentChat query to refetch with new PR info
          utils.agents.getAgentChat.invalidate({ chatId: parentChatId })
        })

        break // Only process first PR URL found
      }
    }
  }, [messages, isStreaming, parentChatId, existingPrUrl])

  // Track plan Edit completions to trigger sidebar refetch
  const triggerPlanEditRefetch = useSetAtom(
    useMemo(() => planEditRefetchTriggerAtomFamily(subChatId), [subChatId]),
  )
  const lastPlanEditCountRef = useRef(0)

  useEffect(() => {
    // Count completed plan Edits
    let completedPlanEdits = 0
    for (const msg of messages) {
      if (msg.role !== "assistant" || !(msg as any).parts) continue
      for (const part of (msg as any).parts as any[]) {
        if (
          part.type === "tool-Edit" &&
          part.state !== "input-streaming" &&
          part.state !== "pending" &&
          isPlanFile(part.input?.file_path || "")
        ) {
          completedPlanEdits++
        }
      }
    }

    // Trigger refetch if count increased (new Edit completed)
    if (completedPlanEdits > lastPlanEditCountRef.current) {
      lastPlanEditCountRef.current = completedPlanEdits
      triggerPlanEditRefetch()
    }
  }, [messages, triggerPlanEditRefetch])

  const { changedFiles: changedFilesForSubChat, recomputeChangedFiles } = useChangedFilesTracking(
    messages,
    subChatId,
    isStreaming,
    parentChatId,
    projectPath,
  )

  const codexRewind = trpc.chats.codexRewindTargets.useQuery(
    { subChatId },
    { enabled: provider === "codex" && !isStreaming, staleTime: 0 },
  )
  const pendingRewindMessageId = provider === "codex" ? codexRewind.data?.pendingMessageId : null
  const refreshCodexRewind = codexRewind.refetch
  useEffect(() => {
    if (provider === "codex" && !isStreaming) void refreshCodexRewind()
  }, [provider, isStreaming, refreshCodexRewind])

  const replaceOrRecoverMessage = useCallback(
    async (
      userMsg: (typeof messages)[0],
      intent: "recover-rewind" | "edit",
      editedText?: string,
    ) => {
      if (isRollingBack) {
        toast.error("A message update is already in progress")
        return
      }
      if (isStreaming) {
        toast.error("Wait for the response to finish before updating this message")
        return
      }

      // Find the index of this user message
      const userMsgIndex = messages.findIndex((m) => m.id === userMsg.id)
      if (userMsgIndex === -1) {
        toast.error("This message is no longer in the chat")
        return
      }

      if (intent === "recover-rewind" && pendingRewindMessageId !== userMsg.id) {
        toast.error("This message has no pending rewind")
        return
      }

      // Extract raw text from user message (includes mention tokens)
      const rawText =
        userMsg.parts
          ?.filter((p: any) => p.type === "text")
          .map((p: any) => p.text)
          .join("\n") || ""

      // Parse mention tokens from text to restore text contexts, diff contexts, and pasted texts
      const restoredTextContexts: SelectedTextContext[] = []
      const restoredDiffTextContexts: DiffTextContext[] = []
      const restoredPastedTexts: PastedTextFile[] = []
      let cleanedText = rawText

      const mentionRegex = /@\[([^\]]+)\]/g
      let match: RegExpExecArray | null
      const mentionsToRemove: string[] = []
      const phoneSeparator = rawText.indexOf("\n\n")
      const phoneReply =
        phoneSeparator >= 0 ? parseMessageReply(rawText.slice(0, phoneSeparator)) : null
      if (phoneReply) {
        const context: SelectedTextContext = {
          id: crypto.randomUUID(),
          sourceMessageId: phoneReply.messageId,
          replyRole: phoneReply.role,
          text: phoneReply.text,
          preview: createTextPreview(phoneReply.text),
          createdAt: new Date(),
        }
        restoredTextContexts.push(context)
        mentionsToRemove.push(textContextMention(context))
        cleanedText = rawText.slice(phoneSeparator + 2)
      }

      while ((match = mentionRegex.exec(cleanedText)) !== null) {
        const id = match[1]

        if (id.startsWith("quote:")) {
          const content = id.slice("quote:".length)
          const sepIdx = content.indexOf(":")
          if (sepIdx !== -1) {
            const preview = content.slice(0, sepIdx)
            const encoded = content.slice(sepIdx + 1)
            let fullText = preview
            try {
              fullText = base64ToUtf8(encoded)
            } catch {
              /* use preview */
            }
            const reply = parseMessageReply(fullText)
            restoredTextContexts.push({
              id: `tc_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
              text: reply?.text ?? fullText,
              sourceMessageId: reply?.messageId ?? "",
              replyRole: reply?.role,
              preview: createTextPreview(reply?.text ?? fullText),
              createdAt: new Date(),
            })
          }
          mentionsToRemove.push(match[0])
        } else if (id.startsWith("diff:")) {
          const content = id.slice("diff:".length)
          const parts = content.split(":")
          if (parts.length >= 3) {
            const filePath = parts[0] || ""
            const lineNumber = parseInt(parts[1] || "0", 10) || undefined
            const preview = parts[2] || ""
            const encoded = parts.slice(3).join(":")
            let fullText = preview
            try {
              if (encoded) fullText = base64ToUtf8(encoded)
            } catch {
              /* use preview */
            }
            restoredDiffTextContexts.push({
              id: `dtc_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
              text: fullText,
              filePath,
              lineNumber,
              preview: createTextPreview(fullText),
              createdAt: new Date(),
            })
          }
          mentionsToRemove.push(match[0])
        } else if (id.startsWith("pasted:") || id.startsWith("chat-history:")) {
          const isChatHistory = id.startsWith("chat-history:")
          const content = id.slice(isChatHistory ? "chat-history:".length : "pasted:".length)
          const pipeIdx = content.lastIndexOf("|")
          if (pipeIdx !== -1) {
            const beforePipe = content.slice(0, pipeIdx)
            const filePath = content.slice(pipeIdx + 1)
            const colonIdx = beforePipe.indexOf(":")
            if (colonIdx !== -1) {
              const size = parseInt(beforePipe.slice(0, colonIdx) || "0", 10)
              const preview = beforePipe.slice(colonIdx + 1)
              restoredPastedTexts.push({
                id: `pasted_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
                filePath,
                filename: filePath.split("/").pop() || "pasted.txt",
                size,
                preview,
                createdAt: new Date(),
                ...(isChatHistory ? { kind: "chatHistory" as const } : {}),
              })
            }
          }
          mentionsToRemove.push(match[0])
        }
      }

      // Remove mention tokens from text to get clean user text
      for (const mentionStr of mentionsToRemove) {
        cleanedText = cleanedText.replace(mentionStr, "")
      }
      cleanedText = cleanedText
        .split("\n")
        .map((line: string) => line.trim())
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim()

      // Extract images from user message for restoring into input
      const userMsgImages: UploadedImage[] = (userMsg.parts || [])
        .filter((p: any) => p.type === "data-image" && p.data)
        .map((p: any) => ({
          id: crypto.randomUUID(),
          filename: p.data.filename || "image",
          url:
            p.data.url ||
            (p.data.base64Data && p.data.mediaType
              ? `data:${p.data.mediaType};base64,${p.data.base64Data}`
              : ""),
          base64Data: p.data.base64Data,
          mediaType: p.data.mediaType,
          isLoading: false,
        }))
      const userMsgFiles = (userMsg.parts || [])
        .filter((part: any) => part.type === "data-file" && part.data)
        .map((part: any) => ({
          id: crypto.randomUUID(),
          filename: part.data.filename || "file",
          url: part.data.url || "",
          storedPath: part.data.storedPath,
          isLoading: false,
          size: part.data.size,
          type: part.data.mediaType,
        }))

      setIsRollingBack(true)

      try {
        const result =
          intent === "edit"
            ? await trpcClient.chats.editLatestUserMessage.mutate({
                subChatId,
                userMessageId: userMsg.id,
              })
            : await trpcClient.chats.rewindCodexToUserMessage.mutate({
                subChatId,
                userMessageId: userMsg.id,
              })
        if (intent === "recover-rewind") void refreshCodexRewind()

        if (!result.success) {
          toast.error(result.error)
          setIsRollingBack(false)
          return
        }

        // Update local state with truncated messages from server
        setMessages(result.messages)
        recomputeChangedFiles(result.messages)
        refreshDiff?.()

        if (intent === "edit") {
          if ("restoration" in result && result.restoration === "conversation-only") {
            toast.warning("Rewound the conversation only", {
              description:
                "This turn ran before file checkpoints, so earlier file changes were kept on disk.",
            })
          }
          const preservedParts = (userMsg.parts || []).filter((part: any) => part.type !== "text")
          const contextPrefix = mentionsToRemove.join(" ")
          const replacementText = [contextPrefix, editedText].filter(Boolean).join(" ")
          if (replacementText) preservedParts.push({ type: "text", text: replacementText })

          const queueState = useMessageQueueStore.getState()
          if (!queueState.tryAcquireProcessing(subChatId)) {
            editorRef.current?.setValue(editedText || "")
            toast.error("Another message is already being sent for this chat")
            return false
          }
          const queueHold = queueState.getQueueHold(subChatId)
          subChatStore.getState().updateSubChatTimestamp(subChatId)
          const sendPromise = sendMessageRef.current({ role: "user", parts: preservedParts })
          rememberMessagedProject()
          void sendPromise
            .catch((error: unknown) => {
              console.error("[handleEditLatestMessage] Error sending replacement:", error)
              editorRef.current?.setValue(editedText || "")
              toast.error("Failed to send edited message")
            })
            .finally(() => {
              queueState.resumeQueue(subChatId, queueHold)
              queueState.releaseProcessing(subChatId)
            })
          return true
        }

        // Restore all user message content into input
        editorRef.current?.clear()
        clearAll()
        clearTextContexts()
        clearDiffTextContexts()
        clearPastedTexts()
        if (cleanedText) {
          editorRef.current?.setValue(cleanedText)
        }
        if (userMsgImages.length > 0) {
          setImagesFromDraft(userMsgImages)
        }
        if (userMsgFiles.length > 0) {
          setFilesFromDraft(userMsgFiles)
        }
        if (restoredTextContexts.length > 0) {
          setTextContextsFromDraft(restoredTextContexts)
        }
        if (restoredDiffTextContexts.length > 0) {
          setDiffTextContextsFromDraft(restoredDiffTextContexts)
        }
        if (restoredPastedTexts.length > 0) {
          setPastedTextsFromDraft(restoredPastedTexts)
        }
        editorRef.current?.focus()
      } catch (error) {
        console.error("[replaceOrRecoverMessage] Error:", error)
        if (intent === "edit") {
          const editErrorMessage =
            error instanceof Error ? error.message : "The message could not be edited."
          toast.error("Failed to edit message", {
            description: editErrorMessage,
          })
        } else {
          toast.error("Could not confirm the pending rewind")
        }
      } finally {
        setIsRollingBack(false)
      }
    },
    [
      isRollingBack,
      isStreaming,
      pendingRewindMessageId,
      refreshCodexRewind,
      messages,
      setMessages,
      subChatId,
      recomputeChangedFiles,
      refreshDiff,
      clearAll,
      clearDiffTextContexts,
      clearPastedTexts,
      clearTextContexts,
      rememberMessagedProject,
      setImagesFromDraft,
      setFilesFromDraft,
      setTextContextsFromDraft,
      setDiffTextContextsFromDraft,
      setPastedTextsFromDraft,
    ],
  )

  const handleEditLatestMessage = useCallback(
    async (userMsg: (typeof messages)[0], text: string) =>
      Boolean(await replaceOrRecoverMessage(userMsg, "edit", text)),
    [replaceOrRecoverMessage],
  )
  const handleRecoverRewind = useCallback(
    (userMsg: (typeof messages)[0]) => replaceOrRecoverMessage(userMsg, "recover-rewind"),
    [replaceOrRecoverMessage],
  )

  // Creates a new sidebar chat with messages through the selected message.
  const isForkingRef = useRef(false)
  // Keep a ref to messages so the fork callback always has the latest
  // without adding `messages` to the dependency array (which would cause
  // frequent re-creations during streaming)
  const messagesForForkRef = useRef(messages)
  messagesForForkRef.current = messages
  const handleForkFromMessage = useCallback(
    async (messageId: string) => {
      if (isStreaming || isForkingRef.current) return
      isForkingRef.current = true

      try {
        // Pass messageIndex as fallback: AI SDK generates its own message IDs
        // which differ from the server-generated IDs stored in the DB.
        // The index lets the server find the correct cutoff even when IDs don't match.
        const messageIndex = messagesForForkRef.current.findIndex((m) => m.id === messageId)
        const result = await trpcClient.chats.forkSubChat.mutate({
          subChatId,
          messageId,
          ...(messageIndex !== -1 && { messageIndex }),
        })

        const newChat = result.chat
        const newSubChat = result.subChat
        const newMode = normalizeChatMode(newSubChat.mode)

        await Promise.all([
          localUtils.chats.list.invalidate({}),
          utils.agents.getAgentChat.invalidate({ chatId: newChat.id }),
        ])

        // Update Zustand sub-chat store
        const store = subChatStore.getState()
        store.addToAllSubChats({
          id: newSubChat.id,
          name: newSubChat.name || "Fork",
          created_at:
            newSubChat.createdAt instanceof Date
              ? newSubChat.createdAt.toISOString()
              : newSubChat.createdAt || new Date().toISOString(),
          mode: newMode,
        })

        // Set mode atom for the new sub-chat
        appStore.set(subChatModeAtomFamily(newSubChat.id), newMode)
        // Inherit model preferences from source sub-chat for deterministic behavior.
        appStore.set(
          subChatModelIdAtomFamily(newSubChat.id),
          appStore.get(subChatModelIdAtomFamily(subChatId)),
        )
        appStore.set(
          subChatClaudeEffortAtomFamily(newSubChat.id),
          appStore.get(subChatClaudeEffortAtomFamily(subChatId)),
        )
        appStore.set(
          subChatReasoningEnabledAtomFamily(newSubChat.id),
          appStore.get(subChatReasoningEnabledAtomFamily(subChatId)),
        )
        appStore.set(
          subChatCodexModelIdAtomFamily(newSubChat.id),
          appStore.get(subChatCodexModelIdAtomFamily(subChatId)),
        )
        appStore.set(
          subChatCodexReasoningAtomFamily(newSubChat.id),
          appStore.get(subChatCodexReasoningAtomFamily(subChatId)),
        )

        // Open and select the new top-level chat. Its canonical conversation
        // will hydrate from the newly created one-to-one internal row.
        appStore.set(openAgentChatIdsAtom, (current) =>
          current.includes(newChat.id) ? current : [...current, newChat.id],
        )
        appStore.set(selectedAgentChatIdAtom, newChat.id)
      } catch (error) {
        console.error("[handleForkFromMessage] Error:", error)
        toast.error("Failed to fork conversation")
      } finally {
        isForkingRef.current = false
      }
    },
    [isStreaming, subChatId, utils, localUtils],
  )

  // Sync local isRollingBack state to global atom (prevents multiple rollbacks across chats)
  const setIsRollingBackAtom = useSetAtom(isRollingBackAtom)
  useEffect(() => {
    setIsRollingBackAtom(isRollingBack)
  }, [isRollingBack, setIsRollingBackAtom])

  useEffect(() => {
    if (!isActive || !isStreaming) return
    const stopHotkey = getResolvedHotkey("stop-generation", undefined)

    const handleKeyDown = async (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return
      if (stopHotkey && matchesHotkey(e, stopHotkey)) {
        e.preventDefault()
        await handleStop()
        return
      }

      if (!displayQuestions || !matchesHotkey(e, "esc")) return
      const isInsideOverlay =
        e.target instanceof Element &&
        e.target.closest(
          '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-radix-popper-content-wrapper], [data-state="open"]',
        )
      const hasOpenDialog = document.querySelector(
        '[role="dialog"][aria-modal="true"], [data-modal="agents-settings"]',
      )
      if (isInsideOverlay || hasOpenDialog) return

      e.preventDefault()
      await handleQuestionsSkip()
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [displayQuestions, handleStop, handleQuestionsSkip, isActive, isStreaming])

  // Keyboard shortcut: Enter to focus input when not already focused
  useFocusInputOnEnter(editorRef, isActive && acceptsGlobalShortcuts)

  // Keyboard shortcut: Cmd+Esc to toggle focus/blur (without stopping generation)
  useToggleFocusOnCmdEsc(editorRef, isActive && acceptsGlobalShortcuts)

  // Older agent-created chats can already have a transcript when first opened.
  useEffect(() => {
    if (
      !isActive ||
      isArchived ||
      sandboxId ||
      !isFirstSubChat ||
      !isUntitledChatName(subChatName) ||
      hasTriggeredRenameRef.current
    )
      return
    const firstUser = messages.find((message) => message.role === "user")
    const nameSource = firstUser?.parts
      ?.flatMap((part: { type?: string; text?: unknown }) =>
        part?.type === "text" && typeof part.text === "string" ? [part.text] : [],
      )
      .join("\n")
      .trim()
    if (!nameSource) return
    hasTriggeredRenameRef.current = true
    onAutoRename(nameSource, subChatId)
  }, [
    isActive,
    isArchived,
    isFirstSubChat,
    messages,
    onAutoRename,
    sandboxId,
    subChatId,
    subChatName,
  ])

  // Auto-trigger AI response when we have initial message but no response yet
  // Also trigger auto-rename for initial sub-chat with pre-populated message
  // IMPORTANT: Skip if there's an active streamId (prevents double-generation on resume)
  useEffect(() => {
    if (
      !hasTriggeredAutoGenerateRef.current &&
      shouldAutoGenerateInitialResponse({
        messages,
        status,
        streamId,
        pendingInitialGeneration,
      })
    ) {
      hasTriggeredAutoGenerateRef.current = true
      if (startupTraceEnabled)
        markNewChatPhase("initial-dispatch", { chatId: parentChatId, subChatId })
      setPendingInitialGenerationIds((current) => {
        const next = new Set(current)
        next.delete(subChatId)
        return next
      })
      // Trigger rename for pre-populated initial message (from createAgentChat)
      if (!hasTriggeredRenameRef.current && isFirstSubChat) {
        const firstMsg = messages[0]
        if (firstMsg?.role === "user") {
          const textPart = firstMsg.parts?.find((p: any) => p.type === "text")
          if (textPart && "text" in textPart) {
            hasTriggeredRenameRef.current = true
            onAutoRename(textPart.text, subChatId)
          }
        }
      }
      regenerate()
    }
  }, [
    isFirstSubChat,
    messages,
    onAutoRename,
    pendingInitialGeneration,
    regenerate,
    setPendingInitialGenerationIds,
    status,
    streamId,
    subChatId,
    parentChatId,
  ])

  useEffect(() => {
    const container = chatContainerRef.current
    if (startupTraceEnabled && isVisiblePane && container) {
      return observeFirstVisibleNewChatText(container, parentChatId)
    }
  }, [isVisiblePane, parentChatId, subChatId])

  // Initialize scroll position on mount or tab re-activation.
  // Strategy: restore saved position if user was scrolled up, otherwise scroll to bottom.
  // Uses ResizeObserver on content wrapper to catch ALL height changes (markdown rendering,
  // syntax highlighting, image loading, content-visibility reflows) - not just childList mutations.
  useLayoutEffect(() => {
    // Skip if not active (keep-alive: hidden tabs don't need scroll init)
    if (!isVisiblePane) return

    const container = chatContainerRef.current
    if (!container) return

    scrollInitializedRef.current = false
    isInitializingScrollRef.current = true
    setHasUnreadBottomUpdate(false)

    // Check for saved scroll position from tab switch
    const savedPosition =
      readWorkbenchScrollPosition(localStorage, parentChatId, subChatId) ??
      scrollPositionCache.get(subChatId)

    if (savedPosition && !savedPosition.wasAtBottom) {
      // User was scrolled up - restore their position relative to content bottom.
      // Content may have changed height since we saved, so we offset from the bottom:
      const savedOffset = savedPosition.scrollHeight - savedPosition.scrollTop
      container.scrollTop = Math.max(0, container.scrollHeight - savedOffset)
      shouldAutoScrollRef.current = false
    } else {
      // No saved position or user was at bottom - scroll to bottom
      container.scrollTop = container.scrollHeight
      shouldAutoScrollRef.current = true
    }

    // Mark as initialized IMMEDIATELY
    scrollInitializedRef.current = true
    isInitializingScrollRef.current = false

    // ResizeObserver on content wrapper to detect any height change
    // (markdown rendering, syntax highlighting, image loads, content-visibility reflows, etc.)
    // This is more reliable than MutationObserver which only catches childList changes.
    const contentWrapper = contentWrapperRef.current
    let lastContentHeight = contentWrapper?.getBoundingClientRect().height ?? 0
    const resizeObserver = new ResizeObserver(() => {
      // Skip if not active (keep-alive: don't scroll hidden tabs)
      if (!isVisiblePaneRef.current) return

      const newContentHeight = contentWrapper?.getBoundingClientRect().height ?? 0
      if (newContentHeight === lastContentHeight) return
      lastContentHeight = newContentHeight

      if (shouldAutoScrollRef.current) {
        // Auto-scroll to bottom as content grows
        requestAnimationFrame(() => {
          isAutoScrollingRef.current = true
          container.scrollTop = container.scrollHeight
          requestAnimationFrame(() => {
            isAutoScrollingRef.current = false
          })
        })
      }
    })

    if (contentWrapper) {
      resizeObserver.observe(contentWrapper)
    }

    return () => {
      resizeObserver.disconnect()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subChatId, isVisiblePane, parentChatId])

  useLayoutEffect(() => {
    if (!hasUnseenResponse || !isVisiblePane) return
    acknowledgeVisibleResponse()
    window.addEventListener("focus", acknowledgeVisibleResponse)
    document.addEventListener("visibilitychange", acknowledgeVisibleResponse)
    return () => {
      window.removeEventListener("focus", acknowledgeVisibleResponse)
      document.removeEventListener("visibilitychange", acknowledgeVisibleResponse)
    }
  }, [acknowledgeVisibleResponse, hasUnseenResponse, isVisiblePane])

  // Attach scroll listener (separate effect)
  useEffect(() => {
    const container = chatContainerRef.current
    if (!container) return

    container.addEventListener("scroll", handleScroll, { passive: true })
    return () => {
      container.removeEventListener("scroll", handleScroll)
    }
  }, [handleScroll])

  // Auto scroll to bottom when messages change during streaming
  // Only kicks in after content fills the viewport (overflow behavior)
  useEffect(() => {
    // Skip if not active (keep-alive: don't scroll hidden tabs)
    if (!isVisiblePane) return
    // Skip if scroll not yet initialized
    if (!scrollInitializedRef.current) return

    // Auto-scroll during streaming if user hasn't scrolled up
    if (shouldAutoScrollRef.current && status === "streaming") {
      const container = chatContainerRef.current
      if (container) {
        // Always scroll during streaming if auto-scroll is enabled
        // (user can disable by scrolling up)
        requestAnimationFrame(() => {
          isAutoScrollingRef.current = true
          container.scrollTop = container.scrollHeight
          requestAnimationFrame(() => {
            isAutoScrollingRef.current = false
          })
        })
      }
    }
  }, [isVisiblePane, messages, status, subChatId])

  const previousMessageStateRef = useRef({ count: messages.length, status })

  useEffect(() => {
    if (!isVisiblePane || !scrollInitializedRef.current) {
      previousMessageStateRef.current = { count: messages.length, status }
      return
    }

    const previous = previousMessageStateRef.current
    const messageWasAdded = messages.length > previous.count
    const streamCompleted = previous.status === "streaming" && status === "ready"

    const container = chatContainerRef.current
    const hasUnreadDistance =
      !!container && getDistanceFromScrollBottom(container) > getScrollToLatestThreshold(container)

    if (
      (messageWasAdded || streamCompleted) &&
      !shouldAutoScrollRef.current &&
      !isAtBottom() &&
      hasUnreadDistance
    ) {
      setHasUnreadBottomUpdate(true)
    }

    previousMessageStateRef.current = { count: messages.length, status }
  }, [isAtBottom, isVisiblePane, messages.length, status])

  // Auto-focus input when switching to this chat (any sub-chat change)
  // Skip on mobile to prevent keyboard from opening automatically
  useEffect(() => {
    // Skip if not active (keep-alive: don't focus hidden tabs)
    if (!isActive || !acceptsGlobalShortcuts) return
    if (isMobile) return // Don't autofocus on mobile

    // Use requestAnimationFrame to ensure DOM is ready after render
    requestAnimationFrame(() => {
      // Skip if sidebar keyboard navigation is active (user is arrowing through sidebar items)
      if (appStore.get(suppressInputFocusAtom)) {
        appStore.set(suppressInputFocusAtom, false)
        return
      }
      editorRef.current?.focus()
    })
  }, [isActive, subChatId, isMobile])

  // Refs for handleSend to avoid recreating callback on every messages change
  const messagesLengthRef = useRef(messages.length)
  messagesLengthRef.current = messages.length
  const subChatModeRef = useRef(subChatMode)
  subChatModeRef.current = subChatMode
  const imagesRef = useRef(images)
  imagesRef.current = images
  const filesRef = useRef(files)
  filesRef.current = files
  const sendInFlightRef = useRef(false)
  const steeringInFlightRef = useRef(false)

  const handleSend = useCallback(
    async (inputValueOverride?: string, intent?: "queue" | "steer") => {
      // Block sending while sandbox is still being set up
      if (sandboxSetupStatus !== "ready") {
        return
      }

      // Clear any expired questions when user sends a new message
      setExpiredQuestionsMap((current) => {
        if (current.has(subChatId)) {
          const newMap = new Map(current)
          newMap.delete(subChatId)
          return newMap
        }
        return current
      })

      // Get value from uncontrolled editor
      // Voice sends can finish after this chat is no longer mounted. Prefer the
      // payload captured when Send was clicked over navigation-sensitive editor state.
      const inputValue = inputValueOverride ?? editorRef.current?.getValue() ?? ""
      const hasText = inputValue.trim().length > 0
      const currentImages = imagesRef.current
      const currentFiles = filesRef.current
      const currentTextContexts = textContextsRef.current
      const currentDiffTextContexts = diffTextContextsRef.current
      const currentPastedTexts = pastedTextsRef.current
      const hasImages = currentImages.filter((img) => !img.isLoading && img.url).length > 0
      const hasFiles = currentFiles.some((file) => !file.isLoading && file.url)
      const hasTextContexts = currentTextContexts.length > 0
      const hasDiffTextContexts = currentDiffTextContexts.length > 0
      const hasPastedTexts = currentPastedTexts.length > 0

      if (
        !hasText &&
        !hasImages &&
        !hasFiles &&
        !hasTextContexts &&
        !hasDiffTextContexts &&
        !hasPastedTexts
      )
        return

      const isStreamingNow = isStreamingRef.current
      if (intent === "steer") {
        const runId = getSteerableRun(subChatId)
        if (!runId || !isStreamingNow) {
          toast.info("This turn is not accepting steering. Your draft is saved.")
          return
        }
        if (
          currentImages.length ||
          currentFiles.length ||
          hasPastedTexts ||
          hasTextContexts ||
          hasDiffTextContexts
        ) {
          toast.info("Use Ctrl+Enter to queue attachments for the next turn.")
          return
        }
        if (steeringInFlightRef.current) return
        steeringInFlightRef.current = true
        try {
          await trpcClient.agentRuntimeChat.steer.mutate({
            runId,
            subChatId,
            text: inputValue.trim(),
          })
          if (editorRef.current?.getValue() === inputValue) clearInputAndDraft()
        } catch (error) {
          toast.error(error instanceof Error ? error.message : "Could not steer this turn")
        } finally {
          steeringInFlightRef.current = false
        }
        return
      }

      if (!isStreamingNow) {
        if (sendInFlightRef.current) return
        if (!useMessageQueueStore.getState().tryAcquireProcessing(subChatId)) return
        sendInFlightRef.current = true
      }

      try {
        // If streaming, add to queue instead of sending directly
        if (isStreamingNow) {
          const queuedImages = currentImages
            .filter((img) => !img.isLoading && img.url)
            .map(toQueuedImage)
          const queuedFiles = currentFiles.filter((f) => !f.isLoading && f.url).map(toQueuedFile)
          const queuedTextContexts = currentTextContexts.map(toQueuedTextContext)
          const queuedDiffTextContexts = currentDiffTextContexts.map(toQueuedDiffTextContext)
          const queuedPastedTexts = currentPastedTexts.map(toQueuedPastedText)

          const item = createQueueItem(
            generateQueueId(),
            inputValue.trim(),
            queuedImages.length > 0 ? queuedImages : undefined,
            queuedFiles.length > 0 ? queuedFiles : undefined,
            queuedTextContexts.length > 0 ? queuedTextContexts : undefined,
            queuedDiffTextContexts.length > 0 ? queuedDiffTextContexts : undefined,
            queuedPastedTexts.length > 0 ? queuedPastedTexts : undefined,
          )
          addToQueue(subChatId, item)
          rememberMessagedProject()

          // Clear input and attachments
          editorRef.current?.clear()
          if (parentChatId) {
            clearSubChatDraft(parentChatId, subChatId)
          }
          clearAll()
          clearTextContexts()
          clearDiffTextContexts()
          clearPastedTexts()
          return
        }

        // Auto-restore archived workspace when sending a message
        if (isArchived && onRestoreWorkspace) {
          onRestoreWorkspace()
        }

        const text = inputValue.trim()

        // Expand custom slash commands with arguments (e.g. "/Apex my argument")
        // This mirrors the logic in new-chat-form.tsx
        let finalText = text
        const slashMatch = text.match(/^\/(\S+)\s*(.*)$/s)
        if (slashMatch) {
          const [, commandName, args] = slashMatch
          const builtinNames = new Set(BUILTIN_SLASH_COMMANDS.map((cmd) => cmd.name))
          if (!builtinNames.has(commandName)) {
            try {
              const commands = await trpcClient.commands.list.query({
                projectPath: projectPath ?? undefined,
              })
              const cmd = commands.find((c) => c.name.toLowerCase() === commandName.toLowerCase())
              if (cmd) {
                const { content } = await trpcClient.commands.getContent.query({
                  path: cmd.path,
                })
                finalText = content.replace(/\$ARGUMENTS/g, args.trim())
              }
            } catch (error) {
              console.error("Failed to expand custom slash command:", error)
            }
          }
        }

        // Clear editor and draft from localStorage
        editorRef.current?.clear()
        if (parentChatId) {
          clearSubChatDraft(parentChatId, subChatId)
        }

        // Track message sent
        trackMessageSent({
          workspaceId: subChatId,
          messageLength: finalText.length,
          mode: subChatModeRef.current,
        })

        // Trigger auto-rename on first message in a new sub-chat
        if (messagesLengthRef.current === 0 && !hasTriggeredRenameRef.current) {
          hasTriggeredRenameRef.current = true
          onAutoRename(finalText || "Image message", subChatId)
        }

        // Build message parts: images first, then files, then text
        // Include base64Data for API transmission
        const parts: any[] = [
          ...currentImages
            .filter((img) => !img.isLoading && img.url)
            .map((img) => ({
              type: "data-image" as const,
              data: {
                url: img.url,
                mediaType: img.mediaType,
                filename: img.filename,
                base64Data: img.base64Data, // Include base64 data for Claude API
              },
            })),
          ...currentFiles
            .filter((f) => !f.isLoading && f.url)
            .map((f) => ({
              type: "data-file" as const,
              data: {
                url: f.url,
                storedPath: f.storedPath,
                mediaType: f.type,
                filename: f.filename,
                size: f.size,
              },
            })),
        ]

        // Add text contexts as mention tokens
        let mentionPrefix = ""

        if (
          currentTextContexts.length > 0 ||
          currentDiffTextContexts.length > 0 ||
          currentPastedTexts.length > 0
        ) {
          const quoteMentions = currentTextContexts.map(textContextMention)

          const diffMentions = currentDiffTextContexts.map((dtc) => {
            const preview = dtc.preview.replace(/[:\[\]]/g, "") // Sanitize preview
            const encodedText = utf8ToBase64(dtc.text) // Base64 encode full text
            const lineNum = dtc.lineNumber || 0
            return `@[${MENTION_PREFIXES.DIFF}${dtc.filePath}:${lineNum}:${preview}:${encodedText}]`
          })

          // Add pasted text / chat history as mentions (format: prefix:size:preview|filepath)
          // Using | as separator since filepath can contain colons
          const pastedTextMentions = currentPastedTexts.map((pt) => {
            const sanitizedPreview = pt.preview.replace(/[:\[\]|]/g, "")
            const prefix =
              pt.kind === "chatHistory" ? MENTION_PREFIXES.CHAT_HISTORY : MENTION_PREFIXES.PASTED
            return `@[${prefix}${pt.size}:${sanitizedPreview}|${pt.filePath}]`
          })

          mentionPrefix = [...quoteMentions, ...diffMentions, ...pastedTextMentions].join(" ") + " "
        }

        if (finalText || mentionPrefix) {
          parts.push({ type: "text", text: mentionPrefix + (finalText || "") })
        }

        // Add cached file contents as hidden parts (sent to agent but not displayed in UI)
        // These are from dropped text files - content is embedded so agent sees it immediately
        if (fileContentsRef.current.size > 0) {
          for (const [mentionId, content] of fileContentsRef.current.entries()) {
            // Extract file path from mentionId (file:local:path or file:external:path)
            const filePath = mentionId.replace(/^file:(local|external):/, "")
            parts.push({
              type: "file-content",
              filePath,
              content,
            })
          }
        }

        clearAll()
        clearTextContexts()
        clearDiffTextContexts()
        clearPastedTexts()
        clearFileContents()

        // Optimistic update: immediately update chat's updated_at and resort array for instant sidebar resorting
        if (teamId) {
          const now = new Date()
          utils.agents.getAgentChats.setData({ teamId }, (old: any) => {
            if (!old) return old
            // Update the timestamp and sort by updated_at descending
            const updated = old.map((c: any) =>
              c.id === parentChatId ? { ...c, updated_at: now } : c,
            )
            return updated.sort(
              (a: any, b: any) =>
                new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime(),
            )
          })
        }

        // Desktop app: Optimistic update for chats.list to update sidebar immediately
        const queryClient = getQueryClient()
        if (queryClient) {
          const now = new Date()
          const queries = queryClient.getQueryCache().getAll()
          const chatsListQuery = queries.find(
            (q) =>
              Array.isArray(q.queryKey) &&
              Array.isArray(q.queryKey[0]) &&
              q.queryKey[0][0] === "chats" &&
              q.queryKey[0][1] === "list",
          )
          if (chatsListQuery) {
            queryClient.setQueryData(chatsListQuery.queryKey, (old: any[] | undefined) => {
              if (!old) return old
              // Update the timestamp and sort by updatedAt descending
              const updated = old.map((c: any) =>
                c.id === parentChatId ? { ...c, updatedAt: now } : c,
              )
              return updated.sort(
                (a: any, b: any) =>
                  new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
              )
            })
          }
        }

        // Optimistically update sub-chat timestamp to move it to top
        subChatStore.getState().updateSubChatTimestamp(subChatId)

        const queueHold = useMessageQueueStore.getState().getQueueHold(subChatId)
        const sendPromise = sendMessageRef.current({ role: "user", parts })
        rememberMessagedProject()
        try {
          await sendPromise
        } finally {
          useMessageQueueStore.getState().resumeQueue(subChatId, queueHold)
        }
      } finally {
        if (!isStreamingNow) {
          sendInFlightRef.current = false
          useMessageQueueStore.getState().releaseProcessing(subChatId)
        }
      }
    },
    [
      sandboxSetupStatus,
      isArchived,
      onRestoreWorkspace,
      parentChatId,
      subChatId,
      onAutoRename,
      clearAll,
      clearTextContexts,
      clearPastedTexts,
      teamId,
      addToQueue,
      setExpiredQuestionsMap,
      rememberMessagedProject,
      clearInputAndDraft,
    ],
  )

  // Queue handlers for sending queued messages
  const handleSendFromQueue = useCallback(
    async (itemId: string) => {
      if (!useMessageQueueStore.getState().tryAcquireProcessing(subChatId)) return
      const item = popItemFromQueue(subChatId, itemId)
      if (!item) {
        useMessageQueueStore.getState().releaseProcessing(subChatId)
        return
      }

      try {
        // Stop current stream if streaming and wait for status to become ready.
        // The server-side save block preserves sessionId on abort, so the next
        // message can resume the session with full conversation context.
        if (isStreamingRef.current) {
          await handleStop()
          await waitForStreamingReady(subChatId)
        }

        const parts = buildQueuedMessageParts(item)

        // Track message sent
        trackMessageSent({
          workspaceId: subChatId,
          messageLength: item.message.length,
          mode: subChatModeRef.current,
        })

        // Update timestamps
        subChatStore.getState().updateSubChatTimestamp(subChatId)

        const queueHold = useMessageQueueStore.getState().getQueueHold(subChatId)
        const sendPromise = sendMessageRef.current({ role: "user", parts })
        rememberMessagedProject()
        try {
          await sendPromise
        } finally {
          useMessageQueueStore.getState().resumeQueue(subChatId, queueHold)
        }
      } catch (error) {
        console.error("[handleSendFromQueue] Error sending queued message:", error)
        // Requeue the item at the front so it isn't lost
        useMessageQueueStore.getState().prependItem(subChatId, item)
      } finally {
        useMessageQueueStore.getState().releaseProcessing(subChatId)
      }
    },
    [subChatId, popItemFromQueue, handleStop, rememberMessagedProject],
  )

  const handleRemoveFromQueue = useCallback(
    (itemId: string) => {
      removeFromQueue(subChatId, itemId)
    },
    [subChatId, removeFromQueue],
  )

  const handleEditQueuedMessage = useCallback(
    (itemId: string) => {
      const item = popItemFromQueue(subChatId, itemId)
      if (!item) return

      editorRef.current?.setValue(item.message)
      setImagesFromDraft(
        (item.images || []).map((image) => ({
          ...image,
          filename: image.filename || "image",
          isLoading: false,
        })),
      )
      setFilesFromDraft(
        (item.files || []).map((file) => ({
          id: file.id,
          filename: file.filename,
          url: file.url,
          storedPath: file.storedPath,
          isLoading: false,
          size: file.size,
          type: file.mediaType,
        })),
      )
      setTextContextsFromDraft(
        (item.textContexts || []).map((context) => ({
          ...context,
          preview: createTextPreview(context.text),
          createdAt: new Date(),
        })),
      )
      setDiffTextContextsFromDraft(
        (item.diffTextContexts || []).map((context) => ({
          ...context,
          preview: createTextPreview(context.text),
          createdAt: new Date(),
        })),
      )
      setPastedTextsFromDraft(
        (item.pastedTexts || []).map((text) => ({ ...text, createdAt: new Date() })),
      )
      editorRef.current?.focus()
    },
    [
      popItemFromQueue,
      setDiffTextContextsFromDraft,
      setFilesFromDraft,
      setImagesFromDraft,
      setPastedTextsFromDraft,
      setTextContextsFromDraft,
      subChatId,
    ],
  )

  const handleReorderQueuedMessage = useCallback(
    (itemId: string, targetItemId: string) => {
      reorderQueueItem(subChatId, itemId, targetItemId)
    },
    [reorderQueueItem, subChatId],
  )

  // Force send - stop stream and send immediately, bypassing queue (Opt+Enter)
  const handleForceSend = useCallback(async () => {
    // Block sending while sandbox is still being set up
    if (sandboxSetupStatus !== "ready") {
      return
    }

    // Get value from uncontrolled editor
    const inputValue = editorRef.current?.getValue() || ""
    const hasText = inputValue.trim().length > 0
    const currentImages = imagesRef.current
    const currentFiles = filesRef.current
    const hasImages = currentImages.filter((img) => !img.isLoading && img.url).length > 0
    const hasFiles = currentFiles.some((file) => !file.isLoading && file.url)

    if (!hasText && !hasImages && !hasFiles) return

    if (sendInFlightRef.current) return
    if (!useMessageQueueStore.getState().tryAcquireProcessing(subChatId)) return
    sendInFlightRef.current = true
    let finalTextForRetry = inputValue.trim()

    try {
      // Stop current stream if streaming and wait for status to become ready.
      // The server-side save block sets sessionId=null on abort, so the next
      // message starts fresh without needing an explicit cancel mutation.
      if (isStreamingRef.current) {
        await handleStop()
        await waitForStreamingReady(subChatId)
      }

      // Auto-restore archived workspace when sending a message
      if (isArchived && onRestoreWorkspace) {
        onRestoreWorkspace()
      }

      const text = inputValue.trim()

      // Expand custom slash commands with arguments (e.g. "/Apex my argument")
      let finalText = text
      const slashMatch = text.match(/^\/(\S+)\s*(.*)$/s)
      if (slashMatch) {
        const [, commandName, args] = slashMatch
        const builtinNames = new Set(BUILTIN_SLASH_COMMANDS.map((cmd) => cmd.name))
        if (!builtinNames.has(commandName)) {
          try {
            const commands = await trpcClient.commands.list.query({
              projectPath: projectPath ?? undefined,
            })
            const cmd = commands.find((c) => c.name.toLowerCase() === commandName.toLowerCase())
            if (cmd) {
              const { content } = await trpcClient.commands.getContent.query({
                path: cmd.path,
              })
              finalText = content.replace(/\$ARGUMENTS/g, args.trim())
            }
          } catch (error) {
            console.error("Failed to expand custom slash command:", error)
          }
        }
      }
      finalTextForRetry = finalText

      // Clear editor and draft from localStorage
      editorRef.current?.clear()
      if (parentChatId) {
        clearSubChatDraft(parentChatId, subChatId)
      }

      // Track message sent
      trackMessageSent({
        workspaceId: subChatId,
        messageLength: finalText.length,
        mode: subChatModeRef.current,
      })

      // Build message parts
      const parts: any[] = [
        ...currentImages
          .filter((img) => !img.isLoading && img.url)
          .map((img) => ({
            type: "data-image" as const,
            data: {
              url: img.url,
              mediaType: img.mediaType,
              filename: img.filename,
              base64Data: img.base64Data,
            },
          })),
        ...currentFiles
          .filter((f) => !f.isLoading && f.url)
          .map((f) => ({
            type: "data-file" as const,
            data: {
              url: f.url,
              storedPath: f.storedPath,
              mediaType: f.type,
              filename: f.filename,
              size: f.size,
            },
          })),
      ]

      if (finalText) {
        parts.push({ type: "text", text: finalText })
      }

      // Clear attachments
      clearAll()

      // Update timestamps
      subChatStore.getState().updateSubChatTimestamp(subChatId)

      const queueHold = useMessageQueueStore.getState().getQueueHold(subChatId)
      const sendPromise = sendMessageRef.current({ role: "user", parts })
      rememberMessagedProject()
      try {
        await sendPromise
      } finally {
        useMessageQueueStore.getState().resumeQueue(subChatId, queueHold)
      }
    } catch (error) {
      console.error("[handleForceSend] Error sending message:", error)
      // Restore editor content so the user can retry
      editorRef.current?.setValue(finalTextForRetry)
    } finally {
      sendInFlightRef.current = false
      useMessageQueueStore.getState().releaseProcessing(subChatId)
    }
  }, [
    sandboxSetupStatus,
    isArchived,
    onRestoreWorkspace,
    parentChatId,
    subChatId,
    handleStop,
    clearAll,
    rememberMessagedProject,
  ])

  // NOTE: Auto-processing of queue is now handled globally by QueueProcessor
  // component in agents-layout.tsx. This ensures queues continue processing
  // even when user navigates to different sub-chats or workspaces.

  // Helper to get message text content
  const getMessageTextContent = (msg: any): string => {
    return (
      msg.parts
        ?.filter((p: any) => p.type === "text")
        .map((p: any) => p.text)
        .join("\n") || ""
    )
  }

  // Helper to copy message content
  const copyMessageContent = (msg: any) => {
    const textContent = getMessageTextContent(msg)
    if (textContent) {
      navigator.clipboard.writeText(stripEmojis(textContent))
    }
  }

  // Check if there's an unapproved plan (in plan mode with completed ExitPlanMode)
  const pendingPlanId = useMemo(() => {
    // If no longer in Plan mode, the plan is approved (mode is the source of truth).
    if (subChatMode !== "plan") return null

    // Look for completed ExitPlanMode in messages
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i]

      // If assistant message with completed ExitPlanMode, we found an unapproved plan
      if (msg.role === "assistant" && msg.parts) {
        const exitPlanPart = msg.parts.find((p: any) => p.type === "tool-ExitPlanMode")
        // Check if ExitPlanMode is completed (has output, even if empty)
        if (exitPlanPart && exitPlanPart.output !== undefined) {
          return exitPlanPart.toolCallId ?? msg.id
        }
      }
    }
    return null
  }, [messages, subChatMode])
  const hasUnapprovedPlan = pendingPlanId !== null

  // Keep ref in sync for use in initializeScroll (which runs in useLayoutEffect)
  hasUnapprovedPlanRef.current = hasUnapprovedPlan

  // Update pending plan approvals atom for sidebar indicators
  const setPendingPlanApprovals = useSetAtom(pendingPlanApprovalsAtom)
  useEffect(() => {
    setPendingPlanApprovals((prev) => {
      const previous = prev.get(subChatId)
      if (pendingPlanId ? previous?.planId === pendingPlanId : !previous) return prev
      const newMap = new Map(prev)
      if (pendingPlanId) {
        newMap.set(subChatId, { parentChatId, planId: pendingPlanId })
      } else {
        newMap.delete(subChatId)
      }
      return newMap
    })
  }, [pendingPlanId, subChatId, parentChatId, setPendingPlanApprovals])

  // Keyboard shortcut: Cmd+Enter to approve plan
  useEffect(() => {
    if (!isActive) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Enter" && e.metaKey && !e.shiftKey && hasUnapprovedPlan && !isStreaming) {
        e.preventDefault()
        handleApprovePlan()
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [acceptsGlobalShortcuts, isActive, hasUnapprovedPlan, isStreaming, handleApprovePlan])

  // Cmd/Ctrl + Arrow Down to scroll to bottom (works even when focused in input)
  // But don't intercept if input has content - let native cursor navigation work
  useEffect(() => {
    if (!isActive || !acceptsGlobalShortcuts) return

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "ArrowDown" && (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey) {
        // Don't intercept if input has content - let native cursor navigation work
        const inputValue = editorRef.current?.getValue() || ""
        if (inputValue.trim().length > 0) {
          return
        }

        e.preventDefault()
        scrollToBottom()
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [acceptsGlobalShortcuts, isActive, scrollToBottom])

  // Clean up pending plan approval when unmounting
  useEffect(() => {
    return () => {
      setPendingPlanApprovals((prev) => {
        if (prev.has(subChatId)) {
          const newMap = new Map(prev)
          newMap.delete(subChatId)
          return newMap
        }
        return prev
      })
    }
  }, [subChatId, setPendingPlanApprovals])

  // Compute sticky top class for user messages
  const stickyTopClass = isMobile
    ? CHAT_LAYOUT.stickyTopMobile
    : isSubChatsSidebarOpen
      ? CHAT_LAYOUT.stickyTopSidebarOpen
      : CHAT_LAYOUT.stickyTopSidebarClosed

  // Sync messages to Jotai store for isolated rendering.
  // Each ChatViewInner writes to its own per-chat bucket.
  // Only active pane updates legacy global atoms to avoid cross-pane races/churn.
  const syncMessages = useSetAtom(syncMessagesWithStatusAtom)

  useLayoutEffect(() => {
    syncMessages({ messages, status, subChatId, updateGlobal: isActive })
  }, [messages, status, subChatId, isActive, isSplitPane, syncMessages])

  // Sync status to global streaming status store for queue processing
  const setStreamingStatus = useStreamingStatusStore((s) => s.setStatus)
  useEffect(() => {
    setStreamingStatus(subChatId, status as "ready" | "streaming" | "submitted" | "error")
  }, [subChatId, status, setStreamingStatus])

  // Chat search - scroll to current match
  // Use ref to track scroll lock and prevent race conditions
  const searchScrollLockRef = useRef<number>(0)
  const currentSearchMatch = useAtomValue(chatSearchCurrentMatchAtom)
  useEffect(() => {
    if (!isActive || !acceptsGlobalShortcuts || !currentSearchMatch) return

    const container = chatContainerRef.current
    if (!container) return
    messageVirtualizerRef.current?.scrollToMessage(currentSearchMatch.messageId, {
      align: "center",
    })

    // Increment lock to cancel any pending scroll operations
    const currentLock = ++searchScrollLockRef.current

    // Use double requestAnimationFrame + small delay to ensure DOM has updated with new highlights
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        setTimeout(() => {
          // Check if this scroll operation is still valid (not superseded by newer one)
          if (searchScrollLockRef.current !== currentLock) return

          // First try to find the highlight mark
          let targetElement: Element | null = container.querySelector(".search-highlight-current")

          // If no highlight mark, find the message element with matching data attributes
          if (!targetElement) {
            const selector = `[data-message-id="${currentSearchMatch.messageId}"][data-part-index="${currentSearchMatch.partIndex}"]`
            targetElement = container.querySelector(selector)
          }

          if (!targetElement) {
            targetElement = container.querySelector(
              `[data-assistant-message-id="${currentSearchMatch.messageId}"], [data-user-message-id="${currentSearchMatch.messageId}"]`,
            )
          }

          if (targetElement) {
            // Check if this is inside a sticky user message container
            const stickyParent = targetElement.closest("[data-user-message-id]")
            if (stickyParent) {
              const messageGroupWrapper = stickyParent.parentElement
              if (messageGroupWrapper) {
                messageGroupWrapper.scrollIntoView({
                  behavior: "smooth",
                  block: "start",
                })
                return
              }
            }

            targetElement.scrollIntoView({
              behavior: "smooth",
              block: "center",
            })
          }
        }, 50)
      })
    })
  }, [acceptsGlobalShortcuts, currentSearchMatch, isActive])

  // Calculate top offset for search bar based on sub-chat selector
  const searchBarTopOffset = isSubChatsSidebarOpen ? "52px" : undefined
  const shouldShowStatusCard = changedFilesForSubChat.length > 0
  const shouldShowStackedCards = !displayQuestions && (queue.length > 0 || shouldShowStatusCard)
  const transcriptTurns = useMemo(() => buildTranscriptTurns(messages), [messages])
  const visibleActivityCount = (activityPage?.events ?? []).filter(
    (event) => event.subChatId === subChatId && event.privacyClass === "public",
  ).length
  const showStreamingCue =
    (isStreaming || isCompacting) && !hasAssistantOutputForLatestTurn(messages)
  const persistedRunFailed = shouldShowPersistedRunFailure({
    run: latestRun,
    subChatId,
    messages,
    status,
    retryingRunId: retryingPersistedRunId.current,
  })
  const canResumeStoppedTurn =
    Boolean(stoppedPromptId) &&
    !persistedRunFailed &&
    !isArchived &&
    !isRollingBack &&
    !pendingRewindMessageId &&
    !isCompacting &&
    !pendingQuestions &&
    !isProcessingMessage &&
    !isCheckingLatestRun &&
    !isLatestRunActive &&
    sandboxSetupStatus === "ready"
  const handleResumeStoppedTurn = useCallback(() => {
    if (
      !canResumeStoppedTurn ||
      chat.status !== "ready" ||
      latestStoppedChatPromptId(chat.messages) !== stoppedPromptId ||
      editorRef.current?.getValue().trim() ||
      imagesRef.current.length ||
      filesRef.current.length ||
      textContextsRef.current.length ||
      diffTextContextsRef.current.length ||
      pastedTextsRef.current.length
    )
      return

    editorRef.current?.focus()
    clearPendingQuestionCallback()
    void sendUserMessage("Continue from where you left off.").catch(() =>
      toast.error("Could not resume this response. Try again."),
    )
  }, [
    canResumeStoppedTurn,
    chat,
    stoppedPromptId,
    textContextsRef,
    diffTextContextsRef,
    pastedTextsRef,
    clearPendingQuestionCallback,
    sendUserMessage,
  ])
  const runErrorPresentation = useMemo(
    () =>
      presentRunError(
        error?.message,
        getPlatform(),
        persistedRunFailed ? latestRun?.limitKind : null,
      ),
    [error?.message, latestRun?.limitKind, persistedRunFailed],
  )
  const jumpToTranscriptMarker = useCallback((marker: TranscriptMarker) => {
    if (
      messageVirtualizerRef.current?.scrollToMessage(marker.id, {
        align: "center",
        focus: true,
      })
    ) {
      return
    }
    const container = chatContainerRef.current
    if (!container) return
    const target = Array.from(
      container.querySelectorAll<HTMLElement>(
        "[data-user-message-id], [data-assistant-message-id]",
      ),
    ).find(
      (element) =>
        element.dataset.userMessageId === marker.id ||
        element.dataset.assistantMessageId === marker.id,
    )
    if (!target) return
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false
    target.scrollIntoView({ block: "center", behavior: reduceMotion ? "auto" : "smooth" })
    if (!target.hasAttribute("tabindex")) target.tabIndex = -1
    target.focus({ preventScroll: true })
  }, [])
  const handleInputProviderChange = useCallback(
    (nextProvider: AgentProviderId) => {
      onProviderChange?.(subChatId, nextProvider)
    },
    [onProviderChange, subChatId],
  )

  // Continue with a different provider through the durable top-level Chat authority.
  const isContinuingRef = useRef(false)
  const handleContinueWithProvider = useCallback(
    async (
      targetProvider: AgentProviderId,
      targetModel: string,
      confirmation: { requestId: string; digest: string },
    ) => {
      if (isStreaming || isContinuingRef.current || !messages.length)
        throw new Error("Wait until this turn finishes.")
      isContinuingRef.current = true
      try {
        const name = getHarnessChipMeta(targetProvider).name
        const created = await trpcClient.chats.continueWithRuntime.mutate({
          sourceChatId: parentChatId,
          compactSourceSubChatId: subChatId,
          fullHistory: true,
          targetHarness: targetProvider,
          targetModel,
          preference:
            targetProvider === "claude-code"
              ? "claude-code"
              : targetProvider === "codex"
                ? "codex"
                : "flapstack-native",
          requestId: confirmation.requestId,
          confirmedPreviewDigest: confirmation.digest,
        })
        void localUtils.chats.list.invalidate({})
        appStore.set(openAgentChatIdsAtom, (current) =>
          current.includes(created.chatId) ? current : [...current, created.chatId],
        )
        appStore.set(selectedAgentChatIdAtom, created.chatId)
        if (created.created)
          recordAppAction({
            label: "Continue in " + name,
            undo: async () => {
              await trpcClient.chats.undoRuntimeContinuation.mutate({
                sourceChatId: parentChatId,
                targetChatId: created.chatId,
              })
              appStore.set(openAgentChatIdsAtom, (ids) => ids.filter((id) => id !== created.chatId))
              if (appStore.get(selectedAgentChatIdAtom) === created.chatId)
                appStore.set(selectedAgentChatIdAtom, parentChatId)
              void localUtils.chats.list.invalidate({})
            },
            redo: async () => {
              await trpcClient.chats.restore.mutate({ id: created.chatId })
              appStore.set(openAgentChatIdsAtom, (ids) =>
                ids.includes(created.chatId) ? ids : [...ids, created.chatId],
              )
              appStore.set(selectedAgentChatIdAtom, created.chatId)
              void localUtils.chats.list.invalidate({})
            },
          })
        toast.success("Continued in " + name)
      } finally {
        isContinuingRef.current = false
      }
    },
    [isStreaming, localUtils.chats.list, messages.length, parentChatId, subChatId],
  )
  const isDelegatingRef = useRef(false)
  const handleDelegateWithProvider = useCallback(
    async (targetProvider: AgentProviderId, targetModel: string) => {
      if (isStreaming || isDelegatingRef.current || !messages?.length) return
      const objective = window
        .prompt("What bounded task should the child provider complete?")
        ?.trim()
      if (!objective) return
      isDelegatingRef.current = true
      try {
        const preference: "claude-code" | "codex" | "flapstack-native" =
          targetProvider === "claude-code"
            ? "claude-code"
            : targetProvider === "codex"
              ? "codex"
              : "flapstack-native"
        const requestId = crypto.randomUUID()
        const request = {
          sourceChatId: parentChatId,
          targetHarness: targetProvider,
          targetModel,
          preference,
          requestId,
          objective,
          requiredCapabilities: ["delegation"],
        }
        const preview = await trpcClient.chats.previewRuntimeDelegation.query(request)
        if (preview.availability.state !== "available") {
          throw new Error(
            preview.availability.reason ?? "The selected delegation target is unavailable.",
          )
        }
        const modelName =
          formatModelDisplayName(preview.targetSnapshot.model) ?? "the provider default model"
        const worktreePath = preview.authorityCeiling.worktreePath
        const worktreeName = worktreePath?.split(/[\\/]/).filter(Boolean).at(-1) ?? "None"
        const confirmed = window.confirm(
          [
            `Delegate to ${modelName}?`,
            "",
            `Task: ${objective}`,
            `Provider: ${preview.targetSnapshot.harness}`,
            `Runtime: ${preview.targetSnapshot.runtime} (${preview.targetSnapshot.runtimeMode})`,
            `Visible messages: ${preview.visibleMessageCount}`,
            `Permission ceiling: ${preview.authorityCeiling.permissionMode}`,
            `Network: ${preview.authorityCeiling.network ? "allowed" : "blocked"}`,
            `Worktree: ${worktreeName}`,
            "",
            "A distinct child Chat/run will own the task. Hidden provider state and private reasoning are not transferred.",
          ].join("\n"),
        )
        if (!confirmed) return
        const created = await trpcClient.chats.delegateToRuntime.mutate({
          ...request,
          confirmedPreviewDigest: preview.digest,
        })
        await localUtils.chats.list.invalidate({})
        appStore.set(openAgentChatIdsAtom, (current) =>
          current.includes(created.childChatId) ? current : [...current, created.childChatId],
        )
        appStore.set(selectedAgentChatIdAtom, created.childChatId)
        toast.success(`Delegated to a new ${targetProvider} child Chat`)
      } catch (error) {
        console.error("[handleDelegateWithProvider] Error:", error)
        toast.error(error instanceof Error ? error.message : "Failed to delegate task")
      } finally {
        isDelegatingRef.current = false
      }
    },
    [isStreaming, localUtils.chats.list, messages, parentChatId],
  )

  const remoteCancelAction = isActive && !isArchived && (
    <DropdownMenuItem onSelect={() => requestAnimationFrame(() => setRemoteCancelOpen(true))}>
      Approve remote cancel…
    </DropdownMenuItem>
  )

  return (
    <ChatDiscussionSurface projectId={projectId} chatId={parentChatId} subChatId={subChatId}>
      <SearchHighlightProvider>
        <SideQuestionWorkspace
          key={subChatId}
          subChatId={subChatId}
          chatId={parentChatId}
          taskId={taskId}
          worktreePath={projectPath}
          messages={messages}
          workersEnabled={isActive}
          workersLive={isStreaming}
        >
          <div className="flex flex-col flex-1 min-h-0 min-w-0 relative">
            {/* Text selection popover for adding text to context - only render for active tab to avoid keep-alive portal collision */}
            {isActive && (
              <TextSelectionPopover
                onAddToContext={addTextContext}
                onQuickComment={handleQuickComment}
                onFocusInput={handleFocusInput}
              />
            )}

            {/* Quick comment input */}
            {quickCommentState && (
              <QuickCommentInput
                selectedText={quickCommentState.selectedText}
                source={quickCommentState.source}
                rect={quickCommentState.rect}
                onSubmit={handleQuickCommentSubmit}
                onCancel={handleQuickCommentCancel}
              />
            )}

            {/* Chat search bar */}
            <ChatSearchBar messages={messages} topOffset={searchBarTopOffset} />

            {/* Keep the narrow actions in the panels' controls context. */}
            {isMobile &&
              isActive &&
              mobileHeader &&
              createPortal(
                <MobileChatHeaderActions
                  {...mobileHeader.props}
                  pinnedAction={<ChatWorkersTrigger />}
                  menuActions={(trigger) => (
                    <>
                      <ChatFilesTrigger menuTrigger={trigger} />
                      <SideQuestionTrigger inMenu menuTrigger={trigger} />
                      <DropdownMenuItem
                        onSelect={() => requestAnimationFrame(() => setTranscriptOpen(true))}
                      >
                        Activity transcript
                      </DropdownMenuItem>
                      {remoteCancelAction}
                    </>
                  )}
                />,
                mobileHeader.target,
              )}

            <ChatRuntimeActivity
              chatId={parentChatId}
              live={isStreaming}
              open={transcriptOpen}
              onOpenChange={setTranscriptOpen}
              returnFocus={() => {
                const header = mobileHeader?.target ?? chatContainerRef.current?.parentElement
                header
                  ?.querySelector<HTMLButtonElement>('button[aria-label="More chat actions"]')
                  ?.focus()
              }}
            />
            {isActive && !isArchived && remoteCancelOpen && (
              <RemoteCancelApprovalDialog
                chat={{ chatId: parentChatId, subChatId }}
                title={subChatName || "New Chat"}
                onClose={() => setRemoteCancelOpen(false)}
                returnFocus={() => {
                  const header = mobileHeader?.target ?? chatContainerRef.current?.parentElement
                  header
                    ?.querySelector<HTMLButtonElement>('button[aria-label="More chat actions"]')
                    ?.focus()
                }}
              />
            )}
            {/* Chat title - flex above scroll area (desktop only) */}
            {!isMobile && (
              <div
                data-chat-title
                className={cn(
                  "relative flex-shrink-0 border-b-2 border-border bg-background/95 py-2",
                  isSubChatsSidebarOpen && "pt-[52px]",
                )}
              >
                <ChatTitleEditor
                  name={subChatName}
                  placeholder="New Chat"
                  onSave={handleRenameSubChat}
                  isMobile={false}
                  chatId={subChatId}
                  hasMessages={true} /* Always show "New Chat" placeholder when name is empty */
                  isSidebarOpen={isAgentsSidebarOpen}
                  provider={provider}
                  providerName={providerMeta.name}
                  providerClassName={providerMeta.className}
                  projectLabel={workspaceRepoName}
                  projectColor={projectColor}
                  chatTags={chatTags}
                  agentLabels={chatAgentLabels}
                  agentWait={chatAgentWait}
                  onDismissAgentWait={handleDismissAgentWait}
                  workspaceBranch={workspaceBranch}
                  localFolderPath={localFolderPath}
                  pinnedAction={
                    <>
                      {isActive && <ChatWorkersTrigger />}
                      <ChatFilesTrigger />
                    </>
                  }
                  headerActions={
                    <>
                      {isActive && headerActions}
                      <SideQuestionTrigger inMenu />
                      <DropdownMenuItem
                        onSelect={() => requestAnimationFrame(() => setTranscriptOpen(true))}
                      >
                        Activity transcript
                      </DropdownMenuItem>
                      {remoteCancelAction}
                    </>
                  }
                />
              </div>
            )}

            {isActive && isFirstSubChat && !isArchived && !sandboxId && (
              <ChatTitleSuggestion
                key={parentChatId}
                chatId={parentChatId}
                name={workspaceName ?? ""}
                turns={transcriptTurns}
                ready={status === "ready" && !isLatestRunActive}
                onApply={applySuggestedTitle}
                onClose={() => editorRef.current?.focus()}
              />
            )}

            {isActive && (
              <ChatTranscriptOverview
                turns={transcriptTurns}
                onJump={jumpToTranscriptMarker}
                scrollElementRef={chatContainerRef}
              />
            )}

            {/* Messages */}
            <div
              ref={(el) => {
                // Cleanup previous observer
                if (chatContainerObserverRef.current) {
                  chatContainerObserverRef.current.disconnect()
                  chatContainerObserverRef.current = null
                }

                chatContainerRef.current = el

                // Setup ResizeObserver for --chat-container-height/width CSS variables
                // Variables are set on both the element itself and the parent (relative wrapper)
                // so siblings like ScrollToBottomButton can also access them
                if (el) {
                  const parent = el.parentElement
                  const observer = new ResizeObserver((entries) => {
                    const { height, width } = entries[0]?.contentRect ?? {
                      height: 0,
                      width: 0,
                    }
                    el.style.setProperty("--chat-container-height", `${height}px`)
                    el.style.setProperty("--chat-container-width", `${width}px`)
                    chatContainerHeightRef.current = height
                    syncCompactChatHeight()
                    parent?.style.setProperty("--chat-container-height", `${height}px`)
                    parent?.style.setProperty("--chat-container-width", `${width}px`)
                  })
                  observer.observe(el)
                  chatContainerObserverRef.current = observer
                }
              }}
              className="relative min-h-0 w-full min-w-0 flex-1 overflow-y-auto overflow-x-hidden allow-text-selection outline-none"
              tabIndex={-1}
              data-chat-container
              data-active-sub-chat-id={subChatId}
              data-stage6-performance-message-count={messages.length}
              data-visible-activity-count={visibleActivityCount}
            >
              <div ref={contentWrapperRef} className="mx-auto max-w-2xl px-2 pt-6 pb-5">
                <div className="space-y-4">
                  {/* ISOLATED: Messages rendered via Jotai atom subscription
                Each component subscribes to specific atoms and only re-renders when those change
                KEY: Force remount on subChatId change to ensure fresh atom reads after syncMessages */}
                  <>
                    <RuntimeActivityFixtureControls
                      projectId={projectId ?? null}
                      chatId={parentChatId}
                      subChatId={subChatId}
                    />
                    <MessageReplyContext.Provider value={handleReplyToMessage}>
                      <ChatTranscriptMessages
                        key={subChatId}
                        subChatId={subChatId}
                        chatId={parentChatId}
                        isMobile={isMobile}
                        sandboxSetupStatus={sandboxSetupStatus}
                        stickyTopClass={stickyTopClass}
                        sandboxSetupError={sandboxSetupError}
                        onRetrySetup={onRetrySetup}
                        scrollElementRef={chatContainerRef}
                        virtualizerRef={messageVirtualizerRef}
                        onRecoverRewind={handleRecoverRewind}
                        pendingRewindMessageId={pendingRewindMessageId}
                        onEditLatest={handleEditLatestMessage}
                        onFork={handleForkFromMessage}
                      />
                    </MessageReplyContext.Provider>
                    {showStreamingCue && <StreamingCue compacting={isCompacting} />}
                    {latestRun?.status === "interrupted" && <InterruptedWorkerNotice />}
                    {latestRun?.status !== "interrupted" &&
                      (status === "error" || persistedRunFailed) && (
                        <div
                          role="alert"
                          className="mx-1 rounded-lg border border-red-500/35 bg-red-500/10 px-3 py-2 text-sm text-red-700 dark:text-red-300"
                        >
                          <div className="font-medium">{runErrorPresentation.title}</div>
                          <div className="mt-0.5 text-xs opacity-90">
                            {runErrorPresentation.message}
                          </div>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="mt-2 h-7 border-red-500/35 bg-background/60 px-2.5 text-xs hover:bg-red-500/10"
                            aria-label="Retry failed message"
                            onClick={(event) => {
                              if (persistedRunFailed && latestRun) {
                                retryingPersistedRunId.current = latestRun.id
                              }
                              if (document.activeElement === event.currentTarget)
                                editorRef.current?.focus()
                              void regenerate().finally(() => void refetchLatestRun())
                            }}
                          >
                            Retry
                          </Button>
                          {runErrorPresentation.technicalDetail && (
                            <details className="mt-1 text-xs opacity-80">
                              <summary className="cursor-pointer select-none">
                                Technical details
                              </summary>
                              <div className="mt-1 break-words font-mono">
                                {runErrorPresentation.technicalDetail}
                              </div>
                            </details>
                          )}
                        </div>
                      )}
                  </>
                </div>
              </div>
            </div>

            <div
              ref={(element) => {
                bottomDockObserverRef.current?.disconnect()
                bottomDockObserverRef.current = null
                if (!element) return
                const root = element.parentElement
                const observer = new ResizeObserver(([entry]) => {
                  const height = entry?.contentRect.height ?? 0
                  root?.style.setProperty("--chat-bottom-dock-height", `${height}px`)
                  root?.style.setProperty("--chat-input-height", `${height}px`)
                })
                observer.observe(element)
                bottomDockObserverRef.current = observer
              }}
              className="relative z-20 shrink-0 bg-background pr-3"
              data-chat-bottom-dock
            >
              {/* Questions stay visible without expanding or taking focus until requested. */}
              {displayQuestions && (
                <>
                  <AgentInputDialog
                    request={displayQuestions}
                    open={isActive && questionDialogOpen}
                    onOpenChange={setQuestionDialogOpen}
                    onAnswer={handleQuestionsAnswer}
                    onSkip={handleQuestionsSkip}
                    dictation={questionDictation}
                    onAnswerInChat={() => {
                      setQuestionDialogOpen(false)
                      queueMicrotask(() => editorRef.current?.focus())
                    }}
                  />
                  {!questionDialogOpen && (
                    <div className="relative z-20 px-4">
                      <div className="mx-auto flex w-full max-w-2xl items-start justify-between gap-3 rounded-t-xl border border-b-0 border-border bg-muted/30 px-3 py-2">
                        <div className="min-w-0 text-xs text-muted-foreground">
                          <div className="font-medium text-foreground" role="status">
                            {displayQuestions.request?.kind === "permission"
                              ? "Permission needed"
                              : `${displayQuestions.questions.length} question${displayQuestions.questions.length === 1 ? "" : "s"}`}
                          </div>
                          <div className="line-clamp-2 break-words">
                            {displayQuestions.questions[0]?.question}
                          </div>
                          {isQuestionContinuation && (
                            <div className="mt-1 text-amber-600 dark:text-amber-400">
                              This harness cannot resume a paused structured request. Your reply
                              will continue as a normal chat turn.
                            </div>
                          )}
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          className="shrink-0"
                          aria-expanded={false}
                          onClick={() => setQuestionDialogOpen(true)}
                        >
                          {displayQuestions.request?.kind === "permission"
                            ? "Review permission"
                            : "Answer questions"}
                        </Button>
                      </div>
                    </div>
                  )}
                </>
              )}

              {/* Stacked cards container - queue + status */}
              {shouldShowStackedCards && (
                <div className="px-2 -mb-6 relative z-10">
                  <div className="w-full max-w-2xl mx-auto px-2">
                    {/* Queue indicator card - top card */}
                    {queue.length > 0 && (
                      <AgentQueueIndicator
                        queue={queue}
                        onRemoveItem={handleRemoveFromQueue}
                        onSendNow={handleSendFromQueue}
                        onEditItem={handleEditQueuedMessage}
                        onReorderItem={handleReorderQueuedMessage}
                        isStreaming={isStreaming}
                        hasStatusCardBelow={shouldShowStatusCard}
                      />
                    )}
                    {/* Status card - bottom card */}
                    {shouldShowStatusCard && (
                      <SubChatStatusCard
                        chatId={parentChatId}
                        subChatId={subChatId}
                        isStreaming={isStreaming}
                        isCompacting={isCompacting}
                        changedFiles={changedFilesForSubChat}
                        worktreePath={projectPath}
                        hasQueueCardAbove={queue.length > 0}
                      />
                    )}
                  </div>
                </div>
              )}

              {/* Input - isolated component to prevent re-renders */}
              <ChatInputArea
                editorRef={editorRef}
                fileInputRef={fileInputRef}
                onSend={handleSend}
                onResume={canResumeStoppedTurn ? handleResumeStoppedTurn : undefined}
                onForceSend={handleForceSend}
                onStop={handleStop}
                onCompact={supportsManualCompact ? handleCompact : undefined}
                onModeChange={handleModeChange}
                isStreaming={isStreaming}
                isCompacting={isCompacting}
                images={images}
                files={files}
                onAddAttachments={handleAddAttachments}
                onPersistAttachments={persistAttachments}
                onRemoveImage={removeImage}
                onRemoveFile={removeFile}
                isUploading={isUploading}
                textContexts={textContexts}
                onRemoveTextContext={removeTextContext}
                diffTextContexts={diffTextContexts}
                onRemoveDiffTextContext={removeDiffTextContext}
                pastedTexts={pastedTexts}
                onAddPastedText={addPastedText}
                onRemovePastedText={removePastedText}
                onCacheFileContent={cacheFileContent}
                messageTokenData={messageTokenData}
                subChatId={subChatId}
                parentChatId={parentChatId}
                provider={provider}
                teamId={teamId}
                repository={repository}
                chatName={workspaceName}
                projectLabel={workspaceRepoName}
                sandboxId={sandboxId}
                projectPath={projectPath}
                changedFiles={changedFilesForSubChat}
                isMobile={isMobile}
                queueLength={queue.length}
                onSendFromQueue={handleSendFromQueue}
                firstQueueItemId={queue[0]?.id}
                onInputContentChange={setInputHasContent}
                onSubmitWithQuestionAnswer={submitWithQuestionAnswerCallback}
                onProviderChange={handleInputProviderChange}
                onContinueWithProvider={handleContinueWithProvider}
                onDelegateWithProvider={handleDelegateWithProvider}
                isActive={isActive}
              />
            </div>

            {/* Scroll to bottom button - isolated component to avoid re-renders during streaming */}
            <ScrollToBottomButton
              containerRef={chatContainerRef}
              onScrollToBottom={scrollToBottom}
              hasUnreadUpdate={hasUnreadBottomUpdate}
              hasStackedCards={shouldShowStackedCards}
              subChatId={subChatId}
              isActive={isActive}
              isSplitPane={isSplitPane}
            />
          </div>
        </SideQuestionWorkspace>
      </SearchHighlightProvider>
    </ChatDiscussionSurface>
  )
})

type ChatViewProps = {
  chatId: string
  isSidebarOpen: boolean
  onToggleSidebar: () => void
  selectedTeamName?: string
  selectedTeamImageUrl?: string
  isMobileFullscreen?: boolean
  onBackToChats?: () => void
  onOpenPreview?: () => void
  onOpenDiff?: () => void
  onOpenTerminal?: () => void
  hideHeader?: boolean
  workbenchActive?: boolean
}

// Each top-level Chat owns an isolated compatibility store. The global store is
// only a projection of the active pane for legacy shared navigation.
export function ChatView(props: ChatViewProps) {
  return (
    <AgentSubChatStoreScope chatId={props.chatId}>
      <ChatViewScoped {...props} />
    </AgentSubChatStoreScope>
  )
}

// Chat View wrapper - handles loading and creates chat object
function ChatViewScoped({
  chatId,
  isSidebarOpen,
  onToggleSidebar,
  selectedTeamName,
  selectedTeamImageUrl,
  isMobileFullscreen = false,
  onBackToChats,
  onOpenPreview,
  onOpenDiff,
  onOpenTerminal,
  hideHeader = false,
  workbenchActive,
}: ChatViewProps) {
  const subChatStore = useAgentSubChatStoreApi()
  const acceptsTopLevelShortcuts = workbenchActive ?? true
  const [selectedTeamId] = useAtom(selectedTeamIdAtom)
  const [mobileHeaderTarget, setMobileHeaderTarget] = useState<HTMLDivElement | null>(null)

  // Get active sub-chat ID from store for mode tracking (reactive)
  const activeSubChatIdForMode = useAgentSubChatStore((state) => state.activeSubChatId)
  // Use the per-chat mode atom, falling back to the saved default.
  const subChatModeAtom = useMemo(
    () => subChatModeAtomFamily(activeSubChatIdForMode || ""),
    [activeSubChatIdForMode],
  )
  const [subChatMode] = useAtom(subChatModeAtom)
  // Default mode for new sub-chats (used as fallback when no active sub-chat)
  const defaultAgentMode = useAtomValue(defaultAgentModeAtom)
  // Current mode - use subChatMode when there's an active sub-chat, otherwise use user's default preference
  const currentMode: AgentMode = activeSubChatIdForMode ? subChatMode : defaultAgentMode

  const isDesktop = useAtomValue(isDesktopAtom)
  const isFullscreen = useAtomValue(isFullscreenAtom)
  const sidebarOpen = useAtomValue(agentsSidebarOpenAtom)
  const selectedOllamaModel = useAtomValue(selectedOllamaModelAtom)
  const selectedLocalModelId = useAtomValue(selectedLocalModelIdAtom)
  const localModelEndpoint = useAtomValue(localModelEndpointAtom)
  const chatTitleGenerationEnabled = useAtomValue(chatTitleGenerationEnabledAtom)
  const chatTitleStyle = useAtomValue(chatTitleStyleAtom)
  const chatAutoTaggingEnabled = useAtomValue(chatAutoTaggingEnabledAtom)
  const chatAutoTaggingConfidence = useAtomValue(chatAutoTaggingConfidenceAtom)
  const { data: customClaudeCredentialStatus } = trpc.credentials.status.useQuery({
    id: "claude.custom-api-token",
  })
  const hasCustomClaudeConfig = customClaudeCredentialStatus?.configured === true
  const setLoadingSubChats = useSetAtom(loadingSubChatsAtom)
  const unseenChanges = useAtomValue(agentsUnseenChangesAtom)
  const markResponseUnseen = useSetAtom(markResponseUnseenAtom)
  const setJustCreatedIds = useSetAtom(justCreatedIdsAtom)
  const setSelectedChatId = useSetAtom(selectedAgentChatIdAtom)
  const setUndoStack = useSetAtom(undoStackAtom)
  const setSelectedFilePath = useSetAtom(selectedDiffFilePathAtom)
  const setFilteredDiffFiles = useSetAtom(filteredDiffFilesAtom)
  const { notifyAgentComplete, notifyAgentError } = useDesktopNotifications()

  // Check if any chat has unseen changes
  const hasAnyUnseenChanges = unseenChanges.size > 0
  const [, forceUpdate] = useState({})
  const previewSidebarAtom = useMemo(() => agentsPreviewSidebarOpenAtomFamily(chatId), [chatId])
  const [isPreviewSidebarOpen, setIsPreviewSidebarOpen] = useAtom(previewSidebarAtom)
  // Per-chat diff sidebar state - each chat remembers its own open/close state
  const diffSidebarAtom = useMemo(() => diffSidebarOpenAtomFamily(chatId), [chatId])
  const [isDiffSidebarOpen, setIsDiffSidebarOpen] = useAtom(diffSidebarAtom)
  // Subscribe to activeSubChatId for plan sidebar (needs to update when switching sub-chats)
  const activeSubChatIdForPlan = useAgentSubChatStore((state) => state.activeSubChatId)

  // Per-subChat plan sidebar state - each sub-chat remembers its own open/close state
  const planSidebarAtom = useMemo(
    () => planSidebarOpenAtomFamily(activeSubChatIdForPlan || ""),
    [activeSubChatIdForPlan],
  )
  const [isPlanSidebarOpen, setIsPlanSidebarOpen] = useAtom(planSidebarAtom)
  const currentPlanPathAtom = useMemo(
    () => currentPlanPathAtomFamily(activeSubChatIdForPlan || ""),
    [activeSubChatIdForPlan],
  )
  const [currentPlanPath, setCurrentPlanPath] = useAtom(currentPlanPathAtom)

  // File viewer sidebar state - per-chat open file path
  const fileViewerAtom = useMemo(() => fileViewerOpenAtomFamily(chatId), [chatId])
  const [fileViewerPath, setFileViewerPath] = useAtom(fileViewerAtom)
  const [fileViewerDisplayMode] = useAtom(fileViewerDisplayModeAtom)

  // File search dialog (Cmd+P)

  // Details sidebar state (unified sidebar that combines all right sidebars)
  const isUnifiedSidebarEnabled = useAtomValue(unifiedSidebarEnabledAtom)
  const detailsSidebarAtom = useMemo(() => detailsSidebarOpenAtomFamily(chatId), [chatId])
  const [isDetailsSidebarOpen, setIsDetailsSidebarOpen] = useAtom(detailsSidebarAtom)
  const headerWidgetVisibilityAtom = useMemo(() => widgetVisibilityAtomFamily(chatId), [chatId])
  const headerWidgetVisibility = useAtomValue(headerWidgetVisibilityAtom)
  const handleCopyFullChat = useCallback(() => {
    void copyChat({ chatId, format: "handoff" })
  }, [chatId])

  // Resolved hotkeys for tooltips
  const toggleDetailsHotkey = useResolvedHotkeyDisplay("toggle-details")
  const toggleTerminalHotkey = useResolvedHotkeyDisplay("toggle-terminal")
  const openDiffHotkey = useResolvedHotkeyDisplay("open-diff")

  // Close plan sidebar when switching to a sub-chat that has no plan
  const prevSubChatIdRef = useRef(activeSubChatIdForPlan)
  useEffect(() => {
    if (prevSubChatIdRef.current !== activeSubChatIdForPlan) {
      // Sub-chat changed - if new one has no plan path, close sidebar
      if (!currentPlanPath) {
        setIsPlanSidebarOpen(false)
      }
      prevSubChatIdRef.current = activeSubChatIdForPlan
    }
  }, [activeSubChatIdForPlan, currentPlanPath, setIsPlanSidebarOpen])
  const setPendingBuildPlanSubChatId = useSetAtom(pendingBuildPlanSubChatIdAtom)

  // Read plan edit refetch trigger from atom (set by ChatViewInner when Edit completes)
  const planEditRefetchTriggerAtom = useMemo(
    () => planEditRefetchTriggerAtomFamily(activeSubChatIdForPlan || ""),
    [activeSubChatIdForPlan],
  )
  const planEditRefetchTrigger = useAtomValue(planEditRefetchTriggerAtom)

  // Handler for plan sidebar "Build plan" button
  // Uses getState() to get fresh activeSubChatId (avoids stale closure)
  const handleApprovePlanFromSidebar = useCallback(() => {
    const activeSubChatId = subChatStore.getState().activeSubChatId
    if (activeSubChatId) {
      setPendingBuildPlanSubChatId(activeSubChatId)
    }
  }, [setPendingBuildPlanSubChatId])

  // Per-chat terminal sidebar state - each chat remembers its own open/close state
  const terminalSidebarAtom = useMemo(() => terminalSidebarOpenAtomFamily(chatId), [chatId])
  const [isTerminalSidebarOpen, setIsTerminalSidebarOpen] = useAtom(terminalSidebarAtom)
  const terminalDisplayMode = useAtomValue(terminalDisplayModeAtom)
  const isLegacyTerminalOpen = onOpenTerminal ? false : isTerminalSidebarOpen
  const openTerminal = useCallback(() => {
    if (onOpenTerminal) onOpenTerminal()
    else setIsTerminalSidebarOpen(true)
  }, [onOpenTerminal, setIsTerminalSidebarOpen])

  // Keyboard shortcut: Cmd+J to toggle terminal
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!acceptsTopLevelShortcuts) return
      if (e.metaKey && !e.altKey && !e.shiftKey && !e.ctrlKey && e.code === "KeyJ") {
        e.preventDefault()
        e.stopPropagation()
        if (onOpenTerminal) onOpenTerminal()
        else setIsTerminalSidebarOpen(!isTerminalSidebarOpen)
      }
    }

    window.addEventListener("keydown", handleKeyDown, true)
    return () => window.removeEventListener("keydown", handleKeyDown, true)
  }, [acceptsTopLevelShortcuts, isTerminalSidebarOpen, onOpenTerminal, setIsTerminalSidebarOpen])

  // Mutual exclusion: Details sidebar vs Plan/Terminal/Diff(side-peek) sidebars
  // When one opens, close the conflicting ones and remember for restoration

  // Track what was auto-closed and by whom for restoration
  const autoClosedStateRef = useRef<{
    // What closed Details
    detailsClosedBy: "plan" | "terminal" | "diff" | null
    // What Details closed
    planClosedByDetails: boolean
    terminalClosedByDetails: boolean
    diffClosedByDetails: boolean
  }>({
    detailsClosedBy: null,
    planClosedByDetails: false,
    terminalClosedByDetails: false,
    diffClosedByDetails: false,
  })

  // Track previous states to detect opens/closes
  const prevSidebarStatesRef = useRef({
    details: isDetailsSidebarOpen,
    plan: isPlanSidebarOpen && !!currentPlanPath,
    terminal: isLegacyTerminalOpen,
  })

  useEffect(() => {
    const prev = prevSidebarStatesRef.current
    const auto = autoClosedStateRef.current
    const isPlanOpen = isPlanSidebarOpen && !!currentPlanPath

    // Detect state changes
    const detailsJustOpened = isDetailsSidebarOpen && !prev.details
    const detailsJustClosed = !isDetailsSidebarOpen && prev.details
    const planJustOpened = isPlanOpen && !prev.plan
    const planJustClosed = !isPlanOpen && prev.plan
    const terminalJustOpened = isLegacyTerminalOpen && !prev.terminal
    const terminalJustClosed = !isLegacyTerminalOpen && prev.terminal

    // Terminal in "bottom" mode doesn't conflict with Details sidebar
    const terminalConflictsWithDetails = terminalDisplayMode === "side-peek"

    // Details opened → close conflicting sidebars and remember
    if (detailsJustOpened) {
      if (isPlanOpen) {
        auto.planClosedByDetails = true
        setIsPlanSidebarOpen(false)
      }
      if (isLegacyTerminalOpen && terminalConflictsWithDetails) {
        auto.terminalClosedByDetails = true
        setIsTerminalSidebarOpen(false)
      }
    }
    // Details closed → restore what it closed
    else if (detailsJustClosed) {
      if (auto.planClosedByDetails) {
        auto.planClosedByDetails = false
        setIsPlanSidebarOpen(true)
      }
      if (auto.terminalClosedByDetails) {
        auto.terminalClosedByDetails = false
        setIsTerminalSidebarOpen(true)
      }
    }
    // Plan opened → close Details and remember
    else if (planJustOpened && isDetailsSidebarOpen) {
      auto.detailsClosedBy = "plan"
      setIsDetailsSidebarOpen(false)
    }
    // Plan closed → restore Details if we closed it
    else if (planJustClosed && auto.detailsClosedBy === "plan") {
      auto.detailsClosedBy = null
      setIsDetailsSidebarOpen(true)
    }
    // Terminal opened → close Details and remember (only in side-peek mode)
    else if (terminalJustOpened && isDetailsSidebarOpen && terminalConflictsWithDetails) {
      auto.detailsClosedBy = "terminal"
      setIsDetailsSidebarOpen(false)
    }
    // Terminal closed → restore Details if we closed it
    else if (terminalJustClosed && auto.detailsClosedBy === "terminal") {
      auto.detailsClosedBy = null
      setIsDetailsSidebarOpen(true)
    }

    prevSidebarStatesRef.current = {
      details: isDetailsSidebarOpen,
      plan: isPlanOpen,
      terminal: isLegacyTerminalOpen,
    }
  }, [
    isDetailsSidebarOpen,
    isPlanSidebarOpen,
    currentPlanPath,
    isLegacyTerminalOpen,
    terminalDisplayMode,
    setIsDetailsSidebarOpen,
    setIsPlanSidebarOpen,
    setIsTerminalSidebarOpen,
  ])

  // Diff data cache - stored in atoms to persist across workspace switches
  const diffCacheAtom = useMemo(() => workspaceDiffCacheAtomFamily(chatId), [chatId])
  const [diffCache, setDiffCache] = useAtom(diffCacheAtom)

  // Extract diff data from cache
  const diffStats = diffCache.diffStats
  const parsedFileDiffs = diffCache.parsedFileDiffs as ParsedDiffFile[] | null
  const prefetchedFileContents = diffCache.prefetchedFileContents
  const diffContent = diffCache.diffContent

  // What we last wrote into the diff cache. getParsedDiff is re-polled on every
  // filesystem event, so without this an unchanged diff still rebuilt the cache
  // object and re-rendered this entire component every couple of seconds.
  const appliedDiffRef = useRef<{ hash: string; hasContents: boolean } | null>(null)

  // Smart setters that update the cache
  const setDiffStats = useCallback(
    (val: any) => {
      setDiffCache((prev) => {
        const newVal = typeof val === "function" ? val(prev.diffStats) : val
        // Only update if something changed
        if (
          prev.diffStats.fileCount === newVal.fileCount &&
          prev.diffStats.additions === newVal.additions &&
          prev.diffStats.deletions === newVal.deletions &&
          prev.diffStats.isLoading === newVal.isLoading &&
          prev.diffStats.hasChanges === newVal.hasChanges
        ) {
          return prev // Return same reference to prevent re-render
        }
        return { ...prev, diffStats: newVal }
      })
    },
    [setDiffCache],
  )

  const setParsedFileDiffs = useCallback(
    (files: ParsedDiffFile[] | null) => {
      // Clearing the parsed diff (commit, workspace reset) means the cache no
      // longer reflects any fetched hash, so the next fetch must re-apply even
      // if the diff itself is unchanged.
      if (files === null) appliedDiffRef.current = null
      setDiffCache((prev) => ({ ...prev, parsedFileDiffs: files as any }))
    },
    [setDiffCache],
  )

  const setPrefetchedFileContents = useCallback(
    (contents: Record<string, string>) => {
      setDiffCache((prev) => {
        const previous = prev.prefetchedFileContents
        // Clearing an already-empty map is the common case on every refresh of a
        // chat with no prefetched contents; returning `prev` avoids a re-render.
        if (
          previous === contents ||
          (previous !== undefined &&
            Object.keys(previous).length === 0 &&
            Object.keys(contents).length === 0)
        ) {
          return prev
        }
        return { ...prev, prefetchedFileContents: contents }
      })
    },
    [setDiffCache],
  )

  // File bodies are only useful while the diff sidebar is visible. Release them
  // as soon as it closes; reopening already triggers a contents-enabled refetch.
  useEffect(() => {
    if (isDiffSidebarOpen) return
    setPrefetchedFileContents({})
    if (appliedDiffRef.current) {
      appliedDiffRef.current = { ...appliedDiffRef.current, hasContents: false }
    }
  }, [isDiffSidebarOpen, setPrefetchedFileContents])

  const setDiffContent = useCallback(
    (content: string | null) => {
      setDiffCache((prev) =>
        prev.diffContent === content ? prev : { ...prev, diffContent: content },
      )
    },
    [setDiffCache],
  )
  const [diffMode, setDiffMode] = useAtom(diffViewModeAtom)
  const [diffDisplayMode, setDiffDisplayMode] = useAtom(diffViewDisplayModeAtom)
  const persistedSubChatsSidebarMode = useAtomValue(agentsSubChatsSidebarModeAtom)
  const subChatsSidebarMode = SUBCHATS_SIDEBAR_PANEL_ENABLED ? persistedSubChatsSidebarMode : "tabs"

  // Force narrow width when switching to side-peek mode (from dialog/fullscreen)
  useEffect(() => {
    if (diffDisplayMode === "side-peek") {
      // Set to narrow width (400px) to ensure correct layout
      appStore.set(agentsDiffSidebarWidthAtom, 400)
    }
  }, [diffDisplayMode])

  // Handle Diff + Details sidebar conflict (side-peek mode only)
  // - If Diff opens in side-peek while Details is open: close Details and remember
  // - If user manually switches Diff to side-peek while Details is open: close Details and remember
  // - If Details opens while Diff is in side-peek mode: close Diff and remember
  const prevDiffStateRef = useRef<{ isOpen: boolean; mode: string; detailsOpen: boolean }>({
    isOpen: isDiffSidebarOpen,
    mode: diffDisplayMode,
    detailsOpen: isDetailsSidebarOpen,
  })
  // Flag to skip center-peek switch when restoring Diff after Details closes
  const isRestoringDiffRef = useRef(false)
  useEffect(() => {
    const prev = prevDiffStateRef.current
    const auto = autoClosedStateRef.current
    const isNowSidePeek = isDiffSidebarOpen && diffDisplayMode === "side-peek"
    const wasSidePeek = prev.isOpen && prev.mode === "side-peek"
    const detailsJustOpened = isDetailsSidebarOpen && !prev.detailsOpen
    const detailsJustClosed = !isDetailsSidebarOpen && prev.detailsOpen
    const diffSidePeekJustClosed = wasSidePeek && !isNowSidePeek

    if (isNowSidePeek && isDetailsSidebarOpen) {
      // Details just opened while Diff is in side-peek → close Diff and remember
      if (detailsJustOpened) {
        auto.diffClosedByDetails = true
        setIsDiffSidebarOpen(false)
      }
      // Diff just opened in side-peek mode → close Details and remember
      // Skip if we're restoring Diff after Details closed
      else if (!prev.isOpen && !isRestoringDiffRef.current) {
        auto.detailsClosedBy = "diff"
        setIsDetailsSidebarOpen(false)
      }
      // User manually switched to side-peek while Diff was already open → close Details and remember
      else if (prev.isOpen && prev.mode !== "side-peek") {
        auto.detailsClosedBy = "diff"
        setIsDetailsSidebarOpen(false)
      }
    }
    // Diff side-peek closed → restore Details if we closed it
    else if (diffSidePeekJustClosed && auto.detailsClosedBy === "diff") {
      auto.detailsClosedBy = null
      setIsDetailsSidebarOpen(true)
    }
    // Details closed → restore Diff if we closed it (in side-peek mode, not switching to dialog)
    else if (detailsJustClosed && auto.diffClosedByDetails) {
      auto.diffClosedByDetails = false
      isRestoringDiffRef.current = true
      setIsDiffSidebarOpen(true)
      // Reset flag after state update
      requestAnimationFrame(() => {
        isRestoringDiffRef.current = false
      })
    }

    prevDiffStateRef.current = {
      isOpen: isDiffSidebarOpen,
      mode: diffDisplayMode,
      detailsOpen: isDetailsSidebarOpen,
    }
  }, [
    isDiffSidebarOpen,
    diffDisplayMode,
    isDetailsSidebarOpen,
    setDiffDisplayMode,
    setIsDetailsSidebarOpen,
    setIsDiffSidebarOpen,
  ])

  // Hide/show traffic lights based on full-page diff or full-page file viewer
  // When exiting full-page mode, restore based on sidebar state (not unconditionally true)
  useEffect(() => {
    if (!isDesktop || isFullscreen) return
    if (typeof window === "undefined" || !window.desktopApi?.setTrafficLightVisibility) return

    const isFullPageDiff = isDiffSidebarOpen && diffDisplayMode === "full-page"
    const isFullPageFileViewer = !!fileViewerPath && fileViewerDisplayMode === "full-page"
    const shouldHide = isFullPageDiff || isFullPageFileViewer
    window.desktopApi.setTrafficLightVisibility(shouldHide ? false : sidebarOpen)
  }, [
    isDiffSidebarOpen,
    diffDisplayMode,
    fileViewerPath,
    fileViewerDisplayMode,
    isDesktop,
    isFullscreen,
    sidebarOpen,
  ])

  // Track diff sidebar width for responsive header
  const storedDiffSidebarWidth = useAtomValue(agentsDiffSidebarWidthAtom)
  const diffSidebarRef = useRef<HTMLDivElement>(null)
  const diffViewRef = useRef<AgentDiffViewRef>(null)
  const [diffSidebarWidth, setDiffSidebarWidth] = useState(storedDiffSidebarWidth)
  // Track if all diff files are collapsed/expanded for button disabled states
  const [diffCollapseState, setDiffCollapseState] = useState({
    allCollapsed: false,
    allExpanded: true,
  })

  // Compute isNarrow for filtering logic (same threshold as DiffSidebarContent)
  const isDiffSidebarNarrow = diffSidebarWidth < 500

  // ResizeObserver to track diff sidebar width in real-time (atom only updates after resize ends)
  useEffect(() => {
    if (!isDiffSidebarOpen) {
      return
    }

    let observer: ResizeObserver | null = null
    let rafId: number | null = null

    const checkRef = () => {
      const element = diffSidebarRef.current
      if (!element) {
        // Retry if ref not ready yet
        rafId = requestAnimationFrame(checkRef)
        return
      }

      // Set initial width
      setDiffSidebarWidth(element.offsetWidth || storedDiffSidebarWidth)

      observer = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const width = entry.contentRect.width
          if (width > 0) {
            setDiffSidebarWidth(width)
          }
        }
      })

      observer.observe(element)
    }

    checkRef()

    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId)
      if (observer) observer.disconnect()
    }
  }, [isDiffSidebarOpen, storedDiffSidebarWidth])

  // Track changed files across all sub-chats for filtering
  const subChatFiles = useAtomValue(subChatFilesAtom)

  // Get this top-level Chat's scoped compatibility state.
  const scopedSubChatState = useAgentSubChatStore((state) => state)
  const { activeSubChatId, openSubChatIds, pinnedSubChatIds, allSubChats, splitPaneIds } =
    scopedSubChatState
  useEffect(() => {
    if (workbenchActive === false) return
    projectAgentSubChatStore(subChatStore)
    return () => clearAgentSubChatStoreProjection(subChatStore)
  }, [scopedSubChatState, subChatStore, workbenchActive])
  const [subChatProviderOverrides, setSubChatProviderOverrides] = useState<
    Record<string, AgentProviderId>
  >({})

  useEffect(() => {
    setSubChatProviderOverrides({})
  }, [chatId])

  // tRPC utils for optimistic cache updates
  const utils = api.useUtils()

  // tRPC mutations for renaming
  const applyAutomaticTitleMutation = trpc.chats.applyAutomaticTitle.useMutation()
  const generateSubChatNameMutation = api.agents.generateSubChatName.useMutation()

  // PR creation loading state - using atom to allow ChatViewInner to reset it
  const [isCreatingPr, setIsCreatingPr] = useAtom(isCreatingPrAtom)
  // Review loading state
  const [isReviewing, setIsReviewing] = useState(false)
  // Subchat filter setter - used by handleReview to filter by active subchat
  const setFilteredSubChatId = useSetAtom(filteredSubChatIdAtom)
  const setSessionInfo = useSetAtom(sessionInfoAtom)

  // Determine if we're in sandbox mode
  const chatSourceMode = useAtomValue(chatSourceModeAtom)

  // Fetch chat data from local or remote based on mode
  const {
    data: localAgentChat,
    isLoading: isLocalLoading,
    isFetching: isLocalFetching,
    error: localChatError,
    refetch: refetchLocalChat,
  } = api.agents.getAgentChat.useQuery(
    { chatId },
    {
      enabled: !!chatId && chatSourceMode === "local",
      staleTime: CHAT_METADATA_STALE_TIME,
      refetchOnMount: false,
    },
  )

  const { data: remoteAgentChat, isLoading: isRemoteLoading } = useRemoteChat(
    chatSourceMode === "sandbox" ? chatId : null,
  )

  // Use the appropriate data source
  // IMPORTANT: Must memoize to prevent infinite re-render loop
  // The inline object spread creates a new reference on every render,
  // which triggers the useEffect that calls setAllSubChats(), causing re-renders
  const agentChat = useMemo(() => {
    if (chatSourceMode === "sandbox") {
      if (!remoteAgentChat) return null
      return {
        ...remoteAgentChat,
        // Transform remote chat to match local structure
        createdAt: new Date(remoteAgentChat.created_at),
        updatedAt: new Date(remoteAgentChat.updated_at),
        archivedAt: null,
        projectId: null,
        taskId: null,
        parentChatId: null,
        worktreePath: null,
        branch: null,
        baseBranch: null,
        prUrl: null,
        prNumber: null,
        sandbox_id: remoteAgentChat.sandbox_id,
        sandboxId: remoteAgentChat.sandbox_id,
        isRemote: true,
        // Preserve stats from remote chat for diff display
        remoteStats: remoteAgentChat.stats,
        subChats:
          remoteAgentChat.subChats?.map((sc) => ({
            ...sc,
            created_at: new Date(sc.created_at),
            updated_at: new Date(sc.updated_at),
          })) ?? [],
      }
    }
    return localAgentChat
  }, [chatSourceMode, remoteAgentChat, localAgentChat])

  const isLoading = chatSourceMode === "sandbox" ? isRemoteLoading : isLocalLoading

  // Projects query for "Open Locally" functionality
  const { data: projects } = trpc.projects.list.useQuery()

  // Open Locally dialog state
  const [openLocallyDialogOpen, setOpenLocallyDialogOpen] = useState(false)
  // Auto-import hook for "Open Locally"
  const { getMatchingProjects, autoImport, isImporting } = useAutoImport()

  // Handler for "Open Locally" button in header
  const handleOpenLocally = useCallback(() => {
    if (!remoteAgentChat) return

    const matchingProjects = getMatchingProjects(projects ?? [], remoteAgentChat)

    if (matchingProjects.length === 1) {
      // Auto-import: single match found
      autoImport(remoteAgentChat, matchingProjects[0]!)
    } else {
      // Show dialog: 0 or 2+ matches
      setOpenLocallyDialogOpen(true)
    }
  }, [remoteAgentChat, projects, getMatchingProjects, autoImport])

  // Determine if "Open Locally" button should show
  const showOpenLocally = chatSourceMode === "sandbox" && !!remoteAgentChat

  // Get matching projects for dialog (only computed when needed)
  const openLocallyMatchingProjects = useMemo(() => {
    if (!remoteAgentChat) return []
    return getMatchingProjects(projects ?? [], remoteAgentChat)
  }, [remoteAgentChat, projects, getMatchingProjects])

  const agentSubChatMetadata = (agentChat?.subChats ?? []) as Array<{
    id: string
    model?: string | null
    name?: string | null
    mode?: ChatMode | "agent" | null
    created_at?: Date | string | null
    updated_at?: Date | string | null
    messages?: any
    workerReplyRepairs?: string[]
    stream_id?: string | null
  }>

  const canonicalConversationId = useMemo(
    () => resolveCanonicalConversationId(agentSubChatMetadata, activeSubChatId),
    [activeSubChatId, agentSubChatMetadata],
  )
  const { data: visibleTranscript, isLoading: isTranscriptLoading } =
    trpc.chats.getTranscript.useQuery(
      { chatId, subChatId: canonicalConversationId ?? "" },
      {
        enabled: chatSourceMode === "local" && Boolean(chatId) && Boolean(canonicalConversationId),
        staleTime: 30_000,
        refetchOnMount: true,
      },
    )
  useEffect(() => {
    if (!visibleTranscript?.workerReplyRepairs?.length || !visibleTranscript.messages) return
    const active = agentChatStore.get(visibleTranscript.id)
    if (!active) return
    const saved = persistedMessageCache.read(visibleTranscript.id, visibleTranscript.messages)
    if (hydrateChatFromPersistedMessages(active, saved, visibleTranscript.workerReplyRepairs)) {
      appStore.set(syncMessagesWithStatusAtom, {
        subChatId: visibleTranscript.id,
        messages: active.messages,
        status: active.status,
        updateGlobal: false,
      })
    }
  }, [visibleTranscript])
  // Metadata and transcripts load separately. Do not create an empty runtime
  // Chat while the first transcript request is still pending.
  const isLocalChatLoading =
    chatSourceMode === "local" &&
    (isLocalLoading ||
      (isLocalFetching && !localAgentChat) ||
      (Boolean(canonicalConversationId) &&
        isTranscriptLoading &&
        !agentChatStore.has(canonicalConversationId!)))
  const agentSubChats = useMemo(
    () =>
      agentSubChatMetadata.map((subChat) =>
        subChat.id === visibleTranscript?.id
          ? {
              ...subChat,
              messages: visibleTranscript.messages,
              workerReplyRepairs: visibleTranscript.workerReplyRepairs,
            }
          : subChat,
      ),
    [agentSubChatMetadata, visibleTranscript],
  )
  const tabsToRender = useMemo(
    () => (canonicalConversationId ? [canonicalConversationId] : []),
    [canonicalConversationId],
  )

  // The legacy store remains a transport compatibility layer, but the product
  // exposes exactly one conversation for each sidebar chat.
  useEffect(() => {
    if (!canonicalConversationId) return
    const store = subChatStore.getState()
    if (store.activeSubChatId !== canonicalConversationId) {
      store.setActiveSubChat(canonicalConversationId)
    }
    if (store.openSubChatIds.length !== 1 || store.openSubChatIds[0] !== canonicalConversationId) {
      store.setOpenSubChats([canonicalConversationId])
    }
    if (store.splitPaneIds.length > 0) store.closeSplit()
  }, [canonicalConversationId])

  // Prune chat instances from previous workspace when switching parent chat.
  // Prevents cross-workspace memory accumulation.
  const previousParentChatIdRef = useRef<string | null>(chatId)
  useEffect(() => {
    const previousParentChatId = previousParentChatIdRef.current
    if (previousParentChatId && previousParentChatId !== chatId) {
      for (const subChatId of agentChatStore.keys()) {
        if (agentChatStore.getParentChatId(subChatId) !== previousParentChatId) continue
        if (useStreamingStatusStore.getState().isStreaming(subChatId)) continue
        if ((useMessageQueueStore.getState().queues[subChatId]?.length ?? 0) > 0) continue
        retireSubChat(subChatId)
      }
    }
    previousParentChatIdRef.current = chatId
  }, [chatId])

  // Bound resident chat instances in memory for current workspace.
  // Keep mounted tabs and currently streaming chats; evict everything else.
  useEffect(() => {
    if (chatSourceMode !== "local") return
    if (!activeSubChatId) return
    if (tabsToRender.length === 0) return

    const keep = new Set(tabsToRender)
    keep.add(activeSubChatId)
    for (const subChatId of agentChatStore.keys()) {
      if (agentChatStore.getParentChatId(subChatId) !== chatId) continue
      if (keep.has(subChatId)) continue
      if (useStreamingStatusStore.getState().isStreaming(subChatId)) continue
      if ((useMessageQueueStore.getState().queues[subChatId]?.length ?? 0) > 0) continue

      retireSubChat(subChatId)
    }
  }, [activeSubChatId, chatId, chatSourceMode, tabsToRender])

  // Get PR status when PR exists (for checking if it's open/merged/closed)
  const hasPrNumber = !!agentChat?.prNumber
  const { data: prStatusData, isLoading: isPrStatusLoading } = trpc.chats.getPrStatus.useQuery(
    { chatId },
    {
      enabled: hasPrNumber,
      refetchInterval: 30000, // Poll every 30 seconds
    },
  )
  const prState = prStatusData?.pr?.state as "open" | "draft" | "merged" | "closed" | undefined
  const prMergeable = prStatusData?.pr?.mergeable
  const hasMergeConflicts = prMergeable === "CONFLICTING"
  // PR is open if state is explicitly "open" or "draft"
  // When PR status is still loading, assume open to avoid showing wrong button
  const isPrOpen = hasPrNumber && (isPrStatusLoading || prState === "open" || prState === "draft")

  // Merge PR mutation
  const trpcUtils = trpc.useUtils()

  // Direct PR creation mutation (push branch and open GitHub)
  const createPrMutation = trpc.changes.createPR.useMutation({
    onSuccess: () => {
      toast.success("Opening GitHub to create PR...", { position: "top-center" })
      refetchGitStatus()
    },
    onError: (error) => {
      toast.error(error.message || "Failed to create PR", { position: "top-center" })
    },
  })

  // Sync from main mutation (for resolving merge conflicts)
  const mergeFromDefaultMutation = trpc.changes.mergeFromDefault.useMutation({
    onSuccess: () => {
      toast.success("Branch synced with main. You can now merge the PR.", {
        position: "top-center",
      })
      // Invalidate PR status to refresh mergeability
      trpcUtils.chats.getPrStatus.invalidate({ chatId })
    },
    onError: (error) => {
      toast.error(error.message || "Failed to sync with main", { position: "top-center" })
    },
  })

  const mergePrMutation = trpc.chats.mergePr.useMutation({
    onSuccess: () => {
      toast.success("PR merged successfully!", { position: "top-center" })
      // Invalidate PR status to update button state
      trpcUtils.chats.getPrStatus.invalidate({ chatId })
    },
    onError: (error) => {
      const errorMsg = error.message || "Failed to merge PR"

      // Check if it's a merge conflict error
      if (errorMsg.includes("MERGE_CONFLICT")) {
        toast.error("PR has merge conflicts. Sync with main to resolve.", {
          position: "top-center",
          duration: 8000,
          action: worktreePath
            ? {
                label: "Sync with Main",
                onClick: () => {
                  mergeFromDefaultMutation.mutate({ worktreePath, useRebase: false })
                },
              }
            : undefined,
        })
      } else {
        toast.error(errorMsg, { position: "top-center" })
      }
    },
  })

  const handleMergePr = useCallback(() => {
    mergePrMutation.mutate({ chatId, method: "squash" })
  }, [chatId, mergePrMutation])

  // Restore archived workspace mutation
  const restoreWorkspaceMutation = trpc.chats.restore.useMutation({
    onError: (error) => toast.error(error.message || "Failed to restore chat"),
    onSuccess: (restoredChat) => {
      if (restoredChat) {
        // Update the main chat list cache
        trpcUtils.chats.list.setData({}, (oldData) => {
          return upsertChatInSidebarOrder(oldData, restoredChat)
        })
      }
      // Invalidate both lists to refresh
      trpcUtils.chats.list.invalidate()
      trpcUtils.chats.listArchived.invalidate()
      trpcUtils.chats.archiveSummary.invalidate()
      // Invalidate this chat's data to update isArchived state
      utils.agents.getAgentChat.invalidate({ chatId })
    },
  })

  const handleRestoreWorkspace = useCallback(() => {
    restoreWorkspaceMutation.mutate({ id: chatId })
  }, [chatId, restoreWorkspaceMutation])

  // Check if this workspace is archived
  const isArchived = !!agentChat?.archivedAt

  // Get user usage data for credit checks
  const { data: usageData } = api.usage.getUserUsage.useQuery()

  // Desktop: use worktreePath instead of sandbox
  const worktreePath = agentChat?.worktreePath as string | null
  const activeTargetWorktreePathAtom = useMemo(
    () => selectedTargetWorktreePathAtomFamily(activeSubChatId ?? ""),
    [activeSubChatId],
  )
  const activeTargetWorktreePath = useAtomValue(activeTargetWorktreePathAtom)
  // Desktop: original project path for MCP config lookup
  const originalProjectPath = (agentChat as any)?.project?.path as string | undefined
  const localFolderPath = resolveLocalFolder(
    activeTargetWorktreePath,
    worktreePath,
    originalProjectPath,
  )

  // Terminal scope key: shared by project path (local mode) or isolated per workspace (worktree)
  const terminalScopeKey = useMemo(() => {
    return getTerminalScopeKey({
      branch: (agentChat as any)?.branch ?? null,
      worktreePath: worktreePath,
      id: chatId,
    })
  }, [(agentChat as any)?.branch, worktreePath, chatId])
  // Fallback for web: use sandbox_id
  const sandboxId = agentChat?.sandbox_id
  const sandboxUrl = sandboxId ? `https://3003-${sandboxId}.e2b.app` : null
  const globalRuntimePath = (agentChat as any)?.globalRuntimePath as string | undefined
  // A project chat can start in its project folder before it has a dedicated checkout.
  const localRuntimePath = worktreePath || globalRuntimePath || originalProjectPath
  const chatWorkingDir = activeTargetWorktreePath || localRuntimePath || sandboxUrl

  // Plugin MCP approval - disabled for now since official marketplace plugins
  // are trusted by default. Will re-enable when third-party plugin support is added.

  // Extract port, repository, and quick setup flag from meta
  const meta = agentChat?.meta as {
    sandboxConfig?: { port?: number }
    repository?: string
    branch?: string | null
    isQuickSetup?: boolean
  } | null
  const repository = meta?.repository

  // Remote info for Details sidebar (when worktreePath is null but sandboxId exists)
  const remoteInfo = useMemo(() => {
    if (worktreePath || !sandboxId) return null
    return {
      repository: meta?.repository,
      branch: meta?.branch,
      sandboxId,
    }
  }, [worktreePath, sandboxId, meta?.repository, meta?.branch])

  // Track if we've already triggered sandbox setup for this chat
  // Check if this is a quick setup (no preview available)
  const isQuickSetup = meta?.isQuickSetup || !meta?.sandboxConfig?.port
  const previewPort = meta?.sandboxConfig?.port ?? 3000

  // Check if preview can be opened (sandbox with port exists and not quick setup)
  const canOpenPreview = !!(sandboxId && !isQuickSetup && meta?.sandboxConfig?.port)

  // Check if diff button can be shown (stats available)
  // This shows the Changes button with stats in header
  const canShowDiffButton = !!worktreePath || !!sandboxId

  // Check if diff sidebar can be opened (actual diff content available)
  // Desktop remote chats (sandboxId without worktree) cannot open diff sidebar - only stats in header
  const canOpenDiff = !!worktreePath || (!!sandboxId && !isDesktopApp())

  // Create list of subchats with changed files for filtering
  // Only include subchats that have uncommitted changes, sorted by most recent first
  const subChatsWithFiles = useMemo(() => {
    const result: Array<{
      id: string
      name: string
      filePaths: string[]
      fileCount: number
      updatedAt: string
    }> = []

    // Only include subchats that have files (uncommitted changes)
    for (const subChat of allSubChats) {
      const files = subChatFiles.get(subChat.id) || []
      if (files.length > 0) {
        result.push({
          id: subChat.id,
          name: subChat.name || "New Chat",
          filePaths: files.map((f) => f.filePath),
          fileCount: files.length,
          updatedAt: subChat.updated_at || subChat.created_at || "",
        })
      }
    }

    // Sort by most recent first
    result.sort((a, b) => {
      if (!a.updatedAt && !b.updatedAt) return 0
      if (!a.updatedAt) return 1
      if (!b.updatedAt) return -1
      return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
    })

    return result
  }, [allSubChats, subChatFiles])

  // Close preview sidebar if preview becomes unavailable
  useEffect(() => {
    if (!canOpenPreview && isPreviewSidebarOpen) {
      setIsPreviewSidebarOpen(false)
    }
  }, [canOpenPreview, isPreviewSidebarOpen, setIsPreviewSidebarOpen])

  // Note: We no longer forcibly close diff sidebar when canOpenDiff is false.
  // The sidebar render is guarded by canOpenDiff, so it naturally hides.
  // Per-chat state (diffSidebarOpenAtomFamily) preserves each chat's preference.

  // Fetch diff stats - extracted as callback for reuse in onFinish
  const fetchDiffStatsDebounceRef = useRef<NodeJS.Timeout | null>(null)
  const isFetchingDiffRef = useRef(false)
  // Whether the in-flight fetch asked for file contents, and whether a caller
  // was dropped because it needed contents that fetch will not deliver.
  const inFlightIncludesContentsRef = useRef(false)
  const pendingContentsFetchRef = useRef(false)
  // Latest fetchDiffStats, so the contents retry does not have to recurse
  // through the callback identity it is defined in.
  const fetchDiffStatsSelfRef = useRef<() => Promise<void>>(async () => {})

  // Read through refs so toggling the sidebar does not change fetchDiffStats'
  // identity (which would retrigger every effect that depends on it).
  const isDiffSidebarOpenRef = useRef(isDiffSidebarOpen)
  isDiffSidebarOpenRef.current = isDiffSidebarOpen

  // Same reasoning for the chat object: only its remote stats are read here.
  const agentChatRef = useRef(agentChat)
  agentChatRef.current = agentChat

  // A different chat or worktree means nothing in the diff cache was applied
  // from the diff we are about to fetch.
  useEffect(() => {
    appliedDiffRef.current = null
  }, [chatId, worktreePath])

  const fetchDiffStats = useCallback(async () => {
    console.log("[fetchDiffStats] Called with:", {
      worktreePath,
      sandboxId,
      chatId,
      isDesktop: isDesktopApp(),
    })

    // Desktop uses worktreePath, web uses sandboxId
    // Don't reset stats if worktreePath is temporarily undefined - just skip the fetch
    // This prevents the button from becoming disabled when component re-renders
    if (!worktreePath && !sandboxId) {
      console.log("[fetchDiffStats] Skipping - no worktreePath or sandboxId")
      return
    }

    // Prevent duplicate parallel fetches
    if (isFetchingDiffRef.current) {
      console.log("[fetchDiffStats] Skipping - already fetching")
      // Opening the sidebar while a contents-free fetch is in flight used to be
      // dropped outright, leaving the diff view with parsed files but no bodies.
      // Remember the stronger requirement and satisfy it once, after this fetch.
      if (isDiffSidebarOpenRef.current && !inFlightIncludesContentsRef.current) {
        pendingContentsFetchRef.current = true
      }
      return
    }
    isFetchingDiffRef.current = true
    inFlightIncludesContentsRef.current = isDiffSidebarOpenRef.current
    console.log("[fetchDiffStats] Starting fetch...")

    try {
      // Desktop: use new getParsedDiff endpoint (all-in-one: parsing + file contents)
      if (worktreePath && chatId) {
        // File contents are only rendered by the diff sidebar. Fetching them
        // while it is closed reads up to 20 files and ships them over IPC every
        // couple of seconds for a header badge that needs four integers.
        const includeContents = isDiffSidebarOpenRef.current

        // Tell the main process what we already hold, but only when it also
        // covers this caller's contents requirement - otherwise it would answer
        // "unchanged" for a diff whose bodies we are missing.
        const applied = appliedDiffRef.current
        const knownDiffHash =
          applied && (applied.hasContents || !includeContents) ? applied.hash : undefined

        const result = await trpcClient.chats.getParsedDiff.query({
          chatId,
          includeContents,
          knownDiffHash,
        })

        // Unchanged: no files were read and no bodies were serialized.
        if (result.unchanged) return

        // Same guard for responses that predate the known-hash round trip (a
        // concurrent caller may have applied this diff while we were waiting).
        if (
          appliedDiffRef.current &&
          appliedDiffRef.current.hash === result.diffHash &&
          (appliedDiffRef.current.hasContents || !includeContents)
        ) {
          return
        }
        // The sidebar may have closed while a contents-enabled request was in
        // flight. Do not repopulate the large body cache after close; reopening
        // will request contents again through the queued/open effect path.
        const responseIncludesContents = includeContents && isDiffSidebarOpenRef.current
        appliedDiffRef.current = {
          hash: result.diffHash,
          hasContents: responseIncludesContents,
        }

        if (result.files.length > 0) {
          // Store parsed files directly (already parsed on server)
          setParsedFileDiffs(result.files)

          // Store prefetched file contents. When the sidebar is closed this
          // clears them, so a changed diff can never surface stale contents; the
          // sidebar-open effect refetches with contents before they are read.
          setPrefetchedFileContents(responseIncludesContents ? result.fileContents : {})

          // Set diff content to null since we have parsed files
          // (AgentDiffView will use parsedFileDiffs when available)
          setDiffContent(null)

          setDiffStats({
            fileCount: result.files.length,
            additions: result.totalAdditions,
            deletions: result.totalDeletions,
            isLoading: false,
            hasChanges: result.files.length > 0,
          })
        } else {
          setDiffStats({
            fileCount: 0,
            additions: 0,
            deletions: 0,
            isLoading: false,
            hasChanges: false,
          })
          // Use empty array instead of null to signal "no changes" vs "still loading"
          setParsedFileDiffs([])
          setPrefetchedFileContents({})
          setDiffContent(null)
        }
        return
      }

      // Desktop without chat (viewing main repo directly)
      if (worktreePath && !chatId) {
        // TODO: Need to add endpoint that accepts worktreePath directly
        return
      }

      // Remote sandbox: use stats from chat data (desktop) or fetch diff (web)
      if (sandboxId) {
        console.log("[fetchDiffStats] Sandbox mode - sandboxId:", sandboxId)

        // Desktop app: use stats already provided in chat data
        // The diff sidebar won't work for remote chats (no worktree), but stats will show
        if (isDesktopApp()) {
          const remoteStats = (agentChatRef.current as any)?.remoteStats
          console.log("[fetchDiffStats] Desktop remote chat - using remoteStats:", remoteStats)

          if (remoteStats) {
            setDiffStats({
              fileCount: remoteStats.fileCount,
              additions: remoteStats.additions,
              deletions: remoteStats.deletions,
              isLoading: false,
              hasChanges: remoteStats.fileCount > 0,
            })
          } else {
            setDiffStats({
              fileCount: 0,
              additions: 0,
              deletions: 0,
              isLoading: false,
              hasChanges: false,
            })
          }
          // No parsed files for remote chats - diff view not available
          setParsedFileDiffs([])
          setPrefetchedFileContents({})
          setDiffContent(null)
          return
        }

        // Web: use relative fetch to get actual diff
        let rawDiff: string | null = null
        const response = await fetch(`/api/agents/sandbox/${sandboxId}/diff`)
        if (!response.ok) {
          setDiffStats((prev: DiffStats) => ({ ...prev, isLoading: false }))
          return
        }
        const data = await response.json()
        rawDiff = data.diff || null

        // Store raw diff for AgentDiffView
        console.log("[fetchDiffStats] Setting diff content, length:", rawDiff?.length ?? 0)
        setDiffContent(rawDiff)

        if (rawDiff && rawDiff.trim()) {
          // Parse diff to get file list and stats (client-side for web)
          console.log("[fetchDiffStats] Parsing diff...")
          const parsedFiles = splitUnifiedDiffByFile(rawDiff)
          console.log("[fetchDiffStats] Parsed files:", parsedFiles.length, "files")
          setParsedFileDiffs(parsedFiles)

          let additions = 0
          let deletions = 0
          for (const file of parsedFiles) {
            additions += file.additions
            deletions += file.deletions
          }

          console.log("[fetchDiffStats] Setting stats:", {
            fileCount: parsedFiles.length,
            additions,
            deletions,
          })
          setDiffStats({
            fileCount: parsedFiles.length,
            additions,
            deletions,
            isLoading: false,
            hasChanges: parsedFiles.length > 0,
          })
        } else {
          console.log("[fetchDiffStats] No diff content, setting empty stats")
          setDiffStats({
            fileCount: 0,
            additions: 0,
            deletions: 0,
            isLoading: false,
            hasChanges: false,
          })
          // Use empty array instead of null to signal "no changes" vs "still loading"
          setParsedFileDiffs([])
          setPrefetchedFileContents({})
        }
      }
    } catch (error) {
      console.error("[fetchDiffStats] Error:", error)
      setDiffStats((prev: DiffStats) => ({ ...prev, isLoading: false }))
    } finally {
      console.log("[fetchDiffStats] Done")
      isFetchingDiffRef.current = false
      inFlightIncludesContentsRef.current = false

      // Exactly one queued retry for a dropped contents-enabled caller. It runs
      // off this stack, and any further requirement raised while it runs simply
      // re-arms the same single flag, so this cannot recurse without bound.
      if (pendingContentsFetchRef.current) {
        pendingContentsFetchRef.current = false
        setTimeout(() => {
          void fetchDiffStatsSelfRef.current()
        }, 0)
      }
    }
    // Note: activeSubChatId omitted - the diff is the same for the whole chat.
    // agentChat is read through a ref: only `remoteStats` is used, and rebuilding
    // this callback whenever chat metadata changes identity re-triggers every
    // effect that depends on it (each of which runs a git diff).
  }, [worktreePath, sandboxId, chatId])

  fetchDiffStatsSelfRef.current = fetchDiffStats

  // Remote (sandbox) chats read their stats out of the chat payload, which the
  // callback now reaches through a ref. Refetch on the numbers themselves so
  // arriving stats still land without depending on the chat object identity.
  const remoteStats = (agentChat as any)?.remoteStats as
    { fileCount?: number; additions?: number; deletions?: number } | undefined
  const remoteStatsKey = remoteStats
    ? `${remoteStats.fileCount ?? 0}:${remoteStats.additions ?? 0}:${remoteStats.deletions ?? 0}`
    : ""
  useEffect(() => {
    if (!sandboxId) return
    void fetchDiffStats()
  }, [remoteStatsKey, sandboxId, fetchDiffStats])

  // Debounced version for calling after stream ends
  const fetchDiffStatsDebounced = useCallback(() => {
    if (fetchDiffStatsDebounceRef.current) {
      clearTimeout(fetchDiffStatsDebounceRef.current)
    }
    fetchDiffStatsDebounceRef.current = setTimeout(() => {
      fetchDiffStats()
    }, 2000) // 2s debounce to avoid spamming if multiple streams end
  }, [fetchDiffStats])

  // Ref to hold the latest fetchDiffStatsDebounced for use in onFinish callbacks
  const fetchDiffStatsRef = useRef(fetchDiffStatsDebounced)
  useEffect(() => {
    fetchDiffStatsRef.current = fetchDiffStatsDebounced
  }, [fetchDiffStatsDebounced])

  // Fetch diff stats on mount and when worktreePath/sandboxId changes
  useEffect(() => {
    fetchDiffStats()
  }, [fetchDiffStats])

  // Refresh diff stats when diff sidebar opens (background refresh - don't block UI)
  // Keep existing data visible while fetching, only update if data changed
  useEffect(() => {
    if (isDiffSidebarOpen) {
      // Fetch in background - existing parsedFileDiffs will be shown immediately
      fetchDiffStats()
    }
  }, [isDiffSidebarOpen, fetchDiffStats])

  // Throttled diff refresh for filesystem events (file edits, git ops)
  // Initialize to Date.now() to prevent double-fetch on mount
  // (the "mount" effect already fetches, throttle should wait)
  const lastDiffFetchTimeRef = useRef<number>(Date.now())
  const DIFF_THROTTLE_MS = 2000 // Max 1 fetch per 2 seconds
  const diffRefreshTimerRef = useRef<NodeJS.Timeout | null>(null)

  const scheduleDiffRefresh = useCallback(() => {
    const now = Date.now()
    const timeSinceLastFetch = now - lastDiffFetchTimeRef.current

    if (timeSinceLastFetch >= DIFF_THROTTLE_MS) {
      lastDiffFetchTimeRef.current = now
      fetchDiffStats()
      return
    }

    const delay = DIFF_THROTTLE_MS - timeSinceLastFetch
    if (diffRefreshTimerRef.current) {
      clearTimeout(diffRefreshTimerRef.current)
    }
    diffRefreshTimerRef.current = setTimeout(() => {
      diffRefreshTimerRef.current = null
      lastDiffFetchTimeRef.current = Date.now()
      fetchDiffStats()
    }, delay)
  }, [fetchDiffStats])

  useEffect(() => {
    return () => {
      if (diffRefreshTimerRef.current) {
        clearTimeout(diffRefreshTimerRef.current)
        diffRefreshTimerRef.current = null
      }
    }
  }, [])

  // Listen for file changes from Claude Write/Edit tools and refresh diff
  useFileChangeListener(worktreePath, { onChange: scheduleDiffRefresh })

  // Subscribe to GitWatcher for real-time file system monitoring (chokidar on main process)
  useGitWatcher(worktreePath, { onChange: scheduleDiffRefresh, debounceMs: 200 })

  // Handle Create PR (Direct) - pushes branch and opens GitHub compare URL
  const handleCreatePrDirect = useCallback(async () => {
    if (!worktreePath) {
      toast.error("No workspace path available", { position: "top-center" })
      return
    }

    setIsCreatingPr(true)
    try {
      await createPrMutation.mutateAsync({ worktreePath })
    } finally {
      setIsCreatingPr(false)
    }
  }, [worktreePath, createPrMutation])

  // Handle Create PR with AI - sends a message to Claude to create the PR
  const setPendingPrMessage = useSetAtom(pendingPrMessageAtom)

  const handleCreatePr = useCallback(async () => {
    if (!chatId) {
      toast.error("Chat ID is required", { position: "top-center" })
      return
    }

    setIsCreatingPr(true)
    try {
      const activeSubChatId = subChatStore.getState().activeSubChatId
      if (!activeSubChatId) {
        toast.error("No active chat available", { position: "top-center" })
        setIsCreatingPr(false)
        return
      }

      // Ensure the target sub-chat is focused before sending
      const store = subChatStore.getState()
      store.addToOpenSubChats(activeSubChatId)
      store.setActiveSubChat(activeSubChatId)

      // Get PR context from backend
      const context = await trpcClient.chats.getPrContext.query({ chatId })
      if (!context) {
        toast.error("Could not get git context", { position: "top-center" })
        setIsCreatingPr(false)
        return
      }

      // Generate message and set it for ChatViewInner to send
      const message = generatePrMessage(context)
      setPendingPrMessage({ message, subChatId: activeSubChatId })
      // Don't reset isCreatingPr here - it will be reset after message is sent
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to prepare PR request", {
        position: "top-center",
      })
      setIsCreatingPr(false)
    }
  }, [chatId, setPendingPrMessage, setIsCreatingPr])

  // Handle Commit to existing PR - sends a message to Claude to commit and push
  // selectedPaths parameter is optional - if provided, only those files will be mentioned
  const [isCommittingToPr, setIsCommittingToPr] = useState(false)
  const handleCommitToPr = useCallback(
    async (_selectedPaths?: string[]) => {
      if (!chatId) {
        toast.error("Chat ID is required", { position: "top-center" })
        return
      }

      try {
        setIsCommittingToPr(true)
        const activeSubChatId = subChatStore.getState().activeSubChatId
        if (!activeSubChatId) {
          toast.error("No active chat available", { position: "top-center" })
          setIsCommittingToPr(false)
          return
        }

        // Ensure the target sub-chat is focused before sending
        const store = subChatStore.getState()
        store.addToOpenSubChats(activeSubChatId)
        store.setActiveSubChat(activeSubChatId)

        const context = await trpcClient.chats.getPrContext.query({ chatId })
        if (!context) {
          toast.error("Could not get git context", { position: "top-center" })
          return
        }

        const message = generateCommitToPrMessage(context)
        setPendingPrMessage({ message, subChatId: activeSubChatId })
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Failed to prepare commit request", {
          position: "top-center",
        })
      } finally {
        setIsCommittingToPr(false)
      }
    },
    [chatId, setPendingPrMessage, setIsCommittingToPr],
  )

  // Handle Review - sends a message to Claude to review the diff
  const setPendingReviewMessage = useSetAtom(pendingReviewMessageAtom)

  const handleReview = useCallback(async () => {
    if (!chatId) {
      toast.error("Chat ID is required", { position: "top-center" })
      return
    }

    setIsReviewing(true)
    try {
      // Get PR context from backend
      const context = await trpcClient.chats.getPrContext.query({ chatId })
      if (!context) {
        toast.error("Could not get git context", { position: "top-center" })
        return
      }

      // Set filter to show only files from the active subchat
      if (activeSubChatId) {
        setFilteredSubChatId(activeSubChatId)
      }

      // Generate review message and set it for ChatViewInner to send
      const message = generateReviewMessage(context)
      if (activeSubChatId) {
        setPendingReviewMessage({ message, subChatId: activeSubChatId })
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Failed to start review", {
        position: "top-center",
      })
    } finally {
      setIsReviewing(false)
    }
  }, [chatId, activeSubChatId, setPendingReviewMessage, setFilteredSubChatId])

  // Handle Fix Conflicts - sends a message to Claude to sync with main and fix merge conflicts
  const setPendingConflictResolutionMessage = useSetAtom(pendingConflictResolutionMessageAtom)

  const handleFixConflicts = useCallback(() => {
    const message = `This PR has merge conflicts with the main branch. Please:

1. First, fetch and merge the latest changes from main branch using git commands
2. If there are any merge conflicts, resolve them carefully by keeping the correct code from both branches
3. After resolving conflicts, commit the merge
4. Push the changes to update the PR

Make sure to preserve all functionality from both branches when resolving conflicts.`

    if (activeSubChatId) {
      setPendingConflictResolutionMessage({ message, subChatId: activeSubChatId })
    }
  }, [activeSubChatId, setPendingConflictResolutionMessage])

  // Fetch branch data for diff sidebar header
  const { data: branchData } = trpc.changes.getBranches.useQuery(
    { worktreePath: worktreePath || "" },
    { enabled: !!worktreePath },
  )

  // Fetch git status for sync counts (pushCount, pullCount, hasUpstream)
  const {
    data: gitStatus,
    refetch: refetchGitStatus,
    isLoading: isGitStatusLoading,
  } = trpc.changes.getStatus.useQuery(
    { worktreePath: worktreePath || "" },
    { enabled: !!worktreePath && (isDiffSidebarOpen || isDetailsSidebarOpen), staleTime: 30000 },
  )

  const handleCommitChangesRefresh = useCallback(() => {
    refetchGitStatus()
    scheduleDiffRefresh()
  }, [refetchGitStatus, scheduleDiffRefresh])

  const { commit: commitChanges, isPending: isCommittingChanges } = useCommitActions({
    worktreePath,
    chatId,
    onRefresh: handleCommitChangesRefresh,
  })

  const { push: pushBranch, isPending: isPushing } = usePushAction({
    worktreePath,
    hasUpstream: gitStatus?.hasUpstream ?? true,
    onSuccess: handleCommitChangesRefresh,
  })

  const handleCommitChanges = useCallback(
    (selectedPaths: string[]) => {
      commitChanges({ filePaths: selectedPaths })
    },
    [commitChanges],
  )

  const handleCommitAndPush = useCallback(
    async (selectedPaths: string[]) => {
      const didCommit = await commitChanges({ filePaths: selectedPaths })
      if (didCommit) {
        pushBranch()
      }
    },
    [commitChanges, pushBranch],
  )

  const isCommittingCombined = isCommittingChanges || isPushing

  // Refetch git status and diff stats when window gains focus
  useEffect(() => {
    if (!worktreePath || !isDiffSidebarOpen) return

    const handleWindowFocus = () => {
      // Refetch git status
      refetchGitStatus()
      // Refetch diff stats to get latest changes
      fetchDiffStats()
    }

    window.addEventListener("focus", handleWindowFocus)
    return () => window.removeEventListener("focus", handleWindowFocus)
  }, [worktreePath, isDiffSidebarOpen, refetchGitStatus, fetchDiffStats])

  // Sync parsedFileDiffs with git status - clear diff data when all files are committed
  // This fixes the issue where diff sidebar shows stale files after external git commit
  useEffect(() => {
    if (!gitStatus || isGitStatusLoading) return

    // Check if git status shows no uncommitted changes
    const hasUncommittedChanges =
      (gitStatus.staged?.length ?? 0) > 0 ||
      (gitStatus.unstaged?.length ?? 0) > 0 ||
      (gitStatus.untracked?.length ?? 0) > 0

    // If git shows no changes but we still have parsedFileDiffs, clear them
    if (!hasUncommittedChanges && parsedFileDiffs && parsedFileDiffs.length > 0) {
      console.log(
        "[active-chat] Git status empty but parsedFileDiffs has files, refreshing diff data",
      )
      // Cleared out of band, so the next fetch must re-apply even if the diff
      // hash it returns is one we already applied.
      appliedDiffRef.current = null
      setParsedFileDiffs([])
      setPrefetchedFileContents({})
      setDiffContent(null)
      setDiffStats({
        fileCount: 0,
        additions: 0,
        deletions: 0,
        isLoading: false,
        hasChanges: false,
      })
    }
  }, [gitStatus, isGitStatusLoading, parsedFileDiffs])

  // Stable callbacks for DiffSidebarHeader to prevent re-renders
  const handleRefreshGitStatus = useCallback(() => {
    refetchGitStatus()
    scheduleDiffRefresh()
  }, [refetchGitStatus, scheduleDiffRefresh])

  const handleExpandAll = useCallback(() => {
    diffViewRef.current?.expandAll()
  }, [])

  const handleCollapseAll = useCallback(() => {
    diffViewRef.current?.collapseAll()
  }, [])

  const handleMarkAllViewed = useCallback(() => {
    diffViewRef.current?.markAllViewed()
  }, [])

  const handleMarkAllUnviewed = useCallback(() => {
    diffViewRef.current?.markAllUnviewed()
  }, [])

  // Initialize store when chat data loads
  useEffect(() => {
    if (!agentChat) return

    const store = subChatStore.getState()

    // Only initialize if chatId changed
    if (store.chatId !== chatId) {
      store.setChatId(chatId)
    }

    // Re-get fresh state after setChatId may have loaded from localStorage
    const freshState = subChatStore.getState()

    // Get sub-chats from DB (like Canvas - no isPersistedInDb flag)
    // Build a map of existing local sub-chats to preserve their created_at if DB doesn't have it
    const existingSubChatsMap = new Map(freshState.allSubChats.map((sc) => [sc.id, sc]))

    const dbSubChats: SubChatMeta[] = agentSubChats.map((sc) => {
      const existingLocal = existingSubChatsMap.get(sc.id)
      const createdAt =
        typeof sc.created_at === "string" ? sc.created_at : sc.created_at?.toISOString()
      const updatedAt =
        typeof sc.updated_at === "string" ? sc.updated_at : sc.updated_at?.toISOString()
      return {
        id: sc.id,
        name: sc.name || "New Chat",
        // Prefer DB timestamp, fall back to local timestamp, then current time
        created_at: createdAt ?? existingLocal?.created_at ?? new Date().toISOString(),
        updated_at: updatedAt ?? existingLocal?.updated_at,
        mode: sc.mode ? normalizeChatMode(sc.mode) : (existingLocal?.mode ?? "write"),
      }
    })
    const dbSubChatIds = new Set(dbSubChats.map((sc) => sc.id))

    // Start with DB sub-chats
    const allSubChats: SubChatMeta[] = [...dbSubChats]

    // For each open tab ID that's NOT in DB, add placeholder (like Canvas)
    // This prevents losing tabs during race conditions
    const currentOpenIds = freshState.openSubChatIds
    currentOpenIds.forEach((id) => {
      if (!dbSubChatIds.has(id)) {
        allSubChats.push({
          id,
          name: "New Chat",
          created_at: new Date().toISOString(),
        })
      }
    })

    freshState.setAllSubChats(allSubChats)

    // Initialize atomFamily mode for each sub-chat from database
    // This ensures new chats with mode="plan" use the correct mode
    for (const sc of dbSubChats) {
      if (sc.mode) {
        appStore.set(subChatModeAtomFamily(sc.id), sc.mode)
      }
    }

    // All open tabs are now valid (we created placeholders for non-DB ones)
    const validOpenIds = currentOpenIds

    if (validOpenIds.length === 0 && allSubChats.length > 0) {
      // No valid open tabs, open the first sub-chat
      freshState.addToOpenSubChats(allSubChats[0].id)
      freshState.setActiveSubChat(allSubChats[0].id)
    } else if (validOpenIds.length > 0) {
      // Validate active tab is in open tabs
      const currentActive = freshState.activeSubChatId
      if (!currentActive || !validOpenIds.includes(currentActive)) {
        freshState.setActiveSubChat(validOpenIds[0])
      }
    }
  }, [agentChat, chatId])

  // Auto-detect plan path from ACTIVE sub-chat messages when sub-chat changes
  // This ensures the plan sidebar shows the correct plan for the active sub-chat only
  useEffect(() => {
    if (!agentSubChats || agentSubChats.length === 0 || !activeSubChatIdForPlan) {
      setCurrentPlanPath(null)
      return
    }

    // Find the active sub-chat
    const activeSubChat = agentSubChats.find((sc) => sc.id === activeSubChatIdForPlan)
    if (!activeSubChat) {
      setCurrentPlanPath(null)
      return
    }

    // Find last plan file path from active sub-chat only
    let lastPlanPath: string | null = null
    const messages = (activeSubChat.messages as any[]) || []
    for (const msg of messages) {
      if (msg.role !== "assistant") continue
      const parts = msg.parts || []
      for (const part of parts) {
        if (part.type === "tool-Write" && isPlanFile(part.input?.file_path || "")) {
          lastPlanPath = part.input.file_path
        }
      }
    }

    setCurrentPlanPath(lastPlanPath)
  }, [agentSubChats, activeSubChatIdForPlan, setCurrentPlanPath])

  const inferProviderFromMessages = useCallback(
    (subChatId?: string): AgentProviderId => {
      const selectedDefault = appStore.get(lastSelectedAgentIdAtom)
      const defaultProvider =
        selectedDefault === "antigravity" ||
        selectedDefault === "claude-code" ||
        selectedDefault === "codex" ||
        selectedDefault === "cursor-agent" ||
        selectedDefault === "openrouter" ||
        selectedDefault === "nanogpt" ||
        selectedDefault === "local"
          ? selectedDefault
          : "codex"
      if (!subChatId) return defaultProvider

      const override = subChatProviderOverrides[subChatId]
      if (override) return override

      const subChat = ((agentChat as any)?.subChats || []).find(
        (sc: any) => sc?.id === subChatId,
      ) as { harness?: string | null; model?: string | null; messages?: any } | undefined
      const chatHarness = (agentChat as any)?.harness
      const chatModel = (agentChat as any)?.model

      const persistedHarness = subChat?.harness || chatHarness
      if (
        persistedHarness === "antigravity" ||
        persistedHarness === "codex" ||
        persistedHarness === "claude-code" ||
        persistedHarness === "cursor-agent" ||
        persistedHarness === "openrouter" ||
        persistedHarness === "nanogpt" ||
        persistedHarness === "local"
      ) {
        return persistedHarness
      }

      const persistedModel = subChat?.model || chatModel
      if (typeof persistedModel === "string") {
        const normalizedModel = persistedModel.toLowerCase()
        if (normalizedModel.startsWith("gemini-")) return "antigravity"
        if (normalizedModel.includes("codex") || normalizedModel.startsWith("gpt-")) {
          return "codex"
        }
      }

      const rawMessages = subChat?.messages

      let messages: any[] = []
      if (Array.isArray(rawMessages)) {
        messages = rawMessages
      } else if (typeof rawMessages === "string") {
        try {
          const parsed = JSON.parse(rawMessages)
          messages = Array.isArray(parsed) ? parsed : []
        } catch {
          messages = []
        }
      }

      for (const message of messages) {
        const model = (message as any)?.metadata?.model
        if (typeof model !== "string") continue
        const normalizedModel = model.toLowerCase()
        if (normalizedModel.startsWith("gemini-")) return "antigravity"
        if (normalizedModel.includes("codex") || normalizedModel.startsWith("gpt-")) {
          return "codex"
        }
      }

      return defaultProvider
    },
    [agentChat, subChatProviderOverrides],
  )

  const activeSubChatProvider = useMemo(
    () => inferProviderFromMessages(activeSubChatId || undefined),
    [activeSubChatId, inferProviderFromMessages],
  )

  const { data: codexMcpConfig } = trpc.codex.getAllMcpConfig.useQuery(undefined, {
    enabled: activeSubChatProvider === "codex",
    staleTime: 5 * 60 * 1000,
  })

  const codexMcpSessionData = useMemo(() => {
    if (activeSubChatProvider !== "codex") return null
    if (!codexMcpConfig) return null

    const groups = codexMcpConfig?.groups || []
    if (groups.length === 0) {
      return {
        mcpServers: [],
        mcpTools: [],
      }
    }

    const orderedGroups = [
      ...groups.filter((group) => group.projectPath === null),
      ...groups.filter(
        (group) =>
          group.projectPath !== null &&
          !!originalProjectPath &&
          group.projectPath === originalProjectPath,
      ),
    ]

    const effectiveServers = new Map<string, (typeof groups)[number]["mcpServers"][number]>()
    for (const group of orderedGroups) {
      for (const server of group.mcpServers || []) {
        if (typeof server?.name !== "string" || server.name.length === 0) continue
        effectiveServers.set(server.name, server)
      }
    }

    const mcpServers: Array<{
      name: string
      status: "connected" | "failed" | "pending" | "needs-auth"
      serverInfo?: { name: string; version: string; icons?: Array<{ src: string }> }
      error?: string
    }> = []
    const mcpToolIds = new Set<string>()

    for (const server of effectiveServers.values()) {
      const status =
        server.status === "connected" ||
        server.status === "failed" ||
        server.status === "pending" ||
        server.status === "needs-auth"
          ? server.status
          : "failed"

      mcpServers.push({
        name: server.name,
        status,
        ...(server.serverInfo ? { serverInfo: server.serverInfo } : {}),
        ...(server.error ? { error: server.error } : {}),
      })

      for (const tool of Array.isArray(server.tools) ? server.tools : []) {
        const toolName =
          typeof tool === "string" ? tool : typeof tool?.name === "string" ? tool.name : null
        if (!toolName) continue
        mcpToolIds.add(`mcp__${server.name}__${toolName}`)
      }
    }

    return {
      mcpServers,
      mcpTools: [...mcpToolIds].sort((a, b) => a.localeCompare(b)),
    }
  }, [activeSubChatProvider, codexMcpConfig?.groups, originalProjectPath])

  useEffect(() => {
    if (!acceptsTopLevelShortcuts) return
    if (activeSubChatProvider !== "codex" || !codexMcpSessionData) return

    setSessionInfo((prev) => {
      const nonMcpTools = (prev?.tools || []).filter((tool) => !tool.startsWith("mcp__"))

      return {
        tools: [...nonMcpTools, ...codexMcpSessionData.mcpTools],
        mcpServers: codexMcpSessionData.mcpServers,
        plugins: prev?.plugins || [],
        skills: prev?.skills || [],
      }
    })
  }, [acceptsTopLevelShortcuts, activeSubChatProvider, codexMcpSessionData, setSessionInfo])

  const syncFinishedMessagesToChatCache = useCallback(
    (subChatId: string, chat: Chat<any>) => {
      let latestMessages = (chat as any)?.messages
      if (!Array.isArray(latestMessages)) return
      if (agentChatStore.wasManuallyAborted(subChatId)) {
        const prompt = latestMessages.findLast((message: any) => message.role === "user")
        if (prompt) {
          const marked = markStoppedChatTurns(latestMessages, new Set([prompt.id]), true)
          if (marked !== latestMessages) {
            latestMessages = marked
            chat.messages = latestMessages
          }
        }
      }
      const latestMessagesJson = JSON.stringify(latestMessages)
      const setTranscriptMessages = (messages: string, updatedAt = new Date()) => {
        trpcUtils.chats.getTranscript.setData({ chatId, subChatId }, (current) => ({
          id: current?.id ?? subChatId,
          chatId: current?.chatId ?? chatId,
          messages,
          updatedAt,
          workerReplyRepairs: [],
        }))
      }

      const unansweredUserMessage =
        latestMessages.at(-1)?.role === "user" ? latestMessages.at(-1) : null
      if (latestAssistantUsesDirectRuntime(latestMessages) || unansweredUserMessage) {
        void trpcClient.chats.mergeRuntimeSubChatMessages
          .mutate({
            id: subChatId,
            messages: unansweredUserMessage
              ? JSON.stringify([unansweredUserMessage])
              : latestMessagesJson,
          })
          .then((updated) => {
            if (typeof updated?.messages !== "string") return
            setTranscriptMessages(updated.messages, updated.updatedAt ?? new Date())
          })
          .catch((error: unknown) => {
            console.error("[Runtime chat] Failed to persist normal chat messages:", error)
            void trpcUtils.chats.getTranscript.invalidate({ chatId, subChatId })
          })
      } else {
        setTranscriptMessages(latestMessagesJson)
      }

      // No metadata-cache write: chats.getMetadata does not carry `messages`,
      // and chats.getTranscript above is the cache transcripts are read from.
    },
    [chatId, trpcUtils],
  )

  // If a stream finishes after user already switched to another workspace,
  // eagerly evict this runtime chat once it's idle to avoid permanent retention.
  const pruneIfDetachedAndIdle = useCallback((subChatId: string) => {
    if (!isSubChatReleasable(subChatId)) return
    retireSubChat(subChatId)
  }, [])

  // Create or get Chat instance for a sub-chat
  const getOrCreateChat = useCallback(
    (subChatId: string): Chat<any> | null => {
      // Desktop uses worktreePath, web uses sandboxUrl
      if (!chatWorkingDir || !agentChat) {
        return null
      }

      // Create transport based on chat type (local worktree vs remote sandbox)
      // Reasoning-output setting is read dynamically inside the transport.
      // projectPath: original project path for MCP config lookup (worktreePath is the cwd)
      const projectPath = (agentChat as any)?.project?.path as string | undefined
      const chatSandboxId = (agentChat as any)?.sandboxId || (agentChat as any)?.sandbox_id
      const chatSandboxUrl = chatSandboxId ? `https://3003-${chatSandboxId}.e2b.app` : null
      const isRemoteChat = !!(agentChat as any)?.isRemote || !!chatSandboxId
      const targetWorktreePath = appStore.get(selectedTargetWorktreePathAtomFamily(subChatId))
      const runWorktreePath = targetWorktreePath || localRuntimePath
      const desiredSubChat = agentSubChats.find((sc) => sc.id === subChatId)
      const savedConversation = desiredSubChat as
        | {
            harness?: string
            model?: string | null
            lastRunSelection?: {
              model: string | null
              effort: string | null
              reasoningDisplay: boolean | null
            }
          }
        | undefined
      const savedChat = agentChat as { harness?: string; model?: string | null }
      const savedHarness = savedConversation?.harness || savedChat.harness
      if (savedHarness === "codex" || savedHarness === "claude-code") {
        appStore.set(initializeSubChatModelAtom, {
          subChatId,
          harness: savedHarness,
          model: savedConversation?.model,
          parentHarness: savedChat.harness,
          parentModel: savedChat.model,
          lastRunSelection: savedConversation?.lastRunSelection,
        })
      }
      const rawDesiredMessages = desiredSubChat?.messages
      const readDesiredMessages = () =>
        sanitizePersistedHarnessMessages(
          Array.isArray(rawDesiredMessages)
            ? rawDesiredMessages
            : typeof rawDesiredMessages === "string"
              ? persistedMessageCache.read(subChatId, rawDesiredMessages)
              : [],
        )

      const existing = agentChatStore.get(subChatId)
      if (existing) {
        if (
          existing.status !== "streaming" &&
          existing.status !== "submitted" &&
          persistedHydrationIdentities.get(subChatId) !== rawDesiredMessages
        ) {
          hydrateChatFromPersistedMessages(
            existing,
            readDesiredMessages(),
            desiredSubChat?.workerReplyRepairs,
          )
          persistedHydrationIdentities.set(subChatId, rawDesiredMessages)
        }
        if (isRemoteChat) return existing

        const existingOpencodeTransport = (existing as any)?.transport
        if (
          existingOpencodeTransport instanceof LocalModelChatTransport &&
          existing.status !== "streaming" &&
          existing.status !== "submitted"
        ) {
          existingOpencodeTransport.updateConfig({
            model:
              (desiredSubChat as any)?.model || (agentChat as any)?.model || selectedLocalModelId,
            endpoint: localModelEndpoint,
            cwd: runWorktreePath ?? existingOpencodeTransport.getConfig().cwd,
            projectPath,
          })
        }
        const overrideProvider = subChatProviderOverrides[subChatId]
        if (!(existingOpencodeTransport instanceof OpencodeChatTransport) && !overrideProvider) {
          return existing
        }

        const desiredProvider = inferProviderFromMessages(subChatId)
        if (existingOpencodeTransport instanceof OpencodeChatTransport) {
          if (desiredProvider === "openrouter" || desiredProvider === "nanogpt") {
            const fallbackModel =
              desiredProvider === "openrouter"
                ? "openrouter/tencent/hy3:free"
                : "nanogpt/deepseek-chat"
            const selectedModel = appStore.get(subChatOpencodeModelsAtomFamily(subChatId))[
              desiredProvider
            ]
            existingOpencodeTransport.updateConfig({
              cwd: runWorktreePath ?? undefined,
              projectPath: projectPath ?? undefined,
              provider: desiredProvider,
              model: (desiredSubChat as any)?.model || selectedModel || fallbackModel,
            })
            return existing
          }
        }

        if (!overrideProvider) return existing

        const existingProvider: AgentProviderId =
          (existing as any)?.transport instanceof CursorChatTransport
            ? "cursor-agent"
            : (existing as any)?.transport instanceof LocalModelChatTransport
              ? "local"
              : (existing as any)?.transport instanceof OpencodeChatTransport
                ? (existing as any).transport.getConfig().provider
                : (existing as any)?.transport instanceof ACPChatTransport
                  ? (existing as any).transport.provider
                  : "claude-code"
        if (existingProvider === overrideProvider) return existing

        const existingMessageCount = readDesiredMessages().length

        if (existingMessageCount > 0) return existing
        agentChatStore.delete(subChatId)
      }

      // Find sub-chat data
      const subChat = desiredSubChat
      const messages = readDesiredMessages()

      // Get mode from store metadata (falls back to currentMode)
      const subChatMeta = subChatStore.getState().allSubChats.find((sc) => sc.id === subChatId)
      const subChatMode = subChatMeta?.mode || currentMode

      const chatProvider = inferProviderFromMessages(subChatId)

      console.log("[getOrCreateChat] Transport selection", {
        subChatId: subChatId.slice(-8),
        isRemoteChat,
        chatSandboxId,
        chatSandboxUrl,
        worktreePath: runWorktreePath ? "exists" : "none",
      })

      let transport:
        | IPCChatTransport
        | RemoteChatTransport
        | ACPChatTransport
        | CursorChatTransport
        | OpencodeChatTransport
        | LocalModelChatTransport
        | null = null

      if (isRemoteChat && chatSandboxUrl) {
        // Remote sandbox chat: use HTTP SSE transport
        const subChatName = subChat?.name || "Chat"
        const selectedModelId = appStore.get(subChatModelIdAtomFamily(subChatId))
        const modelString = claudeModelForLaunch(selectedModelId)
        console.log("[getOrCreateChat] Using RemoteChatTransport", {
          sandboxUrl: chatSandboxUrl,
          model: modelString,
        })
        transport = new RemoteChatTransport({
          chatId,
          subChatId,
          subChatName,
          sandboxUrl: chatSandboxUrl,
          mode: subChatMode,
          model: modelString,
        })
      } else if (runWorktreePath) {
        if (chatProvider === "local") {
          const model = (subChat as any)?.model || (agentChat as any)?.model || selectedLocalModelId
          transport = new LocalModelChatTransport({
            chatId,
            subChatId,
            cwd: runWorktreePath,
            projectPath,
            endpoint: localModelEndpoint,
            model,
          })
        } else if (chatProvider === "openrouter" || chatProvider === "nanogpt") {
          const fallbackModel =
            chatProvider === "openrouter" ? "openrouter/tencent/hy3:free" : "nanogpt/deepseek-chat"
          const selectedModel = appStore.get(subChatOpencodeModelsAtomFamily(subChatId))[
            chatProvider
          ]
          transport = new OpencodeChatTransport({
            chatId,
            subChatId,
            cwd: runWorktreePath,
            projectPath,
            provider: chatProvider,
            model: (subChat as any)?.model || selectedModel || fallbackModel,
          })
        } else if (chatProvider === "codex" || chatProvider === "antigravity") {
          console.log("[getOrCreateChat] Using ACPChatTransport", { provider: chatProvider })
          transport = new ACPChatTransport({
            chatId,
            subChatId,
            cwd: runWorktreePath,
            projectPath,
            projectId:
              (agentChat as any)?.project?.id ?? (agentChat as any)?.projectId ?? undefined,
            mode: subChatMode,
            provider: chatProvider,
            model: (subChat as any)?.model ?? (agentChat as any)?.model,
          })
        } else if (chatProvider === "cursor-agent") {
          transport = new CursorChatTransport({
            chatId,
            subChatId,
            cwd: runWorktreePath,
            projectPath,
          })
        } else {
          // Local worktree chat: use IPC transport
          transport = new IPCChatTransport({
            chatId,
            subChatId,
            cwd: runWorktreePath,
            projectPath,
            projectId:
              (agentChat as any)?.project?.id ?? (agentChat as any)?.projectId ?? undefined,
            mode: subChatMode,
          })
        }
      }

      if (!transport) {
        console.error("[getOrCreateChat] No transport available")
        return null
      }

      const newChat = new Chat<any>({
        id: subChatId,
        messages,
        transport,
        onError: (error: Error) => {
          // Sync status to global store on error (allows queue to continue)
          useStreamingStatusStore.getState().setStatus(subChatId, "error")
          syncFinishedMessagesToChatCache(subChatId, newChat)
          const failedSubChatName =
            subChatStore.getState().allSubChats.find((chat) => chat.id === subChatId)?.name ||
            subChat?.name ||
            agentChat?.name ||
            "Agent"
          notifyAgentError(`${failedSubChatName}: ${error.message || "Agent request failed"}`, {
            chatId,
            subChatId,
            parentChatName: agentChat?.name || undefined,
          })
          pruneIfDetachedAndIdle(subChatId)
        },
        // Clear loading when streaming completes (works even if component unmounted)
        onFinish: (event: any) => {
          clearLoading(setLoadingSubChats, subChatId)

          // Sync status to global store for queue processing (even when component unmounted)
          useStreamingStatusStore.getState().setStatus(subChatId, "ready")
          syncFinishedMessagesToChatCache(subChatId, newChat)

          // Skip the completion sound after a manual stop.
          const wasManuallyAborted = agentChatStore.wasManuallyAborted(subChatId)
          agentChatStore.clearManuallyAborted(subChatId)
          if (!wasManuallyAborted && !event?.isAbort && !event?.isError)
            prepareReplyAudio(chatId, subChatId, event?.message ?? newChat.messages.at(-1))
          markResponseUnseen(chatId, subChatId)

          if (appStore.get(selectedAgentChatIdAtom) !== chatId) {
            // Play completion sound only if NOT manually aborted and sound is enabled
            if (!wasManuallyAborted) {
              const isSoundEnabled = appStore.get(soundNotificationsEnabledAtom)
              if (isSoundEnabled) {
                try {
                  const audio = new Audio("./sound.mp3")
                  audio.volume = 1.0
                  audio.play().catch(() => {})
                } catch {
                  // Ignore audio errors
                }
              }
            }
          }

          // Show native notification if not manually aborted
          // (the hook handles focus/preference checks internally)
          if (!wasManuallyAborted) {
            const finishedSubChatName =
              subChatStore.getState().allSubChats.find((chat) => chat.id === subChatId)?.name ||
              subChat?.name ||
              agentChat?.name ||
              "Agent"
            notifyAgentComplete(finishedSubChatName, {
              chatId,
              subChatId,
              parentChatName: agentChat?.name || undefined,
            })
          }

          // Refresh diff stats after agent finishes making changes
          fetchDiffStatsRef.current()
          const queryClient = getQueryClient()
          if (queryClient) {
            void queryClient.invalidateQueries({ queryKey: [["chats", "getFileStats"]] })
            void queryClient.invalidateQueries({ queryKey: [["chats", "listAgentMetadata"]] })
            void queryClient.invalidateQueries({
              queryKey: [["chats", "getPendingPlanApprovals"]],
            })
          }

          pruneIfDetachedAndIdle(subChatId)

          // Note: sidebar timestamp update is handled via optimistic update in handleSend
          // No need to refetch here as it would overwrite the optimistic update with stale data
        },
      })

      agentChatStore.set(subChatId, newChat, chatId)
      persistedHydrationIdentities.set(subChatId, rawDesiredMessages)
      // Store streamId at creation time to prevent resume during active streaming
      // tRPC refetch would update stream_id in DB, but store stays stable
      agentChatStore.setStreamId(subChatId, subChat?.stream_id || null)
      forceUpdate({}) // Trigger re-render to use new chat
      return newChat
    },
    [
      agentChat,
      agentSubChats,
      chatWorkingDir,
      localRuntimePath,
      chatId,
      currentMode,
      inferProviderFromMessages,
      selectedLocalModelId,
      localModelEndpoint,
      subChatProviderOverrides,
      markResponseUnseen,
      notifyAgentComplete,
      notifyAgentError,
      syncFinishedMessagesToChatCache,
      pruneIfDetachedAndIdle,
    ],
  )

  const handleProviderChange = useCallback(
    async (subChatId: string, nextProvider: AgentProviderId) => {
      // Provider switch is only allowed for brand new sub-chats.
      const activeChat = agentChatStore.get(subChatId) as any
      let messageCount = Array.isArray(activeChat?.messages) ? activeChat.messages.length : 0

      if (messageCount === 0) {
        const subChat = agentSubChats.find((sc) => sc.id === subChatId)
        const rawMessages = subChat?.messages
        if (Array.isArray(rawMessages)) {
          messageCount = rawMessages.length
        } else if (typeof rawMessages === "string") {
          try {
            const parsed = JSON.parse(rawMessages)
            messageCount = Array.isArray(parsed) ? parsed.length : 0
          } catch {
            messageCount = 0
          }
        }
      }

      if (activeChat?.status === "streaming" || activeChat?.status === "submitted") return
      if ((agentChat as any)?.hasProviderIntent ?? messageCount > 0) return
      try {
        await trpcClient.chats.setIdleProvider.mutate({ chatId, subChatId, harness: nextProvider })
        await trpcUtils.chats.getMetadata.invalidate({ id: chatId })
        appStore.set(lastSelectedAgentIdAtom, nextProvider)
        setSubChatProviderOverrides((prev) => ({ ...prev, [subChatId]: nextProvider }))
        // Preserve saved context while recreating only the idle provider transport.
        agentChatStore.delete(subChatId)
        forceUpdate({})
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Could not change provider.")
      }
    },
    [agentSubChats, agentChat, chatId, trpcUtils],
  )

  // Handle creating a new sub-chat
  const handleCreateNewSubChat = useCallback(async () => {
    const store = subChatStore.getState()
    const sourceSubChatId = activeSubChatId || ""
    // New sub-chats use the user's default mode preference
    const newSubChatMode = defaultAgentMode
    const newSubChatProvider = inferProviderFromMessages(activeSubChatId || undefined)
    const inheritedGeminiModel =
      newSubChatProvider === "antigravity"
        ? (appStore.get(antigravityModelSelectionsAtom)[sourceSubChatId] ??
          agentSubChats.find((item) => item.id === sourceSubChatId)?.model ??
          (agentChat as any)?.model)
        : undefined

    // Check if this is a remote sandbox chat
    const isRemoteChat = !!(agentChat as any)?.isRemote

    let newId: string

    if (isRemoteChat) {
      // Sandbox mode: lazy creation (web app pattern)
      // Sub-chat will be persisted on first message via RemoteChatTransport UPSERT
      newId = crypto.randomUUID()
    } else {
      // Local mode: create sub-chat in DB first to get the real ID
      const newSubChat = await trpcClient.chats.createSubChat.mutate({
        chatId,
        name: "New Chat",
        mode: newSubChatMode,
      })
      newId = newSubChat.id
      utils.agents.getAgentChat.invalidate({ chatId })

      // Optimistic update: add new sub-chat to React Query cache immediately
      // This is CRITICAL for workspace isolation - without this, the new sub-chat
      // won't be in validSubChatIds and will be filtered out by tabsToRender
      utils.agents.getAgentChat.setData({ chatId }, (old: any) => {
        if (!old) return old
        if (old.subChats?.some((sc: any) => sc.id === newId)) return old
        // Seed from the row the server just returned, minus the transcript, so
        // the optimistic entry matches the metadata query's column shape.
        const { messages: _messages, ...subChatMetadata } = newSubChat as any
        return { ...old, subChats: [...(old.subChats || []), subChatMetadata] }
      })
    }

    // Track this subchat as just created for typewriter effect
    setJustCreatedIds((prev) => new Set([...prev, newId]))
    setSubChatProviderOverrides((prev) => ({
      ...prev,
      [newId]: newSubChatProvider,
    }))

    // Add to allSubChats with placeholder name
    store.addToAllSubChats({
      id: newId,
      name: "New Chat",
      created_at: new Date().toISOString(),
      mode: newSubChatMode,
    })

    // Set the mode atomFamily for the new sub-chat (so currentMode reads correct value)
    appStore.set(subChatModeAtomFamily(newId), newSubChatMode)
    if (inheritedGeminiModel) {
      appStore.set(antigravityModelSelectionsAtom, (models) => ({
        ...models,
        [newId]: inheritedGeminiModel,
      }))
    }
    // Inherit model preferences from source sub-chat for deterministic behavior.
    appStore.set(
      subChatModelIdAtomFamily(newId),
      appStore.get(subChatModelIdAtomFamily(sourceSubChatId)),
    )
    appStore.set(
      subChatClaudeEffortAtomFamily(newId),
      appStore.get(subChatClaudeEffortAtomFamily(sourceSubChatId)),
    )
    appStore.set(
      subChatReasoningEnabledAtomFamily(newId),
      appStore.get(subChatReasoningEnabledAtomFamily(sourceSubChatId)),
    )
    appStore.set(
      subChatCodexModelIdAtomFamily(newId),
      appStore.get(subChatCodexModelIdAtomFamily(sourceSubChatId)),
    )
    appStore.set(
      subChatCodexReasoningAtomFamily(newId),
      appStore.get(subChatCodexReasoningAtomFamily(sourceSubChatId)),
    )
    appStore.set(
      subChatCursorModelIdAtomFamily(newId),
      appStore.get(subChatCursorModelIdAtomFamily(sourceSubChatId)),
    )
    appStore.set(
      subChatOpencodeModelsAtomFamily(newId),
      appStore.get(subChatOpencodeModelsAtomFamily(sourceSubChatId)),
    )

    // Add to open tabs and set as active
    store.addToOpenSubChats(newId)
    store.setActiveSubChat(newId)

    // Create empty Chat instance for the new sub-chat
    const projectPath = (agentChat as any)?.project?.path as string | undefined
    const newSubChatSandboxId = (agentChat as any)?.sandboxId || (agentChat as any)?.sandbox_id
    const newSubChatSandboxUrl = newSubChatSandboxId
      ? `https://3003-${newSubChatSandboxId}.e2b.app`
      : null
    const isNewSubChatRemote = !!(agentChat as any)?.isRemote || !!newSubChatSandboxId

    console.log("[createNewSubChat] Transport selection", {
      newId: newId.slice(-8),
      isNewSubChatRemote,
      newSubChatSandboxId,
      newSubChatSandboxUrl,
    })

    const chatProvider = newSubChatProvider
    let newSubChatTransport:
      | IPCChatTransport
      | RemoteChatTransport
      | ACPChatTransport
      | CursorChatTransport
      | OpencodeChatTransport
      | LocalModelChatTransport
      | null = null

    if (isNewSubChatRemote && newSubChatSandboxUrl) {
      // Remote sandbox chat: use HTTP SSE transport
      const selectedModelId = appStore.get(subChatModelIdAtomFamily(newId))
      const modelString = claudeModelForLaunch(selectedModelId)
      console.log("[createNewSubChat] Using RemoteChatTransport", { model: modelString })
      newSubChatTransport = new RemoteChatTransport({
        chatId,
        subChatId: newId,
        subChatName: "New Chat",
        sandboxUrl: newSubChatSandboxUrl,
        mode: subChatMode,
        model: modelString,
      })
    } else if (chatWorkingDir) {
      if (chatProvider === "local") {
        const model = appStore.get(selectedLocalModelIdAtom)
        newSubChatTransport = new LocalModelChatTransport({
          chatId,
          subChatId: newId,
          cwd: chatWorkingDir,
          projectPath,
          endpoint: appStore.get(localModelEndpointAtom),
          model,
        })
      } else if (chatProvider === "openrouter" || chatProvider === "nanogpt") {
        const fallbackModel =
          chatProvider === "openrouter" ? "openrouter/tencent/hy3:free" : "nanogpt/deepseek-chat"
        const selectedModel = appStore.get(subChatOpencodeModelsAtomFamily(newId))[chatProvider]
        newSubChatTransport = new OpencodeChatTransport({
          chatId,
          subChatId: newId,
          cwd: chatWorkingDir,
          projectPath,
          provider: chatProvider,
          model: selectedModel || fallbackModel,
        })
      } else if (chatProvider === "codex" || chatProvider === "antigravity") {
        console.log("[createNewSubChat] Using ACPChatTransport", { provider: chatProvider })
        newSubChatTransport = new ACPChatTransport({
          chatId,
          subChatId: newId,
          cwd: chatWorkingDir,
          projectPath,
          projectId: (agentChat as any)?.project?.id ?? (agentChat as any)?.projectId ?? undefined,
          mode: newSubChatMode,
          provider: chatProvider,
          model: inheritedGeminiModel,
        })
      } else if (chatProvider === "cursor-agent") {
        newSubChatTransport = new CursorChatTransport({
          chatId,
          subChatId: newId,
          cwd: chatWorkingDir,
          projectPath,
        })
      } else {
        // Local worktree chat: use IPC transport
        newSubChatTransport = new IPCChatTransport({
          chatId,
          subChatId: newId,
          cwd: chatWorkingDir,
          projectPath,
          projectId: (agentChat as any)?.project?.id ?? (agentChat as any)?.projectId ?? undefined,
          mode: newSubChatMode,
        })
      }
    }

    if (newSubChatTransport) {
      const transport = newSubChatTransport

      const newChat = new Chat<any>({
        id: newId,
        messages: [],
        transport,
        onError: (error: Error) => {
          // Sync status to global store on error (allows queue to continue)
          useStreamingStatusStore.getState().setStatus(newId, "ready")
          syncFinishedMessagesToChatCache(newId, newChat)
          const failedSubChatName =
            subChatStore.getState().allSubChats.find((chat) => chat.id === newId)?.name ||
            "New Chat"
          notifyAgentError(`${failedSubChatName}: ${error.message || "Agent request failed"}`, {
            chatId,
            subChatId: newId,
            parentChatName: agentChat?.name || undefined,
          })
          pruneIfDetachedAndIdle(newId)
        },
        // Clear loading when streaming completes
        onFinish: (event: any) => {
          clearLoading(setLoadingSubChats, newId)

          // Sync status to global store for queue processing (even when component unmounted)
          useStreamingStatusStore.getState().setStatus(newId, "ready")
          syncFinishedMessagesToChatCache(newId, newChat)

          // Skip the completion sound after a manual stop.
          const wasManuallyAborted = agentChatStore.wasManuallyAborted(newId)
          agentChatStore.clearManuallyAborted(newId)
          if (!wasManuallyAborted && !event?.isAbort && !event?.isError)
            prepareReplyAudio(chatId, newId, event?.message ?? newChat.messages.at(-1))

          markResponseUnseen(chatId, newId)

          if (appStore.get(selectedAgentChatIdAtom) !== chatId) {
            // Play completion sound only if NOT manually aborted and sound is enabled
            if (!wasManuallyAborted) {
              const isSoundEnabled = appStore.get(soundNotificationsEnabledAtom)
              if (isSoundEnabled) {
                try {
                  const audio = new Audio("./sound.mp3")
                  audio.volume = 1.0
                  audio.play().catch(() => {})
                } catch {
                  // Ignore audio errors
                }
              }
            }
          }

          // Show native notification if not manually aborted
          // (the hook handles focus/preference checks internally)
          if (!wasManuallyAborted) {
            const finishedSubChatName =
              subChatStore.getState().allSubChats.find((chat) => chat.id === newId)?.name ||
              "New Chat"
            notifyAgentComplete(finishedSubChatName, {
              chatId,
              subChatId: newId,
              parentChatName: agentChat?.name || undefined,
            })
          }

          // Refresh diff stats after agent finishes making changes
          fetchDiffStatsRef.current()
          void getQueryClient()?.invalidateQueries({ queryKey: [["chats", "listAgentMetadata"]] })

          pruneIfDetachedAndIdle(newId)

          // Note: sidebar timestamp update is handled via optimistic update in handleSend
          // No need to refetch here as it would overwrite the optimistic update with stale data
        },
      })
      agentChatStore.set(newId, newChat, chatId)
      agentChatStore.setStreamId(newId, null) // New chat has no active stream
      forceUpdate({}) // Trigger re-render
    }
  }, [
    chatWorkingDir,
    chatId,
    defaultAgentMode,
    activeSubChatId,
    inferProviderFromMessages,
    utils,
    markResponseUnseen,
    notifyAgentComplete,
    notifyAgentError,
    syncFinishedMessagesToChatCache,
    pruneIfDetachedAndIdle,
    agentChat?.name,
  ])

  // NOTE: Desktop notifications for pending questions are now triggered directly
  // in ipc-chat-transport.ts when the ask-user-question chunk arrives.
  // This prevents duplicate notifications from multiple ChatView instances.

  // Keyboard shortcut: Navigate between sub-chats
  // Web: Opt+Cmd+[ and Opt+Cmd+] (browser uses Cmd+[ for back)
  // Desktop: Cmd+[ and Cmd+]
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!acceptsTopLevelShortcuts) return
      const isDesktop = isDesktopApp()

      // Check for previous sub-chat shortcut ([ key)
      const isPrevDesktop =
        isDesktop && e.metaKey && e.code === "BracketLeft" && !e.altKey && !e.shiftKey && !e.ctrlKey
      const isPrevWeb = e.altKey && e.metaKey && e.code === "BracketLeft"

      if (isPrevDesktop || isPrevWeb) {
        e.preventDefault()

        const store = subChatStore.getState()
        const activeId = store.activeSubChatId
        const openIds = store.openSubChatIds

        // Only navigate if we have multiple tabs
        if (openIds.length <= 1) return

        // If no active tab, select first one
        if (!activeId) {
          store.setActiveSubChat(openIds[0])
          return
        }

        // Find current index
        const currentIndex = openIds.indexOf(activeId)

        if (currentIndex === -1) {
          // Current tab not found, select first
          store.setActiveSubChat(openIds[0])
          return
        }

        // Navigate to previous tab (cycle to end if at start)
        const nextIndex = currentIndex - 1 < 0 ? openIds.length - 1 : currentIndex - 1
        const nextId = openIds[nextIndex]

        if (nextId) {
          store.setActiveSubChat(nextId)
        }
      }

      // Check for next sub-chat shortcut (] key)
      const isNextDesktop =
        isDesktop &&
        e.metaKey &&
        e.code === "BracketRight" &&
        !e.altKey &&
        !e.shiftKey &&
        !e.ctrlKey
      const isNextWeb = e.altKey && e.metaKey && e.code === "BracketRight"

      if (isNextDesktop || isNextWeb) {
        e.preventDefault()

        const store = subChatStore.getState()
        const activeId = store.activeSubChatId
        const openIds = store.openSubChatIds

        // Only navigate if we have multiple tabs
        if (openIds.length <= 1) return

        // If no active tab, select first one
        if (!activeId) {
          store.setActiveSubChat(openIds[0])
          return
        }

        // Find current index
        const currentIndex = openIds.indexOf(activeId)

        if (currentIndex === -1) {
          // Current tab not found, select first
          store.setActiveSubChat(openIds[0])
          return
        }

        // Navigate to next tab (cycle to start if at end)
        const nextIndex = (currentIndex + 1) % openIds.length
        const nextId = openIds[nextIndex]

        if (nextId) {
          store.setActiveSubChat(nextId)
        }
      }
    }

    window.addEventListener("keydown", handleKeyDown)
    return () => window.removeEventListener("keydown", handleKeyDown)
  }, [acceptsTopLevelShortcuts, subChatStore])

  // Keyboard shortcut: Cmd + D to toggle diff sidebar
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!acceptsTopLevelShortcuts) return
      // Check for Cmd (Meta) + D (without Alt/Shift)
      if (e.metaKey && !e.altKey && !e.shiftKey && !e.ctrlKey && e.code === "KeyD") {
        e.preventDefault()
        e.stopPropagation()

        // Toggle diff sidebar
        setIsDiffSidebarOpen(!isDiffSidebarOpen)
      }
    }

    window.addEventListener("keydown", handleKeyDown, true)
    return () => window.removeEventListener("keydown", handleKeyDown, true)
  }, [acceptsTopLevelShortcuts, isDiffSidebarOpen])

  // Keyboard shortcut: Cmd + Shift + E to restore archived workspace
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!acceptsTopLevelShortcuts) return
      if (e.metaKey && e.shiftKey && !e.altKey && !e.ctrlKey && e.code === "KeyE") {
        if (isArchived && !restoreWorkspaceMutation.isPending) {
          e.preventDefault()
          e.stopPropagation()
          handleRestoreWorkspace()
        }
      }
    }

    window.addEventListener("keydown", handleKeyDown, true)
    return () => window.removeEventListener("keydown", handleKeyDown, true)
  }, [
    acceptsTopLevelShortcuts,
    handleRestoreWorkspace,
    isArchived,
    restoreWorkspaceMutation.isPending,
  ])

  // Handle auto-rename for sub-chat and parent chat
  // Receives subChatId as param to avoid stale closure issues
  const handleAutoRename = useCallback(
    (userMessage: string, subChatId: string) => {
      // Check if this is the first sub-chat using agentSubChats directly
      // to avoid race condition with store initialization
      const firstSubChatId = getFirstSubChatId(agentSubChats)
      const isFirst = firstSubChatId === subChatId
      const shouldAutoTag = isFirst && chatAutoTaggingEnabled
      if (!chatTitleGenerationEnabled && !shouldAutoTag) return

      autoRenameAgentChat({
        subChatId,
        parentChatId: chatId,
        userMessage,
        generateName: async (msg) => {
          const input = {
            userMessage: msg,
            chatId,
            generateTitle: chatTitleGenerationEnabled,
            titleStyle: chatTitleStyle,
            autoTag: shouldAutoTag,
            tagConfidencePercent: chatAutoTaggingConfidence,
            ollamaModel: selectedOllamaModel,
          }
          if (startupTraceEnabled) {
            markNewChatPhase("naming-requested", {
              chatId,
              subChatId,
              generateTitle: input.generateTitle,
              autoTag: input.autoTag,
            })
          }
          let metadata
          try {
            metadata = await generateSubChatNameMutation.mutateAsync(input)
          } finally {
            if (startupTraceEnabled)
              markNewChatPhase("naming-settled", {
                chatId,
                subChatId,
                ...metadata?.namingProviderTiming,
              })
          }
          if (metadata.appliedTags.length > 0) {
            void Promise.all([
              trpcUtils.chats.listTags.invalidate(),
              trpcUtils.chats.listTagAssignments.invalidate(),
            ])
          }
          return metadata
        },
        applyName: (input) => applyAutomaticTitleMutation.mutateAsync(input),
        updateSubChatName: (subChatIdToUpdate, name) => {
          // Update local store
          const state = subChatStore.getState()
          if (
            isUntitledChatName(state.allSubChats.find((sc) => sc.id === subChatIdToUpdate)?.name)
          ) {
            state.updateSubChatName(subChatIdToUpdate, name)
          }
          // Also update query cache so init effect doesn't overwrite
          utils.agents.getAgentChat.setData({ chatId }, (old: any) => {
            if (!old) return old
            const existsInCache = old.subChats.some((sc: any) => sc.id === subChatIdToUpdate)
            if (!existsInCache) {
              // Sub-chat not in cache yet (DB save still in flight) - add it.
              // Field names mirror chats.getMetadata's sub-chat projection.
              const now = new Date()
              return {
                ...old,
                subChats: [
                  ...old.subChats,
                  {
                    id: subChatIdToUpdate,
                    name,
                    chatId,
                    sessionId: null,
                    streamId: null,
                    mode: "write",
                    harness: null,
                    model: null,
                    permissionMode: null,
                    worktreePath: null,
                    runStatus: null,
                    createdAt: now,
                    updatedAt: now,
                  },
                ],
              }
            }
            return {
              ...old,
              subChats: old.subChats.map((sc: any) =>
                sc.id === subChatIdToUpdate && isUntitledChatName(sc.name) ? { ...sc, name } : sc,
              ),
            }
          })
        },
        updateChatName: (chatIdToUpdate, name) => {
          // Optimistic update for sidebar (list query)
          // On desktop, selectedTeamId is always null, so we update unconditionally
          utils.agents.getAgentChats.setData({ teamId: selectedTeamId }, (old: any) => {
            if (!old) return old
            return old.map((c: any) =>
              c.id === chatIdToUpdate && isUntitledChatName(c.name) ? { ...c, name } : c,
            )
          })
          // Optimistic update for header (single chat query)
          utils.agents.getAgentChat.setData({ chatId: chatIdToUpdate }, (old) => {
            if (!old) return old
            return isUntitledChatName(old.name) ? { ...old, name } : old
          })
        },
      })
    },
    [
      chatId,
      agentSubChats,
      chatAutoTaggingConfidence,
      chatAutoTaggingEnabled,
      chatTitleGenerationEnabled,
      chatTitleStyle,
      generateSubChatNameMutation,
      applyAutomaticTitleMutation,
      selectedTeamId,
      selectedOllamaModel,
      trpcUtils.chats.listTagAssignments,
      trpcUtils.chats.listTags,
      utils.agents.getAgentChats,
      utils.agents.getAgentChat,
    ],
  )

  // Check if active sub-chat is the first one (for renaming parent chat)
  // Use agentSubChats directly to avoid race condition with store initialization
  const isFirstSubChatActive = useMemo(() => {
    if (!activeSubChatId) return false
    return getFirstSubChatId(agentSubChats) === activeSubChatId
  }, [activeSubChatId, agentSubChats])

  // Determine if chat header should be hidden
  const shouldHideChatHeader =
    hideHeader ||
    (subChatsSidebarMode === "sidebar" &&
      isPreviewSidebarOpen &&
      isDiffSidebarOpen &&
      !isMobileFullscreen)

  const mobileHeader =
    isMobileFullscreen && mobileHeaderTarget
      ? {
          target: mobileHeaderTarget,
          props: {
            hideTitle: shouldHideChatHeader,
            historyChatId: chatId,
            projectId: agentChat?.projectId,
            taskId: agentChat?.taskId,
            onNavigate: setSelectedChatId,
            onCopy: handleCopyFullChat,
            onOpenPreview,
            canOpenPreview,
            onOpenDiff,
            canOpenDiff: canShowDiffButton,
            diffStats,
            onOpenTerminal,
            canOpenTerminal: Boolean(worktreePath),
            isTerminalOpen: isLegacyTerminalOpen,
            isArchived,
            onRestore: handleRestoreWorkspace,
            onOpenLocally: handleOpenLocally,
            showOpenLocally,
          },
        }
      : undefined

  const desktopHeaderActions = !shouldHideChatHeader && !isMobileFullscreen && (
    <>
      {agentChat?.parentChatId && (
        <Tooltip delayDuration={300}>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              className="h-7 w-7 text-violet-300"
              onClick={() => setSelectedChatId(agentChat.parentChatId!)}
              aria-label="Open parent agent chat"
            >
              <GitFork aria-hidden="true" className="h-3.5 w-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Open parent agent chat</TooltipContent>
        </Tooltip>
      )}
      {showOpenLocally && (
        <Tooltip delayDuration={500}>
          <TooltipTrigger asChild>
            <Button
              variant="default"
              size="sm"
              onClick={handleOpenLocally}
              disabled={isImporting}
              className="h-7 gap-1.5 px-2.5 text-sm font-medium"
            >
              {isImporting ? (
                <IconSpinner className="h-3 w-3 animate-spin" />
              ) : (
                <GitFork className="h-3 w-3" />
              )}
              Fork Locally
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">Continue this session on your local machine</TooltipContent>
        </Tooltip>
      )}
      <Tooltip delayDuration={500}>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            onClick={handleCopyFullChat}
            className="h-7 w-7 flex-shrink-0 rounded-md p-0 text-foreground/70 transition-colors hover:bg-accent hover:text-accent-foreground"
            aria-label="Copy full chat"
            title="Copy full chat"
            data-dev-chat-copy-source="active-header"
            data-chat-id={chatId}
          >
            <CopyIcon className="h-4 w-4" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">Copy full chat</TooltipContent>
      </Tooltip>
      {!isPreviewSidebarOpen &&
        sandboxId &&
        chatSourceMode === "local" &&
        (canOpenPreview ? (
          <Tooltip delayDuration={500}>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setIsPreviewSidebarOpen(true)}
                className="h-7 w-7 flex-shrink-0 rounded-md p-0 text-foreground transition-colors hover:bg-foreground/10"
                aria-label="Open preview"
              >
                <IconOpenSidebarRight className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Open preview</TooltipContent>
          </Tooltip>
        ) : (
          <PreviewSetupHoverCard>
            <span className="inline-flex">
              <Button
                variant="ghost"
                size="icon"
                disabled
                className="h-7 w-7 flex-shrink-0 cursor-not-allowed rounded-md p-0 text-muted-foreground pointer-events-none"
                aria-label="Preview not available"
              >
                <IconOpenSidebarRight className="h-4 w-4" />
              </Button>
            </span>
          </PreviewSetupHoverCard>
        ))}
      {canShowDiffButton &&
        canOpenDiff &&
        (!isUnifiedSidebarEnabled ||
          !headerWidgetVisibility.includes("diff") ||
          chatSourceMode === "sandbox") &&
        !isDiffSidebarOpen && (
          <Tooltip delayDuration={500}>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => setIsDiffSidebarOpen(true)}
                className="h-7 w-7 flex-shrink-0 rounded-md p-0 text-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
                aria-label="View changes"
              >
                <DiffIcon className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              View changes
              {openDiffHotkey && <Kbd>{openDiffHotkey}</Kbd>}
            </TooltipContent>
          </Tooltip>
        )}
      {worktreePath &&
        (!isUnifiedSidebarEnabled || !headerWidgetVisibility.includes("terminal")) &&
        !isLegacyTerminalOpen && (
          <Tooltip delayDuration={500}>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={openTerminal}
                className="h-7 w-7 flex-shrink-0 rounded-md p-0 text-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
                aria-label="Open terminal"
              >
                <TerminalSquare className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              Open terminal
              {toggleTerminalHotkey && <Kbd>{toggleTerminalHotkey}</Kbd>}
            </TooltipContent>
          </Tooltip>
        )}
      {isUnifiedSidebarEnabled && !isDetailsSidebarOpen && !isMobileFullscreen && (
        <Tooltip delayDuration={500}>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => setIsDetailsSidebarOpen(true)}
              className="h-7 w-7 flex-shrink-0 rounded-md p-0 text-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
              aria-label="View details"
            >
              <IconOpenSidebarRight className="h-4 w-4" />
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            View details
            {toggleDetailsHotkey && <Kbd>{toggleDetailsHotkey}</Kbd>}
          </TooltipContent>
        </Tooltip>
      )}
      {isArchived && (
        <Tooltip delayDuration={500}>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              onClick={handleRestoreWorkspace}
              disabled={restoreWorkspaceMutation.isPending}
              className="flex h-7 flex-shrink-0 items-center gap-1.5 rounded-md px-2.5 text-sm text-foreground transition-colors hover:bg-foreground/10"
              aria-label="Restore workspace"
            >
              <UnarchiveIcon className="h-4 w-4" />
              <span className="text-xs">Restore</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom">
            Restore workspace
            <Kbd>⇧⌘E</Kbd>
          </TooltipContent>
        </Tooltip>
      )}
    </>
  )

  // No early return - let the UI render with loading state handled by activeChat check below

  return (
    <FileOpenProvider onOpenFile={setFileViewerPath}>
      <TextSelectionProvider>
        <div className="flex h-full flex-col">
          {/* Main content */}
          <div className="flex-1 overflow-hidden flex">
            {/* Chat Panel */}
            <div
              className="flex-1 flex flex-col overflow-hidden relative"
              style={{ minWidth: "350px" }}
            >
              {/* SubChatSelector header - absolute when sidebar open (desktop only), regular div otherwise */}
              {isMobileFullscreen ? (
                <div
                  data-chat-title
                  className={`relative z-20 shrink-0 ${CHAT_LAYOUT.headerPaddingSidebarClosed}`}
                >
                  <MobileChatHeader
                    onBackToChats={onBackToChats}
                    fallbackName={
                      canonicalConversationId
                        ? agentSubChatMetadata.find(({ id }) => id === canonicalConversationId)
                            ?.name
                        : agentChat?.name
                    }
                  >
                    <div ref={setMobileHeaderTarget} className="contents" />
                  </MobileChatHeader>
                </div>
              ) : (
                !shouldHideChatHeader && (
                  <div
                    className={`absolute top-0 left-0 right-0 z-20 pointer-events-none ${CHAT_LAYOUT.headerPaddingSidebarOpen}`}
                  >
                    <div className="pointer-events-none relative flex items-center justify-between [&_button]:pointer-events-auto">
                      <div className="flex-1 min-w-0 flex items-center gap-1">
                        <AgentsHeaderControls
                          isSidebarOpen={isSidebarOpen}
                          onToggleSidebar={onToggleSidebar}
                          hasUnseenChanges={hasAnyUnseenChanges}
                          isSubChatsSidebarOpen={subChatsSidebarMode === "sidebar"}
                        />
                        <SubChatSelector
                          singleConversation
                          isMobile={false}
                          onBackToChats={onBackToChats}
                          chatId={chatId}
                        />
                      </div>
                    </div>
                  </div>
                )
              )}

              {/* Chat Content - Keep-alive: render all open tabs, hide inactive with CSS */}
              {tabsToRender.length > 0 && agentChat ? (
                <div className="relative flex-1 min-h-0">
                  {/* Loading gate: prevent getOrCreateChat() from caching empty messages before data is ready */}
                  {isLocalChatLoading ? (
                    <div className="flex items-center justify-center h-full">
                      <IconSpinner className="h-6 w-6 animate-spin" />
                    </div>
                  ) : splitPaneIds.length >= 2 &&
                    !!activeSubChatId &&
                    splitPaneIds.includes(activeSubChatId) ? (
                    <SplitViewContainer
                      panes={splitPaneIds.flatMap((paneId) => {
                        const chat = getOrCreateChat(paneId)
                        const isFirstSubChat = getFirstSubChatId(agentSubChats) === paneId
                        const belongsToWorkspace =
                          agentSubChats.some((sc) => sc.id === paneId) ||
                          allSubChats.some((sc) => sc.id === paneId)

                        if (!chat || !belongsToWorkspace) return []

                        return [
                          {
                            id: paneId,
                            content: (
                              <div
                                className="h-full flex flex-col"
                                onMouseDownCapture={() => {
                                  const store = subChatStore.getState()
                                  if (store.activeSubChatId !== paneId) {
                                    // Mouse interaction already has an explicit target in this pane.
                                    // Suppress auto-focus to avoid stealing focus from clicked controls
                                    // (e.g. model selector popover trigger) on first click.
                                    appStore.set(suppressInputFocusAtom, true)
                                    store.setActiveSubChat(paneId)
                                  }
                                }}
                              >
                                <ChatViewInner
                                  chat={chat}
                                  subChatId={paneId}
                                  parentChatId={chatId}
                                  provider={inferProviderFromMessages(paneId)}
                                  isFirstSubChat={isFirstSubChat}
                                  onAutoRename={handleAutoRename}
                                  onProviderChange={handleProviderChange}
                                  teamId={selectedTeamId || undefined}
                                  repository={repository}
                                  streamId={agentChatStore.getStreamId(paneId)}
                                  isMobile={isMobileFullscreen}
                                  isSubChatsSidebarOpen={subChatsSidebarMode === "sidebar"}
                                  sandboxId={sandboxId || undefined}
                                  projectPath={worktreePath || undefined}
                                  taskId={(agentChat as any)?.taskId ?? null}
                                  isArchived={isArchived}
                                  onRestoreWorkspace={handleRestoreWorkspace}
                                  existingPrUrl={agentChat?.prUrl}
                                  isActive={paneId === activeSubChatId}
                                  isSplitPane={true}
                                  acceptsGlobalShortcuts={acceptsTopLevelShortcuts}
                                  workspaceName={agentChat?.name ?? null}
                                  workspaceBranch={agentChat?.branch ?? null}
                                  workspaceRepoName={
                                    (agentChat as any)?.project?.name ||
                                    (agentChat as any)?.project?.gitRepo ||
                                    null
                                  }
                                  projectId={(agentChat as any)?.project?.id ?? null}
                                  localFolderPath={localFolderPath}
                                  headerActions={desktopHeaderActions}
                                  mobileHeader={mobileHeader}
                                />
                              </div>
                            ),
                          },
                        ]
                      })}
                      hiddenTabs={
                        <>
                          {tabsToRender
                            .filter((id) => !splitPaneIds.includes(id))
                            .map((subChatId) => {
                              const chat = getOrCreateChat(subChatId)
                              const isFirstSubChat = getFirstSubChatId(agentSubChats) === subChatId
                              const belongsToWorkspace =
                                agentSubChats.some((sc) => sc.id === subChatId) ||
                                allSubChats.some((sc) => sc.id === subChatId)
                              if (!chat || !belongsToWorkspace) return null
                              return (
                                <div
                                  key={subChatId}
                                  className="absolute inset-0 flex flex-col"
                                  style={{
                                    opacity: 0,
                                    pointerEvents: "none",
                                    contain: "layout style paint",
                                  }}
                                  aria-hidden
                                >
                                  <ChatViewInner
                                    chat={chat}
                                    subChatId={subChatId}
                                    parentChatId={chatId}
                                    provider={inferProviderFromMessages(subChatId)}
                                    isFirstSubChat={isFirstSubChat}
                                    onAutoRename={handleAutoRename}
                                    onProviderChange={handleProviderChange}
                                    teamId={selectedTeamId || undefined}
                                    repository={repository}
                                    streamId={agentChatStore.getStreamId(subChatId)}
                                    isMobile={isMobileFullscreen}
                                    isSubChatsSidebarOpen={subChatsSidebarMode === "sidebar"}
                                    sandboxId={sandboxId || undefined}
                                    projectPath={worktreePath || undefined}
                                    taskId={(agentChat as any)?.taskId ?? null}
                                    isArchived={isArchived}
                                    onRestoreWorkspace={handleRestoreWorkspace}
                                    existingPrUrl={agentChat?.prUrl}
                                    isActive={false}
                                    isSplitPane={false}
                                    acceptsGlobalShortcuts={acceptsTopLevelShortcuts}
                                    workspaceName={agentChat?.name ?? null}
                                    workspaceBranch={agentChat?.branch ?? null}
                                    workspaceRepoName={
                                      (agentChat as any)?.project?.name ||
                                      (agentChat as any)?.project?.gitRepo ||
                                      null
                                    }
                                    projectId={(agentChat as any)?.project?.id ?? null}
                                    localFolderPath={localFolderPath}
                                    headerActions={desktopHeaderActions}
                                    mobileHeader={mobileHeader}
                                  />
                                </div>
                              )
                            })}
                        </>
                      }
                    />
                  ) : (
                    tabsToRender.map((subChatId) => {
                      const chat = getOrCreateChat(subChatId)
                      // Single-conversation mode renders the canonical row directly.
                      // Do not hide it behind legacy persisted active-tab state.
                      const isActive = subChatId === canonicalConversationId
                      const isFirstSubChat = getFirstSubChatId(agentSubChats) === subChatId

                      // Defense in depth: double-check workspace ownership
                      // Use agentSubChats (server data) as primary source, fall back to allSubChats for optimistic updates
                      // This fixes the race condition where allSubChats is empty after setChatId but before setAllSubChats
                      const belongsToWorkspace =
                        agentSubChats.some((sc) => sc.id === subChatId) ||
                        allSubChats.some((sc) => sc.id === subChatId)

                      if (!chat || !belongsToWorkspace) return null

                      return (
                        <div
                          key={subChatId}
                          className="absolute inset-0 flex flex-col"
                          style={{
                            // GPU-accelerated visibility switching (нативное ощущение)
                            // transform + opacity быстрее чем visibility для GPU
                            opacity: isActive ? 1 : 0,
                            // Prevent pointer events on hidden tabs
                            pointerEvents: isActive ? "auto" : "none",
                            // GPU layer hints
                            // Изолируем layout - изменения внутри не влияют на другие табы
                            contain: "layout style paint",
                          }}
                          aria-hidden={!isActive}
                        >
                          <ChatViewInner
                            chat={chat}
                            subChatId={subChatId}
                            parentChatId={chatId}
                            provider={inferProviderFromMessages(subChatId)}
                            isFirstSubChat={isFirstSubChat}
                            onAutoRename={handleAutoRename}
                            onProviderChange={handleProviderChange}
                            teamId={selectedTeamId || undefined}
                            repository={repository}
                            streamId={agentChatStore.getStreamId(subChatId)}
                            isMobile={isMobileFullscreen}
                            isSubChatsSidebarOpen={subChatsSidebarMode === "sidebar"}
                            sandboxId={sandboxId || undefined}
                            projectPath={worktreePath || undefined}
                            taskId={(agentChat as any)?.taskId ?? null}
                            isArchived={isArchived}
                            onRestoreWorkspace={handleRestoreWorkspace}
                            existingPrUrl={agentChat?.prUrl}
                            isActive={isActive}
                            isSplitPane={false}
                            acceptsGlobalShortcuts={acceptsTopLevelShortcuts}
                            workspaceName={agentChat?.name ?? null}
                            workspaceBranch={agentChat?.branch ?? null}
                            workspaceRepoName={
                              (agentChat as any)?.project?.name ||
                              (agentChat as any)?.project?.gitRepo ||
                              null
                            }
                            projectId={(agentChat as any)?.project?.id ?? null}
                            localFolderPath={localFolderPath}
                            headerActions={desktopHeaderActions}
                            mobileHeader={mobileHeader}
                          />
                        </div>
                      )
                    })
                  )}
                </div>
              ) : (
                <>
                  <div className="flex flex-1 items-center justify-center px-6">
                    {localChatError ? (
                      <div className="max-w-sm text-center">
                        <div className="text-sm font-medium text-foreground">
                          Couldn’t load this chat
                        </div>
                        <div className="mt-1 text-xs text-muted-foreground">
                          {localChatError.message || "The saved conversation is unavailable."}
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          className="mt-3"
                          onClick={() => void refetchLocalChat()}
                        >
                          Retry
                        </Button>
                      </div>
                    ) : (
                      <div
                        className="flex items-center gap-2 text-sm text-muted-foreground"
                        role="status"
                      >
                        <IconSpinner className="h-4 w-4 animate-spin" />
                        Loading chat…
                      </div>
                    )}
                  </div>

                  {/* Disabled input while loading */}
                  <div className="px-2 pb-2">
                    <div className="w-full max-w-2xl mx-auto">
                      <div className="relative w-full">
                        <PromptInput
                          className="border bg-input-background relative z-10 p-2 rounded-xl opacity-50 pointer-events-none"
                          maxHeight={200}
                        >
                          <div className="p-1 text-muted-foreground text-sm">
                            Plan, @ for context, / for commands
                          </div>
                          <PromptInputActions className="w-full">
                            <div className="flex items-center gap-0.5 flex-1 min-w-0">
                              {/* Mode selector placeholder */}
                              <button
                                disabled
                                className="flex items-center gap-1.5 px-2 py-1 text-sm text-muted-foreground rounded-md cursor-not-allowed"
                              >
                                <AgentIcon className="h-3.5 w-3.5" />
                                <span>Write</span>
                                <ChevronDown className="h-3 w-3 shrink-0 opacity-50" />
                              </button>

                              {/* Model selector placeholder */}
                              <button
                                disabled
                                className="flex items-center gap-1.5 px-2 py-1 text-sm text-muted-foreground rounded-md cursor-not-allowed"
                              >
                                <ClaudeCodeIcon className="h-3.5 w-3.5" />
                                <span>
                                  {hasCustomClaudeConfig ? (
                                    "Custom Model"
                                  ) : (
                                    <>
                                      Sonnet <span className="text-muted-foreground">4.5</span>
                                    </>
                                  )}
                                </span>
                                <ChevronDown className="h-3 w-3 shrink-0 opacity-50" />
                              </button>
                            </div>
                            <div className="flex items-center gap-0.5 ml-auto flex-shrink-0">
                              {/* Attach button placeholder */}
                              <Button
                                variant="ghost"
                                size="icon"
                                disabled
                                className="h-7 w-7 rounded-sm cursor-not-allowed"
                              >
                                <AttachIcon className="h-4 w-4" />
                              </Button>

                              {/* Send button */}
                              <div className="ml-1">
                                <AgentSendButton disabled={true} onClick={() => {}} />
                              </div>
                            </div>
                          </PromptInputActions>
                        </PromptInput>
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>

            {/* Plan Sidebar - shows plan files on the right (leftmost right sidebar) */}
            {/* Only show when we have an active sub-chat with a plan */}
            {!isMobileFullscreen && activeSubChatIdForPlan && (
              <ResizableSidebar
                isOpen={isPlanSidebarOpen && !!currentPlanPath}
                onClose={() => setIsPlanSidebarOpen(false)}
                widthAtom={agentsPlanSidebarWidthAtom}
                minWidth={400}
                maxWidth={800}
                side="right"
                animationDuration={0}
                initialWidth={0}
                exitWidth={0}
                showResizeTooltip={true}
                className="bg-tl-background border-l"
                style={{ borderLeftWidth: "0.5px" }}
              >
                <AgentPlanSidebar
                  chatId={activeSubChatIdForPlan}
                  planPath={currentPlanPath}
                  worktreePath={worktreePath}
                  onClose={() => setIsPlanSidebarOpen(false)}
                  onBuildPlan={handleApprovePlanFromSidebar}
                  refetchTrigger={planEditRefetchTrigger}
                  mode={currentMode}
                />
              </ResizableSidebar>
            )}

            {/* Diff View - hidden on mobile fullscreen and when diff is not available */}
            {/* Supports three display modes: side-peek (sidebar), center-peek (dialog), full-page */}
            {/* Wrapped in DiffStateProvider to isolate diff state and prevent ChatView re-renders */}
            {canOpenDiff && !isMobileFullscreen && (
              <DiffStateProvider
                isDiffSidebarOpen={isDiffSidebarOpen}
                parsedFileDiffs={parsedFileDiffs}
                isDiffSidebarNarrow={isDiffSidebarNarrow}
                setIsDiffSidebarOpen={setIsDiffSidebarOpen}
                setDiffStats={setDiffStats}
                setDiffContent={setDiffContent}
                setParsedFileDiffs={setParsedFileDiffs}
                setPrefetchedFileContents={setPrefetchedFileContents}
                fetchDiffStats={fetchDiffStats}
              >
                <DiffSidebarRenderer
                  worktreePath={worktreePath}
                  chatId={chatId}
                  sandboxId={sandboxId ?? null}
                  repository={repository ?? null}
                  diffStats={diffStats}
                  diffContent={diffContent}
                  parsedFileDiffs={parsedFileDiffs}
                  prefetchedFileContents={prefetchedFileContents}
                  setDiffCollapseState={setDiffCollapseState}
                  diffViewRef={diffViewRef}
                  diffSidebarRef={diffSidebarRef}
                  agentChat={agentChat}
                  branchData={branchData}
                  gitStatus={gitStatus}
                  isGitStatusLoading={isGitStatusLoading}
                  isDiffSidebarOpen={isDiffSidebarOpen}
                  diffDisplayMode={diffDisplayMode}
                  diffSidebarWidth={diffSidebarWidth}
                  handleReview={handleReview}
                  isReviewing={isReviewing}
                  handleCreatePrDirect={handleCreatePrDirect}
                  handleCreatePr={handleCreatePr}
                  isCreatingPr={isCreatingPr}
                  handleMergePr={handleMergePr}
                  mergePrMutation={mergePrMutation}
                  handleRefreshGitStatus={handleRefreshGitStatus}
                  hasPrNumber={hasPrNumber}
                  isPrOpen={isPrOpen}
                  hasMergeConflicts={hasMergeConflicts}
                  handleFixConflicts={handleFixConflicts}
                  handleExpandAll={handleExpandAll}
                  handleCollapseAll={handleCollapseAll}
                  diffMode={diffMode}
                  setDiffMode={setDiffMode}
                  handleMarkAllViewed={handleMarkAllViewed}
                  handleMarkAllUnviewed={handleMarkAllUnviewed}
                  isDesktop={isDesktop}
                  isFullscreen={Boolean(isFullscreen)}
                  setDiffDisplayMode={setDiffDisplayMode}
                  handleCommitToPr={handleCommitToPr}
                  isCommittingToPr={isCommittingToPr}
                  subChatsWithFiles={subChatsWithFiles}
                  setDiffStats={setDiffStats}
                  onDiscardSuccess={scheduleDiffRefresh}
                />
              </DiffStateProvider>
            )}

            {/* Preview Sidebar - hidden on mobile fullscreen and when preview is not available */}
            {canOpenPreview && !isMobileFullscreen && (
              <ResizableSidebar
                isOpen={isPreviewSidebarOpen}
                onClose={() => setIsPreviewSidebarOpen(false)}
                widthAtom={agentsPreviewSidebarWidthAtom}
                minWidth={350}
                side="right"
                animationDuration={0}
                initialWidth={0}
                exitWidth={0}
                showResizeTooltip={true}
                className="bg-tl-background border-l"
                style={{ borderLeftWidth: "0.5px" }}
              >
                {isQuickSetup ? (
                  <div className="flex flex-col h-full">
                    {/* Header with close button */}
                    <div className="flex items-center justify-end px-3 h-10 bg-tl-background flex-shrink-0 border-b border-border/50">
                      <Button
                        variant="ghost"
                        className="h-7 w-7 p-0 hover:bg-muted transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] rounded-md"
                        onClick={() => setIsPreviewSidebarOpen(false)}
                      >
                        <IconCloseSidebarRight className="h-4 w-4 text-muted-foreground" />
                      </Button>
                    </div>
                    {/* Content */}
                    <div className="flex flex-col items-center justify-center flex-1 p-6 text-center">
                      <div className="text-muted-foreground mb-4">
                        <svg
                          xmlns="http://www.w3.org/2000/svg"
                          width="48"
                          height="48"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.5"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          className="opacity-50"
                        >
                          <rect x="2" y="3" width="20" height="14" rx="2" ry="2" />
                          <line x1="8" y1="21" x2="16" y2="21" />
                          <line x1="12" y1="17" x2="12" y2="21" />
                        </svg>
                      </div>
                      <p className="text-sm text-muted-foreground mb-2">Preview not available</p>
                      <p className="text-xs text-muted-foreground/70 max-w-[200px]">
                        Set up this repository to enable live preview
                      </p>
                    </div>
                  </div>
                ) : (
                  <AgentPreview
                    chatId={chatId}
                    sandboxId={sandboxId}
                    port={previewPort}
                    repository={repository}
                    hideHeader={false}
                    onClose={() => setIsPreviewSidebarOpen(false)}
                  />
                )}
              </ResizableSidebar>
            )}

            {/* File Viewer - opens when a file is clicked */}
            {!isMobileFullscreen &&
              fileViewerPath &&
              worktreePath &&
              fileViewerDisplayMode === "side-peek" && (
                <ResizableSidebar
                  isOpen={!!fileViewerPath}
                  onClose={() => setFileViewerPath(null)}
                  widthAtom={fileViewerSidebarWidthAtom}
                  minWidth={350}
                  maxWidth={900}
                  side="right"
                  animationDuration={0}
                  initialWidth={0}
                  exitWidth={0}
                  showResizeTooltip={true}
                  className="bg-tl-background border-l"
                  style={{ borderLeftWidth: "0.5px" }}
                >
                  <FileViewerSidebar
                    filePath={fileViewerPath}
                    projectPath={worktreePath}
                    workspaceScope={
                      agentChat?.projectId ? { projectId: agentChat.projectId, chatId } : undefined
                    }
                    onClose={() => setFileViewerPath(null)}
                  />
                </ResizableSidebar>
              )}
            {fileViewerPath && worktreePath && fileViewerDisplayMode === "center-peek" && (
              <DiffCenterPeekDialog
                isOpen={!!fileViewerPath}
                onClose={() => setFileViewerPath(null)}
              >
                <FileViewerSidebar
                  filePath={fileViewerPath}
                  projectPath={worktreePath}
                  workspaceScope={
                    agentChat?.projectId ? { projectId: agentChat.projectId, chatId } : undefined
                  }
                  onClose={() => setFileViewerPath(null)}
                />
              </DiffCenterPeekDialog>
            )}
            {fileViewerPath && worktreePath && fileViewerDisplayMode === "full-page" && (
              <DiffFullPageView isOpen={!!fileViewerPath} onClose={() => setFileViewerPath(null)}>
                <FileViewerSidebar
                  filePath={fileViewerPath}
                  projectPath={worktreePath}
                  workspaceScope={
                    agentChat?.projectId ? { projectId: agentChat.projectId, chatId } : undefined
                  }
                  onClose={() => setFileViewerPath(null)}
                />
              </DiffFullPageView>
            )}

            {/* Terminal Sidebar - shows when worktree exists (desktop only) */}
            {worktreePath && !onOpenTerminal && (
              <TerminalSidebar
                chatId={chatId}
                scopeKey={terminalScopeKey}
                cwd={worktreePath}
                workspaceId={chatId}
              />
            )}

            {/* Open Locally Dialog - for importing sandbox chats to local */}
            <OpenLocallyDialog
              isOpen={openLocallyDialogOpen}
              onClose={() => setOpenLocallyDialogOpen(false)}
              remoteChat={remoteAgentChat ?? null}
              matchingProjects={openLocallyMatchingProjects}
              allProjects={projects ?? []}
              remoteSubChatId={activeSubChatId}
            />

            {/* Unified Details Sidebar - combines all right sidebars into one (rightmost) */}
            {/* Show for both local (worktreePath) and remote (sandboxId) chats */}
            {isUnifiedSidebarEnabled && !isMobileFullscreen && (
              <DetailsSidebar
                chatId={chatId}
                taskId={agentChat?.taskId}
                projectId={agentChat?.projectId}
                worktreePath={worktreePath}
                planPath={currentPlanPath}
                mode={currentMode}
                onBuildPlan={handleApprovePlanFromSidebar}
                planRefetchTrigger={planEditRefetchTrigger}
                activeSubChatId={activeSubChatIdForPlan}
                isPlanSidebarOpen={isPlanSidebarOpen && !!currentPlanPath}
                isTerminalSidebarOpen={isLegacyTerminalOpen}
                isDiffSidebarOpen={isDiffSidebarOpen}
                diffDisplayMode={diffDisplayMode}
                canOpenDiff={canOpenDiff}
                setIsDiffSidebarOpen={setIsDiffSidebarOpen}
                diffStats={diffStats}
                parsedFileDiffs={parsedFileDiffs}
                onCommit={worktreePath ? handleCommitChanges : undefined}
                onCommitAndPush={worktreePath ? handleCommitAndPush : undefined}
                isCommitting={isCommittingCombined}
                gitStatus={gitStatus}
                isGitStatusLoading={isGitStatusLoading}
                currentBranch={branchData?.current}
                onExpandTerminal={openTerminal}
                onExpandPlan={() => setIsPlanSidebarOpen(true)}
                onExpandDiff={() => setIsDiffSidebarOpen(true)}
                onFileSelect={(filePath) => {
                  // Set the selected file path
                  setSelectedFilePath(filePath)
                  // Set filtered files to just this file
                  setFilteredDiffFiles([filePath])
                  // Open the diff sidebar
                  setIsDiffSidebarOpen(true)
                }}
                onOpenFile={setFileViewerPath}
                remoteInfo={remoteInfo}
                isRemoteChat={!!remoteInfo}
              />
            )}
          </div>

          {/* Terminal Bottom Panel - renders below the main row when displayMode is "bottom" */}
          {terminalDisplayMode === "bottom" &&
            worktreePath &&
            !isMobileFullscreen &&
            !onOpenTerminal && (
              <ResizableBottomPanel
                isOpen={isTerminalSidebarOpen}
                onClose={() => setIsTerminalSidebarOpen(false)}
                heightAtom={terminalBottomHeightAtom}
                minHeight={150}
                maxHeight={500}
                showResizeTooltip={true}
                closeHotkey={toggleTerminalHotkey ?? undefined}
                className="bg-background border-t"
                style={{ borderTopWidth: "0.5px" }}
              >
                <TerminalBottomPanelContent
                  chatId={chatId}
                  scopeKey={terminalScopeKey}
                  cwd={worktreePath}
                  workspaceId={chatId}
                  onClose={() => setIsTerminalSidebarOpen(false)}
                />
              </ResizableBottomPanel>
            )}
        </div>
      </TextSelectionProvider>
    </FileOpenProvider>
  )
}
