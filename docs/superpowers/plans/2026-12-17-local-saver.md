# local-saver Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Личный плагин OpenCode, который детерминированно сжимает шумные выводы `shell`, в фоне получает локальные LLM-выжимки больших результатов (Ollama, `qwen3.5:2b` / `qwen3.5:4b`) и подставляет их в старую историю контекста, показывая статистику экономии.

**Architecture:** Один файл `local-saver.js` (plain ESM, Bun/Node, без внешних зависимостей) с чистыми экспортируемыми функциями и фабрикой `createRuntime`, которую `setup(ctx)` подключает к хукам `tool.execute.after`, `session.context`, команде `/localsaver` и инструменту `localsaver.stats`. Фоновая очередь (параллелизм 1) ходит в Ollama через `fetch`, результат кладёт в `cache.jsonl`; хук `context` только читает `Map` кэша.

**Tech Stack:** JavaScript ESM, Node 20+ (`node:test`, `node:assert/strict`, `node:http` для фейкового Ollama), встроенный `fetch`; OpenCode Desktop 2.6.0 (`opencode-cli.exe`), Ollama `http://127.0.0.1:11434`.

**Spec:** `docs/2026-12-17-local-saver-design.md` (читать вместе с планом; все значения порогов и тексты промптов — оттуда).

## Global Constraints

- Плагин — ровно один файл `local-saver.js` в корне `%USERPROFILE%\Documents\local-saver\`; никаких внешних npm-зависимостей; только `node:crypto`, `node:fs`, `node:path`, `node:os` и глобальный `fetch`/`setTimeout`/`AbortController`.
- Хуки никогда не бросают исключения наружу: тело каждого хука целиком в `try { … } catch (e) { logError(e) }`.
- Никогда не менять системный промпт, описания инструментов, сообщения `user`/`assistant`; не трогать `status` события; не блокировать `execute.after` сетевым вызовом LLM.
- Сеть — только `ollamaUrl` (по умолчанию `http://127.0.0.1:11434`).
- Дефолты конфига: `model: "qwen3.5:2b"`, `qualityModel: "qwen3.5:4b"`, `qualityMode: "auto"`, `rulesMinChars: 1500`, `rulesMaxChars: 6000`, `llmMinChars: 6000`, `maxSummaryChars: 1400`, `contextMinChars: 3000`, `keepRecentTurns: 3`, `respectOtherModels: true`, `llmTimeoutMs: 120000`, `autoPull: true`, `autoPullQuality: false`.
- Данные плагина: `~/.config/opencode/local-saver/` (`config.json`, `cache.jsonl`, `ledger.jsonl`, `local-saver.log`).
- Тесты: `node --test tests/` (скрипт `npm test`); каждый тест использует временную папку (`mkdtempSync`) и не трогает реальный `~/.config/opencode/local-saver` и реальную Ollama.
- Язык пользовательских строк (stats, ошибки в stats, README) — русский. Коммит после каждой задачи.
- Окружение: Windows 10, PowerShell; git-репозиторий инициализируется в `%USERPROFILE%\Documents\local-saver\` в Task 1.

## Review Focus

1. Форма `part.result` в `tool-result` на живом OpenCode (строка, `{type:"text", value}`, `{type:"text", text}` или объект) — неверное извлечение/запись ломает запрос к модели; тест с двумя вариантами в Task 6 + проверка логированием в Task 9.
2. Поток NDJSON от `/api/pull`: чанк может разрезать строку, прийти без `total` или содержать `{"error": …}` при HTTP 200 — тест с разбитыми чанками и error-строкой в Task 5.
3. `ev.result.content` может содержать несколько `text`-частей и нетекстовые части (изображения) — менять только `text`-части; тест в Task 2.
4. Битая/оборванная JSON-строка в `cache.jsonl` или `ledger.jsonl` — загрузка не падает, битая строка пропускается; тест в Task 4.
5. Зависший LLM-запрос: таймаут обязан прерывать `fetch` и освобождать воркер, а `message.content === ""` или `error` в теле — считаться провалом и не кэшироваться; тест в Task 5, обработка в Task 7.

---

### Task 1: Каркас проекта, упаковка, базовые утилиты

**Files:**
- Create: `package.json`, `README.md`, `LICENSE`, `.gitignore`, `local-saver.js`, `tests/util.test.mjs`

**Interfaces:**
- Consumes: —
- Produces: `DEFAULTS` (объект дефолтов из Global Constraints), `mergeConfig(overrides = {}) -> config` (только известные ключи с совпадающим типом; неизвестные/неверного типа игнорируются), `estimateTokens(text) -> number` (не-ASCII > 20 % символов → `round(len/3.2)`, иначе `round(len/4)`), `hashText(text) -> string` (`sha256` hex).

- [ ] **Step 1: Инициализировать репозиторий и файлы упаковки**

`git init` в `%USERPROFILE%\Documents\local-saver`, затем `package.json`:

```json
{
  "name": "opencode-local-saver",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "main": "local-saver.js",
  "exports": "./local-saver.js",
  "files": ["local-saver.js", "README.md", "LICENSE"],
  "scripts": { "test": "node --test tests/" },
  "engines": { "node": ">=20" },
  "license": "MIT"
}
```

`README.md` — краткое описание (1 абзац: что делает, кто пользователь, «установка: `scripts\install.ps1`»), `LICENSE` — MIT (год 2026), `.gitignore` — `node_modules/`, `*.log`, `.DS_Store`.

- [ ] **Step 2: Написать падающий тест** `tests/util.test.mjs`

```js
import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULTS, mergeConfig, estimateTokens, hashText } from "../local-saver.js";

test("mergeConfig fills defaults, keeps valid overrides, ignores junk", () => {
  const c = mergeConfig({ model: "qwen3.5:4b", autoPull: "yes", bogus: 1 });
  assert.equal(c.model, "qwen3.5:4b");
  assert.equal(c.autoPull, true);
  assert.equal("bogus" in c, false);
  assert.equal(c.qualityMode, "auto");
  assert.equal(DEFAULTS.model, "qwen3.5:2b");
});

test("estimateTokens: latin 4 chars/token, cyrillic 3.2", () => {
  assert.equal(estimateTokens("a".repeat(400)), 100);
  assert.equal(estimateTokens("я".repeat(320)), 100);
  assert.equal(estimateTokens(""), 0);
});

test("hashText is stable sha256 hex", () => {
  assert.equal(hashText("abc").length, 64);
  assert.equal(hashText("abc"), hashText("abc"));
  assert.notEqual(hashText("abc"), hashText("abd"));
});
```

- [ ] **Step 3: Запустить тест — убедиться, что падает**

Run: `npm test` → Expected: FAIL (`Cannot find module '../local-saver.js'` или отсутствуют экспорты).

- [ ] **Step 4: Реализовать в `local-saver.js`**

```js
import { createHash } from "node:crypto";

export const DEFAULTS = Object.freeze({
  enabled: true, model: "qwen3.5:2b", qualityModel: "qwen3.5:4b", qualityMode: "auto",
  ollamaUrl: "http://127.0.0.1:11434", rulesMinChars: 1500, rulesMaxChars: 6000,
  llmMinChars: 6000, maxSummaryChars: 1400, contextMinChars: 3000, keepRecentTurns: 3,
  respectOtherModels: true, llmTimeoutMs: 120000, autoPull: true, autoPullQuality: false,
});

export function mergeConfig(overrides = {}) {
  const out = { ...DEFAULTS };
  for (const [k, v] of Object.entries(overrides || {})) {
    if (k in DEFAULTS && typeof v === typeof DEFAULTS[k]) out[k] = v;
  }
  return out;
}

export function estimateTokens(text) {
  if (!text) return 0;
  let nonAscii = 0;
  for (const ch of text) if (ch.codePointAt(0) > 127) nonAscii++;
  const ratio = nonAscii / text.length;
  return Math.round(text.length / (ratio > 0.2 ? 3.2 : 4));
}

