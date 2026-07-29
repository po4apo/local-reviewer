# Changelog

All notable changes to this project will be documented in this file.

Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). This project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

---

## [0.3.0] - 2026-07-29

### Added

- **Sidebar file tree** — activity bar icon `$(comment-discussion)`, shows changed files with M/A/D/R status badges and unresolved comment counts
- **Viewed state** — mark files as reviewed; navigation skips already-viewed files
- **Resolve comments** — `$(pass)` icon collapses and marks a comment resolved
- **Agent review prompts** — 3 new commands: `Copy Review Prompt`, `Copy Follow-up Prompt`, `Copy Full Context Prompt`
- **`Quick Agent Review`** — one command: opens diff + copies full context prompt
- **`tmp/review-guidelines.md`** — auto-included in Full Context Prompt if present
- **Agent-initiated comments** — watcher on `tmp/agent-comments/*.json`; appear live
- **Notification batching** — agent replies grouped into a single toast (800ms debounce)
- **Timestamps in output** — comment and reply times shown in MD export
- **Status bar** — shows `N comments · M/T files reviewed`
- **Empty state** — sidebar shows clickable Start Review / Quick Agent Review links
- **`setContext local-reviewer:reviewActive`** — commands hidden from palette when no review active
- **Vim-style keybindings** — `alt+j` next thread, `alt+k` prev thread, `alt+l` next file, `alt+h` prev file
- **Previous Changed File** command
- **Pre-created agent directories** — `tmp/agent-comments/` and `tmp/agent-replies/` created on prompt copy
- **Absolute paths in agent prompt** — agent gets full workspace path

### Changed

- `openDiffEditors` opens only the first file; sidebar handles navigation (no more flashing)
- Agent review prompt stripped of full diff — sends file list + `local-review.json` path instead (saves ~90% tokens)
- Prompt explains reply mechanism: `agent-replies/` files are consumed and merged into `local-review.json`
- `getGitService`: waits for `vscode.git` to reach `initialized` state (fixes Kiro / slow-start environments)
- `activate()`: git init runs async, doesn't block extension activation
- Comment picker fix — `commentingRangeProvider` scoped to review files only (no more "which extension?" prompt)

### Fixed

- `getChangedFiles` for staged/uncommitted scopes — was casting diff string as `Change[]`
- `_buildRawDiff` now includes `diff --git` headers so `parseFileStatuses` detects A/D/R
- `processCommentFile` uses `sealThread()` not `attachCommentThreads()` — no full re-render
- `unresolveComment` and `saveEditedComment` use `updateThread()` not `attachCommentThreads()`
- `closeDiffEditors` matches full path not suffix — prevents false tab closes
- `runTests.ts` handles VS Code 1.131+ macOS binary rename (`Electron` → `Code`)
- Activity bar icon now visible — removed `when: workspaceHasGit` that was hiding the container
- `Show Changed Files` command works — uses `createTreeView` with `getParent()` for `reveal()`
- `vscode.git` not found in Kiro — waits for git API state change instead of timing out

---

## [0.2.0] - 2026-07-28

### Added

- Per-file agent reply system (`tmp/agent-replies/<commentId>.json`)
- File watcher processes agent replies instantly — no reload needed
- Reply threading: you and the agent can converse inline in comment threads
- `canReply: true` on sealed threads — reply box visible after first comment
- Startup scan processes reply files created while VS Code was offline
- Output prompt includes `commentId` and agent reply instructions
- Output includes existing reply history for multi-round context

### Changed

- Replaced single `agent-inbox.json` with per-file approach (no race condition)
- `loadSession` normalizes old sessions (adds `replies: []` to comments missing it)
- Defensive `?? []` everywhere replies are iterated

---

## [0.1.0] - 2026-07-27

### Added

- **Start Review** command with scope picker (all changes / staged / uncommitted / commit / base branch)
- **New Review** command to discard and start fresh
- **Submit Review** copies structured MD prompt to clipboard (agent-ready format)
- **Export Review** saves `.md` file to `tmp/`
- **Next Changed File** (`alt+]`) cycles through diff editors
- **Copy Comment** from comment thread context menu
- **Edit / Delete** comment from inline thread
- Inline comment threads via VS Code CommentController (works on changed and unchanged lines)
- Comment persistence to `tmp/local-review.json` with auto-restore on startup
- Git integration via VS Code built-in git extension API (no `child_process`)
- `TextDocumentContentProvider` for serving old-side file content in diff editors
- Status bar showing comment count
- Diff snippet extraction for output context
- Progress notification while opening diff editors
- `.gitignore` auto-update (adds `tmp/` on first activation)
- 92 passing tests via `@vscode/test-electron` + Mocha

---

## Versioning

- **Patch** (`0.1.1`): bug fixes, defensive code, test improvements
- **Minor** (`0.2.0`): new user-facing features (commands, output formats, UI)
- **Major** (`1.0.0`): breaking changes to session format, output format, or commands
