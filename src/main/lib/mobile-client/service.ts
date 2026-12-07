import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto"
import { EventEmitter } from "node:events"
import { performance } from "node:perf_hooks"
import WebSocket from "ws"
import { z } from "zod"
import {
  mobilePairingOfferSchema,
  mobilePairingResultSchema,
  mobileSessionChallengeSchema,
  mobileSessionCredentialSchema,
  mobileCommandEnvelopeSchema,
  parseMobileSnapshotEnvelope,
  parseMobileEventEnvelope,
  evaluateMobileEventCursor,
  mobileControlLimits,
  mobileCommandActionSchema,
  remoteComposerCatalogSchema,
  type RemoteComposerCatalog,
  type remoteChatAction,
  type remoteRunAction,
  type MobileSessionCredential,
  type MobileSnapshotEnvelope,
} from "../../../shared/mobile-control"
import { sideQuestionSchema } from "../../../shared/side-questions"
import {
  remoteRunActivityResponse,
  type RemoteRunActivityInput,
  type RemoteRunActivityPage,
} from "../../../shared/remote-run-activity"
import type { MobileSideQuestionRequest } from "../mobile-bridge/side-questions"
import {
  remotePeerBranchReadRequest,
  remotePeerBranchReadResponse,
  supportsPeerBranchRead,
  remotePeerSearchRequest,
  remotePeerSearchResponse,
  type RemotePeerSearchInput,
  type RemotePeerSearchResult,
} from "../../../shared/remote-peer-search"
import type { RemoteIdentity } from "./identity"
import {
  RemoteAccessDiscoveryUnavailable,
  RemoteConnectionRejected,
  RemoteTransport,
  remoteEndpoint,
} from "./transport"

const digest = (value: string) => createHash("sha256").update(value).digest("hex")
const nonce = () => randomBytes(32).toString("base64url")
const reconnectDelays = [1_000, 3_000, 8_000, 20_000, 30_000]
const accessResponse = z.object({
  grants: z.array(z.object({ grantId: z.string().min(1).max(200), label: z.string() })),
})
type SelectedHost = Pick<RemoteIdentity, "deviceId" | "fingerprint">
type ClientTransport = Pick<RemoteTransport, "post" | "socket" | "close">
type IdentityStore = {
  all?(): RemoteIdentity[]
  load(): RemoteIdentity | null
  save(identity: RemoteIdentity): "encrypted"
}
const conversationPage = z.object({
  chatId: z.string(),
  subChatId: z.string(),
  conversations: z.array(z.object({ id: z.string(), name: z.string().nullable() })),
  name: z.string().nullable().optional(),
  latestRunId: z.string().nullable().optional(),
  activeRun: z
    .object({
      id: z.string(),
      delivery: z.enum(["running", "paused"]).optional(),
      steer: z.boolean(),
    })
    .optional(),
  messages: z
    .array(
      z.object({
        id: z.string(),
        role: z.enum(["user", "assistant"]),
        text: z.string().max(8000),
        runId: z.string().optional(),
        durationMs: z.number().nonnegative().optional(),
        tools: z
          .array(
            z.object({
              title: z.string().max(200),
              state: z.enum(["running", "done", "failed"]),
              command: z.string().max(2_000).optional(),
            }),
          )
          .max(20)
          .optional(),
      }),
    )
    .max(10),
  status: z.string(),
  before: z.number().int().nonnegative().nullable(),
  pageBefore: z.number().nullable(),
  workers: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        state: z.string(),
        attempt: z.number(),
        progress: z.string().nullable(),
        failure: z.string().nullable(),
        result: z.string().nullable(),
        startedAt: z.number(),
        updatedAt: z.number(),
      }),
    )
    .max(50)
    .optional(),
  usage: z.object({ runs: z.number(), tokens: z.number().nullable() }).optional(),
  selection: z
    .object({
      harness: z.string().nullable(),
      model: z.string().nullable(),
      reasoningEffort: z.string().nullable(),
    })
    .optional(),
})
const sideQuestionList = z.object({
  entries: z.array(sideQuestionSchema).max(5),
  before: z.number().int().positive().nullable(),
  accepted: z.boolean().optional(),
})
const sideQuestionResult = z.union([
  z.object({ entry: sideQuestionSchema }),
  z.object({ chatId: z.string().min(1).max(200) }),
])
type ConversationPage = z.infer<typeof conversationPage>
type Target = {
  connectionId: string
  scopeVersion: number
  targetId: string
  targetVersion: number
  confirmed: true
}
type Receipt = {
  action: string
  commandId: string
  host: string
  targetId: string
  status: string
  summary?: string
}

type BranchReadRequest = z.infer<typeof remotePeerBranchReadRequest>
type BranchReadResponse = z.infer<typeof remotePeerBranchReadResponse>

