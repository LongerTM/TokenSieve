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
  const crlf = log.replace(/\r?\n/g, "\r\n");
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

// add a new test for long error log

test("maxChars enforcement and error inclusion", () => {
  const longError = Array.from({ length: 200 }, (_, i) => `Error: something failed at step ${i} with lots of padding text...`).join("\n");
  const noise = Array.from({ length: 200 }, (_, i) => `progress step ${i} ok`).join("\n");
  const logLong = longError + "\n" + noise;
  const r = compressShell(logLong, { minChars: 1500, maxChars: 6000 });
  assert.ok(r.text.length <= 6000, `len=${r.text.length}`);
  assert.ok(r.text.includes("Error: something failed at step 0"), "error line missing");
});
