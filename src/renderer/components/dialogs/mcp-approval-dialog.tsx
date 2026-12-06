"use client"

import { useAtom, useStore } from "jotai"
import { useRef } from "react"
import { Shield } from "lucide-react"
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogBody,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
} from "../ui/alert-dialog"
import { Button } from "../ui/button"
import { trpc } from "../../lib/trpc"
import { toast } from "sonner"
import {
  mcpApprovalDialogOpenAtom,
  pendingMcpApprovalsAtom,
  type PendingMcpApproval,
} from "../../lib/atoms"

export function McpApprovalDialog() {
  const [isOpen, setIsOpen] = useAtom(mcpApprovalDialogOpenAtom)
  const [pendingApprovals, setPendingApprovals] = useAtom(pendingMcpApprovalsAtom)
  const store = useStore()
  const submitting = useRef(false)

  const approveMutation = trpc.claudeSettings.approvePluginMcpServer.useMutation()
  const approveAllMutation = trpc.claudeSettings.approveAllPluginMcpServers.useMutation()
  const isApproving = approveMutation.isPending || approveAllMutation.isPending

  const currentApproval = pendingApprovals[0]

  const dismissApprovals = (requests: PendingMcpApproval[]) => {
    const remaining = store
      .get(pendingMcpApprovalsAtom)
      .filter((approval) => !requests.includes(approval))
    setPendingApprovals(remaining)
    if (remaining.length === 0) setIsOpen(false)
  }

  const isCurrentApproval = () => store.get(pendingMcpApprovalsAtom)[0] === currentApproval

  const requestApproval = (approve: () => Promise<void>) => {
    if (!currentApproval || submitting.current || !isCurrentApproval()) return
    submitting.current = true
    const run = async () => {
      try {
        await approve()
      } finally {
        submitting.current = false
      }
    }
    void run().catch(() => toast.error("Could not finish the MCP server approval"))
  }

  const handleAllow = async () => {
    if (!currentApproval) return

    try {
      await approveMutation.mutateAsync({
        identifier: currentApproval.identifier,
      })
      toast.success("MCP server approved", {
        description: currentApproval.serverName,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to approve"
      toast.error(message)
    }

    dismissApprovals([currentApproval])
  }

  const handleAllowAll = async () => {
    if (!currentApproval) return

    const samePlugin = pendingApprovals.filter(
      (a) => a.pluginSource === currentApproval.pluginSource,
    )
    const currentQueue = store.get(pendingMcpApprovalsAtom)
    if (!samePlugin.every((approval) => currentQueue.includes(approval))) return

    try {
      await approveAllMutation.mutateAsync({
        pluginSource: currentApproval.pluginSource,
        serverNames: samePlugin.map((a) => a.serverName),
      })
      toast.success("All MCP servers approved", {
        description: `${samePlugin.length} server(s) from ${currentApproval.pluginSource}`,
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to approve"
      toast.error(message)
    }

    dismissApprovals(samePlugin)
  }

  const handleDeny = () => {
    if (!currentApproval || submitting.current || !isCurrentApproval()) return
    dismissApprovals([currentApproval])
  }

  if (!currentApproval) return null

  const config = currentApproval.config
  const url = config.url as string | undefined
  const command = config.command as string | undefined
  const args = config.args as string[] | undefined

  return (
    <AlertDialog open={isOpen} onOpenChange={setIsOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <div className="flex items-center gap-3">
            <div className="flex items-center justify-center w-10 h-10 rounded-full bg-yellow-500/10">
              <Shield className="h-5 w-5 text-yellow-500" />
            </div>
            <div>
              <AlertDialogTitle>MCP Server Approval</AlertDialogTitle>
              <AlertDialogDescription>
                A plugin wants to connect to an MCP server
              </AlertDialogDescription>
            </div>
          </div>
        </AlertDialogHeader>

        <AlertDialogBody>
          <div className="space-y-3">
            <div className="rounded-md border border-border bg-muted/30 p-3 space-y-2">
              <div className="flex gap-2">
                <span className="text-xs text-muted-foreground w-14 shrink-0">Plugin</span>
                <span className="text-xs text-foreground font-medium">
                  {currentApproval.pluginSource}
                </span>
              </div>
              <div className="flex gap-2">
                <span className="text-xs text-muted-foreground w-14 shrink-0">Server</span>
                <span className="text-xs text-foreground font-mono">
                  {currentApproval.serverName}
                </span>
              </div>
              {command && (
                <div className="flex gap-2">
                  <span className="text-xs text-muted-foreground w-14 shrink-0">Command</span>
                  <span className="text-xs text-foreground font-mono break-all">
                    {command}
                    {args && args.length > 0 ? ` ${args.join(" ")}` : ""}
                  </span>
                </div>
              )}
              {url && (
                <div className="flex gap-2">
                  <span className="text-xs text-muted-foreground w-14 shrink-0">URL</span>
                  <span className="text-xs text-foreground font-mono break-all">{url}</span>
                </div>
              )}
            </div>

            {pendingApprovals.length > 1 && (
              <p className="text-[11px] text-muted-foreground text-center">
                +{pendingApprovals.length - 1} more approval
                {pendingApprovals.length - 1 !== 1 ? "s" : ""} pending
              </p>
            )}
          </div>
        </AlertDialogBody>

        <AlertDialogFooter>
          <Button variant="ghost" size="sm" onClick={handleDeny} disabled={isApproving}>
            Don't Allow
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => requestApproval(handleAllowAll)}
            disabled={isApproving}
          >
            Allow All
          </Button>
          <Button size="sm" onClick={() => requestApproval(handleAllow)} disabled={isApproving}>
            Allow
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
