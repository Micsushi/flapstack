"""Measure the verified local Cline Max patch via its native ACP transport."""

import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from uuid import uuid4

from acp_bench import Acp


HIDDEN = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def isolated_environment(root, setting, credentials, trace, discovery):
    if os.name != "nt":
        raise RuntimeError("The patched Cline benchmark requires Windows profile isolation")
    profile = root / "profile"
    profile.mkdir()
    # Cline resolves its global rules through Bun's OS home even with --config.
    ambient = {"HOME", "ONEDRIVE", "ONEDRIVECONSUMER", "ONEDRIVECOMMERCIAL", "HARNESS_BENCH_VERIFY_VAULT"}
    env = {key: value for key, value in os.environ.items()
           if key.upper() not in ambient and not key.upper().startswith("CLINE_")}
    global_settings = root / "global-settings.json"
    global_settings.write_text(json.dumps({"autoUpdateEnabled": False, "telemetryOptOut": True,
                                          "toolAutoApprove": False}), encoding="utf-8")
    mcp_settings = root / "mcp-settings.json"
    mcp_settings.write_text(json.dumps({"mcpServers": {}}), encoding="utf-8")
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
        listener.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        listener.bind(("127.0.0.1", 0))
        port = str(listener.getsockname()[1])
    env.update(USERPROFILE=str(profile), CLINE_BENCH_PROFILE=str(profile),
               CLINE_DATA_DIR=str(root / "data"), CLINE_PROVIDER="openai-codex",
               CLINE_PROVIDER_SETTINGS_PATH=str(credentials), CLINE_MODEL=setting["model_id"],
               CLINE_BENCH_EFFORT=setting["effort"], HARNESS_BENCH_CODEX_TRACE=str(trace),
               HARNESS_BENCH_CODEX_FETCH_PRELOAD="1", CLINE_HUB_DISCOVERY_PATH=str(discovery),
               CLINE_GLOBAL_SETTINGS_PATH=str(global_settings), CLINE_MCP_SETTINGS_PATH=str(mcp_settings),
               CLINE_TELEMETRY_DISABLED="1", CLINE_HUB_HOST="127.0.0.1", CLINE_HUB_PORT=port,
               CLINE_HUB_PATHNAME="/bench-" + uuid4().hex)
    return env


def wire_evidence(trace, previous):
    rows = [json.loads(line) for line in trace.read_text(encoding="utf-8").splitlines()]
    rows = [row for row in rows if row["id"] > previous]
    wire = [row for row in rows if row["event"] == "request"]
    models = {(row.get("model"), row.get("effort")) for row in wire}
    if len(models) != 1:
        raise RuntimeError("Cline did not send one consistent Codex model and effort")
    model, effort = models.pop()
    usage = {}
    for row in rows:
        if row["event"] == "usage":
            usage[row["id"]] = row
    fields = ("input_tokens", "output_tokens", "cached_input_tokens",
              "cache_write_input_tokens", "reasoning_output_tokens")
    totals = {field: sum(item[field] for item in usage.values())
              for field in fields if usage and all(field in item for item in usage.values())}
    first_usage = usage.get(wire[0]["id"], {})
    offset = rows[0]["ms"]
    for row in rows:
        row["seconds_from_first_request"] = (row.pop("ms") - offset) / 1000
    return {**totals, "model": model, "effort": effort, "request_trace": rows,
            "first_request_cached_input_tokens": first_usage.get("cached_input_tokens")}, wire[-1]["id"]


def wait_for_hub_exit(pid):
    if os.name != "nt" or type(pid) is not int or pid <= 0:
        return
    import ctypes
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.WaitForSingleObject.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    handle = kernel.OpenProcess(0x00100000, False, pid)
    if handle:
        try:
            kernel.WaitForSingleObject(handle, 8000)
        finally:
            kernel.CloseHandle(handle)


