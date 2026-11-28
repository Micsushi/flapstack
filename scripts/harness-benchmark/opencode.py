"""Run OpenCode and Kilo through their native JSON CLI and isolated SQLite chat."""

from contextlib import closing
import json
import os
from pathlib import Path
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time


RECORDS_TOOL = "benchmark_records_get_record"
ALLOWED_TOOLS = {"none": set(), "fixture-read": {"read"}, "connector-read": {RECORDS_TOOL}}


def case_environment(harness, storage, policy, workspace, *, user_data=None):
    prefix = harness.upper()
    db = Path(storage) / "session.db"
    config_home = Path(workspace).parent / ".benchmark-config" / harness
    config_home.mkdir(parents=True, exist_ok=True)
    permission = {"*": "deny"}
    if policy == "fixture-read":
        reads = {"*": "deny"}
        case_root = Path(workspace).resolve()
        for filename in ("index.md", "release.md", "billing.md"):
            local_path = Path("vault") / filename
            fixture = case_root / local_path
            # Non-Git workspaces can use the drive root as the native read-policy base.
            for path in (local_path, fixture.relative_to(fixture.anchor), fixture):
                reads[path.as_posix()] = "allow"
        permission["read"] = reads
    if policy == "connector-read":
        permission[RECORDS_TOOL] = "allow"
    config = {
        "share": "disabled", "autoupdate": False, "permission": permission,
        "agent": {"build": {"permission": permission}},
    }
    if policy == "connector-read":
        config["mcp"] = {
            "benchmark_records": {
                "type": "local", "enabled": True,
                "command": [sys.executable, str(Path(__file__).with_name("records_fixture.py").resolve())],
            },
        }
    env = {
        **os.environ,
        "XDG_CONFIG_HOME": str(config_home),
        f"{prefix}_CONFIG_DIR": str(config_home),
        f"{prefix}_DISABLE_PROJECT_CONFIG": "1",
        f"{prefix}_DISABLE_CLAUDE_CODE": "1",
        f"{prefix}_DB": str(db),
        f"{prefix}_CONFIG_CONTENT": json.dumps(config),
    }
    env.pop(f"{prefix}_CONFIG", None)
    env.pop(f"{prefix}_PERMISSION", None)
    if user_data is not None:
        env.update(
            XDG_DATA_HOME=str(user_data / "data"),
            XDG_STATE_HOME=str(user_data / "state"),
        )
    return env, db, permission


def executable(harness):
    override = os.environ.get(f"HARNESS_BENCH_{harness.upper()}")
    if override:
        return override
    if harness == "kilo":
        setup = Path(os.environ.get("HARNESS_BENCH_SETUP", "D:/AgentScratch/ten-harness-setup-20261126"))
        bundled = setup / "kilo/node_modules/@kilocode/cli-windows-x64/bin/kilo.exe"
        if bundled.is_file():
            return str(bundled)
    found = shutil.which(f"{harness}.exe") or shutil.which(harness)
    if found:
        return found
    if harness == "opencode":
        bundled = Path(os.environ.get("LOCALAPPDATA", ".")) / (
            "npm-cache/_npx/dd0905c084b73b1d/node_modules/opencode-windows-x64/bin/opencode.exe"
        )
        if bundled.is_file():
            return str(bundled)
    raise RuntimeError(f"Set HARNESS_BENCH_{harness.upper()} to the native executable")


