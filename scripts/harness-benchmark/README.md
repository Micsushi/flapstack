# Harness benchmark

Edit [manifest.json](manifest.json) to select harnesses, exact model IDs, effort levels,
tasks, repeats, and warm-ups. Prompts, follow-up turns, expected JSON, and review rubrics
live in [tasks](tasks/). Keep the suite version stable for unchanged tasks. Save every
round's manifest, task definitions, harness versions, and results together.

The active v2 matrix uses Claude Code through CLIProxyAPI and retains the original
tasks, rubrics, model settings, and cache phases. Saved v1 runs retain their own
manifest and harness roster for historical comparisons.

The Claude Code adapter uses the prepared subscription gateway in the local
benchmark setup. Its production launcher verifies the installed builds and model
settings, starts a dedicated loopback gateway, and runs the selected cases with
one worker. The adapter records provider request usage separately from Claude's
conversation output. The pinned gateway can verify positive opening cache counts.
Its normalized zeros remain unknown.

## Run

From the repository root, preview the matrix without making model requests.

```powershell
python scripts/harness-benchmark/run.py
```

Run a small pilot into a new output directory.

```powershell
python scripts/harness-benchmark/run.py --harness codex-cli --setting luna-low --task extraction --output D:/AgentScratch/harness-pilot-01
```

Omitting filters plans the complete matrix. The runner records unsupported harness,
setting, and tool-policy combinations alongside completed and failed cases. Use repeated
filters to select multiple values. The manifest lists the adapters and supported
policies. Set `HARNESS_BENCH_SETUP` to the prepared harness installation directory
if it differs from the adapters' local default. Set `HARNESS_BENCH_CODEX` or
`HARNESS_BENCH_OPENCODE` to override native executable discovery. Authenticate each
harness before running it.

Use repeated `--case CASE_ID` filters for a targeted rerun in a new output
directory. Select IDs from the saved plan to preserve their order and labels.

## Vault context comparison

`manifest-vault.json` preserves the v1 prompts and adds a vault case dimension.
Use `--manifest scripts/harness-benchmark/manifest-vault.json` to preview its
2,040 scored cases and 1,020 planned warm-ups. Filter with `--vault off`,
`--vault fixture-on`, or `--vault connector-only`. Each eligible vault mode gets
its own case ID, isolated chat and warm-up sequence.

The same seven self-contained tasks run with vault context off and with a synthetic
startup instruction file. This includes the repository repair against the same
disposable fixture. The two vault lookup tasks use the original frozen vault files
in fixture-on mode. The read-only connector task has its own synthetic database
fixture and does not enter the vault comparison. No private vault is copied.

An adapter must opt into a vault mode and return matching `vault_evidence` before
the runner qualifies it. Codex CLI checks the synthetic marker in native input
history. Pi checks it in the assembled provider request. Both use isolated
configuration. Other harnesses' new lanes remain unqualified until their context path
is implemented and piloted. Match the harness, task, model, effort, phase, repeat,
launch conditions and cache evidence before calculating the vault effect.

## Results

The runner writes the ordered plan, frozen task and fixture copies, the driver snapshot it executes,
redacted adapter logs, per-case results, and `summary.json`. To continue an interrupted
run, add `--resume` to the original command. Resume validates and reuses the saved
manifest, task definitions, and driver snapshot, then skips committed case records.
Only one runner should use an output directory.

The default is one case at a time. Use `--jobs 3` to allow up to three
different harnesses to work concurrently. Each harness runs at most one case
at a time, including its warm-ups and scored chat. Concurrent runs log dispatch
order and label results with the configured concurrency. Compare latency
within one concurrency level.

Use one shared queue at `--jobs 1` for official latency trials. Keep each full
warm-up and its scored chat in the same queue entry. Independent setup, grading,
and report work can proceed when it does not materially load the benchmark host.
Record known local or cross-run overlaps with the affected case IDs before using
their timings in a comparison.

Use `--per-harness-jobs N` only for a run whose selected adapters have verified
independent profiles, workspaces and runtimes per invocation. The total limit
remains `--jobs`. Keep attempts with different scheduling controls separate in
comparisons.