export function hashText(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export default { id: "local-saver", async setup(ctx) {} };
```

- [ ] **Step 5: Запустить тесты и проверить упаковку**

Run: `npm test` → Expected: PASS (3 теста). Run: `npm pack --dry-run` → Expected: в списке только `local-saver.js`, `README.md`, `LICENSE`, `package.json`; тестов и docs нет.

- [ ] **Step 6: Commit**

```powershell
git add package.json README.md LICENSE .gitignore local-saver.js tests/util.test.mjs
git commit -m "chore: project skeleton, packaging and base utils"
```

---

### Task 2: Детерминированное сжатие `shell` (`compressShell`)

**Files:**
- Modify: `local-saver.js`
- Create: `scripts/make_fixtures.mjs`, `fixtures/build.log`, `tests/rules.test.mjs`

**Interfaces:**
- Consumes: `DEFAULTS` (Task 1).
- Produces:
  - `compressShell(text, { minChars = 1500, maxChars = 6000 } = {}) -> { text, changed, before, after, droppedLines, totalLines }`
  - `applyRulesToEvent(ev, config) -> { changed: boolean, before: number, after: number }` — мутирует только части `ev.result.content[i]` с `type === "text"` и `typeof text === "string"`. Работает только при `ev.tool === "shell" && ev.status === "completed"`.

**Алгоритм `compressShell`** (значения из спеки §5.1):
1. Если `text.length <= minChars` → `{ text, changed: false, before: len, after: len, … }`.
2. `lines = text.split(/\r?\n/)`. Для непустой строки сигнатура: `trim()`, числа → `#`, `0x…` → `#`, пробелы схлопнуть. `counts[sig]` по всем строкам. Строка «шумная», если `counts[sig] >= 10`.
3. `SIGNAL` (regex, i): `error|fail|failed|failure|exception|traceback|assert|fatal|panic|warning|warn`, строки стектрейса (`^\s*at\s`, `File "…", line N`), `:\d+(?::\d+)?`, итоговые строки (`^\s*(Tests?|Test Suites?|Time|Duration|Total|Passed|Failed|Snapshots?)\s*:`), `exit code`, `ELIFECYCLE`. Плюс первые 2 и последние 3 строки — «граничные» (всегда сохраняются).
4. Непустая нешумная строка — «сигнальная», если матчит `SIGNAL`. Нешумная несигнальная сохраняется, только если сосед (i−1 или i+1) — сигнальная (окно ±1). Серии подряд идущих шумных строк заменяются одной строкой `[... N однотипных строк пропущено ...]`.
5. Если ни одной сигнальной строки нет (только граничные) или ничего не выброшено → вернуть оригинал (`changed: false`).
6. Если результат длиннее `maxChars`: бюджетно оставить все сигнальные строки (если их сумма > `maxChars` — обрезать по `maxChars` и добавить маркер), затем первые строки и последние строки в остаток бюджета; в конце маркер `[local-saver: показано X из Y строк]`. Гарантия: `result.length <= maxChars`.
7. Если `result.length > 0.7 * text.length` → вернуть оригинал (`changed: false`). Иначе `{ text: result, changed: true, before, after, droppedLines, totalLines }`.

- [ ] **Step 1: Сгенерировать фикстуру** `scripts/make_fixtures.mjs` (детерминированный PRNG, как в стенде: 260 строк `[vite] transforming …`, 1 warning `vendor-charts`, 180 PASS, 5 строк FAIL/AssertionError/TypeError со стектрейсами `promo.ts:142:18`, `service.ts:87:11`, `session.ts:142:18`, `session.ts:201:5`, ещё 240 PASS, итоги `Test Suites: 1 failed, 418 passed, 419 total`, `Tests: 1 failed, 1247 passed, 1248 total`, `Time: 38.41 s`, `error Command failed with exit code 1.`). Запустить `node scripts/make_fixtures.mjs` → `fixtures/build.log` (~43 КБ).

- [ ] **Step 2: Написать падающие тесты** `tests/rules.test.mjs`

```js
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { compressShell, applyRulesToEvent } from "../local-saver.js";

const log = readFileSync(new URL("../fixtures/build.log", import.meta.url), "utf8");
const opts = { minChars: 1500, maxChars: 6000 };

test("build log: compressed 5x+, key facts kept, PASS noise collapsed", () => {
  const r = compressShell(log, opts);
  assert.equal(r.changed, true);
  assert.ok(r.text.length * 5 <= log.length, `len=${r.text.length}`);
  assert.ok(r.text.length <= opts.maxChars);
  for (const s of ["promo.ts:142", "session.ts:142", "Cannot read properties of undefined",
    "vendor-charts", "1247", "1 failed", "Test Suites:", "expected 200 to be 422"])
    assert.ok(r.text.includes(s), `missing: ${s}`);
  assert.ok(!r.text.includes("PASS src/modules/auth/__tests__/unit_10.test.ts"));
  assert.ok(r.text.includes("однотипных строк пропущено"));
});

test("no-op cases: small text, no signals, pure repetition without errors", () => {
  assert.equal(compressShell("hello", opts).changed, false);
  const prose = Array.from({ length: 80 }, (_, i) => `Line ${"x".repeat(40)}`).join("\n");
  assert.equal(compressShell("Intro\n" + prose + "\nEnd", opts).changed, false);
  const noise = Array.from({ length: 200 }, (_, i) => `progress step_${i} ok`).join("\n");
  assert.equal(compressShell(noise, opts).changed, false);
});

test("edge cases: empty, single line, CRLF", () => {
  assert.equal(compressShell("", opts).changed, false);
  assert.equal(compressShell("one line", opts).changed, false);
  const crlf = log.replace(/\n/g, "\r\n");
  const r = compressShell(crlf, opts);
  assert.equal(r.changed, true);
  assert.ok(!r.text.includes("\r"));
});

test("applyRulesToEvent touches only text parts of completed shell events", () => {
  const ev = { tool: "shell", status: "completed", result: { content: [
    { type: "text", text: log }, { type: "image", data: "AAA", text: log },
  ] } };
  const r = applyRulesToEvent(ev, { rulesMinChars: 1500, rulesMaxChars: 6000 });
  assert.equal(r.changed, true);
  assert.ok(ev.result.content[0].text.length < log.length / 5);
  assert.equal(ev.result.content[1].text, log); // non-text part untouched
  const errEv = { tool: "shell", status: "error", error: { message: log }, result: null };
  assert.equal(applyRulesToEvent(errEv, { rulesMinChars: 1500, rulesMaxChars: 6000 }).changed, false);
  const readEv = { tool: "read", status: "completed", result: { content: [{ type: "text", text: log }] } };
  assert.equal(applyRulesToEvent(readEv, { rulesMinChars: 1500, rulesMaxChars: 6000 }).changed, false);
});
```

- [ ] **Step 3: Запустить тесты — убедиться, что падают**

Run: `node --test tests/rules.test.mjs` → Expected: FAIL (`compressShell is not a function`).

- [ ] **Step 4: Реализовать `compressShell` и `applyRulesToEvent` в `local-saver.js`** по алгоритму выше. Регулярки объявить константами модуля (`SHELL_SIGNAL_RE`, `NOISE_MIN_COUNT = 10`). В `applyRulesToEvent` менять `part.text = r.text` на месте; `before`/`after` — суммарные по всем изменённым частям.

- [ ] **Step 5: Запустить тесты**

Run: `node --test tests/rules.test.mjs` → Expected: PASS (4 теста). Проверить вручную: `node -e "import('./local-saver.js').then(m=>{const fs=require('fs');const t=fs.readFileSync('fixtures/build.log','utf8');const r=m.compressShell(t,{});console.log(r.before,'->',r.after,r.droppedLines,r.totalLines)})"` → `43304 -> ~1500-2500`.

- [ ] **Step 6: Commit**

```powershell
git add local-saver.js scripts/make_fixtures.mjs fixtures/build.log tests/rules.test.mjs
git commit -m "feat: deterministic shell log compressor"
```

---

### Task 3: Валидация выжимки и промпты (`validateSummary`, `pickSummaryPrompt`)

**Files:**
- Modify: `local-saver.js`
- Create: `tests/validate.test.mjs`

**Interfaces:**
- Consumes: `fixtures/build.log`, `DEFAULTS.maxSummaryChars`.
- Produces:
  - `extractAnchors(originalText, tool) -> string[]` — до 20 уникальных якорей:
    - `tool === "read"`: пути/файлы `[\w./\\-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|json|md|css|html|go|rs|java|cs|sql|yml|yaml|toml)\b`, `file:line`, идентификаторы `[A-Za-z_][A-Za-z0-9_]{5,}` (приоритет: пути и `file:line`, затем идентификаторы; выборка равномерно по тексту).
    - `tool === "shell"`: то же, но только из строк, матчащих `/\b(?:error|fail(?:ed)?|exception|assertionerror)\b/i` (не более 10 строк).
    - иначе `[]`.
  - `validateSummary(summary, originalText, tool, { maxSummaryChars = 1400 } = {}) -> { ok: boolean, summary: string, reason?: "too_short" | "too_long_ratio" | "anchors" }`:
    1. `summary = String(summary ?? "").trim()`; `length < 20` → `too_short`.
    2. Если `length > maxSummaryChars`: обрезать по последней границе строки/предложения (`\n`, `. `, `! `, `? `, `; `) ≤ `maxSummaryChars`, иначе `slice(0, maxSummaryChars)`; снова `trim()`.
    3. Если `length > 0.35 * originalText.length` → `too_long_ratio`.
    4. Якоря `anchors = extractAnchors(originalText, tool)`; если `anchors.length >= 3`: доля найденных в `summary.toLowerCase()` (case-insensitive substring) должна быть `>= 0.5`, иначе `anchors`.
    5. `{ ok: true, summary }`.
  - `pickSummaryPrompt(tool, text) -> string` — точный текст инструкции:
    - `read`: `Сожми фрагмент кода в техническое описание для разработчика. Сохрани пути файлов, имена функций/классов/экспортов, сигнатуры, константы и ключевые ветки логики. Не пересказывай однотипные повторы по отдельности. Ответь только описанием.`
    - `shell`: `Сожми вывод команды в сводку. Сохрани все ошибки дословно, пути с номерами строк, названия упавших тестов/шагов, итоговые счётчики и предупреждения. Убери повторяющийся шум. Ответь только сводкой.`
    - иначе: `Сожми текст в краткое резюме на языке исходника. Сохрани факты, числа, имена, даты, ссылки и выводы. Ответь только резюме.`
    - Результат: `${instruction}\n\n---\n${text}`.

- [ ] **Step 1: Написать падающие тесты** `tests/validate.test.mjs`

```js
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { validateSummary, extractAnchors, pickSummaryPrompt } from "../local-saver.js";

const log = readFileSync(new URL("../fixtures/build.log", import.meta.url), "utf8");
const code = readFileSync(new URL("../fixtures/sample_code.txt", import.meta.url), "utf8");
const GOOD_CODE = "src/modules/checkout/promo.ts: validatePromo(code, userId, now) ищет промокод, проверяет expiresAt и perUserLimit; tier1..tier39 считают скидку с лимитом 30% (Math.min(promo.discountPercent, 30)), MAX_STACKABLE = 2.";

test("accepts a good code summary and trims to maxSummaryChars", () => {
  const ok = validateSummary(GOOD_CODE, code, "read");
  assert.equal(ok.ok, true);
  assert.equal(ok.summary, GOOD_CODE);
  const long = "promo.ts validatePromo " + "слово ".repeat(600);
  const r = validateSummary(long, code, "read", { maxSummaryChars: 1400 });
  assert.ok(r.summary.length <= 1400);
});

test("rejects too short, too long ratio, and lost anchors", () => {
  assert.equal(validateSummary("ok", code, "read").reason, "too_short");
  assert.equal(validateSummary(code.slice(0, 5000), code, "read").reason, "too_long_ratio");
  assert.equal(validateSummary("Модуль проверяет промокоды и считает скидку по 39 одинаковым функциям.", code, "read").reason, "anchors");
});

test("shell: paraphrase with anchors passes, lost error anchors fail", () => {
  const good = "Тест promo.test.ts падает: ожидалась ошибка 422, получен 200 (promo.ts:142). Также TypeError Cannot read properties of undefined (reading 'token') в session.ts:142. Итог: 1 failed, 1247 passed; предупреждение vendor-charts 612 kB.";
  assert.equal(validateSummary(good, log, "shell").ok, true);
  const bad = "Сборка завершилась с ошибкой в тестах промокодов и модуле авторизации.";
  assert.equal(validateSummary(bad, log, "shell").reason, "anchors");
});

test("extractAnchors: read vs shell differ; non-code tools get none", () => {
  assert.ok(extractAnchors(code, "read").some((a) => a.includes("validatePromo")));
  const shellAnchors = extractAnchors(log, "shell");
  assert.ok(shellAnchors.some((a) => a.includes("promo.ts:142")));
  assert.ok(!shellAnchors.some((a) => a.startsWith("PASS")));
  assert.deepEqual(extractAnchors("просто текст", "webfetch"), []);
});

test("pickSummaryPrompt picks tool-specific instruction and embeds text", () => {
  assert.match(pickSummaryPrompt("read", "X"), /^Сожми фрагмент кода/);
  assert.match(pickSummaryPrompt("shell", "X"), /^Сожми вывод команды/);
  assert.match(pickSummaryPrompt("webfetch", "X"), /^Сожми текст в краткое резюме/);
  assert.ok(pickSummaryPrompt("read", "BODY").endsWith("---\nBODY"));
});
```

Фикстуру `fixtures/sample_code.txt` (~12 КБ) создать в `scripts/make_fixtures.mjs` (тот же код, что в стенде: `validatePromo` + 39 функций `tier{i}(base, promo)` с `Math.min(promo.discountPercent, 30)` и `MAX_STACKABLE = 2`, путь `src/modules/checkout/promo.ts`), перегенерировать фикстуры.

- [ ] **Step 2: Запустить тесты — убедиться, что падают**

Run: `node --test tests/validate.test.mjs` → Expected: FAIL.

- [ ] **Step 3: Реализовать `extractAnchors`, `validateSummary`, `pickSummaryPrompt` в `local-saver.js`** по интерфейсу выше. Для обрезки по границе: искать последний из разделителей в `summary.slice(0, maxSummaryChars)`; если индекс < `maxSummaryChars * 0.5` — просто `slice(0, maxSummaryChars)`.

- [ ] **Step 4: Запустить тесты**

Run: `npm test` → Expected: PASS (все тесты Task 1–3). Если `GOOD_CODE` не проходит порог якорей — поправить выборку якорей (не тест): якоря-идентификаторы брать по первым вхождениям, не более 20.

- [ ] **Step 5: Commit**

```powershell
git add local-saver.js scripts/make_fixtures.mjs fixtures/sample_code.txt tests/validate.test.mjs
git commit -m "feat: summary validation, anchors and prompts"
```

---

### Task 4: Хранилища — `CacheStore`, `Ledger`, агрегация и формат статистики

**Files:**
- Modify: `local-saver.js`
- Create: `tests/cache.test.mjs`

**Interfaces:**
- Consumes: `estimateTokens`, `hashText`.
- Produces:
  - `class CacheStore { constructor(filePath, { maxEntries = 2000 } = {}); load(); get(hash) -> entry | undefined; set(entry); size }`
    - `entry`: `{ hash, sessionID, tool, before, after, model, ms, summary?, failure? }`. `set` кладёт в `Map` (перезапись по hash) и дописывает строку JSON в файл (mkdir recursive). `load` читает JSONL, битые строки пропускает, дубликаты — последний выигрывает; при `size > maxEntries` удаляет самые старые ключи (порядок вставки Map). `get` возвращает `undefined` для `entry.failure`? — нет: возвращает entry; решение о подмене принимает `rewriteContext` (только `summary && !failure`).
  - `class Ledger { constructor(filePath); append(event); readAll() -> object[] }` — `append` добавляет `t: new Date().toISOString()` и дописывает JSON-строку; `readAll` парсит, битые строки пропускает.
  - Типы событий ledger: `rules {sessionID, tool, before, after}`, `llm {sessionID, tool, hash, before, after, model, ms, ok, reason?}`, `skip {sessionID, reason}` (`foreign_model` | `model_not_ready`), `substituted {sessionID, hash, before, after, model}`, `pull {model, ok, ms, error?}`.
  - `aggregateLedger(entries, { sessionID = null } = {}) -> agg`:
    `{ rulesCount, rulesBefore, rulesAfter, llmOk, llmFail, llmMsSum, llmMsCount, skipCounts: {…}, subCount, subBefore, subAfter, pullOk, pullFail }`; фильтр по `sessionID` если задан.
  - `formatStats(agg, { model, qualityModel, qualityMode, modelStates = [] } = {}) -> string` — русский многострочный текст: строки «Правила (shell): N результатов, X → Y симв. (≈ Z токенов)», «LLM-выжимки: ok / fail, средняя задержка N мс, сэкономлено …», «Подмены в истории: N результатов, X → Y симв. (≈ Z токенов)», «Пропуски: чужая модель N, модель не готова M», «Модель: qwen3.5:2b (ready|pulling 42 %|missing|error), quality: …». Если `modelStates` содержит `missing` — последняя строка `Установите модель: ollama pull <model>`; если `pulling` — `Загрузка модели: <model> NN %`.

- [ ] **Step 1: Написать падающие тесты** `tests/cache.test.mjs`

```js
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, appendFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CacheStore, Ledger, aggregateLedger, formatStats, estimateTokens } from "../local-saver.js";

const dir = () => mkdtempSync(join(tmpdir(), "local-saver-"));

test("CacheStore persists, survives restart, skips corrupt lines, evicts oldest", () => {
  const f = join(dir(), "cache.jsonl");
  const c = new CacheStore(f, { maxEntries: 2 });
  c.load();
  c.set({ hash: "a", summary: "A", before: 10, after: 2 });
  c.set({ hash: "b", summary: "B", before: 10, after: 2 });
  c.set({ hash: "c", summary: "C", before: 10, after: 2 });
  assert.equal(c.size, 2);
  assert.equal(c.get("a"), undefined);
  appendFileSync(f, '{"hash":"broken"\n');
  const c2 = new CacheStore(f, { maxEntries: 2 });
  c2.load();
  assert.equal(c2.get("c").summary, "C");
  assert.equal(readFileSync(f, "utf8").trim().split("\n").length, 4);
});

test("Ledger appends, reads, skips corrupt lines, filters by session", () => {
  const f = join(dir(), "ledger.jsonl");
  const l = new Ledger(f);
  l.append({ type: "rules", sessionID: "s1", before: 1000, after: 200 });
  l.append({ type: "rules", sessionID: "s2", before: 500, after: 100 });
  appendFileSync(f, "not json\n");
  const all = l.readAll();
  assert.equal(all.length, 2);
  assert.ok(all[0].t);
  assert.equal(aggregateLedger(all, { sessionID: "s1" }).rulesBefore, 1000);
});

test("aggregate + formatStats produce consistent Russian report", () => {
  const entries = [
    { type: "rules", sessionID: "s1", before: 4000, after: 800 },
    { type: "llm", sessionID: "s1", before: 20000, after: 1200, model: "qwen3.5:2b", ms: 9000, ok: true },
    { type: "llm", sessionID: "s1", before: 20000, after: 0, ms: 120000, ok: false, reason: "timeout" },
    { type: "skip", sessionID: "s1", reason: "foreign_model" },
    { type: "substituted", sessionID: "s1", before: 20000, after: 1250, model: "qwen3.5:2b" },
    { type: "substituted", sessionID: "s1", before: 5000, after: 900, model: "qwen3.5:2b" },
  ];
  const a = aggregateLedger(entries, { sessionID: "s1" });
  assert.equal(a.rulesBefore - a.rulesAfter, 3200);
  assert.equal(a.llmOk, 1); assert.equal(a.llmFail, 1); assert.equal(a.llmMsSum, 129000);
  assert.equal(a.subCount, 2); assert.equal(a.subBefore - a.subAfter, 22850);
  assert.equal(a.skipCounts.foreign_model, 1);
  const txt = formatStats(a, { model: "qwen3.5:2b", qualityModel: "qwen3.5:4b", qualityMode: "auto",
    modelStates: [{ model: "qwen3.5:2b", state: "ready" }] });
  assert.match(txt, /Правила/); assert.match(txt, /≈/); assert.match(txt, /qwen3\.5:2b/);
  assert.match(txt, /Подмены в истории: 2/);
  const missing = formatStats(a, { model: "qwen3.5:2b", modelStates: [{ model: "qwen3.5:2b", state: "missing" }] });
  assert.match(missing, /ollama pull qwen3\.5:2b/);
});
```

- [ ] **Step 2: Запустить — убедиться, что падают**

Run: `node --test tests/cache.test.mjs` → Expected: FAIL.

- [ ] **Step 3: Реализовать в `local-saver.js`**: `CacheStore`, `Ledger` (использовать `mkdirSync(dirname, { recursive: true })`, `appendFileSync`, `readFileSync` с `existsSync`-проверкой), `aggregateLedger`, `formatStats` (токены через `estimateTokens` от суммарных `before`/`after`).

- [ ] **Step 4: Запустить тесты**

Run: `npm test` → Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add local-saver.js tests/cache.test.mjs
git commit -m "feat: summary cache, ledger and stats formatting"
```

---

### Task 5: Клиент Ollama — tags/ps/chat, `ensureModel` (pull NDJSON), `decideLlmCall`

**Files:**
- Modify: `local-saver.js`
- Create: `tests/pull.test.mjs`

**Interfaces:**
- Consumes: —
- Produces:
  - `async ollamaTags(baseUrl, fetchImpl = fetch) -> string[]` — имена из `GET /api/tags` (`models[].name`).
  - `async ollamaPs(baseUrl, fetchImpl = fetch) -> Array<{name, size, sizeVram}>` — из `GET /api/ps`.
  - `decideLlmCall(psList, model, respectOtherModels) -> { allow: boolean, reason?: "foreign_model" }` — если `respectOtherModels` и в `psList` есть модель с именем ≠ `model` и при этом `model` не загружена → `{ allow: false, reason: "foreign_model" }`; иначе `{ allow: true }`. Имена сравнивать с учётом `:latest` (нормализация: без тега → `:latest`).
  - `async ensureModel({ baseUrl, model, fetchImpl = fetch, onProgress }) -> { state: "ready" | "error", pulled: boolean, error? }`:
    1. `tags = await ollamaTags(...)`; если модель есть → `{ state: "ready", pulled: false }`.
    2. `POST /api/pull` с `{ name: model, stream: true }`; тело читать как поток (web ReadableStream / async iterable), декодировать `TextDecoder`, копить буфер, резать по `\n`, парсить каждую полную строку; `{"error": "..."}` → бросить ошибку; `onProgress({ status, completed, total, percent })` где `percent = total ? Math.round(completed / total * 100) : undefined`; успех — строка `status === "success"` или конец потока без ошибки.
    3. Ошибка сети/HTTP не 2xx/error-строка → `{ state: "error", pulled: false, error: String(e.message || e) }` (не бросать).
  - `async ollamaChat(baseUrl, model, prompt, { timeoutMs = 120000, numPredict = 800, numCtx = 32768, keepAlive = "15m", fetchImpl = fetch } = {}) -> { content, ms }`:
    - `POST /api/chat` `{ model, messages: [{ role: "user", content: prompt }], stream: false, think: false, keep_alive: keepAlive, options: { num_ctx: numCtx, num_predict: numPredict, temperature: 0 } }`.
    - Таймаут через `AbortController` + `setTimeout(timeoutMs)` (очищать в `finally`), сигнал передать в `fetchImpl(url, { ..., signal })`.
    - Не 2xx или `body.error` → бросить `Error`. `content = body.message?.content ?? ""`; пустой `content` → бросить `Error("empty response")`. `ms = Math.round(performance.now() - t0)`.

- [ ] **Step 1: Написать падающие тесты** `tests/pull.test.mjs` (фейковый сервер на `node:http`)

```js
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { ensureModel, ollamaChat, ollamaTags, decideLlmCall } from "../local-saver.js";

async function fake(routes) {
  const srv = createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    const h = routes[req.url.split("?")[0]];
    if (!h) { res.writeHead(404); res.end(); return; }
    await h(req, res, body);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise((r) => srv.close(r)) };
}
const json = (res, obj, code = 200) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };

