# Local Reviewer — Agent Instructions

## Development Process

1. Work happens on feature branches off `main`
2. Run `npm run compile` to check for type errors
3. Run `npm test` to verify all tests pass (launches VS Code via test-electron)
4. Press `F5` in the `local-reviewer` workspace to manually test in the Extension Development Host (no install needed)
5. Commit to the feature branch when tests pass

## Testing

- `npm test` — runs all tests inside a real VS Code instance via `@vscode/test-electron`
- Tests are in `src/test/` — same Mocha suite covers pure logic and VS Code integration
- Always run tests before committing

## Release Process

A release means: bump version, update changelog, tag, package, and install into local IDEs.

**Only do this when explicitly asked to release.** Do not install into VS Code or Kiro during normal development.

### Steps

1. Merge feature branch to `main`
2. Move `[Unreleased]` entries in `CHANGELOG.md` to a new version heading with today's date
3. Bump version in `package.json` (follow semver — see CHANGELOG.md for guidance)
4. Commit: `git commit -am "release: vX.Y.Z"`
5. Tag: `git tag vX.Y.Z`
6. Package + install:
   ```bash
   npm run install-ext                              # VS Code
   kiro --install-extension local-reviewer-X.Y.Z.vsix  # Kiro
   ```
7. Reload window in both IDEs

### Semver rules

- **Patch** (`0.1.1`): bug fixes, defensive code, test improvements
- **Minor** (`0.2.0`): new user-facing features (commands, output formats, UI)
- **Major** (`1.0.0`): breaking changes to session format, output format, or commands

### When to release

- After a feature branch is merged to `main`
- When the user explicitly asks to release/install

### When NOT to release

- During active development on a feature branch
- After every commit (use F5 for testing instead)

## Commands

| Command                                | Purpose                                     |
| -------------------------------------- | ------------------------------------------- |
| `npm run compile`                      | Type-check only                             |
| `npm run watch`                        | Compile on save (for F5 development)        |
| `npm test`                             | Run full test suite                         |
| `npm run package`                      | Build `.vsix` without installing            |
| `npm run install-ext`                  | Package + install into VS Code              |
| `npm run release:patch`                | Bump patch + package + install into VS Code |
| `kiro --install-extension <file>.vsix` | Install into Kiro separately                |

## Project Structure

```
src/
  extension.ts      # activation, command wiring, file watcher
  gitService.ts     # VS Code git API wrapper (no child_process)
  commentStore.ts   # comment CRUD + JSON persistence + agent inbox utils
  diffPanel.ts      # diff editors, CommentController, scope picker
  outputBuilder.ts  # MD/XML output with agent reply instructions
  models.ts         # shared types
  test/             # all tests
tmp/                # gitignored — review session JSON + agent reply files
```

## Coding Rules

- TypeScript strict mode
- Functional style for pure logic (commentStore, outputBuilder)
- All VS Code API interactions in extension.ts and diffPanel.ts
- Defensive: always use `?? []` when iterating `replies` (old sessions may lack the field)
- Wrap command handlers in try/catch — log errors to Output channel, never crash silently
