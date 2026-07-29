import * as path from "path";
import * as vscode from "vscode";
import type { ReviewSession } from "./models";
import type { DiffPanel } from "./diffPanel";

// ─── Tree item ────────────────────────────────────────────────────────────────

export class FileTreeItem extends vscode.TreeItem {
  constructor(
    readonly filePath: string,
    readonly hasComments: boolean,
    diffPanel: DiffPanel,
  ) {
    super(path.basename(filePath), vscode.TreeItemCollapsibleState.None);

    this.tooltip = filePath;
    this.description =
      path.dirname(filePath) === "." ? "" : path.dirname(filePath);
    this.resourceUri = vscode.Uri.joinPath(diffPanel.gitSvc.rootUri, filePath);

    // Comment indicator
    this.iconPath = hasComments
      ? new vscode.ThemeIcon(
          "comment",
          new vscode.ThemeColor("list.highlightForeground"),
        )
      : new vscode.ThemeIcon("file");

    // Open diff on click
    this.command = {
      command: "local-reviewer.openFileDiff",
      title: "Open Diff",
      arguments: [filePath],
    };

    this.contextValue = "local-reviewer-file";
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

    const commentedFiles = new Set(
      this._session.comments.map((c) => c.filePath),
    );

    return this._diffPanel.openedFiles.map(
      (f) => new FileTreeItem(f, commentedFiles.has(f), this._diffPanel!),
    );
  }

  refresh(): void {
    this._onDidChangeTreeData.fire();
  }

  dispose(): void {
    this._onDidChangeTreeData.dispose();
  }
}
