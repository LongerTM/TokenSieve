import { createHash } from "node:crypto";

export const DEFAULTS = Object.freeze({
  enabled: true,
  model: "qwen3.5:2b",
  qualityModel: "qwen3.5:4b",
  qualityMode: "auto",
  ollamaUrl: "http://127.0.0.1:11434",
  rulesMinChars: 1500,
  rulesMaxChars: 6000,
  llmMinChars: 6000,
  maxSummaryChars: 1400,
  contextMinChars: 3000,
  keepRecentTurns: 3,
  respectOtherModels: true,
  llmTimeoutMs: 120000,
  autoPull: true,
  autoPullQuality: false,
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
