import { execFile } from "child_process";
import { devNull } from "os";
import { promisify } from "util";
import * as vscode from "vscode";
import type { ReviewScope, CommitInfo } from "./models";

const execute = promisify(execFile);

export interface FileChange {
  path: string;
  oldPath: string;
  status: "M" | "A" | "D" | "R";
}

export interface Comparison {
  label: string;
  base?: string;
  oldRef: string;
  newRef?: string;
  files: FileChange[];
  raw: string;
}

export interface GitService {
  readonly rootUri: vscode.Uri;
  getBranches(): Promise<string[]>;
  getBaseBranch(): Promise<string>;
  getCommits(base?: string, firstParent?: boolean): Promise<CommitInfo[]>;
  getCommitBase(sha: string): Promise<string>;
  resolveCommit(sha: string): Promise<CommitInfo>;
  compare(scope: ReviewScope): Promise<Comparison>;
  getFileAtRef(ref: string, filePath: string): Promise<string>;
}

function commitInfo(line: string): CommitInfo {
  const [sha, subject] = line.split("\0");
  const shortSha = sha.slice(0, 7);
  return { sha, shortSha, label: shortSha + " " + subject };
}

function parseChanges(output: string): FileChange[] {
  const fields = output.split("\0");
  const files: FileChange[] = [];
  for (let i = 0; i < fields.length - 1; ) {
    const code = fields[i++][0];
    const oldPath = fields[i++];
    const path = code === "R" ? fields[i++] : oldPath;
    const status = code === "R" || code === "A" || code === "D" ? code : "M";
    files.push({ path, oldPath, status });
  }
  return files;
}

// Use the same Git plumbing for VS Code and standalone hosts. Always run
// inside the selected worktree, including while vscode.git is discovering repos.
export class ChildProcessGitService implements GitService {
  constructor(
    readonly rootUri: vscode.Uri,
    private readonly git = "git",
  ) {}

  private async run(...args: string[]): Promise<string> {
    const { stdout } = await execute(this.git, args, {
      cwd: this.rootUri.fsPath,
      maxBuffer: 50 * 1024 * 1024,
      encoding: "utf8",
    });
    return stdout;
  }

  async root(): Promise<string> {
    return (await this.run("rev-parse", "--show-toplevel")).trimEnd();
  }

  async getBranches(): Promise<string[]> {
    const refs = await this.run(
      "for-each-ref",
      "--format=%(refname:strip=2)",
      "refs/heads",
      "refs/remotes",
    );
    return refs.split("\n").filter((name) => name && !name.endsWith("/HEAD"));
  }

  async getBaseBranch(): Promise<string> {
    const configured = vscode.workspace
      .getConfiguration("localReviewer", this.rootUri)
      .get<string>("baseBranch")
      ?.trim();
    const branches = await this.getBranches();
    if (configured) {
      if (branches.includes(configured)) return configured;
      throw new Error("Unknown localReviewer.baseBranch: " + configured);
    }
    const current = (await this.run("branch", "--show-current")).trim();
    const upstream =
      current &&
      (
        await this.run(
          "for-each-ref",
          "--format=%(upstream:short)",
          "refs/heads/" + current,
        )
      ).trim();
    const remoteHead = (
      await this.run(
        "for-each-ref",
        "--format=%(symref:short)",
        "refs/remotes/origin/HEAD",
      )
    ).trim();
    const candidates = [
      upstream?.endsWith("/" + current) ? "" : upstream,
      "origin/develop",
      remoteHead,
      "origin/main",
      "origin/master",
      "upstream/develop",
      "upstream/main",
      "upstream/master",
      "develop",
      "main",
      "master",
      upstream,
      current,
    ];
    const base = candidates.find((name) => branches.includes(name));
    if (!base)
      throw new Error("Select a base branch or set localReviewer.baseBranch.");
    return base;
  }

  async getCommits(base?: string, firstParent = false): Promise<CommitInfo[]> {
    const log = await this.run(
      "log",
      ...(firstParent ? ["--first-parent"] : []),
      "--format=%H%x00%s",
      "-100",
      "--end-of-options",
      base ? base + "..HEAD" : "HEAD",
      "--",
    );
    return log.split("\n").filter(Boolean).map(commitInfo);
  }

  async resolveCommit(sha: string): Promise<CommitInfo> {
    if (!/^[a-f0-9]{4,64}$/i.test(sha)) throw new Error("Invalid commit SHA");
    const line = await this.run(
      "show",
      "-s",
      "--format=%H%x00%s",
      sha + "^{commit}",
      "--",
    );
    return commitInfo(line.trimEnd());
  }

