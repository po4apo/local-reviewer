# Local Reviewer

VS Code extension for local code review with inline comments. Review git diffs, leave comments, hand them off to an AI agent — all without pushing to GitHub.

---

## Install

```bash
npm run package
code --install-extension local-reviewer-<version>.vsix   # VS Code
kiro --install-extension local-reviewer-<version>.vsix   # Kiro
```

Reload: `Cmd+Shift+P` → **Developer: Reload Window**

---

## Scenarios

### 1. You review AI-generated code

The agent implemented a feature. You review its changes and give feedback.

```
Start Review
  → A dropdown appears — pick what to diff:
      "All changes"       everything vs main/master
      "Staged changes"    only git add-ed files
      "Uncommitted"       working tree vs HEAD
      "Pick a commit"     one specific commit
      "Pick a base branch" diff vs another branch
  → Diff editors open, one per changed file
Click any line → type comment → Save Comment
Submit Review → paste prompt into agent chat → agent applies feedback
```

### 2. AI agent reviews your code

You wrote code. You want the agent to review it.

```
Start Review → pick "All changes" (or staged/committed)
Copy Review Prompt (or Copy Full Context Prompt with guidelines)
Paste into agent → agent writes comments to tmp/agent-comments/
Comments appear instantly in your diff editors
Reply to any you disagree with
```

### 3. Multi-round conversation

You and the agent go back and forth on specific code.

```
You comment → Submit → agent replies → reply appears in thread
You reply → Copy Follow-up Prompt → paste → agent continues
Repeat until resolved
```

### 4. Resume after restart

Close VS Code, come back later. Extension auto-restores your session — all comments, all threads. Continue where you left off.

### 5. Start fresh

```
New Review → confirm discard → pick new diff → clean slate
```

---

## Commands

| Command                         | What it does                                                             |
| ------------------------------- | ------------------------------------------------------------------------ |
| **Start Review**                | Pick diff scope, open diff editors                                       |
| **New Review**                  | Discard everything, start over                                           |
| **Submit Review**               | Copy feedback prompt to clipboard (for the agent to apply your comments) |
| **Export Review**               | Save review as `tmp/review-<timestamp>.md`                               |
| **Copy Comment**                | Copy one comment block from thread icon                                  |
| **Next Changed File** (`alt+]`) | Cycle through diff editors                                               |
| **Copy Review Prompt**          | Prompt teaching agent how to review your diff                            |
| **Copy Follow-up Prompt**       | Short instruction for next conversation round                            |
| **Copy Full Context Prompt**    | Review guidelines + mechanics + diff                                     |

---

## Review Guidelines

Create `tmp/review-guidelines.md` to set your review style:

```markdown
- Be strict about error handling — no silent catches
- Prefer explicit types over any
- Flag missing test coverage
- No console.log in production code
```

Included automatically with **Copy Full Context Prompt**.

---

## File Layout

```
tmp/
  local-review.json            ← review session (auto-saved, auto-restored)
  review-guidelines.md         ← your review preferences (you create this)
  review-<timestamp>.md        ← exported reviews
  agent-comments/              ← agent writes new comments here
  agent-replies/               ← agent writes replies here
```

---

## How It Works

```
You                          Extension                        Agent
 │                              │                               │
 ├─ comment on line 42 ────────┤                               │
 │                              ├─ saves to local-review.json   │
 ├─ Submit Review ─────────────┤                               │
 │                              ├─ copies prompt to clipboard   │
 ├─ paste to agent ────────────┼──────────────────────────────►│
 │                              │                               ├─ applies feedback
 │                              │                               ├─ writes agent-replies/
 │  reply appears in thread ◄──┤── file watcher fires ◄────────┤
 │                              │                               │
 ├─ reply in thread ───────────┤                               │
 ├─ Copy Follow-up Prompt ─────┤                               │
 ├─ paste ─────────────────────┼──────────────────────────────►│
 │                              │                               ├─ re-reads, continues
```

---

## Development

```bash
npm run compile     # type-check
npm run watch       # compile on save (for F5 dev)
npm test            # 122 tests via @vscode/test-electron
F5                  # launch Extension Development Host
```

See [AGENTS.md](./AGENTS.md) for the full dev/release process.

---

## Roadmap

See [docs/ROADMAP.md](./docs/ROADMAP.md) for improvement ideas and future directions.
