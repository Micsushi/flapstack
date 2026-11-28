/** Drive the normal Flapstack launch service through its isolated dev test controls. */

import { spawn, spawnSync } from "node:child_process"
import { createHash, randomBytes } from "node:crypto"
import { createReadStream } from "node:fs"
import { cp, lstat, mkdir, readdir, readFile, realpath, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import path from "node:path"
import { performance } from "node:perf_hooks"
import { setTimeout as delay } from "node:timers/promises"

const request = JSON.parse(await readFile(process.argv[2], "utf8"))
const temporary = path.dirname(process.argv[2])
const root = await realpath(
  process.env.HARNESS_BENCH_FLAPSTACK_BUILD ?? "D:/AgentScratch/flapstack-activity-codex-20261125",
)
const require = createRequire(path.join(root, "package.json"))
const { Client } = require("@modelcontextprotocol/sdk/client/index.js")
const { StreamableHTTPClientTransport } = require("@modelcontextprotocol/sdk/client/streamableHttp.js")
const electron = await realpath(path.join(root, "node_modules/electron/dist/electron.exe"))
const mainEntry = path.join(root, "out/main/index.js")
const hash = createHash("sha256")
for await (const chunk of createReadStream(mainEntry)) hash.update(chunk)
const buildHash = hash.digest("hex")

const pid = process.pid
const launchIdentity = `${pid}-${randomBytes(6).toString("hex")}`
const instance = `stage6-perf-${launchIdentity}`
const profile = `Flapstack Dev ${instance}`
const runToken = `s6-${launchIdentity}-${randomBytes(6).toString("hex")}`
const appData = path.join(temporary, "appdata")
await mkdir(appData)
const expectedProfile = path.join(appData, profile)
const env = {
  ...process.env,
  APPDATA: appData,
  FLAPSTACK_DEV_CHECKOUT: root,
  FLAPSTACK_DEV_INSTANCE: instance,
  FLAPSTACK_DEV_MCP_PROFILE: profile,
  FLAPSTACK_STAGE6_HEADLESS: "1",
  FLAPSTACK_STAGE6_PERFORMANCE_PROFILE: "1",
  FLAPSTACK_STAGE6_RUN_TOKEN: runToken,
  FLAPSTACK_KEEP_RENDERER_ACTIVE: "1",
}
for (const name of [
  "ELECTRON_RUN_AS_NODE", "ELECTRON_RENDERER_URL", "FLAPSTACK_PREVIEW_HEADLESS",
  "FLAPSTACK_PREVIEW_INSTANCE", "FLAPSTACK_PREVIEW_RUN_TOKEN", "FLAPSTACK_DEV_MCP_DESCRIPTOR",
]) delete env[name]

const started = performance.now()
const child = spawn(electron, [root, `--flapstack-stage6-run=${runToken}`], {
  cwd: root,
  stdio: ["ignore", "ignore", "ignore"],
  windowsHide: true,
  env,
})
let launchError = false
child.on("error", () => { launchError = true })
let client, helper, provenProfile
let stage = "test endpoint"
const launcherDiscovery = {}
try {
  let descriptor
  const candidates = [expectedProfile, path.join(process.env.APPDATA, profile)]
  const deadline = performance.now() + 35000
  while (!descriptor) {
    if (launchError || child.exitCode != null || performance.now() >= deadline) {
      throw Error("Isolated hidden Flapstack did not publish its test endpoint")
    }
    for (const userData of candidates) {
      try {
        const raw = await readFile(path.join(userData, "dev-test-control-mcp.json"), "utf8")
        const item = JSON.parse(raw)
        if (item.pid === child.pid && item.profile === profile
          && item.userDataPath.toLowerCase() === userData.toLowerCase()
          && await realpath(item.checkout) === root && /^http:\/\/127\.0\.0\.1:\d+\/mcp$/.test(item.url)) {
          descriptor = item
          provenProfile = await realpath(userData)
          break
        }
      } catch (error) {
        if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error
      }
    }
    if (!descriptor) await delay(150)
  }
  client = new Client({ name: "flapstack-v1-harness-benchmark", version: "1.0.0" })
  stage = "test client initialization"
  await client.connect(new StreamableHTTPClientTransport(new URL(descriptor.url), {
    requestInit: { headers: { Authorization: "Bearer " + descriptor.token } },
  }), { timeout: 6500 })
  await call("get_test_environment", {})
  const startupSeconds = (performance.now() - started) / 1000
  stage = "launcher caller setup"
  helper = await call("prepare_product_mcp_caller", {
    harness: "codex", name: "Harness benchmark launcher", permissionMode: "full-access",
  })
  stage = "launcher exposure setup"
  await call("set_product_mcp_exposure", { chatId: helper.chatId, enabled: true })
  stage = "launcher tool discovery"
  await discoverLauncherTools(launcherDiscovery)

  const { model_id: model, effort } = request.setting
  const selection = { model, reasoningEffort: effort }
  stage = "chat setup"
  const chat = await product("create_chat", {
    scope: "global", name: request.name, harness: "codex", ...selection,
  })
  const permissionMode = request.tool_policy === "fixture-write"
    ? "auto-edit-project-only" : "read-only"
  const settings = await product("update_chat_settings", {
    chatId: chat.id, ...selection, permissionMode,
  })
  if (settings.permissionMode !== permissionMode) throw Error("Flapstack permission did not apply")
  if (!/^[a-f0-9-]{36}$/i.test(chat.id)) throw Error("Flapstack returned an unexpected chat ID")
  let workspace = path.join(provenProfile, "data", "global-chats", chat.id)
  if (request.tool_policy !== "none") {
    await mkdir(workspace, { recursive: true })
    const actual = await realpath(workspace)
    const relative = path.relative(provenProfile, actual)
    if (relative !== path.join("data", "global-chats", chat.id)) {
      throw Error("Flapstack global chat workspace escaped its profile")
    }
    workspace = actual
    for (const file of await readdir(request.workspace)) {
      await cp(path.join(request.workspace, file), path.join(workspace, file), {
        recursive: true, errorOnExist: true, force: false,
      })
    }
  }
  const outcomes = []
  let subChatId
  for (const [index, initialPrompt] of request.prompts.entries()) {
    stage = `turn ${index + 1}`
    const startTurn = performance.now()
    const run = await product("launch_run", {
      chatId: chat.id, initialPrompt, ...selection,
      idempotencyKey: `bench-${chat.id}-${index}`,
    })
    const turnDeadline = startTurn + request.timeout_seconds * 1000
    while (true) {
      if (performance.now() >= turnDeadline) throw Error("Flapstack turn timed out")
      const state = await call("get_run_state", { runId: run.runId })
      const status = state.run?.status
      if (status === "success") {
        subChatId = state.run.subChatId
        if (state.run.permissionMode !== permissionMode) throw Error("Flapstack run permission changed")
        if (request.tool_policy !== "none") {
          const actual = state.run.worktreePath && await realpath(state.run.worktreePath)
          if (actual?.toLowerCase() !== workspace.toLowerCase()) {
            throw Error("Flapstack run did not use the staged fixture directory")
          }
        }
        outcomes.push({
          seconds: (performance.now() - startTurn) / 1000,
          run_id: run.runId, permission_mode: state.run.permissionMode,
          app_started_at: state.run.startedAt, app_completed_at: state.run.completedAt,
        })
        break
      }
      if (["failure", "error", "cancelled", "interrupted"].includes(status)) {
        throw Error(`Flapstack turn ended with status ${status}`)
      }
      await delay(250)
    }
  }
  stage = "native session lookup"
  const conversation = await call("get_chat_state", { subChatId, messageLimit: 1 })
  if (request.tool_policy === "fixture-write") {
    for (const file of ["event_totals.py", "test_event_totals.py"]) {
      const source = path.join(workspace, file)
      const stat = await lstat(source)
      if (!stat.isFile() || stat.size > 99999 || (await realpath(source)).toLowerCase() !== source.toLowerCase()) {
        throw Error("Flapstack fixture result was not a bounded workspace file")
      }
      await cp(source, path.join(request.workspace, file))
    }
  }
  console.log(JSON.stringify({
    session: chat.id, native_session: conversation.subChat.sessionId,
    provider: "Flapstack Sandbox Codex App Server",
    version: require("./package.json").version,
    main_entry_sha256: buildHash, startup_seconds: startupSeconds,
    launcher_discovery: launcherDiscovery, outcomes,
  }))
} catch (error) {
  const retained = launcherDiscovery.seconds === undefined ? ""
    : " [launcher_discovery=" + JSON.stringify(launcherDiscovery) + "]"
  if (error.message.startsWith("Flapstack") || error.message.startsWith("Isolated hidden")) {
    if (!retained) throw error
    throw Error(error.message + retained)
  }
  const kind = [error.name, error.code].filter(value => /^[a-z0-9_-]{1,32}$/i.test(value ?? "")).join(" ")
  throw Error(`Flapstack failed during ${stage} (${kind || "unclassified"})` + retained)
} finally {
  if (client) {
    if (helper) await call("cleanup_product_mcp_caller", { chatId: helper.chatId }).catch(() => {})
    await client.close().catch(() => {})
  }
  if (child.pid && child.exitCode == null && child.signalCode == null) {
    const exited = new Promise(resolve => child.once("exit", resolve))
    spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"], {
      stdio: "ignore", windowsHide: true, timeout: 8000,
    })
    await Promise.race([exited, delay(1500, undefined, { ref: false })])
  }
  if ((child.exitCode != null || child.signalCode != null) && provenProfile) {
    const actual = await realpath(provenProfile).catch(() => null)
    if (actual?.toLowerCase() === path.resolve(provenProfile).toLowerCase()) {
      await rm(provenProfile, { recursive: true, force: true, maxRetries: 4 }).catch(() => {})
    }
  }
}

