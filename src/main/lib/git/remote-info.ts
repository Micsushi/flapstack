import { exec } from "node:child_process"
import { promisify } from "node:util"

const execAsync = promisify(exec)

export type GitProvider = "github" | "gitlab" | "bitbucket" | null

export interface GitRemoteInfo {
  remoteUrl: string | null
  provider: GitProvider
  owner: string | null
  repo: string | null
}

async function isGitRepo(path: string): Promise<boolean> {
  try {
    await execAsync("git rev-parse --git-dir", { cwd: path, windowsHide: true })
    return true
  } catch {
    return false
  }
}

function parseGitRemoteUrl(url: string): Omit<GitRemoteInfo, "remoteUrl"> {
  let normalized = url.trim()

  if (normalized.endsWith(".git")) {
    normalized = normalized.slice(0, -4)
  }

  let provider: GitProvider = null
  let owner: string | null = null
  let repo: string | null = null

  const httpsMatch = normalized.match(
    /https?:\/\/(github\.com|gitlab\.com|bitbucket\.org)\/([^/]+)\/([^/]+)/,
  )
  if (httpsMatch) {
    const [, host, ownerPart, repoPart] = httpsMatch
    provider =
      host === "github.com"
        ? "github"
        : host === "gitlab.com"
          ? "gitlab"
          : host === "bitbucket.org"
            ? "bitbucket"
            : null
    owner = ownerPart || null
    repo = repoPart || null
    return { provider, owner, repo }
  }

  const sshMatch = normalized.match(/git@(github\.com|gitlab\.com|bitbucket\.org):([^/]+)\/(.+)/)
  if (sshMatch) {
    const [, host, ownerPart, repoPart] = sshMatch
    provider =
      host === "github.com"
        ? "github"
        : host === "gitlab.com"
          ? "gitlab"
          : host === "bitbucket.org"
            ? "bitbucket"
            : null
    owner = ownerPart || null
    repo = repoPart || null
    return { provider, owner, repo }
  }

  return { provider: null, owner: null, repo: null }
}

export async function getGitRemoteInfo(projectPath: string): Promise<GitRemoteInfo> {
  const emptyResult: GitRemoteInfo = {
    remoteUrl: null,
    provider: null,
    owner: null,
    repo: null,
  }

  const isRepo = await isGitRepo(projectPath)
  if (!isRepo) {
    return emptyResult
  }

  try {
    const { stdout } = await execAsync("git remote get-url origin", {
      cwd: projectPath,
      windowsHide: true,
    })

    const remoteUrl = stdout.trim()
    if (!remoteUrl) {
      return emptyResult
    }

    const parsed = parseGitRemoteUrl(remoteUrl)

    return {
      remoteUrl,
      ...parsed,
    }
  } catch {
    return emptyResult
  }
}
