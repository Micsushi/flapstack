# Local chat title generation

Automatic titles use the existing local Ollama metadata pipeline when enabled.
They do not consume the active chat provider's quota. The configured title style,
model choice, structured metadata validation, and fallback remain unchanged.

Ollama discovery is bounded to two seconds and 2 MiB. Title generation is bounded
to 30 seconds and 256 KiB. Both limits include reading the response body, not just
receiving headers. Requests stay on the fixed localhost endpoint and do not follow
redirects. Malformed discovery, invalid metadata, network failure, or timeout
returns control to the existing fallback. Response contents are not logged.

The deterministic tests cover stalls before and after headers, size limits,
cancellation, model selection, schema rejection, and fallback eligibility. They
do not measure title quality from an installed model or replace the existing
heuristic fallback with semantic generation.

A single token containing letters, numbers, combining marks, dots, underscores,
or hyphens is retained exactly when it fits the existing 80-character title cap.
This rule applies to both model output and fallback, preserves language/case,
and avoids inventing an action for short input. It does not classify greetings
or claim semantic quality for longer messages. Metadata tagging is unchanged.

Automatic application uses a separate atomic mutation. Only empty names or the
default `New Chat` placeholder are eligible. A late result leaves existing names
alone; only the first sub-chat may also name an untitled parent. Cache updates
follow the mutation's per-row result. Manual rename and undo behavior is unchanged.
New chats use the placeholder while generated titles are enabled; disabling the
setting retains the previous first-message preview. Existing non-placeholder names
are preserved even when their historical origin cannot be determined.
An intentional manual name of exactly `New Chat` is indistinguishable from the
placeholder and remains eligible. Durable title-origin tracking is not implemented.

Agent-created chats store a supplied name on both the sidebar chat and its
conversation. An untitled chat with a queued first message gets a local
fallback title from that prompt. Older untitled conversations can receive
their first title when opened, using the existing title setting.

With automatic titles enabled, an active chat can get a title suggestion after
every four prompts with a reply at the latest prompt. The check uses a bounded
preview of the recent conversation. The existing local model can recognize a
change in focus. Without one, an explicit subject change or repeated unrelated
subject matter can still produce a suggestion. Applying a suggestion checks
the current saved title and supports Undo and Redo. Dismissing the suggestion
keeps the saved title.

Flapstack names a newly created or forked native Codex thread with its project and
conversation title. An untitled conversation uses a short local identifier.
On resume, an empty name, an exact legacy placeholder, or the last title Flapstack
successfully wrote for that thread can pick up the saved local title. Flapstack
preserves other names. Older descriptive titles without a receipt stay as they
are. Hidden while idle archives the native thread after completion. An active
thread can appear in Codex while it runs.
