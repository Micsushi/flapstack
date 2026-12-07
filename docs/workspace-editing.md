# Workspace editing authority

The Workspace Editing beta is off by default. Its desktop API currently supports
UTF-8 text files in a connected chat worktree: read, compare-and-save,
save-as to a new path, same-directory rename, history and reversal. Connected
chat text viewers now support durable drafts, explicit Save, disk review,
reviewed draft discard and shared file undo/redo. Unbound viewers, image
previews and beta-disabled viewers remain read-only. Autosave is opt-in per editor; full conflict recovery
UI remains unfinished.
The compare-and-save authority subtask (S7-F4-T1) is accepted independently of
those unfinished editor surfaces.

Migration 0066 adds the draft API foundation: `openDraft`, `updateDraft` and
`releaseDraft`. Buffers are stored per chat and canonical file path, separately
from the file-write journal. Opening or updating a draft never writes the file.
Reopening an existing file preserves unsaved text and reports a changed disk
digest as a conflict. A mounted owner may persist its buffer after the file is
removed. If reopening the file fails, the text viewer offers saved-draft
recovery for that exact workspace and relative path. It displays the stored text
read-only and supports copying it, with manual selection when clipboard access
fails. Failed lookups can be retried without changing the file or draft.
Recovery also offers **Save As new file** with an explicit relative destination
in an existing worktree folder. It calls the scoped `workspaceEditing.saveAs`
authority; existing destinations are never overwritten and the original draft
is not removed. A successful creation joins shared undo/redo without changing
the draft. Missing-file recovery does not offer discard: it has no readable saved
version to replace the draft. The connected editor's reviewed discard is described
below.

Before dispatch, recovery stores the exact Save As UUID, path and text in the
desktop profile's local storage, keyed by project, chat, root, draft and request.
An uncertain reply locks the destination and retries those same bytes and UUID,
including after navigation or restart in the same profile. Reopened recovery
lists pending requests for explicit review; a new submission never adopts another
window's request. Concurrent windows retain separate request records. Only a
definite pre-write rejection or recorded failure clears the request. A post-write
error returns the recorded applied outcome when available; an ambiguous conflict
keeps the request. Expired and unresolved requests can be set aside with **Save a
separate copy**, which retains their exact bytes and IDs. Unreadable records stay
intact without blocking a separate copy. Storage failures block dispatch.
Clearing the desktop profile's local storage removes this retry metadata, not
the database-backed source draft. Clipboard/manual copy remains available when
current permissions deny file creation.

`listDrafts` exposes a bounded metadata-only recovery list; `readDraft` retrieves
one stored buffer. These read-only APIs work after source-file deletion or edit
permission revocation, without acquiring or releasing an editable lease. They
still require the original active project/chat and registered root identity.
Root replacement and archival remain explicit access failures; stored buffers
are not deleted. These APIs do not reconcile pending saves or modify disk.

Migration 0067 adds `saveDraft` and pending-save recovery metadata. Saving requires
the live lease, exact draft revision, operation UUID and current permission.
It uses the same audited compare-and-save journal as ordinary saves. Successful
saves advance the buffer's base digest without discarding its text. Repeating a
save UUID returns its recorded outcome without rewriting the file; repeating an
acknowledged buffer update likewise does not increment its revision again.

After interruption, reopening reconciles pending metadata against the journal
and disk, never replays a file write. External changes stay conflicts and retain
the buffer. If the journal outcome has expired, recovery does not guess whether
the save applied: pending metadata remains and another save is blocked until
explicit recovery is available. A saving lease cannot be released or replaced,
even if its window closes, until the in-flight operation finishes.

The main process derives window and renderer lifetime from trusted IPC context.
It permits one live editable lease per file, including case and hard-link aliases.
A duplicate open cannot take a live lease from another view. Explicit recovery
uses the current lease token. Closing or reloading the original renderer lets
the next open recover the saved buffer with a fresh token. Delayed updates and
releases from an older mount cannot affect the new lease. Draft revisions reject stale updates, and
permissions plus registered root identity are rechecked before persistence.
Leases are process-local and do not survive application restart; buffers do.
File identities use bigint device/inode values serialized as decimal strings;
Windows inode values above the safe-integer range must not merge distinct leases.
The shared rooted-file authority also keeps bigint identities through root,
parent, target, descriptor and rollback checks. Synthetic adjacent 64-bit identity
races exercise all supported file actions, independently of the host filesystem's
current inode allocation.
File-discovery scans and local-model directory reads use the same exact-ID rule.
Git-exclusion snapshots and lock cleanup retain bigint identities too, so a
rounded-equal replacement cannot be mistaken for an owned lock or snapshot.

