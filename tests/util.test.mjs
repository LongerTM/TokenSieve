import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS, mergeConfig, estimateTokens, hashText, loadConfigFile } from "../local-saver.js";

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

test("loadConfigFile tolerates UTF-8 BOM and corrupt JSON", () => {
  const dir = mkdtempSync(join(tmpdir(), "ls-"));
  const f = join(dir, "config.json");
  writeFileSync(f, "\uFEFF" + JSON.stringify({ model: "qwen3.5:4b" }), "utf8");
  assert.equal(loadConfigFile(f).model, "qwen3.5:4b");
  const bad = join(dir, "bad.json");
  writeFileSync(bad, "{not json", "utf8");
  assert.deepEqual(loadConfigFile(bad), {});
});
