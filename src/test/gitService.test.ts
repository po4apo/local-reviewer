import * as assert from "assert";
import * as sinon from "sinon";
import * as vscode from "vscode";
import { VsCodeGitService } from "../gitService";
import type { ReviewScope } from "../models";

// ─── Minimal mock of the VS Code git Repository ───────────────────────────────

interface MockState {
  HEAD: { name?: string } | undefined;
  refs: unknown[];
}

interface MockRepo {
  rootUri: vscode.Uri;
  state: MockState;
  diff: sinon.SinonStub;
  diffWithHEAD: sinon.SinonStub;
  diffBetween: sinon.SinonStub;
  getMergeBase: sinon.SinonStub;
  show: sinon.SinonStub;
  log: sinon.SinonStub;
  getBranches: sinon.SinonStub;
}

function makeMockRepo(
  overrides: Partial<{
    branches: string[];
    headName: string | undefined;
    logEntries: Array<{ hash: string; message: string }>;
    diffResult: string;
    diffBetweenResult: unknown[];
    mergeBase: string | undefined;
    showResult: string;
  }> = {},
): MockRepo {
  const opts = {
    branches: ["main", "feat/my-feature"],
    headName: "feat/my-feature" as string | undefined,
    logEntries: [
      { hash: "abc1234567890", message: "fix: correct error handling" },
      { hash: "def9876543210", message: "feat: add new endpoint" },
    ],
    diffResult:
      '--- a/src/api.ts\n+++ b/src/api.ts\n@@ -1 +1 @@\n+import x from "y";\n',
    diffBetweenResult: [
      {
        uri: vscode.Uri.file("/repo/src/api.ts"),
        originalUri: vscode.Uri.file("/repo/src/api.ts"),
      },
    ],
    mergeBase: "basesha123" as string | undefined,
    showResult: "file content at ref",
    ...overrides,
  };

  return {
    rootUri: vscode.Uri.file("/repo"),
    state: {
      HEAD: opts.headName !== undefined ? { name: opts.headName } : undefined,
      refs: [],
    },
    diff: sinon.stub().resolves(opts.diffResult),
    diffWithHEAD: sinon.stub().resolves(opts.diffResult),
    diffBetween: sinon.stub().resolves(opts.diffBetweenResult),
    getMergeBase: sinon.stub().resolves(opts.mergeBase),
    show: sinon.stub().resolves(opts.showResult),
    log: sinon.stub().resolves(opts.logEntries),
    getBranches: sinon.stub().resolves(opts.branches.map((name) => ({ name }))),
  };
}

// ─── Tests ────────────────────────────────────────────────────────────────────