def main():
    request = json.load(sys.stdin)
    if request["tool_policy"] != "none" or request["cache_disabled"]:
        raise ValueError("Patched Cline currently qualifies only the no-tools policy and provider-managed caching")
    setup = Path(os.getenv("HARNESS_BENCH_SETUP", "D:/AgentScratch/ten-harness-setup-20261126"))
    checkout = setup / "cline-max-source"
    patch = setup / "cline-cli-luna-max.patch"
    version = json.loads((checkout / "apps/cli/package.json").read_text(encoding="utf-8"))["version"]
    setting = request["setting"]
    executable = setup / "cline-max-tools/bun-windows-x64/bun.exe"
    config = Path.home() / ".cline"
    providers = Path(os.getenv("CLINE_PROVIDER_SETTINGS_PATH", str(config / "data/settings/providers.json")))
    with tempfile.TemporaryDirectory(prefix="cline-benchmark-", ignore_cleanup_errors=True) as directory:
        root = Path(directory)
        credentials = root / "providers.json"
        trace = root / "wire.jsonl"
        discovery = root / "hub.json"
        trace.touch()
        env = isolated_environment(root, setting, credentials, trace, discovery)
        home_check = ('const os = require("node:os"); '
                      'if (os.homedir() !== process.env.CLINE_BENCH_PROFILE) process.exit(2)')
        subprocess.run([str(executable), "-e", home_check], cwd=request["workspace"], env=env,
                       stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                       timeout=10, check=True, creationflags=HIDDEN)
        shutil.copyfile(providers, credentials)
        base_command = [
            str(executable), "--conditions=development",
            "--preload", str(Path(__file__).with_name("codex_responses_trace.mjs")),
            str(checkout / "apps/cli/src/index.ts"), "--config", str(root / "config"),
        ]
        command = base_command + [
            "--acp",
            "--auto-approve", "false", "--thinking", setting["effort"],
        ]
        try:
            with Acp(command, request, env) as app:
                _, created = app.begin()
                session = created["sessionId"]
                if not any(option.get("id") == "auto_approve" and option.get("currentValue") is False
                           for option in created.get("configOptions", [])):
                    raise RuntimeError("Cline session did not confirm auto-approval disabled")
                app.set_option(session, "model", setting["model_id"])
                launch_seconds = time.perf_counter() - app.started
                turns = []
                previous = 0
                for index, prompt in enumerate(request["prompts"]):
                    turn = app.prompt(session, prompt, app.started if index == 0 else time.perf_counter())
                    if turn["used_tools"]:
                        raise RuntimeError("Cline attempted a tool on a no-tools case")
                    evidence, previous = wire_evidence(trace, previous)
                    turns.append({**turn, **evidence})
                turns[0]["launch_to_ready_seconds"] = launch_seconds
        finally:
            cleanup_start = time.perf_counter()
            try:
                if discovery.is_file():
                    hub = json.loads(discovery.read_text(encoding="utf-8"))
                    pid = hub.get("pid")
                    endpoint = f"ws://127.0.0.1:{env['CLINE_HUB_PORT']}{env['CLINE_HUB_PATHNAME']}"
                    if hub.get("url") != endpoint or type(pid) is not int or pid <= 0:
                        raise RuntimeError("Cline Hub discovery did not identify the private runtime")
                    subprocess.run(
                        base_command + ["hub", "stop"], env=env, cwd=request["workspace"],
                        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                        timeout=20, check=True, creationflags=HIDDEN,
                    )
                    wait_for_hub_exit(pid)
            finally:
                credentials.unlink(missing_ok=True)
    base = subprocess.check_output(["git", "-C", str(checkout), "rev-parse", "HEAD"],
                                   text=True, creationflags=HIDDEN).strip()
    print(json.dumps({
        "session": session, "version": version + " (local Luna Max patch)", "base_commit": base,
        "patch_sha256": hashlib.sha256(patch.read_bytes()).hexdigest(),
        "provider": "Cline openai-codex", "turns": turns,
        "profile_context": "isolated",
        "profile_cleanup_seconds": time.perf_counter() - cleanup_start,
        "profile_cleanup_residue": str(root) if root.exists() else None,
    }, ensure_ascii=True))


if __name__ == "__main__":
    main()
