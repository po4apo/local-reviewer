import type { ReviewComment, ReviewScope, ReviewSession } from "./models";

// Switch this to 'xml' to change the output format globally
export const OUTPUT_FORMAT: "md" | "xml" = "md";

// ─── MD builder ───────────────────────────────────────────────────────────────

function formatScope(scope: ReviewScope): string {
  switch (scope.kind) {
    case "all_changes":
      return "all changes";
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

export function buildMd(session: ReviewSession, overallNotes: string): string {
  const commentCount = session.comments.length;
  const scope = formatScope(session.scope);

  const lines: string[] = [
    `You are an AI agent that just made code changes. I reviewed ${scope} and left ${commentCount} inline comment${commentCount === 1 ? "" : "s"} below.`,
    "",
    "For each comment:",
    "- The code snippet shows exactly which lines the comment refers to. Use it to locate the code unambiguously.",
    "- If the code at that location was changed by you, apply the feedback.",
    "- If the code looks like it was not touched by you, treat it as context or explanation — no change needed.",
    "- Do not make changes beyond what each comment asks for.",
    "- Read the relevant file before editing it.",
    "",
    "## Replying",
    "",
    "After completing the work, reply to each comment by creating a file in `tmp/agent-replies/`.",
    "Filename: `<commentId>.json`",
    "Format:",
    "```json",
    '{ "commentId": "<id>", "text": "Done — brief description of what you did" }',
    "```",
    "One file per comment. My editor detects each file instantly, merges the reply into `tmp/local-review.json`, and deletes the reply file.",
    "**Do not look in `tmp/agent-replies/` for your own replies** — they are moved to `tmp/local-review.json` automatically.",
    "",
    "## For follow-up rounds",
    "",
    "Re-read `tmp/local-review.json` — it contains the complete conversation: your original comments, my replies, and all agent replies so far.",
    "Do not ask me to paste the review again. Just read the file directly.",
    "",
  ];

  if (overallNotes.trim()) {
    lines.push("## Overall feedback", "", overallNotes.trim(), "", "---", "");
  }

  for (const c of session.comments) {
    const ts = new Date(c.createdAt)
      .toISOString()
      .slice(0, 16)
      .replace("T", " ");
    lines.push(
      `## \`${c.filePath}\` · line ${c.lineNumber + 1}`,
      `<!-- commentId: ${c.id} -->`,
      "",
    );

    if (c.diffSnippet.trim()) {
      lines.push(
        "Code being referenced:",
        "",
        "```diff",
        c.diffSnippet,
        "```",
        "",
      );
    }

    lines.push(`Comment: _(${c.author ?? "You"} · ${ts})_`, "", c.text, "");

    // Include existing replies in the thread
    if ((c.replies ?? []).length > 0) {
      for (const r of c.replies) {
        const rts = new Date(r.createdAt)
          .toISOString()
          .slice(0, 16)
          .replace("T", " ");
        lines.push(`> **${r.author}** _(${rts})_: ${r.text}`, "");
      }
    }

    lines.push("---", "");
  }

  return lines.join("\n");
}

// ─── XML builder ──────────────────────────────────────────────────────────────

export function buildXml(session: ReviewSession, overallNotes: string): string {
  const lines: string[] = [
    "<review>",
    `  <instructions>You are an AI agent that just made code changes. Apply the feedback in each comment to the relevant file. The code_snippet shows exactly which lines the comment refers to — use it to locate the code unambiguously. If the code at the location was not changed by you, treat the comment as context only. Read each file before editing it. Do not make changes beyond what each comment asks for.</instructions>`,
    `  <meta>`,
    `    <scope>${escapeXml(formatScope(session.scope))}</scope>`,
    `    <comment_count>${session.comments.length}</comment_count>`,
    `  </meta>`,
  ];

  if (overallNotes.trim()) {
    lines.push(
      `  <overall_feedback>${escapeXml(overallNotes.trim())}</overall_feedback>`,
    );
  }

  for (const c of session.comments) {
    lines.push(
      "  <comment>",
      `    <location file="${escapeXml(c.filePath)}" line="${c.lineNumber + 1}" />`,
    );
    if (c.diffSnippet.trim()) {
      lines.push(`    <code_snippet>`, c.diffSnippet, `    </code_snippet>`);
    }
    lines.push(`    <feedback>${escapeXml(c.text)}</feedback>`, "  </comment>");
  }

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
): string {
  return OUTPUT_FORMAT === "xml"
    ? buildXml(session, overallNotes)
    : buildMd(session, overallNotes);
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
