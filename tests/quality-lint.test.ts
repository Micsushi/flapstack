import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { it, expect } from "vitest"
import { ESLint } from "eslint"
import { createIsolatedTestGitEnvironment } from "../scripts/lib/test-git-environment.mjs"

it("checks current comment tokens in tracked and untracked source", () => {
  const root = mkdtempSync(join(tmpdir(), "flapstack-comment-test-"))
  const isolated = createIsolatedTestGitEnvironment({
    env: {
      ...process.env,
      GIT_DIR: join(root, "inherited.git"),
      GIT_WORK_TREE: join(root, "inherited-worktree"),
    },
  })
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, env: isolated.env, encoding: "utf8" }).trim()
  const command = resolve(import.meta.dirname, "../scripts/lint-new-comments.mjs")
  const original = [
    "// Why: Older snapshots can arrive after the live event.",
    "export const version = 1",
    "export const value = <number>version",
    "export const next = version + 1",
    "",
  ].join("\n")
  try {
    mkdirSync(join(root, "src"))
    git("init", "-q")
    writeFileSync(join(root, "src/input.ts"), original)
    git("add", ".")
    git("commit", "-qm", "Fixture baseline")
    const base = git("rev-parse", "HEAD")
    const lint = () =>
      spawnSync(process.execPath, [command], {
        cwd: root,
        env: { ...isolated.env, FLAPSTACK_COMMENT_BASE: base },
        encoding: "utf8",
      })
    writeFileSync(join(root, "src/existing.css"), "/* Existing explanation */")
    git("add", ".")
    git("commit", "-qm", "Retain a legacy comment")
    const legacy = lint()
    expect(legacy.status).toBe(1)
    expect(legacy.stderr).toContain("src/existing.css:1 ")
    writeFileSync(join(root, "src/existing.css"), "")

    git("mv", "src/input.ts", "src/input.tsx")
    const renamed = original.replace("<number>version", "version as number")
    writeFileSync(join(root, "src/input.tsx"), renamed.replaceAll("\n", "\r\n"))
    git("add", ".")
    git("commit", "-qm", "Change input syntax")
    const clean = lint()
    expect(clean.stderr).toBe("")
    expect(clean.status).toBe(0)

    writeFileSync(
      join(root, "src/input.tsx"),
      renamed.replace("export const version", "// Update the value\nexport const version"),
    )
    writeFileSync(
      join(root, "src/view.tsx"),
      [
        'const literal = "// Render the title"',
        "/* Invariant: Callers own the value across renders. */",
        "/** @deprecated Use the new view. */",
        "/* Why: The caller owns the value.\n         * This extra narration needs its own review. */",
        "export const view = <span>{/* Render the title */}{literal}</span>",
        "/** @param replacement This JSDoc only narrates. */",
        "/*! @preserve Any explanation could bypass the rule. */",
        "",
      ].join("\n"),
    )
    writeFileSync(
      join(root, "src/view.html"),
      [
        "<!-- Render the view -->",
        '<div aria-label="/* a label */"></div>',
        "<style>/* Style the view */</style>",
        '<script>const text = "/* a string */"; // Define a variable</script>',
      ].join("\n"),
    )
    const bad = lint()
    expect(bad.status).toBe(1)
    expect(bad.stderr.split("\n").filter(Boolean)).toHaveLength(8)
    expect(bad.stderr).toContain("src/input.tsx:2 ")
    expect(bad.stderr).toContain("src/view.tsx:4 ")
    expect(bad.stderr).toContain("src/view.tsx:6 ")
    expect(bad.stderr).toContain("src/view.tsx:7 ")
    expect(bad.stderr).toContain("src/view.tsx:8 ")
    expect(bad.stderr).toContain("src/view.html:1 ")
    expect(bad.stderr).toContain("src/view.html:3 ")
    expect(bad.stderr).toContain("src/view.html:4 ")
  } finally {
    isolated.cleanup()
    rmSync(root, { recursive: true, force: true })
  }
}, 60_000)

it("rejects a missing variable in tooling and a discarded rejection in the question transport", async () => {
  const eslint = new ESLint({ cwd: resolve(import.meta.dirname, "..") })
  const [script] = await eslint.lintText("process.exitCode = misspelledResult", {
    filePath: "scripts/lint-new-comments.mjs",
  })
  expect(script.messages).toContainEqual(
    expect.objectContaining({ ruleId: "no-undef", severity: 2 }),
  )

  const filePath = "src/renderer/features/agents/lib/agent-input-transport.ts"
  const [unhandled] = await eslint.lintText("void Promise.reject(new Error('lost'))", { filePath })
  expect(unhandled.messages).toContainEqual(
    expect.objectContaining({
      ruleId: "@typescript-eslint/no-floating-promises",
      severity: 2,
    }),
  )
  const [handled] = await eslint.lintText(
    "Promise.reject(new Error('handled')).catch(console.error)",
    { filePath },
  )
  expect(handled.errorCount).toBe(0)
}, 30_000)
