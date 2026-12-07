import { execFile } from "node:child_process"
import { lstat, mkdtemp, realpath, rmdir, unlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { isAbsolute, join } from "node:path"
import { promisify, TextDecoder } from "node:util"
import { z } from "zod"

const execGit = promisify(execFile)
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
const MAX_RULE_BYTES = 64 * 1024
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024
const MAX_PATHS = 50_000
const TIMEOUT_MS = 5_000

export const sparseCheckoutPresetSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    mode: z.enum(["cone", "non-cone"]),
    rules: z.array(z.string().max(4096)).min(1).max(256),
  })
  .strict()

type SparseCheckoutPreset = z.infer<typeof sparseCheckoutPresetSchema>

export class SparseCheckoutPreviewError extends Error {
  constructor(
    public readonly code: "unsupported" | "invalid-preset" | "invalid-worktree" | "incomplete",
    message: string,
  ) {
    super(message)
  }
}

function relativePath(path: string): boolean {
  return (
    Boolean(path) &&
    !path.startsWith("/") &&
    !/^[A-Za-z]:/.test(path) &&
    path.split("/").every((segment) => segment && segment !== "." && segment !== "..")
  )
}

export function validateSparseCheckoutPreset(preset: SparseCheckoutPreset): string {
  if (
    !preset.name.trim() ||
    preset.name.length > 80 ||
    !["cone", "non-cone"].includes(preset.mode) ||
    !preset.rules.length ||
    preset.rules.length > 256 ||
    preset.rules.some(
      (rule) =>
        rule.length > 4096 ||
        Buffer.from(rule).toString() !== rule ||
        /[\r\n\0]/.test(rule) ||
        (preset.mode === "cone" && (!relativePath(rule) || rule.includes("\\"))),
    )
  ) {
    throw new SparseCheckoutPreviewError(
      "invalid-preset",
      "Enter a named preset with valid Git sparse rules.",
    )
  }
  const rules = preset.rules.join("\n") + "\n"
  if (Buffer.byteLength(rules) > MAX_RULE_BYTES) {
    throw new SparseCheckoutPreviewError(
      "invalid-preset",
      "The sparse preset has too many rule bytes.",
    )
  }
  return rules
}

async function git(worktree: string, args: string[], input?: Buffer): Promise<Buffer> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name)),
  )
  const pending = execGit(
    "git",
    ["-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false", ...args],
    {
      cwd: worktree,
      encoding: "buffer",
      env: {
        ...env,
        GIT_OPTIONAL_LOCKS: "0",
        GIT_TERMINAL_PROMPT: "0",
        LC_ALL: "C",
      },
      maxBuffer: MAX_OUTPUT_BYTES,
      timeout: TIMEOUT_MS,
      windowsHide: true,
    },
  )
  pending.child.stdin?.on("error", () => {
    // Why: Git reports early command failure on exit, including when it stops reading stdin.
  })
  pending.child.stdin?.end(input)
  try {
    const { stdout } = await pending
    return stdout
  } catch (error) {
    const failure = error as {
      code?: string | number
      stdout?: Buffer
      stderr?: Buffer
      killed?: boolean
    }
    if (args.at(-1) === "-h" && failure.code === 129) {
      return Buffer.concat([failure.stdout ?? Buffer.alloc(0), failure.stderr ?? Buffer.alloc(0)])
    }
    if (
      args.at(-1) === "-h" &&
      /(?:unknown subcommand|not a git command)/i.test(failure.stderr?.toString() ?? "")
    ) {
      throw new SparseCheckoutPreviewError(
        "unsupported",
        "This Git does not support sparse-checkout check-rules.",
      )
    }
    if (failure.code === "ENOENT") {
      throw new SparseCheckoutPreviewError(
        "unsupported",
        "Git is required for a sparse checkout preview.",
      )
    }
    const message =
      failure.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
        ? "The worktree exceeds the sparse preview output limit."
        : failure.killed
          ? "Git timed out before the sparse preview completed."
          : "Git could not produce a complete sparse checkout preview."
    throw new SparseCheckoutPreviewError("incomplete", message)
  }
}

function records(buffer: Buffer): string[] {
  if (buffer.length === 0) return []
  const incomplete = () =>
    new SparseCheckoutPreviewError(
      "incomplete",
      "Git returned incomplete or unsupported path data.",
    )
  if (buffer.at(-1) !== 0) throw incomplete()
  try {
    const values = decoder.decode(buffer.subarray(0, -1)).split("\0")
    if (values.length > MAX_PATHS || values.some((value) => !value)) throw incomplete()
    return values
  } catch {
    throw incomplete()
  }
}

function checkedPath(path: string): string {
  if (!relativePath(path)) {
    throw new SparseCheckoutPreviewError(
      "incomplete",
      "Git returned a path outside the preview worktree.",
    )
  }
  return path
}

