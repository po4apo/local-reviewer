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
    this.resourceUri = vscode.Uri.joinPath(diffPanel.gitSvc.rootUri, filePath);

    // Icon: viewed = check, has unresolved comments = comment bubble, else status dot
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

    // Build description: directory path + status badge + comment count
    const parts: string[] = [];
    const dir = path.dirname(filePath);
    if (dir !== ".") {
      parts.push(dir);
    }
    if (status) {
      parts.push(`[${status}]`);
    }
    if (commentCount > 0) {
      parts.push(`(${commentCount})`);
    }
    this.description = parts.join(" ") || undefined;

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

  // Expose the TreeView so extension.ts can call .reveal() for focus
  private _treeView: vscode.TreeView<FileTreeItem> | null = null;

  /** Required by VS Code for reveal() to work — flat list so always returns null. */
  getParent(_element: FileTreeItem): vscode.ProviderResult<FileTreeItem> {
    return null;
  }

  /** Call once after construction to create and register the tree view. */
  createView(): vscode.TreeView<FileTreeItem> {
    this._treeView = vscode.window.createTreeView("local-reviewer.fileTree", {
      treeDataProvider: this,
      showCollapseAll: false,
    });
    return this._treeView;
  }

  /** Focus the sidebar panel programmatically. */
  async focus(): Promise<void> {
    // Open the activity bar container — always works regardless of tree state
    await vscode.commands.executeCommand(
      "workbench.view.extension.local-reviewer-sidebar",
    );
    // If tree has items, reveal the first to ensure it's visible
    if (this._treeView) {
      const items = this.getChildren();
      if (items.length > 0) {
        try {
          await this._treeView.reveal(items[0], {
            select: false,
            focus: false,
            expand: false,
          });
        } catch {
          // reveal can fail if view is not yet rendered — ignore
        }
      }
    }
  }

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

    // Count unresolved comments per file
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
    this._treeView?.dispose();
    this._onDidChangeTreeData.dispose();
  }
}