test("ensureModel pulls missing model, parses NDJSON split across chunks", async () => {
  const calls = [];
  const s = await fake({
    "/api/tags": (req, res) => json(res, { models: [{ name: "other:7b" }] }),
    "/api/pull": async (req, res, body) => {
      calls.push(body);
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      res.write('{"status":"pulling","completed":50,"total":200}\n{"status":"pull');
      setTimeout(() => res.end('ing","completed":200,"total":200}\n{"status":"success"}\n'), 10);
    },
  });
  try {
    const progress = [];
    const r = await ensureModel({ baseUrl: s.url, model: "qwen3.5:2b", onProgress: (p) => progress.push(p.percent) });
    assert.deepEqual(r, { state: "ready", pulled: true });
    assert.deepEqual(calls, [{ name: "qwen3.5:2b", stream: true }]);
    assert.ok(progress.includes(25) && progress.includes(100));
  } finally { await s.close(); }
});

test("ensureModel skips pull when present; reports error on NDJSON error line", async () => {
  let pullCalls = 0;
  const s = await fake({
    "/api/tags": (req, res) => json(res, { models: [{ name: "qwen3.5:2b" }] }),
    "/api/pull": (req, res) => { pullCalls++; json(res, { error: "disk full" }); },
  });
  try {
    assert.deepEqual(await ensureModel({ baseUrl: s.url, model: "qwen3.5:2b" }), { state: "ready", pulled: false });
    assert.equal(pullCalls, 0);
  } finally { await s.close(); }
  const s2 = await fake({
    "/api/tags": (req, res) => json(res, { models: [] }),
    "/api/pull": (req, res) => { res.writeHead(200); res.end('{"error":"disk full"}\n'); },
  });
  try {
    const r = await ensureModel({ baseUrl: s2.url, model: "qwen3.5:2b" });
    assert.equal(r.state, "error"); assert.match(r.error, /disk full/);
  } finally { await s2.close(); }
  assert.equal((await ensureModel({ baseUrl: "http://127.0.0.1:1", model: "x" })).state, "error");
});

