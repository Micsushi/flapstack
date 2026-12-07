import { spawnSync } from "node:child_process"
import { mkdtempSync, realpathSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { posix, win32 } from "node:path"

export function createIsolatedTestGitEnvironment(options = {}) {
  const env = options.env ?? process.env
  const testEnv = { ...env }
  const platform = options.platform ?? process.platform
  const paths = platform === "win32" ? win32 : posix
  if (platform === "win32" || platform === "darwin") {
    const realpath = options.realpath ?? realpathSync.native
    for (const key of ["TEMP", "TMP", "TMPDIR"]) {
      if (!testEnv[key]) continue
      try {
        testEnv[key] = realpath(testEnv[key])
      } catch {}
    }
  }
  const runner = options.spawn ?? spawnSync
  const directory = (
    options.makeDirectory ?? (() => mkdtempSync(paths.join(tmpdir(), "flapstack-test-git-")))
  )()
  const configPath = paths.join(directory, ".gitconfig")
  const runGit = (args) => {
    const result = runner("git", args, {
      encoding: "utf8",
      env: testEnv,
      windowsHide: true,
    })
    if (result.error || result.status !== 0) {
      throw new Error(`Could not prepare isolated test Git config: ${args.join(" ")}`)
    }
    return String(result.stdout ?? "").trim()
  }
  const readGlobalConfig = (key) => {
    const result = runner("git", ["config", "--global", "--get", key], {
      encoding: "utf8",
      env: testEnv,
      windowsHide: true,
    })
    if (result.error || (result.status !== 0 && result.status !== 1)) {
      throw new Error(`Could not prepare isolated test Git config: config --global --get ${key}`)
    }
    return String(result.stdout ?? "").trim()
  }
  // Why: Undefined overrides the parent environment when the command runner merges it back in.
  const repositoryVariables = new Set(runGit(["rev-parse", "--local-env-vars"]).split(/\r?\n/))
  for (const key of Object.keys(testEnv)) {
    if (repositoryVariables.has(platform === "win32" ? key.toUpperCase() : key)) {
      testEnv[key] = undefined
    }
  }

  const globalName = readGlobalConfig("user.name")
  const globalEmail = readGlobalConfig("user.email")
  const hasGlobalIdentity = Boolean(globalName && globalEmail)
  const name = hasGlobalIdentity ? globalName : "Flapstack Test"
  const email = hasGlobalIdentity ? globalEmail : "flapstack-test@example.invalid"
  runGit(["config", "--file", configPath, "user.name", name])
  runGit(["config", "--file", configPath, "user.email", email])

  return {
    env: { ...testEnv, HOME: directory, XDG_CONFIG_HOME: directory, GIT_CONFIG_GLOBAL: configPath },
    cleanup: () => (options.remove ?? rmSync)(directory, { recursive: true, force: true }),
  }
}

export function runWithIsolatedTestGitEnvironment(run, options = {}) {
  const isolated = (options.create ?? createIsolatedTestGitEnvironment)(options.environmentOptions)
  try {
    return run(isolated.env)
  } finally {
    isolated.cleanup()
  }
}
