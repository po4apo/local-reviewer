import * as vscode from "vscode";
import * as path from "path";
import * as crypto from "crypto";
import { getGitService } from "./gitService";
import {
  GitContentProvider,
  DiffPanel,
  pickScope,
  extractDiffSnippet,
  resolveFilePathFromUri,
  getRootFsPathFromGitUri,
} from "./diffPanel";
import {
  loadSession,
  saveSession,
  clearSession,
  addComment,
  addReply,
  updateComment,
  deleteComment,
  createSession,
  resolveComment,
  toggleFileViewed,
} from "./commentStore";
import { buildOutput, buildSingleCommentOutput } from "./outputBuilder";
import {
  generateReviewPrompt,
  generateFollowUpPrompt,
  generateFullContextPrompt,
} from "./promptGenerator";
import {
  ReviewFileTreeProvider,
  RepoReviewStateForTree,
} from "./reviewFileTree";
import type { ReviewSession, ReviewComment, Reply } from "./models";

// ─── Multi-repo state ─────────────────────────────────────────────────────────

interface RepoReviewState extends RepoReviewStateForTree {
  readonly rootUri: vscode.Uri;
  readonly jsonPath: string;
  session: ReviewSession | null;
  diffPanel: DiffPanel | null;
  gitSvc: import("./gitService").GitService | null;
  contentProvider: GitContentProvider | null;
}

const _repos = new Map<string, RepoReviewState>(); // key = rootUri.toString()
let _contentProviderRegistered = false;
let _commentController: vscode.CommentController | null = null;
let _fileTreeProvider: ReviewFileTreeProvider | null = null;
let _statusBar: vscode.StatusBarItem | null = null;
let _log: vscode.OutputChannel | null = null;

function log(msg: string): void {
  console.log(`[local-reviewer] ${msg}`);
  _log?.appendLine(`${new Date().toISOString()} ${msg}`);
}

// ─── Repo resolution ──────────────────────────────────────────────────────────

/** Async version — used by commands that can await a quick-pick. */
async function getActiveStateAsync(): Promise<RepoReviewState | undefined> {
  const match = _matchActiveEditorRepo();
  if (match) {
    log(
      `getActiveState: matched active editor → ${path.basename(match.rootUri.fsPath)}`,
    );
    return match;
  }
  // Also try the git-scheme URI (left side of diff editor)
  const activeUri = vscode.window.activeTextEditor?.document.uri;
  if (activeUri && activeUri.scheme !== "file") {
    const uriMatch = getStateForUri(activeUri);
    if (uriMatch) {
      log(
        `getActiveState: matched git-scheme uri → ${path.basename(uriMatch.rootUri.fsPath)}`,
      );
      return uriMatch;
    }
  }
  if (_repos.size === 1) {
    const s = [..._repos.values()][0];
    log(
      `getActiveState: single repo shortcut → ${path.basename(s.rootUri.fsPath)}`,
    );
    return s;
  }
  // Last resort: if exactly one repo has an active review, use it
  const activeReviews = [..._repos.values()].filter((s) => s.session !== null);
  if (activeReviews.length === 1) {
    log(
      `getActiveState: single active review → ${path.basename(activeReviews[0].rootUri.fsPath)}`,
    );
    return activeReviews[0];
  }
  log(`getActiveState: ${_repos.size} repos, showing quick-pick`);
  return pickRepoState();
}

/** Sync version — not used currently but kept for future sync contexts. */
// function getActiveState(): RepoReviewState | undefined { ... }

function _matchActiveEditorRepo(): RepoReviewState | undefined {
  const activeUri = vscode.window.activeTextEditor?.document.uri;
  if (!activeUri) return undefined;
  // file:// — match by path prefix
  if (activeUri.scheme === "file") {
    const sorted = [..._repos.values()].sort(
      (a, b) => b.rootUri.fsPath.length - a.rootUri.fsPath.length,
    );
    for (const s of sorted) {
      if (activeUri.fsPath.startsWith(s.rootUri.fsPath + path.sep)) return s;
    }
  }
  // local-reviewer-git:// — match by encoded rootUri
  if (activeUri.scheme === "local-reviewer-git") {
    const root = getRootFsPathFromGitUri(activeUri);
    if (root) {
      for (const s of _repos.values()) {
        if (s.rootUri.fsPath === root) return s;
      }
    }
  }
  return undefined;
}

function getStateForUri(uri: vscode.Uri): RepoReviewState | undefined {
  const sorted = [..._repos.values()].sort(
    (a, b) => b.rootUri.fsPath.length - a.rootUri.fsPath.length,
  );
  for (const s of sorted) {
    if (
      uri.scheme === "file" &&
      uri.fsPath.startsWith(s.rootUri.fsPath + path.sep)
    ) {
      log(`getStateForUri: ${uri.fsPath} → ${path.basename(s.rootUri.fsPath)}`);
      return s;
    }
    if (uri.scheme === "local-reviewer-git") {
      const root = getRootFsPathFromGitUri(uri);
      if (root && root === s.rootUri.fsPath) {
        log(
          `getStateForUri: git-scheme root=${root} → ${path.basename(s.rootUri.fsPath)}`,
        );
        return s;
      }
    }
  }
  if (_repos.size === 1) {
    const s = [..._repos.values()][0];
    log(
      `getStateForUri: fallback single repo → ${path.basename(s.rootUri.fsPath)}`,
    );
    return s;
  }
  log(`getStateForUri: no match for ${uri.scheme}:${uri.fsPath}`);
  return undefined;
}

async function pickRepoState(): Promise<RepoReviewState | undefined> {
  const items = [..._repos.values()]
    .filter((s) => s.gitSvc)
    .map((s) => ({
      label: path.basename(s.rootUri.fsPath),
      description: s.rootUri.fsPath,
      state: s,
    }));
  if (!items.length) return undefined;
  if (items.length === 1) return items[0].state;
  const pick = await vscode.window.showQuickPick(items, {
    placeHolder: "Select repository",
  });
  return pick?.state;
}

