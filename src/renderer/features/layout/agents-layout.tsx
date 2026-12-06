import { useCallback, useEffect, useState, useMemo, useRef } from "react"
import { useAtom, useAtomValue, useSetAtom } from "jotai"
import { toast } from "sonner"
import { isDesktopApp } from "../../lib/utils/platform"
import { useIsMobile } from "../../lib/hooks/use-mobile"

import {
  agentsSidebarOpenAtom,
  agentsSidebarWidthAtom,
  agentsSettingsDialogActiveTabAtom,
  agentsSettingsDialogOpenAtom,
  claudeLoginModalConfigAtom,
  isDesktopAtom,
  isFullscreenAtom,
  customHotkeysAtom,
  recordingHotkeyForActionAtom,
} from "../../lib/atoms"
import {
  selectedAgentChatIdAtom,
  selectedChatIsRemoteAtom,
  selectedProjectAtom,
  selectedDraftIdAtom,
  showNewChatFormAtom,
  desktopViewAtom,
  fileSearchDialogOpenAtom,
} from "../agents/atoms"
import { trpc } from "../../lib/trpc"
import { useAgentsHotkeys } from "../agents/lib/agents-hotkeys-manager"
import { toggleSearchAtom } from "../agents/search"
import { ClaudeLoginModal } from "../../components/dialogs/claude-login-modal"
import { CodexLoginModal } from "../../components/dialogs/codex-login-modal"
import { TooltipProvider } from "../../components/ui/tooltip"
import { ResizableSidebar } from "../../components/ui/resizable-sidebar"
import { AgentsSidebar } from "../sidebar/agents-sidebar"
import { AgentsContent } from "../agents/ui/agents-content"
import { WindowsTitleBar } from "../../components/windows-title-bar"
import { AppCommandBridge } from "../../components/app-command-bridge"
import { useAgentSubChatStore } from "../agents/stores/sub-chat-store"
import {
  AGENTS_SIDEBAR_WIDTH_MIGRATION_KEY,
  MAX_AGENTS_SIDEBAR_WIDTH,
  migrateAgentsSidebarWidth,
} from "../agents/lib/sidebar-width"
import { QueueProcessor } from "../agents/components/queue-processor"
import { SettingsSidebar } from "../settings/settings-sidebar"
import { QuickOpen } from "../search/quick-open"
import { ProductTour } from "../onboarding/product-tour"

const SIDEBAR_MIN_WIDTH = 160
const SIDEBAR_MAX_WIDTH = MAX_AGENTS_SIDEBAR_WIDTH
const SIDEBAR_ANIMATION_DURATION = 0
const NAVIGATION_HISTORY_LIMIT = 100
const SIDEBAR_CLOSE_HOTKEY = "⌘\\"

