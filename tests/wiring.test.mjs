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

test("missing model state is recovered via ensureModels before skip", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ls-"));
  const s = await fakeOllama();
  const rt = createRuntime({ config: cfg(s.url), dataDir: dir });
  try {
    await rt.handleExecuteAfter({ tool: "read", status: "completed", sessionID: "s1", result: { content: [{ type: "text", text: code }] } });
    await rt.idle();
    assert.equal(rt.modelStates.get("qwen3.5:2b").state, "ready");
    assert.ok(rt.ledger.readAll().some((e) => e.type === "llm" && e.ok === true));
    assert.equal(rt.cache.size, 1);
  } finally { rt.dispose(); await s.close(); }
});

test("concurrent ensureModels pulls a missing model only once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ls-"));
  let pullCount = 0;
  const srv = createServer(async (req, res) => {
    for await (const _ of req);
    if (req.url === "/api/tags") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ models: [] })); return; }
    if (req.url === "/api/pull") {
      pullCount++;
      res.writeHead(200, { "content-type": "application/x-ndjson" });
      setTimeout(() => res.write('{"status":"pulling","completed":0,"total":10}\n'), 10);
      setTimeout(() => res.end('{"status":"success"}\n'), 60);
      return;
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  const rt = createRuntime({ config: cfg(url), dataDir: dir });
  try {
    await Promise.all([rt.ensureModels(), rt.ensureModels()]);
    assert.equal(pullCount, 1);
    assert.equal(rt.modelStates.get("qwen3.5:2b").state, "ready");
    assert.equal(rt.ledger.readAll().filter((e) => e.type === "pull").length, 1);
  } finally { rt.dispose(); await new Promise((r) => srv.close(r)); }
});