test("ollamaChat sends think:false and aborts on timeout", async () => {
  let seen;
  const s = await fake({
    "/api/chat": async (req, res, body) => {
      seen = body;
      if (body.model === "slow") { await new Promise((r) => setTimeout(r, 300)); if (!res.writableEnded) json(res, { message: { content: "late" } }); return; }
      json(res, { message: { content: "summary" }, prompt_eval_count: 10 });
    },
  });
  try {
    const r = await ollamaChat(s.url, "qwen3.5:2b", "hello");
    assert.equal(r.content, "summary"); assert.ok(r.ms >= 0);
    assert.equal(seen.think, false); assert.equal(seen.options.temperature, 0);
    assert.equal(seen.options.num_ctx, 32768); assert.equal(seen.options.num_predict, 800);
    assert.equal(seen.keep_alive, "15m"); assert.equal(seen.stream, false);
    await assert.rejects(() => ollamaChat(s.url, "slow", "hello", { timeoutMs: 50 }), /abort|timeout/i);
  } finally { await s.close(); }
});

test("decideLlmCall respects foreign loaded models", () => {
  const ps = [{ name: "gpt-oss:20b", size: 1 }];
  assert.deepEqual(decideLlmCall(ps, "qwen3.5:2b", true), { allow: false, reason: "foreign_model" });
  assert.deepEqual(decideLlmCall(ps, "qwen3.5:2b", false), { allow: true });
  assert.deepEqual(decideLlmCall([{ name: "qwen3.5:2b" }, { name: "gpt-oss:20b" }], "qwen3.5:2b", true), { allow: true });
  assert.deepEqual(decideLlmCall([], "qwen3.5:2b", true), { allow: true });
  assert.deepEqual(decideLlmCall([{ name: "qwen3.5:2b:latest" }], "qwen3.5:2b", true), { allow: true });
});
```

- [ ] **Step 2: Запустить — убедиться, что падают**

Run: `node --test tests/pull.test.mjs` → Expected: FAIL.

- [ ] **Step 3: Реализовать в `local-saver.js`** по интерфейсу. Для чтения потока: `const reader = resp.body.getReader()` и цикл с `TextDecoder("utf-8")` + `{ stream: true }`; остаток буфера в конце — тоже распарсить, если непустой. Для `decideLlmCall`: нормализация имени `n.includes(":") ? n : n + ":latest"`; «наша загружена» = `ps.some(p => norm(p.name) === norm(model))`; «чужая загружена» = `ps.some(p => norm(p.name) !== norm(model))`.

- [ ] **Step 4: Запустить тесты**

Run: `npm test` → Expected: PASS (все). Проверить, что реальная Ollama не дёргается: тесты используют только `127.0.0.1:<эфемерный порт>`.

- [ ] **Step 5: Commit**

```powershell
git add local-saver.js tests/pull.test.mjs
git commit -m "feat: ollama client, model pull and call policy"
```

---

### Task 6: Подмена истории `rewriteContext` + доступ к `result` tool-result части

**Files:**
- Modify: `local-saver.js`
- Create: `tests/context.test.mjs`

**Interfaces:**
- Consumes: `hashText`.
- Produces:
  - `getToolResultText(part) -> string | null` / `setToolResultText(part, text) -> boolean`:
    - `part.type !== "tool-result"` → `null/false`.
    - `part.result` строка → текст/замена `part.result = text`.
    - `part.result` объект с `typeof value === "string"` → текст `value` / замена `part.result = { ...part.result, value: text }`.
    - `part.result` объект с `typeof text === "string"` → текст `text` / замена `{ ...part.result, text }`.
    - `part.result` массив частей `{type:"text", text}` → склейка/замена текстовых частей (нетекстовые не трогать, если текстовая одна — заменить её `text`).
    - иначе `null/false`.
  - `rewriteContext(messages, cache, { keepRecentTurns = 3, contextMinChars = 3000, sessionID = null, target = null } = {}) -> { changed: number, events: Array<{ hash, before, after, model, sessionID }> }`:
    1. Если `target?.providerID === "ollama"` → `{ changed: 0, events: [] }`.
    2. Найти `cutIndex`: идти с конца `messages`, считать сообщения `role === "assistant"`; на `keepRecentTurns`-м таком сообщении остановиться (`cutIndex` = его индекс). Если сообщений-ассистента меньше `keepRecentTurns` → `{ changed: 0, events: [] }`. Защищены все сообщения с индексом `>= cutIndex`.
    3. Для `i < cutIndex`: если `Array.isArray(m.content)`, для каждой части `getToolResultText`; если `text && text.length >= contextMinChars`, `hash = hashText(text)`, `entry = cache.get(hash)`; если `entry && entry.summary && !entry.failure` → `newText = entry.summary + "\n\n[local-saver: сжато локальной моделью " + entry.model + "; оригинал " + text.length + " симв. → " + entry.summary.length + " симв.]"`; `setToolResultText(part, newText)`; `events.push({ hash, before: text.length, after: newText.length, model: entry.model, sessionID })`.
    4. Возвращает `changed = events.length`.

- [ ] **Step 1: Написать падающие тесты** `tests/context.test.mjs`

```js
import test from "node:test";
import assert from "node:assert/strict";
import { rewriteContext, getToolResultText, setToolResultText } from "../local-saver.js";

