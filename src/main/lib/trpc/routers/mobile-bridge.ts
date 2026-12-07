import { z } from "zod"
import { and, eq, isNull } from "drizzle-orm"
import { observable } from "@trpc/server/observable"
import { publicProcedure, router } from "../index"
import { getDatabase } from "../../db"
import { agentRuns, chats, projects, subChats } from "../../db/schema"
import { getAppMobileBridgeService } from "../../mobile-bridge"
import { getAppMobileControlRuntime } from "../../mobile-events"
import { resolveHostBranchApproval } from "../../workspace-inventory/peer-branches"
import { MobileSnapshotProjector } from "../../mobile-events/projector"
import {
  mobileActionIdSchema,
  mobileActionCatalog,
  mobileAuthorityClassSchema,
  mobileResourceRefSchema,
} from "../../../../shared/mobile-control"
import { remotePeerBranchRef } from "../../../../shared/remote-peer-search"

const deviceId = z.string().trim().min(1).max(200)
const grantId = z.string().trim().min(1).max(200)
const runCancelChat = z
  .object({
    chatId: z.string().trim().min(1).max(200),
    subChatId: z.string().trim().min(1).max(200),
  })
  .strict()
const grantInput = z
  .object({
    authority: z.array(mobileAuthorityClassSchema).min(1).max(4),
    capabilities: z.array(mobileActionIdSchema).min(1).max(32),
    resources: z.array(mobileResourceRefSchema).min(1).max(100),
    expiresAt: z.number().int().nonnegative().optional(),
    exactBranch: z
      .object({
        projectId: z.string().min(1).max(200),
        ref: remotePeerBranchRef,
      })
      .strict()
      .optional(),
  })
  .strict()

async function prepareHostGrant({ exactBranch, ...grant }: z.infer<typeof grantInput>) {
  if (!exactBranch) return { grant }
  const { projectId, ref } = exactBranch
  if (
    !grant.resources.some((resource) => resource.kind === "project" && resource.id === projectId)
  ) {
    throw new Error("Select a project included in the grant.")
  }
  const db = getDatabase()
  const project = db
    .select({ path: projects.path })
    .from(projects)
    .where(eq(projects.id, projectId))
    .get()
  if (!project?.path) throw new Error("The project checkout is unavailable.")
  const approval = await resolveHostBranchApproval(projectId, project.path, ref)
  const current = db
    .select({ path: projects.path })
    .from(projects)
    .where(eq(projects.id, projectId))
    .get()
  if (current?.path !== project.path) throw new Error("The project checkout changed. Try again.")
  return { grant, approval }
}

function readRunCancelOptions({ chatId, subChatId }: z.infer<typeof runCancelChat>) {
  const runtime = getAppMobileControlRuntime()
  if (!runtime.actions || getAppMobileBridgeService().getStatus().state !== "running")
    return { state: "bridge-off" as const }

  const db = getDatabase()
  const running = db
    .select({ id: agentRuns.id })
    .from(agentRuns)
    .innerJoin(subChats, and(eq(subChats.id, agentRuns.subChatId), eq(subChats.chatId, chatId)))
    .innerJoin(chats, eq(chats.id, agentRuns.chatId))
    .where(
      and(
        eq(agentRuns.chatId, chatId),
        eq(agentRuns.subChatId, subChatId),
        eq(agentRuns.status, "running"),
        isNull(chats.archivedAt),
      ),
    )
    .limit(2)
    .all()
  if (running.length !== 1) return { state: "no-run" as const }

  const projector = new MobileSnapshotProjector(db)
  const devicesById = new Map(
    runtime.pairing.listDevices().map((device) => [device.deviceId, device]),
  )
  const devices = new Map<string, { deviceId: string; name: string; scopeVersion: number }>()
  let target: { id: string; version: number; startedAt: number } | undefined
  for (const grant of runtime.grants.listActiveGrants()) {
    const device = devicesById.get(grant.deviceId)
    if (
      !device ||
      device.revokedAt !== undefined ||
      grant.scopeVersion !== device.scopeVersion ||
      devices.has(device.deviceId) ||
      !grant.authority.includes(mobileActionCatalog["run.cancel"].authority) ||
      !grant.capabilities.includes("run.cancel") ||
      !projector.readResource(grant, "chat", chatId)
    )
      continue
    const run = projector.readResource(grant, "run", running[0].id)
    if (run?.kind !== "run" || run.status !== "running" || run.chatId !== chatId) continue
    target = { id: run.id, version: run.version, startedAt: run.startedAt }
    const { deviceId, name, scopeVersion } = device
    devices.set(deviceId, { deviceId, name, scopeVersion })
  }
  return target
    ? { state: "ready" as const, target, devices: [...devices.values()] }
    : { state: "no-device" as const }
}

