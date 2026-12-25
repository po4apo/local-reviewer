// ─── Domain models ───────────────────────────────────────────────────────────

/** What the user wants to diff against */
export type ReviewScope =
  | { readonly kind: "all_changes" }
  | { readonly kind: "staged" }
  | { readonly kind: "uncommitted" }
  | { readonly kind: "commit"; readonly sha: string; readonly label: string }
  | {
      readonly kind: "commits";
      readonly shas: readonly string[];
      readonly base: string;
    }
  | { readonly kind: "base_branch"; readonly branch: string };

/** A reply in a comment thread — either from the reviewer or the AI agent */
export interface Reply {
  readonly author: "You" | "Agent";
  readonly text: string;
  readonly createdAt: number;
}

/** A single inline comment anchored to a file + line (0-indexed) */
export interface ReviewComment {
  /** UUID */
  readonly id: string;
  /** Who wrote the initial comment */
  readonly author?: "You" | "Agent";
  /** Workspace-relative path */
  readonly filePath: string;
  /** 0-indexed line number */
  readonly lineNumber: number;
  /** Raw +/- diff lines around the anchor (3 lines context each side) */
  readonly diffSnippet: string;
  /** The reviewer's initial comment text */
  readonly text: string;
  /** Unix ms timestamp */
  readonly createdAt: number;
  /** Thread replies (reviewer follow-ups + agent responses) */
  readonly replies: Reply[];
  /** Whether the reviewer has resolved/dismissed this comment */
  readonly resolved?: boolean;
}

/** Full persisted state written to tmp/local-review.json */
export interface ReviewSession {
  readonly version: 1;
  readonly scope: ReviewScope;
  readonly comments: ReviewComment[];
  readonly createdAt: number;
  /** Files the reviewer has marked as viewed */
  readonly viewedFiles?: string[];
  /** Git change status per file — populated during diff */
  readonly fileStatuses?: Record<string, "M" | "A" | "D" | "R">;
}

/** Commit metadata from git log */
export interface CommitInfo {
  readonly sha: string;
  readonly shortSha: string;
  readonly label: string;
}

/** Agent inbox format — written by agent to tmp/agent-inbox.json */
export interface AgentInbox {
  readonly replies: ReadonlyArray<{
    readonly commentId: string;
    readonly text: string;
  }>;
}