Each buffer is limited to 2 MiB of strict UTF-8. Draft storage separately allows
at most 1,000 buffers and 64 MiB of text, with at most 64 live leases. Reaching a
limit fails visibly without expiring saved buffers. Releasing a lease does not
delete its buffer. These APIs and the editable Monaco panes remain behind the
off-by-default beta.

## Text pane behavior

Typing persists the buffer separately from disk. Save (or Ctrl/Cmd+S) flushes
pending text before requesting a conflict-checked file write. Acknowledgements
never replace newer typing. Interrupted requests retry the same revision and
operation UUID. A failed buffer update prevents the pane's Close action; an
unacknowledged buffer also requests the browser's unload confirmation.
Known autosave-policy and stale-revision rejections have a distinct backend
result. A retry can acknowledge an already-recorded autosave after the policy
changes to ask-before-edits, without writing again. If no write occurred, it
clears the rejected request and persists newer text only when the stored buffer
has not diverged. Unknown failures keep their retry identity.

Autosave is off when an editor opens. Where the main process permits automatic
edits, opting in arms a 750ms quiet-period debounce only after subsequent typing.
It never writes an existing/recovered buffer merely because the editor opens,
the setting is enabled or its setting change is undone/redone. The setting is
shared by matching panes and participates in shared undo/redo. Turning it off
or releasing the last view cancels pending timers and queued automatic writes;
an already in-flight save finishes. Reopening a released editor starts with
autosave off. Explicit Save cancels its pending automatic timer.

Ask-before-edits reports autosave unavailable. Every automatic write still checks
current main-process permissions and disk content, regardless of the capability
reported when opening. Conflicts and failed/uncertain requests stop automatic
writes; no background retry loop resolves them. The buffer stays available for
explicit retry/review. Autosave uses the same journal and file undo as Save.

Panes for the same chat/root/path share one renderer session with one editable
view. Other views display the draft read-only. After the editable view closes,
an existing read-only view can choose **Edit here**. This transfer turns off
autosave. Leaving the last view releases the lease after persistence. Reopening
restores the durable buffer. Failed persistence retains the in-memory session for retry. File,
chat and editable/read-only transitions use separate Monaco models so preview
replacement cannot fire an old draft callback. Local editor undo history does
not survive those model transitions; durable text does.

Watcher events refresh disk evidence without replacing text. Changed or missing
disk content disables Save and offers a comparison between the saved file and the
draft. The review keeps the selected disk snapshot visible if the disk changes
again. **Review latest saved file** refreshes the snapshot before either
resolution becomes available. **Replace reviewed version** saves the draft
against the selected digest. Another external change rejects that replacement.
The reviewed digest is bound into the
operation's retry identity and pending recovery metadata; autosave cannot use it.
The journal retains the reviewed version for undo. Child-process interruption
tests cover this path both before journal completion and after commit, including
later external edits; reopening never replays the replacement.

The editor shows Git state for the selected worktree file, including when it has
both staged and unstaged changes. The label comes from a scoped read-only Git
query. Draft typing alone does not change Git state, and staging in a terminal
updates the label even when the file bytes stay the same.

## Markdown source and preview

Markdown files opened in a connected editable worktree use the same draft,
Save and conflict review as other text files. **Source** and **Preview** share
the draft. Switching modes preserves the source. Preview can toggle a supported
task marker, change an eligible heading level, **Edit title** for a plain
heading, **Edit plain cells** in an eligible table, or **Align all table
columns**. These controls change only the relevant source text and support
Undo/Redo while the editor owns the draft. Source handles complete Markdown,
including code fences, math, Mermaid and unrecognized syntax.

In Preview, choose **Link file**, pick an eligible plain paragraph, and
select an existing file in the worktree. The relative link becomes a draft
edit with the same Save, conflict review and Undo/Redo.

Preview does not follow links, fetch images or run HTML or diagram code. Image
descriptions appear in place of image loads. Larger documents can be opened in
Source when preview is unavailable. Open a plain table cell to paste or drop
replacement text, then choose **Apply**. Source supports normal text-editor paste
and drop. The Markdown preview does not import attachments.

