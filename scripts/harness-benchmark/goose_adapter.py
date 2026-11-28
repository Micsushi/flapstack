"""Measure Goose ACP and read the nested Codex App Server session evidence."""

import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import time

from acp_bench import Acp


FIELDS = {
    "input_tokens": "input_tokens", "cached_input_tokens": "cached_input_tokens",
    "cache_write_input_tokens": "cache_write_input_tokens",
    "output_tokens": "output_tokens", "reasoning_output_tokens": "reasoning_output_tokens",
}
MODEL_TOOLS = {"function_call", "custom_tool_call", "mcp_call", "local_shell_call",
               "web_search_call", "computer_call", "code_interpreter_call", "file_search_call"}
ALLOWED_TOOLS = {
    "none": set(),
    "fixture-read": {"read_file", "mcp__benchmark_vault__read_file"},
    "connector-read": {"get_record", "mcp__benchmark_records__get_record"},
}


def native_turns(root):
    rollouts = list((root / "sessions").rglob("*.jsonl"))
    if len(rollouts) != 1:
        return []
    turns = []
    previous = {}
    native_session = None
    for line in rollouts[0].read_text(encoding="utf-8").splitlines():
        try:
            row = json.loads(line)
        except ValueError:
            continue
        payload = row["payload"]
        if row["type"] == "session_meta":
            native_session = payload.get("id")
        elif row["type"] == "turn_context":
            turns.append({"model": payload.get("model"), "effort": payload.get("effort"),
                          "native_turn_id": payload.get("turn_id"), "native_session_id": native_session,
                          "native_tools": []})
        elif turns and row["type"] == "response_item" and payload.get("type") in MODEL_TOOLS:
            name = payload.get("name") or payload.get("type")
            if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9_.:-]{1,150}", name):
                name = "[unrecognized]"
            turns[-1]["native_tools"].append(name)
        elif turns and payload.get("type") == "token_count" and payload.get("info"):
            current = turns[-1]
            total = payload["info"].get("total_token_usage", {})
            request = payload["info"].get("last_token_usage", {})
            if total == previous:
                continue
            if "native_first_request_cached_input_tokens" not in current:
                cached = request.get("cached_input_tokens")
                current["native_first_request_cached_input_tokens"] = cached
                # Codex synthesizes zero when the provider omits cache details.
                current["first_request_cached_input_tokens"] = cached if cached else None
            for field, marker in FIELDS.items():
                if marker in total and total[marker] >= previous.get(marker, 0):
                    current[field] = current.get(field, 0) + total[marker] - previous.get(marker, 0)
            previous = total
        elif turns and payload.get("type") == "task_complete" and payload.get("duration_ms") is not None:
            if turns[-1]["native_turn_id"] == payload.get("turn_id"):
                turns[-1]["native_seconds"] = payload["duration_ms"] / 1000
    return turns


def main():
    request = json.load(sys.stdin)
    policy = request["tool_policy"]
    if policy not in {"none", "fixture-read", "connector-read"} or request["cache_disabled"]:
        raise ValueError("Goose supports no tools, local vault reads, and the read-only Records fixture")
    setup = Path(os.getenv("HARNESS_BENCH_SETUP", "D:/AgentScratch/ten-harness-setup-20261126")) / "goose"
    setting = request["setting"]
    live_codex = Path(os.getenv("CODEX_HOME") or Path.home() / ".codex")
    with tempfile.TemporaryDirectory(prefix="goose-benchmark-") as directory:
        root = Path(directory)
        codex = root / "codex"
        codex.mkdir()
        shutil.copyfile(live_codex / "auth.json", codex / "auth.json")
        evidence_path = root / "fixture-calls.jsonl"
        if policy != "none":
            fixture = Path(__file__).with_name("goose_read_fixture.py")
            server = "benchmark_records" if policy == "connector-read" else "benchmark_vault"
            args = [str(fixture), policy, request["workspace"], str(evidence_path)]
            (codex / "config.toml").write_text(
                'web_search = "disabled"\nproject_doc_max_bytes = 0\n'
                '[features]\nshell_tool = false\nmulti_agent_v2 = false\nhooks = false\nplugins = false\n'
                'apps = false\ncode_mode = false\ncode_mode_only = false\n'
                f'[mcp_servers.{server}]\ncommand = {json.dumps(sys.executable)}\n'
                f'args = {json.dumps(args)}\nrequired = true\n',
                encoding="utf-8",
            )
        env = {
            **os.environ, "GOOSE_PATH_ROOT": str(root / "goose"), "CODEX_HOME": str(codex),
            "GOOSE_PROVIDER": "codex-acp", "GOOSE_MODEL": setting["model_id"], "GOOSE_MODE": "approve",
            "PATH": str(setup / "acp/node_modules/.bin") + os.pathsep + os.environ["PATH"],
        }
        command = [str(setup / "app/goose-package/goose.exe"), "acp"]
        with Acp(command, request, env) as app:
            ready, created = app.begin({"enabledExtensions": []} if policy != "none" else None)
            session = created["sessionId"]
            app.set_option(session, "model", setting["model_id"])
            app.set_option(session, "thinking_effort", setting["effort"])
            launch_seconds = time.perf_counter() - app.started
            turns = [app.prompt(session, prompt, app.started if index == 0 else time.perf_counter())
                     for index, prompt in enumerate(request["prompts"])]
        for turn in turns:
            turn["first_request_cached_input_tokens"] = None
        if policy == "none" and any(turn["used_tools"] for turn in turns):
            raise RuntimeError("Goose attempted a tool on a no-tools case")
        if policy != "none":
            calls = (
                [json.loads(line) for line in evidence_path.read_text(encoding="utf-8").splitlines()]
                if evidence_path.is_file() else []
            )
            turns[-1]["events"].extend(calls)
        native = native_turns(codex)
        unexpected = sorted({name for turn in native for name in turn["native_tools"]} - ALLOWED_TOOLS[policy])
        if unexpected:
            print(json.dumps({"out_of_policy_tools": unexpected,
                              "completed_fixture_calls": len(calls) if policy != "none" else 0}), file=sys.stderr)
            raise RuntimeError("Goose native Codex used a tool outside the benchmark policy")
        if len(native) == len(turns):
            for turn, record in zip(turns, native):
                turn.update(record)
        turns[0]["launch_to_ready_seconds"] = launch_seconds
    bridge = setup / "acp/node_modules/@agentclientprotocol/codex-acp/package.json"
    bridge_version = json.loads(bridge.read_text(encoding="utf-8"))["version"]
    print(json.dumps({
        "session": turns[0].get("native_session_id") or session, "acp_session": session,
        "version": ready["agentInfo"]["version"], "bridge_version": bridge_version,
        "provider": "Goose codex-acp", "turns": turns,
    }, ensure_ascii=True))


if __name__ == "__main__":
    main()
