import type { ReviewScope } from "./models";

function formatScope(scope: ReviewScope): string {
  switch (scope.kind) {
    case "all_changes":
      return "all changes (merge base to working tree)";
    case "staged":
      return "staged changes";
    case "uncommitted":
      return "uncommitted changes";
    case "commit":
      return `commit ${scope.label}`;
    case "base_branch":
      return `changes vs ${scope.branch}`;
  }
}

function formatScopeDetail(scope: ReviewScope): string {
  switch (scope.kind) {
    case "all_changes":
      return "Scope: all changes from merge base to current working tree (`git diff $(git merge-base HEAD origin/main)..HEAD` or similar)";
    case "staged":
      return "Scope: staged changes only (`git diff --cached`)";
    case "uncommitted":
      return "Scope: all uncommitted changes vs HEAD (`git diff HEAD`)";
    case "commit":
      return `Scope: single commit — SHA \`${scope.sha}\` (${scope.label}) — comparing \`${scope.sha}^\` to \`${scope.sha}\``;
    case "base_branch":
      return `Scope: changes vs base branch \`${scope.branch}\` — comparing merge base of \`${scope.branch}\` and HEAD`;
  }
}

/**
 * Generates the Review Prompt — mechanics + diff.
 * Teaches the agent how to review and leave comments via local-reviewer.
 */
export function generateReviewPrompt(
  rawDiff: string,
  scope: ReviewScope,
  workspaceRoot?: string,
): string {
  // Parse changed file list from diff (avoid embedding full diff — saves tokens)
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

  const mechanics = `## How to leave comments

Create the directory if it doesn't exist, then write one file per comment to \`${commentsDir}/\`:
- Filename: any unique name ending in \`.json\` (e.g. \`comment-1.json\`, \`api-error.json\`)
- **lineNumber is 0-indexed** (line 1 in the editor = lineNumber 0)
- Format:
\`\`\`json
{ "filePath": "<workspace-relative-path>", "lineNumber": <0-indexed-line-number>, "text": "your comment or question" }
\`\`\`

Example:
\`\`\`json
{ "filePath": "src/api.ts", "lineNumber": 41, "text": "This function doesn't handle network errors." }
\`\`\`

**What happens:** The editor watches \`${commentsDir}/\`. When your file appears, it reads it, adds the comment to the review, and **deletes the file automatically**. This is expected — it means the comment was received. Do not re-create the file if it disappears.

## How to reply to existing comments

Write one file per reply to \`${repliesDir}/\`:
- Filename: \`<timestamp>-<commentId>.json\` (e.g. \`1720000000000-<commentId>.json\`)
- Format:
\`\`\`json
{ "commentId": "<id from local-review.json>", "text": "your reply" }
\`\`\`

**What happens:** Same — the editor watches \`${repliesDir}/\`. Your reply file will be read, merged into \`${reviewFile}\`, and deleted. This is expected — it means the reply was received. Do not re-create deleted files.

## Important

- **Do not make any code changes.** This is a review pass only.
- If something looks wrong, leave a comment asking about it — don't fix it.
- If you're unsure about intent, ask in the comment rather than assuming.
- Focus on replying to any existing threads first, then add new comments.

## Review state

The current review state is at: \`${reviewFile}\`
This is the single source of truth. All comments and replies end up here.
Re-read it before leaving comments to avoid duplicating existing threads.`;

  const lines: string[] = [
    "You are an AI code reviewer. Review the changes below and leave inline comments.",
    "",
    "Your job is to **read and comment only** — do not make any code changes.",
    "If something looks wrong or unclear, ask in a comment rather than fixing it.",
    "If there are existing comment threads in the review state, reply to those first before adding new ones.",
    "",
    `**${formatScopeDetail(scope)}**`,
    "",
    mechanics,
    "",
    "---",
    "",
    `## Changes to review (${formatScope(scope)})`,
    "",
    "**Changed files:**",
    ...uniqueFiles.map((f) => `- \`${f}\``),
    "",
    `Read each file before commenting. If you need the full diff, run: \`git diff ${scope.kind === "staged" ? "--cached" : scope.kind === "uncommitted" ? "HEAD" : scope.kind === "commit" ? `${scope.sha}^ ${scope.sha}` : "HEAD"}\``,
    "",
    `The full review state (scope, comments, replies) is at: \`${workspaceRoot ? `${workspaceRoot}/tmp/local-review.json` : "tmp/local-review.json"}\``,
    "Re-read this file before leaving comments so you don't duplicate existing threads.",
  ];
  return lines.join("\n");
}

/**
 * Generates the Follow-up Prompt — short, for subsequent rounds.
 */
export function generateFollowUpPrompt(): string {
  return `Continue the code review conversation.

Re-read \`tmp/local-review.json\` for the latest state.

- **Prioritise replying to any threads that have new messages from me.**
- Do not make any code changes — only comment and reply.
- If you have new observations after reading the latest diff, add comments to \`tmp/agent-comments/\`.
- Write replies to \`tmp/agent-replies/<commentId>.json\`.
- Write new comments to \`tmp/agent-comments/<any-name>.json\`.`;
}

/**
 * Generates the Full Context Prompt — guidelines + mechanics + diff.
 */
export function generateFullContextPrompt(
  rawDiff: string,
  scope: ReviewScope,
  guidelines: string | null,
  workspaceRoot?: string,
): string {
  const parts: string[] = [];

  if (guidelines && guidelines.trim()) {
    parts.push("## Review Guidelines", "", guidelines.trim(), "", "---", "");
  }

  parts.push(generateReviewPrompt(rawDiff, scope, workspaceRoot));
  return parts.join("\n");
}
