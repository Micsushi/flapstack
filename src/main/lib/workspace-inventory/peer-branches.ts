import { randomUUID } from "node:crypto"
import { lstat, realpath } from "node:fs/promises"
import { isAbsolute, resolve } from "node:path"
import {
  type remotePeerBranchReadRequest,
  type remotePeerBranchReadResponse,
} from "../../../shared/remote-peer-search"
import { assertRegisteredFilesystemRoot } from "../git/security/path-validation"
import { readGit } from "../workspace-inventory/git"

type BranchInput = (typeof remotePeerBranchReadRequest)["_output"]["input"]
type BranchResult = (typeof remotePeerBranchReadResponse)["_output"]["result"]

const branchPrefix = "refs/heads/"

type ApprovedBranch = {
  token: string
  registeredPath: string
  ref: string
  root: { canonicalPath: string; deviceId: string; inodeId: string }
  git: { canonical: string; dev: string; ino: string }
}

async function gitIdentity(root: string, signal: AbortSignal) {
  const [top, common, extra] = (
    await readGit(
      root,
      ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"],
      signal,
    )
  )
    .trimEnd()
    .split(/\r?\n/)
  if (
    extra !== undefined ||
    !top ||
    !common ||
    !isAbsolute(common) ||
    resolve(top) !== resolve(root)
  ) {
    throw new Error("Invalid branch checkout")
  }
  const canonical = await realpath(common)
  const stat = await lstat(canonical, { bigint: true })
  if (!stat.isDirectory() || !stat.ino) throw new Error("Invalid Git directory")
  return { canonical, dev: String(stat.dev), ino: String(stat.ino) }
}

export async function resolveHostBranchApproval(
  projectId: string,
  registeredPath: string,
  ref: string,
) {
  const signal = AbortSignal.timeout(10_000)
  try {
    const root = assertRegisteredFilesystemRoot(registeredPath)
    if (!root.deviceId || !root.inodeId) throw new Error("Missing checkout identity")
    const git = await gitIdentity(root.canonicalPath, signal)
    const gitDirectory = (
      await readGit(root.canonicalPath, ["rev-parse", "--absolute-git-dir"], signal)
    ).trimEnd()
    if (!isAbsolute(gitDirectory) || (await realpath(gitDirectory)) !== git.canonical) {
      throw new Error("Expected a standalone checkout")
    }

    const token = randomUUID()
    const result = await readPeerBranches(
      {
        token,
        registeredPath,
        ref,
        root: { ...root, deviceId: root.deviceId, inodeId: root.inodeId },
        git,
      },
      { operation: "search", query: ref.slice(branchPrefix.length) },
      signal,
    )
    if (result.operation !== "search" || result.hits.length !== 1) {
      throw new Error("Branch unavailable")
    }
    return {
      projectId,
      checkoutToken: token,
      registeredRootIdentity: JSON.stringify([root.canonicalPath, root.deviceId, root.inodeId]),
      gitCommonDirectoryIdentity: JSON.stringify([git.canonical, git.dev, git.ino]),
      ref,
    }
  } catch {
    throw new Error(
      "Enter an existing full local branch ref in the registered standalone checkout.",
    )
  }
}

export async function readPeerBranches(
  checkout: ApprovedBranch | null | undefined,
  input: BranchInput,
  signal: AbortSignal,
): Promise<BranchResult> {
  const unavailable: BranchResult =
    input.operation === "search"
      ? { operation: "search", hits: [], incomplete: true }
      : { operation: "resolve", hit: null }
  signal.throwIfAborted()
  if (!checkout) return unavailable

  const { ref, token, registeredPath } = checkout
  if (!ref.startsWith(branchPrefix) || ref.length > 1024 || ref.includes("\uFFFD")) {
    return unavailable
  }
  if (input.operation === "resolve") {
    if (input.locator.checkout !== token || input.locator.ref !== ref) return unavailable
  } else if (!ref.slice(branchPrefix.length).toLowerCase().includes(input.query.toLowerCase())) {
    return { operation: "search", hits: [], incomplete: false }
  }

  const checkIdentity = async () => {
    const root = assertRegisteredFilesystemRoot(registeredPath)
    if (
      !root.deviceId ||
      !root.inodeId ||
      root.canonicalPath !== checkout.root.canonicalPath ||
      root.deviceId !== checkout.root.deviceId ||
      root.inodeId !== checkout.root.inodeId
    )
      throw new Error("Branch checkout identity changed")
    const git = await gitIdentity(root.canonicalPath, signal)
    if (
      git.canonical !== checkout.git.canonical ||
      git.dev !== checkout.git.dev ||
      git.ino !== checkout.git.ino
    )
      throw new Error("Git directory identity changed")
    return root.canonicalPath
  }

  try {
    const root = await checkIdentity()
    await readGit(root, ["check-ref-format", ref], signal)
    const readOid = async () => {
      const [name, oid, type, symbolic] = (
        await readGit(
          root,
          [
            "--no-replace-objects",
            "--git-dir",
            checkout.git.canonical,
            "for-each-ref",
            "--count=1",
            "--format=%(refname)%00%(objectname)%00%(objecttype)%00%(symref)",
            ref,
          ],
          signal,
        )
      )
        .trimEnd()
        .split("\0")
      return name === ref && oid && type === "commit" && symbolic === "" ? oid : null
    }
    const oid = await readOid()
    if (!oid || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(oid)) return unavailable
    if (input.operation === "resolve" && oid !== input.locator.oid) return unavailable

    await checkIdentity()
    if ((await readOid()) !== oid) return unavailable
    signal.throwIfAborted()

    const hit = { checkout: token, ref, oid }
    return input.operation === "resolve"
      ? { operation: "resolve", hit }
      : { operation: "search", hits: [hit], incomplete: false }
  } catch {
    signal.throwIfAborted()
    return unavailable
  }
}
