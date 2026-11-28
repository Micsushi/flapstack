"""Run an isolated hidden Flapstack Sandbox case."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

from codex_rollout import completed_turns


def main():
    request = json.load(sys.stdin)
    policy = request["tool_policy"]
    if policy not in {"none", "fixture-read", "fixture-write"} or request["cache_disabled"]:
        raise ValueError("Flapstack Sandbox supports local fixtures and provider-managed caching")
    script = Path(__file__).with_suffix(".mjs")
    auth_source = Path(os.environ.get("HARNESS_BENCH_CODEX_AUTH",
                                     Path.home() / ".codex/auth.json"))
    with tempfile.TemporaryDirectory(prefix="flapstack-bench-", ignore_cleanup_errors=True) as temporary:
        base = Path(temporary)
        home = base / "codex"
        home.mkdir()
        shutil.copyfile(auth_source, home / "auth.json")
        (home / "config.toml").write_text(
            'cli_auth_credentials_store = "file"\nservice_tier = "standard"\n'
            'web_search = "disabled"\n'
            + ('[features]\nshell_tool = false\n' if policy == "none" else
               '[windows]\nsandbox = "unelevated"\n'),
            encoding="utf-8",
        )
        request_file = base / "request.json"
        request_file.write_text(json.dumps(request), encoding="utf-8")
        env = {key: value for key, value in os.environ.items() if key not in {
            "CODEX_SESSION_ID", "CODEX_THREAD_ID", "CODEX_TOOL_CALL_ID",
            "CODEX_INTERNAL_ORIGINATOR_OVERRIDE", "CODEX_CI",
        }}
        env["CODEX_HOME"] = str(home)
        result = subprocess.run(["node", str(script), str(request_file)], env=env, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
                                capture_output=True, check=False,
                                timeout=55 + request["timeout_seconds"] * len(request["prompts"]))
        if result.returncode:
            error_lines = result.stderr.decode("utf-8", errors="replace").splitlines()
            diagnostic = next((line for line in error_lines if line.startswith("Error: Flapstack")
                               or line.startswith("Error: Isolated hidden Flapstack")), None)
            raise RuntimeError(diagnostic or f"Flapstack launcher exited {result.returncode}")
        report = json.loads(result.stdout)
        try:
            turns = completed_turns(home, report["native_session"], request["prompts"], policy)
        except (ValueError, RuntimeError):
            print(json.dumps(report, ensure_ascii=True))
            raise
        for turn, outcome in zip(turns, report.pop("outcomes"), strict=True):
            turn.update(outcome)
        report["turns"] = turns
        print(json.dumps(report, ensure_ascii=True))


if __name__ == "__main__":
    main()
