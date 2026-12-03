import { z } from "zod"
import { publicProcedure, router } from "../index"
import { mobilePairingOfferSchema, remoteChatAction } from "../../../../shared/mobile-control"
import { RemoteComputerClient } from "../../mobile-client/service"
import { RemoteIdentityStore } from "../../mobile-client/identity"

let instance: RemoteComputerClient | undefined
const client = () => (instance ??= new RemoteComputerClient(new RemoteIdentityStore()))
export const mobileClientRouter = router({
  hosts: publicProcedure.query(() => client().hosts()),
  selectHost: publicProcedure
    .input(z.object({ fingerprint: z.string().regex(/^sha256:[a-f0-9]{64}$/) }))
    .mutation(({ input }) => client().selectHost(input.fingerprint)),
  status: publicProcedure.query(() => client().status()),
  sidebarWorkspaces: publicProcedure.query(() => {
    const { host, current, snapshot } = client().status()
    if (!host || !current || !snapshot) return null
    return {
      hostName: host.label,
      hostKey: JSON.stringify([host.fingerprint, host.deviceId]),
      projects: snapshot.items
        .filter((item) => item.kind === "project")
        .map(({ id, name }) => ({ id, name })),
    }
  }),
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
  connect: publicProcedure
    .input(z.object({ grantId: z.string().trim().min(1).max(200) }).strict())
    .mutation(({ input }) => client().connect(input.grantId)),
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
