import * as vscode from "vscode";
import * as path from "path";
import type { GitService } from "./gitService";
import type { ReviewScope, ReviewSession, ReviewComment } from "./models";

// ─── URI scheme for serving git blob content ──────────────────────────────────

const SCHEME = "local-reviewer-git";

export function buildGitUri(
  ref: string,
  filePath: string,
  rootUri?: vscode.Uri,
  blobPath = filePath,
): vscode.Uri {
  const params = new URLSearchParams();
  if (rootUri) params.set("root", rootUri.fsPath);
  if (blobPath !== filePath) params.set("blob", blobPath);
  return vscode.Uri.from({
    scheme: SCHEME,
    path: `/${encodeURIComponent(ref)}/${filePath}`,
    query: params.toString(),
  });
}

function isEmptyGitUri(uri: vscode.Uri): boolean {
  if (uri.scheme !== SCHEME) return false;
  const parsed = parseGitUri(uri);
  return parsed?.ref === "__empty__";
}

function parseGitUri(
  uri: vscode.Uri,
): { ref: string; filePath: string; rootFsPath?: string } | null {
  if (uri.scheme !== SCHEME) {
    return null;
  }
  const [, encodedRef, ...rest] = uri.path.split("/");
  if (!encodedRef) {
    return null;
  }
  const params = new URLSearchParams(uri.query ?? "");
  const root = params.get("root");
  return {
    ref: decodeURIComponent(encodedRef),
    filePath: rest.join("/"),
    rootFsPath: root ?? undefined,
  };
}

// ─── URI helpers ─────────────────────────────────────────────────────────────

/**
 * Resolves a workspace-relative file path from a URI.
 * Handles both:
 *   - file:// URIs (new/right side of diff) — uses asRelativePath
 *   - local-reviewer-git:// URIs (old/left side) — parses the encoded path
 */
export function resolveFilePathFromUri(
  uri: vscode.Uri,
  rootUri: vscode.Uri,
): string {
  if (uri.scheme === SCHEME) {
    const parsed = parseGitUri(uri);
    return parsed?.filePath ?? "";
  }
  // Use absolute path relative to repo root — avoids multi-root asRelativePath issues
  if (
    uri.scheme === "file" &&
    uri.fsPath.startsWith(rootUri.fsPath + path.sep)
  ) {
    return uri.fsPath.slice(rootUri.fsPath.length + 1);
  }
  return "";
}

/** Extract the rootFsPath encoded in a local-reviewer-git:// URI, if present. */
export function getRootFsPathFromGitUri(uri: vscode.Uri): string | undefined {
  if (uri.scheme !== SCHEME) return undefined;
  const parsed = parseGitUri(uri);
  return parsed?.rootFsPath;
}

export class GitContentProvider implements vscode.TextDocumentContentProvider {
  private readonly _onDidChange = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this._onDidChange.event;

  constructor(private readonly gitSvc: GitService) {}

  async provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
    const parsed = parseGitUri(uri);
    if (!parsed) {
      return "";
    }
    // Sentinel ref for deleted/added files where one side has no content
    if (parsed.ref === "__empty__") {
      return "";
    }
    return this.gitSvc.getFileAtRef(
      parsed.ref,
      new URLSearchParams(uri.query).get("blob") ?? parsed.filePath,
    );
  }

  dispose(): void {
    this._onDidChange.dispose();
  }
}

// ─── Diff snippet extraction ──────────────────────────────────────────────────

/**
 * Extracts 3 lines of context around a given line number from a raw unified diff.
 * Returns the relevant +/- lines for that file and line range.
 */
export function extractDiffSnippet(
  rawDiff: string,
  filePath: string,
  lineNumber: number,
): string {
  const lines = rawDiff.split("\n");
  const fileHeader = lines.findIndex(
    (l, i) =>
      l.startsWith("--- ") &&
      (lines[i + 1]?.split("\t")[0] === "+++ b/" + filePath ||
        (lines[i + 1] === "+++ /dev/null" &&
          l.split("\t")[0] === "--- a/" + filePath)),
  );
  if (fileHeader === -1) {
    return "";
  }

  // Collect lines from this file's diff section
  const diffLines: string[] = [];
  const deleted = lines[fileHeader + 1] === "+++ /dev/null";
  let newLine = 0;
  let inHunk = false;

  for (let i = fileHeader; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith("diff --git ")) {
      break;
    } // next file
    if (l.startsWith("@@")) {
      const m = l.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (m) {
        newLine = parseInt(m[deleted ? 1 : 2], 10) - 1;
        inHunk = true;
      }
      continue;
    }
    if (!inHunk) {
      continue;
    }
    if (l.startsWith(deleted ? "-" : "+") || l.startsWith(" ")) newLine++;

    // Collect 3 lines before and after the target line
    const dist = Math.abs(newLine - 1 - lineNumber);
    if (
      dist <= 3 &&
      (l.startsWith("+") || l.startsWith("-") || l.startsWith(" "))
    ) {
      diffLines.push(l);
    }
  }

  return diffLines.slice(0, 7).join("\n");
}

