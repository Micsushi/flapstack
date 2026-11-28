"""Bind one Claude Code chat to an exact, frozen benchmark MCP policy."""

from collections import Counter
from hashlib import sha256
import json
import os
from pathlib import Path
import runpy
import stat
import sys


BROKERS = Path("D:/AgentScratch/flapstack-v1-finish-20261127/cli-repo-resume/driver")
SOURCE_DIGESTS = {
    "vault_mcp.py": "b5c92316df8101f449c101cdc797626f857d2a09aa3c966f31eba06ba045212a",
    "repo_mcp.py": "398663ba922381a3fcf37210f7b4d028498b6987a8b6b124d7da29cd6576ee91",
    "repo_fixture.py": "d3079aa946df4caab04b6312145ba9d8f8da6432d353b13a2c8ca5463792911f",
    "records_fixture.py": "c88c7cf728053324a83fd472d0dbbe25be8b241b359cdc9aaed5cd379c442591",
}
FIXTURE_DIGESTS = {
    "none": {},
    "fixture-read": {
        "vault/index.md": "cb1f42124550366d5bc6d507781cdf7f8eeb340150fec49dd2067901708e719e",
        "vault/release.md": "81ea305977c5d11700bdb5b6820a3397ac32be23a2cf29107ca0315eefbb5beb",
        "vault/billing.md": "13da4ce1cab028bcef104ef0e4f70d32078fc7e5c21f4832339dc4590600145f",
    },
    "fixture-write": {
        "event_totals.py": "22b449254c4c5b8e6ebb0dad67ed6115a02ae9813eb766f234953c7df122b21e",
        "test_event_totals.py": "1a22d7670e347fa2fb7edd81a24324a426854b86978768b5d07966b29045278e",
    },
    "connector-read": {},
}
POLICIES = {
    "fixture-read": ("benchmark_vault", "vault_mcp.py", ("fixture_read",)),
    "fixture-write": ("benchmark_repo", "repo_mcp.py", ("fixture_read", "fixture_edit", "fixture_unittest")),
    "connector-read": ("benchmark_records", "records_fixture.py", ("get_record",)),
}
RECORD = {"id": "BENCH-007", "title": "Verify invoice replay", "state": "Open"}
CONFIG = "benchmark-mcp.json"
RECEIPT = "benchmark-mcp-receipts.jsonl"


def ordinary_directory(path):
    path = Path(path)
    if path.resolve(strict=True) != path or not path.is_dir():
        raise ValueError("Expected an isolated ordinary directory")
    return path


def ordinary_file(path):
    info = path.lstat()
    if path.resolve(strict=True) != path or not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise ValueError("Expected an isolated ordinary file")
    return path


def fingerprint(path):
    return sha256(ordinary_file(path).read_bytes()).hexdigest()


def verify_fixture(policy, workspace, *, allow_edit=False):
    expected = FIXTURE_DIGESTS[policy]
    entries = set()
    for path in workspace.iterdir():
        if path.name == "vault" and policy == "fixture-read":
            entries.update(child.relative_to(workspace).as_posix() for child in ordinary_directory(path).iterdir())
        else:
            entries.add(path.name)
    if entries != set(expected):
        raise ValueError("Fixture directory does not contain exactly the frozen inputs")
    current = {name: fingerprint(workspace / name) for name in expected}
    if any(digest != current[name] for name, digest in expected.items()
           if not (allow_edit and policy == "fixture-write" and name == "event_totals.py")):
        raise ValueError("Frozen fixture contents differ")
    return current


def names_for_policy(policy):
    if policy == "none":
        return ()
    server, _, methods = POLICIES[policy]
    return tuple(f"mcp__{server}__{method}" for method in methods)


def broker_source(filename):
    source = BROKERS / filename
    if fingerprint(source) != SOURCE_DIGESTS[filename]:
        raise ValueError("Frozen fixture broker changed")
    return source


