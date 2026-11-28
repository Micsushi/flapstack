import { describe, expect, it } from "vitest"
import {
  agentCapabilityProfileSchema,
  agentProfileBoundedOverrideSchema,
} from "../src/shared/agent-profiles"
import {
  applyChatModeInstruction,
  CHAT_ROLES,
  resolveChatModePermission,
  toProviderChatMode,
} from "../src/shared/chat-mode"

describe("Chat roles", () => {
  it.each(CHAT_ROLES)("%s preserves Permissions and uses ordinary provider execution", (role) => {
    expect(resolveChatModePermission(role, "read-only")).toBe("read-only")
    expect(resolveChatModePermission(role, "auto-edit-project-only")).toBe("auto-edit-project-only")
    expect(toProviderChatMode(role)).toBe("agent")
  })

  it.each(["plan", "review"] as const)("preserves legacy %s permission ceilings", (mode) => {
    expect(resolveChatModePermission(mode, "full-access")).toBe("read-only")
  })

  it("adds role instructions only for explicitly selected behavior", () => {
    const prompt = "Fix the code."
    expect(applyChatModeInstruction(prompt, "write")).toBe(prompt)
    expect(applyChatModeInstruction(prompt, "planner")).toMatch(
      /Planner role:[\s\S]+Fix the code\.$/,
    )
    expect(applyChatModeInstruction(prompt, "reviewer")).toMatch(
      /Reviewer role:[\s\S]+Fix the code\.$/,
    )
    expect(applyChatModeInstruction(prompt, "coordinator")).toMatch(
      /Coordinator role:[\s\S]+Fix the code\.$/,
    )
  })

  it.each(["max", "ultra"])("accepts %s effort in profile definitions and overrides", (effort) => {
    expect(agentCapabilityProfileSchema.shape.reasoningEffort.parse(effort)).toBe(effort)
    expect(agentProfileBoundedOverrideSchema.shape.reasoningEffort.parse(effort)).toBe(effort)
  })
})
