import { useEffect, useRef, useState } from "react"
import {
  mobilePairingOfferSchema,
  type MobileSnapshotItem,
  type MobileSnapshotEnvelope,
} from "../../../../shared/mobile-control"
import { trpc } from "../../../lib/trpc"
import { Button } from "../../ui/button"
import { parseMobileConnectionLink } from "../../../../shared/mobile-connection-link"

type Clarification = Extract<MobileSnapshotItem, { kind: "agent-input" }>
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
  const [enteredGrant, setGrant] = useState<string | null>(null)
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
  const pair = trpc.mobileClient.pair.useMutation({
    onSuccess: () => {
      refreshed()
      void utils.mobileClient.hosts.invalidate()
      setOfferText("")
      setGrant(null)
      setConfirmed(false)
    },
    onError: failed,
  })
  const selectHost = trpc.mobileClient.selectHost.useMutation({
    onSuccess: () => {
      refreshed()
      setGrant(null)
      setOfferText("")
      setConfirmed(false)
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
  return (
    <section className="space-y-4 border-t pt-5" aria-labelledby="remote-computer-heading">
      <div>
        <h2 id="remote-computer-heading" className="text-sm font-semibold">
          Remote computer
        </h2>
      </div>
      {hosts.data && hosts.data.length > 1 && (
        <label className="block text-sm">
          Computer
          <select
            className="ml-2 rounded border bg-background"
            value={state?.host?.fingerprint ?? ""}
            disabled={busy || Boolean(state?.pending)}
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
        </label>
      )}
      <details
        key={state?.host?.deviceId ?? "unpaired"}
        open={!state?.host || undefined}
        className="space-y-3"
      >
        <summary className="cursor-pointer text-sm">
          {state?.host ? "Pair another computer" : "Pair this computer"}
        </summary>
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
      {state?.host && (
        <div className="space-y-3">
          <p className="break-all text-sm">
            <strong>{state.host.label}</strong> · {state.host.endpoint}
          </p>
          <p className="break-all text-xs text-muted-foreground">
            Device: {state.host.deviceId}. Give this device a grant on the host, then enter its
            grant ID below.
          </p>
          <label className="block space-y-1 text-sm">
            Host authority grant
            <input
              className="w-full rounded border bg-background px-3 py-2"
              disabled={busy}
              value={grant}
              onChange={(event) => setGrant(event.target.value)}
              maxLength={200}
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <Button
              disabled={!grant.trim() || busy || statusUnavailable}
              onClick={() => {
                if (operationPending.current) return
                operationPending.current = true
                setOperation("connect")
                setError("")
                connect.mutate({ grantId: grant.trim() })
              }}
            >
              Connect
            </Button>
            <Button
              variant="outline"
              disabled={busy || statusUnavailable}
              onClick={() => {
                if (operationPending.current) return
                operationPending.current = true
                setOperation("disconnect")
                setError("")
                disconnect.mutate()
              }}
            >
              Disconnect
            </Button>
          </div>
          {error && operation !== "pair" && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <p role="status" className="text-sm">
            {state.current && !status.error
              ? "Connected · current host state"
              : "Offline or stale · reconnect to work on this computer"}
          </p>
          {state.current && !status.error && state.snapshot && (
            <RemoteWorkspace
              key={state.connectionId}
              host={state.host!.label}
              selectionKey={JSON.stringify([
                state.host!.fingerprint,
                state.host!.deviceId,
                state.grantId,
              ])}
              snapshot={state.snapshot}
              connectionId={state.connectionId}
              pending={Boolean(state.pending)}
              receipt={state.receipt}
            />
          )}

          {state.current && (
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
          {state.snapshot?.items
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
          {state.pending && (
            <p role="status" className="text-sm">
              Waiting for host receipt · {state.pending.commandId}
            </p>
          )}
          {state.receipt && (
            <p role="status" className="break-all text-sm">
              Host receipt: {state.receipt.status} · {state.receipt.host} · {state.receipt.targetId}{" "}
              · {state.receipt.commandId}
              {state.receipt.summary ? ` · ${state.receipt.summary}` : ""}
            </p>
          )}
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
      {!error && state?.error && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
    </section>
  )
}

function RemoteWorkspace({
  host,
  selectionKey,
  snapshot,
  connectionId,
  pending,
  receipt,
}: {
  host: string
  selectionKey: string
  snapshot: MobileSnapshotEnvelope
  connectionId: string
  pending: boolean
  receipt: { action: string; commandId: string; status: string } | null
}) {
  const utils = trpc.useUtils()
  const storageKey = "remote-workspace:" + selectionKey
  const [restored] = useState(() => {
    try {
      const value: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? "null")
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
      /* Session storage can be unavailable. */
    }
    return ["", "", ""]
  })
  const [projectId, setProjectId] = useState(restored[0]!)
  const [chatId, setChatId] = useState(restored[1]!)
  const [subChatId, setSubChatId] = useState(restored[2]!)
  useEffect(() => {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify([projectId, chatId, subChatId]))
    } catch {
      /* Keep the in-memory selection. */
    }
  }, [storageKey, projectId, chatId, subChatId])
  const [before, setBefore] = useState<number>()
  const [harness, setHarness] = useState<"codex" | "claude-code">("codex")
  const [drafts, setDrafts] = useState<Record<string, string>>({})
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
  const key = JSON.stringify([projectId, chatId, selected?.subChatId ?? ""])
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
  }, [receipt, submission, key, utils])
  const allowed =
    !snapshot.capabilities || snapshot.capabilities.includes(chatId ? "chat.send" : "chat.create")
  return (
    <section aria-label="Remote workspace" className="space-y-2 border-t pt-3">
      <h3 className="text-sm font-medium">Workspace on {host}</h3>
      <label className="block text-sm">
        Project{" "}
        <select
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
        <>
          <label className="block text-sm">
            Chat{" "}
            <select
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
          {!chatId && (
            <label className="block text-sm">
              Agent{" "}
              <select
                value={harness}
                onChange={(e) => setHarness(e.target.value === "codex" ? "codex" : "claude-code")}
              >
                <option value="codex">Codex</option>
                <option value="claude-code">Claude Code</option>
              </select>
            </label>
          )}
          {selected && (
            <>
              {selected.conversations.length > 1 && (
                <label>
                  Conversation{" "}
                  <select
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
              <div className="max-h-72 overflow-auto space-y-2" aria-label="Remote transcript">
                {selected.messages.map((item) => (
                  <p key={item.id} className="whitespace-pre-wrap break-words text-sm">
                    <strong>{item.role === "user" ? "You" : "Assistant"}</strong> {item.text}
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
              <p role="status" className="text-xs">
                {selected.status}
              </p>
            </>
          )}
          {page.error && chat && <p role="alert">{page.error.message}</p>}
          {allowed && (
            <form
              className="space-y-2"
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
                className="w-full rounded border bg-background p-2"
                maxLength={8000}
                value={message}
                onChange={(e) => setDrafts({ ...drafts, [key]: e.target.value })}
              />
              <Button
                type="submit"
                disabled={
                  !target ||
                  !message.trim() ||
                  Boolean(chatId && !selected) ||
                  send.isPending ||
                  pending ||
                  Boolean(submission)
                }
              >
                Send to {host}
              </Button>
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
