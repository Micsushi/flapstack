import { execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { lstatSync, mkdtempSync, readFileSync, rmSync, rmdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import postcss from "postcss"
import tokenize from "postcss/lib/tokenize"
import tseslint from "typescript-eslint"

const jsFile = /\.(?:[cm]?[jt]s|[jt]sx)$/i
const sourceFile = /\.(?:[cm]?[jt]s|[jt]sx|css)$/i
const staged = process.argv.includes("--staged")
const suppressionsFile = "eslint-suppressions.json"
const unusedLocalsFile = "scripts/unused-locals.json"
const today = new Date().toISOString().slice(0, 10)
const paths = [
  "src",
  "scripts",
  "tests",
  ...["js", "jsx", "ts", "tsx", "mjs", "mts", "cjs", "cts", "css"].map(
    (extension) => ":(top,glob)*." + extension,
  ),
  ":(exclude)tests/fixtures/**",
]

function git(...args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    input: "",
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  })
}

function comparisonBase() {
  if (staged) {
    const head = spawnSync("git", ["rev-parse", "--verify", "--quiet", "HEAD"], {
      encoding: "utf8",
      windowsHide: true,
    })
    if (head.status === 0) return head.stdout.trim()
    if (head.error || head.status !== 1) throw new Error("Could not resolve HEAD.")
    return git("hash-object", "-t", "tree", "--stdin").trim()
  }
  const explicit = process.env.FLAPSTACK_COMMENT_BASE
  if (explicit) {
    if (/^0+$/.test(explicit)) return git("hash-object", "-t", "tree", "--stdin").trim()
    const result = spawnSync(
      "git",
      ["rev-parse", "--verify", "--quiet", "--end-of-options", explicit + "^{commit}"],
      { encoding: "utf8", windowsHide: true },
    )
    if (result.status !== 0) {
      console.error(
        "Comment comparison commit is unavailable: " +
          explicit +
          ". Fetch the event's base commit before running lint.",
      )
      process.exit(1)
    }
    return result.stdout.trim()
  }
  const upstream = spawnSync(
    "git",
    ["rev-parse", "--verify", "--quiet", "refs/remotes/origin/main"],
    { windowsHide: true },
  )
  return upstream.status === 0
    ? git("merge-base", "HEAD", "refs/remotes/origin/main").trim()
    : "HEAD"
}

function readGateFile(file, base) {
  if (base || staged) {
    const entry = base
      ? git("ls-tree", "-z", base, "--", file)
      : git("ls-files", "--stage", "-z", "--", file)
    if (!entry) return undefined
    const parent = /^100(?:644|755) blob ([a-f0-9]+)\t[^\0]+\0$/
    const index = /^100(?:644|755) ([a-f0-9]+) 0\t[^\0]+\0$/
    const oid = (base ? parent : index).exec(entry)?.[1]
    if (!oid) throw new Error(`${file} must be a regular, merged file.`)
    return git("cat-file", "blob", oid)
  }
  const status = lstatSync(file, { throwIfNoEntry: false })
  if (!status) return undefined
  if (!status.isFile()) throw new Error(`${file} must be a regular file.`)
  return readFileSync(file, "utf8")
}

function suppressionCounts(raw) {
  const values = new Map()
  const table = JSON.parse(raw)
  if (!table || typeof table !== "object" || Array.isArray(table)) {
    throw new Error(`Expected per-file rule counts in ${suppressionsFile}.`)
  }
  for (const [file, rules] of Object.entries(table)) {
    if (!rules || typeof rules !== "object" || Array.isArray(rules)) {
      throw new Error(`${suppressionsFile} has invalid rule counts for ${file}.`)
    }
    for (const [rule, value] of Object.entries(rules)) {
      if (!Number.isSafeInteger(value?.count) || value.count < 1) {
        throw new Error(`${suppressionsFile} has an invalid count for ${file} ${rule}.`)
      }
      values.set(`${file}\0${rule}`, value.count)
    }
  }
  return values
}

