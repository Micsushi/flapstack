# Composer paste

Right-click Paste is an explicit text-paste action. In the desktop app it uses
the existing preload clipboard bridge; browser-only surfaces use the browser
clipboard API. Failure is visible instead of silently ignored.

The menu dispatches the same paste event as the keyboard path. Existing undo
snapshots, plain-text insertion, large-text attachment handling, and inline size
limits therefore apply to both. A saved selection is restored only when both
ends still belong to the composer. Removed or disabled editors reject late
clipboard results. Clipboard contents are never logged.
Failed attachment writes explicitly report that no text was added and leave the
clipboard unchanged for another attempt.
Undo skips a debounced snapshot matching the current content, so the first
shortcut restores the previous content. Undo/redo also cancels pending snapshots.

The menu remains text-only; image clipboard handling uses the existing keyboard
paste path. Tests use synthetic clipboard data, including the real composer in
an isolated Chromium fixture, and do not read or modify the user's clipboard.

## Chat files

Open **Chat files** from the chat header to find saved copies and attachments
from sent messages. The composer shows attachments for the current draft.
Removing one from the draft leaves any saved copy in **Chat files**. Select a
file to preview a saved image or text, even in a chat without a worktree. If
only the sent message's filename is available, the sidebar still lists it.
Shared task artifacts can open in the worktree viewer when their path belongs
to the current worktree.

Open a file's actions to permanently delete its saved copy. The confirmation
also identifies any shared task entry this removes. Sent-message copies, draft
copies, and files written to a worktree are kept. If deletion fails, the
confirmation stays open with the error so you can retry.
