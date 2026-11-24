import { fileURLToPath } from "node:url"
import Database from "better-sqlite3"
import { drizzle } from "drizzle-orm/better-sqlite3"
import { migrate } from "drizzle-orm/better-sqlite3/migrator"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js"
import { afterEach, describe, expect, it, vi } from "vitest"
import { readMcpCallerIdentity, readMcpLaunch } from "../src/main/lib/mcp-control/identity"
import * as schema from "../src/main/lib/db/schema"
import { testRuntimeSnapshotSqlValues } from "./agent-runtime-test-db"

import { startProductMcpRuntime } from "../src/main/lib/mcp-control/desktop-invocation"
import { childLiveKey, CHILD_LIVE_KEY } from "../src/main/lib/mcp-control/child-live-key"
import { closeDatabase } from "../src/main/lib/db"

let runtime: Awaited<ReturnType<typeof startProductMcpRuntime>> | undefined
const transports: StdioClientTransport[] = []
const directories: string[] = []

afterEach(async () => {
  await Promise.all(transports.splice(0).map((transport) => transport.close()))
  await runtime?.stop()
  runtime = undefined
  closeDatabase()
  vi.unstubAllEnvs()
  directories.splice(0).forEach((directory) => rmSync(directory, { recursive: true, force: true }))
})

