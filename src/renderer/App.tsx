import { Provider as JotaiProvider, useAtomValue, useSetAtom } from "jotai"
import { ThemeProvider, useTheme } from "next-themes"
import { useEffect, useMemo, useState } from "react"
import { Toaster } from "sonner"
import { McpApprovalBridge } from "./features/mcp-safety/approval-bridge"
import { McpExternalMutationRefreshBridge } from "./features/mcp-safety/external-mutation-refresh"
import { TooltipProvider } from "./components/ui/tooltip"
import { TRPCProvider } from "./contexts/TRPCProvider"
import {
  WindowProvider,
  claimInitialWindowParamsApplication,
  getInitialWindowParams,
} from "./contexts/WindowContext"
import {
  selectedProjectAtom,
  selectedAgentChatIdAtom,
  selectedChatIsRemoteAtom,
  selectedDraftIdAtom,
  showNewChatFormAtom,
  desktopViewAtom,
} from "./features/agents/atoms"
import { useAgentSubChatStore } from "./features/agents/stores/sub-chat-store"
import { AgentsLayout } from "./features/layout/agents-layout"
import { DevTestControlBridge } from "./features/settings/dev-test-control-bridge"
import { BillingMethodPage, FeatureVisibilityOnboardingPage } from "./features/onboarding"
import { initAnalytics, shutdown, syncAnalyticsConsent } from "./lib/analytics"
import {
  anthropicOnboardingCompletedAtom,
  apiKeyOnboardingCompletedAtom,
  billingMethodAtom,
  codexOnboardingCompletedAtom,
  featureVisibilityGuideRerunAtom,
} from "./lib/atoms"
import { appStore } from "./lib/jotai-store"
import { subscribeCliLaunchDirectories } from "./lib/cli-launch-directory"
import { VSCodeThemeProvider } from "./lib/themes/theme-provider"
import { trpc } from "./lib/trpc"
import { trpcClient } from "./lib/trpc"
import { showWorkbenchWindowCreationFeedback } from "./lib/workbench-window-limit"
import {
  CREDENTIAL_MIGRATION_STATUS_EVENT,
  migrateLegacyCredentials,
  recordCredentialMigrationStatus,
} from "./lib/credential-migration"
import type { DevTestControlViewPayload } from "../shared/dev-test-control"
import { resolveFeatureVisibilityProfileKind } from "../shared/feature-visibility"

function ThemedToaster() {
  const { resolvedTheme } = useTheme()

  return (
    <Toaster
      position="bottom-right"
      theme={resolvedTheme as "light" | "dark" | "system"}
      closeButton
    />
  )
}