Patched Cline runs use a private Windows home, empty MCP settings and a unique
loopback Hub endpoint. The adapter verifies the effective home before staging
credentials.

On Windows the runner launches trials on a private desktop without a console
window. It stops if it cannot create that desktop. Start background runs with
stdout and stderr redirected so progress and diagnostics are retained.

With `--stop-file PATH`, creating that file stops the runner after its current case.
`--quota-blocks PATH` accepts a JSON ledger keyed by harness ID and setting ID.
Each entry supplies a `reason` and `evidence` from the provider rejection. The runner
records these planned rows as quota-blocked and keeps their usage and score fields empty.

The runner checks reported model and effort on every turn. A cold case qualifies with
verified cache-off or zero provider-reported cached input for the whole first turn.
A case that starts with zero and hits during a tool follow-up is recorded separately. A warm
case runs the configured number of unscored warm-ups, each including all follow-ups in
its own chat. The runner waits `warmup_interval_seconds` before the scored chat, checks
distinct session IDs, and qualifies the result when the opening request reports a hit.
Cache activity later in a turn and on follow-ups remains visible in the turn's usage.
Warm-up costs stay separate from scored costs.

The warm-up gives the provider a chance to cache the input prefix. The scored chat generates
a fresh answer. Keep a reported zero separate from unknown cache status. A successful warm-up
can be followed by a miss, and a hit can reduce input cost while overall latency varies.

Use `--attempt-after-warmup-failure` when prompt-attempt coverage is required. The
runner still attempts the scored chat and retains any answer, while the case is
excluded from verified warm matches. Resume with the same flag.

Use the same timing field across a comparison. Turn wall time includes launching the
harness command. Native turn time is available only when the adapter provides it.
Dollar values apply the manifest's benchmark rates to usage. They are API-equivalent
estimates. Match the task and repeat IDs in `qualified_cases` before comparing totals.
Missing measurements remain empty. JSON tasks are graded automatically. Tasks with a
prose or code rubric are saved for review and omitted from automatic score averages.

## Add an adapter

Set the harness entry's `command` to an argument list and `tool_policies` to the policies
it implements. The runner replaces `{python}` with the current interpreter and resolves
relative paths against this directory. The command receives one JSON request on stdin,
with `name`, `setting`, `prompts`, `workspace`, `tool_policy`, `timeout_seconds`, and
`cache_disabled`. Set the manifest's `cache_off` flag only when the adapter can enforce it.

Verify startup context before staging credentials. On Windows, some Codex builds still
discover host skills with a disposable `CODEX_HOME`. Inspect the native skill catalog and
use a local provider probe where available to check that the assembled request omits host
skill metadata and contains only the intended fixture access. Save counts and scope proof
without copying host skill text or credentials into the evidence.

Check callable tools as well as the declared schema. Some Windows Codex builds allow
disk-wide reads under the native read-only policy. A local probe with an innocuous
file outside the fixture can verify that the runtime rejects broader reads.

Start a fresh chat per invocation and send every prompt in order in that chat. Return
one JSON object on stdout with the harness version, provider, session ID, and `turns`.
Each turn should include `answer`, `seconds`, effective `model` and `effort`, and available
usage fields `input_tokens`, `cached_input_tokens`, `cache_write_input_tokens`,
`output_tokens`, and `reasoning_output_tokens`. Input and output totals include their
respective cache and reasoning counts. Use per-turn deltas when a harness reports
chat-wide totals. Provide `first_request_cached_input_tokens` to distinguish cache
reuse before tools from reuse within a turn. Use null or omit fields when evidence is
unavailable. Return `cache_disabled_verified` only with evidence of a cache-off request.
Include native time as `native_seconds` when available. The runner snapshots original
fixture paths after successful local tool cases because it resets the workspace between
chats. Include test receipts in the turn evidence.
The connector task requires an isolated read-only Records fixture serving `BENCH-007`
with the title `Verify invoice replay` and the state `Open`.
