import * as path from "path";
import * as vscode from "vscode";
import type { ReviewSession } from "./models";
import type { DiffPanel } from "./diffPanel";

// Imported only for type annotation — avoids circular import at runtime
// (RepoReviewState is defined in extension.ts but we need a structural subset here)
export interface RepoReviewStateForTree {
  readonly rootUri: vscode.Uri;
  readonly session: ReviewSession | null;
  readonly diffPanel: DiffPanel | null;
}

const STATUS_COLORS: Record<string, string> = {
  M: "gitDecoration.modifiedResourceForeground",
  A: "gitDecoration.addedResourceForeground",
  D: "gitDecoration.deletedResourceForeground",
  R: "gitDecoration.renamedResourceForeground",
};

// ─── Tree node types ──────────────────────────────────────────────────────────

export type TreeNode = RepoRootItem | FolderTreeItem | FileTreeItem;

export class RepoRootItem extends vscode.TreeItem {
  constructor(
    readonly rootUri: vscode.Uri,
    readonly state: RepoReviewStateForTree,
  ) {
    super(
      path.basename(rootUri.fsPath),
      vscode.TreeItemCollapsibleState.Expanded,
    );
    this.tooltip = rootUri.fsPath;
    this.description = state.diffPanel?.scopeLabel;
    this.iconPath = new vscode.ThemeIcon("repo");
    this.contextValue = "local-reviewer-repo";
  }
}

export class FolderTreeItem extends vscode.TreeItem {
  constructor(
    readonly folderPath: string, // relative path e.g. "src/utils"
    readonly children: FileTreeItem[],
    // owning repoKey — used by getParent in multi-repo mode
    readonly repoKey: string,
  ) {
    const name = folderPath === "" ? "/" : path.basename(folderPath);
    super(name, vscode.TreeItemCollapsibleState.Expanded);
    this.tooltip = folderPath;
    this.iconPath = new vscode.ThemeIcon("folder");
    this.contextValue = "local-reviewer-folder";
    if (folderPath !== "" && folderPath.includes("/")) {
      this.description = path.dirname(folderPath);
    }
  }
}

export class FileTreeItem extends vscode.TreeItem {
  constructor(
    readonly filePath: string,
    commentCount: number,
    isViewed: boolean,
    status: string,
    diffPanel: DiffPanel,
    treeMode: boolean,
    readonly repoKey: string,
  ) {
    super(path.basename(filePath), vscode.TreeItemCollapsibleState.None);

    this.tooltip = filePath;
    this.resourceUri = vscode.Uri.joinPath(diffPanel.gitSvc.rootUri, filePath);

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

    const parts: string[] = [];
    if (!treeMode) {
      const dir = path.dirname(filePath);
      if (dir !== ".") {
        parts.push(dir);
      }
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
      arguments: [filePath, diffPanel.gitSvc.rootUri.toString()],
    };

    this.contextValue = isViewed
      ? "local-reviewer-file-viewed"
      : "local-reviewer-file";
  }
}

// ─── Tree data provider ───────────────────────────────────────────────────────