// ─── DiffPanel ────────────────────────────────────────────────────────────────

const getSideBySide = (): boolean =>
  vscode.workspace
    .getConfiguration("localReviewer")
    .get<string>("diffLayout", "inline") === "sideBySide";

export class DiffPanel implements vscode.Disposable {
  private _disposables: vscode.Disposable[] = [];
  private _commentController: vscode.CommentController;
  private _threads: Map<string, vscode.CommentThread> = new Map();
  // Maps comment thread → comment id (for delete/copy from menu)
  private _threadToCommentId: Map<vscode.CommentThread, string> = new Map();
  private _openedFiles: string[] = [];
  // Stores [oldUri, newUri] per file so goToNextFile can open the diff
  private _diffUris: Map<string, [vscode.Uri, vscode.Uri]> = new Map();
  // Cached raw diff for snippet extraction
  private _rawDiff = "";

  constructor(
    readonly gitSvc: GitService, // public so extension.ts can access it
    _contentProvider: GitContentProvider,
    commentController: vscode.CommentController, // shared controller from extension
  ) {
    // Use the shared controller — no per-repo controller created here
    this._commentController = commentController;
  }

  get openedFiles(): ReadonlyArray<string> {
    return this._openedFiles;
  }

  getDiffUris(filePath: string): [vscode.Uri, vscode.Uri] | undefined {
    return this._diffUris.get(filePath);
  }
  get rawDiff(): string {
    return this._rawDiff;
  }
  get commentController(): vscode.CommentController {
    return this._commentController;
  }

  /** Returns the comment id for a given thread, or undefined. */
  getCommentIdForThread(thread: vscode.CommentThread): string | undefined {
    return this._threadToCommentId.get(thread);
  }

  scopeLabel = "";
  baseBranch?: string;
  private statuses: NonNullable<ReviewSession["fileStatuses"]> = {};

  async openDiffEditors(scope: ReviewScope, replace = false): Promise<void> {
    const comparison = await this.gitSvc.compare(scope);
    const root = this.gitSvc.rootUri;
    const uris = new Map<string, [vscode.Uri, vscode.Uri]>();
    for (const { path: file, oldPath, status } of comparison.files) {
      const oldUri = buildGitUri(
        status === "A" ? "__empty__" : comparison.oldRef,
        file,
        root,
        oldPath,
      );
      const ref = status === "D" ? "__empty__" : comparison.newRef;
      const newUri = ref
        ? buildGitUri(ref, file, root)
        : vscode.Uri.joinPath(root, file);
      // Index contents can change while a previous virtual document is cached.
      uris.set(file, [
        oldUri,
        ref === ":"
          ? newUri.with({ query: newUri.query + "&index=" + Date.now() })
          : newUri,
      ]);
    }
    if (replace) await this.closeDiffEditors();
    const first = comparison.files[0]?.path;
    if (first) {
      await vscode.commands.executeCommand(
        "vscode.diff",
        ...uris.get(first)!,
        path.basename(first) + " (Review)",
        { renderSideBySide: getSideBySide() },
      );
    } else {
      void vscode.window.showInformationMessage(
        "Local Reviewer: No changes between " + comparison.label,
      );
    }
    this.scopeLabel =
      scope.kind === "commit"
        ? scope.label || scope.sha
        : (comparison.base ?? comparison.label);
    this.baseBranch = comparison.base;
    this._openedFiles = [...uris.keys()];
    this._diffUris = uris;
    this._rawDiff = comparison.raw;
    this.statuses = Object.fromEntries(
      comparison.files.map((f) => [f.path, f.status]),
    );
  }

  parseFileStatuses() {
    return this.statuses;
  }

  attachCommentThreads(session: ReviewSession): void {
    this.clearThreads();
    for (const comment of session.comments) {
      this._createThread(comment);
    }
  }

  commentUri(file: string): vscode.Uri {
    const pair = this.getDiffUris(file);
    if (!pair) return vscode.Uri.joinPath(this.gitSvc.rootUri, file);
    return isEmptyGitUri(pair[1]) ? pair[0] : pair[1];
  }