export class RemoteComputerClient {
  private readonly changes = new EventEmitter()
  private accessTransport: ClientTransport | null = null
  private notifying = false
  private composer: RemoteComposerCatalog | null = null
  private peerSearchAvailable = false
  private peerBranchReadAvailable = false
  private requestComposer = true
  private identity: RemoteIdentity | null = null
  private transport: ClientTransport | null = null
  private socket: WebSocket | null = null
  private epoch = 0
  private session: MobileSessionCredential | null = null
  private clock: { server: number; monotonic: number } | null = null
  private snapshot: MobileSnapshotEnvelope | null = null
  private ready = false
  private refreshing = false
  private partialSnapshot: MobileSnapshotEnvelope | null = null
  private refreshTimer?: ReturnType<typeof setInterval>
  private snapshotDeadline?: ReturnType<typeof setTimeout>
  private reconnectTimer?: ReturnType<typeof setTimeout>
  private reconnectAttempts = 0
  private reconnectExhausted = false
  private manuallyDisconnected = false
  private grant = ""
  private connectionId = ""
  private pending: Receipt | null = null
  private pendingExpiresAt = 0
  private receipt: Receipt | null = null
  private readers = new Set<(page: ConversationPage | null) => void>()
  private activityReaders = new Map<string, (page: RemoteRunActivityPage | null) => void>()
  private peerReaders = new Map<string, (result: RemotePeerSearchResult | null) => void>()
  private branchReaders = new Map<string, (response: BranchReadResponse | null) => void>()
  private sentTargets = new Set<string>()
  private error: string | null = null
  private busy = false
  constructor(
    private readonly store: IdentityStore,
    private readonly createTransport: (endpoint: string, pin: string) => ClientTransport = (
      endpoint,
      pin,
    ) => new RemoteTransport(endpoint, pin),
    private readonly monotonic = () => performance.now(),
  ) {}

  subscribe(listener: () => void) {
    this.changes.on("status", listener)
    return () => {
      this.changes.off("status", listener)
    }
  }

  private notifyStatus() {
    if (this.notifying) return
    this.notifying = true
    queueMicrotask(() => {
      this.notifying = false
      this.changes.emit("status")
    })
  }

  hosts() {
    return (this.store.all?.() ?? []).map(({ fingerprint, label, endpoint }) => ({
      fingerprint,
      label,
      endpoint,
    }))
  }

  inventoryHosts() {
    const fingerprint = this.hasFreshConnection(this.now()) ? this.identity?.fingerprint : undefined
    return this.hosts().map((host) => ({ ...host, connected: host.fingerprint === fingerprint }))
  }

  private hasFreshConnection(now: number | null): boolean {
    return (
      this.ready &&
      this.socket?.readyState === WebSocket.OPEN &&
      now !== null &&
      this.snapshot !== null &&
      now < this.snapshot.freshUntil &&
      now < (this.session?.session.idleExpiresAt ?? 0) &&
      now < (this.session?.session.absoluteExpiresAt ?? 0)
    )
  }

  selectHost(fingerprint: string) {
    if (this.busy || this.status().pending)
      throw new Error("Wait for the current operation to finish before changing computers.")
    const host = this.store.all?.().find((item) => item.fingerprint === fingerprint)
    if (!host) throw new Error("This paired computer is unavailable.")
    this.store.save(host)
    this.disconnect()
    this.identity = host
    this.requestComposer = true
    this.snapshot = null
    this.receipt = null
    this.error = null
    this.connectionId = ""
    this.grant = ""
    this.manuallyDisconnected = false
    return this.status()
  }
  status() {
    this.identity ??= this.store.load()
    const now = this.now()
    if (this.pending && now !== null && now >= this.pendingExpiresAt) {
      this.receipt = {
        ...this.pending,
        status: "unknown",
        summary: "No host receipt arrived before expiry. Check the host before submitting again.",
      }
      this.pending = null
    }
    const current = this.hasFreshConnection(now)
    return {
      host: this.identity
        ? {
            endpoint: this.identity.endpoint,
            fingerprint: this.identity.fingerprint,
            label: this.identity.label,
            deviceId: this.identity.deviceId,
            lastGrantId: this.identity.lastGrantId,
          }
        : null,
      connectionId: this.connectionId,
      current,
      busy: this.busy,
      reconnecting: Boolean(this.reconnectTimer) || (this.busy && this.reconnectAttempts > 0),
      grantId: this.grant,
      snapshot: current ? this.snapshot : null,
      composer: current ? this.composer : null,
      peerSearchAvailable: current && this.peerSearchAvailable,
      peerBranchReadAvailable: current && this.peerBranchReadAvailable,
      pending: this.pending,
      receipt: this.receipt,
      error: this.error,
    }
  }
  disconnect() {
    this.manuallyDisconnected = true
    this.reconnectAttempts = 0
    this.closeConnection()
    this.error = null
    return this.status()
  }

