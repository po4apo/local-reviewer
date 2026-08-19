import * as vscode from "vscode";
import type { ReviewScope, CommitInfo } from "./models";

// ─── VS Code built-in git extension types (minimal subset we need) ───────────

interface GitExtension {
  getAPI(version: 1): GitAPI;
}

interface GitAPI {
  readonly repositories: GitRepository[];
}

interface GitRepository {
  readonly rootUri: vscode.Uri;
  diff(cached?: boolean): Promise<string>;
  diffWithHEAD(path?: string): Promise<string | unknown[]>;
  diffBetween(ref1: string, ref2: string): Promise<unknown[]>;
  diffBetween(ref1: string, ref2: string, path: string): Promise<string>;
  getMergeBase(ref1: string, ref2: string): Promise<string | undefined>;
  show(ref: string, path: string): Promise<string>;
  log(options?: {
    range?: string;
    maxEntries?: number;
  }): Promise<Array<{ hash: string; message: string }>>;
  getBranches(query: { remote?: boolean }): Promise<Array<{ name?: string }>>;
  state: {
    HEAD: { name?: string; upstream?: { name: string } } | undefined;
    refs: Array<{ name?: string; type: number }>;
  };
}

// ─── Public interface ─────────────────────────────────────────────────────────

export interface GitService {
  /** Root URI of the workspace git repo */
  readonly rootUri: vscode.Uri;

  /** List of local branch names */
  getBranches(): Promise<string[]>;

  /** Currently checked-out branch name */
  getCurrentBranch(): Promise<string>;

  /** Default base branch (main or master) */
  getBaseBranch(): Promise<string>;

  /** Commits between base..HEAD as CommitInfo[] */
  getCommits(base: string): Promise<CommitInfo[]>;

  /** Raw unified diff for the given scope */
  getRawDiff(scope: ReviewScope): Promise<string>;

  /** List of changed file paths for the given scope */
  getChangedFiles(scope: ReviewScope): Promise<string[]>;

  /** File content at a given ref (uses git show ref:path) */
  getFileAtRef(ref: string, filePath: string): Promise<string>;

  /** Merge base between two refs */
  getMergeBase(ref1: string, ref2: string): Promise<string>;
}

// ─── Implementation ───────────────────────────────────────────────────────────

export class VsCodeGitService implements GitService {
  constructor(private readonly repo: GitRepository) {}

  get rootUri(): vscode.Uri {
    return this.repo.rootUri;
  }

  async getBranches(): Promise<string[]> {
    const refs = await this.repo.getBranches({ remote: false });
    return refs.map((r) => r.name ?? "").filter(Boolean);
  }

  async getCurrentBranch(): Promise<string> {
    return this.repo.state.HEAD?.name ?? "HEAD";
  }

  async getBaseBranch(): Promise<string> {
    const branches = await this.getBranches();
    if (branches.includes("main")) {
      return "main";
    }
    if (branches.includes("master")) {
      return "master";
    }
    return branches[0] ?? "main";
  }

  async getCommits(base: string): Promise<CommitInfo[]> {
    const current = await this.getCurrentBranch();
    const entries = await this.repo.log({
      range: `${base}..${current}`,
      maxEntries: 100,
    });
    return entries.map((e) => ({
      sha: e.hash,
      shortSha: e.hash.slice(0, 7),
      label: `${e.hash.slice(0, 7)} ${e.message.split("\n")[0]}`,
    }));
  }

  async getRawDiff(scope: ReviewScope): Promise<string> {
    // staged and uncommitted return raw diff strings directly — no per-file loop needed
    if (scope.kind === "staged") {
      return this.repo.diff(true);
    }
    if (scope.kind === "uncommitted") {
      return this.repo.diff(false);
    }

    // For ref-based scopes: diffBetween(ref1,ref2) returns Change[], not a string.
    // Fetch per-file diffs and join with headers so extractDiffSnippet can parse them.
    const changedFiles = await this.getChangedFiles(scope);
    if (changedFiles.length === 0) {
      return "";
    }

    switch (scope.kind) {
      case "all_changes": {
        const base = await this.getBaseBranch();
        const mergeBase = await this.getMergeBase(base, "HEAD");
        return this._buildRawDiff(mergeBase, "HEAD", changedFiles);
      }
      case "commit":
        return this._buildRawDiff(`${scope.sha}^`, scope.sha, changedFiles);
      case "base_branch": {
        const mergeBase = await this.getMergeBase(scope.branch, "HEAD");
        return this._buildRawDiff(mergeBase, "HEAD", changedFiles);
      }
    }
  }

