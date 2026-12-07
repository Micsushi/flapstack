import { z } from "zod"
import { observable } from "@trpc/server/observable"
import { publicProcedure, router } from "../index"
import {
  mobilePairingOfferSchema,
  remoteChatAction,
  remoteRunAction,
} from "../../../../shared/mobile-control"
import { mobileSideQuestionSchema } from "../../mobile-bridge/side-questions"
import { remoteRunActivityInput } from "../../../../shared/remote-run-activity"
import {
  remotePeerBranchReadRequest,
  remotePeerSearchInput,
  type RemotePeerSearchResult,
} from "../../../../shared/remote-peer-search"
import { RemoteComputerClient } from "../../mobile-client/service"
import { RemoteIdentityStore } from "../../mobile-client/identity"

let instance: RemoteComputerClient | undefined
const client = () => (instance ??= new RemoteComputerClient(new RemoteIdentityStore()))

export function readInventoryPeerHosts() {
  return client().inventoryHosts()
}

const sideQuestion = mobileSideQuestionSchema.omit({ grantId: true }).extend({
  connectionId: z.string().uuid(),
})
const selectedHost = z
  .object({
    deviceId: z.string().min(1).max(200),
    fingerprint: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  })
  .strict()
const peerSearch = z
  .object({
    connectionId: z.string().uuid(),
    request: remotePeerSearchInput,
  })
  .strict()

const peerBranchRead = z
  .object({
    connectionId: z.string().uuid(),
    grantId: z.string().min(1).max(200),
    request: remotePeerBranchReadRequest.pick({ projectId: true, input: true }),
  })
  .strict()

export const mobileClientRouter = router({
  hosts: publicProcedure.query(() => client().hosts()),
  selectHost: publicProcedure
    .input(z.object({ fingerprint: z.string().regex(/^sha256:[a-f0-9]{64}$/) }))
    .mutation(({ input }) => client().selectHost(input.fingerprint)),
  status: publicProcedure.query(() => client().status()),
  statusChanges: publicProcedure.subscription(() =>
    observable<null>((emit) => client().subscribe(() => emit.next(null))),
  ),
  resumeSaved: publicProcedure.mutation(() => client().resumeSaved()),
  pair: publicProcedure
    .input(
      z
        .object({
          offer: mobilePairingOfferSchema,
          label: z.string().trim().min(1).max(120),
          confirmedEndpoint: z.string().max(2048),
          confirmedFingerprint: z.string().max(80),
        })
        .strict(),
    )
    .mutation(({ input }) => client().pair(input)),
  discoverAccess: publicProcedure
    .input(selectedHost)
    .mutation(({ input }) => client().discoverAccess(input)),
  connect: publicProcedure
    .input(
      z
        .object({
          grantId: z.string().trim().min(1).max(200),
          host: selectedHost.optional(),
        })
        .strict(),
    )
    .mutation(({ input }) => client().connect(input.grantId, false, input.host)),
  disconnect: publicProcedure.mutation(() => client().disconnect()),
  conversation: publicProcedure
    .input(
      z
        .object({
          connectionId: z.string().uuid(),
          chatId: z.string().min(1).max(200),
          subChatId: z.string().min(1).max(200).optional(),
          before: z.number().int().nonnegative().optional(),
        })
        .strict(),
    )
    .query(({ input }) => client().conversation(input)),
  runActivity: publicProcedure
    .input(remoteRunActivityInput.extend({ connectionId: z.string().uuid() }))
    .query(({ input }) => client().runActivity(input)),
  peerSearch: publicProcedure
    .input(peerSearch)
    .query(({ input, signal }) => client().peerSearch(input.connectionId, input.request, signal)),
  peerSearchStream: publicProcedure.input(peerSearch).subscription(({ input }) =>
    observable<RemotePeerSearchResult>((emit) => {
      const controller = new AbortController()
      void client()
        .peerSearch(input.connectionId, input.request, controller.signal)
        .then((result) => {
          if (controller.signal.aborted) return
          emit.next(result)
          emit.complete()
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) emit.error(error)
        })
      return () => controller.abort()
    }),
  ),
  peerBranchRead: publicProcedure
    .input(peerBranchRead)
    .query(({ input, signal }) =>
      client().peerBranchRead(input.connectionId, input.grantId, input.request, signal),
    ),
  peerBranchReadStream: publicProcedure.input(peerBranchRead).subscription(({ input }) =>
    observable<Awaited<ReturnType<RemoteComputerClient["peerBranchRead"]>>>((emit) => {
      const controller = new AbortController()
      void client()
        .peerBranchRead(input.connectionId, input.grantId, input.request, controller.signal)
        .then((result) => {
          if (controller.signal.aborted) return
          emit.next(result)
          emit.complete()
        })
        .catch((error: unknown) => {
          if (!controller.signal.aborted) emit.error(error)
        })
      return () => controller.abort()
    }),
  ),
  chat: publicProcedure
    .input(
      z
        .object({
          connectionId: z.string().uuid(),
          scopeVersion: z.number().int().positive(),
          targetId: z.string().min(1).max(200),
          targetVersion: z.number().int().positive(),
          confirmed: z.literal(true),
          action: remoteChatAction,
        })
        .strict(),
    )
    .mutation(({ input }) => client().chat(input)),
  run: publicProcedure
    .input(
      z
        .object({
          connectionId: z.string().uuid(),
          scopeVersion: z.number().int().positive(),
          chatId: z.string().min(1).max(200),
          targetId: z.string().min(1).max(200),
          targetVersion: z.number().int().positive(),
          confirmed: z.literal(true),
          action: remoteRunAction,
          stepUpToken: z.string().trim().min(8).max(512).optional(),
        })
        .strict(),
    )
    .mutation(({ input }) => client().run(input)),
  sideQuestionList: publicProcedure
    .input(
      sideQuestion.pick({
        connectionId: true,
        chatId: true,
        subChatId: true,
        before: true,
        requestId: true,
      }),
    )
    .query(({ input }) => client().listSideQuestions(input)),
  sideQuestion: publicProcedure
    .input(sideQuestion.extend({ operation: z.enum(["ask", "retry", "cancel", "promote"]) }))
    .mutation(({ input }) => client().changeSideQuestion(input)),
  answer: publicProcedure
    .input(
      z
        .object({
          connectionId: z.string().uuid(),
          targetId: z.string().min(1).max(200),
          targetVersion: z.number().int().positive(),
          scopeVersion: z.number().int().positive(),
          answers: z.record(z.string(), z.array(z.string().trim().min(1).max(4000)).min(1).max(13)),
          confirmed: z.literal(true),
        })
        .strict(),
    )
    .mutation(({ input }) => client().answer(input)),
})
