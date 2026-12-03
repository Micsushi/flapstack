import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react"
import {
  mobilePairingOfferSchema,
  type MobileSnapshotItem,
  type MobileSnapshotEnvelope,
} from "../../../../shared/mobile-control"
import { trpc } from "../../../lib/trpc"
import { Button } from "../../ui/button"
import { Dialog, DialogContent, DialogTitle } from "../../ui/dialog"
import { ArrowUp, FolderGit2, Monitor } from "lucide-react"
import { parseMobileConnectionLink } from "../../../../shared/mobile-connection-link"

type Clarification = Extract<MobileSnapshotItem, { kind: "agent-input" }>
const remoteSelect = "block h-9 w-full min-w-0 rounded-md border border-input bg-background px-2"

export function RemoteProjectRows({
  hostName,
  hostKey,
  projects,
  onOpen,
}: {
  hostName: string
  hostKey: string
  projects: { id: string; name: string }[]
  onOpen: (button: HTMLButtonElement) => void
}) {
  if (!projects.length) return null
  return (
    <ul aria-label={`Projects on ${hostName}`} className="space-y-0.5">
      {projects.map(({ id, name }) => (
        <li key={id}>
          <button
            type="button"
            aria-label={`Open ${name} on ${hostName}`}
            title={`${name} · ${hostName}`}
            className="flex min-h-8 w-full items-center gap-2 rounded-md px-2 text-left text-sm hover:bg-accent"
            onClick={(event) => {
              try {
                const key = "remote-workspace:" + hostKey
                const previous: unknown = JSON.parse(localStorage.getItem(key) ?? "null")
                if (!Array.isArray(previous) || previous[0] !== id)
                  localStorage.setItem(key, JSON.stringify([id, "", ""]))
              } catch {
                // The workspace picker is still usable when storage is unavailable.
              }
              onOpen(event.currentTarget)
            }}
          >
            <FolderGit2 aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">{name}</span>
            <span className="max-w-[40%] truncate text-xs text-muted-foreground">{hostName}</span>
            <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
          </button>
        </li>
      ))}
    </ul>
  )
}

export function RemoteWorkspacesDialog({
  open,
  onOpenChange,
  returnFocus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  returnFocus?: () => HTMLElement | null
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[85vh] w-[calc(100%-2rem)] max-w-2xl overflow-auto"
        aria-describedby={undefined}
        onCloseAutoFocus={(event) => {
          const target = returnFocus?.()
          if (!target?.isConnected) return
          event.preventDefault()
          target.focus()
        }}
      >
        <DialogTitle className="sr-only">Remote workspaces</DialogTitle>
        {open && <RemoteComputerClientSection workspaceView />}
      </DialogContent>
    </Dialog>
  )
}

