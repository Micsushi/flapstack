"""Collect allowlisted turn evidence from an isolated Codex session."""

from datetime import datetime
import json
from pathlib import Path
import re
import time


USAGE_FIELDS = (
    "input_tokens", "cached_input_tokens", "cache_write_input_tokens",
    "output_tokens", "reasoning_output_tokens", "total_tokens",
)
MODEL_TOOLS = {
    "function_call", "custom_tool_call", "web_search_call", "computer_call",
    "local_shell_call", "code_interpreter_call", "image_generation_call",
    "file_search_call", "mcp_call",
}


def read_turns(home, session):
    if not re.fullmatch(r"[A-Za-z0-9-]{8,64}", session or ""):
        raise ValueError("Invalid native session ID")
    path = next((path for directory in ("sessions", "archived_sessions")
                 for path in (Path(home) / directory).rglob(f"*{session}.jsonl")), None)
    if path is None:
        return []
    turns = {}
    current = None
    cli_version = None
    for line in path.read_text(encoding="utf-8").splitlines():
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            continue
        payload = row.get("payload", {})
        kind = payload.get("type")
        turn_id = payload.get("turn_id")
        stamp = row.get("timestamp")
        if row["type"] == "session_meta":
            cli_version = payload.get("cli_version")
            continue
        if turn_id and row["type"] in {"turn_context", "event_msg", "token_usage_record"}:
            turn = turns.setdefault(turn_id, {"id": turn_id, "events": [], "user_texts": []})
            if row["type"] == "turn_context":
                current = turn
                turn.update(model=payload.get("model"), effort=payload.get("effort"),
                            native_version=cli_version)
            elif row["type"] == "token_usage_record":
                usage = payload.get("turn_token_usage") or {}
                turn.update({key: usage[key] for key in USAGE_FIELDS if key in usage})
                call = payload.get("usage") or {}
                if call:
                    projected = {key: call[key] for key in USAGE_FIELDS if key in call}
                    turn.setdefault("usage_updates", []).append({**projected, "completed_at": stamp})
            elif kind == "task_started":
                current = turn
                turn["started_at"] = stamp
            elif kind in {"task_complete", "turn_aborted"}:
                turn.update(status=kind, completed_at=stamp)
                if isinstance(payload.get("duration_ms"), (int, float)):
                    turn["native_seconds"] = payload["duration_ms"] / 1000
            continue
        if current is None or row["type"] != "response_item":
            continue
        content = "".join(x.get("text", "") for x in (payload.get("content") or [])
                          if isinstance(x.get("text"), str))
        role, phase = payload.get("role"), payload.get("phase")
        if kind == "message" and role == "user":
            current["user_texts"].append(content)
        elif kind == "message" and role == "assistant":
            if phase == "final_answer" or phase is None:
                current["answer"] = content
            current["events"].append({"type": phase or "assistant", "timestamp": stamp,
                                      "text_characters": len(content)})
            current.setdefault("first_completed_assistant_item_at", stamp)
        elif kind == "reasoning":
            current["events"].append({"type": "reasoning_summary", "timestamp": stamp,
                                      "parts": sum(bool(x.get("text")) for x in (payload.get("summary") or []))})
        elif kind in MODEL_TOOLS:
            name = payload.get("name")
            item = {"type": "tool", "timestamp": stamp, "kind": kind}
            if isinstance(name, str) and re.fullmatch(r"[A-Za-z0-9_.:-]{1,150}", name):
                item["name"] = name
            current["events"].append(item)
        elif kind in {"function_call_output", "custom_tool_call_output"}:
            current["events"].append({"type": "tool_result", "timestamp": stamp})
        elif kind == "message" and role in {"system", "developer"}:
            current["events"].append({"type": f"{role}_message", "timestamp": stamp,
                                      "text_characters": len(content)})
    return list(turns.values())


def completed_turns(home, session, prompts, policy, user_prefix=""):
    deadline = time.monotonic() + 4
    while True:
        turns = read_turns(home, session)
        if len(turns) == len(prompts) and all(t.get("status") == "task_complete" for t in turns):
            break
        if time.monotonic() >= deadline:
            raise RuntimeError("Native rollout did not confirm all completed turns")
        time.sleep(0.15)
    for turn, prompt in zip(turns, prompts):
        user_texts = turn.pop("user_texts")
        delivered = user_prefix + prompt
        if delivered not in user_texts:
            raise RuntimeError("Native rollout changed the frozen prompt")
        turn["prompt_prefix_characters"] = len(user_prefix)
        turn["other_user_message_characters"] = sum(map(len, user_texts)) - len(delivered)
        updates = turn.get("usage_updates", [])
        reported = updates[0].get("cached_input_tokens") if updates else None
        turn["first_request_cached_input_tokens"] = reported or None
        cache_evidence = "native first-request cache count unavailable"
        if reported == 0:
            cache_evidence = "native rollout may default absent input-token details to zero"
        elif reported:
            cache_evidence = "native rollout positive count"
        turn["first_request_cache_evidence"] = cache_evidence
        if policy == "none" and any(event["type"] == "tool" for event in turn["events"]):
            raise RuntimeError("Codex invoked a tool on a tool-free task")
        started = turn.get("started_at")
        first_output = turn.get("first_completed_assistant_item_at")
        if started and first_output:
            turn["first_completed_assistant_item_seconds"] = (
                datetime.fromisoformat(first_output) - datetime.fromisoformat(started)
            ).total_seconds()
    return turns
