# Agent Runtimes

Agent Runtime is the transport and lifecycle used by one agent. It is separate
from the model, permissions, worktree, Agent Profile, and multi-agent
coordination engine.

## Runtime choices

| Harness                                     | Compatible Runtime choices               |
| ------------------------------------------- | ---------------------------------------- |
| Codex                                       | Automatic, Codex, Flapstack Native       |
| Claude Code                                 | Automatic, Claude Code, Flapstack Native |
| Cursor, OpenRouter, NanoGPT, local, generic | Automatic, Flapstack Native              |

Automatic resolves by harness after chat, project, and global overrides. An
explicit unavailable choice blocks before provider intent. Flapstack never
silently changes the stored preference or falls back to another Runtime.

On Windows, direct Codex and native Claude Code are enabled for new launches.
Their pinned protocol, credentialed live, cancellation, persistence, restart,
packaged-app, and cleanup checks passed there. Other operating systems remain
gated until their package qualification passes. Adapter probes still reject a
missing login, missing binary, or unsupported version instead of falling back.

Choose **Fork from here** in a sent message's options to open a new chat with
the history through that message. The original chat keeps its full history.
The fork starts a fresh provider session with the copied history as context when
you send its next message. Use run changes to inspect or restore edits to project
files. If a rewind from an earlier version is still pending, choose **Check
pending rewind** on its message before continuing.

## Select and continue

New Chat exposes the short label **Runtime** beside model controls. Settings →
Runtimes sets global or project-per-harness defaults with optimistic conflict
detection and reset-to-inherited behavior.

Before a provider turn or session exists, changing Runtime updates the same
chat. After work starts, use **Continue with Runtime**. Flapstack atomically
creates one new sidebar chat and internal conversation, preserves source
lineage, starts with no copied provider session identity, imports only visible
history as labeled context, and starts one fresh provider session on the first
new turn. Repeating the same request is idempotent.
The source remains unchanged. An active run blocks the operation.

For provider handoffs, Flapstack prioritizes recent requests and replies and
marks omitted history. Set `FLAPSTACK_HANDOFF_TOKEN_CAP` or
`FLAPSTACK_HANDOFF_BYTE_CAP` before starting the app to tune the budget.
The default token estimate is 16,000 and the UTF-8 limit is always at most 64 KiB.
The local transcript export remains complete.

## Transcript and privacy

Runs with durable Runtime activity use one virtualized timeline for Codex,
Claude Code, and Flapstack Native. It preserves provider identities, ordering,
sections, lifecycle, tool parentage, timestamps, and honest reasoning labels.
Historical Stage 3 messages continue through the legacy projection without
invented durable event or provider identity.

Private or encrypted reasoning is never reconstructed. Copy, search, export,
diagnostics, audit, and continuation context include allowed display content
only. Provider-visible reasoning is labeled as such; summaries stay summaries;
generated activity prose is never labeled reasoning.

## Workers in a chat

Open **Workers** in the parent chat header to inspect its workers. On wider
windows the worker panel opens beside the parent conversation. On narrow
windows, close the panel to return to the parent. Flapstack shows status
updates while the panel is open, even after the parent turn ends.
Select a worker to read the messages its provider exposes. Codex may expose a
worker's replies without its original assignment. For a Flapstack-managed
worker, use **Open worker chat** to open its own conversation or reach its
children. Attached workers stay out of the ordinary sidebar list while their
parent is available. You can still find them by search or in pinned and starred
groups.

Completed Codex workers and their replies can be inspected after restart. If
the Codex engine shuts down while a native worker is running, its unfinished
turn can reopen as interrupted. The worker panel shows the recovered status.

Flapstack instructs the parent to use native workers for compatible assignments
in its workspace. Independent assignments can start together, with a specific
objective, file boundaries and an expected result. Work that requires a
different provider, runtime settings or checkout uses a Flapstack child chat.
The parent collects results before reporting completion.

## Diagnostics and troubleshooting

Open **Runtime diagnostics** above a Runtime activity timeline or in Settings →
Runtimes. Diagnostics show preference and source, resolved Runtime,
adapter/protocol versions, capability and control snapshots, session identity
class, activity counts, release policy, and a bounded sanitized error. They do
not expose prompts, provider-private content, secrets, or raw session IDs.

Worker creation may record an unprobed selection snapshot. Before provider
intent, the central launcher captures the validated adapter and protocol
versions once on the run, in the same transaction as intent. Launch and restart
readers use that identity while preserving the original selection snapshot,
permissions, controls and worktree. Malformed or mismatched captured identities
fail closed. Historical runs without a captured identity retain their original
provenance; they are not silently backfilled. This persistence check does not
certify real mixed-provider execution.

- **Adapter disabled:** choose a compatible enabled Runtime or complete the
  native live/package release gates.
- **Protocol unsupported:** install the pinned supported provider version; do
  not bypass the version check.
- **Runtime incompatible:** keep the harness and choose one of its listed
  choices, or create a new chat with the intended harness.
- **Started/active chat:** wait for the run to finish, then Continue with the
  selected Runtime.
- **Uncertain restart:** reconcile the existing provider session; never silently replay
  an uncertain turn or spawn automatically.

## Rollback

Set Codex and Claude Code defaults to Flapstack Native and disable new native
adapter launches. Do not delete Runtime snapshots, activity events, chats,
provider session IDs, checkpoints, usage, or audits. Historical data remains
readable through its immutable snapshot or legacy projection.

## Fixture capture and redaction

### Runtime activity test fixtures

The **Runtime activity test controls** toggle in Settings > Preferences exposes
a **Runtime activity test fixtures** fieldset above project-chat transcripts in
unpackaged development builds. Packaged preview and production builds hide the
toggle and reject fixture operations. The toggle defaults off. **Seed terminal runs** creates three
bounded, deterministic, provider-free runs for completed, cancelled, and failed
terminal states. Their durable activity covers every Runtime event kind plus
ordered identities, section boundaries, search/filter/copy/export content, and
run replay. **Replay persisted run** exercises the normal run replay query, and
**Reset fixture** deletes only the exact fixture runs for that project chat and
conversation.

After seeding, **View state** can show live, stale, loading, empty, error, and
corruption handling without database or filesystem edits. The corruption row is
an in-memory redacted placeholder; it never stores malformed or private data.
Fixture runs use read-only authority, no worktree path, no prompt, no
credentials, no provider process, and zero provider cost. The fixture router is
registered only in unpackaged development builds and still fails closed unless
the persisted setting is enabled. Turning the setting off hides the controls
immediately and blocks seed, reset, and status operations.

Capture against the pinned provider/package version. Replace account, project,
path, repository, prompt, secret, token, session, thread, message, tool, and
user identifiers with stable fixture aliases. Remove encrypted/private
reasoning payloads completely; retain only bounded event type and identity
shape when allowed. Parse the sanitized fixture, compare event counts and
ordering with the source capture, and record provenance plus any unexplained
loss in `tests/fixtures/agent-runtime/README.md`.