  resumeSaved() {
    this.identity ??= this.store.load()
    const grant = this.identity?.lastGrantId
    if (
      !grant ||
      this.manuallyDisconnected ||
      this.busy ||
      (this.grant && (this.grant !== grant || !this.reconnectExhausted))
    )
      return this.status()
    return this.connect(grant)
  }

  private closeConnection() {
    this.notifyStatus()
    this.epoch++
    this.accessTransport?.close()
    this.accessTransport = null
    clearInterval(this.refreshTimer)
    clearTimeout(this.snapshotDeadline)
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
    this.refreshing = false
    this.partialSnapshot = null
    this.snapshot = null
    this.composer = null
    this.peerSearchAvailable = false
    this.peerBranchReadAvailable = false
    for (const reader of this.branchReaders.values()) reader(null)
    for (const reader of this.readers) reader(null)
    for (const reader of this.activityReaders.values()) reader(null)
    for (const reader of this.peerReaders.values()) reader(null)
    this.busy = false
    this.ready = false
    this.clock = null
    this.session = null
    this.socket?.removeAllListeners()
    this.socket?.on("error", () => {})
    this.socket?.terminate()
    this.socket = null
    this.transport?.close()
    this.transport = null
    if (this.pending) {
      this.receipt = {
        ...this.pending,
        status: "unknown",
        summary: "Connection ended before a host receipt. Check the host before submitting again.",
      }
      this.pending = null
    }
  }
  async pair(input: {
    offer: unknown
    label: string
    confirmedEndpoint: string
    confirmedFingerprint: string
  }) {
    const offer = mobilePairingOfferSchema.parse(input.offer)
    const endpoint = remoteEndpoint(offer.endpoint).origin
    if (
      endpoint !== input.confirmedEndpoint ||
      offer.certificateFingerprint !== input.confirmedFingerprint
    )
      throw new Error("Confirm the exact endpoint and fingerprint shown by the host.")
    this.disconnect()
    this.snapshot = null
    this.receipt = null
    this.busy = true
    const epoch = this.epoch
    const transport = (this.transport = this.createTransport(
      endpoint,
      offer.certificateFingerprint,
    ))
    try {
      const keys = generateKeyPairSync("ec", {
        namedCurve: "prime256v1",
        privateKeyEncoding: { type: "pkcs8", format: "pem" },
        publicKeyEncoding: { type: "spki", format: "pem" },
      })
      const paired = mobilePairingResultSchema.parse(
        await transport.post("/mobile/v1/pair", {
          protocolVersion: 1,
          oneTimeToken: offer.oneTimeToken,
          certificateFingerprint: offer.certificateFingerprint,
          deviceName: input.label,
          publicKeyAlgorithm: "P-256",
          publicKey: keys.publicKey,
        }),
      )
      this.checkEpoch(epoch)
      if (
        paired.device.publicKey !== keys.publicKey.trim() ||
        paired.device.deviceId !== paired.challenge.deviceId
      )
        throw new Error("Host returned a mismatched device identity.")
      const identity = {
        endpoint,
        fingerprint: offer.certificateFingerprint,
        label: input.label,
        deviceId: paired.device.deviceId,
        privateKey: keys.privateKey,
      }
      this.store.save(identity)
      this.identity = identity
      this.error = null
      this.grant = ""
      this.manuallyDisconnected = false
      return this.status()
    } catch (error) {
      if (epoch === this.epoch)
        this.error =
          "Pairing failed. Check the host offer and protected storage, then try a fresh offer."
      throw error
    } finally {
      if (epoch === this.epoch) {
        this.busy = false
        transport.close()
        this.transport = null
        this.notifyStatus()
      }
    }
  }
  async discoverAccess(host: SelectedHost) {
    const identity = this.selectedIdentity(host)
    if (this.busy || this.accessTransport)
      throw new Error("Wait for the current connection request.")
    const epoch = this.epoch
    const transport = this.createTransport(identity.endpoint, identity.fingerprint)
    this.accessTransport = transport
    try {
      const credential = await this.authenticate(transport, identity, epoch)
      this.checkEpoch(epoch)
      const proof = this.signSessionProof(credential, identity, credential.session.issuedAt)
      const response = await transport.post("/mobile/v1/grants", proof)
      this.checkEpoch(epoch)
      return accessResponse.parse(response).grants
    } catch (error) {
      this.checkEpoch(epoch)
      if (error instanceof RemoteAccessDiscoveryUnavailable) return null
      throw error
    } finally {
      if (this.accessTransport === transport) {
        this.accessTransport = null
        transport.close()
      }
    }
  }

