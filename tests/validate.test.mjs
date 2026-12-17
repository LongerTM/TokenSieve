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
  assert.equal(validateSummary("a".repeat(1000), "b".repeat(2500), "read").reason, "too_long_ratio");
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