  private _createThread(comment: ReviewComment): void {
    const uri = this.commentUri(comment.filePath);
    const position = new vscode.Position(comment.lineNumber, 0);
    const range = new vscode.Range(position, position);

    const thread = this._commentController.createCommentThread(
      uri,
      range,
      buildVsComments(comment),
    );
    thread.label = buildThreadLabel(comment);
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    thread.contextValue = "local-reviewer-thread";
    thread.canReply = true;

    this._threads.set(comment.id, thread);
    this._threadToCommentId.set(thread, comment.id);
  }

  /**
   * Seals a thread that VS Code created when the user clicked a line.
   * Mutates thread.comments in place (same pattern as GitHub PR extension).
   */
  sealThread(thread: vscode.CommentThread, comment: ReviewComment): void {
    thread.comments = buildVsComments(comment);
    thread.label = buildThreadLabel(comment);
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Expanded;
    thread.contextValue = "local-reviewer-thread";
    thread.canReply = true;

    this._threads.set(comment.id, thread);
    this._threadToCommentId.set(thread, comment.id);
  }

  /**
   * Re-renders a single thread (e.g. after a reply is added).
   */
  updateThread(commentId: string, comment: ReviewComment): void {
    const thread = this._threads.get(commentId);
    if (!thread) {
      return;
    }
    thread.comments = buildVsComments(comment);
    thread.label = buildThreadLabel(comment);
  }

  removeThread(commentId: string): void {
    const thread = this._threads.get(commentId);
    if (thread) {
      this._threadToCommentId.delete(thread);
      thread.dispose();
      this._threads.delete(commentId);
    }
  }

  clearThreads(): void {
    for (const thread of this._threads.values()) {
      this._threadToCommentId.delete(thread);
      thread.dispose();
    }
    this._threads.clear();
  }

  /**
   * Marks a thread as resolved (collapsed, grayed out).
   */
  resolveThread(commentId: string): void {
    const thread = this._threads.get(commentId);
    if (!thread) {
      return;
    }
    thread.state = vscode.CommentThreadState.Resolved;
    thread.collapsibleState = vscode.CommentThreadCollapsibleState.Collapsed;
  }

  /** Cycles through diff editors, skipping viewed files if any unviewed remain. */
  async goToNextFile(viewedFiles?: string[]): Promise<void> {
    await this._goToFile(1, viewedFiles);
  }

  /** Cycles backwards through diff editors. */
  async goToPrevFile(viewedFiles?: string[]): Promise<void> {
    await this._goToFile(-1, viewedFiles);
  }

  /**
   * Given a position in _openedFiles (fullIndex), finds the nearest candidate
   * index by walking in the given direction. Returns -1 if none found.
   * The returned index is into the `candidates` array, adjusted so that
   * nextIndex computation will land on the right file.
   */
  private _findNearestCandidateIndex(
    candidates: string[],
    fullIndex: number,
    direction: 1 | -1,
  ): number {
    // We want nextIndex = currentIndex + direction to point to the candidate
    // just after/before fullIndex in _openedFiles order.
    // Find the first candidate that comes after (direction=1) or before (direction=-1)
    // fullIndex in the full list.
    const fullList = this._openedFiles;
    let probe = fullIndex + direction;
    while (probe >= 0 && probe < fullList.length) {
      const ci = candidates.indexOf(fullList[probe]);
      if (ci !== -1) {
        // Return ci - direction so that (ci - direction + direction) = ci
        return ci - direction;
      }
      probe += direction;
    }
    // Wrap: return candidates.length - direction so modular arithmetic wraps correctly
    return direction === 1 ? candidates.length - 1 : 0;
  }