  async connect(grantId: string, reconnect = false, host?: SelectedHost) {
    const identity = this.selectedIdentity(host)
    if (!reconnect && this.status().pending)
      throw new Error("Wait for the host to confirm the current request before reconnecting.")
    this.closeConnection()
    this.reconnectExhausted = false
    if (!reconnect) this.reconnectAttempts = 0
    if (this.grant !== grantId) this.receipt = null
    this.manuallyDisconnected = false
    this.busy = true
    this.error = null
    this.grant = grantId
    this.connectionId = randomUUID()
    const epoch = this.epoch
    try {
      const transport = (this.transport = this.createTransport(
        identity.endpoint,
        identity.fingerprint,
      ))
      const credential = await this.authenticate(transport, identity, epoch)
      this.checkEpoch(epoch)
      this.session = credential
      this.clock = { server: credential.session.issuedAt, monotonic: this.monotonic() }
      const sessionProof = this.sessionProof()
      const socket = (this.socket = transport.socket())
      this.refreshTimer = setInterval(() => {
        this.status()
        const now = this.now()
        if (
          now !== null &&
          this.snapshot &&
          now >= this.snapshot.freshUntil - 10_000 &&
          !this.pending
        ) {
          if (this.refreshing && now >= this.snapshot.freshUntil) {
            this.recover("The host stopped updating this workspace.")
            return
          }
          this.refreshSnapshot()
        }
      }, 5_000)
      this.snapshotDeadline = setTimeout(
        () => this.recover("The host did not send a workspace snapshot."),
        20_000,
      )
      socket.on("open", () => {
        if (epoch === this.epoch)
          socket.send(
            JSON.stringify({
              protocolVersion: 1,
              kind: "subscribe",
              proof: sessionProof,
              authorityGrantId: grantId,
              ...(this.requestComposer ? { desktopComposer: true } : {}),
            }),
          )
      })
      socket.on("message", (data) => {
        if (epoch !== this.epoch) return
        try {
          this.receive(JSON.parse(data.toString()))
        } catch {
          this.fail("Remote state could not be verified. Reconnect for a fresh snapshot.")
        }
      })
      socket.on("close", (code, reason) => {
        if (epoch !== this.epoch) return
        if (code === 1008 && reason.toString() !== "authorization-expired") {
          if (
            !this.ready &&
            this.requestComposer &&
            reason.toString() === "authentication-failed"
          ) {
            this.requestComposer = false
            this.reconnectInBackground()
            return
          }
          this.fail("The host refused access. Check the pairing and workspace grant.")
          return
        }
        this.recover("The connection to the host closed.")
      })
      socket.on("error", (error) => {
        if (epoch !== this.epoch) return
        if (error instanceof RemoteConnectionRejected) this.fail(error.message)
        else this.recover("The remote computer could not be reached.")
      })
    } catch (error) {
      if (epoch === this.epoch) {
        if (error instanceof RemoteConnectionRejected) this.fail(error.message)
        else if (error instanceof z.ZodError)
          this.fail("The host returned an invalid sign-in response.")
        else this.recover("The remote computer could not be reached.")
      }
    }
    return this.status()
  }
  private receive(value: unknown) {
    if (
      value &&
      typeof value === "object" &&
      "kind" in value &&
      value.kind === "composer.catalog" &&
      "providers" in value &&
      this.requestComposer &&
      this.session
    ) {
      this.composer = remoteComposerCatalogSchema.parse(value.providers)
      this.peerSearchAvailable = "peerSearch" in value && value.peerSearch === true
      this.peerBranchReadAvailable =
        "peerBranchReadVersions" in value && supportsPeerBranchRead(value.peerBranchReadVersions)
      if (!this.peerBranchReadAvailable)
        for (const reader of this.branchReaders.values()) reader(null)
      this.notifyStatus()
      return
    }
    if (
      value &&
      typeof value === "object" &&
      "kind" in value &&
      value.kind === "conversation" &&
      "conversation" in value
    ) {
      const page = conversationPage.parse(value.conversation)
      if (
        this.status().current &&
        this.snapshot?.items.some((item) => item.kind === "chat" && item.id === page.chatId)
      ) {
        for (const reader of this.readers) reader(page)
      }
      return
    }
    if (value && typeof value === "object" && "kind" in value && value.kind === "run.activity") {
      const { requestId, page } = remoteRunActivityResponse.parse(value)
      this.activityReaders.get(requestId)?.(page)
      return
    }
    if (value && typeof value === "object" && "kind" in value && value.kind === "peer.search") {
      const { requestId, result } = remotePeerSearchResponse.parse(value)
      this.peerReaders.get(requestId)?.(result)
      return
    }
    if (value && typeof value === "object" && "kind" in value && value.kind === "peer.branch") {
      const response = remotePeerBranchReadResponse.safeParse(value)
      if (response.success) this.branchReaders.get(response.data.requestId)?.(response.data)
      return
    }
    const snapshot = parseMobileSnapshotEnvelope(value)
    if (snapshot.ok) {
      const next = snapshot.value
      if (this.ready && !this.refreshing) throw new Error("Unexpected replacement snapshot")
      if (
        this.ready &&
        this.snapshot &&
        (this.snapshot.scopeVersion !== next.scopeVersion || next.sequence < this.snapshot.sequence)
      )
        throw new Error("Remote authority or event cursor changed")
      if (this.partialSnapshot) {
        const partial = this.partialSnapshot
        if (
          next.snapshotId !== partial.snapshotId ||
          next.scopeVersion !== partial.scopeVersion ||
          next.sequence !== partial.sequence
        )
          throw new Error("Snapshot pages changed")
        next.items = [...partial.items, ...next.items]
      }
      if (
        next.items.length > mobileControlLimits.snapshotItems ||
        new Set(next.items.map((item) => JSON.stringify([item.kind, item.id]))).size !==
          next.items.length
      )
        throw new Error("Invalid snapshot size or duplicate")
      if (next.nextCursor) {
        this.partialSnapshot = next
        this.socket!.send(
          JSON.stringify({ protocolVersion: 1, kind: "snapshot.page", cursor: next.nextCursor }),
        )
      } else {
        if (this.identity && this.identity.lastGrantId !== this.grant) {
          const identity = { ...this.identity, lastGrantId: this.grant }
          this.store.save(identity)
          this.identity = identity
        }
        this.partialSnapshot = null
        this.snapshot = next
        this.refreshing = false
        this.ready = true
        this.busy = false
        this.reconnectAttempts = 0
        clearTimeout(this.snapshotDeadline)
        this.notifyStatus()
      }
      return
    }
    const parsed = parseMobileEventEnvelope(value)
    if (!parsed.ok || !this.snapshot || !this.ready) throw new Error("Invalid remote event")
    const event = parsed.value
    if (evaluateMobileEventCursor(this.snapshot, event) !== "accept") {
      this.recover("The host's workspace updates are out of date.")
      return
    }
    this.snapshot.sequence = event.sequence
    const payload = event.payload
    if (payload.type === "scope.revoked") {
      this.fail("The host revoked access. Ask the host to share the workspace again.")
      return
    }
    if (payload.type === "resnapshot.required") {
      this.recover("The host requested a fresh workspace snapshot.")
      return
    }
    if (payload.type === "entity.upsert") {
      this.snapshot.items = this.snapshot.items.filter(
        (item) => item.kind !== payload.item.kind || item.id !== payload.item.id,
      )
      this.snapshot.items.push(payload.item)
      if (this.snapshot.items.length > mobileControlLimits.snapshotItems)
        throw new Error("Too many remote items")
    } else if (payload.type === "entity.remove")
      this.snapshot.items = this.snapshot.items.filter(
        (item) => item.kind !== payload.resource.kind || item.id !== payload.resource.id,
      )
    else if (
      payload.type === "action.result" &&
      this.pending?.commandId === payload.commandId &&
      payload.action === this.pending.action
    ) {
      this.receipt = { ...this.pending, status: payload.status, summary: payload.summary }
      this.pending = null
      if (
        payload.status === "stale" ||
        (payload.status === "completed" && payload.action === "chat.create")
      )
        this.refreshSnapshot()
    }
    this.snapshot.freshUntil = Math.min(
      (this.now() ?? 0) + mobileControlLimits.snapshotFreshnessMs,
      event.occurredAt + mobileControlLimits.snapshotFreshnessMs,
    )
    if (payload.type !== "heartbeat") this.notifyStatus()
  }
  answer(input: {
    connectionId: string
    targetId: string
    targetVersion: number
    scopeVersion: number
    answers: Record<string, string[]>
    confirmed: true
  }) {
    this.checkTarget(input)
    const target = this.snapshot!.items.find(
      (item) => item.kind === "agent-input" && item.id === input.targetId,
    )
    const key = `${this.identity!.endpoint}:${input.targetId}:${input.targetVersion}`
    if (
      !target ||
      target.kind !== "agent-input" ||
      target.version !== input.targetVersion ||
      this.sentTargets.has(key)
    )
      throw new Error("Target changed or this answer was already submitted. Check the host.")
    if (Object.keys(input.answers).some((id) => !target.questions.some((q) => q.id === id)))
      throw new Error("Answers contain an unknown question.")
    for (const question of target.questions) {
      const values = input.answers[question.id] ?? []
      if (!values.length || (!question.multiSelect && values.length !== 1))
        throw new Error(`Review the answer for ${question.question}`)
      if (!question.allowCustom && values.some((value) => !question.options.includes(value)))
        throw new Error(`Choose an offered answer for ${question.question}`)
    }
    const result = this.send(input, "agent-input", {
      type: "clarification.answer",
      requestId: target.id,
      answers: input.answers,
    })
    this.sentTargets.add(key)
    return result
  }