const big = "X".repeat(5000);
const fakeCache = (map) => ({ get: (h) => map.get(h) });
const entry = { hash: "h1", summary: "SUMMARY", model: "qwen3.5:2b", before: 5000, after: 7 };
const msgs = () => ([
  { role: "user", content: [{ type: "text", text: "do it" }] },
  { role: "assistant", content: [{ type: "tool-call", id: "c1", name: "read", params: {} }] },
  { role: "tool", content: [{ type: "tool-result", id: "c1", name: "read", isFailure: false, result: big }] },
  { role: "assistant", content: [{ type: "text", text: "ok" }] },
  { role: "assistant", content: [{ type: "text", text: "one" }] },
  { role: "assistant", content: [{ type: "text", text: "two" }] },
]);

test("replaces old tool-result with cached summary, keeps recent and non-tool messages", () => {
  const m = msgs();
  const r = rewriteContext(m, fakeCache(new Map([["h1", entry]])), { keepRecentTurns: 2, contextMinChars: 3000, sessionID: "s1" });
  assert.equal(r.changed, 1);
  assert.equal(r.events[0].before, 5000);
  assert.match(m[2].content[0].result, /^SUMMARY\n\n\[local-saver: сжато локальной моделью qwen3\.5:2b; оригинал 5000 симв\. → 7 симв\.\]$/);
  assert.equal(m[0].content[0].text, "do it");
  assert.equal(m[4].content[0].text, "one");
  // idempotent on second pass: result no longer matches cache hash and is below threshold
  assert.equal(rewriteContext(m, fakeCache(new Map([["h1", entry]])), { keepRecentTurns: 2, contextMinChars: 3000 }).changed, 0);
});

test("does nothing for local ollama target, too few turns, small text or failed entries", () => {
  const m = msgs();
  assert.equal(rewriteContext(m, fakeCache(new Map([["h1", entry]])), { keepRecentTurns: 2, target: { providerID: "ollama", id: "gpt-oss:20b" } }).changed, 0);
  const m2 = msgs().slice(0, 4);
  assert.equal(rewriteContext(m2, fakeCache(new Map([["h1", entry]])), { keepRecentTurns: 3, contextMinChars: 1000 }).changed, 0);
  const m3 = msgs(); m3[2].content[0].result = "small";
  assert.equal(rewriteContext(m3, fakeCache(new Map([["h1", entry]])), { keepRecentTurns: 2, contextMinChars: 3000 }).changed, 0);
  const m4 = msgs();
  assert.equal(rewriteContext(m4, fakeCache(new Map([["h1", { ...entry, failure: "too_long_ratio", summary: undefined }]])), { keepRecentTurns: 2, contextMinChars: 3000 }).changed, 0);
});