  private async _goToFile(
    direction: 1 | -1,
    viewedFiles?: string[],
  ): Promise<void> {
    if (this._openedFiles.length === 0) {
      vscode.window.showInformationMessage(
        'No review in progress. Run "Start Review" first.',
      );
      return;
    }

    const viewed = new Set(viewedFiles ?? []);
    const unviewed = this._openedFiles.filter((f) => !viewed.has(f));
    const candidates = unviewed.length > 0 ? unviewed : this._openedFiles;

    const activeUri = vscode.window.activeTextEditor?.document.uri;
    let currentIndex = -1;
    if (activeUri) {
      if (activeUri.scheme === "file") {
        const repoRoot = this.gitSvc.rootUri.fsPath;
        if (activeUri.fsPath.startsWith(repoRoot + path.sep)) {
          const repoRelative = activeUri.fsPath.slice(repoRoot.length + 1);
          currentIndex = candidates.indexOf(repoRelative);
          // Not in candidates (e.g. viewed/deleted) — find position via full list
          if (currentIndex === -1) {
            const fullIndex = this._openedFiles.indexOf(repoRelative);
            if (fullIndex !== -1) {
              // Walk in direction from fullIndex until we hit a candidate
              currentIndex = this._findNearestCandidateIndex(
                candidates,
                fullIndex,
                direction,
              );
            }
          }
        }
      }
      if (currentIndex === -1) {
        const parsed = parseGitUri(activeUri);
        if (parsed) {
          currentIndex = candidates.indexOf(parsed.filePath);
          if (currentIndex === -1) {
            const fullIndex = this._openedFiles.indexOf(parsed.filePath);
            if (fullIndex !== -1) {
              currentIndex = this._findNearestCandidateIndex(
                candidates,
                fullIndex,
                direction,
              );
            }
          }
        }
      }
    }

    const nextIndex =
      (((currentIndex + direction) % candidates.length) + candidates.length) %
      candidates.length;
    const nextFile = candidates[nextIndex];
    if (!nextFile) {
      return;
    }

    const diffEntry = this._diffUris.get(nextFile);
    if (diffEntry) {
      try {
        await vscode.commands.executeCommand(
          "vscode.diff",
          diffEntry[0],
          diffEntry[1],
          `${path.basename(nextFile)} (Review)`,
          { renderSideBySide: getSideBySide() },
        );
      } catch {
        // File may be deleted or not found — skip it and try the next one
        const skipIndex =
          (((nextIndex + direction) % candidates.length) + candidates.length) %
          candidates.length;
        const skipFile = candidates[skipIndex];
        if (skipFile && skipFile !== nextFile) {
          const skipEntry = this._diffUris.get(skipFile);
          if (skipEntry) {
            await vscode.commands.executeCommand(
              "vscode.diff",
              skipEntry[0],
              skipEntry[1],
              `${path.basename(skipFile)} (Review)`,
              { renderSideBySide: getSideBySide() },
            );
          }
        }
      }
    } else {
      try {
        await vscode.window.showTextDocument(
          vscode.Uri.joinPath(this.gitSvc.rootUri, nextFile),
          { preview: false },
        );
      } catch {
        // file not found — silently skip
      }
    }
  }

  /** Close all diff editor tabs opened by this review. */
  async closeDiffEditors(): Promise<void> {
    const tabs = vscode.window.tabGroups.all
      .flatMap((g) => g.tabs)
      .filter((t) => {
        const input = t.input;
        if (!(input instanceof vscode.TabInputTextDiff)) return false;
        const pair = this.getDiffUris(
          resolveFilePathFromUri(input.modified, this.gitSvc.rootUri),
        );
        return (
          pair?.[0].toString() === input.original.toString() &&
          pair[1].toString() === input.modified.toString()
        );
      });
    for (const tab of tabs) {
      await vscode.window.tabGroups.close(tab);
    }
  }

