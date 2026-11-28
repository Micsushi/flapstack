"""Single-case localhost relay. Forward only admitted benchmark Messages requests."""
import hmac
import hashlib
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
import secrets
from threading import Lock, Thread
import time
from urllib.parse import urlsplit

from wire_usage import pop_usage, trace_id_from_header


def ambient_markers(body):
    envelope = json.dumps(body, ensure_ascii=False).casefold()
    markers = {"synthetic_host_probe": "flapstack_ambient_context_probe_7f451",
               "ancestor_agents": "flapstack_ancestor_agents_probe_a36bd",
               "profile_agents": "flapstack_profile_agents_probe_b97dc",
               "vault_path": "agentsvault", "vault_heading": "agents vault startup",
               "skill_inventory": "<available_skills>", "skill_instructions": "<skills_instructions>",
               "host_skill_discovery": "user-invocable skills"}
    return [key for key, pattern in markers.items() if pattern in envelope]


def qualified_body(body, model, effort, allowed, prompts, answers=()):
    if body.get("model") != model or body.get("output_config", {}).get("effort") not in (None, effort):
        raise ValueError("Relay rejected native model or effort")
    tools = [tool["name"] for tool in body.get("tools", [])]
    if len(tools) != len(allowed) or set(tools) != set(allowed) or body.get("mcp_servers"):
        raise ValueError("Relay rejected native tool scope")
    user_text, assistant_text = [], []
    for message in body["messages"]:
        if message["role"] not in {"user", "assistant"}:
            continue
        content = message["content"]
        texts = [content] if isinstance(content, str) else [p["text"] for p in content if p.get("type") == "text"]
        if message["role"] == "user":
            user_text.extend(texts)
        else:
            assistant_text.extend(texts + ["".join(texts)])
    # The literal ordered frozen user prompts must be present even after tool-result messages.
    remaining = iter(user_text)
    if not prompts or not all(any(candidate == expected for candidate in remaining) for expected in prompts):
        raise ValueError("Relay rejected missing frozen prompt history")
    history = iter(assistant_text)
    if not all(any(candidate.strip() == expected.strip() for candidate in history) for expected in answers):
        raise ValueError("Relay rejected missing assistant history")
    # These private startup markers must never occur in the native request. Bare mode can still send date reminders.
    if ambient_markers(body):
        raise ValueError("Relay rejected ambient startup context")
    return {**body, "model": f"{model}({effort})"}


def turn_usage(receipts):
    if not receipts:
        raise ValueError("Upstream receipts missing")
    def total(field):
        values = [r.get(field) for r in receipts]
        return sum(values) if all(type(v) is int and v >= 0 for v in values) else None

    opening = receipts[0].get("cache_read_tokens")
    return {"input_tokens": total("input_tokens"), "output_tokens": total("output_tokens"),
            "cached_input_tokens": total("cache_read_tokens"), "cache_write_input_tokens": total("cache_creation_tokens"),
            "reasoning_output_tokens": total("reasoning_tokens"), "first_request_cached_input_tokens": opening,
            "wire_requests": receipts}


