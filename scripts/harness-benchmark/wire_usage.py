"""Return only allowlisted management accounting fields. Never log source records."""
import json
import re
from urllib.request import ProxyHandler, Request, build_opener

SCALARS = ("provider", "model", "response_model", "reasoning_effort", "request_id",
           "execution_id", "trace_id", "endpoint", "timestamp", "failed", "generate", "stream",
           "latency_ms", "ttft_ms")
COUNTS = ("input_tokens", "output_tokens", "reasoning_tokens", "cache_creation_tokens")

def project(row):
    out = {key: row[key] for key in SCALARS if type(row.get(key)) in (str, bool, int)}
    tokens = row.get("tokens", {})
    out.update({key: tokens[key] for key in COUNTS if type(tokens.get(key)) is int})
    count = tokens.get("cache_read_tokens")
    # v8.1.8 serializes cache presence as true even when upstream omitted the field.
    out["cache_read_tokens"] = count if type(count) is int and count > 0 else None
    return out

def trace_id_from_header(value):
    match = re.fullmatch(r"[0-9]{14}-[^-]+-([0-9a-f-]{36})", value or "")
    return match[1] if match else None

def pop_usage(port, management_key, count=100):
    if not 1 <= port <= 65535 or not 1 <= count <= 100:
        raise ValueError("Invalid management port or queue count")
    endpoint = f"http://127.0.0.1:{port}/v8/management/observability/usage/queue?count={count}"
    request = Request(endpoint, headers={"Authorization": f"Bearer {management_key}"})
    with build_opener(ProxyHandler({})).open(request, timeout=5) as response:
        rows = json.load(response)
    return [project(row) for row in rows]