function AppContent() {
  const initialWindowParams = useMemo(() => getInitialWindowParams(), [])
  const billingMethod = useAtomValue(billingMethodAtom)
  const setBillingMethod = useSetAtom(billingMethodAtom)
  const anthropicOnboardingCompleted = useAtomValue(anthropicOnboardingCompletedAtom)
  const setAnthropicOnboardingCompleted = useSetAtom(anthropicOnboardingCompletedAtom)
  const apiKeyOnboardingCompleted = useAtomValue(apiKeyOnboardingCompletedAtom)
  const setApiKeyOnboardingCompleted = useSetAtom(apiKeyOnboardingCompletedAtom)
  const codexOnboardingCompleted = useAtomValue(codexOnboardingCompletedAtom)
  const rerunFeatureVisibilityGuide = useAtomValue(featureVisibilityGuideRerunAtom)
  const setRerunFeatureVisibilityGuide = useSetAtom(featureVisibilityGuideRerunAtom)
  const setCodexOnboardingCompleted = useSetAtom(codexOnboardingCompletedAtom)
  const selectedProject = useAtomValue(selectedProjectAtom)
  const setSelectedProject = useSetAtom(selectedProjectAtom)
  const setSelectedChatId = useSetAtom(selectedAgentChatIdAtom)
  const setSelectedChatIsRemote = useSetAtom(selectedChatIsRemoteAtom)
  const setSelectedDraftId = useSetAtom(selectedDraftIdAtom)
  const setShowNewChatForm = useSetAtom(showNewChatFormAtom)
  const setDesktopView = useSetAtom(desktopViewAtom)
  const { setActiveSubChat, addToOpenSubChats, queueNavigation, setChatId } = useAgentSubChatStore()
  const trpcUtils = trpc.useUtils()
  const { data: projects, isLoading: isLoadingProjects } = trpc.projects.list.useQuery()
  const { data: archivedProjects, isLoading: isLoadingArchivedProjects } =
    trpc.projects.listArchived.useQuery()
  const { data: cliConfig, isLoading: isLoadingCliConfig } =
    trpc.claudeCode.hasExistingCliConfig.useQuery()
  const hasProviderSetup = Boolean(
    billingMethod ||
    anthropicOnboardingCompleted ||
    apiKeyOnboardingCompleted ||
    codexOnboardingCompleted,
  )
  const [hadPersistedProviderSetup] = useState(hasProviderSetup)
  const [migrateLegacyClaudeSetup] = useState(!billingMethod && anthropicOnboardingCompleted)
  const hasLegacyProviderSetup = hadPersistedProviderSetup || Boolean(cliConfig?.hasConfig)
  const featureVisibilityProfileKind = resolveFeatureVisibilityProfileKind({
    hasExistingProject: Boolean(selectedProject || projects?.length || archivedProjects?.length),
    hasLegacyProviderSetup,
  })
  const featureVisibility = trpc.featureVisibility.get.useQuery(
    {
      profileKind: featureVisibilityProfileKind,
    },
    {
      enabled:
        Boolean(hadPersistedProviderSetup || !isLoadingCliConfig) &&
        Boolean(
          selectedProject ||
          hasLegacyProviderSetup ||
          (!isLoadingProjects && !isLoadingArchivedProjects),
        ),
    },
  )
  const { mutateAsync: openLaunchDirectory } = trpc.projects.openLaunchDirectory.useMutation()
  const applyFeatureVisibility = trpc.featureVisibility.applyChanges.useMutation()

  useEffect(
    () =>
      window.desktopApi.onFeatureVisibilityChanged(() => {
        trpcUtils.featureVisibility.get.invalidate().catch(() => {
          console.warn("[App] Could not refresh feature visibility.")
        })
      }),
    [trpcUtils.featureVisibility.get],
  )

  useEffect(
    () =>
      subscribeCliLaunchDirectories({
        subscribe: (callback) => window.desktopApi.onCliOpenDirectory(callback),
        openNext: openLaunchDirectory,
        onOpened: async (project) => {
          await trpcUtils.projects.list.invalidate()
          setSelectedProject({
            id: project.id,
            name: project.name,
            path: project.path,
            gitRemoteUrl: project.gitRemoteUrl,
            gitProvider: project.gitProvider as "github" | "gitlab" | "bitbucket" | null,
            gitOwner: project.gitOwner,
            gitRepo: project.gitRepo,
          })
          setSelectedChatIsRemote(false)
          setSelectedDraftId(null)
          setSelectedChatId(null)
          setChatId(null)
          setShowNewChatForm(true)
          setDesktopView(null)
        },
        onError: (error) => console.warn("[CLI] Failed to open launch directory:", error),
      }),
    [
      openLaunchDirectory,
      setChatId,
      setDesktopView,
      setSelectedChatId,
      setSelectedChatIsRemote,
      setSelectedDraftId,
      setSelectedProject,
      setShowNewChatForm,
      trpcUtils.projects.list,
    ],
  )

  useEffect(() => {
    if (!window.desktopApi?.onNotificationClicked) return

    return window.desktopApi.onNotificationClicked(({ chatId, subChatId }) => {
      if (!chatId) return
      void trpcUtils.chats.getMetadata
        .fetch({ id: chatId })
        .then((chat) => {
          if (!chat) return
          if (chat.project) {
            setSelectedProject({
              id: chat.project.id,
              name: chat.project.name,
              path: chat.project.path,
              gitRemoteUrl: chat.project.gitRemoteUrl,
              gitProvider: chat.project.gitProvider as "github" | "gitlab" | "bitbucket" | null,
              gitOwner: chat.project.gitOwner,
              gitRepo: chat.project.gitRepo,
            })
          }
          setDesktopView(null)
          setShowNewChatForm(false)
          setSelectedDraftId(null)
          setSelectedChatIsRemote(false)
          if (subChatId) queueNavigation(chatId, subChatId)
          setSelectedChatId(chatId)
          setChatId(chatId)
        })
        .catch((error) => {
          console.warn("[Notification] Failed to open chat:", error)
        })
    })
  }, [
    queueNavigation,
    setChatId,
    setDesktopView,
    setSelectedChatId,
    setSelectedChatIsRemote,
    setSelectedDraftId,
    setSelectedProject,
    setShowNewChatForm,
    trpcUtils.chats.getMetadata,
  ])

  useEffect(() => {
    const refreshView = async (payload: DevTestControlViewPayload) => {
      if (payload.action === "project-created") {
        await trpcUtils.projects.list.invalidate()
        const refreshedProjects = await trpcUtils.projects.list.fetch()
        const project = refreshedProjects.find((item) => item.id === payload.projectId)
        if (project) {
          setSelectedProject({
            id: project.id,
            name: project.name,
            path: project.path,
            gitRemoteUrl: project.gitRemoteUrl,
            gitProvider: project.gitProvider as "github" | "gitlab" | "bitbucket" | null,
            gitOwner: project.gitOwner,
            gitRepo: project.gitRepo,
          })
        }
        return
      }
      if (payload.action === "project-archived") {
        await Promise.all([
          trpcUtils.projects.list.invalidate(),
          trpcUtils.projects.listArchived.invalidate(),
        ])
        if (selectedProject?.id === payload.projectId) setSelectedProject(null)
        return
      }
      if (payload.action === "chat-opened") {
        await Promise.all([
          trpcUtils.chats.list.invalidate(),
          trpcUtils.chats.get.invalidate({ id: payload.chatId }),
        ])
        setSelectedChatIsRemote(false)
        setSelectedDraftId(null)
        setShowNewChatForm(false)
        setSelectedChatId(payload.chatId)
        setChatId(payload.chatId)
        if (payload.subChatId) {
          addToOpenSubChats(payload.subChatId)
          setActiveSubChat(payload.subChatId)
        }
        return
      }
      if (payload.action === "orchestration-changed") {
        await Promise.all([
          trpcUtils.tasks.list.invalidate(),
          trpcUtils.chats.list.invalidate(),
          ...payload.chatIds.map((chatId) => trpcUtils.chats.get.invalidate({ id: chatId })),
          trpcUtils.spawnedAgents.getTaskOverview.invalidate({ taskId: payload.taskId }),
          trpcUtils.spawnedAgents.getLineage.invalidate({ taskId: payload.taskId }),
          trpcUtils.savedWorkspaces.getOperation.invalidate(),
          ...payload.chatIds.map((chatId) =>
            trpcUtils.spawnedAgents.previewLineage.invalidate({ chatId }),
          ),
        ])
        return
      }
      await Promise.all([
        trpcUtils.chats.list.invalidate(),
        trpcUtils.chats.listArchived.invalidate(),
      ])
    }
    return window.desktopApi.onDevMcpViewChanged((payload) => {
      refreshView(payload).catch(() => {
        console.warn("[App] Could not refresh the development view.")
      })
    })
  }, [
    addToOpenSubChats,
    selectedProject?.id,
    setActiveSubChat,
    setChatId,
    setSelectedChatId,
    setSelectedChatIsRemote,
    setSelectedDraftId,
    setSelectedProject,
    setShowNewChatForm,
    trpcUtils.chats.list,
    trpcUtils.chats.listArchived,
    trpcUtils.projects.list,
    trpcUtils.projects.listArchived,
    trpcUtils.savedWorkspaces.getOperation,
    trpcUtils.spawnedAgents.getLineage,
    trpcUtils.spawnedAgents.getTaskOverview,
    trpcUtils.spawnedAgents.previewLineage,
    trpcUtils.tasks.list,
  ])

  useEffect(() => {
    if (!window.desktopApi?.onDevMcpSettingsChanged) return
    return window.desktopApi.onDevMcpSettingsChanged(({ domains }) => {
      if (domains.includes("credentials")) {
        Promise.all([
          trpcUtils.credentials.listStatuses.invalidate(),
          trpcUtils.codex.getIntegration.invalidate(),
          trpcUtils.voice.hasOpenAIKey.invalidate(),
        ]).catch(() => {
          console.warn("[Credentials] Could not refresh credential status.")
        })
      }
      if (domains.includes("provider-extensions")) {
        trpcUtils.providerExtensions.list.invalidate().catch(() => {
          console.warn("[App] Could not refresh provider extensions.")
        })
      }
      if (domains.includes("permissions")) {
        Promise.all([
          trpcUtils.permissions.getPreferences.invalidate(),
          trpcUtils.permissions.getGlobalDefault.invalidate(),
          trpcUtils.permissions.listChatModes.invalidate(),
          trpcUtils.permissions.resolveForChat.invalidate(),
        ]).catch(() => {
          console.warn("[App] Could not refresh permissions.")
        })
      }
    })
  }, [trpcUtils])

  useEffect(() => {
    migrateLegacyCredentials(localStorage, trpcClient)
      .then(async (report) => {
        recordCredentialMigrationStatus(sessionStorage, report)
        window.dispatchEvent(new Event(CREDENTIAL_MIGRATION_STATUS_EVENT))
        if (report.migrated.length > 0) {
          await Promise.all([
            trpcUtils.credentials.listStatuses.invalidate(),
            trpcUtils.codex.getIntegration.invalidate(),
            trpcUtils.voice.hasOpenAIKey.invalidate(),
          ])
        }
        if (report.retained.length > 0) {
          console.warn(
            "[Credentials] Legacy credentials were retained. Review Settings for details.",
          )
        }
      })
      .catch(() => {
        console.warn("[Credentials] Could not finish checking legacy credentials.")
      })
  }, [trpcUtils])

  useEffect(() => {
    const params = initialWindowParams
    if (!claimInitialWindowParamsApplication(params)) return
    if (params.workspaceId) {
      setShowNewChatForm(false)
      setDesktopView("saved-workspaces")
      setSelectedProject(null)
      if (params.projectId) {
        trpcUtils.projects.list
          .fetch()
          .then((projects) => {
            const project = projects.find((item) => item.id === params.projectId)
            if (!project) return
            setSelectedProject({
              id: project.id,
              name: project.name,
              path: project.path,
              gitRemoteUrl: project.gitRemoteUrl,
              gitProvider: project.gitProvider as "github" | "gitlab" | "bitbucket" | null,
              gitOwner: project.gitOwner,
              gitRepo: project.gitRepo,
            })
          })
          .catch(() => {
            console.warn("[App] Could not load the startup project.")
          })
      }
    }
    if (params.chatId) {
      console.log("[App] Opening chat from window params:", params.chatId, params.subChatId)
      setSelectedChatId(params.chatId)
      setChatId(params.chatId)
      if (params.subChatId) {
        addToOpenSubChats(params.subChatId)
        setActiveSubChat(params.subChatId)
      }
    }
  }, [
    addToOpenSubChats,
    initialWindowParams,
    setActiveSubChat,
    setChatId,
    setDesktopView,
    setSelectedChatId,
    setSelectedProject,
    setShowNewChatForm,
    trpcUtils.projects.list,
  ])

  useEffect(() => {
    if (!window.desktopApi?.claimChat) return
    const currentChatId = appStore.get(selectedAgentChatIdAtom)
    if (!currentChatId) return
    if (currentChatId === "new-chat") {
      setSelectedChatId(null)
      return
    }
    let selectionChanged = false
    const markSelectionChanged = () => {
      selectionChanged = true
    }
    const unsubscribeChat = appStore.sub(selectedAgentChatIdAtom, markSelectionChanged)
    const unsubscribeSource = appStore.sub(selectedChatIsRemoteAtom, markSelectionChanged)
    let pending = true
    const stopWatching = () => {
      if (!pending) return
      pending = false
      unsubscribeChat()
      unsubscribeSource()
    }
    window.desktopApi
      .claimChat(currentChatId)
      .then((result) => {
        if (pending && !selectionChanged && !result.ok) setSelectedChatId(null)
      })
      .finally(stopWatching)
      .catch(() => {
        console.warn("[App] Could not claim the startup chat.")
      })
    return stopWatching
  }, [])

  const claudeIntegration = trpc.claudeCode.getIntegration.useQuery(undefined, { retry: 1 })
  const customClaudeCredential = trpc.credentials.status.useQuery(
    { id: "claude.custom-api-token" },
    { retry: 1 },
  )
  const codexIntegration = trpc.codex.getIntegration.useQuery(undefined, { retry: 1 })
  const customClaudeBaseUrl = customClaudeCredential.data?.metadata?.baseUrl
  const customClaudeConnected =
    customClaudeCredential.data?.configured === true &&
    (billingMethod !== "api-key" ||
      !customClaudeBaseUrl ||
      customClaudeBaseUrl === "https://api.anthropic.com" ||
      customClaudeBaseUrl === "https://api.anthropic.com/")

  useEffect(() => {
    if (migrateLegacyClaudeSetup) {
      setBillingMethod("claude-subscription")
    }
  }, [migrateLegacyClaudeSetup, setBillingMethod])

  useEffect(() => {
    if (!billingMethod || !claudeIntegration.data) return
    setAnthropicOnboardingCompleted(claudeIntegration.data.isConnected)
  }, [billingMethod, claudeIntegration.data, setAnthropicOnboardingCompleted])

  useEffect(() => {
    if (!billingMethod || !customClaudeCredential.data) return
    setApiKeyOnboardingCompleted(customClaudeConnected)
  }, [
    billingMethod,
    customClaudeCredential.data,
    customClaudeConnected,
    setApiKeyOnboardingCompleted,
  ])

  useEffect(() => {
    if (!billingMethod) return
    const state = codexIntegration.data?.state
    if (state === "connected_chatgpt" || state === "connected_api_key") {
      setCodexOnboardingCompleted(true)
    } else if (state === "not_logged_in") {
      setCodexOnboardingCompleted(false)
    }
  }, [billingMethod, codexIntegration.data?.state, setCodexOnboardingCompleted])

  if (!billingMethod) {
    if (isLoadingCliConfig) return <ProviderCheckPage />
    return <BillingMethodPage />
  }

  const claudeSubscriptionConnected = claudeIntegration.data?.isConnected === true
  const codexState = codexIntegration.data?.state
  const codexMethodConnected =
    billingMethod === "codex-subscription"
      ? codexState === "connected_chatgpt"
      : billingMethod === "codex-api-key"
        ? codexState === "connected_api_key"
        : false

  const selectedProviderCheckPending =
    (billingMethod === "claude-subscription" && claudeIntegration.isLoading) ||
    ((billingMethod === "api-key" || billingMethod === "custom-model") &&
      customClaudeCredential.isLoading) ||
    ((billingMethod === "codex-subscription" || billingMethod === "codex-api-key") &&
      codexIntegration.isLoading)

  if (selectedProviderCheckPending) return <ProviderCheckPage />

  const claudeStatusFallback = claudeIntegration.isError && anthropicOnboardingCompleted
  if (
    billingMethod === "claude-subscription" &&
    !claudeSubscriptionConnected &&
    !claudeStatusFallback
  ) {
    return <BillingMethodPage />
  }

  if (
    (billingMethod === "codex-subscription" || billingMethod === "codex-api-key") &&
    !codexMethodConnected &&
    !(codexIntegration.isError && codexOnboardingCompleted)
  ) {
    return <BillingMethodPage />
  }

  if (
    (billingMethod === "api-key" || billingMethod === "custom-model") &&
    !customClaudeConnected &&
    !(customClaudeCredential.isError && !customClaudeCredential.data && apiKeyOnboardingCompleted)
  ) {
    return <BillingMethodPage />
  }

  if (featureVisibility.isLoading) return <ProviderCheckPage />

  if (
    featureVisibility.isError ||
    !featureVisibility.data ||
    featureVisibility.data.status === "repair-required"
  ) {
    return <FeatureVisibilityCheckPage retry={() => void featureVisibility.refetch()} />
  }

  if (featureVisibility.data.status === "pending-onboarding" || rerunFeatureVisibilityGuide) {
    return (
      <FeatureVisibilityOnboardingPage
        revision={featureVisibility.data.revision}
        visibility={featureVisibility.data.visibility}
        onApply={async (input) => {
          const applied = await applyFeatureVisibility.mutateAsync({
            profileKind: featureVisibilityProfileKind,
            ...input,
          })
          trpcUtils.featureVisibility.get.setData(
            { profileKind: featureVisibilityProfileKind },
            applied,
          )
          setRerunFeatureVisibilityGuide(false)
        }}
        onCancel={
          rerunFeatureVisibilityGuide ? () => setRerunFeatureVisibilityGuide(false) : undefined
        }
      />
    )
  }

  return <AgentsLayout />
}

