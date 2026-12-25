import type { ReviewComment, ReviewScope, ReviewSession } from "./models";

// Switch this to 'xml' to change the output format globally
export const OUTPUT_FORMAT: "md" | "xml" = "md";

// ─── MD builder ───────────────────────────────────────────────────────────────

export function formatGitDiffCommand(
  scope: ReviewScope,
  baseBranch?: string,
): string {
  switch (scope.kind) {
    case "all_changes":
    case "base_branch": {
      const base =
        scope.kind === "base_branch" ? scope.branch : (baseBranch ?? "main");
      return "git diff '" + base.replaceAll("'", "'\\''") + "...HEAD' --";
    }
    case "staged":
      return "git diff --cached";
    case "uncommitted":
      return "git diff HEAD";
    case "commits":
      return `git diff ${scope.base} ${scope.shas.at(-1)} --`;
    case "commit":
      return `git show --format= --root --diff-merges=first-parent -p ${scope.sha} --`;
  }
}

export function formatScopeLabel(
  scope: ReviewScope,
  baseBranch?: string,
): string {
  const base = baseBranch ?? "main";
  switch (scope.kind) {
    case "all_changes":
      return `all changes vs \`${base}\``;
    case "staged":
      return "staged changes";
    case "uncommitted":
      return "uncommitted changes vs HEAD";
    case "commits":
      return `${scope.shas.length} consecutive commits (${scope.shas.map((sha) => sha.slice(0, 7)).join(", ")})`;
    case "commit":
      return `commit ${scope.label}`;
    case "base_branch":
      return `changes vs \`${scope.branch}\``;
  }
}

export function buildMd(
  session: ReviewSession,
  _overallNotes: string,
  baseBranch?: string,
  repoName?: string,
): string {
  const commentCount = session.comments.length;
  const scopeLabel = formatScopeLabel(session.scope, baseBranch);
  const repoLine = repoName ? `**Repo:** \`${repoName}\`` : "";
  const reviewFile = "tmp/local-review.json";

  const lines: string[] = [
    `# Code Review`,
    "",
    ...(repoLine ? [repoLine, ""] : []),
    `**Scope:** ${scopeLabel}`,
    `**Comments:** ${commentCount}`,
    "",
    `There are ${commentCount} inline review comment${commentCount === 1 ? "" : "s"} waiting in \`${reviewFile}\`.`,
    "",
    "Read that file first — it has all comments, file paths, line numbers, and any prior conversation.",
    "",
    `To see the full diff: \`${formatGitDiffCommand(session.scope, baseBranch)}\``,
    "",
    "---",
    "",
    "## How to reply",
    "",
    "After addressing each comment, write a reply file to `tmp/agent-replies/`.",
    "Filename: `<timestamp>-<commentId>.json`",
    "Format:",
    "```json",
    '{ "commentId": "<id>", "text": "Done — brief description of what you did" }',
    "```",
    "One file per comment. The editor watches this directory and processes files as they appear.",
    "**Reply files are deleted automatically after being read** — that means the reply was received. Do not re-create them.",
    "",
    "Reply options:",
    "- **Applied** — describe what you changed and where",
    "- **Disagree** — explain why you think the current code is correct",
    "- **Question** — ask for clarification before acting",
    "- **Partial** — describe what you did and flag what still needs input",
    "",
    "Reply to every comment, even if no code change was needed.",
    "",
    "## Follow-up rounds",
    "",
    `Re-read \`${reviewFile}\` for the latest state — it accumulates all comments, your replies, and any follow-ups.`,
    "Do not ask me to paste the review again.",
    "",
  ];

  return lines.join("\n");
}

// ─── XML builder ──────────────────────────────────────────────────────────────

export function buildXml(
  session: ReviewSession,
  _overallNotes: string,
  baseBranch?: string,
  repoName?: string,
): string {
  const scopeLabel = formatScopeLabel(session.scope, baseBranch);
  const lines: string[] = [
    "<review>",
    `  <meta>`,
    ...(repoName ? [`    <repo>${repoName}</repo>`] : []),
    `    <scope>${escapeXml(scopeLabel)}</scope>`,
    `    <comment_count>${session.comments.length}</comment_count>`,
    `    <review_file>tmp/local-review.json</review_file>`,
    `  </meta>`,
    `  <instructions>Read tmp/local-review.json for all inline comments. For each comment, address the feedback and write a reply to tmp/agent-replies/&lt;timestamp&gt;-&lt;commentId&gt;.json.</instructions>`,
  ];

  lines.push("</review>");
  return lines.join("\n");
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ─── Unified entry point ──────────────────────────────────────────────────────

export function buildOutput(
  session: ReviewSession,
  overallNotes: string,
  baseBranch?: string,
  repoName?: string,
): string {
  return OUTPUT_FORMAT === "xml"
    ? buildXml(session, overallNotes, baseBranch, repoName)
    : buildMd(session, overallNotes, baseBranch, repoName);
}

export function buildSingleCommentOutput(comment: ReviewComment): string {
  const lines: string[] = [
    `\`${comment.filePath}\` · line ${comment.lineNumber + 1}`,
    "",
  ];

  if (comment.diffSnippet.trim()) {
    lines.push(
      "Code being referenced:",
      "",
      "```diff",
      comment.diffSnippet,
      "```",
      "",
    );
  }

  lines.push("Comment:", "", comment.text);
  return lines.join("\n");
}
