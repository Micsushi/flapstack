"""Shared JSON-RPC session handling for benchmark ACP clients."""

import time

from stream_protocol import JsonLines


class Acp(JsonLines):
    def __init__(self, command, request, env):
        super().__init__(command, request["workspace"], env)
        self.workspace = request["workspace"]
        self.timeout = request["timeout_seconds"]
        self.next_id = 0

    def call(self, method, params):
        self.next_id += 1
        self.send({"jsonrpc": "2.0", "id": self.next_id, "method": method, "params": params})
        deadline = time.perf_counter() + self.timeout
        updates = []
        while True:
            timestamp, row = self.receive(deadline)
            if row.get("method") == "session/update":
                updates.append((timestamp, row["params"]["update"]))
            elif "method" in row and "id" in row:
                response = {"jsonrpc": "2.0", "id": row["id"]}
                if row["method"] == "session/request_permission":
                    response["result"] = {"outcome": {"outcome": "cancelled"}}
                else:
                    response["error"] = {"code": -32601, "message": "Unsupported benchmark client operation"}
                self.send(response)
            elif row.get("id") == self.next_id:
                if "error" in row:
                    raise RuntimeError(f"ACP {method} failed (code {row['error'].get('code')})")
                return row.get("result") or {}, updates

    def begin(self, session_meta=None):
        ready, _ = self.call("initialize", {
            "protocolVersion": 1, "clientCapabilities": {},
            "clientInfo": {"name": "flapstack-harness-benchmark", "version": "1"},
        })
        params = {"cwd": self.workspace, "mcpServers": []}
        if session_meta is not None:
            params["_meta"] = session_meta
        created, _ = self.call("session/new", params)
        return ready, created

    def set_option(self, session, key, value):
        receipt, _ = self.call("session/set_config_option", {
            "sessionId": session, "configId": key, "value": value,
        })
        if not any(option["id"] == key and option.get("currentValue") == value
                   for option in receipt.get("configOptions", [])):
            raise ValueError(f"ACP settings receipt did not confirm {key}")

    def prompt(self, session, prompt, start):
        sent = time.perf_counter()
        result, updates = self.call("session/prompt", {
            "sessionId": session, "prompt": [{"type": "text", "text": prompt}],
        })
        seconds = time.perf_counter() - start
        if result.get("stopReason") != "end_turn":
            raise ValueError("ACP did not finish the prompt successfully")
        all_chunks = []
        final_chunks = []
        pre_tool_chunks = []
        thoughts = []
        first_output = None
        events = []
        used_tools = False
        seen_tool_ids = set()
        for timestamp, update in updates:
            kind = update["sessionUpdate"]
            event = {"type": kind, "seconds": timestamp - start}
            if kind == "agent_message_chunk":
                text = update.get("content", {}).get("text", "")
                if first_output is None:
                    first_output = event["seconds"]
                all_chunks.append(text)
                final_chunks.append(text)
            if kind == "agent_thought_chunk":
                thoughts.append(update.get("content", {}).get("text", ""))
            if kind in {"tool_call", "tool_call_update"}:
                used_tools = True
                status = update.get("status")
                call_id = update.get("toolCallId")
                if call_id is None or call_id not in seen_tool_ids:
                    if final_chunks:
                        pre_tool_chunks.extend(final_chunks)
                        final_chunks = []
                    if call_id is not None:
                        seen_tool_ids.add(call_id)
                event.update(kind=update.get("kind"), status=status)
            if kind == "usage_update":
                event.update(context_tokens=update.get("used"), context_limit=update.get("size"))
            events.append(event)
        full_answer = "".join(all_chunks)
        final_answer = "".join(final_chunks)
        answer_text = final_answer if used_tools else full_answer
        record = {
            "seconds": seconds, "prompt_dispatch_seconds": sent - start,
            "first_output_seconds": first_output, "answer": answer_text,
            "visible_reasoning": "".join(thoughts), "events": events,
            "acp_usage": result.get("usage"), "used_tools": used_tools,
        }
        if pre_tool_chunks:
            record["pre_tool_commentary"] = "".join(pre_tool_chunks)
            record["full_stream_answer"] = full_answer
        return record
