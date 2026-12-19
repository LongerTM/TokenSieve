# Contributing to TokenSieve

Thanks for wanting to improve TokenSieve! Issues and pull requests are welcome.

## Development setup

Requirements: Node.js 20+ (no npm dependencies), optionally Ollama for manual testing.

```powershell
node --test               # run the full test suite (33 tests)
node --check local-saver.js
node scripts/make_fixtures.mjs
npm.cmd pack --dry-run    # verify package contents
```

CI runs `node --test` on Node 20 and Node 22.

## Guidelines

- Keep the plugin a single `local-saver.js` file with **no external npm dependencies** (built-in Node APIs and global `fetch` only).
- Hooks must never throw outward; wrap handler bodies in `try/catch` and log errors.
- Add or update tests in `tests/` for behavior changes.
- Tests must use temporary directories (`mkdtempSync`) and fake HTTP servers; never touch the real `~/.config/opencode/local-saver` or a real Ollama instance.
- Do not send anything over the network except to `ollamaUrl` configured by the user.
- Do not include secrets, API keys, or personal paths in commits, fixtures, or docs.

## Manual live check

After `scripts\install.ps1`:

1. Restart OpenCode and run a session with a noisy shell command (see `fixtures/build.log`).
2. Check `~/.config/opencode/local-saver/{local-saver.log,ledger.jsonl}` and `/localsaver`.
3. Verify the answer still contains key facts (test counts, `file:line`, errors).

## Pull requests

- Keep changes focused and describe what changed and why.
- Ensure `node --test` passes before opening a PR.
- By contributing, you agree that your contributions are licensed under the MIT License.