  async getCommitBase(sha: string): Promise<string> {
    // At a shallow boundary the real parent may be missing locally. Only an
    // actual root commit should be compared with the empty tree.
    const header = (await this.run("cat-file", "commit", "--", sha)).split(
      "\n\n",
      1,
    )[0];
    const parent = header.match(/^parent ([0-9a-f]+)$/m)?.[1];
    return (
      parent ?? (await this.run("hash-object", "-t", "tree", devNull)).trim()
    );
  }

  async compare(scope: ReviewScope): Promise<Comparison> {
    let oldRef = "HEAD";
    let newRef: string | undefined;
    let base: string | undefined;
    let label: string;
    let args: string[];
    if (scope.kind === "commit") {
      newRef = (await this.resolveCommit(scope.sha)).sha;
      oldRef = await this.getCommitBase(newRef);
      label = oldRef.slice(0, 8) + " → " + newRef.slice(0, 8);
      args = ["diff", oldRef, newRef];
    } else if (scope.kind === "commits") {
      // Sessions can be edited on disk. Verify the whole chain before using
      // either endpoint, even when HEAD has moved since selection.
      const { shas } = scope;
      if (
        !Array.isArray(shas) ||
        shas.length < 2 ||
        !shas.every(
          (sha) =>
            typeof sha === "string" &&
            /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha),
        )
      ) {
        throw new Error("Invalid commit selection.");
      }
      newRef = shas.at(-1)! as string;
      const chain = (
        await this.run(
          "rev-list",
          "--first-parent",
          "--reverse",
          "--max-count=" + shas.length,
          newRef,
          "--",
        )
      )
        .trim()
        .split("\n");
      if (shas.some((sha, i) => sha !== chain[i])) {
        throw new Error(
          "Select consecutive commits on the first-parent history.",
        );
      }
      oldRef = await this.getCommitBase(shas[0]);
      if (oldRef !== scope.base)
        throw new Error("The saved commit range has a different base.");
      label =
        shas.length +
        " commits · " +
        shas[0].slice(0, 7) +
        " → " +
        newRef.slice(0, 7);
      args = ["diff", oldRef, newRef];
    } else if (scope.kind === "staged") {
      args = ["diff", "--cached"];
      label = "HEAD → index";
      newRef = ":";
    } else if (scope.kind === "uncommitted") {
      args = ["diff", "HEAD"];
      label = "HEAD → working tree";
    } else {
      base =
        scope.kind === "base_branch"
          ? scope.branch
          : await this.getBaseBranch();
      newRef = (await this.run("rev-parse", "HEAD")).trim();
      oldRef = (await this.run("merge-base", "--", base, newRef)).trim();
      label =
        base +
        " (" +
        oldRef.slice(0, 8) +
        ") → HEAD (" +
        newRef.slice(0, 8) +
        ")";
      args = ["diff", oldRef, newRef];
    }
    const diff = [
      "-c",
      "core.quotePath=false",
      ...args,
      "--find-renames",
      "--no-ext-diff",
      "--no-textconv",
      "--no-color",
    ];
    const [raw, changes] = await Promise.all([
      this.run(...diff, "-p", "--src-prefix=a/", "--dst-prefix=b/", "--"),
      this.run(...diff, "--name-status", "-z", "--"),
    ]);
    return { label, base, oldRef, newRef, raw, files: parseChanges(changes) };
  }

  async getFileAtRef(ref: string, file: string): Promise<string> {
    const spec = ref === ":" ? ":" + file : ref + ":" + file;
    return this.run("cat-file", "blob", "--", spec);
  }
}

export async function getGitService(
  log?: (msg: string) => void,
  rootUri = vscode.workspace.workspaceFolders?.[0]?.uri,
): Promise<GitService | undefined> {
  if (!rootUri || rootUri.scheme !== "file") return;
  const extension = vscode.extensions.getExtension<{
    getAPI(version: 1): { git: { path: string } };
  }>("vscode.git");
  const api = await extension?.activate().then(
    (ext) => ext.getAPI(1),
    () => undefined,
  );
  const service = new ChildProcessGitService(rootUri, api?.git?.path);
  try {
    if (vscode.Uri.file(await service.root()).fsPath === rootUri.fsPath)
      return service;
  } catch (error) {
    log?.("Git discovery failed: " + String(error));
  }
  return undefined;
}
