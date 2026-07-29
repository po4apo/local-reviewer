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
import { ReviewFileTreeProvider } from "./reviewFileTree";
import type { ReviewSession, ReviewComment, Reply } from "./models";

// ─── Module-level state ───────────────────────────────────────────────────────

let _session: ReviewSession | null = null;
let _fileTreeProvider: ReviewFileTreeProvider | null = null;
let _diffPanel: DiffPanel | null = null;
let _statusBar: vscode.StatusBarItem | null = null;
let _log: vscode.OutputChannel | null = null;

function log(msg: string): void {
  console.log(`[local-reviewer] ${msg}`);
  _log?.appendLine(`${new Date().toISOString()} ${msg}`);
}

function getReviewJsonPath(workspaceRoot: string): string {
  return path.join(workspaceRoot, "tmp", "local-review.json");
}

// ─── Status bar ───────────────────────────────────────────────────────────────

function updateStatusBar(): void {
  if (!_statusBar) {
    return;
  }
  if (!_session) {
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
  const total = _session.comments.length;
  const unresolved = _session.comments.filter((c) => !c.resolved).length;
  const viewed = (_session.viewedFiles ?? []).length;
  const total_files = _diffPanel?.openedFiles.length ?? 0;
  const statusParts = [];
  if (total > 0) {
    statusParts.push(`${unresolved} comment${unresolved === 1 ? "" : "s"}`);
  }
  if (total_files > 0) {
    statusParts.push(`${viewed}/${total_files} files`);
  }
  _statusBar.text = `$(comment) ${statusParts.join(" · ") || "Review active"}`;
  _statusBar.tooltip = "Local Reviewer — click to submit";
  _statusBar.command = "local-reviewer.submitReview";
  _statusBar.show();
}

// ─── Session write-through ────────────────────────────────────────────────────

function mutateSession(
  fn: (s: ReviewSession) => ReviewSession,
  jsonPath: string,
): void {
  if (!_session) {
    return;
  }
  _session = fn(_session);
  saveSession(_session, jsonPath);
  updateStatusBar();
  _fileTreeProvider?.update(_session, _diffPanel);
}

// ─── .gitignore helper ────────────────────────────────────────────────────────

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
    if (doc.getText().includes("tmp/")) {
      return;
    }
    const edit = new vscode.WorkspaceEdit();
    const end = doc.lineAt(doc.lineCount - 1).range.end;
    edit.insert(vscode.Uri.file(gitignorePath), end, "\ntmp/\n");
    await vscode.workspace.applyEdit(edit);
  } catch {
    /* .gitignore missing or not writable */
  }
}

// ─── Activation ───────────────────────────────────────────────────────────────

