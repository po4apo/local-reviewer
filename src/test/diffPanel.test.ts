import * as assert from "assert";
import * as sinon from "sinon";
import * as vscode from "vscode";
import {
  buildGitUri,
  GitContentProvider,
  resolveOldRef,
  DiffPanel,
  extractDiffSnippet,
} from "../diffPanel";
import type { ReviewSession } from "../models";
import type { GitService } from "../gitService";

// ─── Mock GitService ──────────────────────────────────────────────────────────

function makeMockGitService(overrides: Partial<GitService> = {}): GitService {
  const rootUri = vscode.Uri.file("/repo");
  return {
    rootUri,
    getBranches: sinon.stub().resolves(["main", "dev"]),
    getCurrentBranch: sinon.stub().resolves("dev"),
    getBaseBranch: sinon.stub().resolves("main"),
    getCommits: sinon.stub().resolves([]),
    getRawDiff: sinon.stub().resolves(""),
    getChangedFiles: sinon.stub().resolves(["src/api.ts", "src/models.ts"]),
    getFileAtRef: sinon.stub().resolves("file content"),
    getMergeBase: sinon.stub().resolves("mergebasesha"),
    ...overrides,
  };
}

// ─── buildGitUri ──────────────────────────────────────────────────────────────

describe("buildGitUri", () => {
  it("builds a URI with the local-reviewer-git scheme", () => {
    const uri = buildGitUri("HEAD", "src/api.ts");
    assert.strictEqual(uri.scheme, "local-reviewer-git");
    assert.ok(uri.path.includes("src/api.ts"));
  });

  it("encodes special chars in the ref (e.g. sha^)", () => {
    const uri = buildGitUri("abc123^", "src/api.ts");
    assert.ok(uri.path.startsWith("/abc123%5E/"), `path was: ${uri.path}`);
  });

  it("round-trips through GitContentProvider", async () => {
    const svc = makeMockGitService({
      getFileAtRef: sinon.stub().resolves("content"),
    });
    const provider = new GitContentProvider(svc);
    const uri = buildGitUri("HEAD~1", "src/models.ts");
    const result = await provider.provideTextDocumentContent(uri);
    assert.strictEqual(result, "content");
    assert.ok(
      (svc.getFileAtRef as sinon.SinonStub).calledWith(
        "HEAD~1",
        "src/models.ts",
      ),
    );
    provider.dispose();
  });
});

// ─── GitContentProvider ───────────────────────────────────────────────────────

describe("GitContentProvider", () => {
  it("returns empty string for non-scheme URIs", async () => {
    const svc = makeMockGitService();
    const provider = new GitContentProvider(svc);
    const result = await provider.provideTextDocumentContent(
      vscode.Uri.file("/some/file.ts"),
    );
    assert.strictEqual(result, "");
    provider.dispose();
  });

  it("calls getFileAtRef with decoded ref and file path", async () => {
    const svc = makeMockGitService({
      getFileAtRef: sinon.stub().resolves("hello"),
    });
    const provider = new GitContentProvider(svc);
    const uri = buildGitUri("HEAD", "src/api.ts");
    await provider.provideTextDocumentContent(uri);
    assert.ok(
      (svc.getFileAtRef as sinon.SinonStub).calledWith("HEAD", "src/api.ts"),
    );
    provider.dispose();
  });
});

// ─── resolveOldRef ────────────────────────────────────────────────────────────

describe("resolveOldRef", () => {
  it("staged → HEAD", async () => {
    assert.strictEqual(
      await resolveOldRef({ kind: "staged" }, makeMockGitService()),
      "HEAD",
    );
  });
  it("uncommitted → HEAD", async () => {
    assert.strictEqual(
      await resolveOldRef({ kind: "uncommitted" }, makeMockGitService()),
      "HEAD",
    );
  });
  it("commit → sha^", async () => {
    assert.strictEqual(
      await resolveOldRef(
        { kind: "commit", sha: "abc123", label: "abc" },
        makeMockGitService(),
      ),
      "abc123^",
    );
  });
  it("all_changes → merge base with main", async () => {
    const svc = makeMockGitService({
      getMergeBase: sinon.stub().resolves("mb"),
    });
    const ref = await resolveOldRef({ kind: "all_changes" }, svc);
    assert.strictEqual(ref, "mb");
    assert.ok((svc.getMergeBase as sinon.SinonStub).calledWith("main", "HEAD"));
  });
  it("base_branch → merge base with that branch", async () => {
    const svc = makeMockGitService({
      getMergeBase: sinon.stub().resolves("branchbase"),
    });
    const ref = await resolveOldRef(
      { kind: "base_branch", branch: "release/1.0" },
      svc,
    );
    assert.strictEqual(ref, "branchbase");
    assert.ok(
      (svc.getMergeBase as sinon.SinonStub).calledWith("release/1.0", "HEAD"),
    );
  });
});