test("get/setToolResultText supports string, {value}, {text} and text-part-array results", () => {
  const a = { type: "tool-result", result: "raw" };
  assert.equal(getToolResultText(a), "raw"); setToolResultText(a, "new"); assert.equal(a.result, "new");
  const b = { type: "tool-result", result: { type: "text", value: "v1" } };
  assert.equal(getToolResultText(b), "v1"); setToolResultText(b, "v2"); assert.deepEqual(b.result, { type: "text", value: "v2" });
  const c = { type: "tool-result", result: { text: "t1" } };
  assert.equal(getToolResultText(c), "t1"); setToolResultText(c, "t2"); assert.equal(c.result.text, "t2");
  const d = { type: "tool-result", result: [{ type: "text", text: "p1" }, { type: "image", data: "IMG" }, { type: "text", text: "p2" }] };
  assert.equal(getToolResultText(d), "p1\np2"); setToolResultText(d, "joined");
  assert.equal(d.result[0].text, "joined"); assert.equal(d.result[1].data, "IMG"); assert.equal(getToolResultText(d), "joined");
  assert.equal(getToolResultText({ type: "text", text: "x" }), null);
});
```

- [ ] **Step 2: Запустить — убедиться, что падают**

Run: `node --test tests/context.test.mjs` → Expected: FAIL.

- [ ] **Step 3: Реализовать в `local-saver.js`** по интерфейсу. В `setToolResultText` для массива: если текстовых частей несколько — заменить первую на `text`, остальные текстовые удалить из массива (нетекстовые оставить); `splice`. При ошибке любой формы — вернуть `false`, не бросать.

- [ ] **Step 4: Запустить тесты**

Run: `npm test` → Expected: PASS.

- [ ] **Step 5: Commit**

```powershell
git add local-saver.js tests/context.test.mjs
git commit -m "feat: context history substitution for cached summaries"
```

---

### Task 7: Сборка плагина — `createRuntime`, очередь, воркер, хуки в `setup(ctx)`

**Files:**
- Modify: `local-saver.js`
- Create: `tests/wiring.test.mjs`

**Interfaces:**
- Consumes: всё из Task 1–6 (`mergeConfig`, `hashText`, `compressShell`, `applyRulesToEvent`, `validateSummary`, `pickSummaryPrompt`, `CacheStore`, `Ledger`, `aggregateLedger`, `formatStats`, `ollamaTags`, `ollamaPs`, `decideLlmCall`, `ensureModel`, `ollamaChat`, `rewriteContext`).
- Produces:
  - `createRuntime({ config, dataDir, fetchImpl = fetch, onLog = () => {} }) -> runtime`:
    - Загружает `config.json` из `dataDir` (если нет — пишет `mergeConfig({})`), создаёт `CacheStore(join(dataDir, "cache.jsonl"))` и вызывает `load()`, `Ledger(join(dataDir, "ledger.jsonl"))`; `mkdirSync(dataDir, { recursive: true })`.
    - Загружает из ledger множество `substitutedKeys` (`${sessionID}:${hash}`).
    - `log(event, data)` — `onLog(event, data)` + строка JSONL `{t, event, ...data}` в `join(dataDir, "local-saver.log")`, всё в try/catch.
    - Состояние моделей: `modelStates: Map<model, { state: "missing"|"pulling"|"ready"|"error", percent?, error? }>`. Метод `ensureModels()` — не ждёт: для базовой модели, если `config.autoPull` (или уже качается), и для quality, если `config.autoPullQuality || config.qualityMode === "always"`, запускает `ensureModel` последовательно через цепочку (`queueMicrotask`/promise chain); при старте — `state: "missing"` пока `ollamaTags` не ответит; после `ensureModel` — `ready`/`error`, прогресс обновляет `percent`; пишет `ledger.append({type:"pull", model, ok, ms, error})` и `log("pull", …)`. Если `!config.autoPull` и модели нет — состояние `missing`.
    - `handleExecuteAfter(ev)` (async, всё в try/catch):
      1. `if (!config.enabled) return`.
      2. `const rules = applyRulesToEvent(ev, config)`; если `rules.changed` → `ledger.append({ type: "rules", sessionID: ev.sessionID, tool: ev.tool, before: rules.before, after: rules.after })`.
      3. Если `ev.status !== "completed"` → выход.
      4. `full = collectResultText(ev)` (склейка всех `text`-частей `ev.result.content` через `"\n"`); если `full.length < config.llmMinChars` → выход; если `ev.tool` в `NEVER_TOOLS = new Set(["edit","write","apply_patch","applypatch","patch"])` или начинается с `"localsaver"` → выход.
      5. `hash = hashText(full)`; если `cache.get(hash)` уже есть или `queuedHashes.has(hash)` → выход; иначе `queue.push({ hash, sessionID: ev.sessionID, tool: ev.tool, text: full })`, `queuedHashes.add(hash)`, запустить `drain()` (не ждать!).
    - `summarize(job)` внутри `drain()`:
      1. Определить модель: `useQuality = config.qualityMode === "always" && job.tool === "read"`; `primary = useQuality ? config.qualityModel : config.model`.
      2. Если состояние модели не `ready` → `ledger.append({ type: "skip", sessionID, reason: "model_not_ready" })`, `log("skip", …)`, вернуть `null` (и если состояние `missing` — попробовать `ensureModels()` ещё раз).
      3. `ps = await ollamaPs(...)` (ошибка → skip/`llm ok:false reason:"ollama_unreachable"`); `d = decideLlmCall(ps, primary, config.respectOtherModels)`; если `!d.allow` → `ledger.append({type:"skip", sessionID, reason: d.reason})`, `log`, вернуть `null`.
      4. `prompt = pickSummaryPrompt(job.tool, job.text)`; `res = await ollamaChat(config.ollamaUrl, primary, prompt, { timeoutMs: config.llmTimeoutMs, fetchImpl })`.
      5. `v = validateSummary(res.content, job.text, job.tool, { maxSummaryChars: config.maxSummaryChars })`; если `!v.ok && primary === config.model && config.qualityMode === "auto"` и quality-модель `ready` → повторить шаги 3–4 с `qualityModel` (одна попытка).
      6. Если `v.ok` → entry `{ hash, sessionID, tool, before: job.text.length, after: v.summary.length, model: usedModel, ms, summary: v.summary }`; `ledger.append({ type: "llm", …, ok: true })`.
      7. Иначе → entry `{ hash, sessionID, tool, before, after: 0, model: usedModel, ms, failure: v.reason }`; `ledger.append({ type: "llm", …, ok: false, reason: v.reason })`.
      8. `cache.set(entry)`; `queuedHashes.delete(job.hash)`; вернуть entry. При исключении (таймаут/сеть) → `ledger.append({ type: "llm", …, ok: false, reason: "error" })`, `log("llm_error", { err })`, `queuedHashes.delete`, вернуть `null` (не кэшировать).
    - `drain()` — один воркер (`if (draining) return drainingPromise`), последовательно `while (queue.length)`, в `finally` сбросить флаг; экспортировать `runtime.idle()` = текущий `drainingPromise ?? Promise.resolve()`.
    - `handleContext(ev)`: `r = rewriteContext(ev.messages, cache, { keepRecentTurns, contextMinChars, sessionID: ev.sessionID, target: ev.model })`; для каждого `e` из `r.events`: ключ `key = ev.sessionID + ":" + e.hash`; если `!substitutedKeys.has(key)` → `substitutedKeys.add(key)` и `ledger.append({ type: "substituted", ...e })`; `log("context", { changed: r.changed })`.
    - `stats(scope, sessionID)` → `formatStats(aggregateLedger(ledger.readAll(), { sessionID: scope === "all" ? null : sessionID }), { model, qualityModel, qualityMode, modelStates: [...modelStates].map(([model, s]) => ({ model, ...s })) })`.
    - `pull(which)` — `which` ∈ `"base" | "quality" | "all"`: запускает `ensureModel` для выбранных моделей (если уже `ready` — ничего), обновляет `modelStates`, пишет ledger pull.
    - `dispose()` — очищает таймеры/очередь (для тестов).
  - `setup(ctx)`:
    - `const dataDir = join(homedir(), ".config", "opencode", "local-saver")`; `config = mergeConfig(loadConfigFile(join(dataDir, "config.json")))` (если файла нет — создать с `DEFAULTS`); `runtime = createRuntime({ config, dataDir })`; `runtime.ensureModels()` (не ждать).
    - `await ctx.tool.hook("execute.after", (ev) => runtime.handleExecuteAfter(ev))` — внутри обёрнуто try/catch.
    - `await ctx.session.hook("context", (ev) => runtime.handleContext(ev))`.
    - `await registerUi(ctx, runtime)` (Task 8).
    - `return () => runtime.dispose()`.

- [ ] **Step 1: Написать падающие тесты** `tests/wiring.test.mjs` (фейковый HTTP-сервер Ollama + временный `dataDir`)

```js
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { createRuntime, applyRulesToEvent } from "../local-saver.js";
import { readFileSync as rf } from "node:fs";

const log = rf(new URL("../fixtures/build.log", import.meta.url), "utf8");
const code = rf(new URL("../fixtures/sample_code.txt", import.meta.url), "utf8");
const SUMMARY = "src/modules/checkout/promo.ts: validatePromo проверяет промокод, expiresAt и perUserLimit; tier1..tier39 считают скидку с лимитом 30%, MAX_STACKABLE = 2.";

