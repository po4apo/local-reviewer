# Roadmap & Improvement Ideas

Based on the current workflows, here's what would make Local Reviewer better.

## Friction in the current flow

1. **Copy + paste is manual** — you still have to paste the prompt into the agent. An MCP tool integration would let the agent read the review file directly and write replies without you copying anything. Zero-paste workflow.

2. **No notification batching** — after the agent writes replies, you get a toast per comment. For 20 replies, that's 20 toasts. Should batch: "Agent replied to 12 comments."

3. **Diff editors re-open on every Start Review** — if you already have them open and just want to add a comment, the re-opening is disruptive. Should detect already-open diffs and skip.

4. **No way to mark a comment as "resolved"** — after the agent fixes something, the thread stays. Should have a "Resolve" action that collapses/hides the thread (like GitHub PR).

5. **Agent reply format requires exact JSON** — if the agent gets the format slightly wrong (trailing comma, missing field), the file is silently ignored. Should surface parse errors visibly.

## Missing features for power users

6. **No diff in the follow-up prompt** — round 2 just says "re-read the file." If the agent applied fixes, the diff changed. The follow-up could include the NEW diff so the agent sees its own changes.

7. **No way to scope the agent's review to specific files** — "review only `src/api.ts` and `src/models.ts`" would reduce noise for large PRs.

8. **No comment priority/severity** — "this is a blocker" vs "nit: rename this" would help the agent prioritize.

9. **Review guidelines per branch or per diff** — global `review-guidelines.md` is project-level. Sometimes you want different guidelines for specific reviews.

10. **No integration with git hooks** — auto-triggering a review on commit or pre-push would enable fully autonomous review loops.

## Future directions

11. **MCP server** — expose `getReviewComments()`, `addComment()`, `reply()` as MCP tools. The agent calls them directly — no file watcher needed, no copy-paste, fully native.

12. **Multi-session support** — one review per branch, auto-switch when you change branches.

13. **Comment templates** — pre-written snippets ("needs error handling", "add tests") inserted with a keystroke.

14. **Review history** — archive completed reviews. See past feedback for the same file across sessions.

15. **Collaborative reviews** — multiple agents review the same diff (one for security, one for performance). Each writes to its own comment namespace.
