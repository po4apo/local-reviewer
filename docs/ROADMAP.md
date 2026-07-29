# Roadmap & Improvement Ideas

## Next up (high priority)

**MCP Server** — expose `getReviewComments()`, `addComment()`, `reply()` as MCP tools. The agent calls them directly — no file watcher needed, no copy-paste, zero tokens wasted on protocol explanation. Works with any MCP-compatible client (Kiro, Claude Desktop, Cursor).

**Multi-session / branch-aware** — one review session per branch, auto-switch when you `git checkout`. File named `tmp/review-<branch>.json`.

## Known remaining bugs

- `_getChanges` for staged/uncommitted returns correct file list now but test coverage is thin
- `parseFileStatuses` only parses from diff — new/deleted files from `diffBetween()` Change[] may be more accurate
- `commentingRangeProvider` only covers `_openedFiles` — if user opens a file directly (not via sidebar), no commenting ranges appear

## UX improvements

- **Resolve comment** doesn't persist thread collapsed state on restore — re-opens collapsed
- **No diff in follow-up prompt** — when agent applies fixes, the diff changes; follow-up should optionally include new diff
- **File filter** — exclude files from review (lockfiles, generated code, `*.snap`)
- **Comment severity** — nit / suggestion / blocker as optional field
- **Review history** — archive completed reviews; restore from archive

## Future directions

- **MCP server** — biggest UX unlock; zero copy-paste, real-time bidirectional
- **Collaborative reviews** — multiple agents (security, performance) write to separate namespaces
- **Comment templates** — pre-written snippets (`needs error handling`, `add tests`) via quickpick
- **Git hook integration** — auto-trigger review on pre-push
