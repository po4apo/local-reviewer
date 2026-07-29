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
    it("starts with agent instruction", () => {
      const result = buildMd(makeSession(), "");
      assert.ok(result.startsWith("You are an AI agent"));
    });

    it("mentions scope and comment count in the instruction", () => {
      const result = buildMd(makeSession(), "");
      assert.ok(result.includes("staged changes"));
      assert.ok(result.includes("0 inline comments"));
    });

    it("singular comment count", () => {
      const session = makeSession({ comments: [makeComment()] });
      const result = buildMd(session, "");
      assert.ok(result.includes("1 inline comment"));
      assert.ok(!result.includes("1 inline comments"));
    });

    it("includes overall feedback section when notes provided", () => {
      const result = buildMd(makeSession(), "focus on error handling");
      assert.ok(result.includes("## Overall feedback"));
      assert.ok(result.includes("focus on error handling"));
    });

    it("does not include overall feedback section when notes empty", () => {
      const result = buildMd(makeSession(), "");
      assert.ok(!result.includes("## Overall feedback"));
    });

    it("includes file header with 1-indexed line number", () => {
      const session = makeSession({
        comments: [makeComment({ lineNumber: 41 })],
      });
      const result = buildMd(session, "");
      assert.ok(result.includes("`src/api.ts` · line 42"));
    });

    it("includes diff snippet in a code block", () => {
      const session = makeSession({ comments: [makeComment()] });
      const result = buildMd(session, "");
      assert.ok(result.includes("Code being referenced:"));
      assert.ok(result.includes("```diff"));
      assert.ok(result.includes("+  const x = foo();"));
    });

    it("skips diff block when snippet is empty", () => {
      const session = makeSession({
        comments: [makeComment({ diffSnippet: "" })],
      });
      const result = buildMd(session, "");
      assert.ok(!result.includes("Code being referenced:"));
      assert.ok(!result.includes("```diff"));
    });

    it("labels comment text with Comment:", () => {
      const session = makeSession({
        comments: [makeComment({ text: "rename this" })],
      });
      const result = buildMd(session, "");
      assert.ok(result.includes("Comment:"));
      assert.ok(result.includes("rename this"));
    });

    it("includes all comments when multiple", () => {
      const session = makeSession({
        comments: [
          makeComment({ id: "c1", filePath: "src/a.ts", text: "comment A" }),
          makeComment({ id: "c2", filePath: "src/b.ts", text: "comment B" }),
        ],
      });
      const result = buildMd(session, "");
      assert.ok(result.includes("comment A"));
      assert.ok(result.includes("comment B"));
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
      assert.ok(buildMd(session, "").includes("changes vs release/1.0"));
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

    it("uses overall_feedback not overall_notes", () => {
      const result = buildXml(makeSession(), "check error paths");
      assert.ok(
        result.includes(
          "<overall_feedback>check error paths</overall_feedback>",
        ),
      );
    });

    it("uses feedback not text for comment body", () => {
      const session = makeSession({ comments: [makeComment()] });
      const result = buildXml(session, "");
      assert.ok(
        result.includes("<feedback>needs a type annotation</feedback>"),
      );
      assert.ok(!result.includes("<text>"));
    });

    it("includes comment location", () => {
      const session = makeSession({ comments: [makeComment()] });
      assert.ok(buildXml(session, "").includes('file="src/api.ts"'));
      assert.ok(buildXml(session, "").includes('line="42"'));
    });

    it("escapes XML special characters", () => {
      const session = makeSession({
        comments: [makeComment({ text: 'use <T> not any & avoid "casts"' })],
      });
      const result = buildXml(session, "");
      assert.ok(result.includes("&lt;T&gt;"));
      assert.ok(result.includes("&amp;"));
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
      assert.ok(
        buildOutput(makeSession(), "").startsWith("You are an AI agent"),
      );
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
        !buildSingleCommentOutput(makeComment()).includes(
          "You are an AI agent",
        ),
      );
    });
  });
});

describe("outputBuilder — replies", () => {
  it("includes existing replies in MD output", () => {
    const session = makeSession({
      comments: [
        makeComment({
          id: "c1",
          replies: [
            {
              author: "Agent",
              text: "Done, added try/catch.",
              createdAt: 2000,
            },
            { author: "You", text: "Also handle timeout.", createdAt: 3000 },
          ],
        }),
      ],
    });
    const result = buildMd(session, "");
    assert.ok(
      result.includes("**Agent**") && result.includes("Done, added try/catch."),
    );
    assert.ok(
      result.includes("**You**") && result.includes("Also handle timeout."),
    );
  });

  it("includes comment id as HTML comment for agent reference", () => {
    const session = makeSession({
      comments: [makeComment({ id: "my-uuid-123" })],
    });
    const result = buildMd(session, "");
    assert.ok(result.includes("<!-- commentId: my-uuid-123 -->"));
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
