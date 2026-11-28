"""Provide Goose one audited read-only fixture tool over MCP stdio."""

import json
from pathlib import Path
import sys

from records_fixture import respond as records


READ = {
    "name": "read_file", "description": "Read a text file from the benchmark's local vault fixture.",
    "inputSchema": {
        "type": "object", "properties": {"path": {"type": "string"}},
        "required": ["path"], "additionalProperties": False,
    },
    "annotations": {"readOnlyHint": True},
}


def read_fixture(message, workspace):
    method = message.get("method")
    if method == "tools/list":
        return {"tools": [READ]}, None
    if method != "tools/call":
        return records(message), None
    params = message.get("params", {})
    args = params.get("arguments", {})
    path = args.get("path")
    if params.get("name") == "read_file" and isinstance(path, str):
        target = (workspace / path).resolve()
        if target.is_relative_to(workspace / "vault") and target.suffix == ".md" and target.is_file():
            body = target.read_text(encoding="utf-8")
            return {"content": [{"type": "text", "text": body}]}, target.relative_to(workspace).as_posix()
    return {"content": [{"type": "text", "text": "File outside the benchmark vault or missing."}], "isError": True}, None


def main():
    policy, workspace, evidence_path = sys.argv[1:]
    workspace = Path(workspace).resolve()
    for line in sys.stdin:
        message = json.loads(line)
        if "id" not in message:
            continue
        response = {"jsonrpc": "2.0", "id": message["id"]}
        try:
            if policy == "fixture-read":
                result, fixture_path = read_fixture(message, workspace)
            else:
                result, fixture_path = records(message), None
            response["result"] = result
            if message.get("method") == "tools/call":
                safe = {"type": "tool_execution_end", "error": bool(result.get("isError"))}
                if fixture_path:
                    safe.update(name="read_file", fixture_path=fixture_path,
                                result_text=result["content"][0]["text"][:512])
                elif policy == "connector-read":
                    item = {"type": "mcp_tool_call", "tool": "get_record", "server": "benchmark_records",
                            "status": "failed" if result.get("isError") else "completed"}
                    if not result.get("isError"):
                        item.update(arguments={"id": "BENCH-007"}, result=result, error=None)
                    safe = {"type": "item.completed", "item": item}
                with Path(evidence_path).open("a", encoding="utf-8") as evidence:
                    evidence.write(json.dumps(safe) + "\n")
        except (OSError, ValueError) as error:
            response["error"] = {"code": -32601, "message": type(error).__name__}
        print(json.dumps(response), flush=True)


if __name__ == "__main__":
    main()
