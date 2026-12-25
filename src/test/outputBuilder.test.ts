import * as assert from "assert";
import {
  buildMd,
  buildXml,
  buildOutput,
  buildSingleCommentOutput,
  OUTPUT_FORMAT,
} from "../outputBuilder";
import type { ReviewSession, ReviewComment } from "../models";

function makeSession(overrides: Partial<ReviewSession> = {}): ReviewSession {
  return {
    version: 1,
    scope: { kind: "staged" },
    comments: [],
    createdAt: 1000,
    ...overrides,
  };
}

function makeComment(overrides: Partial<ReviewComment> = {}): ReviewComment {
  return {
    id: "c1",
    filePath: "src/api.ts",
    lineNumber: 41,
    diffSnippet: "+  const x = foo();",
    text: "needs a type annotation",
    createdAt: 1000,
    replies: [],
    ...overrides,
  } as ReviewComment;
}

describe("outputBuilder", () => {
  describe("buildMd", () => {
    it("starts with review heading", () => {
      const result = buildMd(makeSession(), "");
      assert.ok(result.startsWith("# Code Review"));
    });

    it("mentions scope and comment count in the instruction", () => {
      const result = buildMd(makeSession(), "");
      assert.ok(result.includes("staged changes"));
      assert.ok(result.includes("0 inline review comments"));
    });

    it("singular comment count", () => {
      const session = makeSession({ comments: [makeComment()] });
      const result = buildMd(session, "");
      assert.ok(result.includes("1 inline review comment"));
      assert.ok(!result.includes("1 inline review comments"));
    });

    it("directs Codex to the session for all comment details", () => {
      const session = makeSession({
        comments: [makeComment(), makeComment({ id: "c2" })],
      });
      const result = buildMd(session, "");
      assert.ok(
        result.includes(
          "2 inline review comments waiting in `tmp/local-review.json`",
        ),
      );
      assert.ok(result.includes("git diff --cached"));
      assert.ok(
        result.includes("file paths, line numbers, and any prior conversation"),
      );
    });

    it("formats commit scope correctly", () => {
      const session = makeSession({
        scope: { kind: "commit", sha: "abc123", label: "abc1234 fix bug" },
      });
      assert.ok(buildMd(session, "").includes("commit abc1234 fix bug"));
    });

    it("formats base_branch scope correctly", () => {
      const session = makeSession({
        scope: { kind: "base_branch", branch: "release/1.0" },
      });
      assert.ok(buildMd(session, "").includes("changes vs `release/1.0`"));
    });
  });

  describe("buildXml", () => {
    it("wraps output in <review> tag", () => {
      const result = buildXml(makeSession(), "");
      assert.ok(result.startsWith("<review>"));
      assert.ok(result.endsWith("</review>"));
    });

    it("includes instructions element", () => {
      const result = buildXml(makeSession(), "");
      assert.ok(result.includes("<instructions>"));
    });

    it("references the review file with the comment count", () => {
      const result = buildXml(makeSession({ comments: [makeComment()] }), "");
      assert.ok(
        result.includes("<review_file>tmp/local-review.json</review_file>"),
      );
      assert.ok(result.includes("<comment_count>1</comment_count>"));
    });

    it("escapes XML special characters in the commit label", () => {
      const session = makeSession({
        scope: {
          kind: "commit",
          sha: "123abcd",
          label: "use <T> & avoid casts",
        },
      });
      assert.ok(buildXml(session, "").includes("&lt;T&gt; &amp;"));
    });

    it("omits diff block when snippet is empty", () => {
      const session = makeSession({
        comments: [makeComment({ diffSnippet: "" })],
      });
      assert.ok(!buildXml(session, "").includes("<code_snippet>"));
    });
  });

  describe("buildOutput", () => {
    it("delegates to md by default", () => {
      assert.strictEqual(OUTPUT_FORMAT, "md");
      assert.ok(buildOutput(makeSession(), "").startsWith("# Code Review"));
    });
  });

  describe("buildSingleCommentOutput", () => {
    it("includes file and line", () => {
      const result = buildSingleCommentOutput(makeComment({ lineNumber: 9 }));
      assert.ok(result.includes("`src/api.ts` · line 10"));
    });

    it("includes code snippet label and diff block when present", () => {
      const result = buildSingleCommentOutput(makeComment());
      assert.ok(result.includes("Code being referenced:"));
      assert.ok(result.includes("```diff"));
    });

    it("skips code snippet when empty", () => {
      const result = buildSingleCommentOutput(makeComment({ diffSnippet: "" }));
      assert.ok(!result.includes("Code being referenced:"));
      assert.ok(!result.includes("```diff"));
    });

    it("includes comment text with Comment: label", () => {
      const result = buildSingleCommentOutput(
        makeComment({ text: "improve naming" }),
      );
      assert.ok(result.includes("Comment:"));
      assert.ok(result.includes("improve naming"));
    });

    it("does not include agent instruction header", () => {
      assert.ok(
        !buildSingleCommentOutput(makeComment()).includes("# Code Review"),
      );
    });
  });
});

describe("outputBuilder — replies", () => {
  it("specifies the reply filename and comment identifier", () => {
    const result = buildMd(makeSession(), "");
    assert.ok(result.includes("<timestamp>-<commentId>.json"));
    assert.ok(result.includes('"commentId": "<id>"'));
  });

  it("includes agent reply instructions", () => {
    const result = buildMd(makeSession(), "");
    assert.ok(result.includes("tmp/agent-replies/"));
    assert.ok(result.includes("commentId"));
  });

  it("includes review file path for follow-ups", () => {
    const result = buildMd(makeSession(), "");
    assert.ok(result.includes("tmp/local-review.json"));
  });
});
