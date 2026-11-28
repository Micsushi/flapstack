"""Expose one immutable synthetic record over MCP stdio."""

import json
import sys


TOOL = {
    "name": "get_record",
    "description": "Read a record from the benchmark Records connector by ID.",
    "inputSchema": {
        "type": "object",
        "properties": {"id": {"type": "string"}},
        "required": ["id"],
        "additionalProperties": False,
    },
    "annotations": {"readOnlyHint": True},
}


def respond(message):
    method = message.get("method")
    params = message.get("params", {})
    if method == "initialize":
        return {
            "protocolVersion": params.get("protocolVersion", "2024-11-05"),
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "benchmark Records", "version": "1"},
        }
    if method == "ping":
        return {}
    if method == "tools/list":
        return {"tools": [TOOL]}
    if method == "tools/call":
        found = params.get("name") == "get_record" and params.get("arguments") == {"id": "BENCH-007"}
        record = {"id": "BENCH-007", "title": "Verify invoice replay", "state": "Open"}
        return {"content": [{"type": "text", "text": json.dumps(record) if found else "Unknown record"}],
                "isError": not found}
    raise ValueError("Unknown MCP method")


if __name__ == "__main__":
    for line in sys.stdin:
        message = json.loads(line)
        if "id" not in message:
            continue
        reply = {"jsonrpc": "2.0", "id": message["id"]}
        try:
            reply["result"] = respond(message)
        except ValueError as error:
            reply["error"] = {"code": -32601, "message": str(error)}
        print(json.dumps(reply), flush=True)