  private async _buildRawDiff(
    ref1: string,
    ref2: string,
    files: string[],
  ): Promise<string> {
    const absoluteRoot = this.repo.rootUri.fsPath;
    const perFile = await Promise.all(
      files.map(async (f) => {
        try {
          const absPath = `${absoluteRoot}/${f}`;
          const fileDiff = await this.repo.diffBetween(ref1, ref2, absPath);
          return fileDiff
            ? `diff --git a/${f} b/${f}\n--- a/${f}\n+++ b/${f}\n${fileDiff}`
            : "";
        } catch {
          return "";
        }
      }),
    );
    return perFile.filter(Boolean).join("\n");
  }

  async getChangedFiles(scope: ReviewScope): Promise<string[]> {
    // staged/uncommitted: parse file paths from the diff string
    if (scope.kind === "staged" || scope.kind === "uncommitted") {
      const raw = await this.getRawDiff(scope);
      return this._parseFilesFromDiff(raw);
    }
    const changes = await this._getChanges(scope);
    const rootFsPath = this.repo.rootUri.fsPath;
    return changes.map((c: unknown) => {
      const change = c as { uri: vscode.Uri; originalUri: vscode.Uri };
      const fsPath = change.uri.fsPath;
      // Use repo-relative path to avoid multi-root asRelativePath issues
      if (fsPath.startsWith(rootFsPath + require("path").sep)) {
        return fsPath.slice(rootFsPath.length + 1);
      }
      return vscode.workspace.asRelativePath(change.uri, false);
    });
  }

  /** Parse file paths from a raw unified diff string. */
  private _parseFilesFromDiff(raw: string): string[] {
    const files: string[] = [];
    for (const line of raw.split("\n")) {
      // "+++ b/path/to/file" — the new-side path
      if (line.startsWith("+++ b/")) {
        const f = line.slice(6).trim();
        if (f && f !== "/dev/null") {
          files.push(f);
        }
      }
    }
    return [...new Set(files)]; // deduplicate
  }

  private async _getChanges(scope: ReviewScope): Promise<unknown[]> {
    switch (scope.kind) {
      case "staged":
      case "uncommitted":
        return []; // handled by getChangedFiles directly
      case "all_changes": {
        const base = await this.getBaseBranch();
        const mergeBase = await this.getMergeBase(base, "HEAD");
        return this.repo.diffBetween(mergeBase, "HEAD");
      }
      case "commit":
        return this.repo.diffBetween(`${scope.sha}^`, scope.sha);
      case "base_branch": {
        const mergeBase = await this.getMergeBase(scope.branch, "HEAD");
        return this.repo.diffBetween(mergeBase, "HEAD");
      }
    }
  }

  async getFileAtRef(ref: string, filePath: string): Promise<string> {
    const absolutePath = vscode.Uri.joinPath(
      this.repo.rootUri,
      filePath,
    ).fsPath;
    try {
      return await this.repo.show(ref, absolutePath);
    } catch {
      return "";
    }
  }

  async getMergeBase(ref1: string, ref2: string): Promise<string> {
    const base = await this.repo.getMergeBase(ref1, ref2);
    return base ?? ref1;
  }
}

// ─── Factory ──────────────────────────────────────────────────────────────────

/** Max time to wait for the git extension to discover a repository */
const REPO_DISCOVERY_TIMEOUT_MS = 5000;

/**
 * Gets a GitService for the given rootUri (or the first workspace folder if omitted).
 * When vscode.git is available, finds the repo whose rootUri best matches the provided uri.
 * Falls back to ChildProcessGitService when vscode.git is unavailable.
 */