describe("Flapstack MCP stdio transport", () => {
  it("rejects startup without launcher-owned caller identity", () => {
    expect(() =>
      readMcpLaunch([], {
        FLAPSTACK_MCP_CHAT_ID: "fixture-chat",
        FLAPSTACK_MCP_RUN_ID: "fixture-run",
      }),
    ).toThrow(/launcher-issued MCP credential/)
    expect(() => readMcpCallerIdentity({})).toThrow(/launcher-provided caller identity/)
    expect(() => readMcpCallerIdentity({ FLAPSTACK_MCP_CHAT_ID: "chat-without-run" })).toThrow(
      /launcher-provided caller identity/,
    )
  })

  it("lists and calls ping and describe through a real stdio child", async () => {
    const directory = mkdtempSync(join(tmpdir(), "flapstack-mcp-stdio-"))
    directories.push(directory)
    const databasePath = join(directory, "agents.db")
    const database = new Database(databasePath)
    migrate(drizzle(database, { schema }), {
      migrationsFolder: resolve(process.cwd(), "drizzle"),
    })
    database
      .prepare(
        "INSERT INTO chats (id, scope, permission_mode, mcp_exposure_enabled) VALUES ('chat-transport-test', 'global', 'read-only', 1)",
      )
      .run()
    database
      .prepare(
        `INSERT INTO agent_runs (
          id, chat_id, harness, permission_mode, status, started_at,
          runtime_snapshot_version, runtime_preference, runtime_preference_source,
          resolved_runtime, runtime_adapter_version, runtime_protocol_version,
          runtime_capability_snapshot, runtime_control_snapshot
        ) VALUES ('run-transport-test', 'chat-transport-test', 'codex', 'read-only',
          'running', 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(...testRuntimeSnapshotSqlValues())
    database.close()
    vi.stubEnv("FLAPSTACK_DB_PATH", databasePath)
    vi.stubEnv("FLAPSTACK_CONFIG_DIR", directory)
    runtime = await startProductMcpRuntime(databasePath, () => {})
    const entry = fileURLToPath(new URL("../src/main/mcp-control-stdio.ts", import.meta.url))
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", entry],
      env: {
        ELECTRON_RUN_AS_NODE: "1",
        PATH: process.env.PATH ?? "",
        [CHILD_LIVE_KEY]: childLiveKey("chat-transport-test", "run-transport-test"),
        FLAPSTACK_CONFIG_DIR: directory,
        FLAPSTACK_MCP_CHAT_ID: "chat-transport-test",
        FLAPSTACK_MCP_RUN_ID: "run-transport-test",
        FLAPSTACK_MCP_PERMISSION_MODE: "read-only",
        FLAPSTACK_MCP_TOOL_EXPOSURE: "direct",
        FLAPSTACK_DB_PATH: databasePath,
      },
      stderr: "pipe",
    })
    transports.push(transport)
    const client = new Client({ name: "flapstack-test-client", version: "1.0.0" })
    await client.connect(transport)

    expect(client.getInstructions()).toContain(
      "create and launch child agent chats across supported providers",
    )
    expect(client.getInstructions()).toContain("Use spawn_thread")

    const listed = await client.listTools()
    // Antigravity compiles tool parameter patterns with RE2, which rejects lookaround.
    for (const tool of listed.tools) {
      expect(JSON.stringify(tool.inputSchema), tool.name).not.toMatch(/\(\?(?:[=!]|<[=!])/)
    }
    expect(listed.tools.map((tool) => tool.name)).toEqual([
      "stop_run",
      "steer_run",
      "retry_run",
      "list_pending_approvals",
      "respond_to_approval",
      "answer_agent_question",
      "fork_chat",
      "handoff_chat",
      "ask_side_question",
      "set_chat_tags",
      "create_worktree",
      "list_changed_files",
      "read_git_diff",
      "undo_run_changes",
      "speak_reply",
      "stop_speech",
      "update_speech_settings",
      "list_agent_profiles",
      "bind_agent_profile",
      "ping",
      "describe",
      "list_projects",
      "list_tasks",
      "list_chats",
      "list_providers",
      "list_models",
      "read_chat",
      "read_messages",
      "read_run",
      "update_chat_settings",
      "list_runs",
      "list_worktrees",
      "list_artifacts",
      "search",
      "create_chat",
      "spawn_thread",
      "create_project",
      "attach_record_task_chat",
      "detach_record_task_chat",
      "preview_record_task_worktree",
      "open_record_task_worktree",
      "create_task",
      "rename_item",
      "archive_item",
      "move_chat",
      "pin_item",
      "restore_item",
      "add_attachment",
      "request_visual_capture",
      "read_visual_context",
      "write_attachment_to_worktree",
      "launch_run",
      "wait_for_chats",
      "tool_search",
    ])

    const ping = await client.callTool({ name: "ping", arguments: {} })
    expect(ping.structuredContent).toMatchObject({
      ok: true,
      data: { status: "ok", caller: { chatId: "chat-transport-test" } },
    })

    const describe = await client.callTool({ name: "describe", arguments: {} })
    expect(describe.structuredContent).toMatchObject({
      ok: true,
      data: { transport: "stdio" },
    })
    const projects = await client.callTool({ name: "list_projects", arguments: {} })
    expect(projects.structuredContent).toEqual({ ok: true, data: { items: [], nextCursor: null } })
    const seeded = new Database(databasePath)
    const history = Array.from({ length: 30 }, (_, index) => ({
      id: String(index),
      role: "assistant",
      parts: [{ type: "text", text: '\u6f22\u5b57\u{1f98a}"\\\n'.repeat(1400) }],
    }))
    seeded
      .prepare(
        "INSERT INTO sub_chats(id,chat_id,harness,permission_mode,messages) VALUES ('history','chat-transport-test','codex','read-only',?)",
      )
      .run(JSON.stringify(history))
    seeded.close()
    let cursor: string | null = null
    const returned = []
    do {
      const response = await client.callTool({
        name: "read_chat",
        arguments: { chatId: "chat-transport-test", limit: 50, ...(cursor ? { cursor } : {}) },
      })
      expect(
        Buffer.byteLength(JSON.stringify({ jsonrpc: "2.0", id: 42, result: response })),
      ).toBeLessThanOrEqual(65536)
      const page: {
        items: Array<{ id: string; textTruncated: boolean }>
        nextCursor: string | null
        truncated?: boolean
      } = (response.structuredContent as { data: never }).data
      if (!returned.length) expect(page.truncated).toBe(true)
      expect(page.items.length).toBeGreaterThan(0)
      for (const item of page.items) expect(item.textTruncated).toBe(true)
      returned.unshift(...page.items.map((item) => item.id))
      cursor = page.nextCursor
    } while (cursor && returned.length < history.length)
    expect(returned).toEqual(history.map(({ id }) => id))
    expect(cursor).toBeNull()

    const audited = new Database(databasePath, { readonly: true })
    expect(
      audited
        .prepare(
          "SELECT count(DISTINCT invocation_id) count FROM mcp_audit_records WHERE status = 'completed' AND tool_name IN ('ping', 'describe', 'list_projects')",
        )
        .get(),
    ).toEqual({ count: 3 })
    audited.close()

    await runtime.stop()
    runtime = undefined
    for (const request of [
      { name: "list_projects", arguments: {} },
      { name: "create_chat", arguments: { scope: "global", name: "Offline" } },
    ]) {
      expect((await client.callTool(request)).structuredContent).toMatchObject({
        ok: false,
        error: { code: "tool-unavailable" },
      })
    }
    await client.close()
  })
})