def run_turn(binary, command, prompt, request, env, db, session):
    if session:
        command += ["--session", session]
    started_ms = time.time_ns() / 1_000_000
    start = time.perf_counter()
    with tempfile.TemporaryFile() as diagnostics:
        process = subprocess.run(
            [binary, *command], input=prompt.encode("utf-8"), stdout=subprocess.PIPE,
            stderr=diagnostics, cwd=request["workspace"], env=env, timeout=request["timeout_seconds"],
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), check=False,
        )
    seconds = time.perf_counter() - start
    events = [json.loads(line) for line in process.stdout.splitlines() if line.strip().startswith(b"{")]
    tool_events = [event for event in events if event["type"] == "tool_use"]
    allowed = ALLOWED_TOOLS[request["tool_policy"]]
    steps = [event for event in events if event["type"] == "step_finish"]
    turn = {"seconds": seconds, "events": events, "tool_calls": len(tool_events)}
    if process.returncode or any(event["type"] == "error" for event in events) or not steps:
        turn["error"] = f"CLI did not complete the turn (exit {process.returncode})"
        return session, turn
    if any(event["part"]["tool"] not in allowed for event in tool_events):
        turn["error"] = "CLI emitted a tool call disallowed by the benchmark policy"
        return session, turn
    completed_tools = [
        event["part"]["state"] for event in tool_events
        if event["part"]["state"].get("status") == "completed"
    ]
    if request["tool_policy"] == "connector-read":
        turn["connector_lookup_verified"] = any(
            state.get("input") == {"id": "BENCH-007"} for state in completed_tools
        )
    if request["tool_policy"] == "fixture-read":
        turn["fixture_read_paths"] = [
            state["input"]["filePath"] for state in completed_tools
            if "filePath" in state.get("input", {})
        ]

    session = steps[-1]["sessionID"]
    message_id = steps[-1]["part"]["messageID"]
    answer_events = [
        event for event in events
        if event["type"] == "text"
        and event["part"]["messageID"] == message_id
        and event["part"].get("metadata", {}).get("openai", {}).get("phase") != "commentary"
    ]
    turn["answer"] = "".join(event["part"]["text"] for event in answer_events)
    text_starts = [
        event["part"].get("time", {}).get("start") for event in events if event["type"] == "text"
    ]
    text_starts = [value for value in text_starts if isinstance(value, (int, float))]
    if text_starts:
        turn["first_text_seconds"] = max(0, (min(text_starts) - started_ms) / 1000)
    tool_times = [state.get("time", {}) for state in completed_tools]
    if tool_times and all("end" in stamp and "start" in stamp for stamp in tool_times):
        turn["completed_tool_seconds"] = sum(stamp["end"] - stamp["start"] for stamp in tool_times) / 1000
    generation = [event["part"].get("time", {}).get("elapsed") for event in steps]
    if all(isinstance(value, (int, float)) for value in generation):
        turn["reported_generation_seconds"] = sum(generation) / 1000
    usage = [event["part"].get("tokens") for event in steps]
    if all(tokens is not None for tokens in usage):
        counts = {key: 0 for key in (
            "input_tokens", "cached_input_tokens", "cache_write_input_tokens",
            "output_tokens", "reasoning_output_tokens",
        )}
        for tokens in usage:
            cached, written = tokens["cache"]["read"], tokens["cache"]["write"]
            input_tokens = tokens["input"] + cached + written
            output_tokens = tokens["output"] + tokens["reasoning"]
            if input_tokens + output_tokens != tokens["total"]:
                turn["usage_error"] = "CLI token fields did not reconcile"
                break
            counts["input_tokens"] += input_tokens
            counts["output_tokens"] += output_tokens
            counts["cached_input_tokens"] += cached
            counts["cache_write_input_tokens"] += written
            counts["reasoning_output_tokens"] += tokens["reasoning"]
        else:
            turn.update(
                counts,
                first_request_cached_input_tokens=usage[0]["cache"]["read"] or None,
                cache_usage_source="harness-normalized",
                peak_request_input_tokens=max(tokens["input"] + tokens["cache"]["read"] + tokens["cache"]["write"]
                                              for tokens in usage),
            )
    message_ids = {event["part"]["messageID"] for event in steps}
    with closing(sqlite3.connect(db.as_uri() + "?mode=ro", uri=True)) as connection:
        rows = connection.execute(
            "select id, data from message where session_id = ?", (session,),
        )
        messages = {row[0]: json.loads(row[1]) for row in rows if row[0] in message_ids}
    settings = {(m.get("providerID"), m.get("modelID"), m.get("variant")) for m in messages.values()}
    if len(settings) == 1 and messages.keys() == message_ids:
        provider, model, effort = settings.pop()
        if provider == "openai":
            turn.update(model=model, effort=effort)
    turn["assistant_steps"] = [
        {key: data.get(key) for key in ("modelID", "providerID", "variant", "time", "finish")}
        for data in sorted(messages.values(), key=lambda data: data["time"]["created"])
    ]
    return session, turn


def main():
    harness = sys.argv[1] if len(sys.argv) > 1 else "opencode"
    if harness not in {"opencode", "kilo"}:
        raise ValueError("Expected OpenCode or Kilo")
    request = json.load(sys.stdin)
    policy = request["tool_policy"]
    if policy not in ALLOWED_TOOLS or request["cache_disabled"]:
        raise ValueError("This adapter supports no tools, fixture read, and connector read with provider-managed caching")
    binary = executable(harness)
    setting = request["setting"]
    turns = []
    session = None
    parent = Path(request["workspace"]).parent
    profile_parent = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "Harness Benchmark Profiles"
    profile_parent.mkdir(exist_ok=True)
    auth = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share")) / harness / "auth.json"
    if not auth.is_file():
        raise RuntimeError(f"The prepared {harness} sign-in is unavailable")
    with (
        tempfile.TemporaryDirectory(prefix=f"{harness}-", dir=parent) as storage,
        tempfile.TemporaryDirectory(prefix=f"{harness}-", dir=profile_parent) as profile,
    ):
        user_data = Path(profile)
        target_auth = user_data / "data" / harness / "auth.json"
        target_auth.parent.mkdir(parents=True)
        shutil.copyfile(auth, target_auth)
        env, db, permission = case_environment(
            harness, storage, policy, request["workspace"], user_data=user_data,
        )
        for prompt in request["prompts"]:
            command = [
                "run", "--pure", "--agent", "build", "--format", "json", "--thinking",
                "--model", f'openai/{setting["model_id"]}', "--variant", setting["effort"],
                "--title", request["name"], "--dir", request["workspace"],
            ]
            session, turn = run_turn(binary, command, prompt, request, env, db, session)
            turns.append(turn)
            if "error" in turn:
                break
        version = subprocess.check_output([binary, "--version"], env=env, text=True, timeout=15, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0)).strip()
    print(json.dumps({
        "session": session, "version": version, "provider": f"{harness} OpenAI", "turns": turns,
        "execution": {"tool_permissions": permission, "tool_agent": "build", "external_plugins": False},
    }))


if __name__ == "__main__":
    main()
