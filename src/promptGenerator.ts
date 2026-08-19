import type { ReviewScope, ReviewSession } from "./models";

function formatScopeLabel(scope: ReviewScope, baseBranch?: string): string {
  const base = baseBranch ?? "main";
  switch (scope.kind) {
    case "all_changes":
      return `all changes vs \`${base}\``;
    case "staged":
      return "staged changes";
    case "uncommitted":
      return "uncommitted changes vs HEAD";
    case "commit":
      return `commit ${scope.label}`;
    case "base_branch":
      return `changes vs \`${scope.branch}\``;
  }
}

function formatGitDiffCommand(scope: ReviewScope, baseBranch?: string): string {
  const base = baseBranch ?? "main";
  switch (scope.kind) {
    case "all_changes":
      return `$(git merge-base HEAD ${base})..HEAD`;
    case "staged":
      return "--cached";
    case "uncommitted":
      return "HEAD";
    case "commit":
      return `${scope.sha}^ ${scope.sha}`;
    case "base_branch":
      return `$(git merge-base HEAD ${scope.branch})..HEAD`;
  }
}

/** Comments that have at least one reply from the human reviewer ("You"). */
function pendingThreads(
  session: ReviewSession,
): { filePath: string; lineNumber: number; id: string; lastReply: string }[] {
  return session.comments
    .filter((c) => !c.resolved)
    .filter((c) => (c.replies ?? []).some((r) => r.author === "You"))
    .map((c) => {
      const replies = c.replies ?? [];
      const last = replies[replies.length - 1];
      return {
        filePath: c.filePath,
        lineNumber: c.lineNumber + 1,
        id: c.id,
        lastReply: last.text,
      };
    });
}

/**
 * Generates the Review Prompt — for an AI agent doing a review pass.
 * Tells the agent what repo/scope to look at and how to leave comments.
 */
export function generateReviewPrompt(
  rawDiff: string,
  scope: ReviewScope,
  workspaceRoot?: string,
  baseBranch?: string,
  repoName?: string,
  session?: ReviewSession | null,
): string {
  // Parse changed file list from diff
  const changedFiles = rawDiff
    .split("\n")
    .filter((l) => l.startsWith("+++ b/"))
    .map((l) => l.slice(6).trim())
    .filter((f) => f && f !== "/dev/null");
  const uniqueFiles = [...new Set(changedFiles)];

  const commentsDir = workspaceRoot
    ? `${workspaceRoot}/tmp/agent-comments`
    : `tmp/agent-comments`;
  const repliesDir = workspaceRoot
    ? `${workspaceRoot}/tmp/agent-replies`
    : `tmp/agent-replies`;
  const reviewFile = workspaceRoot
    ? `${workspaceRoot}/tmp/local-review.json`
    : `tmp/local-review.json`;

  const scopeLabel = formatScopeLabel(scope, baseBranch);
  const diffCmd = formatGitDiffCommand(scope, baseBranch);

  // Check for threads the human has replied to — agent should prioritize these
  const pending = session ? pendingThreads(session) : [];

  const lines: string[] = [
    "# Code Review",
    "",
    ...(repoName ? [`**Repo:** \`${repoName}\``, ""] : []),
    `**Scope:** ${scopeLabel}`,
    "",
  ];

  // Priority section — only shown when there are open threads with human replies
  if (pending.length > 0) {
    lines.push(
      `> **${pending.length} thread${pending.length === 1 ? "" : "s"} need your response** — the reviewer has replied to existing comments. Address these first before adding new ones.`,
      "",
      "**Threads to respond to:**",
      ...pending.map(
        (t) =>
          `- \`${t.filePath}\` line ${t.lineNumber} (id: \`${t.id}\`) — reviewer said: _"${t.lastReply}"_`,
      ),
      "",
      `Full thread context is in \`${reviewFile}\`.`,
      "",
      "---",
      "",
    );
  }

  lines.push(
    "Review the changes in this repo and leave inline comments.",
    "Read and comment only — do not make any code changes.",
    "If something looks wrong or unclear, ask in a comment rather than fixing it.",
    ...(pending.length > 0
      ? []
      : ["Reply to any open threads first, then add new comments.", ""]),
    "",
    "---",
    "",
    "## What to review",
    "",
    `**Changed files** (${uniqueFiles.length}):`,
    ...uniqueFiles.map((f) => `- \`${f}\``),
    "",
    `Full diff: \`git diff ${diffCmd}\``,
    "",
    `Prior review state (existing comments, replies): \`${reviewFile}\``,
    "Re-read this before leaving comments to avoid duplicating existing threads.",
    "",
    "---",
    "",
    "## How to leave a comment",
    "",
    `Write one file per comment to \`${commentsDir}/\`:`,
    "- Filename: any unique name ending in `.json` (e.g. `comment-1.json`)",
    "- **lineNumber is 0-indexed** (line 1 in editor = lineNumber 0)",
    "- Format:",
    "```json",
    '{ "filePath": "<repo-relative-path>", "lineNumber": <0-indexed>, "text": "your comment" }',
    "```",
    "",
    "The editor watches that directory. When your file appears it is read, added to the review, and **deleted automatically**.",
    "Do not re-create it — deletion means it was received.",
    "",
    "## How to reply to an existing comment",
    "",
    `Write one file per reply to \`${repliesDir}/\`:`,
    "- Filename: `<timestamp>-<commentId>.json`",
    "- Format:",
    "```json",
    '{ "commentId": "<id from local-review.json>", "text": "your reply" }',
    "```",
    "",
    "Same watch behaviour — file is deleted after being read. Do not re-create deleted files.",
  );

  return lines.join("\n");
}

/**
 * Generates the Follow-up Prompt — short, for subsequent rounds.
 */
export function generateFollowUpPrompt(
  workspaceRoot?: string,
  repoName?: string,
): string {
  const reviewFile = workspaceRoot
    ? `${workspaceRoot}/tmp/local-review.json`
    : `tmp/local-review.json`;
  const repliesDir = workspaceRoot
    ? `${workspaceRoot}/tmp/agent-replies`
    : `tmp/agent-replies`;
  const commentsDir = workspaceRoot
    ? `${workspaceRoot}/tmp/agent-comments`
    : `tmp/agent-comments`;

  return [
    "# Code Review — Follow-up",
    "",
    ...(repoName ? [`**Repo:** \`${repoName}\``, ""] : []),
    `Re-read \`${reviewFile}\` for the latest state.`,
    "",
    "- Reply to any threads that have new messages from me first.",
    "- Do not make any code changes — only comment and reply.",
    `- New comments → \`${commentsDir}/<any-name>.json\``,
    `- Replies → \`${repliesDir}/<timestamp>-<commentId>.json\``,
  ].join("\n");
}

/**
 * Generates the Full Context Prompt — optional guidelines + review prompt.
 */
export function generateFullContextPrompt(
  rawDiff: string,
  scope: ReviewScope,
  guidelines: string | null,
  workspaceRoot?: string,
  baseBranch?: string,
  repoName?: string,
  session?: ReviewSession | null,
): string {
  const parts: string[] = [];

  if (guidelines && guidelines.trim()) {
    parts.push("## Review Guidelines", "", guidelines.trim(), "", "---", "");
  }

  parts.push(
    generateReviewPrompt(
      rawDiff,
      scope,
      workspaceRoot,
      baseBranch,
      repoName,
      session,
    ),
  );
  return parts.join("\n");
}
