import { eq } from "drizzle-orm"
import { z } from "zod"
import { assertRegisteredFilesystemRoot } from "../git/security/path-validation"
import { readPeerBranches } from "../workspace-inventory/peer-branches"
import { createMobileSideQuestionDispatch } from "../mobile-bridge/side-questions"
import { getSideQuestionService } from "../side-questions"
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3"
import type { ProductMcpRendererInvalidation } from "../../../shared/product-mcp-invalidation"
import * as schema from "../db/schema"
import { createMobileHttpHandler } from "../mobile-bridge/pairing-http"
import type { MobileBridgeRequestHandler } from "../mobile-bridge/types"
import type { MobileBridgeTransportSession } from "../mobile-bridge/types"
import {
  MobileActionService,
  MobileStepUpTokenService,
  createProductionMobileActionDispatchers,
} from "../mobile-actions"
import { MobileDeviceConnectionRegistry, MobilePairingService } from "../mobile-pairing"
import { agentInputLifecycle } from "../agent-input/service"
import { MobileScopeGrantService } from "./grants"
import { MobileEventService } from "./service"
import { MobileSnapshotProjector } from "./projector"
import { openAppDatabase } from "../db/access"
import { readMobileConversation } from "../mobile-actions/conversation"
import { readRemoteRunActivity } from "../mobile-actions/run-activity"
import { readPeerSearch } from "../mobile-actions/peer-search"
import { readRemoteComposerCatalog } from "../mobile-actions/composer-catalog"
import { mobileSteerTarget } from "../mobile-actions/service"
import type { RuntimeCoordinatorRunState } from "../agent-runtime/launch-coordinator"

const gitIdentity = z.tuple([
  z.string().min(1),
  z.string().regex(/^\d+$/),
  z.string().regex(/^\d+$/),
])

export class MobileControlRuntime {
  readonly connections = new MobileDeviceConnectionRegistry()
  readonly pairing: MobilePairingService
  readonly grants: MobileScopeGrantService
  readonly events: MobileEventService
  readonly actions: MobileActionService | null
  readonly stepUp = new MobileStepUpTokenService()
  readonly handleRequest: MobileBridgeRequestHandler
  private readonly unsubscribeAgentInput: () => void

  constructor(
    database: BetterSQLite3Database<typeof schema>,
    options: {
      now?: () => number
      databasePath?: string
      bridgeEnabled?: () => boolean
      runState?: (runId: string) => RuntimeCoordinatorRunState | null
    } = {},
  ) {
    this.pairing = new MobilePairingService({
      database,
      connections: this.connections,
      now: options.now,
    })
    this.pairing.revokeActiveSessionsForRuntimeRestart()
    this.grants = new MobileScopeGrantService({
      database,
      connections: this.connections,
      now: options.now,
    })
    const projector = new MobileSnapshotProjector(database, options.now)
    this.handleRequest = createMobileHttpHandler(
      this.pairing,
      (deviceId) =>
        this.grants.listActiveGrants(deviceId).map((grant) => ({
          grantId: grant.grantId,
          label: grant.resources
            .map((resource) => {
              const item = projector.readResource(grant, resource.kind, resource.id)
              return item && "name" in item ? item.name : resource.kind
            })
            .join(", "),
        })),
      options.databasePath
        ? createMobileSideQuestionDispatch({
            database,
            grants: this.grants,
            projector,
            service: getSideQuestionService,
          })
        : undefined,
    )
    this.actions = options.databasePath
      ? new MobileActionService({
          database,
          pairing: this.pairing,
          now: options.now,
          bridgeEnabled: options.bridgeEnabled ?? (() => false),
          dispatch: createProductionMobileActionDispatchers(database, options.databasePath),
          verifyStepUp: (command) => this.stepUp.consume(command),
        })
      : null
    this.events = new MobileEventService({
      database,
      pairing: this.pairing,
      grants: this.grants,
      connections: this.connections,
      now: options.now,
      ...(this.actions ? { actions: this.actions } : {}),
      ...(options.databasePath
        ? {
            readComposerCatalog: () => readRemoteComposerCatalog(options.databasePath!),
            readPeerBranch: async (approval, input, signal) => {
              const projectPath = () =>
                database
                  .select({ path: schema.projects.path })
                  .from(schema.projects)
                  .where(eq(schema.projects.id, approval.projectId))
                  .get()?.path
              const registeredPath = projectPath()
              if (!registeredPath) return null
              const root = () => assertRegisteredFilesystemRoot(registeredPath, database)
              const matchesRoot = (registration: ReturnType<typeof root>) =>
                JSON.stringify([
                  registration.canonicalPath,
                  registration.deviceId,
                  registration.inodeId,
                ]) === approval.registeredRootIdentity
              try {
                const registration = root()
                const { canonicalPath, deviceId, inodeId } = registration
                if (!deviceId || !inodeId || !matchesRoot(registration)) return null
                const [canonical, dev, ino] = gitIdentity.parse(
                  JSON.parse(approval.gitCommonDirectoryIdentity),
                )
                const result = await readPeerBranches(
                  {
                    token: approval.checkoutToken,
                    registeredPath,
                    ref: approval.ref,
                    root: { canonicalPath, deviceId, inodeId },
                    git: { canonical, dev, ino },
                  },
                  input,
                  signal,
                )
                return !signal.aborted && projectPath() === registeredPath && matchesRoot(root())
                  ? result
                  : null
              } catch {
                return null
              }
            },
            readPeerSearch: (input) => {
              const sqlite = openAppDatabase(options.databasePath!, { readonly: true })
              try {
                return sqlite.transaction(() => readPeerSearch(sqlite, input))()
              } finally {
                sqlite.close()
              }
            },
            readRunActivity: (input) => {
              const sqlite = openAppDatabase(options.databasePath!, { readonly: true })
              try {
                return sqlite.transaction(() => readRemoteRunActivity(sqlite, input))()
              } finally {
                sqlite.close()
              }
            },
            readConversation: (
              chatId: string,
              subChatId?: string,
              before?: number,
              desktop?: boolean,
            ) => {
              const sqlite = openAppDatabase(options.databasePath!, { readonly: true })
              try {
                return readMobileConversation(
                  sqlite,
                  chatId,
                  subChatId,
                  before,
                  undefined,
                  desktop,
                  (runId) => {
                    const state = options.runState?.(runId)
                    return {
                      delivery: state === "running" || state === "paused" ? state : undefined,
                      steer: Boolean(mobileSteerTarget(sqlite, runId)),
                    }
                  },
                )
              } finally {
                sqlite.close()
              }
            },
          }
        : {}),
      listAgentInputs: () => agentInputLifecycle.list(),
    })
    this.unsubscribeAgentInput = agentInputLifecycle.subscribe((event) =>
      this.events.ingestAgentInputStatus(event),
    )
  }

  handleWebSocket = (session: MobileBridgeTransportSession): void => {
    this.events.handleWebSocket(session)
  }

  ingestInvalidation(event: ProductMcpRendererInvalidation): void {
    this.events.ingestInvalidation(event)
  }

  stop(): void {
    this.unsubscribeAgentInput()
    this.events.stop()
  }
}

let appMobileControlRuntime: MobileControlRuntime | null = null

export function setAppMobileControlRuntime(runtime: MobileControlRuntime | null): void {
  appMobileControlRuntime = runtime
}

export function getAppMobileControlRuntime(): MobileControlRuntime {
  if (!appMobileControlRuntime) throw new Error("Mobile control runtime is not initialized.")
  return appMobileControlRuntime
}