  async conversation(input: {
    connectionId: string
    chatId: string
    subChatId?: string
    before?: number
  }) {
    if (
      input.connectionId !== this.connectionId ||
      !this.status().current ||
      !this.snapshot?.items.some((item) => item.kind === "chat" && item.id === input.chatId)
    )
      throw new Error("This remote chat is no longer available.")
    return new Promise<ConversationPage>((resolve, reject) => {
      const finish = (page: ConversationPage | null) => {
        if (
          page &&
          (page.chatId !== input.chatId ||
            (input.subChatId && page.subChatId !== input.subChatId) ||
            page.pageBefore !== (input.before ?? null))
        )
          return
        clearTimeout(timer)
        this.readers.delete(finish)
        if (page) resolve(page)
        else reject(new Error("Remote chat unavailable. Reconnect and try again."))
      }
      const timer = setTimeout(() => finish(null), 8000)
      this.readers.add(finish)
      this.socket!.send(
        JSON.stringify({
          kind: "conversation.read",
          chatId: input.chatId,
          subChatId: input.subChatId,
          before: input.before,
        }),
        (error) => {
          if (error) finish(null)
        },
      )
    })
  }

  async runActivity({ connectionId, ...input }: RemoteRunActivityInput & { connectionId: string }) {
    const canRead = () =>
      connectionId === this.connectionId &&
      this.status().current &&
      this.snapshot?.items.some((item) => item.kind === "chat" && item.id === input.chatId)
    if (!canRead()) throw new Error("This remote chat is no longer available.")

    return new Promise<RemoteRunActivityPage>((resolve, reject) => {
      const requestId = randomUUID()
      const finish = (page: RemoteRunActivityPage | null) => {
        clearTimeout(timer)
        this.activityReaders.delete(requestId)
        if (
          page &&
          canRead() &&
          page.chatId === input.chatId &&
          page.subChatId === input.subChatId &&
          page.runId === input.runId &&
          page.offset === input.offset
        )
          resolve(page)
        else reject(new Error("The host could not share activity for this run."))
      }
      const timer = setTimeout(() => finish(null), 8000)
      this.activityReaders.set(requestId, finish)
      this.socket!.send(
        JSON.stringify({ kind: "run.activity.read", requestId, ...input }),
        (error) => {
          if (error) finish(null)
        },
      )
    })
  }