function FeatureVisibilityCheckPage(props: { retry: () => void }) {
  return (
    <div className="flex h-screen w-screen items-center justify-center bg-background px-6 text-foreground">
      <div className="max-w-md rounded-xl border border-border p-6 text-center">
        <h1 className="text-base font-semibold">Feature visibility needs attention</h1>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          Flapstack kept every feature visible and did not replace the preference file. Retry after
          repairing or restoring it.
        </p>
        <button
          className="mt-5 h-8 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground"
          onClick={props.retry}
        >
          Retry
        </button>
      </div>
    </div>
  )
}

function ProviderCheckPage() {
  return (
    <div className="flex h-screen w-screen items-center justify-center bg-background text-sm text-muted-foreground">
      Checking local provider connections…
    </div>
  )
}

export function App() {
  useEffect(() => {
    return window.desktopApi?.onWorkbenchWindowCreationBlocked((failure) => {
      showWorkbenchWindowCreationFeedback(failure)
    })
  }, [])

  useEffect(() => {
    initAnalytics().catch(() => {
      console.warn("[Analytics] Could not initialize consented analytics.")
    })
    const removeConsentListener = window.desktopApi?.onAnalyticsConsentChanged((consentGranted) => {
      syncAnalyticsConsent(consentGranted).catch(() => {
        console.warn("[Analytics] Could not sync consent.")
      })
    })

    return () => {
      removeConsentListener?.()
      shutdown().catch(() => {
        console.warn("[Analytics] Could not shut down analytics.")
      })
    }
  }, [])

  return (
    <WindowProvider>
      <JotaiProvider store={appStore}>
        <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
          <VSCodeThemeProvider>
            <TooltipProvider delayDuration={100}>
              <TRPCProvider>
                <div
                  data-agents-page
                  data-tour="workspace"
                  className="h-screen w-screen bg-background text-foreground overflow-hidden"
                >
                  <AppContent />
                </div>
                <ThemedToaster />
                <McpApprovalBridge />
                <McpExternalMutationRefreshBridge />
                <DevTestControlBridge />
              </TRPCProvider>
            </TooltipProvider>
          </VSCodeThemeProvider>
        </ThemeProvider>
      </JotaiProvider>
    </WindowProvider>
  )
}