export function RemoteComputerClientSection({
  workspaceView = false,
}: {
  workspaceView?: boolean
}) {
  const utils = trpc.useUtils()
  const status = trpc.mobileClient.status.useQuery(undefined, {
    refetchInterval: 1000,
    refetchIntervalInBackground: false,
  })
  const hosts = trpc.mobileClient.hosts.useQuery()
  const [offerText, setOfferText] = useState("")
  const [label, setLabel] = useState("")
  const [confirmed, setConfirmed] = useState(false)
  const [enteredGrant, setGrant] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [error, setError] = useState("")
  const [operation, setOperation] = useState<"pair" | "connect" | "disconnect" | null>(null)
  const [now, setNow] = useState(Date.now)
  const operationPending = useRef(false)
  const refreshed = () => {
    operationPending.current = false
    void utils.mobileClient.status.invalidate()
    setError("")
  }
  const failed = (error: { message: string }) => {
    operationPending.current = false
    setError(error.message)
  }
  const { mutate: resumeSaved } = trpc.mobileClient.resumeSaved.useMutation({
    onSuccess: () => void utils.mobileClient.status.invalidate(),
    onError: failed,
  })
  useEffect(() => {
    if (!workspaceView) return
    const resume = () => resumeSaved()
    resume()
    window.addEventListener("focus", resume)
    window.addEventListener("online", resume)
    return () => {
      window.removeEventListener("focus", resume)
      window.removeEventListener("online", resume)
    }
  }, [resumeSaved, workspaceView])
  const pair = trpc.mobileClient.pair.useMutation({
    onSuccess: () => {
      refreshed()
      void utils.mobileClient.hosts.invalidate()
      setOfferText("")
      setGrant(null)
      setConfirmed(false)
      if (workspaceView) resumeSaved()
    },
    onError: failed,
  })
  const selectHost = trpc.mobileClient.selectHost.useMutation({
    onSuccess: () => {
      refreshed()
      setGrant(null)
      setOfferText("")
      setConfirmed(false)
      if (workspaceView) resumeSaved()
    },
    onError: failed,
  })
  const connect = trpc.mobileClient.connect.useMutation({ onSuccess: refreshed, onError: failed })
  const disconnect = trpc.mobileClient.disconnect.useMutation({
    onSuccess: refreshed,
    onError: failed,
  })
  let offer: ReturnType<typeof mobilePairingOfferSchema.parse> | null = null
  try {
    offer = parseMobileConnectionLink(offerText)
  } catch {
    /* Incomplete pasted offer. */
  }
  const expiresAt = offer?.expiresAt
  useEffect(() => {
    if (!expiresAt) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [expiresAt])
  const expired = !!offer && offer.expiresAt <= now
  const state = status.data
  const grant = enteredGrant ?? state?.host?.lastGrantId ?? ""
  const busy =
    selectHost.isPending ||
    pair.isPending ||
    connect.isPending ||
    disconnect.isPending ||
    state?.busy
  const statusUnavailable = status.isLoading || Boolean(status.error)
  const current = state?.current && !status.error
  const connectionLabel = current
    ? "Connected"
    : state?.reconnecting
      ? "Reconnecting…"
      : busy
        ? "Connecting…"
        : grant
          ? "Disconnected"
          : "Access needed"
  const connectToHost = () => {
    if (operationPending.current || !grant.trim()) return
    operationPending.current = true
    setOperation("connect")
    setError("")
    connect.mutate({ grantId: grant.trim() })
  }
  return (
    <section
      className={workspaceView ? "min-w-0 space-y-4" : "min-w-0 space-y-4 border-t pt-5"}
      aria-label="Remote computer"
    >
      {!workspaceView && <h2 className="text-sm font-semibold">Remote computer</h2>}
      {status.isLoading && (
        <p role="status" className="text-sm text-muted-foreground">
          Loading…
        </p>
      )}
      {state?.host && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 pr-6">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <Monitor aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            {hosts.data && hosts.data.length > 1 ? (
              <select
                aria-label="Computer"
                className="block min-w-0 max-w-full rounded border bg-background px-2 py-1 text-sm"
                value={state.host.fingerprint}
                disabled={busy || Boolean(state.pending)}
                onChange={(event) => {
                  setError("")
                  setOperation("connect")
                  selectHost.mutate({ fingerprint: event.target.value })
                }}
              >
                {hosts.data.map((host) => (
                  <option key={host.fingerprint} value={host.fingerprint}>
                    {host.label} · {new URL(host.endpoint).host}
                  </option>
                ))}
              </select>
            ) : (
              <p className="truncate text-sm font-medium" title={state.host.label}>
                {state.host.label}
              </p>
            )}
            <p
              role="status"
              className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"
            >
              {current && (
                <span aria-hidden="true" className="size-1.5 rounded-full bg-emerald-500" />
              )}
              {connectionLabel}
            </p>
          </div>
          {state.host.lastGrantId === grant && !current && !busy && !state.reconnecting && (
            <Button size="sm" disabled={statusUnavailable} onClick={connectToHost}>
              {state.error ? "Try again" : "Connect"}
            </Button>
          )}
        </div>
      )}
      {state?.host && current && state.snapshot && (
        <RemoteWorkspace
          key={JSON.stringify([state.host.fingerprint, state.host.deviceId, state.grantId])}
          host={state.host.label}
          selectionKey={JSON.stringify([
            state.host.fingerprint,
            state.host.deviceId,
            state.grantId,
          ])}
          hostKey={JSON.stringify([state.host.fingerprint, state.host.deviceId])}
          snapshot={state.snapshot}
          connectionId={state.connectionId}
          pending={Boolean(state.pending)}
          receipt={state.receipt}
          drafts={drafts}
          setDrafts={setDrafts}
        />
      )}
      {state?.pending && (
        <p role="status" className="text-sm">
          Sending…
        </p>
      )}
      {state?.receipt && state.receipt.status !== "completed" && (
        <p role="status" className="text-sm text-muted-foreground">
          {state.receipt.summary ?? `The host reported ${state.receipt.status} delivery.`}
        </p>
      )}
      {error && operation !== "pair" && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {!error && state?.error && !state.reconnecting && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
      {state && (
        <details
          className="space-y-3 border-t border-border/70 pt-2"
          key={state.host?.deviceId ?? "unpaired"}
          open={!state.host?.lastGrantId || undefined}
        >
          <summary className="cursor-pointer text-sm">
            {state.host
              ? state.host.lastGrantId
                ? "Connection settings"
                : "Set up access"
              : "Pair a computer"}
          </summary>
          {state.host && (
            <div className="space-y-2 border-b pb-3">
              <p className="break-all text-xs text-muted-foreground">{state.host.endpoint}</p>
              <label className="block space-y-1 text-sm">
                Workspace grant ID
                <input
                  className="w-full rounded border bg-background px-3 py-2"
                  disabled={busy || Boolean(state.pending)}
                  value={grant}
                  onChange={(event) => setGrant(event.target.value)}
                  maxLength={200}
                />
              </label>
              {!state.host.lastGrantId && (
                <p className="text-xs text-muted-foreground">
                  Share workspaces on the host, then paste its grant ID here.
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                {(!state.host.lastGrantId || grant.trim() !== state.host.lastGrantId) && (
                  <Button
                    size="sm"
                    disabled={!grant.trim() || busy || Boolean(state.pending) || statusUnavailable}
                    onClick={connectToHost}
                  >
                    {current ? "Apply grant" : "Connect"}
                  </Button>
                )}
                {(current || state.reconnecting) && (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={statusUnavailable || disconnect.isPending}
                    onClick={() => {
                      setOperation("disconnect")
                      setError("")
                      disconnect.mutate()
                    }}
                  >
                    Disconnect
                  </Button>
                )}
              </div>
            </div>
          )}
          {state.host && <p className="pt-1 text-sm font-medium">Pair another computer</p>}
          <label className="block space-y-1 text-sm">
            Computer label
            <input
              className="w-full rounded border bg-background px-3 py-2"
              disabled={busy}
              value={label}
              maxLength={120}
              onChange={(event) => setLabel(event.target.value)}
              placeholder="Office computer"
            />
          </label>
          <label className="block space-y-1 text-sm">
            Connection link
            <textarea
              className="w-full rounded border bg-background px-3 py-2 font-mono text-xs"
              rows={3}
              disabled={busy}
              value={offerText}
              onChange={(event) => {
                setOfferText(event.target.value)
                setConfirmed(false)
              }}
              placeholder="Paste the connection link copied from the host"
            />
          </label>
          {offer && (
            <div className="space-y-2 text-xs">
              <p className="break-all">Host: {offer.endpoint}</p>
              <p className="break-all">Certificate: {offer.certificateFingerprint}</p>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  disabled={busy || expired}
                  checked={confirmed}
                  onChange={(event) => setConfirmed(event.target.checked)}
                />
                I compared this address and fingerprint with the host computer.
              </label>
            </div>
          )}
          <Button
            disabled={!offer || expired || !confirmed || !label.trim() || busy || statusUnavailable}
            onClick={() => {
              if (!offer || offer.expiresAt <= Date.now() || operationPending.current) return
              operationPending.current = true
              setOperation("pair")
              setError("")
              pair.mutate({
                offer,
                label,
                confirmedEndpoint: new URL(offer.endpoint).origin,
                confirmedFingerprint: offer.certificateFingerprint,
              })
            }}
          >
            Pair computer
          </Button>
          {error && operation === "pair" && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {offerText.trim() && (!offer || expired) && (
            <p role="alert" className="text-sm text-destructive">
              {expired
                ? "This link expired. Copy a fresh connection link from the host."
                : "Paste a valid connection link copied from the host."}
            </p>
          )}
        </details>
      )}
      {state?.host && (
        <div className="space-y-3">
          {!workspaceView && current && (
            <details>
              <summary className="cursor-pointer text-sm">Granted resources</summary>
              <ul
                className="space-y-1 text-xs text-muted-foreground"
                aria-label="Scoped remote work"
              >
                {state.snapshot?.items
                  .filter((item) => item.kind !== "agent-input")
                  .map((item) => (
                    <li key={`${item.kind}:${item.id}`} className="break-all">
                      {item.kind}:{" "}
                      {"name" in item ? item.name : "label" in item ? item.label : item.id} ·{" "}
                      {item.id}
                      {"status" in item ? ` · ${item.status}` : ""}
                    </li>
                  ))}
              </ul>
            </details>
          )}
          {current &&
            state.snapshot?.items
              .filter((item): item is Clarification => item.kind === "agent-input")
              .map((item) => (
                <RemoteClarification
                  key={`${state.connectionId}:${item.id}:${item.version}`}
                  item={item}
                  connectionId={state.connectionId}
                  scopeVersion={state.snapshot!.scopeVersion}
                  host={state.host!.endpoint}
                  enabled={state.current && !status.error && !state.pending && !busy}
                  receipt={state.receipt?.targetId === item.id ? state.receipt : null}
                />
              ))}
        </div>
      )}
      {status.error && (
        <div className="flex items-center justify-between gap-3">
          <p role="alert" className="text-sm text-destructive">
            Remote computer status unavailable: {status.error.message}
          </p>
          <Button
            size="sm"
            variant="outline"
            disabled={status.isFetching}
            onClick={() => void status.refetch()}
          >
            Retry status
          </Button>
        </div>
      )}
    </section>
  )
}

function RemoteWorkspace({
  host,
  hostKey,
  selectionKey,
  snapshot,
  connectionId,
  pending,
  receipt,
  drafts,
  setDrafts,
}: {
  host: string
  hostKey: string
  selectionKey: string
  snapshot: MobileSnapshotEnvelope
  connectionId: string
  pending: boolean
  receipt: { action: string; commandId: string; status: string } | null
  drafts: Record<string, string>
  setDrafts: Dispatch<SetStateAction<Record<string, string>>>
}) {
  const utils = trpc.useUtils()
  const storageKey = "remote-workspace:" + hostKey
  const [restored] = useState(() => {
    try {
      const value: unknown = JSON.parse(
        localStorage.getItem(storageKey) ??
          sessionStorage.getItem("remote-workspace:" + selectionKey) ??
          "null",
      )
      if (
        Array.isArray(value) &&
        value.length === 3 &&
        value.every((id) => typeof id === "string") &&
        snapshot.items.some((item) => item.kind === "project" && item.id === value[0]) &&
        (!value[1] ||
          snapshot.items.some(
            (item) => item.kind === "chat" && item.projectId === value[0] && item.id === value[1],
          ))
      )
        return value as string[]
    } catch {
      /* Storage can be unavailable. */
    }
    return ["", "", ""]
  })
  const [projectId, setProjectId] = useState(restored[0]!)
  const [chatId, setChatId] = useState(restored[1]!)
  const [subChatId, setSubChatId] = useState(restored[2]!)
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify([projectId, chatId, subChatId]))
    } catch {
      /* Keep the in-memory selection. */
    }
  }, [storageKey, projectId, chatId, subChatId])
  const [before, setBefore] = useState<number>()
  const [harness, setHarness] = useState<"codex" | "claude-code">("codex")
  const [submission, setSubmission] = useState<{ id: string; key: string; text: string } | null>(
    null,
  )
  const projects = snapshot.items.filter((item) => item.kind === "project")
  const chats = snapshot.items.filter(
    (item) => item.kind === "chat" && item.projectId === projectId,
  )
  const project = projects.find((item) => item.id === projectId)
  const chat = chats.find((item) => item.id === chatId)
  const page = trpc.mobileClient.conversation.useQuery(
    { connectionId, chatId, subChatId: subChatId || undefined, before },
    {
      enabled: Boolean(chat),
      retry: false,
      refetchInterval: chat && !before ? 4000 : false,
      refetchIntervalInBackground: false,
    },
  )
  const target = chatId ? chat : project
  const selected = chat && page.data?.chatId === chat.id ? page.data : undefined
  const key = JSON.stringify([selectionKey, projectId, chatId, selected?.subChatId ?? ""])
  const message = drafts[key] ?? ""
  const sending = useRef(false)
  const send = trpc.mobileClient.chat.useMutation()
  useEffect(() => {
    if (!submission || receipt?.commandId !== submission.id) return
    if (receipt.status === "completed") {
      setDrafts((current) =>
        current[submission.key] === submission.text
          ? { ...current, [submission.key]: "" }
          : current,
      )
      if (receipt.action === "chat.create" && submission.key === key) {
        setChatId("mobile-" + submission.id)
        setSubChatId("")
        setBefore(undefined)
      }
      void utils.mobileClient.conversation.invalidate()
    }
    setSubmission(null)
  }, [receipt, submission, key, utils, setDrafts])
  const allowed =
    !snapshot.capabilities || snapshot.capabilities.includes(chatId ? "chat.send" : "chat.create")
  return (
    <section aria-label={`Workspaces on ${host}`} className="min-w-0 space-y-3">
      {projects.length === 0 && (
        <p className="text-sm text-muted-foreground">Share a project on {host}.</p>
      )}
      {projects.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="min-w-0 text-sm">
            <span className="sr-only">Project</span>
            <select
              className={remoteSelect}
              value={projectId}
              onChange={(e) => {
                setProjectId(e.target.value)
                setChatId("")
                setSubChatId("")
                setBefore(undefined)
              }}
            >
              <option value="">Choose a project</option>
              {projects.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          {project && (
            <label className="min-w-0 text-sm">
              <span className="sr-only">Chat</span>
              <select
                className={remoteSelect}
                value={chatId}
                onChange={(e) => {
                  setChatId(e.target.value)
                  setSubChatId("")
                  setBefore(undefined)
                }}
              >
                <option value="">New chat</option>
                {chats.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.kind === "chat" ? item.name : ""}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {project && (
        <>
          {selected && (
            <>
              {selected.conversations.length > 1 && (
                <label className="block space-y-1 text-sm">
                  <span className="sr-only">Conversation</span>
                  <select
                    className={remoteSelect}
                    value={selected.subChatId}
                    onChange={(e) => {
                      setSubChatId(e.target.value)
                      setBefore(undefined)
                    }}
                  >
                    {selected.conversations.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name || item.id}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div
                className="max-h-72 space-y-3 overflow-auto rounded-lg border bg-muted/25 p-3"
                aria-label="Remote transcript"
              >
                {selected.messages.map((item) => (
                  <p
                    key={item.id}
                    className={`whitespace-pre-wrap break-words text-sm ${item.role === "user" ? "rounded-md bg-muted px-2 py-1.5" : ""}`}
                  >
                    <span className="sr-only">
                      {item.role === "user" ? "You: " : "Assistant: "}
                    </span>
                    {item.text}
                  </p>
                ))}
              </div>
              {selected.before != null && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setBefore(selected.before ?? undefined)}
                >
                  Older messages
                </Button>
              )}
              {before != null && (
                <Button variant="outline" size="sm" onClick={() => setBefore(undefined)}>
                  Latest messages
                </Button>
              )}
              {selected.status === "failed" ? (
                <p role="alert" className="text-xs text-destructive">
                  Run failed
                </p>
              ) : selected.status === "running" || selected.status === "pending" ? (
                <p role="status" className="text-xs text-muted-foreground">
                  {selected.status === "running" ? "Running…" : "Queued"}
                </p>
              ) : null}
            </>
          )}
          {chat && page.isLoading && (
            <p role="status" className="text-sm text-muted-foreground">
              Loading chat…
            </p>
          )}
          {page.error && chat && (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <p role="alert">{page.error.message}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={page.isFetching}
                onClick={() => void page.refetch()}
              >
                Reload chat
              </Button>
            </div>
          )}
          {!allowed && <p className="text-sm text-muted-foreground">Read only</p>}
          {allowed && (
            <form
              className="space-y-2 rounded-lg border border-input p-2 focus-within:border-ring"
              onSubmit={(e) => {
                e.preventDefault()
                if (
                  !target ||
                  !message.trim() ||
                  sending.current ||
                  send.isPending ||
                  pending ||
                  submission ||
                  (chatId && !selected)
                )
                  return
                sending.current = true
                send.mutate(
                  {
                    connectionId,
                    scopeVersion: snapshot.scopeVersion,
                    targetId: target.id,
                    targetVersion: target.version,
                    confirmed: true,
                    action: selected
                      ? {
                          type: "chat.send",
                          subChatId: selected.subChatId,
                          message: message.trim(),
                        }
                      : { type: "chat.create", harness, message: message.trim() },
                  },
                  {
                    onSuccess(result) {
                      if (result.pending)
                        setSubmission({ id: result.pending.commandId, key, text: message })
                      void utils.mobileClient.status.invalidate()
                    },
                    onSettled() {
                      sending.current = false
                    },
                  },
                )
              }}
            >
              <textarea
                aria-label={`Message for ${host}`}
                placeholder={chat ? "Write a follow-up…" : "Message…"}
                rows={2}
                className="block min-h-12 w-full resize-y bg-transparent px-1 py-0.5 text-sm outline-none"
                maxLength={8000}
                value={message}
                onChange={(e) => {
                  const value = e.target.value
                  setDrafts((previous) => ({ ...previous, [key]: value }))
                }}
              />
              <div className="flex items-center justify-end gap-2">
                {!chatId && (
                  <select
                    aria-label="Agent"
                    className="mr-auto h-8 rounded-md bg-transparent px-1 text-xs hover:bg-muted"
                    value={harness}
                    onChange={(e) =>
                      setHarness(e.target.value === "codex" ? "codex" : "claude-code")
                    }
                  >
                    <option value="codex">Codex</option>
                    <option value="claude-code">Claude Code</option>
                  </select>
                )}
                <Button
                  type="submit"
                  size="icon"
                  className="size-8 rounded-full"
                  aria-label={`Send to ${host}`}
                  title={`Send to ${host}`}
                  disabled={
                    !target ||
                    !message.trim() ||
                    Boolean(chatId && !selected) ||
                    send.isPending ||
                    pending ||
                    Boolean(submission)
                  }
                >
                  <ArrowUp className="size-4" aria-hidden="true" />
                </Button>
              </div>
              {send.error && <p role="alert">{send.error.message}</p>}
            </form>
          )}
        </>
      )}
    </section>
  )
}

function RemoteClarification({
  item,
  connectionId,
  scopeVersion,
  host,
  enabled,
  receipt,
}: {
  item: Clarification
  connectionId: string
  scopeVersion: number
  host: string
  enabled: boolean
  receipt: { status: string; summary?: string } | null
}) {
  const utils = trpc.useUtils()
  const [answers, setAnswers] = useState<Record<string, string[]>>({})
  const [custom, setCustom] = useState<Record<string, string>>({})
  const [confirmed, setConfirmed] = useState(false)
  const submitted = useRef(false)
  const [sent, setSent] = useState(false)
  const answer = trpc.mobileClient.answer.useMutation({
    onSuccess: () => {
      setSent(true)
      setConfirmed(false)
      void utils.mobileClient.status.invalidate()
    },
    onError: () => {
      submitted.current = false
    },
  })
  useEffect(() => {
    if (!answer.isPending && !sent) submitted.current = false
  })
  return (
    <form
      className="space-y-3 border-t pt-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (!enabled || !confirmed || answer.isPending || submitted.current) return
        const merged = Object.fromEntries(
          item.questions.map((question) => [
            question.id,
            [
              ...(answers[question.id] ?? []),
              ...(custom[question.id]?.trim() ? [custom[question.id].trim()] : []),
            ],
          ]),
        )
        submitted.current = true
        answer.mutate({
          connectionId,
          scopeVersion,
          targetId: item.id,
          targetVersion: item.version,
          answers: merged,
          confirmed: true,
        })
      }}
    >
      <p className="break-all text-xs">
        {host} · Chat {item.chatId} · Run {item.runId} · Request {item.id}
      </p>
      {item.questions.map((question) => (
        <fieldset
          key={question.id}
          disabled={!enabled || answer.isPending || sent}
          className="space-y-2"
        >
          <legend className="text-sm font-medium">{question.question}</legend>
          {question.options.map((option) => (
            <label key={option} className="flex items-center gap-2 text-sm">
              <input
                type={question.multiSelect ? "checkbox" : "radio"}
                name={`${item.id}:${question.id}`}
                checked={(answers[question.id] ?? []).includes(option)}
                onChange={(event) => {
                  setConfirmed(false)
                  if (!question.multiSelect)
                    setCustom((previous) => ({ ...previous, [question.id]: "" }))
                  setAnswers((previous) => ({
                    ...previous,
                    [question.id]: question.multiSelect
                      ? event.target.checked
                        ? [...(previous[question.id] ?? []), option]
                        : (previous[question.id] ?? []).filter((value) => value !== option)
                      : [option],
                  }))
                }}
              />
              {option}
            </label>
          ))}
          {question.allowCustom && (
            <label className="block text-sm">
              Your answer
              <input
                className="w-full rounded border bg-background px-3 py-2"
                maxLength={4000}
                value={custom[question.id] ?? ""}
                onChange={(event) => {
                  setConfirmed(false)
                  if (!question.multiSelect)
                    setAnswers((previous) => ({ ...previous, [question.id]: [] }))
                  setCustom((previous) => ({ ...previous, [question.id]: event.target.value }))
                }}
              />
            </label>
          )}
        </fieldset>
      ))}
      <label className="flex items-start gap-2 text-xs">
        <input
          type="checkbox"
          disabled={!enabled || answer.isPending || sent}
          checked={confirmed}
          onChange={(event) => setConfirmed(event.target.checked)}
        />
        Send these answers to this exact host, chat and request.
      </label>
      <Button type="submit" disabled={!enabled || !confirmed || answer.isPending || sent}>
        Send answer
      </Button>
      {sent && (
        <p role="status" className="text-sm">
          {receipt
            ? `Host receipt: ${receipt.status}. ${receipt.summary || "Check the host before submitting another answer."}`
            : "Answer submitted. Waiting for the host receipt; do not send it again."}
        </p>
      )}
      {answer.error && (
        <p role="alert" className="text-sm text-destructive">
          {answer.error.message}
        </p>
      )}
    </form>
  )
}
