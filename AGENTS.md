# Flapstack contributor guidance

- Read the relevant [README](README.md), product contract and entry point. Preserve local-only behavior, user data, permissions, worktree state, source attribution and Apache-2.0 notices.
- Follow the [contributor checks](README.md#contributor-checks). Use the toolchain in [package.json](package.json) and install with `npm ci`. Use guarded development and build scripts. Download pinned providers only during setup.
- For UI work, inspect and verify the actual interaction, accessibility, responsive layout and reversal. Keep copy actionable. Focused fixes need no new guidance file or private dependency.
- Keep setup and user instructions in the README or docs. Distinguish projects, tasks, chats, runs, permissions, worktrees and profiles. Keep credentials, local databases, generated output and private plans out of Git.

## Enforced contributor rules

| Rule | Executable check |
| --- | --- |
| Keep narration out of source and give lint suppressions a reason and expiry. | `scripts/lint-new-comments.mjs` |
| Preserve hook order and handle asynchronous failures. | `eslint.config.mjs` |
| Keep main-process implementation imports out of the renderer. | `electron.vite.config.ts` |
| Remove unused locals, files, exports and dependencies. | `scripts/check-types.mjs`, `scripts/check-reachability.mjs` |
| Record owner acceptance for new permanent test declarations. | `scripts/check-test-policy.mjs` |
| Review each change independently before pushing to main. | `scripts/check-local-push.mjs` |