**Reacquire editor** requests a fresh lease after an editor error. It preserves
local typing, keeps uncertain update/save revisions and UUIDs, and changes only
their lease token. The backend still rejects a competing live window. If another
writer changed the stored buffer incompatibly, recovery preserves both versions
and leaves local text available to copy instead of overwriting either buffer.
Recovery checks the expected lease and stored text under the root lock before
replacing any lease, including another pane's lease in the same window.
Reacquisition disables autosave and resumes pending persistence only after these
checks. Failed initial opens also offer Retry editor in the missing-file view.

An errored editor offers **Save local text as a separate file**. After that
explicit copy succeeds, Close verifies the copy still contains the current local
text before allowing a failed-persistence pane to close. Later typing, undoing
the copy, or changed/unreadable copied bytes blocks that exit. The retained
in-memory session and unload protection are not discarded by copying.
Closing after a verified copy releases the editable lease without dropping the
retained buffer. If that lease is still saving, release waits until the operation
finishes; another editor cannot acquire it mid-write.

**Discard draft** is available in the connected editor's **Saved file** review
when a readable saved version differs from the draft or there is a conflict.
It replaces the durable buffer with that reviewed version without writing the
file. It checks the current lease, draft revision and reviewed disk digest;
changed disk content or pending/uncertain operations block the replacement.
App Undo/Redo can reverse the discard without changing disk, while preserving
later edits and rejecting stale reversals. Discard cancels pending autosave.

The surface does not yet offer general conflict rebase/merge or general Save As
for a healthy editor. Reviewed discard reloads the saved text, but does not merge
it with local edits. Save As recovery is available when reopening a source
file fails or an active editor reports an error. Shared file undo/redo
uses the audited reversal API and refreshes disk evidence; it never discards a draft.
Repeated Save As acknowledgements add one history entry per window. The backend
rejects a second reversal of an already reversed operation, including after its
redo, so another window's stale undo cannot remove the restored file.

Renderer verification covers delayed/lost acknowledgements, coalesced typing,
shared pane lifetimes, unload protection, retry-safe undo/redo and Monaco's stale
read-only callback transition. An explicitly headless local browser fixture
exercised actual Monaco typing, Save, external-write conflicts, pane reopening,
beta toggles and NUL rejection at desktop and 390px widths. Its IPC/disk seam is
simulated, not evidence of full Electron IPC or native-device integration. Rapid
model disposal emitted one Monaco cancellation diagnostic; draft assertions passed.
The subsequent reviewed-replacement fixture passed with one recorded write and
no browser errors. Invalid-input rejection also restores the exact visible buffer
when Monaco undo groups earlier valid typing with the rejected input.
Fake-clock tests cover debounce, new-typing-only activation, disable/close fences,
shared ownership and failure suppression. The actual headless Monaco fixture
also verified no write on opt-in, one write after typing, cancellation on close,
reopening with the retained text and autosave off, and visible controls at 390px.

Each save requires a project/chat scope, relative path, exact SHA-256 of the
opened bytes and a fresh operation UUID. The main process checks ownership,
archival, registered root identity and chat permissions before writing and again
at commit. Read-only and denied custom policies reject edits; ask-before-edits
requires an explicit Save and rejects autosave. Ordinary automatic-edit and
full-access modes remain confined to the registered worktree for this API.

Text is limited to 2 MiB, preserving BOMs, Unicode and line endings. Binary bytes,
invalid UTF-8, lossy Unicode drafts, traversal and symlink escapes are rejected.
A stale or missing target returns a conflict without replacing the draft or
disk contents. Main-process editor saves are serialized by canonical root;
external changes also pass the portable rooted writer's content checks. These
checks are not an OS sandbox against continuous namespace races.

Migration 0063 stores a prepared record before touching disk. Atomic replacement
and the existing redacted audit transaction complete the save. An audit failure
attempts safe file rollback. A retry after interruption reconciles prepared
metadata against disk without writing historical bytes.
Changed, missing or unreadable recovery targets remain explicit conflicts rather
than being reported as a verified failed write. Such records do not block other
files in the same worktree.