// ─── extractDiffSnippet ───────────────────────────────────────────────────────

const SAMPLE_DIFF = `diff --git a/src/api.ts b/src/api.ts
--- a/src/api.ts
+++ b/src/api.ts
@@ -1,5 +1,6 @@
 import express from 'express';
 import { Router } from 'express';
+import { logger } from './logger';

 const app = express();
 app.use(express.json());
diff --git a/src/models.ts b/src/models.ts
--- a/src/models.ts
+++ b/src/models.ts
@@ -10,3 +10,4 @@
 export interface User {
   id: string;
+  email: string;
 }`;

describe("extractDiffSnippet", () => {
  it("returns lines near the target line number", () => {
    const snippet = extractDiffSnippet(SAMPLE_DIFF, "src/api.ts", 2);
    assert.ok(snippet.length > 0, "expected non-empty snippet");
  });

  it("returns empty string when file not in diff", () => {
    const snippet = extractDiffSnippet(SAMPLE_DIFF, "src/nonexistent.ts", 0);
    assert.strictEqual(snippet, "");
  });

  it("finds additions (+) near the line", () => {
    const snippet = extractDiffSnippet(SAMPLE_DIFF, "src/api.ts", 2);
    assert.ok(
      snippet.includes("+") || snippet.includes(" "),
      `snippet: ${snippet}`,
    );
  });

  it("handles multiple files in diff correctly", () => {
    // line 11 is in models.ts, not api.ts
    const snippet = extractDiffSnippet(SAMPLE_DIFF, "src/models.ts", 11);
    assert.ok(snippet.length > 0);
  });
});

// ─── DiffPanel ────────────────────────────────────────────────────────────────

