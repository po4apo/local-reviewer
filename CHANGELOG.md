# Changelog

All notable changes to this project will be documented in this file.

Format based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/). This project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