export class ReviewFileTreeProvider
  implements vscode.TreeDataProvider<TreeNode>, vscode.Disposable
{
  private readonly _onDidChangeTreeData =
    new vscode.EventEmitter<TreeNode | void>();
  readonly onDidChangeTreeData = this._onDidChangeTreeData.event;

  private _repoStates: Map<string, RepoReviewStateForTree> = new Map();
  private _treeView: vscode.TreeView<TreeNode> | null = null;
  private _treeMode = true;

  // Cache of last-built tree items for stable identity across getChildren/getParent
  private _cachedFolderNodes = new Map<string, FolderTreeItem[]>(); // repoKey → folders
  private _cachedRepoRootItems = new Map<string, RepoRootItem>(); // repoKey → root item
  private _cachedFileItems = new Map<string, FileTreeItem[]>(); // repoKey → flat file items

  get treeMode(): boolean {
    return this._treeMode;
  }

  toggleLayout(): void {
    this._treeMode = !this._treeMode;
    vscode.commands.executeCommand(
      "setContext",
      "local-reviewer:treeMode",
      this._treeMode,
    );
    this._onDidChangeTreeData.fire();
  }

  getParent(element: TreeNode): vscode.ProviderResult<TreeNode> {
    if (!this._treeMode) return null;

    if (element instanceof FileTreeItem) {
      // Find the cached folder that contains this file
      for (const [, folders] of this._cachedFolderNodes) {
        for (const folder of folders) {
          if (folder.children.some((c) => c.filePath === element.filePath)) {
            // Return the cached folder instance — same object VS Code has
            if (this._activeRepoCount() > 1) {
              // folder's parent is the RepoRootItem — VS Code will call getParent on folder too
            }
            return folder;
          }
        }
      }
    }

    if (element instanceof FolderTreeItem && this._activeRepoCount() > 1) {
      // Return the cached RepoRootItem instance
      const item = this._cachedRepoRootItems.get(element.repoKey);
      if (item) return item;
    }

    return null;
  }

  createView(): vscode.TreeView<TreeNode> {
    this._treeView = vscode.window.createTreeView("local-reviewer.fileTree", {
      treeDataProvider: this,
      showCollapseAll: true,
    });
    return this._treeView;
  }

  async focus(): Promise<void> {
    await vscode.commands.executeCommand(
      "workbench.view.extension.local-reviewer-sidebar",
    );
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
          // ignore
        }
      }
    }
  }

  /** Reveal a file in the tree by its repo key + relative path. */
  async revealFile(repoKey: string, filePath: string): Promise<void> {
    if (!this._treeView) return;
    // Find the FileTreeItem for this file across the tree
    const fileItem = this._findFileItem(repoKey, filePath);
    if (!fileItem) return;
    try {
      await this._treeView.reveal(fileItem, {
        select: true,
        focus: false,
        expand: true,
      });
    } catch {
      // ignore — view may not be visible
    }
  }

  private _findFileItem(
    repoKey: string,
    filePath: string,
  ): FileTreeItem | undefined {
    // Tree mode — search cached folder nodes (same instances VS Code holds)
    const folders = this._cachedFolderNodes.get(repoKey);
    if (folders) {
      return this._searchForFile(folders, filePath);
    }
    // Flat mode — search cached file items
    const files = this._cachedFileItems.get(repoKey);
    if (files) {
      return files.find((f) => f.filePath === filePath);
    }
    return undefined;
  }

  private _searchForFile(
    nodes: TreeNode[],
    filePath: string,
  ): FileTreeItem | undefined {
    for (const node of nodes) {
      if (node instanceof FileTreeItem && node.filePath === filePath)
        return node;
      if (node instanceof FolderTreeItem) {
        const found = this._searchForFile(node.children, filePath);
        if (found) return found;
      }
    }
    return undefined;
  }

  /** Update tree with a full map of repo states. */
  update(repoStates: Map<string, RepoReviewStateForTree>): void {
    this._repoStates = repoStates;
    const active = this._activeStates();
    if (this._treeView) {
      this._treeView.description =
        active.length === 1 ? active[0][1].diffPanel?.scopeLabel : undefined;
    }
    this._cachedFolderNodes.clear();
    this._cachedRepoRootItems.clear();
    this._cachedFileItems.clear();
    this._onDidChangeTreeData.fire();
  }

  getTreeItem(element: TreeNode): vscode.TreeItem {
    return element;
  }

  getChildren(element?: TreeNode): TreeNode[] {
    if (element instanceof RepoRootItem) {
      const state = element.state;
      if (!state.session || !state.diffPanel) return [];
      const repoKey = element.rootUri.toString();
      if (this._treeMode) {
        const folders = this._buildFolderNodes(state, repoKey);
        this._cachedFolderNodes.set(repoKey, folders);
        return folders;
      }
      const files = this._buildFileItems(state, repoKey);
      this._cachedFileItems.set(repoKey, files);
      return files;
    }

    if (element instanceof FolderTreeItem) {
      return element.children;
    }

    // Root level (no element)
    const active = this._activeStates();
    if (active.length === 0) return [];

    if (active.length === 1) {
      const [[repoKey, state]] = active;
      if (!state.session || !state.diffPanel) return [];
      if (this._treeMode) {
        const folders = this._buildFolderNodes(state, repoKey);
        this._cachedFolderNodes.set(repoKey, folders);
        return folders;
      }
      const files = this._buildFileItems(state, repoKey);
      this._cachedFileItems.set(repoKey, files);
      return files;
    }

    // Multi-repo: build and cache RepoRootItems
    return active.map(([repoKey, state]) => {
      let item = this._cachedRepoRootItems.get(repoKey);
      if (!item) {
        item = new RepoRootItem(state.rootUri, state);
        this._cachedRepoRootItems.set(repoKey, item);
      }
      return item;
    });
  }

  private _activeStates(): Array<[string, RepoReviewStateForTree]> {
    return [...this._repoStates.entries()].filter(
      ([, s]) => s.session !== null && s.diffPanel !== null,
    );
  }

  private _activeRepoCount(): number {
    return this._activeStates().length;
  }

  private _buildFileItems(
    state: RepoReviewStateForTree,
    repoKey: string,
  ): FileTreeItem[] {
    if (!state.session || !state.diffPanel) return [];

    const viewedFiles = new Set(state.session.viewedFiles ?? []);
    const fileStatuses = state.diffPanel.parseFileStatuses();
    const commentCounts = _countComments(state.session);

    return state.diffPanel.openedFiles.map(
      (f) =>
        new FileTreeItem(
          f,
          commentCounts.get(f) ?? 0,
          viewedFiles.has(f),
          fileStatuses[f] ?? "M",
          state.diffPanel!,
          false,
          repoKey,
        ),
    );
  }

  private _buildFolderNodes(
    state: RepoReviewStateForTree,
    repoKey: string,
  ): FolderTreeItem[] {
    if (!state.session || !state.diffPanel) return [];

    const viewedFiles = new Set(state.session.viewedFiles ?? []);
    const fileStatuses = state.diffPanel.parseFileStatuses();
    const commentCounts = _countComments(state.session);

    const folderMap = new Map<string, FileTreeItem[]>();
    for (const f of state.diffPanel.openedFiles) {
      const dir = path.dirname(f);
      const folderKey = dir === "." ? "" : dir;
      if (!folderMap.has(folderKey)) {
        folderMap.set(folderKey, []);
      }
      folderMap
        .get(folderKey)!
        .push(
          new FileTreeItem(
            f,
            commentCounts.get(f) ?? 0,
            viewedFiles.has(f),
            fileStatuses[f] ?? "M",
            state.diffPanel!,
            true,
            repoKey,
          ),
        );
    }

    return Array.from(folderMap.entries())
      .sort(([a], [b]) => {
        if (a === "") return -1;
        if (b === "") return 1;
        return a.localeCompare(b);
      })
      .map(
        ([folderPath, children]) =>
          new FolderTreeItem(folderPath, children, repoKey),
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

// ─── Pure helpers ─────────────────────────────────────────────────────────────

function _countComments(session: ReviewSession): Map<string, number> {
  const counts = new Map<string, number>();
  for (const c of session.comments) {
    if (!c.resolved) {
      counts.set(c.filePath, (counts.get(c.filePath) ?? 0) + 1);
    }
  }
  return counts;
}
