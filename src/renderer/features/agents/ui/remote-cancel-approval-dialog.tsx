import { useEffect, useState } from "react"
import { Button } from "../../../components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../../components/ui/dialog"
import { trpc, trpcClient } from "../../../lib/trpc"

export function RemoteCancelApprovalDialog({
  chat,
  title,
  onClose,
  returnFocus,
}: {
  chat: { chatId: string; subChatId: string }
  title: string
  onClose: () => void
  returnFocus: () => void
}) {
  const options = trpc.mobileBridge.runCancelOptions.useQuery(chat, {
    refetchOnMount: "always",
    refetchInterval: 2000,
    refetchIntervalInBackground: false,
  })
  const current = options.data

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-w-[min(28rem,calc(100%-2rem))] overflow-y-auto"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (document.activeElement === document.body) returnFocus()
        }}
      >
        <DialogHeader className="min-w-0 pr-6 text-left">
          <DialogTitle>Approve remote cancel</DialogTitle>
          <DialogDescription className="break-words">{title}</DialogDescription>
        </DialogHeader>
        {options.isError ? (
          <div className="space-y-2 text-sm">
            <p role="alert">Could not check the run and paired devices.</p>
            <Button variant="outline" onClick={() => void options.refetch()}>
              Check again
            </Button>
          </div>
        ) : current?.state === "ready" ? (
          <CancelTokenForm
            key={`${current.target.id}:${current.target.version}`}
            chat={chat}
            options={current}
            refresh={() => void options.refetch()}
          />
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {current?.state === "bridge-off"
              ? "Start the bridge in Settings → Workspace & Extensions → Mobile Companion."
              : current?.state === "no-run"
                ? "Open a chat with one running run to approve remote cancel."
                : current?.state === "no-device"
                  ? "No paired device can cancel this run. Review access in Mobile Companion settings."
                  : "Checking this run and its paired devices…"}
          </p>
        )}
      </DialogContent>
    </Dialog>
  )
}

function CancelTokenForm({
  chat,
  options,
  refresh,
}: {
  chat: { chatId: string; subChatId: string }
  options: {
    target: { id: string; version: number; startedAt: number }
    devices: { deviceId: string; name: string; scopeVersion: number }[]
  }
  refresh: () => void
}) {
  const [deviceKey, setDeviceKey] = useState("")
  const [issued, setIssued] = useState<{
    token: string
    expiresAt: number
    deviceKey: string
  }>()
  const [issuing, setIssuing] = useState(false)
  const [notice, setNotice] = useState("")
  const device = options.devices.find(
    (candidate) => `${candidate.deviceId}:${candidate.scopeVersion}` === deviceKey,
  )
  const token = device && issued?.deviceKey === deviceKey ? issued : undefined
  const canIssue = Boolean(device && !issuing && !token)

  useEffect(() => {
    if (!issued) return
    if (!token) {
      setIssued(undefined)
      return
    }
    const timer = setTimeout(
      () => {
        setIssued(undefined)
        setNotice("The token expired. Create a new token if you still need to cancel this run.")
      },
      Math.max(0, issued.expiresAt - Date.now()),
    )
    return () => clearTimeout(timer)
  }, [issued, token])

  const issue = async () => {
    if (!device || !canIssue) return
    setIssuing(true)
    setNotice("")
    try {
      const result = await trpcClient.mobileBridge.createStepUpToken.mutate({
        deviceId: device.deviceId,
        action: "run.cancel",
        target: { kind: "run", id: options.target.id, version: options.target.version },
        runCancelScope: { ...chat, scopeVersion: device.scopeVersion },
      })
      setIssued({ ...result, deviceKey })
    } catch {
      setNotice("Could not create a token. Check the current run and the device’s access.")
      refresh()
    } finally {
      setIssuing(false)
    }
  }

  return (
    <div className="min-w-0 space-y-3 text-sm">
      <p className="text-muted-foreground">
        Run started at {new Date(options.target.startedAt).toLocaleTimeString()}. The selected
        device can use the token once within two minutes to confirm Cancel run.
      </p>
      <label className="block space-y-1.5">
        <span className="font-medium">Paired device</span>
        <select
          className="h-9 w-full rounded-md border border-input bg-background px-2 disabled:opacity-50"
          value={device ? deviceKey : ""}
          disabled={issuing}
          onChange={(event) => {
            setDeviceKey(event.target.value)
            setIssued(undefined)
            setNotice("")
          }}
        >
          <option value="">Choose a device</option>
          {options.devices.map((candidate) => (
            <option
              key={candidate.deviceId}
              value={`${candidate.deviceId}:${candidate.scopeVersion}`}
            >
              {options.devices.some((other) => other !== candidate && other.name === candidate.name)
                ? `${candidate.name} (${candidate.deviceId})`
                : candidate.name}
            </option>
          ))}
        </select>
      </label>
      <Button
        className="aria-disabled:opacity-50"
        aria-disabled={!canIssue}
        aria-busy={issuing}
        onClick={() => void issue()}
      >
        {issuing ? "Creating token…" : "Create one-time token"}
      </Button>
      {notice && <p role="status">{notice}</p>}
      {token && (
        <div className="space-y-1.5">
          <p role="status">Enter this token directly in Cancel run on the selected device.</p>
          <code className="block select-text break-all rounded-md bg-muted p-2">{token.token}</code>
        </div>
      )}
    </div>
  )
}
