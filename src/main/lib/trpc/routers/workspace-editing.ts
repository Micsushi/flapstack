import { betaProcedure, router } from "../index"
import { BrowserWindow } from "electron"
import type { Context } from "../index"
import { getDatabase } from "../../db"
import {
  WorkspaceEditingService,
  WorkspaceEditConflictError,
  WorkspaceDraftSaveRejectedError,
} from "../../workspace-editing/service"
import {
  workspaceEditScopeSchema,
  workspaceEditTargetSchema,
  openWorkspaceDraftSchema,
  saveWorkspaceEditSchema,
  revertWorkspaceEditSchema,
  saveAsWorkspaceEditSchema,
  renameWorkspaceEditSchema,
  updateWorkspaceDraftSchema,
  releaseWorkspaceDraftSchema,
  replaceWorkspaceDraftSchema,
  saveWorkspaceDraftSchema,
  readWorkspaceDraftSchema,
  workspaceDraftLinkSchema,
} from "../../../../shared/workspace-edits"

const procedure = betaProcedure("workspaceEditing")
const service = () => new WorkspaceEditingService(getDatabase())
const rendererLifetimes = new WeakMap<BrowserWindow, symbol>()
function draftOwner(ctx: Context) {
  const window = ctx.getWindow()
  if (!window || window.isDestroyed()) throw new Error("An active desktop window is required")
  if (!rendererLifetimes.has(window)) {
    const renew = () => rendererLifetimes.set(window, Symbol())
    renew()
    window.webContents.on("did-frame-navigate", (_event, _url, _code, _status, isMainFrame) => {
      if (isMainFrame) renew()
    })
    window.webContents.on("render-process-gone", renew)
  }
  const lifetime = rendererLifetimes.get(window)
  const windowId = window.id
  return {
    windowId,
    isAlive: (id: number) => {
      const candidate = BrowserWindow.fromId(id)
      return (
        !!candidate &&
        !candidate.isDestroyed() &&
        (id !== windowId || rendererLifetimes.get(window) === lifetime)
      )
    },
  }
}
async function mutation(action: () => ReturnType<WorkspaceEditingService["save"]>) {
  try {
    const operation = await action()
    return operation.state === "applied"
      ? { ok: true as const, operation }
      : { ok: false as const, reason: operation.state, operation }
  } catch (error) {
    if (error instanceof WorkspaceEditConflictError)
      return {
        ok: false as const,
        reason: "conflict" as const,
        diskSha256: error.diskSha256,
        notApplied: error.notApplied,
      }
    throw error
  }
}
export const workspaceEditingRouter = router({
  listDrafts: procedure
    .input(workspaceEditScopeSchema)
    .query(({ input }) => service().listDrafts(input)),
  readDraft: procedure
    .input(readWorkspaceDraftSchema)
    .query(({ input }) => service().readDraft(input)),
  saveDraft: procedure.input(saveWorkspaceDraftSchema).mutation(async ({ input, ctx }) => {
    try {
      const result = await service().saveDraft(input, draftOwner(ctx))
      return result.operation.state === "applied"
        ? { ok: true as const, ...result }
        : { ok: false as const, reason: result.operation.state, ...result }
    } catch (error) {
      if (error instanceof WorkspaceDraftSaveRejectedError)
        return {
          ok: false as const,
          reason: "rejected" as const,
          draft: error.draft,
          message: error.message,
        }
      if (error instanceof WorkspaceEditConflictError)
        return { ok: false as const, reason: "conflict" as const, diskSha256: error.diskSha256 }
      throw error
    }
  }),
  openDraft: procedure
    .input(openWorkspaceDraftSchema)
    .mutation(({ input, ctx }) => service().openDraft(input, draftOwner(ctx))),
  updateDraft: procedure
    .input(updateWorkspaceDraftSchema)
    .mutation(({ input, ctx }) => service().updateDraft(input, draftOwner(ctx))),
  releaseDraft: procedure
    .input(releaseWorkspaceDraftSchema)
    .mutation(({ input, ctx }) => service().releaseDraft(input, draftOwner(ctx))),
  replaceDraft: procedure.input(replaceWorkspaceDraftSchema).mutation(async ({ input, ctx }) => {
    try {
      return { ok: true as const, ...(await service().replaceDraft(input, draftOwner(ctx))) }
    } catch (error) {
      if (error instanceof WorkspaceEditConflictError && error.notApplied)
        return { ok: false as const, reason: "conflict" as const }
      throw error
    }
  }),
  fileLink: procedure
    .input(workspaceDraftLinkSchema)
    .query(({ input, ctx }) => service().fileLink(input, draftOwner(ctx))),
  read: procedure.input(workspaceEditTargetSchema).query(({ input }) => service().read(input)),
  gitStatus: procedure
    .input(workspaceEditTargetSchema)
    .query(({ input }) => service().gitStatus(input)),
  history: procedure.input(workspaceEditScopeSchema).query(({ input }) => service().history(input)),
  save: procedure
    .input(saveWorkspaceEditSchema)
    .mutation(({ input }) => mutation(() => service().save(input))),
  revert: procedure
    .input(revertWorkspaceEditSchema)
    .mutation(({ input }) => mutation(() => service().revert(input))),
  saveAs: procedure
    .input(saveAsWorkspaceEditSchema)
    .mutation(({ input }) => mutation(() => service().saveAs(input))),
  rename: procedure
    .input(renameWorkspaceEditSchema)
    .mutation(({ input }) => mutation(() => service().rename(input))),
})
