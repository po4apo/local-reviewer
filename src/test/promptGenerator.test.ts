import * as assert from "assert";
import {
  generateReviewPrompt,
  generateFollowUpPrompt,
  generateFullContextPrompt,
} from "../promptGenerator";
import type { ReviewScope } from "../models";

describe("promptGenerator", () => {
  const scope: ReviewScope = { kind: "all_changes" };
  const rawDiff =
    '--- a/src/api.ts\n+++ b/src/api.ts\n@@ -1,3 +1,4 @@\n+import x from "y";\n';

  describe("generateReviewPrompt", () => {
    it("starts with reviewer instruction", () => {
      const result = generateReviewPrompt(rawDiff, scope);
      assert.ok(result.startsWith("You are an AI code reviewer"));
    });

    it("includes comment mechanics (tmp/agent-comments/)", () => {
      const result = generateReviewPrompt(rawDiff, scope);
      assert.ok(result.includes("tmp/agent-comments/"));
    });

    it("includes reply mechanics (tmp/agent-replies/)", () => {
      const result = generateReviewPrompt(rawDiff, scope);
      assert.ok(result.includes("tmp/agent-replies/"));
    });

    it("includes changed file list not raw diff", () => {
      const result = generateReviewPrompt(rawDiff, scope);
      assert.ok(!result.includes('+import x from "y";'));
      assert.ok(result.includes("src/api.ts"));
    });

    it("includes git diff command hint", () => {
      const result = generateReviewPrompt(rawDiff, scope);
      assert.ok(result.includes("git diff"));
    });

    it("includes scope description", () => {
      const result = generateReviewPrompt(rawDiff, scope);
      assert.ok(result.includes("all changes"));
    });

    it("stays small even with huge diff input", () => {
      const largeDiff = "+++ b/src/api.ts\n" + "x".repeat(200000);
      const result = generateReviewPrompt(largeDiff, scope);
      assert.ok(result.length < 5000);
    });

    it("mentions local-review.json", () => {
      const result = generateReviewPrompt(rawDiff, scope);
      assert.ok(result.includes("tmp/local-review.json"));
    });

    it("formats commit scope correctly", () => {
      const result = generateReviewPrompt(rawDiff, {
        kind: "commit",
        sha: "abc",
        label: "abc1234 fix",
      });
      assert.ok(result.includes("commit abc1234 fix"));
    });

    it("formats base_branch scope correctly", () => {
      const result = generateReviewPrompt(rawDiff, {
        kind: "base_branch",
        branch: "release/1.0",
      });
      assert.ok(result.includes("changes vs release/1.0"));
    });
  });

  describe("generateFollowUpPrompt", () => {
    it("mentions re-reading local-review.json", () => {
      const result = generateFollowUpPrompt();
      assert.ok(result.includes("tmp/local-review.json"));
    });

    it("mentions both comment and reply paths", () => {
      const result = generateFollowUpPrompt();
      assert.ok(result.includes("tmp/agent-comments/"));
      assert.ok(result.includes("tmp/agent-replies/"));
    });

    it("is short (under 500 chars)", () => {
      assert.ok(generateFollowUpPrompt().length < 500);
    });
  });

  describe("generateFullContextPrompt", () => {
    it("includes guidelines when provided", () => {
      const guidelines = "- Be strict about error handling\n- No any types";
      const result = generateFullContextPrompt(rawDiff, scope, guidelines);
      assert.ok(result.includes("## Review Guidelines"));
      assert.ok(result.includes("Be strict about error handling"));
    });

    it("skips guidelines section when null", () => {
      const result = generateFullContextPrompt(rawDiff, scope, null);
      assert.ok(!result.includes("## Review Guidelines"));
    });

    it("skips guidelines section when empty", () => {
      const result = generateFullContextPrompt(rawDiff, scope, "   ");
      assert.ok(!result.includes("## Review Guidelines"));
    });

    it("includes the review prompt", () => {
      const result = generateFullContextPrompt(rawDiff, scope, null);
      assert.ok(result.includes("You are an AI code reviewer"));
      assert.ok(result.includes("src/api.ts"));
    });

    it("guidelines come before the file list", () => {
      const guidelines = "GUIDELINES_MARKER";
      const result = generateFullContextPrompt(rawDiff, scope, guidelines);
      const guidelinePos = result.indexOf("GUIDELINES_MARKER");
      const filesPos = result.indexOf("src/api.ts");
      assert.ok(
        guidelinePos < filesPos,
        "guidelines should come before file list",
      );
    });
  });
});