  dispose(): void {
    this.clearThreads();
    // Do NOT dispose _commentController — it's shared across all DiffPanels
    for (const d of this._disposables) {
      d.dispose();
    }
    this._disposables = [];
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function escapeMarkdown(text: string): string {
  return text.replace(/</g, "\\<").replace(/>/g, "\\>");
}

/** Builds the VS Code Comment[] array for a ReviewComment + its replies */
function buildVsComments(comment: ReviewComment): vscode.Comment[] {
  const comments: vscode.Comment[] = [
    {
      body: new vscode.MarkdownString(escapeMarkdown(comment.text)),
      mode: vscode.CommentMode.Preview,
      author: { name: comment.author ?? "You" },
      contextValue: `local-reviewer-comment::${comment.id}`,
      timestamp: new Date(comment.createdAt),
    },
  ];

  for (const reply of comment.replies ?? []) {
    comments.push({
      body: new vscode.MarkdownString(escapeMarkdown(reply.text)),
      mode: vscode.CommentMode.Preview,
      author: { name: reply.author },
      timestamp: new Date(reply.createdAt),
    });
  }

  return comments;
}

/** Builds a thread label showing participants */
function buildThreadLabel(comment: ReviewComment): string {
  const authors = new Set<string>(["You"]);
  for (const r of comment.replies ?? []) {
    authors.add(r.author);
  }
  return [...authors].map((a) => `@${a}`).join(", ");
}

// ─── Scope quick-pick ─────────────────────────────────────────────────────────

export async function pickScope(
  gitSvc: GitService,
): Promise<ReviewScope | undefined> {
  type ScopeItem = vscode.QuickPickItem & {
    scope?: ReviewScope;
    needsInput?: "commit" | "commits" | "branch";
  };

  const items: ScopeItem[] = [
    {
      label: "$(git-commit) All changes",
      description: "Diff from merge base to HEAD",
      scope: { kind: "all_changes" },
    },
    {
      label: "$(git-stash) Staged changes",
      description: "git diff --cached",
      scope: { kind: "staged" },
    },
    {
      label: "$(edit) Uncommitted changes",
      description: "All working tree changes vs HEAD",
      scope: { kind: "uncommitted" },
    },
    {
      label: "$(git-commit) Pick a commit…",
      description: "Review a single commit",
      needsInput: "commit",
    },
    {
      label: "$(git-pull-request) Review multiple commits…",
      description: "One combined diff",
      needsInput: "commits",
    },
    {
      label: "$(git-branch) Pick a base branch…",
      description: "All changes vs another branch",
      needsInput: "branch",
    },
  ];

  const picked = await vscode.window.showQuickPick(items, {
    placeHolder: "What do you want to review?",
    title: "Start Review — Select Scope",
  });
  if (!picked) {
    return undefined;
  }
  if (picked.scope) {
    return picked.scope;
  }

  if (picked.needsInput === "commit") {
    return pickCommit(gitSvc);
  }

  if (picked.needsInput === "commits") return pickCommits(gitSvc);

  if (picked.needsInput === "branch") {
    const branches = await gitSvc.getBranches();
    const chosen = await vscode.window.showQuickPick(
      branches.map((b) => ({ label: b })),
      { placeHolder: "Select base branch", title: "Select Base Branch" },
    );
    if (!chosen) {
      return undefined;
    }
    return { kind: "base_branch", branch: chosen.label };
  }

  return undefined;
}

export async function pickCommit(
  gitSvc: GitService,
): Promise<ReviewScope | undefined> {
  const history = await gitSvc.getCommits().catch(() => []);
  const items: (vscode.QuickPickItem & { sha?: string })[] = [
    { label: "$(edit) Enter commit SHA…" },
  ];
  try {
    const base = await gitSvc.getBaseBranch();
    const commits = await gitSvc.getCommits(base);
    if (commits.length) {
      items.push(
        {
          label: base + "..HEAD (" + commits.length + ")",
          kind: vscode.QuickPickItemKind.Separator,
        },
        ...commits,
      );
    }
  } catch {
    // History and manual SHA entry also work without a valid base.
  }
  const listed = new Set(items.map((item) => item.sha));
  const remaining = history.filter((commit) => !listed.has(commit.sha));
  if (remaining.length)
    items.push(
      { label: "HEAD history", kind: vscode.QuickPickItemKind.Separator },
      ...remaining,
    );
  const choice = await vscode.window.showQuickPick(items, {
    title: "Review Commit",
  });
  if (!choice) return;
  const sha =
    choice.sha ??
    (
      await vscode.window.showInputBox({
        prompt: "Full or abbreviated commit SHA",
        validateInput: (value) =>
          /^[a-f0-9]{4,64}$/i.test(value.trim())
            ? null
            : "Enter a hexadecimal SHA",
      })
    )?.trim();
  if (!sha) return;
  const commit = await gitSvc.resolveCommit(sha);
  return { kind: "commit", sha: commit.sha, label: commit.label };
}

// Git lists the newest commit first. Preserve that order across filtering
// and checkbox clicks, then persist the selected chain oldest first.
export async function pickCommits(
  gitSvc: GitService,
): Promise<ReviewScope | undefined> {
  const history = await gitSvc.getCommits(undefined, true);
  if (history.length < 2) {
    void vscode.window.showInformationMessage(
      "Review Multiple Commits requires at least two commits on HEAD's first-parent history.",
    );
    return;
  }
  let items = history.map((commit) => ({ ...commit, picked: false }));
  let placeHolder = "Select consecutive commits with Space, then press Enter";
  while (true) {
    const picked = await vscode.window.showQuickPick(items, {
      title: "Review Multiple Commits — HEAD first-parent history",
      canPickMany: true,
      placeHolder,
    });
    if (!picked?.length) return;
    const selected = new Set(picked.map((item) => item.sha));
    const indices = history.flatMap((c, i) => (selected.has(c.sha) ? [i] : []));
    if (
      indices.length >= 2 &&
      indices.at(-1)! - indices[0] + 1 === indices.length
    ) {
      const shas = indices.reverse().map((i) => history[i].sha);
      return {
        kind: "commits",
        shas,
        base: await gitSvc.getCommitBase(shas[0]),
      };
    }
    placeHolder =
      "Select at least two consecutive commits. Fill any gaps or press Esc to cancel.";
    items = history.map((commit) => ({
      ...commit,
      picked: selected.has(commit.sha),
    }));
  }
}
