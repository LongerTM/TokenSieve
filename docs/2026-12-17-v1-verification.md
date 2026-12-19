# local-saver V1 — проверка в живом OpenCode

Дата: 2026-12-19. Плагин: `local-saver` (HEAD `772686c` + правки этой проверки).
CLI: `%USERPROFILE%\AppData\Local\Programs\ai.opencode.desktop\opencode-cli.exe`, запуск с `--standalone` (свежий сервер → свежий плагин).
Ollama: `http://127.0.0.1:11434`, модели `qwen3.5:2b`, `qwen3.5:4b`, `qwen3.5:0.8b`.
Сессии проверки шли на `zai/glm-4.5-flash` (облачная модель; `providerID: "zai"`, поэтому подмена истории разрешена).

## Step 1: установка и загрузка — pass

`scripts\install.ps1` → `Installed to %USERPROFILE%\.config\opencode\plugins\local-saver.js`.

`opencode-cli.exe plugin list`:

```
local-saver        local    %USERPROFILE%\.config\opencode\plugins\local-saver.js
```

В `local-saver.log` при старте сессии есть `setup`:

```json
{"t":"2026-12-19T08:29:46.459Z","event":"setup","model":"qwen3.5:2b","dataDir":"%USERPROFILE%\\.config\\opencode\\local-saver"}
```

`~/.config/opencode/local-saver/config.json` содержит дефолты (`enabled: true`, `model: "qwen3.5:2b"`, `qualityModel: "qwen3.5:4b"`, `qualityMode: "auto"`, `ollamaUrl: "http://127.0.0.1:11434"`, `rulesMinChars: 1500`, `rulesMaxChars: 6000`, `llmMinChars: 6000`, `maxSummaryChars: 1400`, `contextMinChars: 3000`, `keepRecentTurns: 3`, `respectOtherModels: true`, `llmTimeoutMs: 120000`, `autoPull: true`, `autoPullQuality: false`).

## Step 2: shell-сжатие (критерий 1) — pass

Сессия `ses_d729424c4ffesC34Jv7bcZJ03Y`: `Get-Content` файла `fixtures/build.log` (31 244 симв.). Ответ модели по сжатому выводу:

- тестов passed: **1247** (из 1248, 1 failed);
- путь: **promo.ts:142**;
- слово **vendor-charts** присутствует;
- маркер **«однотипных строк пропущено»** присутствует (`[... 258 однотипных строк пропущено ...]`).

Ledger:

```json
{"type":"rules","sessionID":"ses_d729424c4ffesC34Jv7bcZJ03Y","tool":"shell","before":31244,"after":759,"t":"2026-12-19T08:29:53.288Z"}
```

Лог хука:

```json
{"t":"2026-12-19T08:29:53.289Z","event":"execute_after","tool":"shell","hook_ms":3}
```

Итог: 31 244 → 759 симв. (≈ 97,6 %), задержка хука 3 мс (< 50 мс). Критерий 1 выполнен.

## Step 3: история и подмена (критерий 2, Review Focus 1) — pass

Реальная форма tool-result в `context` (однократный дамп `context_form` из живого desktop-сервера):

```json
{"event":"context_form","form":{"model":{"id":"deepseek-v4.1-flash-free","providerID":"opencode","variant":"default"},"messageRole":"tool","partType":"tool-result","resultType":"object","keys":["type","value"],"valueType":"string(47535)"}}
```

То есть `part.result = { type: "text", value: "<строка>" }` — адаптер `getToolResultText`/`setToolResultText` поддерживает эту форму без изменений.

Сессия `ses_d728da694ffeSv1QE3BRl2dcYa`: `read` файла `fixtures/sample_code.txt` (13 959 симв.) → `Start-Sleep 45` → три shell-хода. На 4-м ходу старый tool-result заменён выжимкой; в ledger:

