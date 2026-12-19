# TokenSieve

[![Tests](https://github.com/LongerTM/TokenSieve/actions/workflows/tests.yml/badge.svg)](https://github.com/LongerTM/TokenSieve/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
![OpenCode 2.6+](https://img.shields.io/badge/OpenCode-2.6%2B-blue)
![Ollama](https://img.shields.io/badge/Ollama-local-green)

[English](README.md) | [Русский](README.ru.md)

An [OpenCode](https://opencode.ai) plugin that saves cloud-model context: it deterministically compresses noisy `shell` output, generates local LLM summaries of large tool results in the background via Ollama, and replaces old large `tool-result` entries in conversation history with cached summaries.

Everything runs locally: a single `local-saver.js` file, zero npm dependencies, and network access only to your own Ollama instance.

> **Unofficial plugin.** This project is not affiliated with or endorsed by OpenCode or Ollama; their names are used only to describe compatibility.

![TokenSieve demo](docs/assets/demo.gif)

## Features

- **Deterministic `shell` rules** — collapses repetitive lines (e.g. hundreds of `[vite] transforming …`), while keeping errors, stack traces, `file:line`, summary counters and warnings. Runs instantly, no LLM involved.
- **Background LLM summaries** — large `read`/`shell`/other tool results are compressed by a local Ollama model (`qwen3.5:2b` by default, `qwen3.5:4b` for quality/fallback). Single-worker queue, SHA-256 deduplication and caching, anchor-based summary validation.
- **History substitution** — in `session.context`, old `tool-result` entries are replaced with cached summaries and a savings marker; recent turns and `user`/`assistant` messages are never touched. Substitution is skipped for local Ollama targets.
- **Respects Ollama** — if a foreign model is loaded, summarization is skipped and the model is not evicted; down/overloaded Ollama never breaks the session.
- **Model auto-pull** — with `autoPull: true`, a missing base model is downloaded via `/api/pull` with progress; concurrent pull requests are deduplicated.
- **Statistics** — `/localsaver` command and `localsaver_stats` tool show saved characters and estimated tokens per session or across all sessions.

## Live verification results

- **Tests:** 33/33 passing (`node --test`) — rules, summary validation, cache, ledger, Ollama client, context substitution, wiring and UI.
- **Live check in OpenCode CLI 2.6** (details in [`docs/2026-12-17-v1-verification.md`](docs/2026-12-17-v1-verification.md)):

| Check | Result |
| --- | --- |
| `shell` log compression | 31,244 → 759 chars (−97.6%), hook latency 3 ms |
| Key facts preserved | 1247 passed, `promo.ts:142`, `vendor-charts`, skipped-lines marker |
| History substitution | 13,959 → 1,484 chars (−89.4%) |
| Quality mode | `qwen3.5:4b` used for `read` with `qualityMode: "always"` |
| Auto-pull | real `qwen3.5:0.8b` download followed by a summary, no restart |
| Foreign model | `skip foreign_model`, loaded model stays in memory |
| Ollama outage | session completes normally, deterministic rules still work |
| `/localsaver` & stats | numbers match ledger and persist across restarts |

![TokenSieve stats](docs/assets/stats.png)

## How it works

1. **`tool.execute.after`** — deterministically compresses completed `shell` output and enqueues large results for background summarization.
2. **Background worker** — calls Ollama (`/api/chat`), validates the summary and stores it in `cache.jsonl`.
3. **`session.context`** — substitutes old `tool-result` entries from the cache with a summary and a `[local-saver: сжато…]` marker.

## Requirements

- [OpenCode](https://opencode.ai) 2.6+
- [Ollama](https://ollama.com) running at `http://127.0.0.1:11434`
- Ollama models: `qwen3.5:2b` (main), `qwen3.5:4b` (quality/fallback)

## Installation

One-liner (PowerShell):

```powershell
irm https://raw.githubusercontent.com/LongerTM/TokenSieve/main/scripts/install-remote.ps1 | iex
```

Or from source:

```powershell
git clone https://github.com/LongerTM/TokenSieve.git
cd TokenSieve
powershell -ExecutionPolicy Bypass -File scripts\install.ps1
```

The script copies `local-saver.js` to `%USERPROFILE%\.config\opencode\plugins\local-saver.js`. Restart OpenCode afterwards.

On first run the plugin creates `~/.config/opencode/local-saver/config.json` with defaults and, with `autoPull: true`, downloads `qwen3.5:2b` automatically if it is missing.

## Usage

- `/localsaver` or `/localsaver session` — stats for the current session
- `/localsaver all` — stats across all sessions
- `/localsaver pull [base|quality|all]` — download missing Ollama models
- `/localsaver help` — help
- `localsaver_stats` tool — stats for the agent

## Configuration

Config file: `~/.config/opencode/local-saver/config.json` (created with defaults on first run).

| Field | Default | Description |
| --- | --- | --- |
| `enabled` | `true` | Enable the plugin |
| `model` | `"qwen3.5:2b"` | Main Ollama model for background summaries |
| `qualityModel` | `"qwen3.5:4b"` | Quality/fallback model |
| `qualityMode` | `"auto"` | `"off"` — main model only; `"auto"` — 4b fallback after validation failure; `"always"` — 4b for `read` |
| `ollamaUrl` | `"http://127.0.0.1:11434"` | Ollama endpoint |
| `rulesMinChars` | `1500` | Minimum shell output length for rule-based compression |
| `rulesMaxChars` | `6000` | Maximum result length after rule-based compression |
| `llmMinChars` | `6000` | Minimum result length for background LLM summarization |
| `maxSummaryChars` | `1400` | Maximum summary length |
| `contextMinChars` | `3000` | Minimum old tool-result length for history substitution |
| `keepRecentTurns` | `3` | Number of recent assistant turns left untouched |
| `respectOtherModels` | `true` | Do not evict other loaded Ollama models |
| `llmTimeoutMs` | `120000` | Ollama request timeout (ms) |
| `autoPull` | `true` | Automatically pull the main model on start |
| `autoPullQuality` | `false` | Automatically pull the quality model on start |

Plugin data lives in `~/.config/opencode/local-saver/`: `config.json`, `cache.jsonl`, `ledger.jsonl`, `local-saver.log`.

## Privacy

The plugin contains no telemetry and sends no data anywhere except to your Ollama (`ollamaUrl`). Config, summary cache, ledger and log stay local in `~/.config/opencode/local-saver/`.

As intended, compressed results and summaries are part of the context sent to the cloud model you use with OpenCode; the local Ollama model only receives the content of large tool results.

## Development

```powershell
node --test               # run tests
node --check local-saver.js
node scripts/make_fixtures.mjs
npm.cmd pack --dry-run    # check package contents
```

CI runs the test suite on Node 20 and Node 22. See [CONTRIBUTING.md](CONTRIBUTING.md).

Design and plan: [`docs/2026-12-17-local-saver-design.md`](docs/2026-12-17-local-saver-design.md), [`docs/superpowers/plans/2026-12-17-local-saver.md`](docs/superpowers/plans/2026-12-17-local-saver.md).

## License

[MIT](LICENSE)