  async peerSearch(connectionId: string, input: RemotePeerSearchInput, signal?: AbortSignal) {
    const canRead = () =>
      connectionId === this.connectionId &&
      this.status().current &&
      this.peerSearchAvailable &&
      this.snapshot?.items.some((item) => item.kind === "project" && item.id === input.projectId)
    signal?.throwIfAborted()
    if (!canRead() || this.peerReaders.size >= 4)
      throw new Error("Search is unavailable on this paired computer.")
    return new Promise<RemotePeerSearchResult>((resolve, reject) => {
      const requestId = randomUUID()
      const finish = (result: RemotePeerSearchResult | null) => {
        clearTimeout(timer)
        this.peerReaders.delete(requestId)
        signal?.removeEventListener("abort", abort)
        const hasChat = (chatId: string) =>
          this.snapshot?.items.some(
            (item) =>
              item.kind === "chat" && item.id === chatId && item.projectId === input.projectId,
          )
        if (!result || !canRead() || signal?.aborted || result.operation !== input.operation) {
          reject(new Error("Search is unavailable on this paired computer."))
        } else if (result.operation === "search") {
          resolve({ ...result, hits: result.hits.filter((hit) => hasChat(hit.locator.chatId)) })
        } else if (
          input.operation === "resolve" &&
          (!result.hit ||
            (hasChat(result.hit.locator.chatId) &&
              JSON.stringify(result.hit.locator) === JSON.stringify(input.locator)))
        ) {
          resolve(result)
        } else {
          reject(new Error("This match is no longer available on the paired computer."))
        }
      }
      const abort = () => finish(null)
      const timer = setTimeout(abort, 8000)
      signal?.addEventListener("abort", abort, { once: true })
      this.peerReaders.set(requestId, finish)
      try {
        this.socket!.send(
          JSON.stringify(
            remotePeerSearchRequest.parse({ kind: "peer.search.read", requestId, input }),
          ),
          (error) => {
            if (error) finish(null)
          },
        )
      } catch {
        finish(null)
      }
    })
  }