function checkSuppressions(base) {
  const previous = readGateFile(suppressionsFile, base)
  const current = readGateFile(suppressionsFile)
  if (current === undefined) return undefined
  const next = suppressionCounts(current)
  if (
    previous === undefined &&
    (git("cat-file", "-t", base).trim() !== "commit" ||
      !git("log", "-1", "--format=%H", base, "--", suppressionsFile).trim())
  ) {
    return current
  }
  const prior = previous === undefined ? new Map() : suppressionCounts(previous)
  for (const [key, count] of next) {
    if (count > (prior.get(key) ?? 0)) {
      const [file, rule] = key.split("\0")
      throw new Error(`Fix ${file} ${rule} findings instead of increasing ${suppressionsFile}.`)
    }
  }
  return current
}

function checkUnusedLocals(base) {
  const current = readGateFile(unusedLocalsFile)
  let previous = readGateFile(unusedLocalsFile, base)
  if (current === undefined) {
    if (previous !== undefined) throw new Error(`Keep ${unusedLocalsFile} in the TypeScript gate.`)
    return
  }
  if (previous === undefined) {
    const introduced =
      git("cat-file", "-t", base).trim() === "commit"
        ? git(
            "log",
            "--reverse",
            "--diff-filter=A",
            "--format=%H",
            "HEAD",
            "--",
            unusedLocalsFile,
          ).split("\n")[0]
        : ""
    previous = introduced ? readGateFile(unusedLocalsFile, introduced) : current
    const hash = createHash("sha256").update(previous.replaceAll("\r\n", "\n")).digest("hex")
    if (hash !== "a65ff46eae901b69adb150d3acd9a605d6b1789d0406b7b52a59ba403f9b107a") {
      throw new Error(`The initial ${unusedLocalsFile} must match the reviewed compiler findings.`)
    }
  }
  const legacy = JSON.parse(previous)
  for (const [file, findings] of Object.entries(JSON.parse(current))) {
    for (const finding of Object.keys(findings)) {
      if (!Object.hasOwn(legacy[file] ?? {}, finding)) {
        throw new Error(`Fix ${file} ${finding} instead of adding an unused-local exception.`)
      }
    }
  }
}

function comments(source, filePath) {
  if (!jsFile.test(filePath)) {
    const input = new postcss.Input(source, { from: filePath })
    const tokenizer = tokenize(input)
    const tokens = []
    while (!tokenizer.endOfFile()) {
      const [type, value, position] = tokenizer.nextToken()
      if (type === "comment") {
        const text = value.slice(2, -2).replaceAll("\r\n", "\n").trim()
        tokens.push({ line: input.fromOffset(position).line, text, key: "Block:" + text })
      }
    }
    return tokens
  }
  const { ast } = tseslint.parser.parseForESLint(source, { filePath, comment: true, loc: true })
  return ast.comments
    .filter((token) => token.type !== "Shebang")
    .map((token) => {
      const text = token.value.replaceAll("\r\n", "\n").trim()
      return { line: token.loc.start.line, text, key: token.type + ":" + text }
    })
}

function suppressionIssue(text) {
  if (
    !/^(?:eslint-disable(?:-(?:next-)?line)?\b|@ts-(?:expect-error|ignore|nocheck)\b)/i.test(text)
  ) {
    return undefined
  }
  if (/^@ts-(?:ignore|nocheck)\b/i.test(text)) {
    return "Use @ts-expect-error for a specific, expected error."
  }
  const reason = /\s-- Why:\s+\S.*?\s+Expires:\s+(\d{4}-\d{2}-\d{2})$/is.exec(text)
  if (!reason) return "Add -- Why: <reason> Expires: YYYY-MM-DD to the suppression."
  const date = new Date(reason[1] + "T00:00:00Z")
  if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== reason[1]) {
    return "Use a valid UTC date for Expires."
  }
  return reason[1] < today ? "The suppression expired on " + reason[1] + " UTC." : null
}

