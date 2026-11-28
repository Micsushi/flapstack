"""Drive the locally patched T3 source using its supported thread CLI."""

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

from codex_cli import executable
from codex_rollout import completed_turns


WINDOWS_HIDDEN = getattr(subprocess, "CREATE_NO_WINDOW", 0)
T3_PROVENANCE = "[T3 Code: this message came through T3 Code's tools, not from the user typing in this chat.]\n\n"


def stop_server(server):
    if server.poll() is None:
        if os.name == "nt":
            subprocess.run(["taskkill.exe", "/PID", str(server.pid), "/T", "/F"],
                           capture_output=True, timeout=12, check=False, creationflags=WINDOWS_HIDDEN)
        else:
            server.terminate()
        server.wait(timeout=12)


def provider_evidence(base, thread_id):
    if not thread_id.startswith("mcp:") or not all(c.isalnum() or c in ":-" for c in thread_id):
        raise ValueError("Unexpected T3 thread ID")
    path = base / "userdata/logs/provider" / f"events.{thread_id.replace(':', '-')}.log"
    sessions, settings = [], []
    for line in path.read_text(encoding="utf-8").splitlines():
        try:
            entry = json.loads(line[line.index("{"):])["event"]["payload"]
        except (ValueError, KeyError):
            continue
        method = entry.get("method")
        data = entry.get("params", {})
        if method == "thread/started":
            sessions.append(data["thread"]["id"])
        elif method in {"thread/start", "turn/start"}:
            config = data.get("config") or {}
            context = data.get("additionalContext") or {}
            settings.append({
                "method": method, "model": data.get("model"),
                "effort": data.get("effort", config.get("model_reasoning_effort")),
                "summary": data.get("summary"), "sandbox_type": (data.get("sandboxPolicy") or {}).get("type"),
                "approval_policy": data.get("approvalPolicy"),
                "context_keys": list(context),
                "context_chars": {name: len(str(value.get("value", "")))
                                  for name, value in context.items()},
            })
    unique = list(dict.fromkeys(sessions))
    if len(unique) != 1:
        raise RuntimeError("T3 did not report a single native thread for the case")
    return unique[0], settings


