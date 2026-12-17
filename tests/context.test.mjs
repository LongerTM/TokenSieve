import test from "node:test";
import assert from "node:assert/strict";
import { rewriteContext, getToolResultText, setToolResultText, hashText } from "../local-saver.js";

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
  const cache = fakeCache(new Map([[hashText(big), entry]]));
  const r = rewriteContext(m, cache, { keepRecentTurns: 2, contextMinChars: 3000, sessionID: "s1" });
  assert.equal(r.changed, 1);
  assert.equal(r.events[0].before, 5000);
  const newText = m[2].content[0].result;
  assert.match(newText, /^SUMMARY\n\n\[local-saver: сжато локальной моделью qwen3\.5:2b; оригинал 5000 симв\. → 7 симв\.\]$/m);
  assert.equal(m[0].content[0].text, "do it");
  assert.equal(m[4].content[0].text, "one");
  // idempotent on second pass: result no longer matches cache hash and is below threshold  
  assert.equal(rewriteContext(m, cache, { keepRecentTurns: 2, contextMinChars: 3000 }).changed, 0);
});

test("does nothing for local ollama target, too few turns, small text or failed entries", () => {
  const m = msgs();
  assert.equal(rewriteContext(m, fakeCache(new Map([[hashText(big), entry]])), { keepRecentTurns: 2, target: { providerID: "ollama", id: "gpt-oss:20b" } }).changed, 0); // local ollama target
  const m2 = msgs().slice(0, 4);
  assert.equal(rewriteContext(m2, fakeCache(new Map([[hashText(big), entry]])), { keepRecentTurns: 3, contextMinChars: 1000 }).changed, 0);
  const m3 = msgs(); m3[2].content[0].result = "small";
  assert.equal(rewriteContext(m3, fakeCache(new Map([[hashText(big), entry]])), { keepRecentTurns: 2, contextMinChars: 3000 }).changed, 0);
  const m4 = msgs();
  assert.equal(rewriteContext(m4, fakeCache(new Map([[hashText(big), { ...entry, failure: "too_long_ratio", summary: undefined }]])), { keepRecentTurns: 2, contextMinChars: 3000 }).changed, 0);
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
