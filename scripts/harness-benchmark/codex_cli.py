"""Run a read-only case with Codex CLI and read its native turn evidence."""

import json
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time


def executable():
    installed = Path(os.environ.get("APPDATA", ".")) / (
        "npm/node_modules/@openai/codex/node_modules/@openai/codex-win32-x64/"
        "vendor/x86_64-pc-windows-msvc/bin/codex.exe"
    )
    result = os.environ.get("HARNESS_BENCH_CODEX") or shutil.which("codex.exe")
    if not result:
        result = str(installed) if installed.is_file() else shutil.which("codex")
    if not result:
        raise RuntimeError("Install Codex CLI or set HARNESS_BENCH_CODEX to its executable")
    return result


def native_turns(home, thread, *, trace_vault=False):
    if not thread or not all(c.isalnum() or c == "-" for c in thread):
        return []
    paths = home.joinpath("sessions").rglob(f"*{thread}.jsonl")
    path = next(paths, None)
    if path is None:
        return []
    turns = {}
    fixture_context_seen = False
    for line in path.read_text(encoding="utf-8").splitlines():
        row = json.loads(line)
        payload = row["payload"]
        if trace_vault and row["type"] == "response_item" and payload.get("role") in {"user", "developer", "system"}:
            fixture_context_seen |= any("BENCH_VAULT_CONTEXT_6481" in (item.get("text") or "")
                                        for item in payload.get("content", []))
        if row["type"] == "turn_context":
            turn = {
                "model": payload.get("model"), "effort": payload.get("effort"),
                "native_started_at": row.get("timestamp"),
            }
            turns[payload["turn_id"]] = turn
        if row["type"] == "token_usage_record" and payload.get("turn_id") in turns:
            turns[payload["turn_id"]].setdefault("usage_updates", []).append(
                {**payload["usage"], "completed_at": row.get("timestamp")}
            )
        if turns and row["type"] == "response_item" and payload.get("role") == "assistant":
            turn.setdefault("first_completed_assistant_item_at", row.get("timestamp"))
        if payload.get("type") == "task_complete" and payload.get("turn_id") in turns:
            duration = payload.get("duration_ms")
            turns[payload["turn_id"]]["native_seconds"] = duration / 1000 if duration is not None else None
    if trace_vault and turns:
        next(iter(turns.values()))["fixture_context_seen"] = fixture_context_seen
    return list(turns.values())


def wire_diagnostics(raw):
    """Keep response timing and usage metadata without retaining SSE bodies."""
    records = []
    first_text = True
    for line in raw.decode("utf-8", errors="replace").splitlines():
        prefix, marker, payload = line.partition("SSE event: ")
        if not marker:
            print(line, file=sys.stderr)
            continue
        try:
            event = json.loads(payload)
        except ValueError:
            continue
        timestamp = prefix.split(maxsplit=1)[0]
        kind = event.get("type")
        if kind == "response.created":
            first_text = True
        elif first_text and kind == "response.output_text.delta":
            records.append({"event": kind, "at": timestamp})
            first_text = False
        elif kind == "response.completed":
            response = event.get("response", {})
            usage = response.get("usage") or {}
            records.append({
                "event": kind, "at": timestamp, "response_model": response.get("model"),
                "cached_input_tokens": (usage.get("input_tokens_details") or {}).get("cached_tokens"),
                "input_tokens": usage.get("input_tokens"), "output_tokens": usage.get("output_tokens"),
            })
    return records


def main():
    request = json.load(sys.stdin)
    source_home = Path(os.environ.get("CODEX_HOME", Path.home() / ".codex"))
    profile_parent = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "Harness Benchmark Profiles"
    profile_parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="codex-", dir=profile_parent) as storage:
        home = Path(storage)
        auth = source_home / "auth.json"
        if auth.is_file():
            shutil.copyfile(auth, home / auth.name)
        run(request, home)


