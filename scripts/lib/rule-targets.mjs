import { execFileSync } from "node:child_process"
import { lstatSync, readFileSync } from "node:fs"

export function checkRuleTargets(staged) {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", windowsHide: true })
  const rules = staged ? git("show", ":AGENTS.md") : readFileSync("AGENTS.md", "utf8")
  const table = rules.split(/^## Enforced contributor rules\s*$/m)[1]?.split(/^## /m)[0]
  const rows = table
    ?.split(/\r?\n/)
    .filter((line) => line.startsWith("| "))
    .slice(2)
  if (!rows?.length) throw new Error("Keep the enforced contributor rules table in AGENTS.md.")

  for (const row of rows) {
    const [, rule, checks] = row.split("|")
    const targets = [...checks.matchAll(/`([\w./-]+\.(?:[cm]?[jt]s))`/g)].map((match) => match[1])
    if (!targets.length) throw new Error(`Add an executable check for ${rule.trim()} in AGENTS.md.`)
    for (const target of targets) {
      const exists = staged
        ? /^100(?:644|755) [a-f0-9]+ 0\t/.test(git("ls-files", "--stage", "--", target))
        : lstatSync(target, { throwIfNoEntry: false })?.isFile()
      if (!exists) throw new Error(`AGENTS.md points to a missing check: ${target}.`)
    }
  }
}