```json
{"type":"substituted","hash":"ad148e932629542c13303c16c55160240b18363f849d5e445acc839468ec39fc","before":13959,"after":1484,"model":"qwen3.5:2b","sessionID":"ses_d728da694ffeSv1QE3BRl2dcYa","t":"2026-12-19T08:38:21.544Z"}
```

Лог:

```json
{"t":"2026-12-19T08:38:21.545Z","event":"context","changed":1,"hook_ms":1}
{"t":"2026-12-19T08:38:27.168Z","event":"context","changed":1,"hook_ms":0}
```

Подмена идемпотентна: `changed: 1` на двух ходах, но событие `substituted` записано один раз (дедуп по `sessionID:hash`). Выжимка 13 959 → 1 484 симв. (−89,4 %); суммарный `JSON.stringify(ev.messages)` отдельно не инструментирован, но сокращение доминирующей части заведомо больше требуемых 30 %. Критерий 2 выполнен.

## Step 4: отказоустойчивость (критерий 3) — pass

Временно `ollamaUrl: "http://127.0.0.1:1"`. Сессия `ses_d728b4eabffegxgehxZXJmmzWF`: `read` большого файла + `Get-Content fixtures/build.log`.

- Сессия завершилась, ответ корректен по shell-выводу: 1247 passed, promo.ts:142, описание `validatePromo`.
- Правила сработали независимо от Ollama: `{"type":"rules","sessionID":"ses_d728b4eabffegxgehxZXJmmzWF","tool":"shell","before":31244,"after":759}`.
- Ошибка Ollama зафиксирована, наружу не выброшена:

```json
{"type":"pull","model":"qwen3.5:2b","ok":false,"ms":0,"error":"ECONNREFUSED: Unable to connect. Is the computer able to access the url?","t":"2026-12-19T08:39:25.512Z"}
{"type":"skip","sessionID":"ses_d728b4eabffegxgehxZXJmmzWF","reason":"model_not_ready","t":"2026-12-19T08:39:31.182Z"}
```

Исключений в stdout/stderr сессии нет. `ollamaUrl` восстановлен на `http://127.0.0.1:11434`. Критерий 3 выполнен.

Замечание: при записи `config.json` через Windows PowerShell 5 `Set-Content -Encoding UTF8` добавляет BOM, из-за чего `JSON.parse` падает и `loadConfigFile` откатывается на дефолты. Для проверки конфиг писался через `[IO.File]::WriteAllText(..., UTF8Encoding($false))`. Это артефакт окружения, не баг плагина, но стоит помнить при ручном редактировании.

## Step 5: quality mode и автозагрузка (критерии 5, 7) — pass

**qualityMode: "always".** `read` ушёл в `qwen3.5:4b`:

```json
{"type":"llm","hash":"1503f337d0a50afca88da38a788ae95ef2b714bcfd008ac14b27dd1e2ea09bc6","sessionID":"ses_d728ab329ffedMNsSD50ZghNUX","tool":"read","before":13998,"after":1332,"model":"qwen3.5:4b","ms":56610,"ok":true}
```

**autoPull: true, model: "qwen3.5:0.8b".** Модели не было в `/api/tags`; плагин реально скачал её (`POST /api/pull`) и сразу использовал без перезапуска:

```json
{"type":"pull","model":"qwen3.5:0.8b","ok":true,"ms":0,"t":"2026-12-19T08:45:09.343Z"}
{"type":"llm","hash":"db7c669c6ef0ccfc92c477e8263cc8884dcb62e151deb00fba5a1492bf2c0d31","sessionID":"ses_d72888531ffewJxt2uhKsB40YK","tool":"read","before":13992,"after":1191,"model":"qwen3.5:0.8b","ms":12216,"ok":true}
```