async function fakeOllama({ content = SUMMARY, delayMs = 0 } = {}) {
  const calls = { chat: 0, ps: 0 };
  const srv = createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    const send = (o) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (req.url === "/api/tags") return send({ models: [{ name: "qwen3.5:2b" }, { name: "qwen3.5:4b" }] });
    if (req.url === "/api/ps") { calls.ps++; return send({ models: [{ name: "qwen3.5:2b", size: 1, size_vram: 1 }] }); }
    if (req.url === "/api/chat") { calls.chat++; if (delayMs) await new Promise((r) => setTimeout(r, delayMs)); return send({ message: { content }, eval_count: 10 }); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${srv.address().port}`, calls, close: () => new Promise((r) => srv.close(r)) };
}

const cfg = (url) => ({ enabled: true, model: "qwen3.5:2b", qualityModel: "qwen3.5:4b", qualityMode: "auto",
  ollamaUrl: url, rulesMinChars: 1500, rulesMaxChars: 6000, llmMinChars: 6000, maxSummaryChars: 1400,
  contextMinChars: 3000, keepRecentTurns: 2, respectOtherModels: true, llmTimeoutMs: 5000, autoPull: true, autoPullQuality: false });

test("execute.after compresses shell log synchronously and writes rules ledger", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ls-"));
  const s = await fakeOllama();
  const rt = createRuntime({ config: cfg(s.url), dataDir: dir });
  try {
    const ev = { tool: "shell", status: "completed", sessionID: "s1", result: { content: [{ type: "text", text: log }] } };
    await rt.handleExecuteAfter(ev);
    assert.ok(ev.result.content[0].text.length < log.length / 5);
    const evs = rt.ledger.readAll();
    assert.equal(evs.length, 1); assert.equal(evs[0].type, "rules"); assert.equal(evs[0].before, log.length);
    assert.equal(existsSync(join(dir, "config.json")), true);
  } finally { rt.dispose(); await s.close(); }
});

test("read result is summarized in background, then substituted in context; ledger counts unique once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ls-"));
  const s = await fakeOllama();
  const rt = createRuntime({ config: cfg(s.url), dataDir: dir });
  rt.modelStates.set("qwen3.5:2b", { state: "ready" });
  try {
    const ev = { tool: "read", status: "completed", sessionID: "s1", result: { content: [{ type: "text", text: code }] } };
    await rt.handleExecuteAfter(ev);
    assert.equal(ev.result.content[0].text, code); // fresh result untouched
    await rt.idle();
    assert.equal(s.calls.chat, 1);
    const ctxEv = () => ({ sessionID: "s1", model: { providerID: "console-deepseek", id: "deepseek-flash" }, messages: [
      { role: "user", content: [{ type: "text", text: "go" }] },
      { role: "tool", content: [{ type: "tool-result", id: "c1", name: "read", isFailure: false, result: code }] },
      { role: "assistant", content: [{ type: "text", text: "a" }] },
      { role: "assistant", content: [{ type: "text", text: "b" }] },
    ] });
    const m1 = ctxEv(); await rt.handleContext(m1);
    assert.match(m1.messages[1].content[0].result, /^src\/modules\/checkout\/promo\.ts: validatePromo/);
    assert.match(m1.messages[1].content[0].result, /\[local-saver: сжато локальной моделью qwen3\.5:2b; оригинал \d+ симв\. → \d+ симв\.\]$/);
    const m2 = ctxEv(); await rt.handleContext(m2); // same session+hash: no new ledger entry
    assert.equal(rt.ledger.readAll().filter((e) => e.type === "substituted").length, 1);
    // local target untouched
    const m3 = ctxEv(); m3.model = { providerID: "ollama", id: "gpt-oss:20b" }; await rt.handleContext(m3);
    assert.equal(m3.messages[1].content[0].result, code);
    const stats = rt.stats("session", "s1");
    assert.match(stats, /Подмены в истории: 1/);
  } finally { rt.dispose(); await s.close(); }
});

test("foreign loaded model -> skip; ollama down -> no crash, original kept", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ls-"));
  const s = await fakeOllama();
  const rt = createRuntime({ config: cfg(s.url), dataDir: dir });
  rt.modelStates.set("qwen3.5:2b", { state: "ready" });
  try {
    // make ps report a foreign model
    const srv2 = createServer(async (req, res) => {
      for await (const _ of req);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(req.url === "/api/ps" ? { models: [{ name: "gpt-oss:20b", size: 1 }] } : { models: [] }));
    });
    await new Promise((r) => srv2.listen(0, "127.0.0.1", r));
    rt.config.ollamaUrl = `http://127.0.0.1:${srv2.address().port}`;
    const ev = { tool: "read", status: "completed", sessionID: "s1", result: { content: [{ type: "text", text: code }] } };
    await rt.handleExecuteAfter(ev); await rt.idle();
    assert.equal(rt.cache.size, 0);
    assert.ok(rt.ledger.readAll().some((e) => e.type === "skip" && e.reason === "foreign_model"));
    await new Promise((r) => srv2.close(r));
    rt.config.ollamaUrl = "http://127.0.0.1:1";
    await rt.handleExecuteAfter({ ...ev, sessionID: "s2" }); await rt.idle(); // no throw
  } finally { rt.dispose(); await s.close(); }
});

test("invalid summary from 2b falls back to 4b; failure cached as raw, not substituted", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ls-"));
  const seenModels = [];
  const srv = createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    const send = (o) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (req.url === "/api/ps") return send({ models: [] });
    if (req.url === "/api/chat") { seenModels.push(body.model); return send({ message: { content: body.model === "qwen3.5:2b" ? "коротко" : SUMMARY } }); }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  const rt = createRuntime({ config: cfg(url), dataDir: dir });
  rt.modelStates.set("qwen3.5:2b", { state: "ready" }); rt.modelStates.set("qwen3.5:4b", { state: "ready" });
  try {
    await rt.handleExecuteAfter({ tool: "read", status: "completed", sessionID: "s1", result: { content: [{ type: "text", text: code }] } });
    await rt.idle();
    assert.deepEqual(seenModels, ["qwen3.5:2b", "qwen3.5:4b"]);
    const all = rt.ledger.readAll();
    assert.equal(all.filter((e) => e.type === "llm" && e.ok).length, 1);
  } finally { rt.dispose(); await new Promise((r) => srv.close(r)); }
});
```

- [ ] **Step 2: Запустить — убедиться, что падают**

Run: `node --test tests/wiring.test.mjs` → Expected: FAIL (`createRuntime is not a function`).

- [ ] **Step 3: Реализовать `createRuntime` и `setup(ctx)` в `local-saver.js`** по интерфейсу. Тонкости:
  - `loadConfigFile(path)`: если файла нет — `writeFileSync(path, JSON.stringify(DEFAULTS, null, 2))`, вернуть `{}`; если JSON битый — `log("config_error")`, вернуть `{}`.
  - `ensureModels()` не должно бросать unhandled rejection: цепочка `.catch((e) => log("ensure_error", { err: String(e) }))`; `ensureModel` сам возвращает `{state:"error"}`.
  - При `handleExecuteAfter` для `shell` после правил: `full` считается по уже сжатому тексту (LLM получит сжатый вариант, если он всё ещё ≥ `llmMinChars`).
  - Ошибка внутри `drain` не должна ронять воркер: каждая задача в `try/catch/finally` (сброс `queuedHashes` и `draining`).
  - `dispose()`: очистить `queue`, `queuedHashes`, таймеры (если есть); после dispose `drain` завершается.

- [ ] **Step 4: Запустить тесты**

Run: `npm test` → Expected: PASS (все). Then run `node --check local-saver.js` → syntax OK.

- [ ] **Step 5: Commit**

```powershell
git add local-saver.js tests/wiring.test.mjs
git commit -m "feat: plugin runtime, hooks wiring and background summarizer"
```

---

### Task 8: Команда `/localsaver`, инструмент `localsaver.stats`, `install.ps1`, README

**Files:**
- Modify: `local-saver.js`, `README.md`
- Create: `scripts/install.ps1`, `tests/ui.test.mjs`

**Interfaces:**
- Consumes: `runtime.stats(scope, sessionID)`, `runtime.pull(which)`, `runtime.modelStatus()` (добавить: `modelStates` → массив `{model, state, percent, error}`).
- Produces:
  - `parseCommand(text) -> { action: "stats", scope: "session" | "all" } | { action: "pull", which: "base" | "quality" | "all" } | { action: "help" }`:
    - пусто / `"session"` → stats session; `"all"` → stats all; `"pull"` → pull base; `"pull base" | "pull quality" | "pull all"` → pull which; `"help"` или неизвестное → help.
  - `formatHelp() -> string` — строки: `/localsaver [session|all]`, `/localsaver pull [base|quality|all]`, `/localsaver help`.
  - `registerUi(ctx, runtime, { log = () => {} } = {}) -> Promise<void>` (async):
    - `ctx.tool.transform((editor) => editor.add({ name: "stats", description: "Show local-saver statistics: chars and estimated tokens saved by compression (scope: session or all).", input: { type: "object", properties: { scope: { type: "string", enum: ["session", "all"] } } }, options: { namespace: "localsaver", codemode: false }, execute: async (input, tctx) => ({ content: runtime.stats(input?.scope === "all" ? "all" : "session", tctx?.sessionID ?? null) }) }))`.
    - `ctx.command.transform(({ add }) => add({ name: "localsaver", description: "LocalSaver: statistics and model downloads", execute: async (arg) => { const cmd = parseCommand(arg?.prompt?.text ?? ""); let text; if (cmd.action === "stats") text = runtime.stats(cmd.scope, arg?.sessionID ?? null); else if (cmd.action === "pull") { text = `Запускаю загрузку: ${cmd.which}…`; await ctx.session.synthetic({ sessionID: arg.sessionID, text, description: "LocalSaver" }); const res = await runtime.pull(cmd.which); text = "LocalSaver pull: " + res.map((r) => `${r.model} — ${r.state}${r.error ? " (" + r.error + ")" : ""}`).join("; "); } else text = formatHelp(); await ctx.session.synthetic({ sessionID: arg?.sessionID, text, description: "LocalSaver stats" }); } }))`.
    - Всё в try/catch; при ошибке `synthetic` — `log("ui_error", ...)`.
  - `scripts/install.ps1`: `Copy-Item "$PSScriptRoot\..\local-saver.js" "$env:USERPROFILE\.config\opencode\plugins\local-saver.js" -Force`; вывести `Installed to …`; `-WhatIf` не нужен.
  - README: установка (`scripts\install.ps1`), конфиг (таблица полей), команды, требования (OpenCode 2.6+, Ollama, `qwen3.5:2b`), «статус: личный проект, публикация в npm позже».

- [ ] **Step 1: Написать падающие тесты** `tests/ui.test.mjs`

```js
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCommand, formatHelp, registerUi, createRuntime } from "../local-saver.js";

