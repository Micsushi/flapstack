// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest"
import { workerPreview } from "../src/renderer/features/agents/main/chat-workers"

vi.mock("../src/renderer/lib/trpc", () => ({ trpc: {} }))

describe("worker preview", () => {
  it("uses the first line before a table", () => {
    expect(
      workerPreview("Found matches in `docs/`.\n\n| File | Lines |\n|---|---|\n| a.md | 9 |"),
    ).toBe("Found matches in docs/.")
  })

  it("uses readable table cells and skips divider rows", () => {
    expect(workerPreview("|---|---|\n| File | Lines |\n| a.md | 9 |")).toBe("File Lines")
  })

  it("uses the prose before a table in flattened worker output", () => {
    expect(
      workerPreview("Found matches in \u0060docs/\u0060. | File | Lines | |---|---| | a.md | 9 |"),
    ).toBe("Found matches in docs/.")
  })

  it("keeps the contents of inline code", () => {
    expect(workerPreview("Use `path_name.*` to check the file_name_with_parts.")).toBe(
      "Use path_name.* to check the file_name_with_parts.",
    )
  })

  it("removes bold markers, heading markers and link destinations", () => {
    expect(workerPreview("\n## **See** [the guide](https://example.com/guide) ##\nMore")).toBe(
      "See the guide",
    )
    expect(workerPreview("See [\u0060docs/*\u0060](https://example.com/guide).")).toBe(
      "See docs/*.",
    )
  })
})
