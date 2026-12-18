# opencode-local-saver

Личный плагин OpenCode, который детерминированно сжимает шумные выводы `shell`, в фоне получает локальные LLM-выжимки больших результатов через Ollama и подставляет их в старую историю контекста, показывая статистику экономии токенов.

## Требования

- OpenCode 2.6+
- Ollama (`http://127.0.0.1:11434`)
- Модели Ollama: `qwen3.5:2b` (основная), `qwen3.5:4b` (quality/fallback)

## Установка

```powershell
scripts\install.ps1
```

Скрипт копирует `local-saver.js` в `%USERPROFILE%\.config\opencode\plugins\local-saver.js`. После установки перезапустите OpenCode.

## Использование

- `/localsaver` или `/localsaver session` — статистика текущей сессии
- `/localsaver all` — статистика по всем сессиям
- `/localsaver pull [base|quality|all]` — скачать недостающие модели Ollama
- `/localsaver help` — справка
- Инструмент `localsaver.stats` (`namespace: "localsaver"`, `name: "stats"`) — статистика для агента

## Конфигурация

Файл `~/.config/opencode/local-saver/config.json` создаётся с дефолтами при первом запуске.

| Поле | По умолчанию | Описание |
|---|---|---|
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

## Статус

Личный проект; публикация в npm — позже (`package.json` с `"private": true` готовится заранее).
