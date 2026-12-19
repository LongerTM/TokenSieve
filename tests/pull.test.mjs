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

test("ollamaChat timeout also covers a slow response body", async () => {
  const s = await fake({
    "/api/chat": (req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.write('{"message":');
      setTimeout(() => { if (!res.writableEnded && !res.destroyed) res.end('{"content":"late"}}'); }, 300);
    },
  });
  try {
    await assert.rejects(() => ollamaChat(s.url, "qwen3.5:2b", "hello", { timeoutMs: 50 }), /timeout/i);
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
