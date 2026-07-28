# Local Reviewer

VS Code extension for local code review with inline comments. Review git diffs, add line comments, then export a structured prompt to hand off to an AI agent.

## Install

### From `.vsix` (recommended)

```bash
# 1. Build the package
npm run package

# 2. Install into VS Code
npm run install-ext
```

Or install manually:

```bash
npm run package
code --install-extension local-reviewer-0.0.1.vsix
```

Or in VS Code: `Cmd+Shift+P` → **Extensions: Install from VSIX…** → pick `local-reviewer-0.0.1.vsix`.

### Reinstalling after changes

Every time you change the code, bump the version and reinstall:

```bash
# Bug fix
npm run release:patch    # bumps 0.0.1 → 0.0.2, packages, installs

# New feature
npm run release:minor    # bumps 0.0.1 → 0.1.0, packages, installs

# Breaking change
npm run release:major    # bumps 0.0.1 → 1.0.0, packages, installs
```

Or manually if you want to control the version yourself:

```bash
npm version patch        # or minor, or major — edits package.json + creates git tag
npm run install-ext      # package + install
```

After any install, reload VS Code: `Cmd+Shift+P` → **Developer: Reload Window**.

---

## Development (run without installing)

Press `F5` in the `local-reviewer` workspace to open an Extension Development Host with live reloading.

```bash
npm run watch   # keeps out/ updated as you edit src/
```

Then press `F5` — a second VS Code window opens with your extension loaded.

---

## Usage

### 1. Start a review

`Cmd+Shift+P` → **Local Reviewer: Start Review**

Pick what you want to diff against:

- **All changes** — merge base to working tree
- **Staged changes** — `git diff --cached`
- **Uncommitted changes** — all working tree changes
- **Pick a commit** — review a single commit
- **Pick a base branch** — all changes vs another branch

All changed files open as side-by-side diff editors.

### 2. Add comments

Click any line in a diff editor (changed or unchanged). A comment box opens inline. Type your comment and click **Save Comment**.

### 3. Submit / export

| Command           | What it does                                            |
| ----------------- | ------------------------------------------------------- |
| **Submit Review** | Prompts for overall notes, copies MD to clipboard       |
| **Export Review** | Saves `tmp/review-<timestamp>.md` and offers to open it |
| **Copy Comment**  | Copies a single comment block (from the comment icon)   |

### 4. Navigate

`Alt+]` — jump to the next changed file's diff editor.

### 5. Manage

| Command          | What it does                                 |
| ---------------- | -------------------------------------------- |
| **Clear Review** | Deletes all comments and closes diff editors |

---

## Comment persistence

Comments are saved to `tmp/local-review.json` in the workspace automatically. When you reopen VS Code, the extension asks **Restore** or **Start Fresh**.

`tmp/` is added to `.gitignore` on first activation.

---

## Output format

Submit Review produces Markdown by default:

````md
# Code Review

**Scope:** Staged changes | **Comments:** 2

> Overall thoughts here

## `src/api.ts` · line 42

```diff
+  const result = fetch(url).then(r => r.json());
```

Swallows errors. Wrap in try/catch and check `r.ok`.

---
````

To switch to XML output (better for programmatic agent consumption), change one line in `src/outputBuilder.ts`:

```typescript
export const OUTPUT_FORMAT: "md" | "xml" = "xml"; // was 'md'
```

Then rebuild: `npm run install-ext`.

---

## Scripts

| Script                  | What it does                                            |
| ----------------------- | ------------------------------------------------------- |
| `npm run compile`       | Compile TypeScript to `out/`                            |
| `npm run watch`         | Compile on every save                                   |
| `npm test`              | Run all tests (downloads VS Code, runs Mocha inside it) |
| `npm run package`       | Build `local-reviewer-x.x.x.vsix`                       |
| `npm run install-ext`   | Package + install into VS Code                          |
| `npm run release:patch` | Bump patch, package, install (`0.0.1 → 0.0.2`)          |
| `npm run release:minor` | Bump minor, package, install (`0.0.1 → 0.1.0`)          |
| `npm run release:major` | Bump major, package, install (`0.0.1 → 1.0.0`)          |

---

## Project structure

```
src/
  extension.ts      # activation, all command wiring
  gitService.ts     # VS Code git API wrapper
  commentStore.ts   # comment CRUD + JSON persistence
  diffPanel.ts      # diff editors, CommentController, scope picker
  outputBuilder.ts  # MD/XML output generation
  models.ts         # shared types
  test/             # all tests (run via @vscode/test-electron)
tmp/                # gitignored — review JSON + exported MD files
```

## Tests

```bash
npm test
```

Downloads VS Code stable, runs 92 tests inside the real VS Code process. No mocking of VS Code APIs.
