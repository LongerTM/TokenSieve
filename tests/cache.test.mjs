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
  assert.equal(a.rulesCount, 1);
  assert.equal(a.rulesBefore - a.rulesAfter, 3200);
  assert.equal(a.llmOk, 1); assert.equal(a.llmFail, 1); assert.equal(a.llmMsSum, 129000);
  assert.equal(a.llmMsCount, 2);
  assert.equal(a.subCount, 2); assert.equal(a.subBefore - a.subAfter, 22850);
  assert.equal(a.skipCounts.foreign_model, 1);
  assert.equal(a.pullOk, 0); assert.equal(a.pullFail, 0);
  const txt = formatStats(a, { model: "qwen3.5:2b", qualityModel: "qwen3.5:4b", qualityMode: "auto",
    modelStates: [{ model: "qwen3.5:2b", state: "ready" }] });
  assert.match(txt, /Правила/); assert.match(txt, /≈/); assert.match(txt, /qwen3\.5:2b/);
  assert.match(txt, /Подмены в истории: 2/);
  assert.match(txt, /LLM-выжимки: ok 1 \/ fail 1/);
  assert.match(txt, /средняя задержка 64500 мс/);
  assert.match(txt, /сэкономлено 18800 симв\./);
  assert.match(txt, /≈ 4700 токенов/);
  assert.match(txt, /Пропуски: чужая модель 1, модель не готова 0/);
  assert.match(txt, /Модель: qwen3\.5:2b \(ready\)/);
  assert.ok(txt.includes("≈ 1200 токенов"));
  assert.ok(txt.includes("≈ 6788 токенов"));
  const missing = formatStats(a, { model: "qwen3.5:2b", modelStates: [{ model: "qwen3.5:2b", state: "missing" }] });
  assert.match(missing, /ollama pull qwen3\.5:2b/);
  assert.match(missing, /Установите модель: ollama pull qwen3\.5:2b/);
  assert.match(missing, /Модель: qwen3\.5:2b \(missing\)/);
  const pulling = formatStats(a, { model: "qwen3.5:2b", modelStates: [{ model: "qwen3.5:2b", state: "pulling", percent: 42 }] });
  assert.match(pulling, /Загрузка модели: qwen3\.5:2b 42 %/);
  assert.match(pulling, /Модель: qwen3\.5:2b \(pulling 42 %\)/);
  const p = aggregateLedger([
    { type: "pull", model: "qwen3.5:2b", ok: true, ms: 10 },
    { type: "pull", model: "qwen3.5:2b", ok: false, ms: 5, error: "boom" },
  ]);
  assert.equal(p.pullOk, 1); assert.equal(p.pullFail, 1);
});