def main():
    request = json.load(sys.stdin)
    policy = request["tool_policy"]
    if request["cache_disabled"] or policy not in {"none", "fixture-read"}:
        raise ValueError("T3 adapter supports provider-managed caching and read-only cases")
    source = Path(os.environ.get("HARNESS_BENCH_T3_SOURCE",
                                 Path.home() / "Documents/Github/t3code")).resolve()
    version = json.loads((source / "apps/server/package.json").read_text(encoding="utf-8"))["version"]
    entry = source / "apps/server/src/bin.ts"
    patch_path = "apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts"
    revision = subprocess.check_output(["git", "-C", str(source), "rev-parse", "HEAD"],
                                       text=True, timeout=8, creationflags=WINDOWS_HIDDEN).strip()
    patch_digest = hashlib.sha256((source / patch_path).read_bytes()).hexdigest()
    node_command = ["node", str(entry)]
    model, effort = request["setting"]["model_id"], request["setting"]["effort"]
    workspace = request["workspace"]
    auth_source = Path(os.environ.get("HARNESS_BENCH_CODEX_AUTH",
                                     Path.home() / ".codex/auth.json"))
    binary = executable()
    env = {key: value for key, value in os.environ.items() if key not in {
        "CODEX_SESSION_ID", "CODEX_THREAD_ID", "CODEX_TOOL_CALL_ID",
        "CODEX_INTERNAL_ORIGINATOR_OVERRIDE", "CODEX_CI", "ELECTRON_RUN_AS_NODE",
    }}
    with tempfile.TemporaryDirectory(prefix="t3-bench-", ignore_cleanup_errors=True) as temporary:
        base = Path(temporary)
        home, state = base / "codex", base / "userdata"
        home.mkdir()
        state.mkdir()
        shutil.copyfile(auth_source, home / "auth.json")
        (home / "config.toml").write_text(
            'cli_auth_credentials_store = "file"\nservice_tier = "standard"\nweb_search = "disabled"\n'
            + ('[features]\nshell_tool = false\n' if policy == "none" else
               '[windows]\nsandbox = "unelevated"\n'),
            encoding="utf-8",
        )
        (state / "settings.json").write_text(json.dumps({
            "defaultRuntimeMode": "approval-required",
            "enableAgentBrowserAccess": False,
            "enableAgentDeviceAccess": False,
            "providerInstances": {"codex": {"driver": "codex", "config": {
                "binaryPath": binary, "homePath": str(home),
            }}},
        }), encoding="utf-8")
        env["CODEX_HOME"] = str(home)
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            port = str(probe.getsockname()[1])
        server_log = base / "server.log"
        start = time.perf_counter()
        with server_log.open("wb") as log:
            server = subprocess.Popen(node_command + [
                "serve", "--host", "127.0.0.1", "--port", port, "--base-dir", temporary,
                "--no-browser",
            ], cwd=workspace, env=env, stdout=log, stderr=log, creationflags=WINDOWS_HIDDEN)
            try:
                deadline = time.monotonic() + 30
                while b"server is ready" not in server_log.read_bytes():
                    if server.poll() is not None or time.monotonic() >= deadline:
                        raise RuntimeError("Patched T3 server did not become ready")
                    time.sleep(0.1)
                startup_seconds = time.perf_counter() - start
                project = subprocess.run(node_command + [
                    "project", "add", "--base-dir", temporary, "--title", "Harness benchmark", workspace,
                ], cwd=workspace, env=env, capture_output=True, creationflags=WINDOWS_HIDDEN,
                    check=False, timeout=20)
                if project.returncode:
                    raise RuntimeError("T3 rejected the isolated benchmark project")
                session = None
                replies = []
                times = []
                for prompt in request["prompts"]:
                    options = ["--base-dir", temporary, "--wait", "--json"]
                    if session is None:
                        args = ["thread", "start", *options, "--title", request["name"],
                                "--provider", "codex", "--model", model, "--option",
                                f"reasoningEffort={effort}", workspace, "-"]
                    else:
                        args = ["thread", "send", *options, session, "-"]
                    started = time.perf_counter()
                    result = subprocess.run(node_command + args, input=prompt.encode("utf-8"),
                                            capture_output=True, cwd=workspace, env=env,
                                            timeout=request["timeout_seconds"],
                                            creationflags=WINDOWS_HIDDEN, check=False)
                    times.append(time.perf_counter() - started)
                    if result.returncode:
                        raise RuntimeError(f"T3 turn {len(times)} exited {result.returncode}")
                    reply = json.loads(result.stdout)
                    if reply.get("status") != "completed" or (session and session != reply["threadId"]):
                        raise RuntimeError("T3 did not complete the turn in the expected thread")
                    session = reply["threadId"]
                    replies.append({"run_id": reply["runId"], "answer": reply["reply"]})
                native_session, protocol = provider_evidence(base, session)
                thread_start = [item for item in protocol if item["method"] == "thread/start"]
                turn_start = [item for item in protocol if item["method"] == "turn/start"]
                if (len(thread_start) != 1 or len(turn_start) != len(times)
                        or any((r["model"], r["effort"]) != (model, effort) for r in protocol)
                        or any(r["sandbox_type"] != "readOnly" for r in turn_start)):
                    raise RuntimeError("T3 protocol evidence did not verify early effort and read-only turns")
                turns = completed_turns(home, native_session, request["prompts"], policy, T3_PROVENANCE)
                for turn, seconds, reply in zip(turns, times, replies, strict=True):
                    turn.update(seconds=seconds, **reply)
                print(json.dumps({
                    "session": session, "provider": "T3 Codex App Server", "version": version,
                    "source_revision": revision, "adapter_source_sha256": patch_digest,
                    "native_session": native_session, "startup_seconds": startup_seconds,
                    "protocol": protocol, "turns": turns,
                }, ensure_ascii=True))
            finally:
                stop_server(server)


if __name__ == "__main__":
    main()
