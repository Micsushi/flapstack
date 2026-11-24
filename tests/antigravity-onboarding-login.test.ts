import { EventEmitter, once } from "node:events"
import { PassThrough } from "node:stream"
import { beforeEach, expect, it, vi } from "vitest"

const { spawn, openExternal, integration } = vi.hoisted(() => ({
  spawn: vi.fn(),
  openExternal: vi.fn(async (_url: string) => true),
  integration: vi.fn(async () => ({ state: "connected" })),
}))
vi.mock("node:child_process", () => ({ spawn }))
vi.mock("../src/main/lib/open-external", () => ({ openExternalSafe: openExternal }))
vi.mock("../src/main/lib/agent-runtime/antigravity/adapter", () => ({
  resolveAntigravityBinary: () => "fixture-agy",
  antigravityIntegration: integration,
}))

import {
  beginAntigravityLogin,
  antigravityLoginStatus,
  submitAntigravityCode,
  cancelAntigravityLogin,
} from "../src/main/lib/agent-runtime/antigravity/login"

function fixtureProcess() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    kill: vi.fn(() => child.emit("close", null)),
  })
  spawn.mockReturnValueOnce(child)
  return child
}

beforeEach(() => vi.clearAllMocks())

it("opens only the Google sign-in URL and waits for provider status after an explicit code", async () => {
  const child = fixtureProcess()
  expect(beginAntigravityLogin("owned-login")).toEqual({ state: "starting", canOpenBrowser: false })
  expect(spawn).toHaveBeenCalledWith("fixture-agy", ["--login"], expect.anything())
  child.stdout.write("https://example.invalid/o/oauth2/v2/auth\n")
  expect(openExternal).not.toHaveBeenCalled()
  child.stderr.write("https://accounts.google.com/o/oauth2/v2/auth?state=fixture\n")
  expect(openExternal).toHaveBeenCalledExactlyOnceWith(
    "https://accounts.google.com/o/oauth2/v2/auth?state=fixture",
  )
  expect(antigravityLoginStatus("owned-login")).toEqual({ state: "waiting", canOpenBrowser: true })
  expect(() => submitAntigravityCode("different-flow", "fixture")).toThrow()
  const input = once(child.stdin, "data")
  submitAntigravityCode("owned-login", "fixture-code")
  expect(String((await input)[0])).toBe("fixture-code\n")
  expect(antigravityLoginStatus("owned-login").state).toBe("verifying")
  child.emit("close", 0)
  await vi.waitFor(() => expect(antigravityLoginStatus("owned-login").state).toBe("connected"))
  cancelAntigravityLogin("owned-login")
})

it("leaves an unconfirmed provider outcome distinct from a confirmed login", async () => {
  const child = fixtureProcess()
  beginAntigravityLogin("unconfirmed-login")
  integration.mockResolvedValueOnce({ state: "unknown" })
  child.emit("close", 0)
  await vi.waitFor(() =>
    expect(antigravityLoginStatus("unconfirmed-login").state).toBe("unconfirmed"),
  )
  cancelAntigravityLogin("unconfirmed-login")
})
