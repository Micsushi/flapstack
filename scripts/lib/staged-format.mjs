import { execFileSync } from "node:child_process"

function git(...args) {
  return execFileSync("git", args, { maxBuffer: 64 * 1024 * 1024, windowsHide: true })
}

export async function checkStagedFormat(base) {
  const entries = git(
    "diff",
    "--cached",
    "--raw",
    "-z",
    "--no-abbrev",
    "--no-ext-diff",
    "--no-renames",
    "--diff-filter=AMT",
    base,
    "--",
  )
    .toString("utf8")
    .split("\0")
  if (entries.length === 1) return 0

  const prettier = await import("prettier")
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
  let failures = 0
  for (let index = 0; index < entries.length - 1; index += 2) {
    const [, mode, , blob] = entries[index].split(" ")
    const file = entries[index + 1]
    if (!/^100(?:644|755)$/.test(mode)) continue

    const info = await prettier.getFileInfo(file, {
      ignorePath: [".gitignore", ".prettierignore"],
    })
    if (info.ignored || !info.inferredParser) continue

    const content = git("cat-file", "blob", blob)
    if (content.includes(0)) continue
    let source
    try {
      source = decoder.decode(content)
    } catch {
      continue
    }
    const config = await prettier.resolveConfig(file, { editorconfig: true })
    if (!(await prettier.check(source, { ...config, filepath: file }))) {
      console.error(file + ": staged content does not match Prettier formatting.")
      failures++
    }
  }
  return failures
}
