import { execFile } from "node:child_process"
import { resolve } from "node:path"
import { promisify } from "node:util"

const exec = promisify(execFile)

export async function readGit(root: string, args: string[], signal: AbortSignal) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !name.toUpperCase().startsWith("GIT_")),
  )
  const { stdout } = await exec(
    "git",
    ["--no-optional-locks", "-C", root, "-c", "core.fsmonitor=false", ...args],
    {
      encoding: "utf8",
      signal,
      timeout: 4000,
      maxBuffer: 256 * 1024,
      windowsHide: true,
      env: {
        ...env,
        GIT_OPTIONAL_LOCKS: "0",
        GIT_TERMINAL_PROMPT: "0",
        GIT_NO_LAZY_FETCH: "1",
      },
    },
  )
  return stdout
}

function parseWorktrees(output: string) {
  return output
    .split("\0\0")
    .filter(Boolean)
    .map((record) => {
      const fields = record.split("\0")
      const path = fields.find((field) => field.startsWith("worktree "))?.slice(9)
      if (!path) throw new Error("Invalid worktree listing")
      return {
        path,
        branch: fields.find((field) => field.startsWith("branch refs/heads/"))?.slice(18),
        locked: fields.some((field) => field === "locked" || field.startsWith("locked ")),
        prunable: fields.some((field) => field === "prunable" || field.startsWith("prunable ")),
      }
    })
}

export async function readWorkspaceGit(root: string, signal: AbortSignal) {
  const top = (await readGit(root, ["rev-parse", "--show-toplevel"], signal)).trimEnd()
  if (resolve(top) !== resolve(root))
    throw new Error("Registered project is not the repository root")
  const [worktrees, branches] = await Promise.all([
    readGit(root, ["worktree", "list", "--porcelain", "-z"], signal),
    readGit(
      root,
      [
        "for-each-ref",
        "--count=51",
        "--format=%(refname:lstrip=2)%00%(committerdate:unix)",
        "refs/heads",
      ],
      signal,
    ),
  ])
  return {
    worktrees: parseWorktrees(worktrees),
    branches: branches
      .trimEnd()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [name, changed] = line.split("\0")
        return {
          name,
          changedAt: changed && /^\d+$/.test(changed) ? Number(changed) * 1000 : undefined,
        }
      }),
  }
}