  async peerBranchRead(
    connectionId: string,
    grantId: string,
    request: Pick<BranchReadRequest, "projectId" | "input">,
    signal?: AbortSignal,
  ): Promise<BranchReadResponse["result"]> {
    signal?.throwIfAborted()
    const frame = remotePeerBranchReadRequest.parse({
      ...request,
      kind: "peer.branch.read",
      version: 1,
      requestId: randomUUID(),
    })
    const scopeVersion = this.snapshot?.scopeVersion
    const canRead = () =>
      connectionId === this.connectionId &&
      grantId === this.grant &&
      this.hasFreshConnection(this.now()) &&
      this.peerBranchReadAvailable &&
      this.snapshot?.scopeVersion === scopeVersion &&
      this.snapshot?.items.some((item) => item.kind === "project" && item.id === frame.projectId)
    const unavailable = () => new Error("Branch search is unavailable on this paired computer.")
    if (!canRead() || this.branchReaders.size >= 4) throw unavailable()

    return new Promise((resolve, reject) => {
      const finish = (response: BranchReadResponse | null) => {
        if (!this.branchReaders.delete(frame.requestId)) return
        clearTimeout(timer)
        signal?.removeEventListener("abort", abort)
        if (
          !response ||
          !canRead() ||
          signal?.aborted ||
          response.requestId !== frame.requestId ||
          response.projectId !== frame.projectId ||
          response.result.operation !== frame.input.operation
        ) {
          reject(unavailable())
          return
        }
        if (response.result.operation === "resolve" && response.result.hit) {
          const hit = response.result.hit
          if (
            frame.input.operation !== "resolve" ||
            hit.checkout !== frame.input.locator.checkout ||
            hit.ref !== frame.input.locator.ref ||
            hit.oid !== frame.input.locator.oid
          ) {
            reject(unavailable())
            return
          }
        }
        resolve(response.result)
      }
      const abort = () => finish(null)
      const timer = setTimeout(abort, 8000)
      this.branchReaders.set(frame.requestId, finish)
      signal?.addEventListener("abort", abort, { once: true })
      try {
        this.socket!.send(JSON.stringify(frame), (error) => {
          if (error) abort()
        })
      } catch {
        abort()
      }
    })
  }

  chat(input: Target & { action: z.infer<typeof remoteChatAction> }) {
    this.checkTarget(input)
    const kind = input.action.type === "chat.create" ? "project" : "chat"
    if (
      !this.snapshot!.items.some(
        (item) =>
          item.kind === kind && item.id === input.targetId && item.version === input.targetVersion,
      ) ||
      (this.snapshot!.capabilities && !this.snapshot!.capabilities.includes(input.action.type))
    )
      throw new Error("The host does not grant this chat action on the selected target.")
    return this.send(input, kind, input.action)
  }

  run(
    input: Target & {
      chatId: string
      action: z.infer<typeof remoteRunAction>
      stepUpToken?: string
    },
  ) {
    this.checkTarget(input)
    if (
      !this.snapshot!.items.some(
        (item) =>
          item.kind === "run" &&
          item.id === input.targetId &&
          item.chatId === input.chatId &&
          item.version === input.targetVersion &&
          item.status === "running",
      ) ||
      !this.snapshot!.capabilities?.includes(input.action.type)
    )
      throw new Error("The host does not grant this action on the selected run.")
    return this.send(input, "run", input.action, input.stepUpToken)
  }

  async listSideQuestions(
    input: Omit<MobileSideQuestionRequest, "grantId" | "operation"> & {
      connectionId: string
    },
  ) {
    const { connectionId, ...request } = input
    const result = sideQuestionList.parse(
      await this.requestSideQuestion(connectionId, { ...request, operation: "list" }),
    )
    if (result.entries.some((entry) => entry.subChatId !== request.subChatId))
      throw new Error("The host returned a different side conversation.")
    return result
  }

  async changeSideQuestion(
    input: Omit<MobileSideQuestionRequest, "grantId"> & {
      connectionId: string
    },
  ) {
    const { connectionId, ...request } = input
    if (!this.snapshot?.capabilities?.includes("chat.send"))
      throw new Error("The host does not grant write access to this side conversation.")
    const result = sideQuestionResult.parse(await this.requestSideQuestion(connectionId, request))
    if ("entry" in result && result.entry.subChatId !== request.subChatId)
      throw new Error("The host returned a different side conversation.")
    if (request.operation === "promote") this.refreshSnapshot()
    return result
  }

  private async requestSideQuestion(
    connectionId: string,
    request: Omit<MobileSideQuestionRequest, "grantId">,
  ) {
    const checkChat = () => {
      if (
        connectionId !== this.connectionId ||
        !this.status().current ||
        !this.snapshot?.items.some((item) => item.kind === "chat" && item.id === request.chatId)
      )
        throw new Error("This remote chat is no longer available.")
    }
    checkChat()
    const result = await this.transport!.post("/mobile/v1/side-questions", {
      proof: this.sessionProof(),
      request: { ...request, grantId: this.grant },
    })
    checkChat()
    return result
  }

  private sessionProof() {
    return this.signSessionProof(this.session!, this.identity!, this.now()!)
  }

  private async authenticate(transport: ClientTransport, identity: RemoteIdentity, epoch: number) {
    const challenge = mobileSessionChallengeSchema.parse(
      await transport.post("/mobile/v1/challenge", { deviceId: identity.deviceId }),
    )
    this.checkEpoch(epoch)
    if (challenge.deviceId !== identity.deviceId)
      throw new RemoteConnectionRejected(
        "The host returned a different device identity. Check the pairing.",
      )
    const proof = {
      sessionId: challenge.sessionId,
      deviceId: identity.deviceId,
      challenge: challenge.challenge,
    }
    const signature = this.sign(
      `flapstack-mobile-challenge-v1\n${proof.sessionId}\n${proof.deviceId}\n${digest(proof.challenge)}`,
      identity,
    )
    const credential = mobileSessionCredentialSchema.parse(
      await transport.post("/mobile/v1/authenticate", { ...proof, signature }),
    )
    this.checkEpoch(epoch)
    if (
      credential.session.deviceId !== identity.deviceId ||
      credential.session.sessionId !== challenge.sessionId ||
      credential.session.revokedAt !== undefined
    )
      throw new RemoteConnectionRejected(
        "The host returned a different session identity. Check the pairing.",
      )
    return credential
  }