def prepare_scope(policy, workspace, profile):
    """Return CLI args and names to require on the actual Messages request."""
    workspace, profile = ordinary_directory(workspace), ordinary_directory(profile)
    if workspace.is_relative_to(profile) or profile.is_relative_to(workspace):
        raise ValueError("The profile and fixture workspace must be separate")
    verify_fixture(policy, workspace)
    config, receipt = profile / CONFIG, profile / RECEIPT
    if receipt.exists() or receipt.is_symlink():
        raise ValueError("The fixture receipt must be fresh for each chat")
    tools = names_for_policy(policy)
    servers = {}
    if tools:
        server, source, _ = POLICIES[policy]
        broker_source(source)
        if policy == "fixture-write":
            broker_source("repo_fixture.py")
        servers[server] = {
            "type": "stdio",
            "command": str(Path(sys.executable).resolve(strict=True)),
            "args": ["-I", "-S", "-B", "-X", "utf8", str(Path(__file__).resolve(strict=True)),
                     policy, str(workspace), str(profile)],
        }
    with config.open("x", encoding="utf-8") as handle:
        json.dump({"mcpServers": servers}, handle)
    flags = ["--tools", "", "--strict-mcp-config", "--permission-mode", "dontAsk",
             "--permission-prompts", "none", "--setting-sources", "", "--no-chrome", "--mcp-config", str(config)]
    if tools:
        flags.extend(["--allowedTools", ",".join(tools)])
    return flags, tools


def records_stdio(source, receipt):
    respond = runpy.run_path(str(source))["respond"]
    for line in sys.stdin:
        request = json.loads(line)
        if "id" not in request:
            continue
        reply = {"jsonrpc": "2.0", "id": request["id"]}
        try:
            result = respond(request)
            if request.get("method") == "tools/call":
                with receipt.open("a", encoding="utf-8") as handle:
                    handle.write(json.dumps({"accepted": result.get("isError") is False}) + "\n")
            reply["result"] = result
        except (TypeError, ValueError, OSError) as error:
            reply["error"] = {"code": -32601, "message": type(error).__name__}
        print(json.dumps(reply), flush=True)


def start_broker(policy, workspace, profile):
    """Run the verified broker without inherited provider settings or credentials."""
    workspace, profile = ordinary_directory(workspace), ordinary_directory(profile)
    verify_fixture(policy, workspace, allow_edit=True)
    source = broker_source(POLICIES[policy][1])
    receipt = profile / RECEIPT
    if receipt.exists() or receipt.is_symlink():
        ordinary_file(receipt)
    for name in list(os.environ):
        if name.upper() not in {"SYSTEMROOT", "WINDIR"}:
            del os.environ[name]
    os.environ.update(TEMP=str(profile), TMP=str(profile), USERPROFILE=str(profile))
    if policy == "connector-read":
        records_stdio(source, receipt)
    else:
        if policy == "fixture-write":
            broker_source("repo_fixture.py")
        sys.argv = [str(source), str(workspace), str(receipt)]
        runpy.run_path(str(source), run_name="__main__")


def result_text(block):
    content = block.get("content")
    if isinstance(content, str):
        return content
    if (isinstance(content, list) and len(content) == 1 and isinstance(content[0], dict)
            and content[0].get("type") == "text" and isinstance(content[0].get("text"), str)):
        return content[0]["text"]
    raise ValueError("Unexpected native MCP result body")


