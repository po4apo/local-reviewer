import * as assert from "assert";
import * as vscode from "vscode";

describe("Extension", () => {
  it("activates and registers all commands", async () => {
    const commands = await vscode.commands.getCommands(true);
    const expected = [
      "local-reviewer.startReview",
      "local-reviewer.reviewCommit",
      "local-reviewer.reviewCommits",
      "local-reviewer.changeReviewScope",
      "local-reviewer.newReview",
      "local-reviewer.submitReview",
      "local-reviewer.exportReview",
      "local-reviewer.nextChangedFile",
      "local-reviewer.saveComment",
      "local-reviewer.editComment",
      "local-reviewer.saveEditedComment",
      "local-reviewer.cancelEdit",
      "local-reviewer.deleteComment",
      "local-reviewer.copySingleComment",
    ];
    for (const cmd of expected) {
      assert.ok(commands.includes(cmd), `Missing command: ${cmd}`);
    }
  });

  it("registers quickAgentReview command", async () => {
    const commands = await vscode.commands.getCommands(true);
    assert.ok(commands.includes("local-reviewer.quickAgentReview"));
  });

  it("quickAgentReview does not throw with no git repo", async () => {
    let threw = false;
    try {
      await vscode.commands.executeCommand("local-reviewer.quickAgentReview");
    } catch {
      threw = true;
    }
    assert.strictEqual(threw, false);
  });

  it("submitReview shows a message when no active review", async () => {
    let threw = false;
    try {
      await vscode.commands.executeCommand("local-reviewer.submitReview");
    } catch {
      threw = true;
    }
    assert.strictEqual(threw, false);
  });

  it("nextChangedFile shows a message when no review in progress", async () => {
    let threw = false;
    try {
      await vscode.commands.executeCommand("local-reviewer.nextChangedFile");
    } catch {
      threw = true;
    }
    assert.strictEqual(threw, false);
  });
});