function permitted(text, file) {
  const body = text
    .replace(/^[!*]\s*/, "")
    .replace(/^\s*\*\s?/gm, "")
    .trim()
  return (
    /^(?:Why|Invariant):[^\S\r\n]+\S[^\r\n]*$/i.test(body) ||
    /^(?:Copyright\b|SPDX-License-Identifier:|@(?:license|preserve)\b)/i.test(body) ||
    /^\/\s*<reference\b[^>]*\/>$/.test(text) ||
    /^(?:[#@]__PURE__|@vite-ignore|prettier-ignore)$/.test(text) ||
    (file.startsWith("tests/") && /^@vitest-environment (?:jsdom|node|happy-dom)$/.test(text)) ||
    (text.startsWith("*") && /^@(deprecated|param|returns|throws|see|example)\s+\S/.test(body))
  )
}

const base = comparisonBase()
const suppressions = checkSuppressions(base)
checkUnusedLocals(base)
const fields = git(
  "-c",
  "core.safecrlf=false",
  "diff",
  "--raw",
  "-z",
  "--no-ext-diff",
  "--abbrev=64",
  "--find-renames",
  "--diff-filter=ACMRT",
  ...(staged ? ["--cached"] : []),
  base,
  "--",
  ...paths,
).split("\0")
const changes = new Map()
for (let index = 0; index < fields.length - 1;) {
  const [oldMode, newMode, oldBlob, newBlob, status] = fields[index++].split(" ")
  const oldPath = fields[index++]
  const file = /^[RC]/.test(status) ? fields[index++] : oldPath
  if (sourceFile.test(file) && /^100(?:644|755)$/.test(newMode)) {
    const original =
      /^:100(?:644|755)$/.test(oldMode) && sourceFile.test(oldPath)
        ? { blob: oldBlob, path: oldPath }
        : undefined
    changes.set(file, { original, newBlob })
  }
}
if (!staged) {
  for (const file of git("ls-files", "--others", "--exclude-standard", "-z", "--", ...paths).split(
    "\0",
  )) {
    if (sourceFile.test(file)) changes.set(file, {})
  }
}

let eslint = null
if (staged) {
  const { ESLint } = await import("eslint")
  if (suppressions === undefined) {
    eslint = new ESLint()
  } else {
    const directory = mkdtempSync(join(tmpdir(), "flapstack-staged-eslint-"))
    const suppressionsLocation = join(directory, suppressionsFile)
    process.on("exit", () => {
      rmSync(suppressionsLocation, { force: true })
      rmdirSync(directory)
    })
    writeFileSync(suppressionsLocation, suppressions)
    eslint = new ESLint({ applySuppressions: true, suppressionsLocation })
  }
}
const results = []
let failures = 0
for (const [file, { original, newBlob }] of changes) {
  if (!staged && !lstatSync(file).isFile()) continue
  const source = staged ? git("cat-file", "blob", newBlob) : readFileSync(file, "utf8")
  if (eslint && jsFile.test(file) && !(await eslint.isPathIgnored(file))) {
    results.push(...(await eslint.lintText(source, { filePath: file })))
  }
  const current = comments(source, file).filter(({ text }) => !permitted(text, file))
  if (!current.length) continue
  const existing = new Map()
  if (original) {
    for (const { key } of comments(git("cat-file", "blob", original.blob), original.path)) {
      existing.set(key, (existing.get(key) ?? 0) + 1)
    }
  }
  for (const { line, text, key } of current) {
    const issue = suppressionIssue(text)
    const count = existing.get(key) ?? 0
    if (count > 0) {
      existing.set(key, count - 1)
      if (!issue || !/\b(?:Why|Expires):/i.test(text)) continue
    } else if (issue === null) {
      continue
    }
    console.error(
      file +
        ":" +
        line +
        " " +
        (issue ?? "Remove narration or explain the reason with 'Why:' or 'Invariant:'."),
    )
    failures++
  }
}
if (results.length) {
  const formatter = await eslint.loadFormatter("stylish")
  const output = await formatter.format(results)
  if (output) process.stdout.write(output)
  failures += results.reduce((count, { errorCount }) => count + errorCount, 0)
}
if (failures) process.exitCode = 1