/** Find the repo state that owns a given comment ID. */
function getStateForCommentId(commentId: string): RepoReviewState | undefined {
  for (const s of _repos.values()) {
    if (s.session?.comments.some((c) => c.id === commentId)) {
      log(
        `getStateForCommentId: ${commentId} → ${path.basename(s.rootUri.fsPath)}`,
      );
      return s;
    }
  }
  log(`getStateForCommentId: comment ${commentId} not found in any repo`);
  return undefined;
}

function updateStatusBar(): void {
  if (!_statusBar) return;
  const active = [..._repos.values()].filter((s) => s.session);
  if (!active.length) {
    _statusBar.hide();
    vscode.commands.executeCommand(
      "setContext",
      "local-reviewer:reviewActive",
      false,
    );
    return;
  }
  vscode.commands.executeCommand(
    "setContext",
    "local-reviewer:reviewActive",
    true,
  );
  const totalUnresolved = active.reduce(
    (n, s) => n + s.session!.comments.filter((c) => !c.resolved).length,
    0,
  );
  const totalViewed = active.reduce(
    (n, s) => n + (s.session!.viewedFiles?.length ?? 0),
    0,
  );
  const totalFiles = active.reduce(
    (n, s) => n + (s.diffPanel?.openedFiles.length ?? 0),
    0,
  );
  const parts: string[] = [];
  if (totalUnresolved > 0)
    parts.push(`${totalUnresolved} comment${totalUnresolved === 1 ? "" : "s"}`);
  if (totalFiles > 0) parts.push(`${totalViewed}/${totalFiles} files`);
  _statusBar.text = `$(comment) ${parts.join(" · ") || "Review active"}`;
  _statusBar.tooltip = "Local Reviewer — click to submit";
  _statusBar.command = "local-reviewer.submitReview";
  _statusBar.show();
}

// ─── Session write-through ────────────────────────────────────────────────────

// Tracks json paths currently being written by us — suppresses session watcher
const _selfWriting = new Set<string>();
// Debounce timers per path to handle multiple rapid writes
const _selfWritingTimers = new Map<string, ReturnType<typeof setTimeout>>();

function saveSessionGuarded(session: ReviewSession, jsonPath: string): void {
  // Cancel any pending clear, extend the window
  const existing = _selfWritingTimers.get(jsonPath);
  if (existing) clearTimeout(existing);
  _selfWriting.add(jsonPath);
  saveSession(session, jsonPath);
  const timer = setTimeout(() => {
    _selfWriting.delete(jsonPath);
    _selfWritingTimers.delete(jsonPath);
  }, 1000);
  _selfWritingTimers.set(jsonPath, timer);
}

