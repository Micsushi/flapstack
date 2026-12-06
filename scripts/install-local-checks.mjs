import { execFileSync, spawnSync } from "node:child_process"
import { createHash, randomUUID } from "node:crypto"
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { basename, dirname, isAbsolute, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

if (process.versions.node.split(".")[0] !== "22") {
  throw new Error(
    `Flapstack local checks require Node 22. Run the installer with Node 22 (found ${process.version}).`,
  )
}

const root = fileURLToPath(new URL("../", import.meta.url))
const options = { cwd: root, encoding: "utf8", windowsHide: true }
const git = (...args) => execFileSync("git", args, options).trim()
function getConfig(...args) {
  const result = spawnSync("git", ["config", ...args.slice(0, -1), "--get", args.at(-1)], options)
  if (result.error || (result.status !== 0 && result.status !== 1)) {
    throw new Error("Could not read Git configuration for " + args.at(-1) + ".")
  }
  return result.status === 0 ? result.stdout.trim() : undefined
}

const directory = resolve(git("rev-parse", "--path-format=absolute", "--git-dir"))
const common = resolve(git("rev-parse", "--path-format=absolute", "--git-common-dir"))
const scope = directory.replaceAll("\\", "/")
const activation = join(directory, "flapstack-local-checks.active")
const original = resolve(git("rev-parse", "--path-format=absolute", "--git-path", "hooks"))
const key = createHash("sha256").update(scope).digest("hex").slice(0, 16)
const prefix = "flapstack-local-hooks-" + key + "-"
const runtimeFile = "node-runtime"
const quote = (value) => "'" + value.replaceAll("\\", "/").replaceAll("'", "'\\''") + "'"

function writeRuntime(hooksDirectory) {
  const target = join(hooksDirectory, runtimeFile)
  const runtime = process.execPath.replaceAll("\\", "/") + "\n"
  if (existsSync(target) && readFileSync(target, "utf8") === runtime) return
  const temporary = join(hooksDirectory, `.${runtimeFile}-${randomUUID()}`)
  try {
    writeFileSync(temporary, runtime, "utf8")
    renameSync(temporary, target)
  } finally {
    rmSync(temporary, { force: true })
  }
}

if (
  dirname(original) === common &&
  basename(original).startsWith(prefix) &&
  existsSync(activation) &&
  readFileSync(activation, "utf8").trim() === basename(original) &&
  existsSync(join(original, runtimeFile))
) {
  writeRuntime(original)
  console.log("Flapstack hooks already use " + original)
} else {
  const previous = getConfig("--path", "core.hooksPath")
  if (previous !== undefined && !isAbsolute(previous)) {
    throw new Error(
      "Resolve the existing relative Git hooks path before installing Flapstack checks.",
    )
  }
  const perWorktree = getConfig("--local", "--type=bool", "extensions.worktreeConfig") === "true"
  if (
    !perWorktree &&
    (getConfig("--local", "core.worktree") !== undefined ||
      getConfig("--local", "--type=bool", "core.bare") === "true")
  ) {
    throw new Error(
      "Move shared core.worktree and core.bare settings to worktree configuration first.",
    )
  }

  const hooks = new Set(["pre-commit", "pre-push"])
  if (existsSync(original)) {
    for (const entry of readdirSync(original, { withFileTypes: true })) {
      if (
        (entry.isFile() || entry.isSymbolicLink()) &&
        entry.name !== runtimeFile &&
        !entry.name.startsWith(`.${runtimeFile}-`) &&
        !entry.name.endsWith(".sample")
      ) {
        hooks.add(entry.name)
      }
    }
  }
  const destination = mkdtempSync(join(common, prefix))
  writeRuntime(destination)
  const runtimePath = quote(join(destination, runtimeFile))
  for (const hook of hooks) {
    const prior = quote(join(original, hook))
    const gate = `git_dir=$(git rev-parse --path-format=absolute --git-dir)
if [ "$git_dir" != ${quote(scope)} ] || [ ! -f ${quote(activation)} ] ||
    [ "$(cat ${quote(activation)})" != ${quote(basename(destination))} ]; then
    if [ -x ${prior} ]; then exec ${prior} "$@"; fi
    exit 0
fi
`
    let body = `if [ -x ${prior} ]; then exec ${prior} "$@"; fi\n`
    if (hook === "pre-commit") {
      body =
        gate +
        `if [ -x ${prior} ]; then ${prior} "$@"; fi
if [ ! -f eslint.config.mjs ]; then
    printf '%s\\n' 'The Flapstack ESLint configuration is missing.' >&2
    exit 1
fi
git diff --cached --check
node_runtime=$(cat ${runtimePath})
exec "$node_runtime" scripts/lint-new-comments.mjs --staged
`
    } else if (hook === "pre-push") {
      body =
        gate +
        `refs=$(mktemp)
trap 'rm -f "$refs"' EXIT
cat > "$refs"
node_runtime=$(cat ${runtimePath})
"$node_runtime" scripts/check-local-push.mjs < "$refs"
if [ -x ${prior} ]; then ${prior} "$@" < "$refs"; fi
`
    }
    const target = join(destination, hook)
    writeFileSync(target, "#!/bin/sh\nset -eu\n" + body, "utf8")
    chmodSync(target, 0o755)
  }
  if (!perWorktree) git("config", "--local", "extensions.worktreeConfig", "true")
  git("config", "--worktree", "core.hooksPath", destination.replaceAll("\\", "/"))
  writeFileSync(activation, basename(destination) + "\n")
  console.log("Flapstack hooks use " + destination)
}
