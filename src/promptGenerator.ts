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
- Filename: any unique name ending in \`.json\` (e.g. a short slug or uuid)
- Format:
\`\`\`json
{ "filePath": "<relative-path>", "lineNumber": <0-indexed>, "text": "your comment" }
\`\`\`

## How to reply to existing comments

Write one file per reply to \`tmp/agent-replies/\`:
- Filename: \`<commentId>.json\`
- Format:
\`\`\`json
{ "commentId": "<id>", "text": "your reply" }
\`\`\`

## Review state

The current review state (all comments + replies) is at: \`tmp/local-review.json\`
Re-read it for follow-up rounds instead of asking me to paste again.`;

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

Re-read \`tmp/local-review.json\` for the latest comments and replies.

- Reply to any comments addressed to you that you haven't responded to yet.
- If you have new observations, add new comments to \`tmp/agent-comments/\`.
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
