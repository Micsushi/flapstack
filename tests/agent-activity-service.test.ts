import { afterEach, expect, it, vi } from "vitest"
import { getAgentActivityStore } from "../src/main/lib/agent-runtime/activity-service"
import { createActivityTestDatabase, seedRuntimeRun } from "./agent-activity-test-db"

const { currentDatabase } = vi.hoisted(() => ({ currentDatabase: vi.fn() }))

vi.mock("../src/main/lib/db", () => ({ getDatabase: currentDatabase }))
vi.mock("electron", () => ({ BrowserWindow: { getAllWindows: () => [] } }))

const opened: ReturnType<typeof createActivityTestDatabase>[] = []

afterEach(() => {
  currentDatabase.mockReset()
  for (const database of opened.splice(0)) {
    if (database.open) database.close()
  }
})

it("writes activity through the new connection after database maintenance", () => {
  const before = createActivityTestDatabase()
  const after = createActivityTestDatabase()
  opened.push(before, after)
  currentDatabase.mockReturnValue(before)
  expect(
    getAgentActivityStore().query({ runId: seedRuntimeRun(before).runId }).events,
  ).toHaveLength(0)
  before.close()

  currentDatabase.mockReturnValue(after)
  const { runId } = seedRuntimeRun(after)
  const store = getAgentActivityStore()
  store.append(runId, {
    kind: "lifecycle",
    phase: "started",
    displayClass: "status",
    privacyClass: "public",
    provider: "codex-app-server",
    payload: { state: "started" },
  })
  expect(store.query({ runId }).events).toHaveLength(1)
})
