import { execFileSync, spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"

const git = (args, input = "") =>
  execFileSync("git", args, { encoding: "utf8", input, windowsHide: true }).trim()

const empty = (oid) => /^0+$/.test(oid)
const updates = readFileSync(0, "utf8").trim().split(/\r?\n/).filter(Boolean)
const branches = new Set()
try {
  for (const update of updates) {
    const [, oid, destination, previous] = update.split(/ +/)
    if (!oid || !destination || !previous) throw new Error("Could not read the Git push update.")
    if (destination === "refs/heads/main" && empty(oid)) {
      throw new Error("The main branch cannot be deleted through this hook.")
    }
    if (!empty(oid) && destination.startsWith("refs/heads/")) {
      branches.add({ oid, destination, previous })
    }
  }

  if (branches.size) {
    const head = git(["rev-parse", "HEAD"])
    if ([...branches].some(({ oid }) => oid !== head) || git(["status", "--porcelain"])) {
      throw new Error("Check out the branch tip being pushed and use a clean worktree.")
    }
    const bases = new Set()
    for (const { destination, previous } of branches) {
      const main = destination === "refs/heads/main"
      if (main && empty(previous)) {
        throw new Error("The main review gate needs an existing remote main.")
      }
      const base = empty(previous)
        ? git(["merge-base", "refs/remotes/origin/main", head])
        : git(["rev-parse", "--verify", previous + "^{commit}"])
      if (main) {
        for (const commit of git(["rev-list", base + ".." + head])
          .split("\n")
          .filter(Boolean)) {
          const message = git(["show", "-s", "--format=%B", commit])
          const trailers = git(["interpret-trailers", "--parse"], message + "\n")
          if (
            !/^Reviewed-by:[ \t]+\S/m.test(trailers) ||
            !/^Review-thread:[ \t]+t3-thread:\/\/v2\/[^/\s]+\/[^/\s]+$/m.test(trailers)
          ) {
            throw new Error(
              commit.slice(0, 12) + " needs Reviewed-by and Review-thread trailers before main.",
            )
          }
        }
      }
      git(["diff", "--check", base, head])
      bases.add(base)
    }
    for (const base of bases) {
      execFileSync(process.execPath, ["scripts/lint-new-comments.mjs"], {
        stdio: "inherit",
        env: { ...process.env, FLAPSTACK_COMMENT_BASE: base },
      })
    }
    const check = spawnSync(
      process.execPath,
      ["scripts/with-heavy-job-lock.mjs", "check", "--", process.execPath, "scripts/check.mjs"],
      { stdio: "inherit" },
    )
    if (check.error) throw check.error
    if (check.status !== 0) throw new Error("The Flapstack check did not pass.")
  }
} catch (error) {
  console.error("Pre-push check failed: " + error.message)
  process.exitCode = 1
}
