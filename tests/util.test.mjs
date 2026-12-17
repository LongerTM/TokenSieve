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
