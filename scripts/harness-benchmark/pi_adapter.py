"""Measure the pinned Pi JSON-RPC CLI with an in-memory chat."""

import hashlib
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import time

from stream_protocol import JsonLines


def main():
    request = json.load(sys.stdin)
    policy = request["tool_policy"]
    if policy not in {"none", "fixture-read", "connector-read"} or request["cache_disabled"]:
        raise ValueError("Pi supports no tools, local fixture reads, the Records fixture, and provider-managed caching")
    setting = request["setting"]
    vault = request.get("vault_mode")
    workspace = Path(request["workspace"])
    context = workspace / "AGENTS.md"
    if vault == "fixture-on":
        if not context.is_file() or any((directory / filename).exists()
                                       for directory in workspace.parents
                                       for filename in ("AGENTS.md", "AGENTS.override.md", "CLAUDE.md")):
            raise ValueError("Vault context is absent or another instruction file is visible above the fixture")
    elif vault and (context.exists() or (workspace / "vault").exists()):
        raise ValueError("Unexpected vault context in a vault-disabled workspace")
    setup = Path(os.getenv("HARNESS_BENCH_SETUP", "D:/AgentScratch/ten-harness-setup-20261126"))
    package = setup / "pi/node_modules/@earendil-works/pi-coding-agent"
    version = json.loads((package / "package.json").read_text(encoding="utf-8"))["version"]
    user_agent = Path(os.getenv("PI_CODING_AGENT_DIR", str(Path.home() / ".pi/agent")))
    with tempfile.TemporaryDirectory(prefix="pi-benchmark-auth-") as auth:
        shutil.copyfile(user_agent / "auth.json", Path(auth) / "auth.json")
        (Path(auth) / "settings.json").write_text('{"cacheWarming":"off"}', encoding="utf-8")
        trace = Path(auth) / "wire.jsonl"
        trace.touch()
        env = {**os.environ, "PI_CODING_AGENT_DIR": auth, "HARNESS_BENCH_CODEX_TRACE": str(trace)}
        if vault:
            env["HARNESS_BENCH_VERIFY_VAULT"] = "1"
        command = [
            "node", str(package / "dist/bundle/cli.js"), "--mode", "rpc", "--no-session",
            "--no-extensions", *([] if vault == "fixture-on" else ["--no-context-files"]), "--no-skills",
            "--no-prompt-templates", "--no-approve", "--model", f'openai-codex/{setting["model_id"]}',
            "--thinking", setting["effort"], "-e", str(Path(__file__).with_name("pi_request_trace.js")),
        ]
        if policy == "none":
            command.extend(["--no-tools", "--no-mcp"])
        elif policy == "fixture-read":
            command.extend(["--no-mcp", "--tools", "read", "-e",
                            str(Path(__file__).with_name("pi_fixture_read.js"))])
        else:
            fixture = str(Path(__file__).with_name("records_fixture.py"))
            (Path(auth) / "mcp.json").write_text(json.dumps({
                "mcpServers": {"benchmark_records": {
                    "command": sys.executable, "args": [fixture], "exposure": "direct",
                    "description": "Read-only benchmark Records fixture",
                }},
            }), encoding="utf-8")
            command.extend(["-e", "builtin:mcp", "--tools", "mcp__benchmark_records__get_record"])
        report = run(request, command, env, version, trace)
        if vault:
            openings = [next((event.get("fixture_context_seen") for event in turn.get("request_trace", [])
                              if event["event"] == "request"), None) for turn in report["turns"]]
            report["vault_evidence"] = {
                "mode": vault if openings and all(seen is (vault == "fixture-on") for seen in openings) else "unverified",
                "source": "provider request trace and isolated workspace",
                "fixture_context_seen": openings[0] if openings else None,
            }
    print(json.dumps(report, ensure_ascii=True))


def run(request, command, env, version, trace):
    timeout = request["timeout_seconds"]
    turns = []
    previous = 0
    with JsonLines(command, request["workspace"], env) as stream:
        stream.send({"type": "get_state", "id": "state"})
        while True:
            timestamp, row = stream.receive(stream.started + timeout)
            if row.get("id") == "state":
                if row.get("success") is not True:
                    raise RuntimeError("Pi rejected get_state")
                state = row["data"]
                launch_seconds = timestamp - stream.started
                break
        for index, prompt in enumerate(request["prompts"]):
            start = time.perf_counter() if index else stream.started
            sent = time.perf_counter()
            stream.send({"type": "prompt", "id": str(index), "message": prompt})
            turn = read_turn(stream, str(index), sent + timeout, start, request)
            previous = attach_wire_evidence(turn, trace, previous)
            turn["prompt_dispatch_seconds"] = sent - start
            if index == 0:
                turn["launch_to_ready_seconds"] = launch_seconds
            turns.append(turn)
    return {"session": state["sessionId"], "version": version, "provider": "Pi openai-codex", "turns": turns}


