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

const MECHANICS = `## How to leave comments

Write one file per comment to \`tmp/agent-comments/\`:
- Filename: any unique name ending in \`.json\`
- Format:
\`\`\`json
{ "filePath": "<relative-path>", "lineNumber": <0-indexed>, "text": "your comment or question" }
\`\`\`

## How to reply to existing comments

Write one file per reply to \`tmp/agent-replies/\`:
- Filename: \`<commentId>.json\`
- Format:
\`\`\`json
{ "commentId": "<id>", "text": "your reply" }
\`\`\`

## Important

- **Do not make any code changes.** This is a review pass only.
- If something looks wrong, leave a comment asking about it — don't fix it.
- If you're unsure about intent, ask in the comment rather than assuming.
- Focus on replying to any existing threads first, then add new comments.

## Review state

The current review state (all comments + replies) is at: \`tmp/local-review.json\`
Re-read it for follow-up rounds instead of asking to paste again.`;

/**
 * Generates the Review Prompt — mechanics + diff.
 * Teaches the agent how to review and leave comments via local-reviewer.
 */
export function generateReviewPrompt(
  rawDiff: string,
  scope: ReviewScope,
): string {
  const lines: string[] = [
    "You are an AI code reviewer. Review the diff below and leave inline comments.",
    "",
    "Your job is to **read and comment only** — do not make any code changes.",
    "If something looks wrong or unclear, ask in a comment rather than fixing it.",
    "If there are existing comment threads in the review state, reply to those first before adding new ones.",
    "",
    MECHANICS,
    "",
    "---",
    "",
    `## Diff to review (${formatScope(scope)})`,
    "",
    "```diff",
    rawDiff.length > 100000
      ? rawDiff.slice(0, 100000) + "\n\n[truncated — read full files via git]"
      : rawDiff,
    "```",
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
): string {
  const parts: string[] = [];

  if (guidelines && guidelines.trim()) {
    parts.push("## Review Guidelines", "", guidelines.trim(), "", "---", "");
  }

  parts.push(generateReviewPrompt(rawDiff, scope));
  return parts.join("\n");
}
