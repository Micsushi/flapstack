import { readFileSync, readdirSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { permanentTestCaseDigests } from "./lib/test-inventory.mjs"

const root = fileURLToPath(new URL("../", import.meta.url))
const policy = JSON.parse(
  readFileSync(new URL("../tests/test-policy.json", import.meta.url), "utf8"),
)
const digests = permanentTestCaseDigests(root)
const registered = new Map()
const issues = []

for (const [file, digest] of Object.entries(policy.inherited)) registered.set(file, digest)
for (const [file, { digest, acceptance }] of Object.entries(policy.approved)) {
  if (typeof acceptance !== "string" || !acceptance.trim()) {
    issues.push(`${file}: record the owner acceptance reference.`)
  }
  registered.set(file, digest)
}

for (const [file, digest] of Object.entries(digests)) {
  if (registered.get(file) !== digest) {
    issues.push(`${file}: review the new or changed test declarations (digest ${digest}).`)
  }
}
for (const file of registered.keys()) {
  if (!Object.hasOwn(digests, file)) issues.push(`${file}: remove the stale inventory entry.`)
}

const quarantined = new Set(
  readdirSync(path.join(root, "tests/quarantine"), { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path.relative(root, path.join(entry.parentPath, entry.name)).replaceAll("\\", "/"),
    )
    .filter((file) => file !== "tests/quarantine/README.md"),
)
for (const file of quarantined) {
  if (!file.endsWith(".quarantined") || !policy.quarantined[file]?.trim()) {
    issues.push(`${file}: use the .quarantined suffix and record the disposition.`)
  }
}
for (const file of Object.keys(policy.quarantined)) {
  if (!quarantined.has(file)) issues.push(`${file}: remove the stale quarantine entry.`)
}

if (issues.length) {
  console.error(issues.join("\n"))
  console.error("See docs/test-policy.md for acceptance and quarantine instructions.")
  process.exitCode = 1
} else {
  console.log(`[tests] policy inventory verified for ${registered.size} permanent files`)
}
