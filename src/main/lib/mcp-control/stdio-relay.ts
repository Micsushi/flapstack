import { createConnection } from "node:net"
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js"
import type { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import { isJSONRPCRequest, isJSONRPCResultResponse } from "@modelcontextprotocol/sdk/types.js"
import { signedMcpHttpFetch } from "./http-auth"
import { readProductMcpRuntimePointer } from "./live-discovery"
import { boundedMcpResult } from "./response-budget"
import type { McpCallerIdentity } from "./types"
import type { ToolExposure } from "./server"

export async function openDesktopMcpEndpoint() {
  const pointer = readProductMcpRuntimePointer()
  if (!pointer) return null
  const url = new URL(pointer.controlEndpoint)
  // A stale pointer from an unclean desktop shutdown must not disable the offline owner.
  // Once connected, HTTP failures never fall back to a second dispatch path.
  return await new Promise<string | null>((resolve, reject) => {
    const probe = createConnection({ host: url.hostname, port: Number(url.port) })
    probe.once("connect", () => {
      probe.destroy()
      resolve(pointer.controlEndpoint)
    })
    probe.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ECONNREFUSED") resolve(null)
      else reject(new Error("Could not confirm the local Flapstack MCP endpoint."))
    })
    probe.setTimeout(2500, () => probe.destroy(new Error("Connection timed out.")))
  })
}

export async function relayDesktopMcpStdio(
  endpoint: string,
  caller: McpCallerIdentity,
  exposure: ToolExposure,
  stdio: StdioServerTransport,
) {
  const remote = new StreamableHTTPClientTransport(new URL(endpoint), {
    fetch: signedMcpHttpFetch(endpoint, caller, exposure),
    reconnectionOptions: {
      initialReconnectionDelay: 250,
      maxReconnectionDelay: 1000,
      reconnectionDelayGrowFactor: 2,
      maxRetries: 1,
    },
  })
  remote.onmessage = (message) => {
    if (isJSONRPCResultResponse(message) && typeof message.result.protocolVersion === "string")
      remote.setProtocolVersion(message.result.protocolVersion)
    void stdio.send(message).catch(() => undefined)
  }
  stdio.onmessage = (message) => {
    const send = async () => {
      const offline = readProductMcpRuntimePointer()?.controlEndpoint !== endpoint
      let failure: {
        code: "tool-unavailable" | "invalid-caller" | "reconciliation-required"
        message: string
      }
      if (offline) {
        failure = {
          code: "tool-unavailable",
          message: "Reconnect to the running Flapstack profile.",
        }
      } else {
        try {
          await remote.send(message)
          return
        } catch (error) {
          failure =
            error instanceof StreamableHTTPError && error.code === 401
              ? {
                  code: "invalid-caller",
                  message: "The owner grant or active chat run is no longer valid.",
                }
              : {
                  code: "reconciliation-required",
                  message:
                    "The desktop could not confirm the request. Check the target or its audit before retrying.",
                }
        }
      }
      if (!isJSONRPCRequest(message)) return
      const response =
        message.method === "tools/call"
          ? {
              jsonrpc: "2.0" as const,
              id: message.id,
              result: boundedMcpResult({ ok: false, error: failure }),
            }
          : {
              jsonrpc: "2.0" as const,
              id: message.id,
              error: { code: -32000, message: failure.message },
            }
      await stdio.send(response)
    }
    void send().catch(() => undefined)
  }
  await remote.start()
  await stdio.start()
  return {
    close: async () => {
      await stdio.close()
      const timer = setTimeout(() => void remote.close(), 1500)
      timer.unref()
      try {
        await remote.terminateSession().catch(() => undefined)
      } finally {
        clearTimeout(timer)
        await remote.close()
      }
    },
  }
}
