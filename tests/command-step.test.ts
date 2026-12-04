import { describe, expect, it } from "vitest"
import { commandStep, formatSavedCommandStep } from "../src/shared/command-step"

describe.each([
  [false, "Searched"],
  [true, "Searching"],
] as const)("search labels (running = %s)", (running, verb) => {
  it.each(["rg", "grep", "Select-String -Pattern"])(
    "formats two alternatives for %s",
    (command) => {
      expect(commandStep(`${command} 'workers|orchestration'`, running)).toBe(
        `${verb} files for ‘workers’ or ‘orchestration’`,
      )
    },
  )

  it("formats three alternatives with commas", () => {
    expect(commandStep("rg 'workers|orchestration|pairing'", running)).toBe(
      `${verb} files for ‘workers’, ‘orchestration’, or ‘pairing’`,
    )
  })

  it.each(["a|b|c|d", "\\bworkers", "work.*", "[w]ork", "(worker)", "^worker", "workers$", "a||b"])(
    "uses a generic label for %s",
    (query) => {
      expect(commandStep(`rg '${query}'`, running)).toBe(`${verb} files`)
    },
  )

  it("keeps a plain single search term", () => {
    expect(commandStep("rg 'workers'", running)).toBe(`${verb} files for ‘workers’`)
  })

  it("formats an alternative in saved and structured search steps", () => {
    const expected = `${verb} files for ‘workers’ or ‘orchestration’`
    expect(formatSavedCommandStep("Searching files for ‘workers|orchestration’", running)).toBe(
      expected,
    )
    expect(commandStep("", running, [{ type: "search", query: "workers|orchestration" }])).toBe(
      expected,
    )
  })
})