export async function activate(
  context: vscode.ExtensionContext,
): Promise<void> {
  _log = vscode.window.createOutputChannel("Local Reviewer");
  context.subscriptions.push(_log);
  log("activating");

  const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  const jsonPath = workspaceRoot ? getReviewJsonPath(workspaceRoot) : null;
  log(
    `workspaceRoot=${workspaceRoot ?? "none"} jsonPath=${jsonPath ?? "none"}`,
  );

  _statusBar = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Left,
    10,
  );
  context.subscriptions.push(_statusBar);

  // ─ Sidebar tree view (using createTreeView for .reveal() focus support) ──
  _fileTreeProvider = new ReviewFileTreeProvider();
  context.subscriptions.push(
    _fileTreeProvider.createView(),
    _fileTreeProvider,
    vscode.commands.registerCommand(
      "local-reviewer.openFileDiff",
      async (filePath: string) => {
        if (!_diffPanel) {
          return;
        }
        const diffEntry = _diffPanel.getDiffUris(filePath);
        if (diffEntry) {
          await vscode.commands.executeCommand(
            "vscode.diff",
            diffEntry[0],
            diffEntry[1],
            `${require("path").basename(filePath)} (Review)`,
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

  if (workspaceRoot) {
    await ensureTmpGitignored(workspaceRoot);

    // Defer git setup slightly to allow vscode.git to initialize first
    // (matches GitHub PR extension pattern of deferring heavy init)
    const initGit = async () => {
      const gitSvc = await getGitService(log);
      if (gitSvc) {
        log(`git service ready, rootUri=${gitSvc.rootUri.fsPath}`);
        const contentProvider = new GitContentProvider(gitSvc);
        context.subscriptions.push(
          vscode.workspace.registerTextDocumentContentProvider(
            "local-reviewer-git",
            contentProvider,
          ),
          contentProvider,
        );
        _diffPanel = new DiffPanel(gitSvc, contentProvider);
        context.subscriptions.push(_diffPanel);

        // Auto-restore previous session silently — no prompt, just continue
        if (jsonPath) {
          const existing = loadSession(jsonPath);
          if (existing && existing.comments.length > 0) {
            log(`auto-restoring ${existing.comments.length} comment(s)`);
            _session = existing;
            await _diffPanel.openDiffEditors(existing.scope);
            _diffPanel.attachCommentThreads(_session);
            _fileTreeProvider?.update(_session, _diffPanel);
            updateStatusBar();
            vscode.window.showInformationMessage(
              `Local Reviewer: Restored ${existing.comments.length} comment(s). Run "New Review" to start fresh.`,
            );
          }
        }
      } else {
        log("git service unavailable — no git repo detected");
      }
    };

    // Run immediately but don't block activation
    initGit().catch((err) => log(`git init error: ${String(err)}`));
  }

  context.subscriptions.push(
    // ── Start Review ──────────────────────────────────────────────────────
    vscode.commands.registerCommand("local-reviewer.startReview", async () => {
      if (!_diffPanel) {
        vscode.window.showErrorMessage(
          "Local Reviewer: No git repository found.",
        );
        return;
      }
      const scope = await pickScope(_diffPanel.gitSvc);
      if (!scope) {
        return;
      }
      log(`startReview: scope=${JSON.stringify(scope)}`);

      // Keep existing comments — just update scope and re-open editors
      if (_session) {
        _session = { ..._session, scope };
        if (jsonPath) {
          saveSession(_session, jsonPath);
        }
      } else {
        _session = createSession(scope);
        if (jsonPath) {
          saveSession(_session, jsonPath);
        }
      }

      updateStatusBar();
      log(`startReview: session id=${_session?.createdAt}`);
      await _diffPanel.openDiffEditors(scope);
      _diffPanel.attachCommentThreads(_session);
      // Persist file statuses from the diff
      if (jsonPath && _session) {
        const fileStatuses = _diffPanel.parseFileStatuses();
        _session = { ..._session, fileStatuses };
        saveSession(_session, jsonPath);
      }
      _fileTreeProvider?.update(_session, _diffPanel);
      // Auto-focus the sidebar so user sees the file list
      await _fileTreeProvider?.focus();
    }),

    // ── Quick Agent Review — one command does everything ──────────────────
    // Start Review (all changes, no picker) + copy full context prompt
    vscode.commands.registerCommand(
      "local-reviewer.quickAgentReview",
      async () => {
        try {
          if (!_diffPanel) {
            vscode.window.showErrorMessage(
              "Local Reviewer: No git repository found.",
            );
            return;
          }

          const scope = { kind: "all_changes" as const };

          // Keep existing comments — just update scope
          if (_session) {
            _session = { ..._session, scope };
            if (jsonPath) {
              saveSession(_session, jsonPath);
            }
          } else {
            _session = createSession(scope);
            if (jsonPath) {
              saveSession(_session, jsonPath);
            }
          }

          updateStatusBar();
          await _diffPanel.openDiffEditors(scope);
          _diffPanel.attachCommentThreads(_session);
          _fileTreeProvider?.update(_session, _diffPanel);

          // Read guidelines if they exist
          let guidelines: string | null = null;
          if (workspaceRoot) {
            const guidelinesPath = require("path").join(
              workspaceRoot,
              "tmp",
              "review-guidelines.md",
            );
            try {
              guidelines = require("fs").readFileSync(guidelinesPath, "utf8");
            } catch {
              /* fine */
            }
          }

          const prompt = generateFullContextPrompt(
            _diffPanel.rawDiff,
            scope,
            guidelines,
            workspaceRoot ?? undefined,
          );
          // Pre-create agent directories so agent doesn't fail on first write
          if (workspaceRoot) {
            await ensureAgentDirs(workspaceRoot);
          }
          await vscode.env.clipboard.writeText(prompt);
          vscode.window.showInformationMessage(
            "Local Reviewer: Review prompt copied — paste into your agent to start reviewing.",
          );
          log("quickAgentReview: done");
        } catch (err) {
          log(`quickAgentReview: ERROR — ${String(err)}`);
          vscode.window.showErrorMessage(
            `Local Reviewer: Quick Agent Review failed — ${String(err)}`,
          );
        }
      },
    ),

    // ── New Review (replaces clearReview) ─────────────────────────────────
    // Discards all comments and starts completely fresh
    vscode.commands.registerCommand("local-reviewer.newReview", async () => {
      if (_session && _session.comments.length > 0) {
        const confirm = await vscode.window.showWarningMessage(
          `Discard ${_session.comments.length} comment(s) and start a new review?`,
          { modal: true },
          "Start New",
        );
        if (confirm !== "Start New") {
          return;
        }
      }
      _session = null;
      if (_diffPanel) {
        _diffPanel.clearThreads();
        await _diffPanel.closeDiffEditors();
      }
      if (jsonPath) {
        clearSession(jsonPath);
      }
      updateStatusBar();
      _fileTreeProvider?.update(null, null);
      // Immediately kick off scope picker for the new review
      if (_diffPanel) {
        const scope = await pickScope(_diffPanel.gitSvc);
        if (!scope) {
          return;
        }
        _session = createSession(scope);
        if (jsonPath) {
          saveSession(_session, jsonPath);
        }
        updateStatusBar();
        await _diffPanel.openDiffEditors(scope);
        _diffPanel.attachCommentThreads(_session);
        _fileTreeProvider?.update(_session, _diffPanel);
      }
    }),

    // ── Save Comment (new comment OR reply to existing thread) ──────────
    vscode.commands.registerCommand(
      "local-reviewer.saveComment",
      (reply: vscode.CommentReply) => {
        try {
          log(
            `saveComment: text="${reply?.text}" hasThread=${!!reply?.thread} session=${!!_session} panel=${!!_diffPanel}`,
          );
          if (!reply?.thread || typeof reply.text !== "string") {
            log("saveComment: malformed reply");
            return;
          }
          if (!_session) {
            log("saveComment: no session");
            return;
          }
          if (!_diffPanel) {
            log("saveComment: no diffPanel");
            return;
          }
          if (!jsonPath) {
            log("saveComment: no jsonPath");
            return;
          }

          const text = reply.text.trim();
          if (!text) {
            log("saveComment: empty text");
            return;
          }

          const thread = reply.thread;

          // Check if this thread already belongs to an existing comment (= it's a reply)
          const existingCommentId = _diffPanel.getCommentIdForThread(thread);

          if (existingCommentId) {
            // ─ Reply to existing comment ─────────────────────────────────
            const replyObj: Reply = {
              author: "You",
              text,
              createdAt: Date.now(),
            };
            mutateSession(
              (s) => addReply(s, existingCommentId, replyObj),
              jsonPath,
            );
            log(`saveComment: reply added to ${existingCommentId}`);

            // Re-render the thread with the new reply
            const updatedComment = _session?.comments.find(
              (c) => c.id === existingCommentId,
            );
            if (updatedComment) {
              _diffPanel.updateThread(existingCommentId, updatedComment);
            }
          } else {
            // ─ New comment ───────────────────────────────────────────────
            const relPath = resolveFilePathFromUri(
              thread.uri,
              _diffPanel.gitSvc.rootUri,
            );
            const lineNumber = thread.range?.start.line ?? 0;
            const snippet = extractDiffSnippet(
              _diffPanel.rawDiff,
              relPath,
              lineNumber,
            );
            log(
              `saveComment: new comment relPath=${relPath} line=${lineNumber}`,
            );

            const comment: ReviewComment = {
              id: crypto.randomUUID(),
              filePath: relPath,
              lineNumber,
              diffSnippet: snippet,
              text,
              createdAt: Date.now(),
              replies: [],
            };

            mutateSession((s) => addComment(s, comment), jsonPath);
            log(`saveComment: persisted, total=${_session?.comments.length}`);
            _diffPanel.sealThread(thread, comment);
            log("saveComment: thread sealed ✓");
          }
        } catch (err) {
          log(`saveComment: ERROR — ${String(err)}`);
          vscode.window.showErrorMessage(
            `Local Reviewer: Failed to save comment — ${String(err)}`,
          );
        }
      },
    ),

    // ── Edit Comment (switches existing comment to Editing mode) ──────────
    // Called from comments/comment/title menu — VS Code passes the Comment object
    vscode.commands.registerCommand(
      "local-reviewer.editComment",
      (vsComment: vscode.Comment) => {
        try {
          log(`editComment: contextValue=${vsComment?.contextValue}`);
          // Switch to editing mode — VS Code re-renders the comment as a text editor
          vsComment.mode = vscode.CommentMode.Editing;
        } catch (err) {
          log(`editComment: ERROR — ${String(err)}`);
        }
      },
    ),

    // ── Save Edited Comment (from comments/comment/context after editing) ─
    // VS Code passes the Comment object in Editing mode
    vscode.commands.registerCommand(
      "local-reviewer.saveEditedComment",
      (vsComment: vscode.Comment) => {
        try {
          log(`saveEditedComment: contextValue=${vsComment?.contextValue}`);
          if (!_session || !_diffPanel || !jsonPath) {
            return;
          }
          const commentId = vsComment?.contextValue?.split("::")[1];
          if (!commentId) {
            return;
          }

          // body may be string or MarkdownString
          const newText =
            typeof vsComment.body === "string"
              ? vsComment.body.trim()
              : (vsComment.body as vscode.MarkdownString).value.trim();

          if (!newText) {
            return;
          }

          mutateSession((s) => updateComment(s, commentId, newText), jsonPath);

          vsComment.body = new vscode.MarkdownString(newText);
          vsComment.mode = vscode.CommentMode.Preview;
          const updatedComment = _session?.comments.find(
            (c) => c.id === commentId,
          );
          if (updatedComment && _diffPanel) {
            _diffPanel.updateThread(commentId, updatedComment);
          }
          log(`saveEditedComment: updated ${commentId}`);
        } catch (err) {
          log(`saveEditedComment: ERROR — ${String(err)}`);
        }
      },
    ),

    // ── Cancel Edit ───────────────────────────────────────────────────────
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

    // ── Delete Comment ────────────────────────────────────────────────────
    vscode.commands.registerCommand(
      "local-reviewer.deleteComment",
      (vsComment: vscode.Comment) => {
        try {
          log(`deleteComment: contextValue=${vsComment?.contextValue}`);
          if (!_session || !_diffPanel || !jsonPath) {
            return;
          }
          const commentId = vsComment?.contextValue?.split("::")[1];
          if (!commentId) {
            log("deleteComment: no id");
            return;
          }
          mutateSession((s) => deleteComment(s, commentId), jsonPath);
          _diffPanel.removeThread(commentId);
          log(`deleteComment: removed ${commentId}`);
        } catch (err) {
          log(`deleteComment: ERROR — ${String(err)}`);
        }
      },
    ),

    // ── Copy Single Comment ───────────────────────────────────────────────
    vscode.commands.registerCommand(
      "local-reviewer.copySingleComment",
      async (vsComment: vscode.Comment) => {
        try {
          log(`copySingleComment: contextValue=${vsComment?.contextValue}`);
          if (!_session) {
            return;
          }
          const commentId = vsComment?.contextValue?.split("::")[1];
          const comment = commentId
            ? _session.comments.find((c) => c.id === commentId)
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

    // ── Submit Review ─────────────────────────────────────────────────────
    vscode.commands.registerCommand("local-reviewer.submitReview", async () => {
      if (!_session) {
        vscode.window.showInformationMessage(
          'No active review. Run "Start Review" first.',
        );
        return;
      }
      const overallNotes =
        (await vscode.window.showInputBox({
          prompt: "Overall notes (optional)",
          placeHolder: "High-level thoughts on this diff…",
        })) ?? "";
      const output = buildOutput(_session, overallNotes);
      await vscode.env.clipboard.writeText(output);
      const n = _session.comments.length;
      vscode.window.showInformationMessage(
        `Local Reviewer: Copied to clipboard (${n} comment${n === 1 ? "" : "s"})`,
      );
    }),

    // ── Export Review ─────────────────────────────────────────────────────
    vscode.commands.registerCommand("local-reviewer.exportReview", async () => {
      if (!_session) {
        vscode.window.showInformationMessage(
          'No active review. Run "Start Review" first.',
        );
        return;
      }
      if (!workspaceRoot) {
        vscode.window.showErrorMessage("No workspace folder open.");
        return;
      }
      const overallNotes =
        (await vscode.window.showInputBox({
          prompt: "Overall notes (optional)",
          placeHolder: "High-level thoughts on this diff…",
        })) ?? "";
      const output = buildOutput(_session, overallNotes);
      const ts = new Date().toISOString().replace(/[:.]/g, "-");
      const filePath = path.join(workspaceRoot, "tmp", `review-${ts}.md`);
      try {
        const uri = vscode.Uri.file(filePath);
        await vscode.workspace.fs.writeFile(uri, Buffer.from(output, "utf8"));
        const open = await vscode.window.showInformationMessage(
          `Local Reviewer: Exported to ${path.relative(workspaceRoot, filePath)}`,
          "Open File",
        );
        if (open === "Open File") {
          await vscode.window.showTextDocument(uri);
        }
      } catch (err) {
        vscode.window.showErrorMessage(
          `Local Reviewer: Export failed — ${String(err)}`,
        );
      }
    }),

    // ── Next Changed File ─────────────────────────────────────────────────
    vscode.commands.registerCommand(
      "local-reviewer.nextChangedFile",
      async () => {
        if (!_diffPanel) {
          vscode.window.showInformationMessage(
            'No active review. Run "Start Review" first.',
          );
          return;
        }
        await _diffPanel.goToNextFile(_session?.viewedFiles);
      },
    ),

    vscode.commands.registerCommand(
      "local-reviewer.previousChangedFile",
      async () => {
        if (!_diffPanel) {
          vscode.window.showInformationMessage(
            'No active review. Run "Start Review" first.',
          );
          return;
        }
        await _diffPanel.goToPrevFile(_session?.viewedFiles);
      },
    ),

    // ── Resolve Comment ───────────────────────────────────────────────────
    vscode.commands.registerCommand(
      "local-reviewer.resolveComment",
      (vsComment: vscode.Comment) => {
        try {
          if (!_session || !jsonPath) {
            return;
          }
          const commentId = vsComment?.contextValue?.split("::")[1];
          if (!commentId) {
            return;
          }
          mutateSession((s) => resolveComment(s, commentId, true), jsonPath);
          _diffPanel?.resolveThread(commentId);
          log(`resolveComment: resolved ${commentId}`);
        } catch (err) {
          log(`resolveComment: ERROR — ${String(err)}`);
        }
      },
    ),

    // ── Unresolve Comment ─────────────────────────────────────────────────
    vscode.commands.registerCommand(
      "local-reviewer.unresolveComment",
      (vsComment: vscode.Comment) => {
        try {
          if (!_session || !jsonPath || !_diffPanel) {
            return;
          }
          const commentId = vsComment?.contextValue?.split("::")[1];
          if (!commentId) {
            return;
          }
          mutateSession((s) => resolveComment(s, commentId, false), jsonPath);
          // Re-render just this single thread, not all threads
          const updatedComment = _session?.comments.find(
            (c) => c.id === commentId,
          );
          if (updatedComment) {
            _diffPanel.updateThread(commentId, updatedComment);
          }
          log(`unresolveComment: unresolved ${commentId}`);
        } catch (err) {
          log(`unresolveComment: ERROR — ${String(err)}`);
        }
      },
    ),

    // ── Toggle File Viewed ────────────────────────────────────────────────
    vscode.commands.registerCommand(
      "local-reviewer.toggleFileViewed",
      async (item?: { filePath?: string }) => {
        try {
          if (!_session || !jsonPath) {
            return;
          }
          // Get file path from tree item arg or active editor
          let filePath = item?.filePath;
          if (!filePath) {
            const activeUri = vscode.window.activeTextEditor?.document.uri;
            if (activeUri) {
              filePath = vscode.workspace.asRelativePath(activeUri, false);
            }
          }
          if (!filePath) {
            return;
          }
          mutateSession((s) => toggleFileViewed(s, filePath!), jsonPath);
          log(`toggleFileViewed: ${filePath}`);
        } catch (err) {
          log(`toggleFileViewed: ERROR — ${String(err)}`);
        }
      },
    ),

    // ── Copy Review Prompt (teaches agent mechanics + includes diff) ──────
    vscode.commands.registerCommand(
      "local-reviewer.copyReviewPrompt",
      async () => {
        try {
          if (!_diffPanel || !_session) {
            vscode.window.showInformationMessage(
              'No active review. Run "Start Review" first.',
            );
            return;
          }
          const prompt = generateReviewPrompt(
            _diffPanel.rawDiff,
            _session.scope,
            workspaceRoot ?? undefined,
          );
          if (workspaceRoot) {
            await ensureAgentDirs(workspaceRoot);
          }
          await vscode.env.clipboard.writeText(prompt);
          vscode.window.showInformationMessage(
            "Local Reviewer: Review prompt copied to clipboard.",
          );
        } catch (err) {
          log(`copyReviewPrompt: ERROR — ${String(err)}`);
        }
      },
    ),

    // ── Copy Follow-up Prompt (short instruction for next round) ──────────
    vscode.commands.registerCommand(
      "local-reviewer.copyFollowUpPrompt",
      async () => {
        try {
          const prompt = generateFollowUpPrompt();
          await vscode.env.clipboard.writeText(prompt);
          vscode.window.showInformationMessage(
            "Local Reviewer: Follow-up prompt copied to clipboard.",
          );
        } catch (err) {
          log(`copyFollowUpPrompt: ERROR — ${String(err)}`);
        }
      },
    ),

    // ── Copy Full Context Prompt (guidelines + mechanics + diff) ──────────
    vscode.commands.registerCommand(
      "local-reviewer.copyFullContextPrompt",
      async () => {
        try {
          if (!_diffPanel || !_session) {
            vscode.window.showInformationMessage(
              'No active review. Run "Start Review" first.',
            );
            return;
          }
          // Read review guidelines if they exist
          let guidelines: string | null = null;
          if (workspaceRoot) {
            const guidelinesPath = path.join(
              workspaceRoot,
              "tmp",
              "review-guidelines.md",
            );
            try {
              const fs = require("fs");
              guidelines = fs.readFileSync(guidelinesPath, "utf8");
            } catch {
              /* file doesn't exist — fine */
            }
          }
          const prompt = generateFullContextPrompt(
            _diffPanel.rawDiff,
            _session.scope,
            guidelines,
            workspaceRoot ?? undefined,
          );
          if (workspaceRoot) {
            await ensureAgentDirs(workspaceRoot);
          }
          await vscode.env.clipboard.writeText(prompt);
          vscode.window.showInformationMessage(
            "Local Reviewer: Full context prompt copied to clipboard.",
          );
        } catch (err) {
          log(`copyFullContextPrompt: ERROR — ${String(err)}`);
        }
      },
    ),
  );

  updateStatusBar();

  // ─ File watcher for agent replies (tmp/agent-replies/*.json) ─────────────
  if (workspaceRoot && jsonPath) {
    const repliesDir = path.join(workspaceRoot, "tmp", "agent-replies");
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(workspaceRoot, "tmp/agent-replies/*.json"),
    );

    // Batching: collect reply counts, show one notification after quiet period
    let _pendingReplyCount = 0;
    let _batchTimer: ReturnType<typeof setTimeout> | null = null;
    const flushReplyNotification = () => {
      if (_pendingReplyCount === 0) {
        return;
      }
      const n = _pendingReplyCount;
      _pendingReplyCount = 0;
      vscode.window.showInformationMessage(
        `Local Reviewer: Agent replied to ${n} comment${n === 1 ? "" : "s"}.`,
      );
    };

    const processReplyFile = (uri: vscode.Uri) => {
      try {
        if (!_session || !jsonPath) {
          return;
        }
        const filePath = uri.fsPath;
        const raw = require("fs").readFileSync(filePath, "utf8");
        const parsed = JSON.parse(raw) as { commentId?: string; text?: string };
        if (!parsed.commentId || !parsed.text) {
          log(`agent-reply: invalid file ${filePath}`);
          return;
        }
        log(`agent-reply: processing reply for ${parsed.commentId}`);
        const reply: Reply = {
          author: "Agent",
          text: parsed.text,
          createdAt: Date.now(),
        };
        mutateSession((s) => addReply(s, parsed.commentId!, reply), jsonPath);
        if (_diffPanel) {
          const comment = _session?.comments.find(
            (c) => c.id === parsed.commentId,
          );
          if (comment) {
            _diffPanel.updateThread(parsed.commentId!, comment);
          }
        }
        require("fs").unlinkSync(filePath);
        // Batch notification — reset timer on each reply
        _pendingReplyCount++;
        if (_batchTimer) {
          clearTimeout(_batchTimer);
        }
        _batchTimer = setTimeout(flushReplyNotification, 800);
      } catch (err) {
        log(`agent-reply: ERROR — ${String(err)}`);
      }
    };

    // Process any existing reply files on startup (in case agent replied while VS Code was closed)
    try {
      const fs = require("fs");
      if (fs.existsSync(repliesDir)) {
        const files: string[] = fs.readdirSync(repliesDir);
        for (const f of files) {
          if (f.endsWith(".json")) {
            processReplyFile(vscode.Uri.file(path.join(repliesDir, f)));
          }
        }
      }
    } catch (err) {
      log(`agent-reply startup scan: ERROR — ${String(err)}`);
    }

    watcher.onDidCreate(processReplyFile);
    watcher.onDidChange(processReplyFile);
    context.subscriptions.push(watcher);

    // ─ File watcher for agent comments (tmp/agent-comments/*.json) ──────────
    const commentsDir = path.join(workspaceRoot, "tmp", "agent-comments");
    const commentWatcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(workspaceRoot, "tmp/agent-comments/*.json"),
    );

    const processCommentFile = (fileUri: vscode.Uri) => {
      try {
        if (!_session || !jsonPath || !_diffPanel) {
          return;
        }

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
          log(`agent-comment: invalid file ${filePath}`);
          return;
        }

        log(
          `agent-comment: new comment on ${parsed.filePath}:${parsed.lineNumber}`,
        );
        const comment: ReviewComment = {
          id: crypto.randomUUID(),
          author: "Agent",
          filePath: parsed.filePath,
          lineNumber: parsed.lineNumber,
          diffSnippet: extractDiffSnippet(
            _diffPanel.rawDiff,
            parsed.filePath,
            parsed.lineNumber,
          ),
          text: parsed.text,
          createdAt: Date.now(),
          replies: [],
        };

        mutateSession((s) => addComment(s, comment), jsonPath);

        // Seal a new thread for this comment only (not full re-render)
        // Find the diff URIs for this file to anchor to the right side
        const diffEntry = _diffPanel.getDiffUris(parsed.filePath);
        const uri = diffEntry
          ? diffEntry[1]
          : vscode.Uri.joinPath(_diffPanel.gitSvc.rootUri, parsed.filePath);
        const position = new vscode.Position(comment.lineNumber, 0);
        const range = new vscode.Range(position, position);
        const thread = _diffPanel.commentController.createCommentThread(
          uri,
          range,
          [],
        );
        _diffPanel.sealThread(thread, comment);

        // Delete the consumed file
        fs.unlinkSync(filePath);
        vscode.window.showInformationMessage(
          `Local Reviewer: Agent commented on ${parsed.filePath}:${parsed.lineNumber + 1}`,
        );
      } catch (err) {
        log(`agent-comment: ERROR — ${String(err)}`);
      }
    };

    // Startup scan for agent comments created while offline
    try {
      const fs = require("fs");
      if (fs.existsSync(commentsDir)) {
        const files: string[] = fs.readdirSync(commentsDir);
        for (const f of files) {
          if (f.endsWith(".json")) {
            processCommentFile(vscode.Uri.file(path.join(commentsDir, f)));
          }
        }
      }
    } catch (err) {
      log(`agent-comment startup scan: ERROR — ${String(err)}`);
    }

    commentWatcher.onDidCreate(processCommentFile);
    commentWatcher.onDidChange(processCommentFile);
    context.subscriptions.push(commentWatcher);
  }

  log("activated");
}

export function deactivate(): void {
  _diffPanel?.dispose();
  _diffPanel = null;
  _session = null;
}
