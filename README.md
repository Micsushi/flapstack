# Flapstack

Private local-first workspace for multi-project, multi-agent coding work.

Flapstack is being built from the open-source 1Code codebase as a Codex-like UI
for coordinating projects, tasks, chats, worktrees, permissions, checkpoints,
and agent runs across Codex, Claude Code, and Gemini through Antigravity.

## Current Status

Stages 0 through 6 are implementation-complete at the `T2-core` level under the
[completion model](docs/completion-tiers.md). Stage 6 has 60/60 core matrix rows
accepted. Optional provider, device, assistive-technology, native-host,
signing, notarization, installer, hosted-CI, and public-distribution evidence
remains open in the stage matrices; those rows are certification work, not
known missing core implementation.

Flapstack is still private and has no certified public release. The `0.1.0`
macOS notes remain the first beta packaging reference, but they are not the
current implementation boundary. See the
[Stage 1-6 status snapshot](docs/stage1-5-acceptance-status.md),
[Stage 6 matrix](docs/stage6-full-feature-test-matrix.md), and
[owner manual backlog](docs/owner-manual-testing-backlog.md) for current truth.
Stage 4 portability behavior and operating limits are documented in
[Portability and Private Sync](docs/portability-and-private-sync.md), and the
Plan/Kanban contracts are documented in [Plan and Kanban](docs/plan-and-kanban.md).

- Base code: 1Code, rebranded to Flapstack
- Repo visibility: private for now
- Primary harnesses include Codex, Claude Code, and Gemini through Antigravity.
- Stage 1 shipped: global/project/task chats, unified Codex + Claude Code agent
  runs, permission modes with copy-on-create inheritance, worktree defaults,
  file/pasted-text attachments, scoped search, pin/archive, and before/after
  checkpoints with per-run file-change manifests
- Stage 3 production MCP, Settings, voice/usage/provider/reasoning closeout, and
  integrated evidence are complete at 203/203 tasks and 48/48 matrix rows.
- Each sidebar Chat is one durable conversation. The inherited nested sub-chat
  model stays removed. Stage 6 adds up to four independent top-level Chat panes
  and bounded floating workbench windows without reviving nested conversations.
  Existing `sub_chats` rows remain internal storage compatibility.

### Chat controls

- **Model** selects the provider and model.
- **Effort and reasoning** sets the model's supported effort and whether the chat shows reasoning.
- **Permissions** sets what the chat can read, edit, or run.
- **Role** selects Default, Planner, Reviewer, or Coordinator. Roles guide how the
  assistant approaches the request within the selected Permissions.
- **Runtime** uses Default. Codex and Claude use their own engines, local and API
  providers use Flapstack Native, and Gemini uses Antigravity. Existing chats
  can continue on their saved runtime. Advanced runtime overrides remain in
  **Settings → Agent Runtimes → Archived runtime settings**.

### Named Codex accounts

In **Settings → Models**, add and name a ChatGPT account or choose **Add Codex
API key account**. Select an account for new runs or choose **Default** to
use the existing Codex configuration. Each named account uses its own Codex
home. Reauthenticate a ChatGPT account to refresh its login. To replace an API
key, add a new named account and select it. Running and queued work retain
their original account home, and you can restore removed accounts in Settings.

### Using Gemini through Antigravity

Connect Antigravity during onboarding or sign in through the installed CLI.
For sign-in through Flapstack, choose a browser or keep **System default**.
The Codex sign-in dialog offers the same choice.
In a chat, select Antigravity and choose a model and effort that your account
offers. Antigravity 1.5.1 and newer can advertise models beyond Gemini.

Flapstack answers Antigravity's tool permission requests using the chat's mode.
Read only allows reading, searching, and thinking. Ask before edits shows
approval prompts for changes and commands. Project-only edits checks file
targets against the selected checkout and blocks shell commands. Full access
allows the CLI's native tools. Custom mode uses the selected app permissions
and confines file edits to the checkout. When Antigravity opens a question form,
answer in Flapstack to continue the same turn.

External clients can connect to the running app with [external harness connections](docs/external-harness-connections.md).

In Ask before edits and Full access, Antigravity can connect to project MCP servers listed in `.agents/mcp_config.json`.
Review that file when Flapstack asks to connect. **Allow once** applies to this
run. **Allow for this session** remembers the same configuration for this chat
until Flapstack closes. Local commands and supported HTTP servers are available.
Flapstack skips disabled servers and reports settings that ACP cannot preserve.

