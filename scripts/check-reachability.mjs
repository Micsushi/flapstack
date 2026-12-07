import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { packageBinStep } from "./lib/project-command.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))
const kinds = ["exports", "nsExports", "types", "nsTypes", "dependencies", "devDependencies"]
const scanner = packageBinStep(
  "reachability",
  "knip",
  "knip",
  ["--include", ["files", ...kinds].join(","), "--reporter", "json", "--no-exit-code"],
  { root },
)
const result = spawnSync(scanner.command, scanner.args, {
  cwd: scanner.cwd,
  encoding: "utf8",
  maxBuffer: 8 * 1024 * 1024,
  windowsHide: true,
})
if (result.stderr) process.stderr.write(result.stderr)
if (result.error) throw result.error
if (result.status !== 0) throw new Error(`Knip exited with ${result.signal ?? result.status}.`)

const report = JSON.parse(result.stdout)
const accepted = JSON.parse(
  readFileSync(new URL("./reachability-exceptions.json", import.meta.url), "utf8"),
)
const findings = report.files.map((file) => `files ${file}`)
let justified = 0

for (const row of report.issues) {
  for (const kind of kinds) {
    for (const issue of row[kind]) {
      const key = `${kind} ${row.file.replaceAll("\\", "/")} ${issue.name}`
      const reason = Object.hasOwn(accepted, key) && accepted[key]
      if (typeof reason === "string" && reason.trim()) justified++
      else findings.push(key)
    }
  }
}

if (findings.length) {
  console.error(`Unjustified reachability findings:\n${findings.join("\n")}`)
  process.exitCode = 1
} else {
  console.log(`Knip passed. ${justified} findings have documented exceptions.`)
}
