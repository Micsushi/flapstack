import { useEffect, useRef, useState } from "react"
import {
  mobilePairingOfferSchema,
  type MobileSnapshotItem,
} from "../../../../shared/mobile-control"
import { trpc } from "../../../lib/trpc"
import { Button } from "../../ui/button"
import { Monitor } from "lucide-react"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select"
import { parseMobileConnectionLink } from "../../../../shared/mobile-connection-link"

type Clarification = Extract<MobileSnapshotItem, { kind: "agent-input" }>

function hostKey(host: { fingerprint: string; deviceId: string }) {
  return host.fingerprint + ":" + host.deviceId
}

function reportRemoteRefreshFailure() {
  console.warn("Could not refresh remote computer data")
}

export function RemoteComputerClientSection() {
  const utils = trpc.useUtils()
  const status = trpc.mobileClient.status.useQuery(undefined, {
    refetchInterval: 1000,
    refetchIntervalInBackground: false,
  })
  const hosts = trpc.mobileClient.hosts.useQuery()
  const [offerText, setOfferText] = useState("")
  const [label, setLabel] = useState("")
  const [confirmed, setConfirmed] = useState(false)
  const [selectedGrant, setSelectedGrant] = useState("")
  const [manualGrant, setManualGrant] = useState("")
  const requestedAccess = useRef("")
  const pairButton = useRef<HTMLButtonElement>(null)
  const refreshAccessButton = useRef<HTMLButtonElement>(null)
  const focusNewAccess = useRef("")
  const [error, setError] = useState("")
  const [operation, setOperation] = useState<"pair" | "connect" | "disconnect" | null>(null)
  const [now, setNow] = useState(Date.now)
  const operationPending = useRef(false)
  const refreshed = () => {
    operationPending.current = false
    void utils.mobileClient.status.invalidate().catch(reportRemoteRefreshFailure)
    setError("")
  }
  const failed = (error: { message: string }) => {
    operationPending.current = false
    setError(error.message)
  }
  const pair = trpc.mobileClient.pair.useMutation({
    onSuccess: (result) => {
      if (document.activeElement === document.body || document.activeElement === pairButton.current)
        focusNewAccess.current = result.host ? hostKey(result.host) : ""
      refreshed()
      void utils.mobileClient.hosts.invalidate().catch(reportRemoteRefreshFailure)
      setOfferText("")
      setSelectedGrant("")
      setManualGrant("")
      setConfirmed(false)
    },
    onError: failed,
  })
  const selectHost = trpc.mobileClient.selectHost.useMutation({
    onSuccess: () => {
      refreshed()
      setSelectedGrant("")
      setManualGrant("")
      setOfferText("")
      setConfirmed(false)
    },
    onError: failed,
  })
  const access = trpc.mobileClient.discoverAccess.useMutation()
  const discoverAccess = access.mutate
  const connect = trpc.mobileClient.connect.useMutation({ onSuccess: refreshed, onError: failed })
  const disconnect = trpc.mobileClient.disconnect.useMutation({
    onSuccess: refreshed,
    onError: failed,
  })
  let offer: ReturnType<typeof mobilePairingOfferSchema.parse> | null = null
  try {
    offer = parseMobileConnectionLink(offerText)
  } catch {}
  const expiresAt = offer?.expiresAt
  useEffect(() => {
    if (!expiresAt) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [expiresAt])
  const expired = !!offer && offer.expiresAt <= now
  const state = status.data
  const deviceId = state?.host?.deviceId
  const fingerprint = state?.host?.fingerprint
  const key = deviceId && fingerprint ? hostKey({ deviceId, fingerprint }) : ""
  const accessMatchesHost = Boolean(access.variables && hostKey(access.variables) === key)
  const grants = accessMatchesHost ? access.data : undefined
  const legacyHost = grants === null
  const refreshingAccess = accessMatchesHost && access.isPending
  const accessError = accessMatchesHost ? access.error : null
  const savedGrant = state?.host?.lastGrantId
  const chosenGrant = grants?.find(({ grantId }) => grantId === selectedGrant)?.grantId
  const grant =
    chosenGrant ??
    (grants?.length === 1 ? grants[0]?.grantId : undefined) ??
    (grants?.some(({ grantId }) => grantId === savedGrant) || !accessMatchesHost || legacyHost
      ? savedGrant
      : "") ??
    ""
  const busy =
    selectHost.isPending ||
    pair.isPending ||
    connect.isPending ||
    disconnect.isPending ||
    state?.busy
  const statusUnavailable = status.isLoading || Boolean(status.error)
  const current = state?.current && !status.error
  useEffect(() => {
    if (
      !deviceId ||
      !fingerprint ||
      savedGrant ||
      busy ||
      statusUnavailable ||
      current ||
      requestedAccess.current === key
    )
      return
    requestedAccess.current = key
    discoverAccess({ deviceId, fingerprint })
  }, [deviceId, fingerprint, key, savedGrant, busy, statusUnavailable, current, discoverAccess])
  useEffect(() => {
    if (!key || focusNewAccess.current !== key || busy) return
    focusNewAccess.current = ""
    if (document.activeElement === document.body || document.activeElement === pairButton.current)
      refreshAccessButton.current?.focus()
  }, [key, busy])
  const connectionLabel = current
    ? "Connected"
    : state?.reconnecting
      ? "Reconnecting…"
      : busy
        ? "Connecting…"
        : "Offline"
  const connectToHost = (grantId: string) => {
    if (operationPending.current || !deviceId || !fingerprint || !grantId.trim()) return
    operationPending.current = true
    setOperation("connect")
    setError("")
    connect.mutate({ grantId: grantId.trim(), host: { deviceId, fingerprint } })
  }
  return (
    <section className="min-w-0 space-y-4 border-t pt-5" aria-label="Remote computer">
      <h2 className="text-sm font-semibold">Remote computer</h2>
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
              <Select
                value={state.host.fingerprint}
                disabled={busy || Boolean(state.pending)}
                onValueChange={(fingerprint) => {
                  setError("")
                  setOperation("connect")
                  selectHost.mutate({ fingerprint })
                }}
              >
                <SelectTrigger aria-label="Computer" className="h-8 w-auto">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {hosts.data.map((host) => (
                    <SelectItem key={host.fingerprint} value={host.fingerprint}>
                      {host.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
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
        </div>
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
        <div className="space-y-3">
          {state.host && (
            <div className="space-y-2 border-b pb-3">
              <h3 className="text-sm font-medium">Workspace access</h3>
              {refreshingAccess && (
                <p role="status" className="text-sm">
                  Checking access…
                </p>
              )}
              {accessError && (
                <p role="alert" className="text-sm text-destructive">
                  Could not check access. Confirm the computer is online and refresh.
                </p>
              )}
              {grants?.length === 0 && (
                <p role="status" className="text-sm">
                  Waiting for access. Choose this device and its projects on the host computer.
                </p>
              )}
              {grants && grants.length > 1 && (
                <label className="block space-y-1 text-sm">
                  Projects
                  <select
                    className="w-full min-w-0 rounded border bg-background px-3 py-2"
                    disabled={busy || refreshingAccess || Boolean(state.pending)}
                    value={grant}
                    onChange={(event) => setSelectedGrant(event.target.value)}
                  >
                    <option value="" disabled>
                      Choose access
                    </option>
                    {grants.map(({ grantId, label }) => (
                      <option key={grantId} value={grantId}>
                        {label || "Workspace access"}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {grants?.length === 1 && (
                <p className="break-words text-sm">{grants[0]?.label || "Workspace access"}</p>
              )}
              <div className="flex flex-wrap gap-2">
                {!current && !state.reconnecting && grant && (
                  <Button
                    size="sm"
                    disabled={
                      busy || refreshingAccess || Boolean(state.pending) || statusUnavailable
                    }
                    onClick={() => connectToHost(grant)}
                  >
                    {state.error ? "Try again" : "Connect"}
                  </Button>
                )}
                <Button
                  ref={refreshAccessButton}
                  size="sm"
                  variant="outline"
                  aria-disabled={busy || refreshingAccess || statusUnavailable}
                  onClick={() => {
                    if (!deviceId || !fingerprint || busy || refreshingAccess || statusUnavailable)
                      return
                    requestedAccess.current = key
                    discoverAccess({ deviceId, fingerprint })
                  }}
                >
                  Refresh access
                </Button>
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
              {!current && !state.reconnecting && legacyHost && (
                <details className="space-y-2 text-sm">
                  <summary className="cursor-pointer">Use a grant ID from an older host</summary>
                  <label className="block space-y-1">
                    Workspace grant ID
                    <input
                      className="w-full rounded border bg-background px-3 py-2"
                      disabled={busy || Boolean(state.pending)}
                      value={manualGrant}
                      onChange={(event) => setManualGrant(event.target.value)}
                      maxLength={200}
                    />
                  </label>
                  <Button
                    size="sm"
                    disabled={
                      !manualGrant.trim() ||
                      busy ||
                      refreshingAccess ||
                      Boolean(state.pending) ||
                      statusUnavailable
                    }
                    onClick={() => connectToHost(manualGrant)}
                  >
                    Connect with grant ID
                  </Button>
                </details>
              )}
            </div>
          )}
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
            Paste link
            <textarea
              className="w-full rounded border bg-background px-3 py-2 font-mono text-xs"
              rows={3}
              disabled={busy}
              value={offerText}
              onChange={(event) => {
                setOfferText(event.target.value)
                setConfirmed(false)
              }}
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
                Address and fingerprint match
              </label>
            </div>
          )}
          <Button
            ref={pairButton}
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
              {expired ? "Link expired" : "Invalid link"}
            </p>
          )}
        </div>
      )}
      {state?.host && (
        <div className="space-y-3">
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
      void utils.mobileClient.status.invalidate().catch(reportRemoteRefreshFailure)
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