With an Antigravity CLI version that supports `agy usage`, Flapstack shows the
Gemini subscription quota in the sidebar. Use the interactive `/usage` panel in
Antigravity CLI to see all account model groups.

## Product Direction

Flapstack is not just a fork with a new skin. The intended product model is:

```text
Global Chat
Project -> Project Chat
Project -> Task -> Task Chat
Chat -> Agent Runs
```

Projects and tasks are context containers. Chats are the primary object. Agent
runs should be traceable to prompts, checkpoints, file-change manifests, models,
harnesses, permissions, and worktrees.

### Terminology Invariant

See the [Flapstack Product Glossary](docs/product-glossary.md) for canonical
terms, accepted synonyms, and disambiguation rules.

In the user interface, **Chat** is the canonical name for an independently
addressable conversation. A provider thread, standalone agent, spawned agent,
worker, or subagent with its own conversation is represented by a durable Chat
and appears in the left sidebar. Parent/initiator lineage explains how spawned
Chats relate to their source.

One Chat/thread represents one durable agent identity and its conversation. A
run is one bounded activation of that agent: a prompt or automation trigger
starts it, and success, failure, or cancellation ends it. Follow-up work may
create another run in the same Chat without creating another agent. A newly
spawned subagent is a new agent identity and therefore gets its own Chat/thread.

Provider thread/session IDs, run records, and compatibility `sub_chats` rows
stay internal. They do not create separate Threads, Agents, or Subagents
navigation. Provider activity without its own addressable conversation stays
inside the parent Chat; a distinct provider conversation must become its own
sidebar Chat.

## Plan

### Stage 0: Repo Adoption

- Copy the 1Code codebase into the private Flapstack repo.
- Rebrand runtime code, local paths, themes, package metadata, and product UI
  to Flapstack while keeping source attribution.
- Disable inherited hosted app sign-in, hosted sandbox/chat APIs, public sync,
  release automation, signing overrides, and auto-update infrastructure.
- Inspect the existing architecture before product edits.
- Confirm local verification gates: typecheck, build, tests, formatter, and CI.
- Map the existing data model and UI screens to the Flapstack product model.

### Stage 1: MVP Core

- Projects and tasks as context/config containers.
- Global, project, and task chats.
- Codex and Claude Code agent runs.
- Harness/model chips in chat tabs and messages.
- One visible conversation per sidebar chat; no nested chat tabs or split view.
- Project checkout defaults, task worktree defaults, and a worktree dropdown.
- In **Projects Settings**, use **Sparse checkout preview** to test folder rules
  or Git patterns against a registered worktree. It lists included and excluded
  tracked paths and flags excluded dirty, untracked, ignored, or submodule paths.
  Name and save a preset to recall its rules for that worktree.
  Use **Workspace inventory** to inspect resources before cleanup.
- Simple permission modes plus copy-on-create inheritance.
- Basic file and pasted-text attachments.
- Pin/archive for projects, tasks, and chats.
- Scoped search with include-archived support.
- Before/after checkpoints and prompt/run file-change manifests.

### Stage 2: Voice, Usage, Cursor, OpenRouter, NanoGPT, and Fixes

Implementation and exit work later completed through Stage 3 features F9 and
F14-F17. This section describes the delivered foundation, not an active release
gate.

Voice (reuses Agent Hotline):

- Speech-to-text input, cloud plus a local/offline engine.
- Read-aloud output: system voice plus offline Kokoro, no API key required.
- Spoken/displayed response separation inspired by Agent Hotline.
- Per-OS speech adapters with an offline/local path kept as a supported default.
- Dynamic speech vocabulary was implemented in Stage 6 S6-F1 as part of
  voice-input usability and language polish.

Usage tracking (reuses onWatch):

- Provider quota/spend polling for Anthropic, Codex, Cursor, OpenRouter, and
  NanoGPT.
- Historical usage in SQLite with threshold alerts before throttling or budget.
- **Advanced explorer** offers a manual quota and banked reset check for the
  selected named Codex account. History imported from onWatch appears under
  **Unassigned onWatch history** when the source provides no verified account.