def project_result(policy, call, result, current):
    name = call["name"].rsplit("__", 1)[1]
    args = call.get("input")
    text = result_text(result)
    failed = result.get("is_error") is True
    if policy == "connector-read":
        accepted = args == {"id": RECORD["id"]}
        if accepted == failed or (json.loads(text) != RECORD if accepted else text != "Unknown record"):
            raise ValueError("Native Records outcome differs from the fixture")
        return {"accepted": accepted}
    data = json.loads(text)
    if not isinstance(data, dict) or ("error" in data) != failed:
        raise ValueError("Unexpected native fixture result")
    if not failed:
        if not isinstance(args, dict):
            raise ValueError("Unexpected native fixture arguments")
        if name == "fixture_read":
            relative = data.get("path")
            if args != {"path": relative} or relative not in current:
                raise ValueError("Native read escaped the frozen fixture")
            digest = sha256(data["text"].encode("utf-8")).hexdigest()
            if policy == "fixture-read" and (data.get("sha256") != digest or current[relative] != digest):
                raise ValueError("Native vault read does not match the frozen file")
        elif name == "fixture_edit":
            if (args.get("path") != "event_totals.py" or data.get("path") != args["path"]
                    or data.get("sha256") != sha256(args["content"].encode("utf-8")).hexdigest()):
                raise ValueError("Native edit escaped the frozen implementation")
        elif (args or data.get("test_sha256") != current["test_event_totals.py"]
              or type(data.get("exit_code")) is not int):
            raise ValueError("Native test did not use the frozen test file")
    redacted = {key: value for key, value in data.items() if key != "text"}
    return redacted if policy == "fixture-read" else {"name": name, "result": redacted}


def verify_scope(policy, workspace, profile, tool_events):
    """Join native Claude tool blocks to independently recorded bounded results."""
    allowed = names_for_policy(policy)
    evidence = {"allowed_tools": list(allowed), "scope_qualified": False,
                "native_tool_join_verified": False, "broker_calls": 0, "fixture_operation_verified": False}
    try:
        workspace, profile = ordinary_directory(workspace), ordinary_directory(profile)
        current = verify_fixture(policy, workspace, allow_edit=True)
        receipt = profile / RECEIPT
        rows = ([json.loads(line) for line in ordinary_file(receipt).read_text(encoding="utf-8").splitlines()]
                if receipt.exists() or receipt.is_symlink() else [])
        evidence["broker_calls"] = len(rows)
        calls, used, projections = {}, set(), []
        for block in tool_events:
            if block["type"] == "tool_use":
                identity = block["id"]
                if not isinstance(identity, str) or not identity or identity in calls or block.get("name") not in allowed:
                    raise ValueError("Unrecognized native tool use")
                calls[identity] = block
            elif block["type"] == "tool_result":
                identity = block["tool_use_id"]
                if identity not in calls or identity in used:
                    raise ValueError("Unpaired native tool result")
                used.add(identity)
                projections.append(project_result(policy, calls[identity], block, current))
        expected = Counter(json.dumps(row, sort_keys=True) for row in rows)
        observed = Counter(json.dumps(row, sort_keys=True) for row in projections)
        if used != set(calls) or expected != observed:
            raise ValueError("Native calls do not match independent broker receipts")
        evidence.update(scope_qualified=True, native_tool_join_verified=True, native_tool_calls=len(calls))
        if policy == "none":
            evidence["fixture_operation_verified"] = not calls
        elif policy == "fixture-read":
            names = {row["path"] for row in rows if "path" in row}
            required = {"vault/index.md", "vault/release.md"}
            if "vault-policy" in workspace.name:
                required.add("vault/billing.md")
            evidence.update(fixture_operation_verified=required <= names, verified_note_reads=sorted(names))
        elif policy == "connector-read":
            evidence["fixture_operation_verified"] = any(row["accepted"] for row in rows)
            evidence["canonical_record_observed"] = sum(row["accepted"] for row in rows)
        else:
            tested = [row["result"] for row in rows if row["name"] == "fixture_unittest" and "error" not in row["result"]]
            evidence["fixture_operation_verified"] = bool(tested and tested[-1]["exit_code"] == 0
                and tested[-1]["implementation_sha256"] == current["event_totals.py"])
            if tested:
                evidence["fixture_test"] = tested[-1]
    except (KeyError, OSError, TypeError, ValueError) as error:
        evidence.update(scope_qualified=False, native_tool_join_verified=False, error_type=type(error).__name__)
    return evidence


if __name__ == "__main__":
    start_broker(sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3]))
