"""Plan and run reproducible harness benchmark rounds."""

import argparse
import collections
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import statistics
import subprocess
import sys
import time


ROOT = Path(__file__).resolve().parent
SECRET = re.compile(
    r"(?i)(?:\b(?:Bearer\s+|sk-(?:proj-)?)[A-Za-z0-9._~-]{12,}|"
    r"eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|"
    r"(?<=\?token=)[A-Za-z0-9._~-]{12,})"
)
SECRET_FIELD = re.compile(
    r'(?i)("(?:set-cookie|cookie|authorization|proxy-authorization|api[-_]?key|access_token|refresh_token|id_token)"\s*:\s*)'
    r'(?:"(?:\\.|[^"\\])*"|\[\s*(?:"(?:\\.|[^"\\])*"\s*,?\s*)*\])'
)


def redacted(data):
    payload = SECRET.sub("[redacted]", data.decode("utf-8", errors="replace"))
    return SECRET_FIELD.sub(r'\1"[redacted]"', payload)


def json_equal(actual, expected):
    if isinstance(expected, dict):
        return isinstance(actual, dict) and actual.keys() == expected.keys() and all(
            json_equal(actual[key], value) for key, value in expected.items()
        )
    if isinstance(expected, list):
        return isinstance(actual, list) and len(actual) == len(expected) and all(
            json_equal(a, e) for a, e in zip(actual, expected)
        )
    if isinstance(expected, bool) or isinstance(actual, bool):
        return actual is expected
    return actual == expected


def unique_object(pairs):
    value = dict(pairs)
    if len(value) != len(pairs):
        raise ValueError("Duplicate JSON object key")
    return value