- In **Advanced explorer**, apply a date range and open **Local Codex rollout
  usage** to scan this device's active and archived Codex sessions. The scan
  reads rollout logs from `CODEX_HOME` (default `~/.codex`) on demand and counts
  matching token events once across duplicate copies. It shows the exact UTC
  window, host, scan time, and missing or partial log coverage. Input excludes
  cached input, and output includes reasoning tokens. The local report uses
  unknown account attribution and stays outside billing and quota rollups.
  Its API-equivalent estimate uses the pinned [GPT-5.3-Codex Standard rate](https://developers.openai.com/api/docs/models/gpt-5.3-codex)
  snapshot dated 2026-12-07. The snapshot prices eligible uncached input, cached
  input, and output separately. Local events with insufficient model or token
  data appear as unpriced. Provider subscription limits remain in Usage.
- Provider quota and reset details appear above the sidebar footer at startup.
  Five-hour and weekly limits appear left to right when the provider supplies
  both. Hover over or focus a provider row to see its limits and reset
  countdowns together.
  Click the **Usage** icon at the far right to hide or show the panel. Use the
  **Customize usage providers** button beside it to choose which providers appear.
  When quota is unavailable, the panel shows seven-day Flapstack run counts for
  other providers and points to the CLI for Antigravity.
- Exact usage/cost where providers return it; marked estimates from token counts
  and model pricing when exact billing data is absent.

Cursor harness:

- `cursor-agent` CLI adapter with stream-json parsing.
- Cursor login/status detection.
- Cursor permission mapping and honest limitation surfacing.
- Cursor chips and model selector wiring.

OpenRouter + NanoGPT OpenCode-backed harnesses:

- Flapstack-owned launcher, isolated configuration, authenticated HTTP/SSE
  bridge, and persistence around a pinned local OpenCode sidecar.
- Provider keys, model catalogs, chips, usage capture, and visible reasoning
  normalization.
- OpenCode owns the model/tool loop; Flapstack maps permission modes, shows the
  exact requested command/path patterns, records decisions, and controls the
  run lifecycle. Browser/MCP parity must be verified rather than inferred.

Smaller fixes (Stage 1 carryover plus backlog):

- Keep the resolved strict-TypeScript baseline enforced by `npm run check` and CI.
- Harden native-module setup (better-sqlite3 / node-pty) so Node and Electron
  ABI targets no longer need a manual rebuild toggle.
- Keep Codex/Claude permission previews and persisted run limitations aligned
  with the controls each harness actually enforces.
- Finish worktree UX gaps: custom path entry and honest unknown/needs-refresh
  status when the app cannot infer state.
- Finish scoped search navigation so a result opens the chat at the matched
  message, and remove hidden first-page-only result behavior.
- Finish attachment/artifact UX so task artifacts are visible and attachment
  trays can show more than the first few items.
- Finish run history UX so users can page or expand beyond the first few runs.
- Make cross-scope chat moves discoverable from menus, not only hidden
  drag/toggle paths.
- Keep repo docs in sync with shipped status and remaining carryover work.

### Stage 3: Safe Agent Control and Product Closeout

Execution lanes, dependencies, coordinator behavior, and review rounds are in
the [Stage 3 execution plan](docs/stage3-execution-plan.md).

- Clear and prove all TypeScript and Stage 3-blocking engineering debt before
  expanding the MCP surface; keep strict TypeScript and the full gate green.
- MCP tools for agents to inspect and control app objects.
- Structured operations for projects, tasks, chats, runs, files, and worktrees.
- With Flapstack MCP enabled, `create_chat` creates an idle chat. An empty
  request creates an untitled chat in the current chat's location. Pass
  `projectName` for a named project. A requested first message uses `launch_run`
  with the new chat ID and an explicitly selected harness on the chat. The
  caller's permissions still apply.
- Permission gates around agent-initiated app actions.
- Cross-harness thread spawning: Claude can create a Codex thread, Codex can
  create a Claude thread, and other supported harnesses can target each other
  through approved and audited create-thread and launch-run operations.
- Basic parent/initiator lineage for spawned threads; graph UI, budgets, depth
  limits, and swarm controls remain later work.
- User approval before agent-created automations become active.
- User-facing MCP exposure, approval, connection status, and audit controls.
- Default-on exposure for new supported chats with durable per-chat disablement,
  preserved upgrade choices, self-reference guards, worktree write safety,
  launch loop protection, and no background focus theft.
- Repair and verify Settings surfaces for honest visibility, shortcuts, voice,
  credentials, provider extensions, permission modes, copy, and search.
- Finish Parakeet-first dictation, Voice History, usage/daemon evidence, Cursor/
  OpenRouter/NanoGPT closeout, and reasoning-output parity migrated from Stage 2.
- End with one integrated automated, live-dev, packaged, cross-platform, and
  documentation gate on `codex/stage3-integration`.

### Stage 4: Knowledge, Workspaces, And Multi-Agent Operations

- Unified skills and hooks manager across supported harnesses.
- Project knowledge vaults for durable docs, decisions, context, and memory.
- Multi-agent orchestration with lineage, budgets, depth limits, and kill controls.
- Saved project/task workspaces combining chats, terminals, agents, worktrees,
  browser/editor/diff panes, tabs, and pop-outs.
- Automation and scheduler with approval, dry-run, budgets, history, and kill controls.
- Local models through the app-owned permission-gated agent loop.
- Advanced usage and limits across runs, chats, tasks, projects, accounts, and harnesses.
- Versioned import/export plus optional user-owned private sync.
- Linked Plan and Kanban views with approved task/chat creation.
- Agent Runtimes preserving native Codex/Claude behavior with Flapstack Native
  compatibility and per-harness/project/chat selection.
- Reusable Agent Profiles and Personalities for deterministic workflow roles
  and standalone named specialists without expanding their authority.

Its eleven historical feature boards contain 87 bounded tasks. Current plans,
dependencies, progress and the historical execution plan belong in Project Records.

Operating boundaries retained from the Stage 4 contract:

- Automations run while the app is open; agent-created schedules require approval.
- Local-model operation has no hidden cloud fallback. Raw usage facts remain
  distinct from cached rollups and unattributed provider totals.
- Export/import excludes secrets and must be staged, recoverable and explicit.
- Coordination engine, Agent Runtime, capability and presentation personality
  are separate; personality cannot widen authority, and active runs must not
  silently switch engines or runtimes.
- Saved operation workspaces do not remove the four-visible-chat limit.

Stage 4 core implementation and AI acceptance are complete. Project Memory,
Orchestration, Saved Workspaces, Automations, and Planning & Task Board remain
explicit opt-ins. Twelve optional capability rows and one packaged macOS
release row remain uncertified, so exposed Stage 4 behavior is not yet a
stable public-support claim.

### Stage 5: Native Windows Compatibility

- Pin and diagnose Node 22, Python 3.11, CMake, Rust/MSVC, Visual Studio 2022
  Build Tools (including x64/x86 Spectre-mitigated libraries), and Windows SDK
  prerequisites.
- Make install, check, build, download, native rebuild, Dev, verify, and package
  commands work from native PowerShell without WSL, Git Bash, or manual patches.
- Prove clean npm install plus better-sqlite3/node-pty Node and Electron ABI repair.
- Add Windows CI for install, check, build, native inspection, package, and smoke.
- Verify exact-checkout Dev startup, restart, stale-process cleanup, and crash recovery.
- Close Windows paths, Explorer/default-app opening, terminal, DPAPI, scheduled
  tasks, protocols/deep links, process ownership, and power/network lifecycle.
- Prove Claude and Codex download, authentication, run/resume, permissions,
  worktrees, tools, cancellation, restart, and packaged behavior.
- Prove microphone capture, local/cloud STT, system/offline TTS, model lifecycle,
  credential storage, and cleanup without POSIX shell fallbacks.
- Build and inspect native x64 Preview, NSIS, and portable artifacts; prove clean
  install, Stage 4 upgrade, repair, rollback, and both uninstall data choices.
- Add Authenticode-ready signing, hashes, manifests, dependency/license inventory,
  malware/secret gates, support docs, and one exact-SHA integrated release gate.

Stage 5 core implementation and AI acceptance are complete: all 50
implementation-gating task scopes and all 40 `T2-core` matrix rows passed.
Twenty-one optional capability rows and fourteen distributable-release rows
remain open. Its nine features contain 76 work records; see the
historical execution plan in Project Records,
[test matrix](docs/stage5-full-feature-test-matrix.md), and
[manual test](docs/stage5-windows-manual-test.md). Native setup and packaging
commands live in the [Windows development guide](docs/windows-development.md).

### Stage 6: Product Polish, Personalization, and Reach

- Product-wide UI/UX, navigation, Settings, accessibility, and recovery polish.
- Guided first-run tutorial, work-style questions, feature explanations, and
  reversible progressive UI visibility.
- One Agent Profile concept with reusable versioned Markdown personalities,
  universal new-chat/sub-agent selection, and honest effort/speed compatibility.
- [Phone chat and agent controls](docs/phone-chat.md) over a default-off private-network PWA bridge.
- A [native remote-computer client](docs/native-remote-computer.md) for scoped
  work viewing and agent clarification answers through the same private bridge.
- Visual context capture, redaction, artifacts, agent context, and standalone helper.
- Saved multi-pane Chat groups with up to four fully interactive panes,
  VS Code-style pointer-positioned split previews with generous edge targets,
  quarter-zone top navigation and per-pane tab moving/reordering,
  whole-pane tab-strip dragging, resizable mixed layouts,
  floating-window drag-out, and the same
  compositor extended into terminal-grid/swarm workspaces, with at most four
  visible Flapstack workbench windows total including main.
- Final Runtime/orchestration composition for schemas, control, activity, and recovery.
- Optional OpenAI/Anthropic organization usage APIs with exact provenance.
- Versioned performance budgets, scale/soak testing, and regression gates.
- Signed/notarized macOS plus public promotion of accepted Stage 5 Windows
  artifacts and natively verified Linux distribution.
- Obsidian-compatible project knowledge graph: six seed notes, custom Markdown
  nodes/folders, Wikilinks/backlinks, graph views, and same-folder Obsidian opening.
- One integrated exact-SHA Stage 6 release gate.

Stage 6 core implementation and AI acceptance are complete: all 60 `T2-core`
matrix rows passed. Ten optional capability rows and sixteen release-evidence
rows remain open. Its twelve historical feature boards contain 100 work records;
current planning and progress belong in Project Records. See the
[historical execution plan](docs/stage6-execution-plan.md) and
[test matrix](docs/stage6-full-feature-test-matrix.md).

Recent owner-requested local additions on `main` add reusable chat tags with
sidebar chips and tag-aware search, plus a read-only project repository overview
for all registered Git worktrees and local or remote branches. The Chat
workbench now distinguishes ordinary top-level Chat items from persistent
multi-pane groups. A split creates a group, each pane owns its own compact tab
bar, group-owned Chats disappear from the main tab strip, and selecting or
creating an ordinary Chat returns to a single-Chat view without discarding the
group. Sidebar, main-bar, and pane tabs can be dropped on a pane edge or center;
the middle half of a top item enters that Chat or group while the pointer remains
dragging, and its outer quarters reorder ordinary Chat items between Chats and
groups. Dragging a grouped Chat onto empty main-bar space moves it back to an
ordinary full-screen item; dropping on an outer quarter positions it beside the
chosen Chat or group. A pane-tab center drop moves the Chat into that pane and
activates it; edge drops split. Repeated drag events in the same target no longer
rerender Chat content, and entering top items uses a short hover delay to avoid
loading Chats merely crossed by the pointer. Groups can be renamed from their
context menu. Dragging outside creates a window, while rejected fifth-pane splits
show no false preview. Window transfers wait for the destination renderer before
committing. Layout and window movement are drag-driven rather than toolbar commands.
Preferences also control whether completed Flapstack Codex tasks remain visible
under their Codex project or are archived while idle. Hidden tasks are restored
automatically before the next message so Flapstack conversations remain resumable.

Stage 2 owns Flapstack's in-app STT/TTS. Handy covers standalone system-wide
dictation; no separate Flapstack voice platform is planned. While Local Whisper
is finishing, use **Cancel transcription** to stop processing and keep the
existing draft. Accepted cancellation saves no new transcript. If completion
already won, its transcript remains available in the draft and Voice History.
Cancelling a transcription does not remove a shared model download. Microphone
dictation defaults to local engines. To use cloud transcription, explicitly enable it in
Voice settings, configure an OpenAI API key, and select OpenAI Whisper. Local failure
never uploads audio automatically. Cloud requests send recordings to OpenAI; its
retention terms apply. Flapstack retains the resulting transcript in Voice History,
not the cloud recording. Disabling cloud transcription stops active requests and
returns selection to the local default; Cancel transcription also stops an owned
request. Failed requests are not retried automatically.

## Development

For the integrated Board, Setups, Fleet and Yap workspace, follow
[Records workspace setup](docs/records-workspace.md) before building.

Prerequisites:

- Node.js 22
- Python 3.11 recommended for native module rebuilds
- Xcode Command Line Tools on macOS
- On Linux: CMake and Rust/Cargo for bundled native speech binaries
- On Linux: kernel FUSE access for direct AppImage mounting; extract-and-run is
  available where FUSE mounts are unavailable
- On Linux: `secret-tool`, an unlocked Secret Service keyring, and a user systemd
  session for secure background usage tracking
- On Windows: CMake, Rust MSVC, Visual Studio 2022 Build Tools with Desktop C++
  and x64/x86 Spectre-mitigated libraries, plus the Windows 10/11 SDK

Install and run:

```bash
npm ci
npm run claude:download
npm run codex:download
npm run dev
```

Before live testing or reporting that a dev change is running, verify the exact
checkout and data profile. This command fails if a packaged build from this
checkout is running or the active renderer is not using `Flapstack Dev` data:

```bash
npm run dev:verify
```

Build:

```bash
npm run build
```

Package:

```bash
npm run package:preview:mac # local packaged testing: Flapstack Preview.app
npm run package:mac
npm run package:release:mac # unsigned beta DMGs for Apple Silicon and Intel
npm run package:smoke:mac
npm run package:preview:linux # unpacked Flapstack Preview test build
npm run package:preview:linux:artifacts # Flapstack Preview AppImage and deb
npm run package:inspect:preview:linux
npm run package:smoke:preview:linux
npm run package:audit:preview:linux
npm run package:release:linux # clean exact-source checkout only
npm run package:preview:linux:arm64 # run on a native arm64 Linux host
npm run package:release:linux:arm64 # run on a clean native arm64 Linux host
npm run package:preview:win # unpacked Flapstack Preview test build
npm run package:inspect:preview:win
npm run package:smoke:preview:win
npm run package:audit:preview:win
```

macOS development, packaged testing, and production use separate app names,
bundle IDs, protocols, output folders, and data profiles. Use `Flapstack Dev`
for live source work and `Flapstack Preview` for local packaged smoke tests.
`Flapstack` is reserved for production builds.

On Windows, launch
`release-preview\win-unpacked\Flapstack Preview.exe` and keep the whole
`win-unpacked` directory together. Replacing that directory with a newer
Preview build preserves chats and settings in `%APPDATA%\Flapstack Preview`.
Build from a clean committed checkout when the package must identify one exact
source SHA. See [Windows development and packaging](docs/windows-development.md)
for the full native setup and package checks.

Every package build command resolves one exact target set, uses it for both pinned
Claude/Codex/whisper.cpp preparation and electron-builder, validates a fresh
allowlisted staging tree, then replaces `resources/bin`. The macOS command builds
arm64 and x64; Windows builds x64; Linux exposes explicit x64 and arm64 commands.
Before electron-builder can rebuild shared native modules, packaging invalidates
the ABI marker. The next dev/test command probes real SQLite and PTY loads, repairs
the required Node/Electron ABI, verifies it, and only then writes a new marker.

See [docs/releasing-macos.md](docs/releasing-macos.md) for the unsigned DMG release
pipeline, Gatekeeper instructions, checksums, and public-release process.
See [docs/releasing-linux.md](docs/releasing-linux.md) for Linux support boundaries,
package installation, desktop integration, dependencies, and release checks.

## Useful Commands

```bash
npm run lint
npm run style:check
npm run test
npm run build
npm run check
npm run smoke:usage-daemon
npm run ts:check # also runs inside npm run check
```

`npm run check` runs the full Windows and CI verification sequence. See [Contributor checks](#contributor-checks) for Git hooks.

## Source Attribution

Flapstack contains modified code from the open-source 1Code project by the
21st.dev team.

The base project is Apache-2.0 licensed; see [LICENSE](LICENSE). References to
Flapstack identify this derivative project and do not imply endorsement by
21st.dev or the original 1Code authors.

Flapstack's offline Kokoro speech adapter was originally ported from Agent
Hotline's native Kokoro text-to-speech adapter.

## Contributor checks

Use Node 22 and npm 10. Run `npm run hooks:install` if your checkout does not
already use Git hooks that call the Flapstack checks.

- Pre-commit checks staged content for whitespace, comment policy, ESLint
  errors, formatting, and references to the contributor rule checks.
- Pre-push runs the full check on a clean checkout, including typed ESLint,
  formatting, TypeScript, unused locals, reachability, platform checks, tests, and
  the production build. The reachability check rejects unused files, exports, and
  dependencies. See [documented exceptions](scripts/reachability-exceptions.json)
  for tooling and generated-entry references Knip cannot follow. Remove a finding
  from [the unused-locals list](scripts/unused-locals.json) when you fix it.
  Commits entering `main` need `Reviewed-by` and `Review-thread` trailers from an
  independent review. Existing Git LFS hooks still run.

With Node 22, this focused contract check runs without installing dependencies,
starting a provider, or reading a private vault:

```sh
node scripts/check-usage-exit-matrix.mjs
```

It validates the usage-exit scenario matrix and rejects missing required rows.
Use `npm run check` for the broader repository checks after dependency setup.