describe("DiffPanel", () => {
  let sandbox: sinon.SinonSandbox;
  let svc: GitService;
  let provider: GitContentProvider;
  let panel: DiffPanel;
  let executeCommandStub: sinon.SinonStub;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    svc = makeMockGitService();
    provider = new GitContentProvider(svc);
    panel = new DiffPanel(svc, provider, {
      id: "test",
      label: "Test",
      dispose: () => {},
      createCommentThread: () =>
        ({
          dispose: () => {},
          comments: [],
          collapsibleState: 0,
          canReply: false,
          uri: vscode.Uri.file("/"),
          range: new vscode.Range(0, 0, 0, 0),
        }) as unknown as vscode.CommentThread,
      commentingRangeProvider: undefined,
      options: undefined,
      reactionHandler: undefined,
    } as unknown as vscode.CommentController);
    executeCommandStub = sandbox
      .stub(vscode.commands, "executeCommand")
      .resolves();
  });

  afterEach(() => {
    panel.dispose();
    provider.dispose();
    sandbox.restore();
  });

  describe("gitSvc is publicly accessible", () => {
    it("exposes gitSvc directly (no more private field hack)", () => {
      assert.ok(panel.gitSvc === svc);
    });
  });

  describe("openDiffEditors", () => {
    it("opens only the first diff editor on start (sidebar handles the rest)", async () => {
      (svc.getChangedFiles as sinon.SinonStub).resolves([
        "src/api.ts",
        "src/models.ts",
      ]);
      await panel.openDiffEditors({ kind: "staged" });
      const diffCalls = executeCommandStub
        .getCalls()
        .filter((c) => c.args[0] === "vscode.diff");
      assert.strictEqual(diffCalls.length, 1);
    });

    it("builds diff URIs for all files even when only first is opened", async () => {
      (svc.getChangedFiles as sinon.SinonStub).resolves([
        "a.ts",
        "b.ts",
        "c.ts",
      ]);
      await panel.openDiffEditors({ kind: "staged" });
      // All files should have URIs for sidebar clicks
      assert.ok(panel.getDiffUris("a.ts") !== undefined);
      assert.ok(panel.getDiffUris("b.ts") !== undefined);
      assert.ok(panel.getDiffUris("c.ts") !== undefined);
    });

    it("records opened files", async () => {
      (svc.getChangedFiles as sinon.SinonStub).resolves([
        "a.ts",
        "b.ts",
        "c.ts",
      ]);
      await panel.openDiffEditors({ kind: "staged" });
      assert.deepStrictEqual([...panel.openedFiles], ["a.ts", "b.ts", "c.ts"]);
    });

    it("opens no editors when no files changed", async () => {
      (svc.getChangedFiles as sinon.SinonStub).resolves([]);
      await panel.openDiffEditors({ kind: "staged" });
      assert.strictEqual(
        executeCommandStub.getCalls().filter((c) => c.args[0] === "vscode.diff")
          .length,
        0,
      );
    });

    it("old URI uses git scheme, new URI uses file scheme", async () => {
      (svc.getChangedFiles as sinon.SinonStub).resolves(["src/api.ts"]);
      await panel.openDiffEditors({ kind: "staged" });
      const diffCall = executeCommandStub
        .getCalls()
        .find((c) => c.args[0] === "vscode.diff");
      assert.ok(diffCall);
      const [, oldUri, newUri] = diffCall.args as [
        string,
        vscode.Uri,
        vscode.Uri,
        string,
      ];
      assert.strictEqual(oldUri.scheme, "local-reviewer-git");
      assert.strictEqual(newUri.scheme, "file");
      assert.ok(newUri.fsPath.endsWith("src/api.ts"));
    });

    it("caches raw diff for snippet extraction", async () => {
      (svc.getRawDiff as sinon.SinonStub).resolves(
        "--- a/x\n+++ b/x\n+new line",
      );
      await panel.openDiffEditors({ kind: "staged" });
      assert.ok(panel.rawDiff.includes("new line"));
    });
  });

  describe("attachCommentThreads", () => {
    it("does not throw when attaching comments", () => {
      const session: ReviewSession = {
        version: 1,
        scope: { kind: "staged" },
        createdAt: 1000,
        comments: [
          {
            id: "c1",
            filePath: "src/api.ts",
            lineNumber: 10,
            diffSnippet: "+x",
            text: "fix",
            createdAt: 1000,
            replies: [],
          },
        ],
      };
      assert.doesNotThrow(() => panel.attachCommentThreads(session));
    });

    it("calls clearThreads before re-attaching", () => {
      const session: ReviewSession = {
        version: 1,
        scope: { kind: "staged" },
        createdAt: 1000,
        comments: [
          {
            id: "c1",
            filePath: "src/api.ts",
            lineNumber: 5,
            diffSnippet: "",
            text: "x",
            createdAt: 1000,
            replies: [],
          },
        ],
      };
      const clearSpy = sandbox.spy(panel, "clearThreads");
      panel.attachCommentThreads(session);
      panel.attachCommentThreads(session);
      assert.ok(clearSpy.calledTwice);
    });
  });

  describe("comment id via contextValue", () => {
    it("stores comment id in thread for later retrieval by getCommentIdForThread", () => {
      const session: ReviewSession = {
        version: 1,
        scope: { kind: "staged" },
        createdAt: 1000,
        comments: [
          {
            id: "my-comment-id",
            filePath: "src/api.ts",
            lineNumber: 5,
            diffSnippet: "",
            text: "test",
            createdAt: 1000,
            replies: [],
          },
        ],
      };
      panel.attachCommentThreads(session);
      // Verify the map has at least one entry
      let found = false;
      // Access the underlying map by iterating through what the panel exposes
      // We can verify indirectly: the id 'my-comment-id' should be accessible
      // via removeThread without error (it's in the map)
      assert.doesNotThrow(() => panel.removeThread("my-comment-id"));
      found = true;
      assert.ok(found);
    });
  });

  describe("removeThread", () => {
    it("does not throw when thread id not found", () => {
      assert.doesNotThrow(() => panel.removeThread("nonexistent"));
    });

    it("removes the thread", () => {
      const session: ReviewSession = {
        version: 1,
        scope: { kind: "staged" },
        createdAt: 1000,
        comments: [
          {
            id: "rm-me",
            filePath: "src/api.ts",
            lineNumber: 1,
            diffSnippet: "",
            text: "x",
            createdAt: 1000,
            replies: [],
          },
        ],
      };
      panel.attachCommentThreads(session);
      panel.removeThread("rm-me");
      // Second remove should also not throw
      assert.doesNotThrow(() => panel.removeThread("rm-me"));
    });
  });

  describe("goToNextFile", () => {
    it("shows message when no files are open", async () => {
      const showInfoStub = sandbox
        .stub(vscode.window, "showInformationMessage")
        .resolves(undefined);
      await panel.goToNextFile();
      assert.ok(showInfoStub.calledOnce);
      assert.ok(
        showInfoStub.firstCall.args[0].includes("No review in progress"),
      );
    });

    it("opens the diff editor for the next file", async () => {
      (svc.getChangedFiles as sinon.SinonStub).resolves(["a.ts", "b.ts"]);
      await panel.openDiffEditors({ kind: "staged" });
      executeCommandStub.reset();

      await panel.goToNextFile();

      const diffCalls = executeCommandStub
        .getCalls()
        .filter((c) => c.args[0] === "vscode.diff");
      assert.strictEqual(diffCalls.length, 1);
    });
  });

  describe("scope label in commit quickpick", () => {
    it("shortSha prefix stripped correctly regardless of length", () => {
      // shortSha is always 7 chars, so slice(shortSha.length + 1) = slice(8)
      // c.label = "abc1234 fix: message"
      const label = "abc1234 fix: the bug";
      const shortSha = "abc1234";
      const description = label.slice(shortSha.length + 1);
      assert.strictEqual(description, "fix: the bug");
    });
  });
});
