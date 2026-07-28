// ─── Domain models ───────────────────────────────────────────────────────────

/** What the user wants to diff against */
export type ReviewScope =
  | { readonly kind: "all_changes" }
  | { readonly kind: "staged" }
  | { readonly kind: "uncommitted" }
  | { readonly kind: "commit"; readonly sha: string; readonly label: string }
  | { readonly kind: "base_branch"; readonly branch: string };

/** A single inline comment anchored to a file + line (0-indexed) */
export interface ReviewComment {
  /** UUID */
  readonly id: string;
  /** Workspace-relative path */
  readonly filePath: string;
  /** 0-indexed line number */
  readonly lineNumber: number;
  /** Raw +/- diff lines around the anchor (3 lines context each side) */
  readonly diffSnippet: string;
  /** The reviewer's comment text */
  readonly text: string;
  /** Unix ms timestamp */
  readonly createdAt: number;
}

/** Full persisted state written to tmp/local-review.json */
export interface ReviewSession {
  readonly version: 1;
  readonly scope: ReviewScope;
  readonly comments: ReviewComment[];
  readonly createdAt: number;
}

/** Commit metadata from git log */
export interface CommitInfo {
  readonly sha: string;
  readonly shortSha: string;
  readonly label: string;
}