describe("VsCodeGitService", () => {
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
  });
  afterEach(() => {
    sandbox.restore();
  });

  describe("getBranches", () => {
    it("returns all local branch names", async () => {
      const repo = makeMockRepo({ branches: ["main", "dev", "feat/x"] });
      const svc = new VsCodeGitService(repo as any);
      const branches = await svc.getBranches();
      assert.deepStrictEqual(branches, ["main", "dev", "feat/x"]);
    });

    it("filters out empty names", async () => {
      const repo = makeMockRepo();
      repo.getBranches = sinon
        .stub()
        .resolves([{ name: "main" }, { name: "" }]);
      const svc = new VsCodeGitService(repo as any);
      const branches = await svc.getBranches();
      assert.deepStrictEqual(branches, ["main"]);
    });
  });

  describe("getCurrentBranch", () => {
    it("returns HEAD branch name", async () => {
      const repo = makeMockRepo({ headName: "feat/my-feature" });
      const svc = new VsCodeGitService(repo as any);
      assert.strictEqual(await svc.getCurrentBranch(), "feat/my-feature");
    });

    it("returns HEAD when no branch state", async () => {
      const repo = makeMockRepo({ headName: undefined });
      const svc = new VsCodeGitService(repo as any);
      assert.strictEqual(await svc.getCurrentBranch(), "HEAD");
    });
  });

  describe("getBaseBranch", () => {
    it("prefers main over master", async () => {
      const repo = makeMockRepo({ branches: ["master", "main", "dev"] });
      const svc = new VsCodeGitService(repo as any);
      assert.strictEqual(await svc.getBaseBranch(), "main");
    });

    it("falls back to master when no main", async () => {
      const repo = makeMockRepo({ branches: ["master", "dev"] });
      const svc = new VsCodeGitService(repo as any);
      assert.strictEqual(await svc.getBaseBranch(), "master");
    });

    it("falls back to first branch when neither main nor master", async () => {
      const repo = makeMockRepo({ branches: ["develop", "feature"] });
      const svc = new VsCodeGitService(repo as any);
      assert.strictEqual(await svc.getBaseBranch(), "develop");
    });
  });

  describe("getCommits", () => {
    it("returns commits between base and HEAD", async () => {
      const repo = makeMockRepo();
      const svc = new VsCodeGitService(repo as any);
      const commits = await svc.getCommits("main");
      assert.strictEqual(commits.length, 2);
      assert.strictEqual(commits[0].shortSha, "abc1234");
      assert.strictEqual(commits[0].sha, "abc1234567890");
      assert.ok(commits[0].label.includes("fix: correct error handling"));
    });

    it("calls log with correct range", async () => {
      const repo = makeMockRepo({ headName: "feat/x" });
      const svc = new VsCodeGitService(repo as any);
      await svc.getCommits("main");
      assert.ok(
        repo.log.calledWith({ range: "main..feat/x", maxEntries: 100 }),
      );
    });
  });

  describe("getRawDiff", () => {
    it("staged scope calls diff(true)", async () => {
      const repo = makeMockRepo();
      const svc = new VsCodeGitService(repo as any);
      const scope: ReviewScope = { kind: "staged" };
      await svc.getRawDiff(scope);
      assert.ok(repo.diff.calledWith(true));
    });

    it("uncommitted scope calls diff(false)", async () => {
      const repo = makeMockRepo();
      const svc = new VsCodeGitService(repo as any);
      await svc.getRawDiff({ kind: "uncommitted" });
      assert.ok(repo.diff.calledWith(false));
    });

    it("commit scope calls diffBetween with sha^ and sha", async () => {
      const repo = makeMockRepo();
      const svc = new VsCodeGitService(repo as any);
      await svc.getRawDiff({
        kind: "commit",
        sha: "abc123",
        label: "abc123 msg",
      });
      assert.ok(repo.diffBetween.calledWith("abc123^", "abc123"));
    });

    it("all_changes scope uses merge base", async () => {
      const repo = makeMockRepo({ mergeBase: "merge-base-sha" });
      const svc = new VsCodeGitService(repo as any);
      await svc.getRawDiff({ kind: "all_changes" });
      assert.ok(repo.getMergeBase.called);
      assert.ok(repo.diffBetween.calledWith("merge-base-sha", "HEAD"));
    });

    it("base_branch scope uses merge base with that branch", async () => {
      const repo = makeMockRepo({ mergeBase: "base-branch-merge" });
      const svc = new VsCodeGitService(repo as any);
      await svc.getRawDiff({ kind: "base_branch", branch: "release/1.0" });
      assert.ok(repo.getMergeBase.calledWith("release/1.0", "HEAD"));
      assert.ok(repo.diffBetween.calledWith("base-branch-merge", "HEAD"));
    });
  });

  describe("getFileAtRef", () => {
    it("calls repo.show with absolute path", async () => {
      const repo = makeMockRepo({ showResult: "hello world" });
      const svc = new VsCodeGitService(repo as any);
      const content = await svc.getFileAtRef("HEAD", "src/api.ts");
      assert.strictEqual(content, "hello world");
      assert.ok(repo.show.calledOnce);
      const [ref, path] = repo.show.firstCall.args as [string, string];
      assert.strictEqual(ref, "HEAD");
      assert.ok(path.endsWith("src/api.ts"));
    });

    it("returns empty string when show throws", async () => {
      const repo = makeMockRepo();
      repo.show = sinon.stub().rejects(new Error("not found"));
      const svc = new VsCodeGitService(repo as any);
      const content = await svc.getFileAtRef("nonexistent", "missing.ts");
      assert.strictEqual(content, "");
    });
  });

  describe("getMergeBase", () => {
    it("returns merge base from repo", async () => {
      const repo = makeMockRepo({ mergeBase: "abc123mergebase" });
      const svc = new VsCodeGitService(repo as any);
      const result = await svc.getMergeBase("main", "HEAD");
      assert.strictEqual(result, "abc123mergebase");
    });

    it("falls back to ref1 when merge base is undefined", async () => {
      const repo = makeMockRepo({ mergeBase: undefined });
      const svc = new VsCodeGitService(repo as any);
      const result = await svc.getMergeBase("main", "HEAD");
      assert.strictEqual(result, "main");
    });
  });

  describe("getGitService integration", () => {
    it("does not throw when called inside VS Code", async () => {
      const { getGitService } = await import("../gitService");
      let threw = false;
      try {
        await getGitService();
      } catch {
        threw = true;
      }
      assert.strictEqual(threw, false, "getGitService() should not throw");
    });
  });
});