def run(request, home):
    policy = request["tool_policy"]
    if policy not in {"none", "fixture-read", "fixture-write", "connector-read"} or request["cache_disabled"]:
        raise ValueError("Unrecognized tool policy or cache override")
    setting = request["setting"]
    vault = request.get("vault_mode")
    workspace = Path(request["workspace"])
    context = workspace / "AGENTS.md"
    if vault == "fixture-on":
        if not context.is_file() or any((directory / filename).exists()
                                       for directory in workspace.parents
                                       for filename in ("AGENTS.md", "AGENTS.override.md")):
            raise ValueError("Vault context is absent or another instruction file is visible above the fixture")
    elif vault and (context.exists() or (workspace / "vault").exists()):
        raise ValueError("Unexpected vault context in a vault-disabled workspace")
    binary = executable()
    command = [
        binary, "-a", "never", "exec", "--json", "--skip-git-repo-check", "--ignore-user-config",
        "--ignore-rules", "--sandbox", "workspace-write" if policy == "fixture-write" else "read-only",
        "--color", "never", "-m", setting["model_id"],
        "-c", f'model_reasoning_effort="{setting["effort"]}"',
        "-c", 'service_tier="standard"',
        "-c", 'web_search="disabled"',
        "-c", f'project_doc_max_bytes={8192 if vault == "fixture-on" else 0}',
        "-c", 'windows.sandbox="unelevated"',
        "--disable", "hooks", "--disable", "plugins", "--disable", "multi_agent_v2",
    ]
    if policy in {"none", "connector-read"}:
        command.extend(["--disable", "shell_tool"])
    if policy == "fixture-write":
        command.extend(["-c", "sandbox_workspace_write.exclude_tmpdir_env_var=true",
                        "-c", "sandbox_workspace_write.exclude_slash_tmp=true"])
    if policy == "connector-read":
        fixture = Path(__file__).with_name("records_fixture.py")
        command.extend(["-c", f"mcp_servers.benchmark_records.command={json.dumps(sys.executable)}",
                        "-c", f"mcp_servers.benchmark_records.args={json.dumps([str(fixture)])}",
                        "-c", "mcp_servers.benchmark_records.required=true"])
    session = None
    turns = []
    previous_usage = {}
    for prompt in request["prompts"]:
        args = command + (["resume", session] if session else []) + ["-"]
        start = time.perf_counter()
        result = subprocess.run(
            args, input=prompt.encode("utf-8"), capture_output=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            cwd=request["workspace"], timeout=request["timeout_seconds"], check=False,
            env={**os.environ, "CODEX_HOME": str(home), "RUST_LOG": "warn,codex_api::sse::responses=trace"},
        )
        seconds = time.perf_counter() - start
        traces = wire_diagnostics(result.stderr)
        rows = [json.loads(line) for line in result.stdout.splitlines() if line.strip()]
        if result.returncode:
            for row in rows:
                print(json.dumps(row), file=sys.stderr)
            raise RuntimeError(f"Codex exited with status {result.returncode}")
        tool_types = {"command_execution", "mcp_tool_call", "web_search", "file_change", "collab_tool_call"}
        tools = [r["item"] for r in rows if r["type"] == "item.completed"
                 and r.get("item", {}).get("type") in tool_types]
        if policy == "none" and tools:
            raise RuntimeError("Codex used a tool on a tool-free task")
        if policy == "connector-read" and not (
            tools and all(t["type"] == "mcp_tool_call" and t.get("server") == "benchmark_records"
                          and t.get("tool") == "get_record" and t.get("arguments") == {"id": "BENCH-007"}
                          and t.get("status") == "completed" for t in tools)
        ):
            raise RuntimeError("Codex did not complete the isolated Records lookup")
        session = next((r["thread_id"] for r in rows if r["type"] == "thread.started"), session)
        usage = next((r["usage"] for r in reversed(rows) if r["type"] == "turn.completed"), None)
        if session is None or usage is None:
            raise RuntimeError("Codex did not report a completed turn with usage")
        answers = [r["item"]["text"] for r in rows if r["type"] == "item.completed"
                   and r["item"]["type"] == "agent_message"]
        if not answers:
            raise RuntimeError("Codex did not report a final answer")
        delta = {key: count - previous_usage.get(key, 0) for key, count in usage.items() if type(count) is int}
        turns.append({**delta, "seconds": seconds, "answer": answers[-1], "events": rows,
                      "wire_response_metadata": traces})
        previous_usage = usage
    native = native_turns(home, session, trace_vault=bool(vault))
    for turn, evidence in zip(turns, native):
        turn.update(evidence)
        updates = turn.get("usage_updates", [])
        if updates:
            for key in ("input_tokens", "cached_input_tokens", "output_tokens",
                        "cache_write_input_tokens", "reasoning_output_tokens"):
                if all(type(update.get(key)) is int for update in updates):
                    turn[key] = sum(update[key] for update in updates)
            initial = updates[0].get("cached_input_tokens")
            wire = [row for row in turn["wire_response_metadata"] if row["event"] == "response.completed"]
            if len(wire) == len(updates) and all(
                w.get("input_tokens") == u.get("input_tokens") and w.get("output_tokens") == u.get("output_tokens")
                for w, u in zip(wire, updates)
            ):
                turn["first_request_cached_input_tokens"] = wire[0]["cached_input_tokens"]
                turn["cache_usage_source"] = "provider-sse"
            else:
                turn["first_request_cached_input_tokens"] = initial if initial else None
                turn["cache_usage_source"] = "codex-normalized"
    version = subprocess.check_output([binary, "--version"], text=True, timeout=15, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).strip()
    report = {"session": session, "version": version, "provider": "Codex CLI",
              "binary_sha256": hashlib.file_digest(Path(binary).open("rb"), "sha256").hexdigest(),
              "turns": turns}
    if vault:
        observed = native[0]["fixture_context_seen"] if len(native) == len(turns) else None
        report["vault_evidence"] = {
            "mode": vault if observed is (vault == "fixture-on") else "unverified",
            "source": "native input history and isolated workspace",
            "fixture_context_seen": observed,
        }
    print(json.dumps(report))


if __name__ == "__main__":
    main()
