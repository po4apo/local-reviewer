import * as fs from "fs";
import * as path from "path";
import { downloadAndUnzipVSCode, runTests } from "@vscode/test-electron";

async function main(): Promise<void> {
  try {
    let vscodeExecutablePath =
      process.env.VSCODE_EXECUTABLE_PATH ??
      (await downloadAndUnzipVSCode("stable"));

    // VS Code 1.131+ on macOS renamed the executable from 'Electron' to 'Code'
    // Mirror the same fix from the GitHub PR extension's runTests.ts
    if (process.platform === "darwin" && !fs.existsSync(vscodeExecutablePath)) {
      const renamedPath = path.join(path.dirname(vscodeExecutablePath), "Code");
      if (fs.existsSync(renamedPath)) {
        vscodeExecutablePath = renamedPath;
      }
    }

    await runTests({
      vscodeExecutablePath,
      extensionDevelopmentPath: path.resolve(__dirname, "../../"),
      extensionTestsPath: path.resolve(__dirname, "./"),
      launchArgs: ["--disable-extensions"],
    });
  } catch (err) {
    console.error("Failed to run tests:", err);
    process.exit(1);
  }
}

main();