export function AgentsLayout() {
  const isMobile = useIsMobile()

  const [isDesktop, setIsDesktop] = useAtom(isDesktopAtom)
  const [isFullscreen, setIsFullscreen] = useAtom(isFullscreenAtom)

  useEffect(() => {
    setIsDesktop(isDesktopApp())
  }, [setIsDesktop])

  useEffect(() => {
    if (!isDesktop || typeof window === "undefined" || !window.desktopApi?.windowIsFullscreen)
      return

    let active = true
    let revision = 0
    let appliedRevision = 0
    const updateFullscreen = (fullscreen: boolean, updateRevision: number) => {
      if (!active || updateRevision < appliedRevision) return
      appliedRevision = updateRevision
      setIsFullscreen(fullscreen)
    }
    const readFullscreen = () => {
      const desktopApi = window.desktopApi
      if (!desktopApi?.windowIsFullscreen) return
      const requestRevision = ++revision
      void desktopApi
        .windowIsFullscreen()
        .then((fullscreen) => updateFullscreen(fullscreen, requestRevision))
        .catch((error) => {
          if (active && requestRevision >= appliedRevision) {
            console.warn("[AgentsLayout] Could not read fullscreen state:", error)
          }
        })
    }

    readFullscreen()
    const isDev = import.meta.env.DEV
    const interval = isDev ? setInterval(readFullscreen, 300) : undefined
    const unsubscribe = isDev
      ? undefined
      : window.desktopApi.onFullscreenChange?.((fullscreen) => {
          updateFullscreen(fullscreen, ++revision)
        })
    return () => {
      active = false
      if (interval !== undefined) clearInterval(interval)
      unsubscribe?.()
    }
  }, [isDesktop, setIsFullscreen])

  const [sidebarOpen, setSidebarOpen] = useAtom(agentsSidebarOpenAtom)
  const [sidebarWidth, setSidebarWidth] = useAtom(agentsSidebarWidthAtom)
  const [settingsActiveTab, setSettingsActiveTab] = useAtom(agentsSettingsDialogActiveTabAtom)
  const setSettingsDialogOpen = useSetAtom(agentsSettingsDialogOpenAtom)
  const setFileSearchDialogOpen = useSetAtom(fileSearchDialogOpenAtom)
  const [selectedChatId, setSelectedChatId] = useAtom(selectedAgentChatIdAtom)
  const [selectedChatIsRemote, setSelectedChatIsRemote] = useAtom(selectedChatIsRemoteAtom)
  const [selectedProject, setSelectedProject] = useAtom(selectedProjectAtom)
  const [selectedDraftId, setSelectedDraftId] = useAtom(selectedDraftIdAtom)
  const [showNewChatForm, setShowNewChatForm] = useAtom(showNewChatFormAtom)
  const [desktopView, setDesktopView] = useAtom(desktopViewAtom)
  const claudeLoginModalConfig = useAtomValue(claudeLoginModalConfigAtom)
  useEffect(() => {
    if (typeof window === "undefined") return
    const migrationApplied =
      window.localStorage.getItem(AGENTS_SIDEBAR_WIDTH_MIGRATION_KEY) === "complete"
    const migratedWidth = migrateAgentsSidebarWidth(sidebarWidth, migrationApplied)
    if (migratedWidth !== sidebarWidth) setSidebarWidth(migratedWidth)
    if (!migrationApplied) {
      window.localStorage.setItem(AGENTS_SIDEBAR_WIDTH_MIGRATION_KEY, "complete")
    }
  }, [setSidebarWidth, sidebarWidth])

  const {
    data: projects,
    isLoading: isLoadingProjects,
    isError: isProjectsError,
  } = trpc.projects.list.useQuery(undefined, {
    placeholderData: (previous) => previous,
  })

  const selectedProjectQuery = trpc.projects.get.useQuery(
    { id: selectedProject?.id ?? "" },
    {
      enabled: Boolean(
        selectedProject && projects && !projects.some((p) => p.id === selectedProject.id),
      ),
    },
  )

  const validatedProject = useMemo(() => {
    if (!selectedProject) return null
    if (isLoadingProjects || isProjectsError) return selectedProject
    if (!projects) return null
    const exists =
      projects.some((p) => p.id === selectedProject.id) ||
      selectedProjectQuery.data ||
      selectedProjectQuery.isLoading ||
      selectedProjectQuery.error
    return exists ? selectedProject : null
  }, [
    selectedProject,
    projects,
    isLoadingProjects,
    isProjectsError,
    selectedProjectQuery.data,
    selectedProjectQuery.isLoading,
    selectedProjectQuery.error,
  ])

  useEffect(() => {
    if (selectedProject && projects && !isLoadingProjects && !validatedProject) {
      setSelectedProject(null)
    }
  }, [selectedProject, projects, isLoadingProjects, validatedProject, setSelectedProject])

  const isSettingsView = desktopView === "settings"
  useEffect(() => {
    if (!isDesktop) return
    if (isSettingsView) return
    if (typeof window === "undefined" || !window.desktopApi?.setTrafficLightVisibility) return

    void window.desktopApi.setTrafficLightVisibility(sidebarOpen).catch((error) => {
      console.warn("[AgentsLayout] Could not update window button visibility:", error)
    })
  }, [sidebarOpen, isDesktop, isFullscreen, isSettingsView])

  const setChatId = useAgentSubChatStore((state) => state.setChatId)

  type NavigationSnapshot = {
    selectedChatId: string | null
    selectedChatIsRemote: boolean
    selectedProject: typeof selectedProject
    selectedDraftId: string | null
    showNewChatForm: boolean
    desktopView: typeof desktopView
  }
  const currentNavigationSnapshot = useMemo<NavigationSnapshot>(
    () => ({
      selectedChatId,
      selectedChatIsRemote,
      selectedProject,
      selectedDraftId,
      showNewChatForm,
      desktopView,
    }),
    [
      desktopView,
      selectedChatId,
      selectedChatIsRemote,
      selectedDraftId,
      selectedProject,
      showNewChatForm,
    ],
  )
  const navigationKey = JSON.stringify({
    chatId: selectedChatId,
    remote: selectedChatIsRemote,
    projectId: selectedProject?.id ?? null,
    draftId: selectedDraftId,
    newChat: showNewChatForm,
    view: desktopView,
  })
  const navigationHistoryRef = useRef({
    entries: [currentNavigationSnapshot],
    index: 0,
    applyingKey: null as string | null,
  })
  const [navigationIndex, setNavigationIndex] = useState(0)
  const [navigationLength, setNavigationLength] = useState(1)

  useEffect(() => {
    const history = navigationHistoryRef.current
    if (history.applyingKey === navigationKey) {
      history.applyingKey = null
      return
    }
    const current = history.entries[history.index]
    const currentKey = JSON.stringify({
      chatId: current.selectedChatId,
      remote: current.selectedChatIsRemote,
      projectId: current.selectedProject?.id ?? null,
      draftId: current.selectedDraftId,
      newChat: current.showNewChatForm,
      view: current.desktopView,
    })
    if (currentKey === navigationKey) {
      history.entries[history.index] = currentNavigationSnapshot
      return
    }
    history.entries = [
      ...history.entries.slice(0, history.index + 1),
      currentNavigationSnapshot,
    ].slice(-NAVIGATION_HISTORY_LIMIT)
    history.index = history.entries.length - 1
    setNavigationIndex(history.index)
    setNavigationLength(history.entries.length)
  }, [currentNavigationSnapshot, navigationKey])

  const moveInNavigationHistory = useCallback(
    (direction: -1 | 1) => {
      const history = navigationHistoryRef.current
      const nextIndex = history.index + direction
      const snapshot = history.entries[nextIndex]
      if (!snapshot) return
      history.index = nextIndex
      history.applyingKey = JSON.stringify({
        chatId: snapshot.selectedChatId,
        remote: snapshot.selectedChatIsRemote,
        projectId: snapshot.selectedProject?.id ?? null,
        draftId: snapshot.selectedDraftId,
        newChat: snapshot.showNewChatForm,
        view: snapshot.desktopView,
      })
      setNavigationIndex(nextIndex)
      setSelectedChatId(snapshot.selectedChatId)
      setSelectedChatIsRemote(snapshot.selectedChatIsRemote)
      setSelectedProject(snapshot.selectedProject)
      setSelectedDraftId(snapshot.selectedDraftId)
      setShowNewChatForm(snapshot.showNewChatForm)
      setDesktopView(snapshot.desktopView)
      setChatId(snapshot.selectedChatId)
    },
    [
      setChatId,
      setDesktopView,
      setSelectedChatId,
      setSelectedChatIsRemote,
      setSelectedDraftId,
      setSelectedProject,
      setShowNewChatForm,
    ],
  )

  useEffect(() => {
    const handleMouseHistory = (event: MouseEvent) => {
      if (event.button !== 3 && event.button !== 4) return
      event.preventDefault()
      moveInNavigationHistory(event.button === 3 ? -1 : 1)
    }
    window.addEventListener("mouseup", handleMouseHistory)
    return () => window.removeEventListener("mouseup", handleMouseHistory)
  }, [moveInNavigationHistory])

  const isInitialLoadRef = useRef(true)

  useEffect(() => {
    if (!projects) return

    if (isInitialLoadRef.current) {
      isInitialLoadRef.current = false
      return
    }

    if (validatedProject) setSidebarOpen(true)
  }, [validatedProject, projects, setSidebarOpen])

  useEffect(() => {
    if (typeof window === "undefined") return
    const desktopApi = window.desktopApi as any
    if (!desktopApi?.onWorktreeSetupFailed) return

    const unsubscribe = desktopApi.onWorktreeSetupFailed(
      (payload: { kind: "create-failed" | "setup-failed"; message: string; projectId: string }) => {
        const errorMessage = payload.message.replace(/\s+/g, " ").trim()
        const title =
          payload.kind === "create-failed" ? "Worktree creation failed" : "Worktree setup failed"

        toast.error(title, {
          description: errorMessage || undefined,
          duration: 10000,
          action: {
            label: "Open settings",
            onClick: () => {
              const projectMatch = projects?.find((project) => project.id === payload.projectId)
              if (projectMatch) {
                setSelectedProject(projectMatch as any)
              }
              setSettingsActiveTab("projects")
              setSettingsDialogOpen(true)
            },
          },
        })
      },
    )

    return unsubscribe
  }, [projects, setSelectedProject, setSettingsActiveTab, setSettingsDialogOpen])

  useEffect(() => {
    if (!selectedChatId) {
      setChatId(null)
    }
  }, [selectedChatId, setChatId])

  const toggleChatSearch = useSetAtom(toggleSearchAtom)

  const customHotkeysConfig = useAtomValue(customHotkeysAtom)
  const recordingHotkeyForAction = useAtomValue(recordingHotkeyForActionAtom)

  useAgentsHotkeys(
    {
      setSelectedChatId,
      setSelectedDraftId,
      setShowNewChatForm,
      setDesktopView,
      setSidebarOpen,
      setSettingsActiveTab,
      setFileSearchDialogOpen,
      toggleChatSearch,
      selectedChatId,
      desktopView,
      hasSelectedProject: Boolean(selectedProject),
      customHotkeysConfig,
    },
    { enabled: recordingHotkeyForAction === null },
  )

  const handleCloseSidebar = useCallback(() => {
    setSidebarOpen(false)
  }, [setSidebarOpen])

  return (
    <TooltipProvider delayDuration={300}>
      <QueueProcessor />
      <QuickOpen
        actions={{
          setSelectedChatId,
          setSelectedDraftId,
          setShowNewChatForm,
          setDesktopView,
          setSidebarOpen,
          setSettingsActiveTab,
          toggleChatSearch,
          selectedChatId,
          desktopView,
          hasSelectedProject: Boolean(selectedProject),
        }}
      />
      <AppCommandBridge onNavigate={moveInNavigationHistory} />
      <ClaudeLoginModal
        hideCustomModelSettingsLink={claudeLoginModalConfig.hideCustomModelSettingsLink}
        autoStartAuth={claudeLoginModalConfig.autoStartAuth}
      />
      <CodexLoginModal />
      <ProductTour />
      <div className="flex flex-col w-full h-full relative overflow-hidden bg-background select-none">
        <WindowsTitleBar
          canGoBack={navigationIndex > 0}
          canGoForward={navigationIndex < navigationLength - 1}
          onBack={() => moveInNavigationHistory(-1)}
          onForward={() => moveInNavigationHistory(1)}
        />
        {isSettingsView && isDesktop && (
          <div
            className="h-8 flex-shrink-0 border-b border-border/50 bg-background"
            style={{ WebkitAppRegion: "drag" }}
            aria-hidden="true"
            data-settings-title-bar
          />
        )}
        <div className="flex flex-1 overflow-hidden" data-startup-interactive-surface="workbench">
          <ResizableSidebar
            isOpen={!isMobile && (isSettingsView || sidebarOpen)}
            onClose={handleCloseSidebar}
            widthAtom={agentsSidebarWidthAtom}
            minWidth={SIDEBAR_MIN_WIDTH}
            maxWidth={SIDEBAR_MAX_WIDTH}
            side="left"
            closeHotkey={SIDEBAR_CLOSE_HOTKEY}
            animationDuration={SIDEBAR_ANIMATION_DURATION}
            initialWidth={0}
            exitWidth={0}
            showResizeTooltip={!isSettingsView}
            disableClickToClose={true}
            className="overflow-hidden bg-background border-r"
            style={{ borderRightWidth: "0.5px" }}
          >
            {isSettingsView ? (
              <SettingsSidebar />
            ) : (
              <AgentsSidebar onToggleSidebar={handleCloseSidebar} />
            )}
          </ResizableSidebar>

          <div className="flex-1 overflow-hidden flex flex-col min-w-0">
            <AgentsContent />
          </div>
        </div>
      </div>
    </TooltipProvider>
  )
}
