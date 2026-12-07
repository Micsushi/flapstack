import { readFileSync } from "node:fs"
import { relative } from "node:path"
import { fileURLToPath } from "node:url"
import ts from "typescript"

const root = fileURLToPath(new URL("../", import.meta.url))
const unusedCodes = new Set([6133, 6138, 6192, 6196, 6198])
const config = ts.getParsedCommandLineOfConfigFile(
  fileURLToPath(new URL("../tsconfig.json", import.meta.url)),
  { noEmit: true, noUnusedLocals: true },
  {
    ...ts.sys,
    onUnRecoverableConfigFileDiagnostic(diagnostic) {
      process.stderr.write(ts.formatDiagnostic(diagnostic, ts.createCompilerHost({})))
      process.exit(1)
    },
  },
)

const program = ts.createProgram({
  rootNames: config.fileNames,
  options: config.options,
  projectReferences: config.projectReferences,
})
const host = ts.createCompilerHost(config.options)
const allowed = JSON.parse(readFileSync(new URL("./unused-locals.json", import.meta.url), "utf8"))
const seen = new Set()
const errors = []

for (const diagnostic of [...config.errors, ...ts.getPreEmitDiagnostics(program)]) {
  if (diagnostic.file && unusedCodes.has(diagnostic.code)) {
    const file = relative(root, diagnostic.file.fileName).replaceAll("\\", "/")
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")
    const binding = diagnostic.file.text
      .slice(diagnostic.start, diagnostic.start + diagnostic.length)
      .replace(/\s+/g, " ")
      .trim()
    const key = `TS${diagnostic.code}: ${binding}: ${message}`
    const location = `${file}\0${key}`
    if (Object.hasOwn(allowed, file) && Object.hasOwn(allowed[file], key) && !seen.has(location)) {
      seen.add(location)
      continue
    }
  }
  errors.push(diagnostic)
}

const stale = Object.entries(allowed).flatMap(([file, entries]) =>
  Object.entries(entries)
    .filter(
      ([key, reason]) =>
        typeof reason !== "string" || !reason.trim() || !seen.has(`${file}\0${key}`),
    )
    .map(([key]) => `${file}: ${key}`),
)

if (errors.length) process.stderr.write(ts.formatDiagnostics(errors, host))
if (stale.length) {
  process.stderr.write(
    `Remove stale or unexplained entries from scripts/unused-locals.json:\n${stale.join("\n")}\n`,
  )
}
if (errors.length || stale.length) process.exitCode = 1
else
  console.log(`TypeScript passed. ${seen.size} existing unused locals have documented exceptions.`)
