# TokenSieve

[![Tests](https://github.com/LongerTM/TokenSieve/actions/workflows/tests.yml/badge.svg)](https://github.com/LongerTM/TokenSieve/actions/workflows/tests.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
![OpenCode 2.6+](https://img.shields.io/badge/OpenCode-2.6%2B-blue)
![Ollama](https://img.shields.io/badge/Ollama-local-green)

[English](README.md) | [Русский](README.ru.md)

Плагин для [OpenCode](https://opencode.ai), который бережёт контекст облачных моделей: детерминированно сжимает шумные выводы `shell`, в фоне делает локальные LLM-выжимки больших результатов через Ollama и подменяет старые большие `tool-result` в истории на готовые выжимки.

Всё работает локально: единственный файл `local-saver.js`, без внешних npm-зависимостей, сеть — только до вашей Ollama.

> **Неофициальный плагин.** Проект не связан с OpenCode или Ollama и не одобрен ими; названия используются только для обозначения совместимости.

![Демо TokenSieve](docs/assets/demo.gif)

## Возможности

- **Правила для `shell`** — схлопывает однотипные строки (например, сотни `[vite] transforming …`), сохраняя ошибки, стектрейсы, `file:line`, итоговые счётчики и предупреждения. Работает мгновенно, без LLM.
- **Фоновые LLM-выжимки** — большие результаты `read`/`shell`/других инструментов сжимаются локальной моделью (`qwen3.5:2b` по умолчанию, `qwen3.5:4b` для quality/fallback). Очередь с параллелизмом 1, дедупликация и кэш по SHA-256, валидация выжимок по «якорям».
- **Подмена старой истории** — в `session.context` старые `tool-result` заменяются на сохранённые выжимки с маркером экономии; свежие ходы и сообщения `user`/`assistant` не трогаются. Для локальной Ollama подмена не применяется.
- **Бережное отношение к Ollama** — если загружена чужая модель, выжимка пропускается и модель не вытесняется; недоступность Ollama не ломает сессию.
- **Автозагрузка моделей** — при `autoPull: true` недостающая модель скачивается через `/api/pull` с прогрессом; параллельные запросы дедуплицируются.
- **Статистика** — команда `/localsaver` и инструмент `localsaver_stats` показывают сэкономленные символы и токены по сессии или по всем сессиям.

## Результаты проверки

- **Тесты:** 33/33 pass (`node --test`) — юнит-тесты правил, валидации, кэша, ledger, клиента Ollama, подмены контекста, wiring и UI.
- **Живая проверка в OpenCode CLI 2.6** (подробности — в [`docs/2026-12-17-v1-verification.md`](docs/2026-12-17-v1-verification.md)):

| Критерий | Результат |
| --- | --- |
| Сжатие `shell`-лога | 31 244 → 759 симв. (−97,6 %), задержка хука 3 мс |
| Ключевые факты сохранены | 1247 passed, `promo.ts:142`, `vendor-charts`, маркер пропущенных строк |
| Подмена в истории | 13 959 → 1 484 симв. (−89,4 %) |
| Quality mode | `qwen3.5:4b` для `read` при `qualityMode: "always"` |
| AutoPull | реальная загрузка `qwen3.5:0.8b` и выжимка без перезапуска |
| Чужая модель | `skip foreign_model`, загруженная модель не выгружается |
| Отказ Ollama | сессия завершается штатно, правила продолжают работать |
| `/localsaver` и stats | цифры совпадают с ledger и сохраняются после перезапуска |

![Статистика TokenSieve](docs/assets/stats.png)

## Как это работает

1. **`tool.execute.after`** — детерминированно сжимает завершённый вывод `shell` и ставит большие результаты в фоновую очередь на выжимку.
2. **Фоновый воркер** — вызывает Ollama (`/api/chat`), проверяет выжимку и кладёт её в `cache.jsonl`.
3. **`session.context`** — подменяет старые `tool-result` из кэша на выжимку с пометкой `[local-saver: сжато…]`.

## Требования

- [OpenCode](https://opencode.ai) 2.6+
- [Ollama](https://ollama.com) (`http://127.0.0.1:11434`)
- Модели Ollama: `qwen3.5:2b` (основная), `qwen3.5:4b` (quality/fallback)

## Установка

Одной командой (PowerShell):

```powershell
irm https://raw.githubusercontent.com/LongerTM/TokenSieve/main/scripts/install-remote.ps1 | iex
```

Или из исходников:

```powershell
git clone https://github.com/LongerTM/TokenSieve.git
cd TokenSieve
powershell -ExecutionPolicy Bypass -File scripts\install.ps1
```

Скрипт копирует `local-saver.js` в `%USERPROFILE%\.config\opencode\plugins\local-saver.js`. После установки перезапустите OpenCode.

При первом запуске плагин создаёт `~/.config/opencode/local-saver/config.json` с дефолтами и при `autoPull: true` сам скачивает `qwen3.5:2b`, если её нет.

## Использование

- `/localsaver` или `/localsaver session` — статистика текущей сессии
- `/localsaver all` — статистика по всем сессиям
- `/localsaver pull [base|quality|all]` — скачать недостающие модели Ollama
- `/localsaver help` — справка
- Инструмент `localsaver_stats` — статистика для агента

## Конфигурация

Файл `~/.config/opencode/local-saver/config.json` создаётся с дефолтами при первом запуске.

| Поле | По умолчанию | Описание |
| --- | --- | --- |
| `enabled` | `true` | Включить плагин |
| `model` | `"qwen3.5:2b"` | Основная модель Ollama для фоновых выжимок |
| `qualityModel` | `"qwen3.5:4b"` | Quality/fallback-модель |
| `qualityMode` | `"auto"` | `"off"` — только основная; `"auto"` — 4b как fallback после провала валидации; `"always"` — 4b для `read` |
| `ollamaUrl` | `"http://127.0.0.1:11434"` | Адрес Ollama |
| `rulesMinChars` | `1500` | Минимальная длина shell-вывода для сжатия правилами |
| `rulesMaxChars` | `6000` | Максимальная длина результата после сжатия правилами |
| `llmMinChars` | `6000` | Минимальная длина результата для фоновой LLM-выжимки |
| `maxSummaryChars` | `1400` | Максимальная длина выжимки |
| `contextMinChars` | `3000` | Минимальная длина старого tool-result для подмены в истории |
| `keepRecentTurns` | `3` | Сколько последних ходов ассистента не трогать |
| `respectOtherModels` | `true` | Не вытеснять чужие загруженные модели Ollama |
| `llmTimeoutMs` | `120000` | Таймаут запроса к Ollama (мс) |
| `autoPull` | `true` | Автоматически скачивать основную модель при старте |
| `autoPullQuality` | `false` | Автоматически скачивать quality-модель при старте |

Данные плагина лежат в `~/.config/opencode/local-saver/`: `config.json`, `cache.jsonl`, `ledger.jsonl`, `local-saver.log`.

## Приватность

Плагин не содержит телеметрии и не отправляет данные наружу: сеть — только до вашей Ollama (`ollamaUrl`). Конфиг, кэш выжимок, ledger и лог лежат локально в `~/.config/opencode/local-saver/`.

Как и задумано, сжатые результаты и выжимки попадают в контекст той облачной модели OpenCode, с которой вы работаете; локальная модель Ollama получает только содержимое больших результатов инструментов.

## Разработка

```powershell
node --test               # запустить тесты
node --check local-saver.js
node scripts/make_fixtures.mjs
npm.cmd pack --dry-run    # проверить упаковку
```

CI запускает тесты на Node 20 и Node 22. См. [CONTRIBUTING.md](CONTRIBUTING.md).

План и дизайн: [`docs/2026-12-17-local-saver-design.md`](docs/2026-12-17-local-saver-design.md), [`docs/superpowers/plans/2026-12-17-local-saver.md`](docs/superpowers/plans/2026-12-17-local-saver.md).

## Лицензия

[MIT](LICENSE)
