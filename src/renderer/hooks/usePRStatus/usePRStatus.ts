import { useCallback } from "react"
import type { GitHubStatus } from "../../../main/lib/git/github/types"
import { trpc } from "../../lib/trpc"

interface UsePRStatusOptions {
  worktreePath: string | undefined
  enabled?: boolean
  refetchInterval?: number
}

interface UsePRStatusResult {
  pr: GitHubStatus["pr"] | null
  repoUrl: string | null
  branchExistsOnRemote: boolean
  isLoading: boolean
  refetch: () => void
}

export function usePRStatus({
  worktreePath,
  enabled = true,
  refetchInterval = 10000,
}: UsePRStatusOptions): UsePRStatusResult {
  const {
    data: githubStatus,
    isLoading,
    refetch,
  } = trpc.changes.getGitHubStatus.useQuery(
    { worktreePath: worktreePath! },
    {
      enabled: enabled && !!worktreePath,
      refetchInterval,
    },
  )

  const refreshStatus = useCallback(() => {
    void refetch().catch(() => console.warn("Could not refresh pull request status."))
  }, [refetch])

  return {
    pr: githubStatus?.pr ?? null,
    repoUrl: githubStatus?.repoUrl ?? null,
    branchExistsOnRemote: githubStatus?.branchExistsOnRemote ?? false,
    isLoading,
    refetch: refreshStatus,
  }
}