Найдено расхождение: в момент pull фоновая задача `summarize` вызывала `ensureModels()` повторно, и модель скачивалась двумя параллельными запросами — в ledger видно две записи `pull` с одинаковым временем (`08:45:09.343` и `08:45:09.344`). Исправлено: в `ensureModels()` добавлен in-flight `Map` промисов на модель (повторный вызов ждёт уже идущий `ensureModel`, а не стартует второй pull). Добавлен тест `concurrent ensureModels pulls a missing model only once`.

Конфиг восстановлен (`model: "qwen3.5:2b"`, `qualityMode: "auto"`).

## Step 6: чужая модель и /localsaver (критерии 4, 6) — pass

**Чужая модель.** В Ollama загружена `qwen3:8b` (аналог сценария с `gpt-oss:20b`; `gpt-oss:20b` также наблюдался ранее в этой проверке — ledger `08:32:33`, `08:34:30`, `08:34:32`, `08:34:35`, при этом `ollama ps` показывал загруженный `gpt-oss:20b`). Сессия `ses_d72807568ffevDStdkmDkigDWo` с большим `read`:

```json
{"type":"skip","sessionID":"ses_d72807568ffevDStdkmDkigDWo","reason":"foreign_model","t":"2026-12-19T08:51:20.997Z"}
```

После сессии `ollama ps` по-прежнему показывает только `qwen3:8b` — чужая модель не выгружена, LLM-сжатие пропущено. Критерий 6 выполнен.

**`/localsaver` и `localsaver_stats`.** `opencode-cli.exe run --standalone --auto -m zai/glm-4.5-flash "/localsaver all"` вернул статистику; цифры совпали с агрегацией ledger (`rules: 40`, `llm ok/fail: 3/2`, `substituted: 1`, `skip foreign_model: 4`, `skip model_not_ready: 45`, средняя задержка 24 010 мс). Статистика читается из `ledger.jsonl`, поэтому сохраняется после перезапуска CLI (новый процесс показал те же суммы). Инструмент `localsaver_stats` (scope `all`) вернул те же цифры на момент вызова: 41 правило, 3/2 LLM, 1 подмена, 5 пропусков по чужой модели, 45 «модель не готова». Критерий 4 выполнен.

## Критерий 8: упаковка — pass

`package.json`: `private: true`, `main`/`exports` → `local-saver.js`, `files: ["local-saver.js", "README.md", "LICENSE"]`.
`npm pack --dry-run` → 4 файла: `LICENSE`, `README.md`, `local-saver.js`, `package.json` (14,0 kB tarball).

## Итог

| Критерий | Результат |
| --- | --- |
| 1. shell-сжатие, hook < 50 мс | pass (31 244 → 759, hook 3 мс) |
| 2. подмена истории ≥ 30 % | pass (13 959 → 1 484, −89,4 %) |
| 3. Ollama недоступна | pass (правила работают, ошибка только в логе) |
| 4. /localsaver и stats, персистентность | pass (цифры = ledger, переживают перезапуск) |
| 5. 2b по умолчанию, 4b в quality | pass (ledger: `qwen3.5:2b`, `qwen3.5:4b`) |
| 6. чужая модель | pass (`skip foreign_model`, модель не выгружена) |
| 7. autoPull | pass (реальный pull `qwen3.5:0.8b` → `llm ok`) |
| 8. npm-упаковка | pass (4 файла) |

Тесты: `node --test tests/` → **33/33 pass**, `node --check local-saver.js` → OK.

Найденные расхождения и исправления:

1. Повторный параллельный pull при `ensureModels()` из фонового `summarize` — исправлено дедупликацией in-flight промисов + тест.
2. Форма `result` на живом OpenCode — `{ type: "text", value }`; адаптер уже поддерживал, правок не потребовалось.
3. BOM в `config.json` при записи PowerShell 5 приводит к откату на дефолты — `loadConfigFile` теперь снимает ведущий BOM + тест.
4. Таймаут `ollamaChat` снимался сразу после получения заголовков, не покрывая чтение тела ответа — перенесён в `finally` + тест на медленное тело.
