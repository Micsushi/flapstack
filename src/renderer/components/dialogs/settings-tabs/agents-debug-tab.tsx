import { useState, useEffect } from "react"
import { useAtom } from "jotai"
import { Button } from "../../ui/button"
import { Switch } from "../../ui/switch"
import { trpc } from "../../../lib/trpc"
import { toast } from "sonner"
import { Copy, FolderOpen, RefreshCw, Terminal, Check, WifiOff, FileJson } from "lucide-react"
import { showMessageJsonAtom } from "../../../features/agents/atoms"
import { useIsNarrowScreen } from "./use-is-narrow-screen"

export function AgentsDebugTab() {
  const [copiedPath, setCopiedPath] = useState(false)
  const [copiedInfo, setCopiedInfo] = useState(false)
  const [showMessageJson, setShowMessageJson] = useAtom(showMessageJsonAtom)
  const isNarrowScreen = useIsNarrowScreen()

  const isDev = import.meta.env.DEV

  const {
    data: systemInfo,
    isLoading: isLoadingSystem,
    isFetching: isFetchingSystem,
    error: systemError,
    refetch: refetchSystem,
  } = trpc.debug.getSystemInfo.useQuery()

  const {
    data: offlineSimulation,
    isFetching: isFetchingOfflineSimulation,
    error: offlineSimulationError,
    refetch: refetchOfflineSimulation,
  } = trpc.debug.getOfflineSimulation.useQuery()
  const refreshOfflineSimulation = () => {
    void refetchOfflineSimulation().catch(() =>
      toast.error("Could not refresh offline simulation status."),
    )
  }
  const setOfflineSimulationMutation = trpc.debug.setOfflineSimulation.useMutation({
    onSuccess: (data) => {
      refreshOfflineSimulation()
      toast.success(data.enabled ? "Offline simulation enabled" : "Offline simulation disabled", {
        description: data.enabled
          ? "App will behave as if offline"
          : "Network detection restored to normal",
      })
    },
    onError: (error) => toast.error(error.message),
  })

  const {
    data: dbStats,
    isLoading: isLoadingDb,
    isFetching: isFetchingDb,
    error: dbError,
    refetch: refetchDb,
  } = trpc.debug.getDbStats.useQuery()

  const clearChatsMutation = trpc.debug.clearChats.useMutation({
    onSuccess: () => {
      toast.success("All chats cleared")
      void refetchDb().catch(() => toast.error("Could not refresh database statistics."))
    },
    onError: (error) => toast.error(error.message),
  })

  const clearAllDataMutation = trpc.debug.clearAllData.useMutation({
    onSuccess: () => {
      toast.success("All data cleared. Reloading...")
      setTimeout(() => window.location.reload(), 500)
    },
    onError: (error) => toast.error(error.message),
  })

  const logoutMutation = trpc.debug.logout.useMutation({
    onSuccess: () => {
      toast.success("Logged out. Reloading...")
      setTimeout(() => window.location.reload(), 500)
    },
    onError: (error) => toast.error(error.message),
  })

  const openFolderMutation = trpc.debug.openUserDataFolder.useMutation({
    onError: (error) => toast.error(error.message),
  })

  const handleCopyPath = async () => {
    if (systemInfo?.userDataPath) {
      await navigator.clipboard.writeText(systemInfo.userDataPath)
      setCopiedPath(true)
      setTimeout(() => setCopiedPath(false), 2000)
    }
  }

  const handleCopyDebugInfo = async () => {
    const info = {
      ...systemInfo,
      dbStats,
      timestamp: new Date().toISOString(),
    }
    await navigator.clipboard.writeText(JSON.stringify(info, null, 2))
    setCopiedInfo(true)
    toast.success("Debug info copied to clipboard")
    setTimeout(() => setCopiedInfo(false), 2000)
  }

  const handleOpenDevTools = () => {
    const desktopApi = window.desktopApi
    if (!desktopApi?.toggleDevTools) return
    void desktopApi.toggleDevTools().catch(() => toast.error("Could not open DevTools."))
  }

  const isLoading = isLoadingSystem || isLoadingDb
  const isRefreshing = isFetchingSystem || isFetchingDb || isFetchingOfflineSimulation
  const retryDiagnostics = () => {
    void Promise.all([refetchSystem(), refetchDb()]).catch(() =>
      toast.error("Could not refresh debug information."),
    )
  }

  return (
    <div className="p-6 space-y-6">
      {!isNarrowScreen && (
        <div>
          <h3 className="text-lg font-semibold mb-1">Debug</h3>
          <p className="text-sm text-muted-foreground">System information and developer tools</p>
        </div>
      )}

      {(systemError || dbError) && (
        <div className="flex items-start justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3">
          <p className="text-sm text-destructive" role="alert">
            Debug information unavailable:{" "}
            {systemError?.message ?? dbError?.message ?? "Unknown error"}
          </p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0"
            disabled={isRefreshing}
            onClick={retryDiagnostics}
          >
            <RefreshCw className="mr-2 h-3.5 w-3.5" aria-hidden="true" /> Retry diagnostics
          </Button>
        </div>
      )}

      <div className="space-y-3">
        <h4 className="text-sm font-medium text-muted-foreground uppercase tracking-wide">
          System Info
        </h4>
        <div className="rounded-lg border bg-muted/30 divide-y">
          <InfoRow
            label="Version"
            value={systemInfo?.version}
            isLoading={isLoadingSystem}
            unavailable={Boolean(systemError)}
          />
          <InfoRow
            label="Platform"
            value={systemInfo ? `${systemInfo.platform} (${systemInfo.arch})` : undefined}
            isLoading={isLoadingSystem}
            unavailable={Boolean(systemError)}
          />
          <InfoRow
            label="Dev Mode"
            value={systemInfo?.isDev ? "Yes" : "No"}
            isLoading={isLoadingSystem}
            unavailable={Boolean(systemError)}
          />
          <InfoRow
            label="Protocol"
            value={systemInfo?.protocolRegistered ? "Registered" : "Not registered"}
            isLoading={isLoadingSystem}
            unavailable={Boolean(systemError)}
            status={systemInfo?.protocolRegistered ? "success" : "warning"}
          />
          <div className="flex items-center justify-between p-3">
            <span className="text-sm text-muted-foreground">userData</span>
            <div className="flex items-center gap-2">
              <span className="text-sm font-mono truncate max-w-[200px]">
                {isLoadingSystem
                  ? "..."
                  : systemError
                    ? "Unavailable"
                    : (systemInfo?.userDataPath ?? "-")}
              </span>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6"
                onClick={() => {
                  void handleCopyPath().catch(() =>
                    toast.error("Could not copy the userData path."),
                  )
                }}
                disabled={!systemInfo?.userDataPath || Boolean(systemError)}
              >
                {copiedPath ? (
                  <Check className="h-3 w-3 text-green-500" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
              </Button>
            </div>
          </div>
        </div>
      </div>

      <div className="space-y-3">
        <h4 className="text-sm font-medium text-muted-foreground uppercase tracking-wide">
          Database
        </h4>
        <div className="rounded-lg border bg-muted/30 divide-y">
          <InfoRow
            label="Projects"
            value={dbStats?.projects?.toString()}
            isLoading={isLoadingDb}
            unavailable={Boolean(dbError)}
          />
          <InfoRow
            label="Chats"
            value={dbStats?.chats?.toString()}
            isLoading={isLoadingDb}
            unavailable={Boolean(dbError)}
          />
          <InfoRow
            label="Sub-chats"
            value={dbStats?.subChats?.toString()}
            isLoading={isLoadingDb}
            unavailable={Boolean(dbError)}
          />
        </div>
      </div>

      {isDev && (
        <div className="space-y-3">
          <h4 className="text-sm font-medium text-muted-foreground uppercase tracking-wide">
            Developer Tools
          </h4>
          <div className="rounded-lg border bg-muted/30 divide-y">
            {offlineSimulationError && (
              <div className="flex items-start justify-between gap-2 p-3">
                <p className="text-xs text-destructive" role="alert">
                  Offline simulation state unavailable: {offlineSimulationError.message}
                </p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="shrink-0"
                  disabled={isFetchingOfflineSimulation}
                  onClick={refreshOfflineSimulation}
                >
                  <RefreshCw className="mr-2 h-3.5 w-3.5" aria-hidden="true" /> Retry
                </Button>
              </div>
            )}
            <div className="flex items-center justify-between p-3">
              <div className="flex items-center gap-2">
                <WifiOff className="h-4 w-4 text-muted-foreground" />
                <div>
                  <span className="text-sm">Simulate Offline</span>
                  <p className="text-xs text-muted-foreground">
                    Test offline mode without disconnecting
                  </p>
                </div>
              </div>
              <Switch
                checked={offlineSimulation?.enabled ?? false}
                onCheckedChange={(enabled) => setOfflineSimulationMutation.mutate({ enabled })}
                disabled={
                  setOfflineSimulationMutation.isPending ||
                  isFetchingOfflineSimulation ||
                  Boolean(offlineSimulationError)
                }
              />
            </div>
            <div className="flex items-center justify-between p-3">
              <div className="flex items-center gap-2">
                <FileJson className="h-4 w-4 text-muted-foreground" />
                <div>
                  <span className="text-sm">Show Message JSON</span>
                  <p className="text-xs text-muted-foreground">
                    Display raw JSON below each message in chat
                  </p>
                </div>
              </div>
              <Switch checked={showMessageJson} onCheckedChange={setShowMessageJson} />
            </div>
          </div>
        </div>
      )}

      <div className="space-y-3">
        <h4 className="text-sm font-medium text-muted-foreground uppercase tracking-wide">
          Quick Actions
        </h4>
        <div className="grid grid-cols-2 gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => openFolderMutation.mutate()}
            disabled={openFolderMutation.isPending}
          >
            <FolderOpen className="h-4 w-4 mr-2" />
            Open userData
          </Button>
          <Button variant="outline" size="sm" onClick={handleOpenDevTools}>
            <Terminal className="h-4 w-4 mr-2" />
            DevTools
          </Button>
          <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
            <RefreshCw className="h-4 w-4 mr-2" />
            Reload
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              void handleCopyDebugInfo().catch(() =>
                toast.error("Could not copy debug information."),
              )
            }}
            disabled={isLoading}
          >
            {copiedInfo ? (
              <Check className="h-4 w-4 mr-2 text-green-500" />
            ) : (
              <Copy className="h-4 w-4 mr-2" />
            )}
            Copy Info
          </Button>
        </div>
      </div>

      <div className="space-y-3">
        <h4 className="text-sm font-medium text-muted-foreground uppercase tracking-wide">
          Toast Testing
        </h4>
        <div className="grid grid-cols-2 gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              toast.info("Cancelation sent", {
                description: "Sent to John Smith",
                action: {
                  label: "Undo",
                  onClick: () => toast("Undone!"),
                },
              })
            }
          >
            Info + Undo
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => toast.success("Success!", { description: "Operation completed" })}
          >
            Success
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => toast.error("Error", { description: "Something went wrong" })}
          >
            Error
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => toast("Default toast", { description: "This is a description" })}
          >
            Default
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const id = toast.loading("Loading...", { description: "Please wait" })
              setTimeout(() => toast.dismiss(id), 3000)
            }}
          >
            Loading
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const id = toast.loading("Processing...")
              setTimeout(() => {
                toast.success("Done!", { id })
              }, 2000)
            }}
          >
            Promise
          </Button>
        </div>
      </div>

      <div className="space-y-3">
        <h4 className="text-sm font-medium text-muted-foreground uppercase tracking-wide">
          Data Management
        </h4>
        <div className="grid grid-cols-3 gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (confirm("Clear all chats? Projects will be kept.")) {
                clearChatsMutation.mutate()
              }
            }}
            disabled={clearChatsMutation.isPending}
          >
            {clearChatsMutation.isPending ? "..." : "Clear Chats"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (confirm("Logout? You will need to sign in again.")) {
                logoutMutation.mutate()
              }
            }}
            disabled={logoutMutation.isPending}
          >
            {logoutMutation.isPending ? "..." : "Logout"}
          </Button>
          <Button
            variant="destructive"
            size="sm"
            onClick={() => {
              if (confirm("Reset everything? This will clear all data and log you out.")) {
                clearAllDataMutation.mutate()
              }
            }}
            disabled={clearAllDataMutation.isPending}
          >
            {clearAllDataMutation.isPending ? "..." : "Reset All"}
          </Button>
        </div>
      </div>
    </div>
  )
}

function InfoRow({
  label,
  value,
  isLoading,
  unavailable,
  status,
}: {
  label: string
  value?: string
  isLoading?: boolean
  unavailable?: boolean
  status?: "success" | "warning" | "error"
}) {
  return (
    <div className="flex items-center justify-between p-3">
      <span className="text-sm text-muted-foreground">{label}</span>
      <span
        className={`text-sm font-medium ${
          status === "success"
            ? "text-green-500"
            : status === "warning"
              ? "text-yellow-500"
              : status === "error"
                ? "text-red-500"
                : ""
        }`}
      >
        {isLoading ? "..." : unavailable ? "Unavailable" : (value ?? "-")}
      </span>
    </div>
  )
}