export async function getGitService(
  log?: (msg: string) => void,
  rootUri?: vscode.Uri,
): Promise<GitService | undefined> {
  const emit = log ?? (() => {});

  const gitExt = vscode.extensions.getExtension<GitExtension>("vscode.git");
  if (!gitExt) {
    emit("getGitService: vscode.git extension not found — trying activation");
    const allExts = vscode.extensions.all.filter(
      (e) => e.id.toLowerCase().includes("git") && !e.id.includes("gitlens"),
    );
    emit(
      `getGitService: candidate git extensions: ${allExts.map((e) => e.id).join(", ")}`,
    );
    // Log total extension count to confirm extension host is fully loaded
    emit(
      `getGitService: total extensions loaded: ${vscode.extensions.all.length}`,
    );
    // Try waiting 2s then retry — Kiro may load vscode.git late
    await new Promise<void>((resolve) => setTimeout(resolve, 2000));
    const retryExt = vscode.extensions.getExtension<GitExtension>("vscode.git");
    if (!retryExt) {
      emit("getGitService: vscode.git still not found after retry");
      // Fall back to child_process git — works in any IDE with git in PATH
      const fallbackRoot =
        rootUri ?? vscode.workspace.workspaceFolders?.[0]?.uri;
      if (!fallbackRoot) {
        emit("getGitService: no workspace folder open");
        return undefined;
      }
      // Verify git is available and this is a git repo
      const { code } = await exec(
        "git rev-parse --show-toplevel",
        fallbackRoot.fsPath,
      );
      if (code !== 0) {
        emit("getGitService: git not found or not a git repo");
        return undefined;
      }
      emit(
        `getGitService: using child_process fallback, rootUri=${fallbackRoot.fsPath}`,
      );
      const gitBin = await findGit();
      emit(`getGitService: resolved git binary=${gitBin}`);
      return new ChildProcessGitService(fallbackRoot, emit, gitBin);
    }
    emit("getGitService: vscode.git found after retry");
    if (!retryExt.isActive) {
      await retryExt.activate();
    }
    const retryApi = retryExt.exports.getAPI(1);
    if (retryApi.repositories.length > 0) {
      const r = _pickBestRepo(retryApi.repositories, rootUri);
      emit(`getGitService: repo found after retry: ${r.rootUri.fsPath}`);
      return new VsCodeGitService(r);
    }
    return undefined;
  }

  if (!gitExt.isActive) {
    emit("getGitService: activating vscode.git extension");
    await gitExt.activate();
  }

  const api = gitExt.exports.getAPI(1);

  // Wait for API to be initialized if it isn't yet
  if ((api as unknown as { state: string }).state !== "initialized") {
    emit(
      `getGitService: git API state=${(api as unknown as { state: string }).state}, waiting for initialized`,
    );
    await new Promise<void>((resolve) => {
      const disposable = (
        api as unknown as {
          onDidChangeState: (cb: (state: string) => void) => {
            dispose(): void;
          };
        }
      ).onDidChangeState((state: string) => {
        if (state === "initialized") {
          disposable.dispose();
          resolve();
        }
      });
      // Also set a 3s max wait
      setTimeout(() => {
        disposable.dispose();
        resolve();
      }, 3000);
    });
  }

  emit(
    `getGitService: git API obtained, repositories.length=${api.repositories.length}`,
  );

  if (api.repositories.length > 0) {
    const repo = _pickBestRepo(api.repositories, rootUri);
    emit(`getGitService: using repo rootUri=${repo.rootUri.fsPath}`);
    return new VsCodeGitService(repo);
  }

  emit(
    `getGitService: no repos yet, waiting up to ${REPO_DISCOVERY_TIMEOUT_MS}ms for onDidOpenRepository`,
  );

  const repo = await new Promise<GitRepository | undefined>((resolve) => {
    const timeout = setTimeout(() => {
      disposable.dispose();
      resolve(undefined);
    }, REPO_DISCOVERY_TIMEOUT_MS);

    const disposable = (
      api as unknown as {
        onDidOpenRepository: (cb: (r: GitRepository) => void) => {
          dispose(): void;
        };
      }
    ).onDidOpenRepository((r: GitRepository) => {
      clearTimeout(timeout);
      disposable.dispose();
      resolve(r);
    });
  });

  if (!repo) {
    emit(
      `getGitService: timed out after ${REPO_DISCOVERY_TIMEOUT_MS}ms — no repo discovered. ` +
        `Workspace folders: ${vscode.workspace.workspaceFolders?.map((f) => f.uri.fsPath).join(", ") ?? "none"}`,
    );
    return undefined;
  }

  emit(
    `getGitService: repo discovered via event, rootUri=${repo.rootUri.fsPath}`,
  );
  return new VsCodeGitService(repo);
}

/**
 * Picks the best matching GitRepository for the given rootUri.
 * Prefers longest-path match; falls back to first repo.
 */
function _pickBestRepo(
  repos: GitRepository[],
  rootUri?: vscode.Uri,
): GitRepository {
  if (!rootUri || repos.length === 1) {
    return repos[0];
  }
  const target = rootUri.fsPath;
  // Find the repo whose rootUri is a prefix of target (or exact match), longest wins
  let best: GitRepository | undefined;
  let bestLen = -1;
  for (const r of repos) {
    const rPath = r.rootUri.fsPath;
    if (target.startsWith(rPath) && rPath.length > bestLen) {
      best = r;
      bestLen = rPath.length;
    }
  }
  return best ?? repos[0];
}

// ─── child_process fallback (works when vscode.git is unavailable e.g. Kiro) ─

// Common git locations on macOS — extension host may not inherit shell PATH
const GIT_PATHS = [
  "/usr/bin/git",
  "/usr/local/bin/git",
  "/opt/homebrew/bin/git",
  "git", // fallback to PATH
];

async function findGit(): Promise<string> {
  const fs = require("fs");
  for (const p of GIT_PATHS) {
    if (p === "git") {
      return p;
    } // try PATH as last resort
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {
      /* not found */
    }
  }
  return "git";
}

