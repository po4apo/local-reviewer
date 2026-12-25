import { buildMd } from "../outputBuilder";
import { generateReviewPrompt } from "../promptGenerator";
import { createSession, saveSession, loadSession } from "../commentStore";
import * as assert from "assert";
import { execFileSync } from "child_process";
import * as fs from "fs";
import * as sinon from "sinon";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { ChildProcessGitService, getGitService } from "../gitService";

describe("Git comparisons in a linked worktree", () => {
  let temp: string, cwd: string, first: string, second: string;
  let service: ChildProcessGitService;
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" });
  const write = (file: string, text: string) =>
    fs.writeFileSync(path.join(cwd, file), text);
  const commit = (subject: string) => {
    git("add", "-A");
    git("commit", "-qm", subject);
    return git("rev-parse", "HEAD").trim();
  };

  before(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), "local reviewer "));
    cwd = temp;
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.org");
    write("old name", "rename\n");
    write("removed", "removed\n");
    write("change", "before\n");
    first = commit("first");
    git("update-ref", "refs/remotes/origin/develop", first);
    git("worktree", "add", "-q", "-b", "feature", "work");
    cwd = path.join(temp, "work");
    git("mv", "old name", "новое имя");
    git("rm", "removed");
    write("transient", "temporary\n");
    write("added", "new\n");
    write("change", "after\n");
    second = commit("second");
    git("rm", "transient");
    write("change", "later\n");
    commit("third");
    write("change", "index\n");
    git("add", "change");
    write("change", "dirty\n");
    service = new ChildProcessGitService(vscode.Uri.file(cwd));
  });
  after(() => fs.rmSync(temp, { recursive: true, force: true }));

  it("discovers the worktree root and remote base", async () => {
    const svc = await getGitService(undefined, service.rootUri);
    assert.strictEqual(svc?.rootUri.fsPath, cwd);
    assert.ok((await service.getBranches()).includes("origin/develop"));
    assert.strictEqual(await service.getBaseBranch(), "origin/develop");
    assert.strictEqual((await service.getCommits("origin/develop")).length, 2);
    assert.strictEqual((await service.getCommits()).length, 3);
  });

  it("prefers an explicit base, then a distinct tracking branch", async () => {
    git("remote", "add", "origin", temp);
    git("update-ref", "refs/remotes/origin/release", second);
    git("branch", "--set-upstream-to=origin/release");
    assert.strictEqual(await service.getBaseBranch(), "origin/release");
    const config = sinon.stub(vscode.workspace, "getConfiguration").returns({
      get: () => "main",
    } as unknown as vscode.WorkspaceConfiguration);
    try {
      assert.strictEqual(await service.getBaseBranch(), "main");
    } finally {
      config.restore();
      git("branch", "--unset-upstream");
    }
  });

  it("compares the merge base to HEAD, including explicit remote branches", async () => {
    const all = await service.compare({ kind: "all_changes" });
    assert.strictEqual(all.oldRef, first);
    assert.strictEqual(all.newRef, git("rev-parse", "HEAD").trim());
    assert.deepStrictEqual(
      await service.compare({ kind: "base_branch", branch: "origin/develop" }),
      all,
    );
  });

  it("resolves abbreviated SHA and compares both historical blobs", async () => {
    const info = await service.resolveCommit(second.slice(0, 9));
    assert.strictEqual(info.sha, second);
    const diff = await service.compare({ kind: "commit", ...info });
    assert.strictEqual(diff.oldRef, first);
    assert.strictEqual(
      diff.raw,
      git("-c", "core.quotePath=false", "diff", "-M", first, second),
    );
    assert.deepStrictEqual(diff.files.map((f) => f.status).sort(), [
      "A",
      "A",
      "D",
      "M",
      "R",
    ]);
    const rename = diff.files.find((f) => f.status === "R")!;
    assert.strictEqual(rename.oldPath, "old name");
    assert.strictEqual(rename.path, "новое имя");
    assert.strictEqual(
      await service.getFileAtRef(diff.oldRef, rename.oldPath),
      "rename\n",
    );
    assert.strictEqual(
      await service.getFileAtRef(diff.newRef!, "change"),
      "after\n",
    );
    await assert.rejects(service.resolveCommit("HEAD; echo"));
  });

  it("handles a root commit without a parent", async () => {
    const diff = await service.compare({
      kind: "commit",
      sha: first,
      label: "first",
    });
    assert.strictEqual(diff.files.length, 3);
    assert.ok(diff.files.every((f) => f.status === "A"));
    assert.ok(diff.raw.includes("+before"));
  });

  it("separates staged and working tree contents", async () => {
    const staged = await service.compare({ kind: "staged" });
    assert.strictEqual(staged.raw, git("diff", "--cached"));
    assert.strictEqual(
      await service.getFileAtRef(staged.newRef!, "change"),
      "index\n",
    );
    assert.strictEqual(
      (await service.compare({ kind: "uncommitted" })).raw,
      git("diff", "HEAD"),
    );
  });

  it("reviews the net snapshot across adjacent commits and persists the endpoints", async () => {
    const third = git("rev-parse", "HEAD").trim();
    const scope = {
      kind: "commits" as const,
      shas: [second, third],
      base: first,
    };
    const file = path.join(temp, "session.json");
    saveSession(createSession(scope), file);
    const session = loadSession(file)!;
    assert.deepStrictEqual(session.scope, scope);
    const diff = await service.compare(session.scope);
    assert.strictEqual(
      diff.raw,
      git("-c", "core.quotePath=false", "diff", "-M", first, third),
    );
    assert.ok(!diff.files.some((f) => f.path === "transient"));
    assert.strictEqual(
      await service.getFileAtRef(diff.oldRef, "change"),
      "before\n",
    );
    assert.strictEqual(
      await service.getFileAtRef(diff.newRef!, "change"),
      "later\n",
    );
    const command = "git diff " + first + " " + third + " --";
    assert.ok(buildMd(session, "").includes(command));
    assert.ok(generateReviewPrompt(diff.raw, scope).includes(command));
  });

  it("rejects gaps, reversed ranges and incorrect saved bases", async () => {
    const third = git("rev-parse", "HEAD").trim();
    for (const shas of [
      [first, third],
      [third, second],
      [second, second],
    ]) {
      await assert.rejects(
        service.compare({ kind: "commits", shas, base: first }),
        /consecutive/,
      );
    }
    await assert.rejects(
      service.compare({ kind: "commits", shas: [second, third], base: second }),
      /base/,
    );
  });

  it("supports ranges starting at the root and ending before HEAD", async () => {
    const base = await service.getCommitBase(first);
    const diff = await service.compare({
      kind: "commits",
      shas: [first, second],
      base,
    });
    assert.ok(
      diff.files.length > 0 && diff.files.every((f) => f.status === "A"),
    );
    assert.strictEqual(
      await service.getFileAtRef(diff.newRef!, "change"),
      "after\n",
    );
  });

  it("compares merge commits against parent one", async () => {
    const tree = git("rev-parse", "HEAD^{tree}").trim();
    const merge = git(
      "commit-tree",
      tree,
      "-p",
      second,
      "-p",
      first,
      "-m",
      "merge",
    ).trim();
    const diff = await service.compare({
      kind: "commit",
      sha: merge,
      label: "merge",
    });
    assert.strictEqual(diff.oldRef, second);
    assert.deepStrictEqual(
      diff.files.map((f) => f.path),
      ["change", "transient"],
    );
    assert.strictEqual(diff.raw, git("diff", merge + "^1", merge));

    const range = await service.compare({
      kind: "commits",
      shas: [second, merge],
      base: first,
    });
    assert.strictEqual(
      range.raw,
      git("-c", "core.quotePath=false", "diff", "-M", first, merge),
    );
    await assert.rejects(
      service.compare({
        kind: "commits",
        shas: [first, merge],
        base: await service.getCommitBase(first),
      }),
      /consecutive/,
    );
  });
});
