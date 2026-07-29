import * as path from "path";
import * as vscode from "vscode";
import type { ReviewSession } from "./models";
import type { DiffPanel } from "./diffPanel";

const STATUS_COLORS: Record<string, string> = {
  M: "gitDecoration.modifiedResourceForeground",
  A: "gitDecoration.addedResourceForeground",
  D: "gitDecoration.deletedResourceForeground",
  R: "gitDecoration.renamedResourceForeground",
};

// ─── Tree item ────────────────────────────────────────────────────────────────

export class FileTreeItem extends vscode.TreeItem {
  constructor(
    readonly filePath: string,
    commentCount: number,
    isViewed: boolean,
    status: string,
    diffPanel: DiffPanel,
  ) {
    super(path.basename(filePath), vscode.TreeItemCollapsibleState.None);

    this.tooltip = filePath;
    this.description =
      path.dirname(filePath) === "." ? "" : path.dirname(filePath);
    this.resourceUri = vscode.Uri.joinPath(diffPanel.gitSvc.rootUri, filePath);

    // Icon: viewed = check, has comments = comment, else file with status color
    if (isViewed) {
      this.iconPath = new vscode.ThemeIcon(
        "pass",
        new vscode.ThemeColor("testing.iconPassed"),
      );
    } else if (commentCount > 0) {
      this.iconPath = new vscode.ThemeIcon(
        "comment",
        new vscode.ThemeColor("list.highlightForeground"),
      );
    } else if (status && STATUS_COLORS[status]) {
      this.iconPath = new vscode.ThemeIcon(
        "circle-filled",
        new vscode.ThemeColor(STATUS_COLORS[status]),
      );
    } else {
      this.iconPath = new vscode.ThemeIcon("file");
    }

    // Show comment count + status badge in description
    const parts: string[] = [];
    if (this.description) {
      parts.push(this.description as string);
    }
    const statusLabel = status ? `[${status}]` : "";
    const countLabel = commentCount > 0 ? `(${commentCount})` : "";
    if (statusLabel) {
      parts.push(statusLabel);
    }
    if (countLabel) {
      parts.push(countLabel);
    }
    this.description = parts.join(" ");

    // Click → open diff
    this.command = {
      command: "local-reviewer.openFileDiff",
      title: "Open Diff",
      arguments: [filePath],
    };

    this.contextValue = isViewed
      ? "local-reviewer-file-viewed"
      : "local-reviewer-file";
  }
}

// ─── Tree data provider ───────────────────────────────────────────────────────

export class ReviewFileTreeProvider
  implements vscode.TreeDataProvider<FileTreeItem>, vscode.Disposable
{
  private readonly _onDidChangeTreeData =
    new vscode.EventEmitter<FileTreeItem | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private _session: ReviewSession | null = null;
  private _diffPanel: DiffPanel | null = null;

  update(session: ReviewSession | null, diffPanel: DiffPanel | null): void {
    this._session = session;
    this._diffPanel = diffPanel;
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: FileTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(): FileTreeItem[] {
    if (!this._session || !this._diffPanel) {
      return [];
    }

    const viewedFiles = new Set(this._session.viewedFiles ?? []);
    const fileStatuses = this._session.fileStatuses ?? {};

    // Count comments (non-resolved) per file
    const commentCounts = new Map<string, number>();
    for (const c of this._session.comments) {
      if (!c.resolved) {
        commentCounts.set(c.filePath, (commentCounts.get(c.filePath) ?? 0) + 1);
      }
    }

    return this._diffPanel.openedFiles.map(
      (f) =>
        new FileTreeItem(
          f,
          commentCounts.get(f) ?? 0,
          viewedFiles.has(f),
          fileStatuses[f] ?? "M",
          this._diffPanel!,
        ),
    );
  }

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }
  dispose(): void {
    this._onDidChangeTreeData.dispose();
  }
}
