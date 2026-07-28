import * as path from "path";
import Mocha from "mocha";
import { glob } from "glob";
import * as vscode from "vscode";

async function activateExtension(): Promise<void> {
  // The extension activates on workspaceContains:.git, but in the test
  // environment there may be no git repo. Activate it explicitly.
  const ext = vscode.extensions.getExtension("local-reviewer.local-reviewer");
  if (ext && !ext.isActive) {
    await ext.activate();
  }
}

export function run(
  testsRoot: string,
  cb: (error: Error | null, failures?: number) => void,
): void {
  activateExtension()
    .then(() => {
      const mocha = new Mocha({
        ui: "bdd",
        color: true,
        timeout: 10000,
      });

      glob("**/*.test.js", { cwd: testsRoot })
        .then((files: string[]) => {
          files.forEach((f: string) =>
            mocha.addFile(path.resolve(testsRoot, f)),
          );
          mocha.run((failures: number) => cb(null, failures));
        })
        .catch((err: Error) => cb(err));
    })
    .catch((err: Error) => cb(err));
}
