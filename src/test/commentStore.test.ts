import * as assert from "assert";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  addComment,
  updateComment,
  deleteComment,
  createSession,
  loadSession,
  saveSession,
  clearSession,
} from "../commentStore";
import type { ReviewComment, ReviewSession } from "../models";

function makeComment(overrides: Partial<ReviewComment> = {}): ReviewComment {
  return {
    id: "test-id-1",
    filePath: "src/api.ts",
    lineNumber: 42,
    diffSnippet: "+  const x = 1;",
    text: "this needs a type annotation",
    createdAt: 1000000,
    ...overrides,
  };
}

function makeTmpPath(): string {
  return path.join(os.tmpdir(), `local-reviewer-test-${Date.now()}.json`);
}

describe("commentStore — pure functions", () => {
  describe("createSession", () => {
    it("creates a valid empty session", () => {
      const session = createSession({ kind: "all_changes" });
      assert.strictEqual(session.version, 1);
      assert.strictEqual(session.comments.length, 0);
      assert.deepStrictEqual(session.scope, { kind: "all_changes" });
      assert.ok(session.createdAt > 0);
    });
  });

  describe("addComment", () => {
    it("adds a comment without mutating original", () => {
      const session = createSession({ kind: "staged" });
      const comment = makeComment();
      const next = addComment(session, comment);

      assert.strictEqual(session.comments.length, 0);
      assert.strictEqual(next.comments.length, 1);
      assert.strictEqual(next.comments[0].id, "test-id-1");
    });

    it("preserves existing comments", () => {
      const session = createSession({ kind: "staged" });
      const s1 = addComment(session, makeComment({ id: "a" }));
      const s2 = addComment(s1, makeComment({ id: "b" }));
      assert.strictEqual(s2.comments.length, 2);
      assert.strictEqual(s2.comments[0].id, "a");
      assert.strictEqual(s2.comments[1].id, "b");
    });
  });

  describe("updateComment", () => {
    it("updates matching comment text", () => {
      const session = addComment(
        createSession({ kind: "staged" }),
        makeComment({ id: "x", text: "original" }),
      );
      const next = updateComment(session, "x", "updated text");
      assert.strictEqual(next.comments[0].text, "updated text");
    });

    it("does not mutate other comments", () => {
      let session = createSession({ kind: "staged" });
      session = addComment(session, makeComment({ id: "a", text: "aaa" }));
      session = addComment(session, makeComment({ id: "b", text: "bbb" }));
      const next = updateComment(session, "a", "new a");
      assert.strictEqual(next.comments[0].text, "new a");
      assert.strictEqual(next.comments[1].text, "bbb");
    });

    it("returns unchanged session when id not found", () => {
      const session = addComment(
        createSession({ kind: "staged" }),
        makeComment({ id: "x" }),
      );
      const next = updateComment(session, "nonexistent", "text");
      assert.strictEqual(next.comments.length, 1);
      assert.strictEqual(next.comments[0].id, "x");
    });
  });

  describe("deleteComment", () => {
    it("removes comment by id", () => {
      let session = createSession({ kind: "staged" });
      session = addComment(session, makeComment({ id: "a" }));
      session = addComment(session, makeComment({ id: "b" }));
      const next = deleteComment(session, "a");
      assert.strictEqual(next.comments.length, 1);
      assert.strictEqual(next.comments[0].id, "b");
    });

    it("returns unchanged session when id not found", () => {
      const session = addComment(
        createSession({ kind: "staged" }),
        makeComment({ id: "x" }),
      );
      const next = deleteComment(session, "nonexistent");
      assert.strictEqual(next.comments.length, 1);
    });
  });
});

describe("commentStore — persistence", () => {
  let tmpPath: string;

  beforeEach(() => {
    tmpPath = makeTmpPath();
  });
  afterEach(() => {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      /* ignore */
    }
    try {
      fs.unlinkSync(`${tmpPath}.tmp`);
    } catch {
      /* ignore */
    }
  });

  describe("saveSession / loadSession", () => {
    it("round-trips a session through disk", () => {
      const session: ReviewSession = {
        version: 1,
        scope: { kind: "commit", sha: "abc123", label: "abc123 fix" },
        comments: [makeComment()],
        createdAt: 12345678,
      };

      saveSession(session, tmpPath);
      const loaded = loadSession(tmpPath);

      assert.ok(loaded !== null);
      assert.strictEqual(loaded.version, 1);
      assert.strictEqual(loaded.comments.length, 1);
      assert.strictEqual(loaded.comments[0].id, "test-id-1");
      assert.deepStrictEqual(loaded.scope, {
        kind: "commit",
        sha: "abc123",
        label: "abc123 fix",
      });
    });

    it("creates parent directory if it does not exist", () => {
      const nestedPath = path.join(
        os.tmpdir(),
        `lr-test-${Date.now()}`,
        "sub",
        "review.json",
      );
      try {
        const session = createSession({ kind: "staged" });
        saveSession(session, nestedPath);
        assert.ok(fs.existsSync(nestedPath));
      } finally {
        try {
          fs.rmSync(path.dirname(path.dirname(nestedPath)), {
            recursive: true,
          });
        } catch {
          /* ignore */
        }
      }
    });

    it("writes atomically (no partial writes visible)", () => {
      // After save, .tmp file should not exist
      const session = createSession({ kind: "staged" });
      saveSession(session, tmpPath);
      assert.ok(fs.existsSync(tmpPath));
      assert.ok(!fs.existsSync(`${tmpPath}.tmp`));
    });
  });

  describe("loadSession", () => {
    it("returns null for missing file", () => {
      assert.strictEqual(loadSession("/nonexistent/path/review.json"), null);
    });

    it("returns null for corrupt JSON", () => {
      fs.writeFileSync(tmpPath, "not valid json", "utf8");
      assert.strictEqual(loadSession(tmpPath), null);
    });

    it("returns null for valid JSON with wrong shape", () => {
      fs.writeFileSync(tmpPath, JSON.stringify({ foo: "bar" }), "utf8");
      assert.strictEqual(loadSession(tmpPath), null);
    });

    it("returns null for version mismatch", () => {
      fs.writeFileSync(
        tmpPath,
        JSON.stringify({
          version: 2,
          scope: { kind: "staged" },
          comments: [],
          createdAt: 123,
        }),
        "utf8",
      );
      assert.strictEqual(loadSession(tmpPath), null);
    });
  });

  describe("clearSession", () => {
    it("deletes the file", () => {
      const session = createSession({ kind: "staged" });
      saveSession(session, tmpPath);
      assert.ok(fs.existsSync(tmpPath));
      clearSession(tmpPath);
      assert.ok(!fs.existsSync(tmpPath));
    });

    it("does not throw when file does not exist", () => {
      assert.doesNotThrow(() => clearSession("/nonexistent/path.json"));
    });
  });
});