function mutateSession(
  state: RepoReviewState,
  fn: (s: ReviewSession) => ReviewSession,
): void {
  if (!state.session) {
    log(
      `mutateSession: no session for ${path.basename(state.rootUri.fsPath)}, skipping`,
    );
    return;
  }
  state.session = fn(state.session);
  saveSessionGuarded(state.session, state.jsonPath);
  log(
    `mutateSession: saved ${state.session.comments.length} comments for ${path.basename(state.rootUri.fsPath)}`,
  );
  updateStatusBar();
  _fileTreeProvider?.update(_repos);
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

async function ensureAgentDirs(workspaceRoot: string): Promise<void> {
  const fs = require("fs");
  const p = require("path");
  const dirs = [
    p.join(workspaceRoot, "tmp", "agent-comments"),
    p.join(workspaceRoot, "tmp", "agent-replies"),
  ];
  for (const dir of dirs) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

async function ensureTmpGitignored(workspaceRoot: string): Promise<void> {
  const gitignorePath = path.join(workspaceRoot, ".gitignore");
  try {
    const doc = await vscode.workspace.openTextDocument(gitignorePath);
    if (doc.getText().includes("tmp/")) return;
    const edit = new vscode.WorkspaceEdit();
    const end = doc.lineAt(doc.lineCount - 1).range.end;
    edit.insert(vscode.Uri.file(gitignorePath), end, "\ntmp/\n");
    await vscode.workspace.applyEdit(edit);
  } catch {
    /* fine */
  }
}

// ─── Per-repo watchers ────────────────────────────────────────────────────────

function setupWatchers(
  rootUri: vscode.Uri,
  state: RepoReviewState,
  context: vscode.ExtensionContext,
): void {
  const workspaceRoot = rootUri.fsPath;
  const repliesDir = path.join(workspaceRoot, "tmp", "agent-replies");
  const commentsDir = path.join(workspaceRoot, "tmp", "agent-comments");

  // ── Session file watcher (reactive sync when json deleted/changed externally)
  const sessionWatcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(rootUri, "tmp/local-review.json"),
  );

  const syncSessionFromDisk = () => {
    if (_selfWriting.has(state.jsonPath)) {
      log(
        `session-watcher: ignoring self-write for ${path.basename(rootUri.fsPath)}`,
      );
      return;
    }
    const onDisk = loadSession(state.jsonPath);
    if (!onDisk && state.session) {
      log(
        `session-watcher: json deleted for ${path.basename(rootUri.fsPath)}, clearing`,
      );
      state.diffPanel?.clearThreads();
      state.session = null;
      _fileTreeProvider?.update(_repos);
      updateStatusBar();
    } else if (
      onDisk &&
      JSON.stringify(onDisk) !== JSON.stringify(state.session)
    ) {
      log(
        `session-watcher: json changed for ${path.basename(rootUri.fsPath)}, reloading`,
      );
      state.session = onDisk;
      state.diffPanel?.clearThreads();
      if (state.diffPanel) {
        state.diffPanel.openDiffEditors(onDisk.scope).then(() => {
          state.diffPanel!.attachCommentThreads(onDisk);
          _fileTreeProvider?.update(_repos);
          updateStatusBar();
        });
      } else {
        _fileTreeProvider?.update(_repos);
        updateStatusBar();
      }
    }
  };

  sessionWatcher.onDidChange(syncSessionFromDisk);
  sessionWatcher.onDidCreate(syncSessionFromDisk);
  sessionWatcher.onDidDelete(() => {
    if (_selfWriting.has(state.jsonPath)) return;
    if (state.session) {
      log(
        `session-watcher: json deleted for ${path.basename(rootUri.fsPath)}, clearing`,
      );
      state.diffPanel?.clearThreads();
      state.session = null;
      _fileTreeProvider?.update(_repos);
      updateStatusBar();
    }
  });
  context.subscriptions.push(sessionWatcher);

  // ── Reply watcher ─────────────────────────────────────────────────────────
  const replyWatcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(rootUri, "tmp/agent-replies/*.json"),
  );

  let _pendingReplyCount = 0;
  let _batchTimer: ReturnType<typeof setTimeout> | null = null;
  const flushReplyNotification = () => {
    if (_pendingReplyCount === 0) return;
    const n = _pendingReplyCount;
    _pendingReplyCount = 0;
    vscode.window.showInformationMessage(
      `Local Reviewer: Agent replied to ${n} comment${n === 1 ? "" : "s"}.`,
    );
  };

  const processReplyFile = (uri: vscode.Uri) => {
    try {
      if (!state.session) return;
      const filePath = uri.fsPath;
      const raw = require("fs").readFileSync(filePath, "utf8");
      const parsed = JSON.parse(raw) as { commentId?: string; text?: string };
      if (!parsed.commentId || !parsed.text) {
        log(`agent-reply: invalid ${filePath}`);
        return;
      }
      const reply: Reply = {
        author: "Agent",
        text: parsed.text,
        createdAt: Date.now(),
      };
      mutateSession(state, (s) => addReply(s, parsed.commentId!, reply));
      if (state.diffPanel) {
        const comment = state.session?.comments.find(
          (c) => c.id === parsed.commentId,
        );
        if (comment) state.diffPanel.updateThread(parsed.commentId!, comment);
      }
      require("fs").unlinkSync(filePath);
      _pendingReplyCount++;
      if (_batchTimer) clearTimeout(_batchTimer);
      _batchTimer = setTimeout(flushReplyNotification, 800);
    } catch (err) {
      log(`agent-reply: ERROR — ${String(err)}`);
    }
  };

  try {
    const fs = require("fs");
    if (fs.existsSync(repliesDir)) {
      const files: string[] = fs.readdirSync(repliesDir);
      for (const f of files) {
        if (f.endsWith(".json"))
          processReplyFile(vscode.Uri.file(path.join(repliesDir, f)));
      }
    }
  } catch (err) {
    log(`agent-reply startup scan: ERROR — ${String(err)}`);
  }

  replyWatcher.onDidCreate(processReplyFile);
  replyWatcher.onDidChange(processReplyFile);
  context.subscriptions.push(replyWatcher);

  // ── Comment watcher ───────────────────────────────────────────────────────
  const commentWatcher = vscode.workspace.createFileSystemWatcher(
    new vscode.RelativePattern(rootUri, "tmp/agent-comments/*.json"),
  );

  const _debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();

  const processCommentFile = (fileUri: vscode.Uri) => {
    const key = fileUri.fsPath;
    const existing = _debounceTimers.get(key);
    if (existing) clearTimeout(existing);
    _debounceTimers.set(
      key,
      setTimeout(() => {
        _debounceTimers.delete(key);
        processCommentFileImmediate(fileUri);
      }, 2000),
    );
  };

  const processCommentFileImmediate = (fileUri: vscode.Uri) => {
    try {
      if (!state.session || !state.diffPanel) return;
      const filePath = fileUri.fsPath;
      const fs = require("fs");
      const raw = fs.readFileSync(filePath, "utf8");
      const parsed = JSON.parse(raw) as {
        filePath?: string;
        lineNumber?: number;
        text?: string;
      };
      if (
        !parsed.filePath ||
        typeof parsed.lineNumber !== "number" ||
        !parsed.text
      ) {
        log(`agent-comment: invalid ${filePath}`);
        return;
      }
      const comment: ReviewComment = {
        id: crypto.randomUUID(),
        author: "Agent",
        filePath: parsed.filePath,
        lineNumber: parsed.lineNumber,
        diffSnippet: extractDiffSnippet(
          state.diffPanel.rawDiff,
          parsed.filePath,
          parsed.lineNumber,
        ),
        text: parsed.text,
        createdAt: Date.now(),
        replies: [],
      };
      mutateSession(state, (s) => addComment(s, comment));
      const diffEntry = state.diffPanel.getDiffUris(parsed.filePath);
      const uri = diffEntry
        ? diffEntry[1]
        : vscode.Uri.joinPath(state.diffPanel.gitSvc.rootUri, parsed.filePath);
      const thread = state.diffPanel.commentController.createCommentThread(
        uri,
        new vscode.Range(comment.lineNumber, 0, comment.lineNumber, 0),
        [],
      );
      state.diffPanel.sealThread(thread, comment);
      fs.unlinkSync(filePath);
      vscode.window.showInformationMessage(
        `Local Reviewer: Agent commented on ${parsed.filePath}:${parsed.lineNumber + 1}`,
      );
    } catch (err) {
      log(`agent-comment: ERROR — ${String(err)}`);
    }
  };

  try {
    const fs = require("fs");
    if (fs.existsSync(commentsDir)) {
      const files: string[] = fs.readdirSync(commentsDir);
      for (const f of files) {
        if (f.endsWith(".json"))
          processCommentFileImmediate(
            vscode.Uri.file(path.join(commentsDir, f)),
          );
      }
    }
  } catch (err) {
    log(`agent-comment startup scan: ERROR — ${String(err)}`);
  }

  commentWatcher.onDidCreate(processCommentFile);
  commentWatcher.onDidChange(processCommentFile);
  context.subscriptions.push(commentWatcher);
}

