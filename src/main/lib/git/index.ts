import { router } from "../trpc"
import { createBranchesRouter } from "./branches"
import { createFileContentsRouter } from "./file-contents"
import { createGitOperationsRouter } from "./git-operations"
import { createStagingRouter } from "./staging"
import { createStatusRouter } from "./status"

export * from "./worktree"
export * from "./worktree-naming"

export * from "./github"

export type {
  GitChangesStatus,
  ChangedFile,
  CommitInfo,
  FileContents,
} from "../../../shared/changes-types"

export const createGitRouter = () => {
  return router({
    ...createStatusRouter()._def.procedures,
    ...createStagingRouter()._def.procedures,
    ...createGitOperationsRouter()._def.procedures,
    ...createBranchesRouter()._def.procedures,
    ...createFileContentsRouter()._def.procedures,
  })
}

export * from "./remote-info"