  private signSessionProof(
    credential: MobileSessionCredential,
    identity: RemoteIdentity,
    issuedAt: number,
  ) {
    const unsigned = {
      sessionId: credential.session.sessionId,
      deviceId: identity.deviceId,
      sessionToken: credential.sessionToken,
      nonce: nonce(),
      issuedAt,
      rotation: credential.session.rotation,
    }
    const signature = this.sign(
      [
        "flapstack-mobile-session-v1",
        unsigned.sessionId,
        unsigned.deviceId,
        digest(unsigned.sessionToken),
        digest(unsigned.nonce),
        String(unsigned.issuedAt),
        String(unsigned.rotation),
      ].join("\n"),
      identity,
    )
    return { ...unsigned, signature }
  }

  private refreshSnapshot() {
    if (
      !this.ready ||
      this.refreshing ||
      this.pending ||
      this.socket?.readyState !== WebSocket.OPEN
    )
      return
    this.refreshing = true
    this.socket.send(JSON.stringify({ kind: "snapshot.refresh" }))
  }

  private checkTarget(input: Target) {
    const state = this.status()
    if (
      !state.current ||
      input.connectionId !== this.connectionId ||
      input.confirmed !== true ||
      this.pending ||
      this.partialSnapshot ||
      input.scopeVersion !== this.snapshot?.scopeVersion
    )
      throw new Error("Remote state is stale or changed. Reconnect and review the exact target.")
  }

  private send(
    input: Target,
    kind: "agent-input" | "chat" | "project" | "run",
    action: z.infer<typeof mobileCommandActionSchema>,
    stepUpToken?: string,
  ) {
    const now = this.now()!
    const command = mobileCommandEnvelopeSchema.parse({
      protocolVersion: 1,
      kind: "command",
      commandId: randomUUID(),
      sessionId: this.session!.session.sessionId,
      deviceId: this.identity!.deviceId,
      authorityGrantId: this.grant,
      nonce: nonce(),
      issuedAt: now,
      expiresAt: now + 30_000,
      scopeVersion: this.snapshot!.scopeVersion,
      deviceConfirmedAt: now,
      ...(stepUpToken ? { stepUpToken } : {}),
      target: { kind, id: input.targetId, version: input.targetVersion },
      action,
    })
    this.pending = {
      action: action.type,
      commandId: command.commandId,
      host: this.identity!.endpoint,
      targetId: input.targetId,
      status: "pending",
    }
    this.receipt = null
    this.pendingExpiresAt = command.expiresAt
    this.socket!.send(JSON.stringify(command), (error) => {
      if (error && input.connectionId === this.connectionId)
        this.recover("Command delivery is unknown. Check the host before trying again.")
    })
    return this.status()
  }
  private sign(message: string, identity: RemoteIdentity) {
    return sign("sha256", Buffer.from(message), identity.privateKey).toString("base64url")
  }
  private now() {
    if (!this.clock) return null
    const elapsed = this.monotonic() - this.clock.monotonic
    return Number.isFinite(elapsed) && elapsed >= 0 ? this.clock.server + Math.floor(elapsed) : null
  }
  private selectedIdentity(host?: SelectedHost) {
    this.identity ??= this.store.load()
    const identity = this.identity
    if (!identity) throw new Error("Pair a remote computer first.")
    if (host && (host.deviceId !== identity.deviceId || host.fingerprint !== identity.fingerprint))
      throw new Error("The selected computer changed.")
    return identity
  }

  private checkEpoch(epoch: number) {
    if (epoch !== this.epoch) throw new Error("Remote connection changed.")
  }
  private fail(message: string) {
    this.closeConnection()
    this.reconnectExhausted = false
    this.error = message
  }

  private recover(message: string) {
    this.fail(message)
    const delay = reconnectDelays[this.reconnectAttempts]
    if (this.identity?.lastGrantId !== this.grant) return
    if (delay === undefined) {
      this.reconnectExhausted = true
      return
    }
    this.reconnectAttempts++
    this.reconnectTimer = setTimeout(() => {
      this.reconnectInBackground()
    }, delay)
  }

  private reconnectInBackground() {
    const pending = this.connect(this.grant, true)
    const epoch = this.epoch
    void pending.catch(() => {
      if (epoch === this.epoch) {
        console.warn("[mobile-client] Could not complete the background reconnect.")
      }
    })
  }
}