A repeated UUID returns
its recorded outcome rather than running the write again; changing its request
is rejected. Undo creates an inverse save, and reversing that save supplies redo.
Both still require the exact current bytes and a valid root and permission scope.
An undo retry resolves its own operation before consulting retained source text,
including interrupted inverses whose source snapshot has since expired. Duplicate
requests share the root lock through recovery and finalization.

Save-as requires a missing destination in an existing directory. It never
overwrites an existing target or creates parent directories. Migration 0064
distinguishes file creation/removal from an empty file and preserves permission
bits for redo. Undo of creation removes only matching text; redo requires the
path to remain missing. Failed removal finalization attempts restoration only
into that still-missing path. External recreations and root changes are preserved.
This inverse API is not a general-purpose delete endpoint. Filesystem ACLs and
extended metadata are not journaled; new files use private permission bits.

Migration 0065 records both rename paths. Text renames exclusively create a
same-inode destination link before unlinking the verified source, so a concurrent
destination cannot be overwritten. Both names can briefly exist. An interruption
in that interval leaves an explicit conflict and preserves both names; recovery
does not guess which to remove. Finalized renames reverse only while source and
destination checks still hold. Filesystems without hard-link support fail without
an overwriting fallback. Case-only renames verify exact directory-entry spelling
before using a native rename of the single aliased entry. Exact-name scans are
bounded at 10,000 entries and fail visibly above that limit. Recovery distinguishes
the old and new spelling even on case-insensitive filesystems. Generic file-tree
directory renames are outside this beta authority.
Ordinary file-tree regular-file renames share the exclusive-link helper;
symlink and directory moves retain their existing platform implementation and
are not covered by the new no-overwrite guarantee.

History reserves at most 1,000 retained snapshots and 64 MiB of before/after text
per profile. Reserving a new operation expires oldest finalized snapshots as
needed, even if that new operation later fails. Prepared recovery records are
never expired automatically. Expired records retain identities, hashes and an
explicit expired state for retry safety, but no source text, and cannot be undone.
Metadata and audit retention are separate from this snapshot-byte limit. The latest reversal
can reserve space by expiring older snapshots rather than failing solely because
ordinary history is full.

HTML files open as source with an optional inert preview of headings, lists,
tables, and text. Both views share the same draft and writer lease. Notebook
previews show bounded cell source as read-only text. Choose **Source** to open
the notebook file in the existing editor. Raster previews verify
PNG, JPEG, GIF, and WebP signatures and decode budgets before display.
PDFs open as rendered pages in a dedicated worker, up to 10 MiB and 100 pages.
The preview renders page images and leaves document links and actions inactive.
An unavailable preview shows its reason and offers the existing file actions.

Focused coverage is in `tests/workspace-editing.test.ts` and
`tests/beta-feature-gates.test.ts`. Database-close tests model interrupted writes;
an isolated Node child also exits after the file commit and before journal
completion, then the reopened service recovers the prepared operation. The
save/create/remove and rename fixtures, including interrupted link/unlink and
case-only rename, passed on Windows, Linux and macOS at `f3382bdf`. The broad
automated gates passed on all three systems. Isolated hidden Electron startup,
long-chat, search and four-pane probes also passed on Windows and macOS using
that exact candidate. Their temporary profiles and renderer processes were
removed, shared configuration fingerprints stayed unchanged, and Node ABI 127
was restored after Electron ABI 140 verification. These probes do not constitute
an Electron app-crash or interactive editor walkthrough. S7-F4 acceptance remains
open; Linux Electron startup remains blocked by the unconfigured sandbox helper.

The follow-up viewer portability checkpoint `a25a4f9e` passed broad gates on all
three platforms. Its image-viewer interaction fixture recorded unchanged Windows
drive/UNC targets and correctly joined relative targets without launching an
external editor. At narrow width, the editor action retains its accessible name.
Windows basenames and special-file language detection share the portable path
classification; literal POSIX backslashes remain filename characters. The macOS
native-watcher integration test has shown intermittent one-second event failures;
diagnostic timestamps/raw events are retained on future failures. Two subsequent
broad runs passed, but the intermittent cause is not claimed repaired.

Save/recovery checkpoint `0c2f4697` passed Windows and Linux broad gates, including
4,158 Windows main tests plus 11 platform tests and 4,166 Linux tests. Both
production builds passed. Mac SSH became unreachable before that checkpoint's
verification could start; its last complete broad/native evidence remains at
`6084d5e7`. No current interactive editor walkthrough is claimed.
