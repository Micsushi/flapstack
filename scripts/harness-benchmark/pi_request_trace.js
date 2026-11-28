import { recordEvent, recordRequest, recordStatus } from "./codex_responses_trace.mjs";

export default function (pi) {
  let id = 0;
  let first = true;
  pi.on("before_provider_request", ({ payload }) => {
    first = true;
    recordRequest(payload, ++id, "pi-provider-hook");
  });
  pi.on("after_provider_response", ({ status }) => recordStatus(id, status));
  pi.on("provider_stream_event", ({ data }) => {
    first = recordEvent(data, id, first);
  });
}
