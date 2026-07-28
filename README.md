# Local Reviewer

VS Code extension for local code review with inline comments. Review git diffs, leave comments, then hand them off to an AI agent — all without pushing to GitHub.

## Install

```bash
npm run package
code --install-extension local-reviewer-<version>.vsix   # VS Code
kiro --install-extension local-reviewer-<version>.vsix   # Kiro
```

Then reload: `Cmd+Shift+P` → **Developer: Reload Window**

---

## Scenarios

### Scenario 1: You review AI-generated code

You asked an AI agent to implement a feature. It's done. Now you want to review the changes and give feedback.

**Steps:**

1. `Cmd+Shift+P` → **Local Reviewer: Start Review**
2. Pick scope → "All changes" (shows everything the agent changed vs main)
3. Diff editors open for each changed file
4. Click any line → type your comment → click **Save Comment**
5. Repeat for all issues you find
6. `Cmd+Shift+P` → **Local Reviewer: Submit Review**
7. Type overall notes (optional) → prompt is copied to clipboard
8. Paste into your AI agent chat → agent applies your feedback

---

### Scenario 2: AI agent reviews YOUR code

You wrote code and want the AI agent to review it for you.

**Steps:**

1. `Cmd+Shift+P` → **Local Reviewer: Start Review**
2. Pick scope → your changes
3. `Cmd+Shift+P` → **Local Reviewer: Copy Review Prompt** (or **Copy Full Context Prompt** if you have `tmp/review-guidelines.md`)
4. Paste into your AI agent chat
5. Agent reads the diff, writes comment files to `tmp/agent-comments/`
6. Comments appear **instantly** in your diff editors — no reload
7. Read the agent's comments inline, reply to any you disagree with
8. If you want the agent to continue: **Copy Follow-up Prompt** → paste

---

### Scenario 3: Back-and-forth conversation

You and the agent go multiple rounds on a piece of code.

**Steps:**

1. You comment on a line: "this needs error handling"
2. Submit Review → paste to agent
3. Agent fixes it and replies (writes `tmp/agent-replies/<commentId>.json`)
4. You see the reply appear in the thread: "@Agent: Done. Added try/catch."
5. You reply in the same thread: "also handle timeouts"
6. `Cmd+Shift+P` → **Local Reviewer: Copy Follow-up Prompt** → paste
7. Agent re-reads `tmp/local-review.json`, sees your new reply, acts on it
8. Repeat until satisfied

---

### Scenario 4: Resume a review after restarting VS Code

You were mid-review with 5 comments, closed VS Code, came back later.

**Steps:**

1. Open the workspace → extension auto-restores your 5 comments
2. Diff editors re-open, all comment threads re-appear
3. Continue where you left off — no data lost

---

### Scenario 5: Start over with a new review

You finished a review and want to start fresh on a different branch or scope.

**Steps:**

1. `Cmd+Shift+P` → **Local Reviewer: New Review**
2. Confirm discard → old comments cleared, diff editors closed
3. Pick new scope → fresh review starts

---

## Command Reference

| Command                         | What it does                                         |
| ------------------------------- | ---------------------------------------------------- |
| **Start Review**                | Pick diff scope, open diff editors, start commenting |
| **New Review**                  | Discard current review, start fresh                  |
| **Submit Review**               | Copy structured feedback prompt to clipboard         |
| **Export Review**               | Save review as `tmp/review-<timestamp>.md`           |
| **Copy Comment**                | Copy a single comment (from thread icon)             |
| **Next Changed File** (`alt+]`) | Cycle through diff editors                           |
| **Copy Review Prompt**          | Copy prompt that teaches agent to review your diff   |
| **Copy Follow-up Prompt**       | Copy short instruction for next conversation round   |
| **Copy Full Context Prompt**    | Review guidelines + mechanics + diff in one prompt   |

---

## Review Guidelines (optional)

Create `tmp/review-guidelines.md` in your workspace:

```markdown
- Be strict about error handling — no silent catches
- Prefer explicit TypeScript types over `any`
- Flag missing test coverage for new functions
- No console.log in production code
- Check for proper input validation on API endpoints
```

This file is automatically included when you use **Copy Full Context Prompt**. Customize it per project.

---

## File Layout

```
tmp/
  local-review.json            ← your review session (auto-saved)
  review-guidelines.md         ← your review style preferences (you create this)
  review-<timestamp>.md        ← exported reviews
  agent-comments/              ← agent writes new comments here
    <name>.json
  agent-replies/               ← agent writes replies here
    <commentId>.json
```

---

## How Agent Communication Works

```
You                          Extension                        Agent
 │                              │                               │
 ├─ comment on line 42 ────────┤                               │
 │                              ├─ saves to local-review.json   │
 ├─ Submit Review ─────────────┤                               │
 │                              ├─ copies prompt to clipboard   │
 ├─ paste to agent ────────────┼───────────────────────────────►│
 │                              │                               ├─ applies feedback
 │                              │                               ├─ writes agent-replies/abc.json
 │                              ├─ file watcher fires ◄─────────┤
 │  reply appears in thread ◄──┤                               │
 │                              │                               │
 ├─ reply "also fix X" ────────┤                               │
 ├─ Copy Follow-up Prompt ─────┤                               │
 ├─ paste to agent ────────────┼───────────────────────────────►│
 │                              │                               ├─ re-reads local-review.json
 │                              │                               ├─ continues...
```

---

## What Can Be Improved

Based on the workflows above, here's what would make this better:

### Friction in the current flow

1. **Copy + paste is manual** — you still have to paste the prompt into the agent. An MCP tool integration would let the agent read the review file directly and write replies without you copying anything. Zero-paste workflow.

2. **No notification when agent is done** — after the agent writes replies, you get a toast notification per comment. For 20 replies, that's 20 toasts. Should batch: "Agent replied to 12 comments."

3. **Diff editors re-open on every Start Review** — if you already have them open and just want to add a comment, the re-opening is disruptive. Should detect already-open diffs and skip.

4. **No way to mark a comment as "resolved"** — after the agent fixes something, the thread stays. Should have a "Resolve" action that collapses/hides the thread (like GitHub PR).

5. **Agent reply format requires exact JSON** — if the agent gets the format slightly wrong (trailing comma, missing field), the file is silently ignored. Should surface parse errors visibly.

### Missing features for power users

6. **No diff in the follow-up prompt** — round 2 just says "re-read the file." If the agent applied fixes, the diff changed. The follow-up could include the NEW diff so the agent sees its own changes.

7. **No way to scope the agent's review to specific files** — "review only `src/api.ts` and `src/models.ts`" would be useful for large PRs where you only want the agent to look at certain files.

8. **No comment priority/severity** — "this is a blocker" vs "nit: rename this" would help the agent prioritize.

9. **Review guidelines per branch or per diff** — global `review-guidelines.md` is project-level. Sometimes you want different guidelines for "review this migration carefully" vs normal code.

10. **No integration with git hooks** — auto-triggering a review on commit or pre-push would enable fully autonomous review loops.

### Potential future directions

11. **MCP server** — expose `getReviewComments()`, `addComment()`, `reply()` as MCP tools. The agent calls them directly — no file watcher needed, no copy-paste, fully native.

12. **Multi-session support** — one review per branch, auto-switch when you change branches.

13. **Comment templates** — pre-written snippets like "needs error handling" or "add tests for this" that you can insert with a keystroke.

14. **Review history** — archive completed reviews. See past feedback for the same file across different sessions.

15. **Collaborative reviews** — multiple agents review the same diff (e.g. one for security, one for performance). Each writes to its own comment namespace.