class LocalRelay:
    def __init__(self, model, effort, allowed, timeout, max_requests=None):
        self.model, self.effort, self.allowed, self.timeout = model, effort, tuple(allowed), timeout
        self.port = int(os.environ["FLAPSTACK_CLAUDE_PROXY_PORT"])
        self.key = os.environ["FLAPSTACK_CLAUDE_PROXY_KEY"]
        self.management = os.environ["FLAPSTACK_CLAUDE_MANAGEMENT_KEY"]
        self.token = secrets.token_urlsafe(32)
        self.lock = Lock()
        self.failed = False
        self.error = None
        self.forwarded, self.limit = 0, max_requests
        self.prompts, self.answers, self.receipts = [], [], []

    def __enter__(self):
        if not self.key or not self.management or pop_usage(self.port, self.management):
            raise ValueError("Relay requires an empty dedicated proxy accounting queue")
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.relay = self
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        self.thread = Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        self.thread.start()
        return self

    def __exit__(self, *_):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()

    def begin_turn(self, prompts, answers=()):
        with self.lock:
            if self.failed:
                raise ValueError("Relay was previously rejected")
            self.prompts, self.answers, self.receipts = prompts, answers, []

    def finish_turn(self):
        with self.lock:
            if self.failed or not self.receipts:
                raise ValueError("Relay did not record a qualified generation")
            self.prompts = []
            return list(self.receipts)

    def receipt(self, trace):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            rows = pop_usage(self.port, self.management)
            if rows:
                break
            time.sleep(0.05)
        if len(rows) != 1:
            raise ValueError("Upstream receipt missing or ambiguous")
        row = rows[0]
        # The proxy can report a response model only when it differs from the base alias.
        if (row.get("model") not in (self.model, f"{self.model}({self.effort})")
                or row.get("response_model") not in (None, "", self.model)
                or row.get("reasoning_effort") != self.effort or row.get("provider") != "codex"
                or row.get("failed") is not False or row.get("generate") is not True
                or row.get("endpoint") != "POST /v1/messages" or not row.get("request_id")
                or not row.get("trace_id") or trace_id_from_header(trace) != row["trace_id"]):
            raise ValueError("Upstream model, effort or request identity mismatch")
        # The 8.1.8 queue normalizes both omitted cache counters and real zeroes to zero.
        if row.get("cache_read_tokens") == 0:
            row["cache_read_tokens"] = None
        self.receipts.append(row)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        relay = self.server.relay
        authorization = self.headers.get("Authorization", "")
        if not hmac.compare_digest(authorization, "Bearer " + relay.token):
            self.send_error(401)
            return
        with relay.lock:
            upstream = None
            response_started = False
            try:
                if relay.failed or urlsplit(self.path).path != "/v1/messages":
                    raise ValueError("Relay rejected endpoint")
                if relay.limit is not None and relay.forwarded >= relay.limit:
                    raise ValueError("Relay rejected extra request beyond approved canary")
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 16_000_000 or self.headers.get("Content-Encoding", "identity") != "identity":
                    raise ValueError("Relay rejected request encoding")
                body = qualified_body(json.loads(self.rfile.read(length)), relay.model, relay.effort,
                                      relay.allowed, relay.prompts, relay.answers)
                headers = {k: self.headers[k] for k in ("anthropic-version", "anthropic-beta", "User-Agent") if k in self.headers}
                headers.update({"Authorization": "Bearer " + relay.key, "Content-Type": "application/json"})
                upstream = HTTPConnection("127.0.0.1", relay.port, timeout=relay.timeout)
                relay.forwarded += 1
                upstream.request("POST", self.path, json.dumps(body).encode(), headers)
                response = upstream.getresponse()
                if response.status != 200:
                    raise ValueError("Upstream did not return a successful generation")
                trace = response.getheader("X-CPA-TRACE-ID")
                self.send_response(200)
                self.send_header("Content-Type", response.getheader("Content-Type") or "application/json")
                self.end_headers()
                response_started = True
                while chunk := response.read1(65536):
                    self.wfile.write(chunk)
                    self.wfile.flush()
                relay.receipt(trace)
                receipt = relay.receipts[-1]
                system = json.dumps(body.get("system", []), sort_keys=True).encode()
                receipt.update(native_model=relay.model, native_effort=body.get("output_config", {}).get("effort"),
                               proxy_selector=body["model"], native_tools=list(relay.allowed),
                               native_ambient_marker_types=[],
                               native_system_sha256=hashlib.sha256(system).hexdigest(),
                               native_system_bytes=len(system), prior_answers_verified=len(relay.answers))
            except Exception as exc:
                relay.failed = True
                if relay.error is None:
                    relay.error = (str(exc) if type(exc) is ValueError and str(exc).startswith(("Relay ", "Upstream "))
                                   else "Relay could not verify its request")
                if not response_started:
                    self.send_error(422, "Benchmark request did not pass its guard")
            finally:
                if upstream:
                    upstream.close()
