// @vitest-environment jsdom
import { describe, expect, it } from "vitest"
import { looksLikeFilePath } from "../src/renderer/components/chat-markdown-renderer"

describe("inline code path detection", () => {
  it.each([":12", ":12-40", ":12-40,88"])("recognizes a path with a %s suffix", (suffix) => {
    expect(looksLikeFilePath(`src/renderer/components/chat-markdown-renderer.tsx${suffix}`)).toBe(
      true,
    )
  })

  it("leaves ordinary identifiers alone", () => {
    expect(looksLikeFilePath("workerResult")).toBe(false)
    expect(looksLikeFilePath("workerResult:12")).toBe(false)
  })
})
