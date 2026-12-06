# Flapstack contributor guidance

- Read the relevant [README](README.md), product contract and entry point. Preserve local-only behavior, user data, permissions, worktree state, source attribution and Apache-2.0 notices.
- Use [verify-flapstack](.agents/skills/verify-flapstack/SKILL.md) for Git checks and scoped verification. Use the toolchain in [package.json](package.json) and install with `npm ci`. Use guarded development and build scripts. Download pinned providers only during setup.
- For UI work, inspect and verify the actual interaction, accessibility, responsive layout and reversal. Keep copy actionable. Focused fixes need no new guidance file or private dependency.
- Keep setup and user instructions in the README or docs. Distinguish projects, tasks, chats, runs, permissions, worktrees and profiles. Keep credentials, local databases, generated output and private plans out of Git.