export const mobileBridgeRouter = router({
  getStatus: publicProcedure.query(() => getAppMobileBridgeService().getStatus()),

  listInterfaces: publicProcedure.query(() => getAppMobileBridgeService().listInterfaces()),

  configure: publicProcedure
    .input(
      z
        .object({
          enabled: z.boolean(),
          bindAddress: z.string().trim().min(1).max(128).nullable().optional(),
          port: z.number().int().min(1024).max(65_535).optional(),
        })
        .strict(),
    )
    .mutation(({ input }) => getAppMobileBridgeService().configure(input)),

  createPairingOffer: publicProcedure.mutation(() => {
    const status = getAppMobileBridgeService().getStatus()
    if (status.state !== "running" || !status.bindAddress || !status.fingerprint)
      throw new Error("Mobile bridge must be running before creating a pairing offer.")
    const authority = status.bindAddress.includes(":")
      ? `[${status.bindAddress}]`
      : status.bindAddress
    return getAppMobileControlRuntime().pairing.createPairingOffer({
      endpoint: `https://${authority}:${status.port}`,
      certificateFingerprint: status.fingerprint,
    })
  }),

  listDevices: publicProcedure.query(() => getAppMobileControlRuntime().pairing.listDevices()),

  pairedDeviceChanges: publicProcedure.subscription(() =>
    observable<null>((emit) =>
      getAppMobileControlRuntime().pairing.subscribeToPairedDevices(() => emit.next(null)),
    ),
  ),

  renameDevice: publicProcedure
    .input(z.object({ deviceId, name: z.string().trim().min(1).max(120) }).strict())
    .mutation(({ input }) =>
      getAppMobileControlRuntime().pairing.renameDevice(input.deviceId, input.name),
    ),

  revokeDevice: publicProcedure
    .input(
      z
        .object({
          deviceId,
          reason: z.enum(["user", "credential-suspected", "device-lost", "scope-replaced"]),
        })
        .strict(),
    )
    .mutation(async ({ input }) => {
      await getAppMobileControlRuntime().pairing.revokeDevice(input.deviceId, input.reason)
      return { revoked: true as const }
    }),

  listGrants: publicProcedure
    .input(z.object({ deviceId: deviceId.optional() }).strict().default({}))
    .query(({ input }) => {
      const grants = getAppMobileControlRuntime().grants
      return grants.listActiveGrants(input.deviceId).map((grant) => {
        const approval = grants.readExactBranchApproval(
          grant.grantId,
          grant.deviceId,
          grant.scopeVersion,
        )
        return {
          ...grant,
          exactBranch: approval && { projectId: approval.projectId, ref: approval.ref },
        }
      })
    }),

  createGrant: publicProcedure
    .input(z.object({ deviceId, grant: grantInput }).strict())
    .mutation(async ({ input }) => {
      const { grant, approval } = await prepareHostGrant(input.grant)
      return getAppMobileControlRuntime().grants.createGrant(input.deviceId, grant, approval)
    }),

  replaceGrant: publicProcedure
    .input(z.object({ grantId, grant: grantInput }).strict())
    .mutation(async ({ input }) => {
      const { grant, approval } = await prepareHostGrant(input.grant)
      return getAppMobileControlRuntime().grants.replaceGrant(input.grantId, grant, approval)
    }),

  revokeGrant: publicProcedure.input(z.object({ grantId }).strict()).mutation(async ({ input }) => {
    await getAppMobileControlRuntime().grants.revokeGrant(input.grantId)
    return { revoked: true as const }
  }),

  listAuditRecords: publicProcedure.query(() =>
    getAppMobileControlRuntime().pairing.listAuditRecords(),
  ),

  runCancelOptions: publicProcedure
    .input(runCancelChat)
    .query(({ input }) => readRunCancelOptions(input)),
  createStepUpToken: publicProcedure
    .input(
      z
        .object({
          deviceId,
          action: mobileActionIdSchema,
          target: mobileResourceRefSchema.extend({ version: z.number().int().positive() }),
          runCancelScope: runCancelChat
            .extend({ scopeVersion: z.number().int().positive() })
            .optional(),
        })
        .strict(),
    )
    .mutation(({ input }) => {
      if (mobileActionCatalog[input.action].approval !== "step-up-or-desktop")
        throw new Error("This mobile action does not use desktop step-up.")
      const runtime = getAppMobileControlRuntime()
      const device = runtime.pairing
        .listDevices()
        .find(
          (candidate) => candidate.deviceId === input.deviceId && candidate.revokedAt === undefined,
        )
      if (!device) throw new Error("Mobile device is unavailable or revoked.")
      if (input.action === "run.cancel") {
        const scope = input.runCancelScope
        const options = scope && readRunCancelOptions(scope)
        if (
          !scope ||
          options?.state !== "ready" ||
          input.target.kind !== "run" ||
          input.target.id !== options.target.id ||
          input.target.version !== options.target.version ||
          !options.devices.some(
            (candidate) =>
              candidate.deviceId === input.deviceId &&
              candidate.scopeVersion === scope.scopeVersion,
          )
        )
          throw new Error(
            "This run or the paired device's access changed. Review the current run and device.",
          )
      }
      return runtime.stepUp.issue({
        deviceId: input.deviceId,
        action: input.action,
        targetKind: input.target.kind,
        targetId: input.target.id,
        targetVersion: input.target.version,
        expiresAt: Date.now() + 2 * 60_000,
      })
    }),
})