export async function sparseWorktreeGitIdentity(root: string): Promise<string[]> {
  const location = (
    await git(root, ["rev-parse", "--is-inside-work-tree", "--show-prefix", "--absolute-git-dir"])
  ).toString()
  const match = /^true\r?\n\r?\n([^\r\n]+)\r?\n$/.exec(location)
  if (!match || !isAbsolute(match[1])) {
    throw new SparseCheckoutPreviewError("invalid-worktree", "Choose an available worktree root.")
  }
  const path = await realpath(match[1])
  const identity = await lstat(path, { bigint: true })
  if (!identity.isDirectory() || (identity.dev === 0n && identity.ino === 0n)) {
    throw new SparseCheckoutPreviewError(
      "invalid-worktree",
      "Git worktree identity is unavailable.",
    )
  }
  return [path, identity.dev.toString(), identity.ino.toString()]
}

export async function previewSparseCheckout(worktreeRoot: string, preset: SparseCheckoutPreset) {
  const ruleBytes = validateSparseCheckoutPreset(preset)
  if (!isAbsolute(worktreeRoot)) {
    throw new SparseCheckoutPreviewError("invalid-worktree", "Choose a registered worktree root.")
  }
  const identity = await lstat(worktreeRoot, { bigint: true }).catch(() => null)
  if (!identity?.isDirectory() || identity.isSymbolicLink()) {
    throw new SparseCheckoutPreviewError(
      "invalid-worktree",
      "Choose an available registered worktree root.",
    )
  }
  const worktree = await realpath(worktreeRoot)
  const location = (
    await git(worktree, ["rev-parse", "--is-inside-work-tree", "--show-prefix"])
  ).toString()
  if (!/^true\r?\n\r?\n$/.test(location)) {
    throw new SparseCheckoutPreviewError(
      "invalid-worktree",
      "Choose the worktree root rather than a subfolder.",
    )
  }
  const help = (await git(worktree, ["sparse-checkout", "check-rules", "-h"])).toString()
  if (!help.includes("usage: git sparse-checkout check-rules") || !help.includes("--rules-file")) {
    throw new SparseCheckoutPreviewError(
      "unsupported",
      "This Git does not support sparse-checkout check-rules.",
    )
  }
  const index = records(await git(worktree, ["ls-files", "--stage", "-v", "-z"]))
  const tracked = new Set<string>()
  const protectedPaths = new Set<string>()
  for (const entry of index) {
    const match = /^([A-Za-z]) (\d{6}) [0-9a-f]+ [0-3]\t([\s\S]+)$/.exec(entry)
    if (!match)
      throw new SparseCheckoutPreviewError("incomplete", "Git returned an unsupported index entry.")
    const [, tag, mode, value] = match
    const path = checkedPath(value)
    tracked.add(path)
    // Why: Git status can omit edits to paths marked assume-unchanged.
    if (mode === "160000" || tag !== tag.toUpperCase()) protectedPaths.add(path)
  }
  const status = records(
    await git(worktree, [
      "status",
      "--porcelain=v1",
      "-z",
      "--no-renames",
      "--untracked-files=all",
      "--ignored=traditional",
      "--ignore-submodules=all",
    ]),
  )
  for (const entry of status) {
    if (!/^[ MADRCUT?!]{2} /.test(entry) || /^[RC]|^.[RC]/.test(entry)) {
      throw new SparseCheckoutPreviewError(
        "incomplete",
        "Git returned an unsupported status entry.",
      )
    }
    protectedPaths.add(checkedPath(entry.slice(3).replace(/\/$/, "")))
  }
  const paths = new Set([...tracked, ...protectedPaths])
  const input = Buffer.from(paths.size ? [...paths].join("\0") + "\0" : "")
  if (paths.size > MAX_PATHS || input.length > MAX_OUTPUT_BYTES) {
    throw new SparseCheckoutPreviewError(
      "incomplete",
      "The worktree exceeds the sparse preview path limit.",
    )
  }

  const directory = await mkdtemp(join(tmpdir(), "flapstack-sparse-preview-"))
  const rulesPath = join(directory, "rules")
  let included: Set<string>
  try {
    await writeFile(rulesPath, ruleBytes, { mode: 0o600, flag: "wx" })
    const matched = records(
      await git(
        worktree,
        [
          "sparse-checkout",
          "check-rules",
          "-z",
          preset.mode === "cone" ? "--cone" : "--no-cone",
          "--rules-file",
          rulesPath,
        ],
        input,
      ),
    )
    included = new Set(matched.map(checkedPath))
    if (included.size !== matched.length || matched.some((path) => !paths.has(path))) {
      throw new SparseCheckoutPreviewError(
        "incomplete",
        "Git returned inconsistent sparse path matches.",
      )
    }
  } finally {
    await unlink(rulesPath).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error
    })
    await rmdir(directory)
  }

  const current = await lstat(worktreeRoot, { bigint: true }).catch(() => null)
  if (
    !current?.isDirectory() ||
    current.isSymbolicLink() ||
    current.dev !== identity.dev ||
    current.ino !== identity.ino ||
    (await realpath(worktreeRoot)) !== worktree
  ) {
    throw new SparseCheckoutPreviewError(
      "invalid-worktree",
      "The worktree changed during preview. Try again.",
    )
  }

  return {
    worktree,
    presetName: preset.name.trim(),
    included: [...tracked].filter((path) => included.has(path)),
    excluded: [...tracked].filter((path) => !included.has(path)),
    blockedPaths: [...protectedPaths].filter((path) => !included.has(path)),
  }
}