def attach_wire_evidence(turn, trace, previous):
    rows = []
    for line in trace.read_text(encoding="utf-8").splitlines():
        try:
            row = json.loads(line)
        except ValueError:
            continue
        if isinstance(row.get("id"), int) and row["id"] > previous:
            rows.append(row)
    turn["harness_cached_input_tokens"] = turn.pop("cached_input_tokens", None)
    turn["first_request_cached_input_tokens"] = None
    requests = [row for row in rows if row["event"] == "request"]
    usage_by_id = {row["response_id"]: row for row in rows if row["event"] == "usage"
                   and row.get("response_id") in turn["response_ids"]}
    usage = sorted(usage_by_id.values(), key=lambda row: row["id"])
    verified_counts = [row["cached_input_tokens"] for row in usage if "cached_input_tokens" in row]
    if len(verified_counts) == len(turn["response_ids"]) and verified_counts:
        turn["cached_input_tokens"] = sum(verified_counts)
    elif turn["harness_cached_input_tokens"]:
        turn["cached_input_tokens"] = turn["harness_cached_input_tokens"]
    if requests and usage and usage[0]["id"] == requests[0]["id"]:
        turn["first_request_cached_input_tokens"] = usage[0].get("cached_input_tokens")
    elif len(turn["response_ids"]) == 1 and turn.get("cached_input_tokens"):
        turn["first_request_cached_input_tokens"] = turn["cached_input_tokens"]
    if rows:
        offset = rows[0]["ms"]
        for row in rows:
            row["seconds_from_first_request"] = (row.pop("ms") - offset) / 1000
        turn["request_trace"] = rows
    return max((row["id"] for row in rows), default=previous)


def read_turn(stream, prompt_id, deadline, start, request):
    messages = []
    events = []
    system = {}
    first_output = None
    workspace = Path(request["workspace"]).resolve()
    fixture_paths = {}
    policy = request["tool_policy"]
    allowed_tool = {"fixture-read": "read", "connector-read": "mcp__benchmark_records__get_record"}.get(policy)
    while True:
        timestamp, row = stream.receive(deadline)
        kind = row.get("type")
        relative = timestamp - start
        if kind == "response" and row.get("id") == prompt_id and row.get("success") is not True:
            raise RuntimeError("Pi rejected prompt")
        if kind == "tool_execution_start" and row.get("toolName") != allowed_tool:
            raise RuntimeError("Pi unexpectedly executed a tool")
        if kind == "message_update":
            event = row.get("assistantMessageEvent", {})
            if first_output is None and event.get("type") == "text_delta":
                first_output = relative
            continue
        if kind == "message_end":
            message = row["message"]
            if message["role"] == "assistant":
                messages.append(message)
            elif message["role"] == "system":
                system = {key: len(value) for key, value in message.get("sections", {}).items()
                          if isinstance(value, str)}
        evidence = {"type": kind, "seconds": relative}
        if kind in {"tool_execution_start", "tool_execution_end"}:
            evidence.update(tool=row.get("toolName"), call=row.get("toolCallId"), error=row.get("isError"))
        if kind == "tool_execution_start" and policy == "fixture-read":
            target = row.get("args", {}).get("path")
            if isinstance(target, str):
                path = (workspace / target).resolve()
                if path.is_relative_to(workspace) and path.is_file():
                    fixture_paths[row["toolCallId"]] = path.relative_to(workspace).as_posix()
                    evidence["fixture_path"] = fixture_paths[row["toolCallId"]]
        if kind == "tool_execution_end" and row.get("toolCallId") in fixture_paths and not row.get("isError"):
            result = row.get("result", {})
            body = "".join(part.get("text", "") for part in result.get("content", [])
                           if part.get("type") == "text")
            evidence.update(fixture_path=fixture_paths[row["toolCallId"]],
                            result_text=body[:512],
                            result_text_sha256=hashlib.sha256(body.encode("utf-8")).hexdigest())
        if kind == "tool_execution_start" and policy == "connector-read":
            evidence["benchmark_record_requested"] = row.get("args") == {"id": "BENCH-007"}
        if kind == "tool_execution_end" and policy == "connector-read":
            evidence["result_text"] = "".join(
                part.get("text", "") for part in row.get("result", {}).get("content", [])
                if part.get("type") == "text"
            )[:512]
        events.append(evidence)
        if kind == "agent_settled":
            break
    if not messages or messages[-1].get("stopReason") in {"aborted", "error", "toolUse"}:
        raise RuntimeError("Pi did not finish with a successful assistant message")
    final = messages[-1]
    verified = {(message.get("model"), message.get("providerThinkingLevel"), message.get("provider"))
                 for message in messages if message.get("responseId") }
    if len(verified) != 1 or final.get("provider") != "openai-codex":
        raise RuntimeError("Pi did not report one consistent OpenAI Codex model and effort")
    model, effort, _ = verified.pop()
    usage = [m["usage"] for m in messages if m.get("responseId")]
    breakdown = {
        "input_tokens": sum(u["input"] + u["cacheRead"] + u["cacheWrite"] for u in usage),
        "cached_input_tokens": sum(u["cacheRead"] for u in usage),
        "cache_write_input_tokens": sum(u["cacheWrite"] for u in usage),
        "output_tokens": sum(u["output"] for u in usage),
        "reasoning_output_tokens": sum(u["reasoning"] for u in usage),
    } if usage and all(u.get("totalTokens", 0) > 0 for u in usage) else {}
    durations = [m.get("durationMs") for m in messages if m.get("durationMs") is not None]
    native = sum(durations) if messages and len(durations) == len(messages) else None
    return {
        **breakdown, "model": model, "effort": effort, "seconds": relative,
        "native_seconds": native / 1000 if native is not None else None,
        "first_output_seconds": first_output, "system_section_characters": system, "events": events,
        "answer": "".join(b["text"] for b in final["content"] if b["type"] == "text"),
        "visible_reasoning": "".join(
            block.get("thinking", "") for message in messages for block in message["content"]
            if block["type"] == "thinking"
        ),
        "response_ids": [m["responseId"] for m in messages if m.get("responseId")],
    }


if __name__ == "__main__":
    main()