// ─── Per-repo init ────────────────────────────────────────────────────────────

async function initRepoState(
  rootUri: vscode.Uri,
  context: vscode.ExtensionContext,
): Promise<void> {
  const key = rootUri.toString();
  if (_repos.has(key)) return;
  const jsonPath = path.join(rootUri.fsPath, "tmp", "local-review.json");
  const state: RepoReviewState = {
    rootUri,
    jsonPath,
    session: null,
    diffPanel: null,
    gitSvc: null,
    contentProvider: null,
  };
  _repos.set(key, state);

  await ensureTmpGitignored(rootUri.fsPath);
  await ensureAgentDirs(rootUri.fsPath);

  getGitService(log, rootUri)
    .then((gitSvc) => {
      if (!gitSvc) {
        log(`initRepoState: no git for ${rootUri.fsPath}`);
        return;
      }
      // Skip if the resolved git repo root doesn't match the workspace folder.
      // This happens when a folder is a subdirectory of a larger git repo —
      // we don't want to create duplicate/wrong state for it.
      if (gitSvc.rootUri.fsPath !== rootUri.fsPath) {
        log(
          `initRepoState: skipping ${path.basename(rootUri.fsPath)} — git root is ${gitSvc.rootUri.fsPath}`,
        );
        _repos.delete(key); // remove the placeholder we added
        return;
      }
      log(`initRepoState: git ready for ${path.basename(rootUri.fsPath)}`);
      const cp = new GitContentProvider(gitSvc);
      if (!_contentProviderRegistered) {
        log(`initRepoState: registering delegating content provider`);
        const delegatingProvider: vscode.TextDocumentContentProvider = {
          provideTextDocumentContent(uri: vscode.Uri): Promise<string> {
            const rootFsPath = getRootFsPathFromGitUri(uri);
            for (const s of _repos.values()) {
              if (s.contentProvider && s.rootUri.fsPath === rootFsPath) {
                return s.contentProvider.provideTextDocumentContent(uri);
              }
            }
            log(
              `delegatingProvider: no match for root=${rootFsPath}, using fallback`,
            );
            const first = [..._repos.values()].find((s) => s.contentProvider);
            return (
              first?.contentProvider?.provideTextDocumentContent(uri) ??
              Promise.resolve("")
            );
          },
        };
        context.subscriptions.push(
          vscode.workspace.registerTextDocumentContentProvider(
            "local-reviewer-git",
            delegatingProvider,
          ),
        );
        _contentProviderRegistered = true;
      }
      context.subscriptions.push(cp);
      state.gitSvc = gitSvc;
      state.contentProvider = cp;
      state.diffPanel = new DiffPanel(gitSvc, cp, _commentController!);
      context.subscriptions.push(state.diffPanel);

      const existing = loadSession(jsonPath);
      if (existing) {
        state.session = existing;
        log(
          `initRepoState: restoring ${existing.comments.length} comments for ${path.basename(rootUri.fsPath)}, scope=${existing.scope.kind}`,
        );
        state.diffPanel
          .openDiffEditors(existing.scope)
          .then(() => {
            const fileCount = state.diffPanel!.openedFiles.length;
            log(
              `initRepoState: openDiffEditors done — ${fileCount} files for ${path.basename(rootUri.fsPath)}`,
            );
            state.diffPanel!.attachCommentThreads(state.session!);
            log(
              `initRepoState: attachCommentThreads done — ${existing.comments.length} threads for ${path.basename(rootUri.fsPath)}`,
            );
            _fileTreeProvider?.update(_repos);
            updateStatusBar();
            if (existing.comments.length) {
              vscode.window.showInformationMessage(
                `Local Reviewer: Restored ${existing.comments.length} comment(s) for ${path.basename(rootUri.fsPath)}.`,
              );
            }
          })
          .catch((err) =>
            log(`initRepoState: openDiffEditors ERROR — ${String(err)}`),
          );
      } else {
        log(
          `initRepoState: no session found for ${path.basename(rootUri.fsPath)}`,
        );
      }

      setupWatchers(rootUri, state, context);
      _fileTreeProvider?.update(_repos);
      updateStatusBar();
    })
    .catch((err) => log(`initRepoState error: ${String(err)}`));
}

// ─── Activation ───────────────────────────────────────────────────────────────