test("parseCommand maps text to actions", () => {
  assert.deepEqual(parseCommand(""), { action: "stats", scope: "session" });
  assert.deepEqual(parseCommand(" all "), { action: "stats", scope: "all" });
  assert.deepEqual(parseCommand("pull"), { action: "pull", which: "base" });
  assert.deepEqual(parseCommand("pull quality"), { action: "pull", which: "quality" });
  assert.deepEqual(parseCommand("pull all"), { action: "pull", which: "all" });
  assert.deepEqual(parseCommand("wat"), { action: "help" });
  assert.match(formatHelp(), /\/localsaver \[session\|all\]/);
});

test("registerUi adds namespaced tool and slash command; tool returns stats text", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ls-"));
  const rt = createRuntime({ config: { enabled: true, model: "qwen3.5:2b", ollamaUrl: "http://127.0.0.1:1", autoPull: false }, dataDir: dir });
  const tools = []; const cmds = []; const synthetic = [];
  const ctx = {
    tool: { transform: async (cb) => cb({ add: (t) => tools.push(t) }) },
    command: { transform: async (cb) => cb({ add: (c) => cmds.push(c) }) },
    session: { synthetic: async (m) => synthetic.push(m) },
  };
  await registerUi(ctx, rt);
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, "stats");
  assert.equal(tools[0].options.namespace, "localsaver");
  assert.equal(tools[0].options.codemode, false);
  assert.ok(tools[0].input && tools[0].input.type === "object");
  const out = await tools[0].execute({ scope: "session" }, { sessionID: "s1" });
  assert.match(out.content, /Правила/);
  assert.equal(cmds[0].name, "localsaver");
  await cmds[0].execute({ sessionID: "s1", prompt: { text: "" } });
  assert.equal(synthetic.length, 1);
  assert.match(synthetic[0].text, /Правила/);
  assert.equal(synthetic[0].sessionID, "s1");
  await cmds[0].execute({ sessionID: "s1", prompt: { text: "help" } });
  assert.match(synthetic[1].text, /\/localsaver pull/);
  rt.dispose();
});
```

- [ ] **Step 2: Запустить — убедиться, что падают**

Run: `node --test tests/ui.test.mjs` → Expected: FAIL.

- [ ] **Step 3: Реализовать `parseCommand`, `formatHelp`, `registerUi`, `runtime.modelStatus()`, `scripts/install.ps1`, обновить README** по интерфейсу. `runtime.pull(which)` должен возвращать массив `{ model, state, error? }` по каждой запрошенной модели (для `"all"` — обе), пропуская уже `ready` (тогда `{ model, state: "ready" }`).

- [ ] **Step 4: Запустить тесты**

Run: `npm test` → Expected: PASS (все). Проверить `powershell -ExecutionPolicy Bypass -File scripts\install.ps1` копирует файл в `%USERPROFILE%\.config\opencode\plugins\local-saver.js` (только после того, как все тесты зелёные).

- [ ] **Step 5: Commit**

```powershell
git add local-saver.js scripts/install.ps1 tests/ui.test.mjs README.md
git commit -m "feat: /localsaver command, stats tool and install script"
```

---

### Task 9: Интеграционная проверка в живом OpenCode

**Files:**
- Create: `docs/2026-12-17-v1-verification.md`; при необходимости Modify: `local-saver.js` (адаптер `get/setToolResultText` под реальную форму `result`)

**Interfaces:**
- Consumes: всё предыдущее; CLI `%USERPROFILE%\AppData\Local\Programs\ai.opencode.desktop\resources\opencode-cli.exe`; реальная Ollama с `qwen3.5:2b` и `qwen3.5:4b`.
- Produces: отчёт о проверке с фактами (лог, цифры), исправления адаптера при расхождении формы.

Шаги проверки (каждый — с реальным прогоном `opencode-cli.exe run --auto -m console-deepseek/deepseek-flash --title "ls verify N" <prompt>` и чтением `~/.config/opencode/local-saver/{local-saver.log,ledger.jsonl}`):

- [ ] **Step 1: Установить плагин и проверить загрузку.** `scripts\install.ps1`; `opencode-cli.exe plugin list` → в списке `local-saver` с путём `…\.config\opencode\plugins\local-saver.js`. Запустить пустую сессию → в логе плагина есть `setup`, в `local-saver/config.json` появились дефолты.

- [ ] **Step 2: Сжатие `shell` (критерий 1).** Сессия с командой, печатающей `fixtures/build.log` (через `Get-Content` в temp-папке); в промпте попросить модель назвать: число пройденных тестов, путь `promo.ts` со строкой, слово `vendor-charts`, наличие маркера `однотипных строк пропущено`. Записать в отчёт: ответ модели, `before/after` из ledger, задержку хука (добавить в лог плагина `hook_ms` для `execute.after`/`context`; если ещё нет — добавить в Task 7/9 и покрыть тестом не нужно, это лог).

- [ ] **Step 3: История и подмена (критерий 2, Review Focus 1).** Сессия: попросить модель прочитать `fixtures/sample_code.txt` (или файл ~12 КБ), затем сделать 4–5 коротких ходов (например, попросить вызвать `spellcheck`/`shell` с `echo` и ответить). В логе `context` зафиксировать форму `messages[i].content[j].result` (добавить однократный дамп структуры первого tool-result в лог при первом вызове `context`). Проверить: на 5-м ходу старый tool-result заменён на выжимку (`[local-saver: сжато…]`), `ledger` содержит `llm ok` и `substituted`, `stats` показывает экономию; если форма `result` не совпала с ожидаемой — поправить `getToolResultText`/`setToolResultText`, добавить тест на реальную форму, перезапустить.

- [ ] **Step 4: Отказоустойчивость (критерий 3).** Остановить Ollama (или указать в `config.json` `ollamaUrl: "http://127.0.0.1:1"` на время прогона) → сессия с большим `shell`/`read` завершается, ответ корректен (правила работают), в логе `ollama`-ошибка, исключений в ответе нет. Вернуть `ollamaUrl`.

- [ ] **Step 5: Quality mode и автозагрузка (критерии 5, 7).** Временно `qualityMode: "always"` → `read`-задача уходит в `qwen3.5:4b` (в ledger `model: "qwen3.5:4b"`). Автозагрузка: временно `model: "qwen3.5:0.8b"` (1,2 ГБ) и `autoPull: true`, запустить сессию с большим `read` → в логе `pull`/прогресс, затем `llm ok` с `qwen3.5:0.8b`; вернуть `qwen3.5:2b`. (Если не хочется качать 0.8b — допустимо проверить на временно переименованной модели, но предпочтительно реальный pull.)

- [ ] **Step 6: Чужая модель и `/localsaver` (критерии 4, 6).** Загрузить `gpt-oss:20b` (`ollama run gpt-oss:20b "hi"` и оставить в памяти) → сессия с большим `read` → в ledger `skip foreign_model`, `ollama ps` по-прежнему показывает `gpt-oss:20b` только что загруженной. Затем сессия с командой `/localsaver` (если CLI её поддерживает; иначе — `localsaver` tool через промпт) → вывести stats, сверить с ledger; перезапустить CLI и выполнить `/localsaver all` → цифры сохранились.

- [ ] **Step 7: Записать отчёт и коммит.** `docs/2026-12-17-v1-verification.md`: по каждому критерию из спеки §10 — pass/fail + цифры/цитаты; перечислить найденные расхождения и что исправлено. `git add … && git commit -m "test: live OpenCode integration verification"`.

---

## Self-Review (выполнено автором плана)

- **Покрытие спеки:** цели §2 → Task 2 (правила), 5–7 (LLM+кэш), 6–7 (подмена), 4/8 (stats), 5/7/9 (автозагрузка), 1/8 (npm-упаковка); §5.1–5.9 → Task 2–8; §8 тесты → в каждом задании; §10 критерии 1–8 → Task 7–9 (критерий 8 — Task 1 Step 5).
- **Согласованность имён:** `applyRulesToEvent`, `compressShell`, `validateSummary`, `extractAnchors`, `pickSummaryPrompt`, `CacheStore`, `Ledger`, `aggregateLedger`, `formatStats`, `ollamaTags`, `ollamaPs`, `decideLlmCall`, `ensureModel`, `ollamaChat`, `rewriteContext`, `getToolResultText`, `setToolResultText`, `createRuntime`, `registerUi`, `parseCommand`, `formatHelp` — везде одинаковы.
- **Review Focus:** 1 → Task 6 + Task 9 Step 3; 2 → Task 5 Step 1; 3 → Task 2 Step 2 (`applyRulesToEvent`); 4 → Task 4 Step 1; 5 → Task 5 Step 1 + Task 7 `summarize` (пустой content/ошибка → fail, не кэшируется как summary).
- **Объём:** план описывает контракты и тесты; тела функций остаются исполнителю.