async function discoverLauncherTools(trace) {
  const started = performance.now()
  const deadline = started + 16000
  const timeoutRemaining = () => {
    const remaining = Math.floor(deadline - performance.now())
    if (remaining <= 0) throw Error("Flapstack launcher discovery budget elapsed")
    return Math.min(6500, remaining)
  }
  const request = async (name, args) => {
    const timeout = timeoutRemaining()
    const rpcStarted = performance.now()
    try {
      return await call(name, args, timeout)
    } catch (error) {
      const timedOut = error.name === "McpError" && error.code === -32001
        && error.message === "MCP error -32001: Request timed out" && error.data?.timeout === timeout
      if (!timedOut || trace.retry || deadline - performance.now() <= 250) throw error
      const retry = {
        rpc: name, call_id: args.callId ?? null,
        initial_timeout_ms: timeout,
        initial_seconds: (performance.now() - rpcStarted) / 1000,
      }
      trace.retry = retry
      const retryStarted = performance.now()
      try {
        await delay(250)
        const result = await call(name, args, timeoutRemaining())
        retry.status = "returned"
        return result
      } catch (retryError) {
        retry.status = "failed"
        throw retryError
      } finally {
        retry.seconds_including_wait = (performance.now() - retryStarted) / 1000
      }
    }
  }
  try {
    await product("tool_search", { query: "update_chat_settings launch_run" }, request)
    trace.status = "completed"
  } catch (error) {
    trace.status = "failed"
    throw error
  } finally {
    trace.seconds = (performance.now() - started) / 1000
  }
}

async function call(name, args, timeout = 6500) {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout })
  if (result.isError) throw Error(`Flapstack test tool ${name} failed`)
  const value = result.structuredContent?.result ?? result.structuredContent
    ?? JSON.parse(result.content[0].text)
  if (value.ok === false) throw Error(`Flapstack test tool ${name} declined`)
  return value
}

async function product(name, args, rpc = call) {
  const first = await rpc("start_product_mcp_call", {
    chatId: helper.chatId, runId: helper.runId, toolName: name, arguments: args,
  })
  const callId = first.id ?? first.callId
  if (!callId) throw Error(`Flapstack product tool ${name} did not return a call ID`)
  const deadline = performance.now() + 12000
  while (performance.now() < deadline) {
    const next = await rpc("get_product_mcp_call", { callId })
    if (next.status === "completed" && next.response?.ok !== false) {
      return next.response?.data ?? next.response
    }
    if (next.status !== "running") throw Error(`Flapstack product tool ${name} failed`)
    await delay(100)
  }
  throw Error(`Flapstack product tool ${name} did not complete`)
}