export async function activate(
  context: vscode.ExtensionContext,
): Promise<void> {
  _log = vscode.window.createOutputChannel("Local Reviewer");
  context.subscriptions.push(_log);
  log("activating");

  _statusBar = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Left,
    10,
  );
  context.subscriptions.push(_statusBar);

  // Single shared CommentController — prevents multiple "Local Reviewer" entries
  // in the comment picker when multiple repos are open simultaneously.
  _commentController = vscode.comments.createCommentController(
    "local-reviewer",
    "Local Reviewer",
  );
  _commentController.commentingRangeProvider = {
    provideCommentingRanges: (
      document: vscode.TextDocument,
    ): vscode.Range[] => {
      // Always allow on our git scheme (left/old side of any diff)
      if (document.uri.scheme === "local-reviewer-git") {
        return [new vscode.Range(0, 0, Math.max(document.lineCount - 1, 0), 0)];
      }
      // On file:// scheme, only allow on files that belong to an active review
      if (document.uri.scheme === "file") {
        for (const state of _repos.values()) {
          if (!state.diffPanel) continue;
          const rootFsPath =
            state.gitSvc?.rootUri.fsPath ?? state.rootUri.fsPath;
          const isInReview = state.diffPanel.openedFiles.some(
            (f) => document.uri.fsPath === path.join(rootFsPath, f),
          );
          if (isInReview) {
            return [
              new vscode.Range(0, 0, Math.max(document.lineCount - 1, 0), 0),
            ];
          }
        }
      }
      return [];
    },
  };
  context.subscriptions.push(_commentController);

  _fileTreeProvider = new ReviewFileTreeProvider();
  vscode.commands.executeCommand("setContext", "local-reviewer:treeMode", true);
  context.subscriptions.push(
    _fileTreeProvider.createView(),
    _fileTreeProvider,

    vscode.commands.registerCommand(
      "local-reviewer.openFileDiff",
      async (filePath: string, repoKey?: string) => {
        const state = repoKey
          ? (_repos.get(repoKey) ?? (await getActiveStateAsync()))
          : await getActiveStateAsync();
        log(
          `openFileDiff: filePath=${filePath} repoKey=${repoKey} state=${!!state} diffPanel=${!!state?.diffPanel} session=${!!state?.session} openedFiles=${state?.diffPanel?.openedFiles.length ?? 0}`,
        );
        if (!state?.diffPanel) return;

        const diffEntry = state.diffPanel.getDiffUris(filePath);
        log(`openFileDiff: diffEntry=${!!diffEntry} for ${filePath}`);
        if (diffEntry) {
          await vscode.commands.executeCommand(
            "vscode.diff",
            diffEntry[0],
            diffEntry[1],
            `${path.basename(filePath)} (Review)`,
          );
        }
      },
    ),

    vscode.commands.registerCommand(
      "local-reviewer.focusFileTree",
      async () => {
        await _fileTreeProvider?.focus();
      },
    ),
  );

  // Init all workspace folders
  for (const folder of vscode.workspace.workspaceFolders ?? []) {
    initRepoState(folder.uri, context).catch((err) =>
      log(`initRepoState error: ${String(err)}`),
    );
  }

  // Watch for workspace folder add/remove
  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders((e) => {
      for (const added of e.added) {
        initRepoState(added.uri, context).catch((err) =>
          log(`initRepoState error: ${String(err)}`),
        );
      }
      for (const removed of e.removed) {
        const state = _repos.get(removed.uri.toString());
        state?.diffPanel?.dispose();
        _repos.delete(removed.uri.toString());
        _fileTreeProvider?.update(_repos);
        updateStatusBar();
      }
    }),
  );

  context.subscriptions.push(
    // ── Start Review ──────────────────────────────────────────────────────
    vscode.commands.registerCommand("local-reviewer.startReview", async () => {
      const state = await getActiveStateAsync();
      if (!state?.diffPanel) {
        vscode.window.showErrorMessage(
          "Local Reviewer: No git repository found.",
        );
        return;
      }
      let scope = state.session?.scope;
      if (!scope) {
        scope = await pickScope(state.diffPanel.gitSvc);
        if (!scope) return;
      }
      log(
        `startReview: repo=${path.basename(state.rootUri.fsPath)} scope=${JSON.stringify(scope)}`,
      );
      if (state.session) {
        state.session = { ...state.session, scope };
        saveSessionGuarded(state.session, state.jsonPath);
      } else {
        state.session = createSession(scope);
        saveSessionGuarded(state.session, state.jsonPath);
      }
      updateStatusBar();
      await state.diffPanel.openDiffEditors(scope);
      log(
        `startReview: openDiffEditors done — ${state.diffPanel.openedFiles.length} files for ${path.basename(state.rootUri.fsPath)}`,
      );
      state.diffPanel.attachCommentThreads(state.session);
      const fileStatuses = state.diffPanel.parseFileStatuses();
      state.session = { ...state.session, fileStatuses };
      saveSessionGuarded(state.session, state.jsonPath);
      _fileTreeProvider?.update(_repos);
      await _fileTreeProvider?.focus();
    }),

    // ── Quick Agent Review ────────────────────────────────────────────────
    vscode.commands.registerCommand(
      "local-reviewer.quickAgentReview",
      async () => {
        try {
          const state = await getActiveStateAsync();
          if (!state?.diffPanel) {
            vscode.window.showErrorMessage(
              "Local Reviewer: No git repository found.",
            );
            return;
          }
          const scope = { kind: "all_changes" as const };
          if (state.session) {
            state.session = { ...state.session, scope };
            saveSessionGuarded(state.session, state.jsonPath);
          } else {
            state.session = createSession(scope);
            saveSessionGuarded(state.session, state.jsonPath);
          }
          updateStatusBar();
          await state.diffPanel.openDiffEditors(scope);
          state.diffPanel.attachCommentThreads(state.session);
          _fileTreeProvider?.update(_repos);
          const [guidelines, baseBranch] = await Promise.all([
            (async () => {
              try {
                return require("fs").readFileSync(
                  path.join(
                    state.rootUri.fsPath,
                    "tmp",
                    "review-guidelines.md",
                  ),
                  "utf8",
                ) as string;
              } catch {
                return null;
              }
            })(),
            state.diffPanel.gitSvc.getBaseBranch(),
          ]);
          const prompt = generateFullContextPrompt(
            state.diffPanel.rawDiff,
            scope,
            guidelines,
            state.rootUri.fsPath,
            baseBranch,
            path.basename(state.rootUri.fsPath),
            state.session,
          );
          await ensureAgentDirs(state.rootUri.fsPath);
          await vscode.env.clipboard.writeText(prompt);
          vscode.window.showInformationMessage(
            "Local Reviewer: Review prompt copied — paste into your agent.",
          );
        } catch (err) {
          log(`quickAgentReview: ERROR — ${String(err)}`);
          vscode.window.showErrorMessage(
            `Local Reviewer: Quick Agent Review failed — ${String(err)}`,
          );
        }
      },
    ),

    // ── New Review ────────────────────────────────────────────────────────
    vscode.commands.registerCommand("local-reviewer.newReview", async () => {
      const state = await getActiveStateAsync();
      if (!state?.diffPanel) {
        vscode.window.showErrorMessage(
          "Local Reviewer: No git repository found.",
        );
        return;
      }
      if (state.session && state.session.comments.length > 0) {
        const confirm = await vscode.window.showWarningMessage(
          `Discard ${state.session.comments.length} comment(s) and start a new review?`,
          { modal: true },
          "Start New",
        );
        if (confirm !== "Start New") return;
      }
      state.session = null;
      state.diffPanel.clearThreads();
      await state.diffPanel.closeDiffEditors();
      clearSession(state.jsonPath);
      updateStatusBar();
      _fileTreeProvider?.update(_repos);
      const scope = await pickScope(state.diffPanel.gitSvc);
      if (!scope) return;
      state.session = createSession(scope);
      saveSessionGuarded(state.session, state.jsonPath);
      updateStatusBar();
      await state.diffPanel.openDiffEditors(scope);
      state.diffPanel.attachCommentThreads(state.session);
      _fileTreeProvider?.update(_repos);
    }),

    // ── Save Comment ──────────────────────────────────────────────────────
    vscode.commands.registerCommand(
      "local-reviewer.saveComment",
      (reply: vscode.CommentReply) => {
        try {
          if (!reply?.thread || typeof reply.text !== "string") {
            log("saveComment: malformed reply");
            return;
          }
          const state = getStateForUri(reply.thread.uri);
          if (!state?.session || !state.diffPanel) {
            log(
              `saveComment: no state/session/diffPanel for uri=${reply.thread.uri.toString()}`,
            );
            return;
          }
          const text = reply.text.trim();
          if (!text) {
            log("saveComment: empty text");
            return;
          }
          const thread = reply.thread;
          const existingCommentId =
            state.diffPanel.getCommentIdForThread(thread);
          log(
            `saveComment: repo=${path.basename(state.rootUri.fsPath)} existingCommentId=${existingCommentId ?? "none"} uri=${thread.uri.scheme}:${thread.uri.fsPath}`,
          );
          if (existingCommentId) {
            const replyObj: Reply = {
              author: "You",
              text,
              createdAt: Date.now(),
            };
            mutateSession(state, (s) =>
              addReply(s, existingCommentId, replyObj),
            );
            const updatedComment = state.session?.comments.find(
              (c) => c.id === existingCommentId,
            );
            if (updatedComment)
              state.diffPanel.updateThread(existingCommentId, updatedComment);
          } else {
            const relPath = resolveFilePathFromUri(
              thread.uri,
              state.diffPanel.gitSvc.rootUri,
            );
            const lineNumber = thread.range?.start.line ?? 0;
            log(
              `saveComment: new comment relPath=${relPath} line=${lineNumber} openedFiles=${state.diffPanel.openedFiles.length}`,
            );
            const comment: ReviewComment = {
              id: crypto.randomUUID(),
              filePath: relPath,
              lineNumber,
              diffSnippet: extractDiffSnippet(
                state.diffPanel.rawDiff,
                relPath,
                lineNumber,
              ),
              text,
              createdAt: Date.now(),
              replies: [],
            };
            mutateSession(state, (s) => addComment(s, comment));
            state.diffPanel.sealThread(thread, comment);
          }
        } catch (err) {
          log(`saveComment: ERROR — ${String(err)}`);
          vscode.window.showErrorMessage(
            `Local Reviewer: Failed to save comment — ${String(err)}`,
          );
        }
      },
    ),

    vscode.commands.registerCommand(
      "local-reviewer.editComment",
      (vsComment: vscode.Comment) => {
        try {
          vsComment.mode = vscode.CommentMode.Editing;
        } catch (err) {
          log(`editComment: ERROR — ${String(err)}`);
        }
      },
    ),

    vscode.commands.registerCommand(
      "local-reviewer.saveEditedComment",
      (vsComment: vscode.Comment) => {
        try {
          const commentId = vsComment?.contextValue?.split("::")[1];
          if (!commentId) return;
          const state = getStateForCommentId(commentId);
          if (!state?.session || !state.diffPanel) return;
          const newText =
            typeof vsComment.body === "string"
              ? vsComment.body.trim()
              : (vsComment.body as vscode.MarkdownString).value.trim();
          if (!newText) return;
          mutateSession(state, (s) => updateComment(s, commentId, newText));
          vsComment.body = new vscode.MarkdownString(newText);
          vsComment.mode = vscode.CommentMode.Preview;
          const updatedComment = state.session?.comments.find(
            (c) => c.id === commentId,
          );
          if (updatedComment)
            state.diffPanel.updateThread(commentId, updatedComment);
        } catch (err) {
          log(`saveEditedComment: ERROR — ${String(err)}`);
        }
      },
    ),

    vscode.commands.registerCommand(
      "local-reviewer.cancelEdit",
      (vsComment: vscode.Comment) => {
        try {
          vsComment.mode = vscode.CommentMode.Preview;
        } catch (err) {
          log(`cancelEdit: ERROR — ${String(err)}`);
        }
      },
    ),

    vscode.commands.registerCommand(
      "local-reviewer.deleteComment",
      (vsComment: vscode.Comment) => {
        try {
          const commentId = vsComment?.contextValue?.split("::")[1];
          if (!commentId) return;
          const state = getStateForCommentId(commentId);
          if (!state?.session || !state.diffPanel) return;
          mutateSession(state, (s) => deleteComment(s, commentId));
          state.diffPanel.removeThread(commentId);
        } catch (err) {
          log(`deleteComment: ERROR — ${String(err)}`);
        }
      },
    ),

    vscode.commands.registerCommand(
      "local-reviewer.copySingleComment",
      async (vsComment: vscode.Comment) => {
        try {
          const commentId = vsComment?.contextValue?.split("::")[1];
          if (!commentId) return;
          const state = getStateForCommentId(commentId);
          if (!state?.session) return;
          const comment = commentId
            ? state.session.comments.find((c) => c.id === commentId)
            : undefined;
          if (!comment) {
            vscode.window.showInformationMessage("No comment found.");
            return;
          }
          await vscode.env.clipboard.writeText(
            buildSingleCommentOutput(comment),
          );
          vscode.window.showInformationMessage(
            "Local Reviewer: Comment copied to clipboard.",
          );
        } catch (err) {
          log(`copySingleComment: ERROR — ${String(err)}`);
        }
      },
    ),

    vscode.commands.registerCommand(
      "local-reviewer.resolveComment",
      (vsComment: vscode.Comment) => {
        try {
          const commentId = vsComment?.contextValue?.split("::")[1];
          if (!commentId) return;
          const state = getStateForCommentId(commentId);
          if (!state?.session) return;
          mutateSession(state, (s) => resolveComment(s, commentId, true));
          state.diffPanel?.resolveThread(commentId);
        } catch (err) {
          log(`resolveComment: ERROR — ${String(err)}`);
        }
      },
    ),

    vscode.commands.registerCommand(
      "local-reviewer.unresolveComment",
      (vsComment: vscode.Comment) => {
        try {
          const commentId = vsComment?.contextValue?.split("::")[1];
          if (!commentId) return;
          const state = getStateForCommentId(commentId);
          if (!state?.session || !state.diffPanel) return;
          mutateSession(state, (s) => resolveComment(s, commentId, false));
          const updatedComment = state.session?.comments.find(
            (c) => c.id === commentId,
          );
          if (updatedComment)
            state.diffPanel.updateThread(commentId, updatedComment);
        } catch (err) {
          log(`unresolveComment: ERROR — ${String(err)}`);
        }
      },
    ),

    vscode.commands.registerCommand(
      "local-reviewer.toggleFileViewed",
      async (item?: { filePath?: string; repoKey?: string }) => {
        try {
          const state = item?.repoKey
            ? (_repos.get(item.repoKey) ?? (await getActiveStateAsync()))
            : await getActiveStateAsync();
          if (!state?.session) return;
          let filePath = item?.filePath;
          if (!filePath) {
            const activeUri = vscode.window.activeTextEditor?.document.uri;
            if (activeUri?.scheme === "file" && state.rootUri) {
              const root = state.rootUri.fsPath;
              if (activeUri.fsPath.startsWith(root + path.sep)) {
                filePath = activeUri.fsPath.slice(root.length + 1);
              }
            }
          }
          if (!filePath) return;
          mutateSession(state, (s) => toggleFileViewed(s, filePath!));
        } catch (err) {
          log(`toggleFileViewed: ERROR — ${String(err)}`);
        }
      },
    ),

    vscode.commands.registerCommand("local-reviewer.submitReview", async () => {
      const state = await getActiveStateAsync();
      if (!state?.session) {
        vscode.window.showInformationMessage(
          'No active review. Run "Start Review" first.',
        );
        return;
      }
      const baseBranch = await state.diffPanel?.gitSvc.getBaseBranch();
      const output = buildOutput(
        state.session,
        "",
        baseBranch,
        path.basename(state.rootUri.fsPath),
      );
      await vscode.env.clipboard.writeText(output);
      const n = state.session.comments.length;
      vscode.window.showInformationMessage(
        `Local Reviewer: Copied to clipboard (${n} comment${n === 1 ? "" : "s"})`,
      );
    }),

    vscode.commands.registerCommand("local-reviewer.exportReview", async () => {
      const state = await getActiveStateAsync();
      if (!state?.session) {
        vscode.window.showInformationMessage(
          'No active review. Run "Start Review" first.',
        );
        return;
      }
      const baseBranch = await state.diffPanel?.gitSvc.getBaseBranch();
      const output = buildOutput(
        state.session,
        "",
        baseBranch,
        path.basename(state.rootUri.fsPath),
      );
      const ts = new Date().toISOString().replace(/[:.]/g, "-");
      const filePath = path.join(
        state.rootUri.fsPath,
        "tmp",
        `review-${ts}.md`,
      );
      try {
        const uri = vscode.Uri.file(filePath);
        await vscode.workspace.fs.writeFile(uri, Buffer.from(output, "utf8"));
        const open = await vscode.window.showInformationMessage(
          `Local Reviewer: Exported to ${path.relative(state.rootUri.fsPath, filePath)}`,
          "Open File",
        );
        if (open === "Open File") await vscode.window.showTextDocument(uri);
      } catch (err) {
        vscode.window.showErrorMessage(
          `Local Reviewer: Export failed — ${String(err)}`,
        );
      }
    }),

    vscode.commands.registerCommand(
      "local-reviewer.nextChangedFile",
      async () => {
        const state = await getActiveStateAsync();
        if (!state?.diffPanel) {
          vscode.window.showInformationMessage(
            'No active review. Run "Start Review" first.',
          );
          return;
        }
        await state.diffPanel.goToNextFile(state.session?.viewedFiles);
      },
    ),

    vscode.commands.registerCommand(
      "local-reviewer.previousChangedFile",
      async () => {
        const state = await getActiveStateAsync();
        if (!state?.diffPanel) {
          vscode.window.showInformationMessage(
            'No active review. Run "Start Review" first.',
          );
          return;
        }
        await state.diffPanel.goToPrevFile(state.session?.viewedFiles);
      },
    ),

    vscode.commands.registerCommand(
      "local-reviewer.copyReviewPrompt",
      async () => {
        try {
          const state = await getActiveStateAsync();
          if (!state?.diffPanel || !state.session) {
            vscode.window.showInformationMessage(
              'No active review. Run "Start Review" first.',
            );
            return;
          }
          await ensureAgentDirs(state.rootUri.fsPath);
          const baseBranch = await state.diffPanel.gitSvc.getBaseBranch();
          const prompt = generateReviewPrompt(
            state.diffPanel.rawDiff,
            state.session.scope,
            state.rootUri.fsPath,
            baseBranch,
            path.basename(state.rootUri.fsPath),
            state.session,
          );
          await vscode.env.clipboard.writeText(prompt);
          vscode.window.showInformationMessage(
            "Local Reviewer: Review prompt copied to clipboard.",
          );
        } catch (err) {
          log(`copyReviewPrompt: ERROR — ${String(err)}`);
        }
      },
    ),

    vscode.commands.registerCommand(
      "local-reviewer.copyFollowUpPrompt",
      async () => {
        try {
          const state = await getActiveStateAsync();
          await vscode.env.clipboard.writeText(
            generateFollowUpPrompt(
              state?.rootUri.fsPath,
              state ? path.basename(state.rootUri.fsPath) : undefined,
            ),
          );
          vscode.window.showInformationMessage(
            "Local Reviewer: Follow-up prompt copied to clipboard.",
          );
        } catch (err) {
          log(`copyFollowUpPrompt: ERROR — ${String(err)}`);
        }
      },
    ),

    vscode.commands.registerCommand(
      "local-reviewer.copyFullContextPrompt",
      async () => {
        try {
          const state = await getActiveStateAsync();
          if (!state?.diffPanel || !state.session) {
            vscode.window.showInformationMessage(
              'No active review. Run "Start Review" first.',
            );
            return;
          }
          const [guidelines, baseBranch] = await Promise.all([
            (async () => {
              try {
                return require("fs").readFileSync(
                  path.join(
                    state.rootUri.fsPath,
                    "tmp",
                    "review-guidelines.md",
                  ),
                  "utf8",
                ) as string;
              } catch {
                return null;
              }
            })(),
            state.diffPanel.gitSvc.getBaseBranch(),
          ]);
          await ensureAgentDirs(state.rootUri.fsPath);
          const prompt = generateFullContextPrompt(
            state.diffPanel.rawDiff,
            state.session.scope,
            guidelines,
            state.rootUri.fsPath,
            baseBranch,
            path.basename(state.rootUri.fsPath),
            state.session,
          );
          await vscode.env.clipboard.writeText(prompt);
          vscode.window.showInformationMessage(
            "Local Reviewer: Full context prompt copied to clipboard.",
          );
        } catch (err) {
          log(`copyFullContextPrompt: ERROR — ${String(err)}`);
        }
      },
    ),

    vscode.commands.registerCommand("local-reviewer.toggleTreeLayout", () => {
      _fileTreeProvider?.toggleLayout();
      const isTree = _fileTreeProvider?.treeMode ?? false;
      vscode.window.showInformationMessage(
        `Local Reviewer: File view switched to ${isTree ? "Tree" : "Flat"} layout.`,
      );
    }),

    vscode.commands.registerCommand("local-reviewer.refreshRepos", async () => {
      log("refreshRepos: scanning workspace folders");
      const folders = vscode.workspace.workspaceFolders ?? [];
      // Remove stale repos (folders no longer in workspace)
      const folderKeys = new Set(folders.map((f) => f.uri.toString()));
      for (const [key, state] of _repos.entries()) {
        if (!folderKeys.has(key)) {
          log(
            `refreshRepos: removing stale repo ${path.basename(state.rootUri.fsPath)}`,
          );
          state.diffPanel?.dispose();
          _repos.delete(key);
        }
      }
      // Init any folder not yet in _repos (new or previously skipped)
      let added = 0;
      for (const folder of folders) {
        if (!_repos.has(folder.uri.toString())) {
          log(`refreshRepos: initializing ${path.basename(folder.uri.fsPath)}`);
          await initRepoState(folder.uri, context);
          added++;
        }
      }
      // Reload state for existing repos — re-read JSON, re-attach threads
      let reloaded = 0;
      for (const state of _repos.values()) {
        if (!state.diffPanel || !state.session) continue;
        const fresh = loadSession(state.jsonPath);
        if (!fresh) continue;
        state.session = fresh;
        state.diffPanel.clearThreads();
        await state.diffPanel.openDiffEditors(fresh.scope);
        state.diffPanel.attachCommentThreads(fresh);
        log(
          `refreshRepos: reloaded ${fresh.comments.length} comments for ${path.basename(state.rootUri.fsPath)}`,
        );
        reloaded++;
      }
      _fileTreeProvider?.update(_repos);
      updateStatusBar();
      vscode.window.showInformationMessage(
        `Local Reviewer: Refreshed — ${reloaded} session(s) reloaded, ${added} new repo(s) scanned.`,
      );
    }),

    vscode.commands.registerCommand(
      "local-reviewer.toggleDiffLayout",
      async () => {
        const config = vscode.workspace.getConfiguration("localReviewer");
        const current = config.get<string>("diffLayout", "inline");
        const next = current === "inline" ? "sideBySide" : "inline";
        await config.update(
          "diffLayout",
          next,
          vscode.ConfigurationTarget.Global,
        );
        vscode.window.showInformationMessage(
          `Local Reviewer: Diff layout set to ${next === "inline" ? "Inline (unified)" : "Side by Side"}.`,
        );
      },
    ),
  );

  // Highlight active file in tree when editor changes
  context.subscriptions.push(
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (!editor) return;
      const uri = editor.document.uri;
      let repoKey: string | undefined;
      let filePath: string | undefined;
      if (uri.scheme === "file") {
        const sorted = [..._repos.values()].sort(
          (a, b) => b.rootUri.fsPath.length - a.rootUri.fsPath.length,
        );
        for (const s of sorted) {
          if (uri.fsPath.startsWith(s.rootUri.fsPath + path.sep)) {
            repoKey = s.rootUri.toString();
            filePath = path.relative(s.rootUri.fsPath, uri.fsPath);
            break;
          }
        }
      } else if (uri.scheme === "local-reviewer-git") {
        const root = getRootFsPathFromGitUri(uri);
        if (root) {
          for (const s of _repos.values()) {
            if (s.rootUri.fsPath === root) {
              repoKey = s.rootUri.toString();
              // strip leading /encodedRef/ to get the file path
              filePath = uri.path.split("/").slice(2).join("/");
              break;
            }
          }
        }
      }
      if (repoKey && filePath) {
        _fileTreeProvider?.revealFile(repoKey, filePath);
      }
    }),
  );

  updateStatusBar();
  log("activated");
}

export function deactivate(): void {
  for (const state of _repos.values()) {
    state.diffPanel?.dispose();
  }
  _repos.clear();
}
