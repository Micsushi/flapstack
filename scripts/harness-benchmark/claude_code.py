"""Frozen benchmark adapter for Claude Code over a qualified local CLIProxyAPI relay."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import uuid


CLAUDE_SHA256 = "0416631e846f743110da5282409776fa1313e65f33a588aae066eaf8db0fda7d"
SETTINGS = {"gpt-6-luna": {"low", "max"}, "gpt-6.2-sol": {"low", "high"}, "gpt-6-astra": {"low", "high"}}
AGENTS_MD_BINDING = "8accc35981e3f3a475984fd380a3726fe64862a1bda3769085b95bdf27719baf"
PLUGIN_SETTINGS = {"enabledPlugins": {"agents-md@builtin": False}}


def catalog_descriptor(item):
    if isinstance(item, str):
        known = {"Explore", "Plan", "general-purpose", "claude-code-guide", "statusline-setup"}
        return {"origin": "name-only", "known_first_party_name": item if item in known else None}
    if not isinstance(item, dict):
        return {"origin": "unknown"}
    name, path = item.get("name"), item.get("path")
    raw = str(path or "").replace("\\", "/")
    lower = raw.casefold()
    origin = "unknown"
    if lower in {"builtin", "built-in", "<builtin>", "(builtin)", "[builtin]", "<built-in>", "(built-in)"}:
        origin = "native-builtin-marker"
    elif lower.startswith(("builtin:", "bundled:")):
        origin = "native-builtin-uri"
    elif re.match(r"^(?:[a-z]:)?/(?:\$bunfs|~bun)/root/", lower):
        origin = "executable-embedded-path"
    elif raw and Path(raw).is_absolute():
        if "claude-bench-" in lower:
            origin = "scratch-filesystem"
        elif "/.claude/plugins/" in lower:
            origin = "installed-plugin-filesystem"
        else:
            origin = "external-filesystem"
    elif raw:
        origin = "unclassified-relative-path"
    # Only identify a name/path when the native descriptor itself indicates an embedded asset.
    public = origin in {"native-builtin-marker", "native-builtin-uri", "executable-embedded-path"}
    safe_name = name if public and isinstance(name, str) and re.fullmatch(r"[a-zA-Z0-9_.@/-]{1,100}", name) else None
    descriptor = {"origin": origin, "embedded_name": safe_name,
                  "path_present": bool(raw), "source_present": bool(item.get("source"))}
    if public and safe_name:
        descriptor["binding_sha256"] = hashlib.sha256(json.dumps([name, raw], ensure_ascii=True).encode()).hexdigest()
    return descriptor


def passive_catalog(init, allowed_tools):
    catalog = {kind: [catalog_descriptor(v) for v in (init.get(kind) or [])] for kind in ("agents", "plugins")}
    expected_servers = {name.split("__")[1] for name in allowed_tools if name.startswith("mcp__")}
    servers = init.get("mcp_servers") or []
    servers_ok = (len(servers) == len(expected_servers)
                  and all(isinstance(s, dict) and s.get("name") in expected_servers and s.get("status") == "connected"
                          for s in servers) and {s.get("name") for s in servers} == expected_servers)
    # Anthropic's agents-md mod can be advertised after its instruction loader is explicitly disabled.
    plugins = catalog["plugins"]
    passive_plugin = (len(plugins) == 1 and plugins[0].get("origin") == "native-builtin-marker"
                      and plugins[0].get("embedded_name") == "agents-md" and not plugins[0].get("source_present")
                      and plugins[0].get("binding_sha256") == AGENTS_MD_BINDING)
    catalog_ok = not catalog["agents"] and (not plugins or passive_plugin)
    return catalog, servers_ok, catalog_ok


def child_environment(profile, model, endpoint, local_token):
    # Only system prerequisites cross into Claude. The proxy owns the subscription credential.
    env = {key: os.environ[key] for key in ("SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "PATH",
                                            "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS") if key in os.environ}
    for variable, folder in {"USERPROFILE": "home", "HOME": "home", "APPDATA": "roaming",
                             "LOCALAPPDATA": "local", "TEMP": "temp", "TMP": "temp",
                             "CLAUDE_CONFIG_DIR": "claude"}.items():
        directory = profile / folder
        directory.mkdir(exist_ok=True)
        env[variable] = str(directory)
    env.update(ANTHROPIC_BASE_URL=endpoint, ANTHROPIC_AUTH_TOKEN=local_token,
               CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1", CLAUDE_CODE_DISABLE_BACKGROUND_TASKS="1",
               ENABLE_TOOL_SEARCH="false", ENABLE_CLAUDEAI_MCP_SERVERS="false",
               CLAUDE_AGENT_SDK_DISABLE_BUILTIN_AGENTS="1", CLAUDE_CODE_DISABLE_CLAUDE_MDS="1")
    for variable in ("ANTHROPIC_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL",
                     "ANTHROPIC_DEFAULT_HAIKU_MODEL", "CLAUDE_CODE_SUBAGENT_MODEL"):
        env[variable] = model
    return env


def read_native(output, session, model, allowed_tools):
    events = [json.loads(line) for line in output.splitlines() if line.strip()]
    initial = [e for e in events if e.get("type") == "system" and e.get("subtype") == "init"]
    results = [e for e in events if e.get("type") == "result"]
    if len(initial) != 1 or len(results) != 1 or events[-1] != results[0]:
        raise ValueError("Claude native initialization or terminal result missing")
    if any(e["session_id"] != session for e in events if "session_id" in e):
        raise ValueError("Claude returned another session")
    init, result = initial[0], results[0]
    catalog, servers_ok, catalog_ok = passive_catalog(init, allowed_tools)
    if (init.get("session_id") != session or result.get("session_id") != session
            or init.get("model") != model or set(init["tools"]) != set(allowed_tools)
            or init.get("skills") or not servers_ok or not catalog_ok):
        raise ValueError("Native startup settings or tool catalog did not match")
    if (result.get("subtype") != "success" or result.get("is_error") is not False
            or set(result.get("modelUsage", {})) != {model} or not isinstance(result.get("result"), str)):
        raise ValueError("Native model or successful answer not verified")
    items, tools, blocks = [], [], []
    for event in events:
        if event.get("type") == "user":
            blocks.extend(p for p in event.get("message", {}).get("content", []) if isinstance(p, dict)
                          and p.get("type") == "tool_result")
        if event.get("type") != "assistant":
            continue
        message = event["message"]
        if message.get("model") != model:
            raise ValueError("Claude emitted another model")
        parts = []
        for part in message["content"]:
            kind = part["type"]
            item = {"type": kind}
            if kind == "tool_use":
                if part["name"] not in allowed_tools:
                    raise ValueError("Unexpected native tool")
                tools.append({"tool": part["name"], "id": part["id"]})
                blocks.append(part)
                item.update(tools[-1])
            if kind == "text":
                item["text_sha256"] = hashlib.sha256(part["text"].encode()).hexdigest()
            parts.append(item)
        items.append({"id": message["id"], "stop_reason": message.get("stop_reason"), "parts": parts})
    if not items:
        raise ValueError("Claude did not capture an assistant message")
    api_ms = result.get("duration_api_ms")
    return {"answer": result["result"], "native_seconds": api_ms / 1000 if type(api_ms) is int else None,
            "native_passive_catalog": catalog, "native_mcp_servers_verified": servers_ok,
            "native_assistant_items": items, "native_tool_calls": tools,
            "claude_model_usage": {k: v for k, v in result["modelUsage"][model].items()
                                  if k in ("inputTokens", "outputTokens", "cacheReadInputTokens",
                                           "cacheCreationInputTokens") and type(v) is int}}, blocks


def case_inputs(request):
    model, effort = request["setting"]["model_id"], request["setting"]["effort"]
    if effort not in SETTINGS.get(model, set()):
        raise ValueError("Model or effort outside frozen matrix")
    if request.get("cache_disabled") or request.get("vault_mode"):
        raise ValueError("Unsupported cache-off or additional vault condition")
    prompts = request["prompts"]
    if not prompts or not all(isinstance(prompt, str) and prompt for prompt in prompts):
        raise ValueError("Frozen prompts missing")
    workspace = Path(request["workspace"]).resolve(strict=True)
    exe = Path(os.environ["FLAPSTACK_CLAUDE_EXE"]).resolve(strict=True)
    with exe.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != CLAUDE_SHA256:
            raise ValueError("Unqualified Claude executable")
    return model, effort, workspace, exe


def native_turn(exe, env, workspace, scope_args, session, index, model, effort, prompt, timeout):
    command = [str(exe), "--bare", "--print", "--verbose", "--output-format", "stream-json",
               "--model", model, "--effort", effort, "--disable-slash-commands",
               "--settings", json.dumps(PLUGIN_SETTINGS, separators=(",", ":")),
               *scope_args, "--resume" if index else "--session-id", session, "--", prompt]
    if env.get("CLAUDE_CODE_DISABLE_CLAUDE_MDS") != "1" or command.count("--settings") != 1:
        raise ValueError("Native startup did not disable the instruction loader")
    started = time.perf_counter()
    child = subprocess.run(command, cwd=workspace, env=env, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                           stdin=subprocess.DEVNULL, timeout=timeout, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    if child.returncode:
        raise ValueError(f"Claude exited with code {child.returncode}")
    return child.stdout, time.perf_counter() - started


def run(request):
    from claude_fixture_scope import prepare_scope, verify_scope
    from claude_relay import LocalRelay, turn_usage

    model, effort, workspace, exe = case_inputs(request)
    session = str(uuid.uuid4())
    policy = request["tool_policy"]
    with tempfile.TemporaryDirectory(prefix="claude-bench-", dir=workspace.parent) as temp:
        profile = Path(temp)
        args, allowed = prepare_scope(policy, workspace, profile)
        turns, blocks = [], []
        with LocalRelay(model, effort, allowed, request["timeout_seconds"], request.get("max_wire_requests")) as relay:
            env = child_environment(profile, model, relay.url, relay.token)
            for i, prompt in enumerate(request["prompts"]):
                relay.begin_turn(request["prompts"][:i + 1], [turn["answer"] for turn in turns])
                try:
                    output, seconds = native_turn(exe, env, workspace, args, session, i, model, effort,
                                                  prompt, request["timeout_seconds"])
                except (ValueError, subprocess.TimeoutExpired):
                    if relay.error:
                        raise ValueError(relay.error) from None
                    raise
                turn, events = read_native(output, session, model, allowed)
                receipts = relay.finish_turn()
                turn.update(turn_usage(receipts), model=model, effort=effort, seconds=seconds)
                turns.append(turn)
                blocks.extend(events)
        evidence = verify_scope(policy, workspace, profile, blocks)
        if not evidence.get("scope_qualified"):
            raise ValueError("Native and broker tool receipts did not agree")
    return {"session": session, "version": "2.1.284", "provider": "Claude Code / CLIProxyAPI 8.1.8 / Codex",
            "turns": turns, "fixture_scope": evidence, "claude_exe_sha256": CLAUDE_SHA256,
            "native_launch_controls": {"enabledPlugins": PLUGIN_SETTINGS["enabledPlugins"],
                                       "CLAUDE_CODE_DISABLE_CLAUDE_MDS": "1"}}


if __name__ == "__main__":
    try:
        print(json.dumps(run(json.load(sys.stdin)), ensure_ascii=True))
    except Exception as exc:
        # Child output and arbitrary third-party error messages can contain keys or paths.
        print(json.dumps({"error_type": type(exc).__name__,
                          "error": str(exc) if type(exc) is ValueError and len(exc.args) == 1
                          and str(exc).startswith(("Claude ", "Native ", "Unexpected native", "Unqualified Claude",
                                                  "Relay ", "Upstream ", "Model or effort", "Unsupported cache"))
                          else "Adapter did not complete its qualification checks"}))
        sys.exit(1)