async function exec(
  cmd: string,
  cwd: string,
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    // Augment PATH with common locations so git is found even in sandboxed extension host
    const env = {
      ...process.env,
      PATH: [
        process.env.PATH,
        "/usr/bin",
        "/usr/local/bin",
        "/opt/homebrew/bin",
        "/opt/homebrew/sbin",
      ]
        .filter(Boolean)
        .join(":"),
    };
    require("child_process").exec(
      cmd,
      { cwd, maxBuffer: 50 * 1024 * 1024, env },
      (err: Error | null, stdout: string, stderr: string) => {
        resolve({
          stdout: stdout ?? "",
          stderr: stderr ?? "",
          code: (err as unknown as { code?: number })?.code ?? (err ? 1 : 0),
        });
      },
    );
  });
}

export class ChildProcessGitService implements GitService {
  constructor(
    readonly rootUri: vscode.Uri,
    private readonly _emit: (msg: string) => void = () => {},
    private readonly _git: string = "git",
  ) {}

  private get cwd(): string {
    return this.rootUri.fsPath;
  }

  private run(
    args: string,
  ): Promise<{ stdout: string; stderr: string; code: number }> {
    const cmd = `${this._git} ${args}`;
    this._emit(`git> ${cmd}`);
    return exec(cmd, this.cwd);
  }

  async getBranches(): Promise<string[]> {
    const { stdout } = await this.run("branch --format=%(refname:short)");
    return stdout
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
  }

  async getCurrentBranch(): Promise<string> {
    const { stdout } = await this.run("branch --show-current");
    return stdout.trim() || "HEAD";
  }

  async getBaseBranch(): Promise<string> {
    // 1. Try symbolic-ref for origin HEAD (most reliable)
    const { stdout: symRef, code: symCode } = await this.run(
      "symbolic-ref refs/remotes/origin/HEAD",
    );
    if (symCode === 0 && symRef.trim()) {
      // returns e.g. "refs/remotes/origin/main" → strip prefix
      const ref = symRef.trim().replace("refs/remotes/", "");
      this._emit(`getBaseBranch: origin HEAD ref=${ref}`);
      return ref; // e.g. "origin/main"
    }

    // 2. List remote tracking branches
    const { stdout: remoteOut } = await this.run(
      "branch -r --format=%(refname:short)",
    );
    const remotes = remoteOut
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    this._emit(`getBaseBranch: remote branches=${remotes.join(",")}`);
    for (const name of [
      "origin/main",
      "origin/master",
      "upstream/main",
      "upstream/master",
    ]) {
      if (remotes.includes(name)) {
        return name;
      }
    }
    // 3. Fall back to local branches
    const branches = await this.getBranches();
    this._emit(`getBaseBranch: local branches=${branches.join(",")}`);
    if (branches.includes("main")) return "main";
    if (branches.includes("master")) return "master";
    return branches[0] ?? "main";
  }

  async getCommits(base: string): Promise<CommitInfo[]> {
    const current = await this.getCurrentBranch();
    const { stdout } = await this.run(
      `log ${base}..${current} --pretty=format:%H%x00%s --max-count=100`,
    );
    return stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [hash, ...rest] = line.split("\x00");
        const sha = hash.trim();
        return {
          sha,
          shortSha: sha.slice(0, 7),
          label: `${sha.slice(0, 7)} ${rest.join("\x00").trim()}`,
        };
      });
  }

  async getRawDiff(scope: ReviewScope): Promise<string> {
    const { stdout } = await this.run(
      `diff ${await this._diffArgs(scope)} --unified=3`,
    );
    return stdout;
  }

  async getChangedFiles(scope: ReviewScope): Promise<string[]> {
    const args = await this._diffArgs(scope);
    const { stdout, stderr, code } = await this.run(`diff ${args} --name-only`);
    this._emit(
      `getChangedFiles: code=${code} files=[${stdout.trim().slice(0, 300)}] err=${stderr.trim().slice(0, 200)}`,
    );
    return stdout
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
  }

  async getFileAtRef(ref: string, filePath: string): Promise<string> {
    const { stdout, code } = await this.run(`show ${ref}:${filePath}`);
    return code === 0 ? stdout : "";
  }

  async getMergeBase(ref1: string, ref2: string): Promise<string> {
    const { stdout, code } = await this.run(`merge-base ${ref1} ${ref2}`);
    return code === 0 ? stdout.trim() : ref1;
  }

  private async _diffArgs(scope: ReviewScope): Promise<string> {
    switch (scope.kind) {
      case "staged":
        return "--cached";
      case "uncommitted":
        return "HEAD";
      case "commit":
        return `${scope.sha}^ ${scope.sha}`;
      case "all_changes": {
        const base = await this.getBaseBranch();
        const mb = await this.getMergeBase(base, "HEAD");
        return `${mb}..HEAD`;
      }
      case "base_branch": {
        const mb = await this.getMergeBase(scope.branch, "HEAD");
        return `${mb}..HEAD`;
      }
    }
  }
}