def read(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def write(path, value):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(path)


def file_identity(root=ROOT, driver=ROOT):
    hashes = {path.name: hashlib.sha256(path.read_bytes()).hexdigest()
              for path in sorted(driver.iterdir())
              if path.is_file() and path.suffix in {".py", ".js", ".mjs"}}
    for directory in ("tasks", "fixtures"):
        hashes.update({path.relative_to(root).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
                       for path in sorted((root / directory).rglob("*")) if path.is_file()})
    return hashes


def build_plan(config, args):
    for items in (config["harnesses"], config["model_efforts"], config["tasks"]):
        ids = [item["id"] if isinstance(item, dict) else item for item in items]
        if len(set(ids)) != len(ids) or any(not re.fullmatch(r"[a-z0-9][a-z0-9-]*", id) for id in ids):
            raise ValueError("Harness, setting, and task IDs must be unique lowercase slugs")
    if config["scored_repeats"] < 1 or config["warmups_per_warm_run"] < 1:
        raise ValueError("Repeats and warm-ups must be positive")
    harnesses = [h for h in config["harnesses"] if not args.harness or h["id"] in args.harness]
    settings = [s for s in config["model_efforts"] if not args.setting or s["id"] in args.setting]
    tasks = [t for t in config["tasks"] if not args.task or t in args.task]
    if not harnesses or not settings or not tasks:
        raise ValueError("Filters must select at least one harness, setting, and task")
    modes = [m for m in config["cache_modes"] if not args.mode or m in args.mode]
    if not modes or any(m not in {"cold", "warm"} for m in modes):
        raise ValueError("Select at least one valid cache mode")
    vault_modes = config.get("vault_modes_by_task")
    if vault_modes is not None and (set(vault_modes) != set(config["tasks"]) or any(
        not modes_for_task or len(set(modes_for_task)) != len(modes_for_task)
        or set(modes_for_task) - {"off", "fixture-on", "connector-only"}
        for modes_for_task in vault_modes.values()
    )):
        raise ValueError("Specify each task's eligible vault modes exactly once")
    if args.vault and vault_modes is None:
        raise ValueError("The selected manifest has no vault modes")
    for repeat in range(config["scored_repeats"]):
        for mode in modes:
            for task_index, task in enumerate(tasks):
                applicable = vault_modes[task] if vault_modes is not None else [None]
                for vault_index, vault in enumerate(applicable):
                    if args.vault and vault not in args.vault:
                        continue
                    for setting_index, setting in enumerate(settings):
                        offset = (repeat + task_index + setting_index + vault_index) % len(harnesses)
                        for harness in harnesses[offset:] + harnesses[:offset]:
                            id = f'{repeat + 1:02}-{mode}-{task}-{setting["id"]}-{harness["id"]}'
                            case = {
                                "id": id, "harness": harness, "setting": setting, "task": task,
                                "repeat": repeat + 1, "mode": mode,
                                "warmups": config["warmups_per_warm_run"] if mode == "warm" else 0,
                            }
                            if vault is not None:
                                case.update(id=f"{id}-vault-{vault}", vault_mode=vault)
                            yield case


def measure(case, config, task, output, name, *, warmup=False):
    harness = case["harness"]
    setting = case["setting"]
    request = {
        "name": name, "setting": setting, "prompts": task["prompts"],
        "tool_policy": task["tool_policy"], "timeout_seconds": config["turn_timeout_seconds"],
        "cache_disabled": case["mode"] == "cold" and harness.get("cache_off", False),
    }
    fixture = output / "fixtures" / case["task"]
    workspace = output / "workspaces" / case["id"]
    if not workspace.resolve().is_relative_to(output):
        raise ValueError("Workspace escaped the benchmark output directory")
    try:
        if workspace.exists():
            shutil.rmtree(workspace)
        workspace.mkdir(parents=True)
        if fixture.is_dir():
            shutil.copytree(fixture, workspace, dirs_exist_ok=True)
        if "vault_mode" in case:
            request["vault_mode"] = case["vault_mode"]
            if case["vault_mode"] == "fixture-on":
                with (workspace / "AGENTS.md").open("xb") as target:
                    target.write((output / "fixtures" / "_vault-context" / "AGENTS.md").read_bytes())
            elif (workspace / "vault").exists():
                raise ValueError("A vault-disabled case cannot stage vault fixture files")
    except OSError as exc:
        return {"status": "failed", "error": f"Unable to reset the case workspace: {exc}"}
    request["workspace"] = str(workspace)
    start = time.perf_counter()
    started_at = datetime.now(timezone.utc).isoformat()
    stdout = b""
    stderr = b""
    try:
        command = [os.path.expandvars(arg) for arg in harness["command"]]
        command = [sys.executable if arg == "{python}" else arg for arg in command]
        result = subprocess.run(
            command, cwd=output / "driver", input=json.dumps(request).encode("utf-8"),
            capture_output=True, check=False,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            timeout=request["timeout_seconds"] * len(task["prompts"]) + 60,
        )
        stdout, stderr = result.stdout, result.stderr
        if result.returncode:
            raise ValueError(f"Adapter exited with status {result.returncode}")
        report = json.loads(redacted(stdout))
        if any(turn.get("error") for turn in report["turns"]):
            raise ValueError(next(turn["error"] for turn in report["turns"] if turn.get("error")))
        if len(report["turns"]) != len(task["prompts"]):
            raise ValueError("Adapter did not complete every turn")
    except (OSError, ValueError, KeyError, TypeError, subprocess.TimeoutExpired) as exc:
        if isinstance(exc, subprocess.TimeoutExpired):
            stdout, stderr = exc.stdout or b"", exc.stderr or b""
        return {"status": "failed", "error": redacted(str(exc).encode()),
                "started_at": started_at, "seconds": time.perf_counter() - start}
    finally:
        (output / f"{name}.stdout.log").write_text(redacted(stdout), encoding="utf-8")
        (output / f"{name}.stderr.log").write_text(redacted(stderr), encoding="utf-8")
    report["seconds"] = time.perf_counter() - start
    report["started_at"] = started_at
    report["completed_at"] = datetime.now(timezone.utc).isoformat()

    requested = setting["model_id"], setting["effort"]
    verified = all((t.get("model"), t.get("effort")) == requested for t in report["turns"])
    report["status"] = "complete" if verified else "settings-unverified"
    if "vault_mode" in case and report.get("vault_evidence", {}).get("mode") != case["vault_mode"]:
        report["status"] = "vault-unverified"
    first_turn = report["turns"][0]
    first = first_turn.get("first_request_cached_input_tokens")
    cache_off = request["cache_disabled"] and report.get("cache_disabled_verified") is True
    if cache_off and case["mode"] == "cold" and first in {None, 0}:
        report["cache_status"] = "cold"
        report["cache_evidence"] = "verified cache-off"
    elif case["mode"] == "cold":
        turn_cached = first_turn.get("cached_input_tokens")
        if first is None or turn_cached is None:
            report["cache_status"] = "unverified"
        elif first > 0:
            report["cache_status"] = "unexpected-hit"
        else:
            report["cache_status"] = "cold" if turn_cached == 0 else "intra-turn-hit"
    elif first is None:
        report["cache_status"] = "unverified"
    else:
        report["cache_status"] = "hit" if first > 0 else "miss"
    report["first_request_cache_tokens"] = first
    expected = task.get("expected_json")
    if expected is not None and not warmup:
        score = 0
        for turn, answer in zip(report["turns"], expected):
            try:
                score += json_equal(json.loads(turn.get("answer", ""), object_pairs_hook=unique_object), answer)
            except (TypeError, ValueError):
                pass
        report["score"] = 10 * score / len(expected)
    rates = config["rates_per_million"].get(setting["model_id"])
    for turn in report["turns"]:
        usage = [turn.get(k) for k in ("input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens")]
        if rates and all(type(n) is int and n >= 0 for n in usage) and usage[0] >= usage[1] + usage[2]:
            total, cached, written, generated = usage
            turn["estimated_api_cost"] = sum(
                count * rate for count, rate in zip((total - cached - written, cached, written, generated), rates)
            ) / 1_000_000
    if task["tool_policy"] in {"fixture-read", "fixture-write"}:
        snapshot = output / "fixture-evidence" / name
        for path in fixture.rglob("*"):
            relative = path.relative_to(fixture)
            current = workspace / relative
            if path.is_file() and current.is_file() and current.resolve().is_relative_to(workspace):
                target = snapshot / relative
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_text(redacted(current.read_bytes()), encoding="utf-8", newline="")
    return report


def summarize(records):
    groups = collections.defaultdict(list)
    for record in records:
        case = record["case"]
        groups[(case["harness"]["id"], case["setting"]["id"], case["mode"], case.get("vault_mode"),
                record.get("parallel_jobs", 1), record.get("private_desktop", False))].append(record)
    summary = []
    for (harness, setting, mode, vault, jobs, private_desktop), cases in groups.items():
        cache_states = {"cold"} if mode == "cold" else {"hit"}
        qualified = [r for r in cases if r["scored"]["status"] == "complete"
                     and r["scored"]["cache_status"] in cache_states]
        measured = [r["scored"] for r in qualified]
        turns = [t for r in measured for t in r["turns"]]
        scores = [r["score"] for r in measured if "score" in r]
        warmups = [w for r in cases for w in r["warmups"]]
        summary.append({
            "harness": harness, "setting": setting, "cache_mode": mode, "parallel_jobs": jobs,
            **({"vault_mode": vault} if vault is not None else {}),
            "private_desktop": private_desktop,
            "planned": len(cases),
            "attempted": sum("started_at" in r["scored"] for r in cases),
            "qualified": len(measured),
            "qualified_cases": sorted(f'{r["case"]["task"]}:{r["case"]["repeat"]}' for r in qualified),
            "status_counts": dict(collections.Counter(r["scored"]["status"] for r in cases)),
            "cache_counts": dict(collections.Counter(r["scored"].get("cache_status", "unmeasured") for r in cases)),
            "median_task_wall_seconds": statistics.median(
                sum(t["seconds"] for t in r["turns"]) for r in measured
            ) if turns and all(t.get("seconds") is not None for t in turns) else None,
            "total_turn_wall_seconds": sum_field(turns, "seconds"),
            "total_native_turn_seconds": sum_field(turns, "native_seconds"),
            "score_coverage": len(scores), "mean_score": statistics.mean(scores) if scores else None,
            "estimated_api_cost": sum_field(turns, "estimated_api_cost"),
            "measurement_coverage": {
                field: sum(t.get(field) is not None for t in turns)
                for field in ("seconds", "native_seconds", "input_tokens", "cached_input_tokens",
                              "cache_write_input_tokens", "output_tokens", "reasoning_output_tokens",
                              "estimated_api_cost")
            },
            "qualified_turns": len(turns),
            "usage_totals": {
                field: sum_field(turns, field)
                for field in ("input_tokens", "cached_input_tokens", "cache_write_input_tokens",
                              "output_tokens", "reasoning_output_tokens")
            },
            "warmups": len(warmups),
            "warmup_estimated_api_cost": sum_field([t for w in warmups for t in w.get("turns", [])], "estimated_api_cost")
            if all("turns" in w for w in warmups) else None,
        })
    return summary


def sum_field(rows, field):
    if rows and all(row.get(field) is not None for row in rows):
        return sum(row[field] for row in rows)
    return None


def execute_case(case, config, task, output, quota_blocks, jobs, *, attempt_after_warmup_failure=False):
    name = case["id"]
    warmups = []
    if not case["harness"].get("command"):
        scored = {"status": "unsupported", "error": case["harness"].get("adapter_gap", "No adapter configured")}
    elif task["tool_policy"] not in case["harness"]["tool_policies"]:
        policy = task["tool_policy"]
        scored = {"status": "unsupported", "error":
                  case["harness"].get("policy_gaps", {}).get(policy, f"No verified {policy} policy")}
    elif case["setting"]["id"] in case["harness"].get("unsupported_settings", {}):
        scored = {"status": "unsupported",
                  "error": case["harness"]["unsupported_settings"][case["setting"]["id"]]}
    elif "vault_mode" in case and case["vault_mode"] not in case["harness"].get("vault_modes", []):
        scored = {"status": "unsupported", "error": "No verified adapter for the requested vault mode"}
    elif quota_blocks is not None and quota_blocks.exists() and (
        quota := read(quota_blocks).get(case["harness"]["id"], {}).get(case["setting"]["id"])
    ):
        scored = {"status": "quota-blocked", "error": quota["reason"], "quota_evidence": quota["evidence"]}
    else:
        for index in range(case["warmups"]):
            warmup = measure(case, config, task, output, f"{name}-warmup-{index + 1}", warmup=True)
            warmups.append(warmup)
            write(output / f"{name}-warmup-{index + 1}.json", warmup)
        warmup_failed = any(w["status"] != "complete" for w in warmups)
        if warmup_failed and not attempt_after_warmup_failure:
            scored = {"status": "warmup-failed"}
        else:
            if warmups:
                time.sleep(config.get("warmup_interval_seconds", 0))
            scored = measure(case, config, task, output, name)
            if warmup_failed:
                scored["attempted_after_failed_warmup"] = True
                scored["reported_cache_status"] = scored.get("cache_status")
                scored["cache_status"] = "warmup-unverified"
            elif warmups and "started_at" in scored:
                if last_warmup := warmups[-1].get("completed_at"):
                    scored["post_warmup_seconds"] = (
                        datetime.fromisoformat(scored["started_at"])
                        - datetime.fromisoformat(last_warmup)
                    ).total_seconds()
                sessions = [run.get("session") for run in [*warmups, scored]]
                if any(session is None for session in sessions) or len(set(sessions)) != len(sessions):
                    if scored["status"] == "complete":
                        scored["status"] = "fresh-chat-unverified"
    return {"case": case, "warmups": warmups, "scored": scored, "parallel_jobs": jobs,
            "private_desktop": os.name == "nt"}


def run_cases(plan, config, tasks, output, args):
    (output / "workspaces").mkdir(exist_ok=True)
    records = []
    pending = []
    for case in plan:
        path = output / f'{case["id"]}.json'
        if args.resume and path.is_file():
            records.append(read(path))
        else:
            pending.append(case)
    active = {}
    with ThreadPoolExecutor(max_workers=args.jobs) as pool:
        while pending or active:
            stopped = args.stop_file is not None and args.stop_file.exists()
            if not stopped:
                busy = collections.Counter(case["harness"]["id"] for case in active.values())
                index = 0
                while len(active) < args.jobs and index < len(pending):
                    case = pending[index]
                    harness = case["harness"]["id"]
                    if busy[harness] >= args.per_harness_jobs:
                        index += 1
                        continue
                    pending.pop(index)
                    busy[harness] += 1
                    with (output / "dispatch.jsonl").open("a", encoding="utf-8") as log:
                        print(json.dumps({"id": case["id"], "at": datetime.now(timezone.utc).isoformat(),
                                          "parallel_jobs": args.jobs, "overlaps": [c["id"] for c in active.values()]}), file=log)
                    future = pool.submit(execute_case, case, config, tasks[case["task"]], output,
                                         args.quota_blocks, args.jobs,
                                         attempt_after_warmup_failure=args.attempt_after_warmup_failure)
                    active[future] = case
            if not active:
                break
            done, _ = wait(active, return_when=FIRST_COMPLETED)
            for future in done:
                case = active.pop(future)
                try:
                    record = future.result()
                except (OSError, ValueError) as error:
                    record = {"case": case, "warmups": [], "parallel_jobs": args.jobs,
                              "private_desktop": os.name == "nt",
                              "scored": {"status": "failed", "error": redacted(str(error).encode())}}
                name = case["id"]
                write(output / f"{name}.json", record)
                records.append(record)
                scored = record["scored"]
                print(name, scored["status"], scored.get("cache_status", ""), flush=True)
            write(output / "summary.json", summarize(records))
    write(output / "summary.json", summarize(records))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", type=Path)
    parser.add_argument("--output", type=Path, help="New directory for an actual run")
    parser.add_argument("--jobs", type=int, default=1, help="Maximum simultaneous cases")
    parser.add_argument("--per-harness-jobs", type=int, default=1,
                        help="Override the per-harness concurrency limit for independently isolated adapters")
    parser.add_argument("--resume", action="store_true", help="Continue an existing identical run")
    parser.add_argument("--attempt-after-warmup-failure", action="store_true",
                        help="Attempt the scored turn even if a warm-up fails and mark warm cache unverified")
    parser.add_argument("--quota-blocks", type=Path, help="Recorded provider quota failures keyed by harness and setting")
    parser.add_argument("--stop-file", type=Path, help="Stop at a case boundary when this file appears")
    for field in ("harness", "setting", "task", "mode"):
        parser.add_argument(f"--{field}", action="append")
    parser.add_argument("--vault", action="append", choices=("off", "fixture-on", "connector-only"))
    parser.add_argument("--case", action="append", help="Select an exact case ID from the generated plan")
    args = parser.parse_args()
    if not 1 <= args.per_harness_jobs <= args.jobs:
        parser.error("Require 1 <= --per-harness-jobs <= --jobs")
    output = args.output.resolve() if args.output is not None else None
    if args.resume and output is None:
        parser.error("--resume requires --output")
    inputs = output if args.resume else ROOT
    config = read(args.manifest or inputs / "manifest.json")
    plan = list(build_plan(config, args))
    if args.case:
        selected = set(args.case)
        if selected - {case["id"] for case in plan}:
            parser.error("--case must name a row in the generated plan")
        plan = [case for case in plan if case["id"] in selected]
    tasks = {task: read(inputs / "tasks" / f"{task}.json") for task in {r["task"] for r in plan}}
    if args.output is None:
        print(json.dumps({
            "scored": len(plan), "warmups": sum(r["warmups"] for r in plan),
            "harnesses_without_adapters": sorted({r["harness"]["id"] for r in plan if not r["harness"].get("command")}),
        }, indent=2))
        return
    if os.name == "nt":
        from windows_quiet import desktop_name, run_private

        if not desktop_name().startswith("FlapstackBench-"):
            raise SystemExit(run_private([sys.executable, "-u", str(Path(__file__).resolve()), *sys.argv[1:]]))
    run_options = {"attempt_after_warmup_failure": args.attempt_after_warmup_failure,
                   "per_harness_jobs": args.per_harness_jobs}
    options_path = output / "run-options.json"
    if args.resume:
        identity = file_identity(output, output / "driver")
        saved_options = {"attempt_after_warmup_failure": False, "per_harness_jobs": 1}
        if options_path.is_file():
            saved_options.update(read(options_path))
        if (read(output / "manifest.json") != config or read(output / "tasks.json") != tasks
                or read(output / "plan.json") != plan or read(output / "input-hashes.json") != identity
                or saved_options != run_options):
            parser.error("Resume requires the original manifest, task definitions, adapters, fixtures and run options")
    else:
        identity = file_identity()
        output.mkdir(parents=True)
        write(output / "manifest.json", config)
        write(output / "tasks.json", tasks)
        write(output / "plan.json", plan)
        write(options_path, run_options)
        shutil.copytree(ROOT / "tasks", output / "tasks")
        shutil.copytree(ROOT / "fixtures", output / "fixtures")
        write(output / "input-hashes.json", identity)
        driver = output / "driver"
        driver.mkdir()
        for filename in identity.keys():
            path = ROOT / filename
            if path.parent == ROOT:
                shutil.copyfile(path, driver / filename)
    run_cases(plan, config, tasks, output, args)


if __name__ == "__main__":
    main()
