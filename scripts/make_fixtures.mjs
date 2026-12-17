import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

function repeat(str, n) {
  return Array.from({ length: n }, () => str).join("\n");
}

function generateLog() {
  const parts = [];
  // 260 lines of `[vite] transforming …`
  parts.push(repeat("[vite] transforming …", 260));
  // 1 warning `vendor-charts`
  parts.push("warning: vendor-charts");
  // 180 PASS lines
  const passLines = repeat("PASS src/modules/auth/__tests__/unit_10.test.ts", 180);
  parts.push(passLines);
  // 5 FAIL lines with stack traces
  const failLines = [
    "FAIL promo.ts:142:18",
    "  Error: Cannot read properties of undefined",
    "    at functionX (promo.ts:142:18)",
    "FAIL service.ts:87:11",
    "  TypeError: undefined is not a function",
    "    at functionY (service.ts:87:11)",
    "FAIL session.ts:142:18",
    "  AssertionError: expected 200 to be 422",
    "    at testCase (session.ts:142:18)",
    "FAIL session.ts:201:5",
    "  Error: Something bad happened",
    "    at main (session.ts:201:5)"
  ];
  parts.push(failLines.join("\n"));
  // 240 PASS lines after failures
  const passAfter = repeat("PASS src/modules/auth/__tests__/unit_10.test.ts", 240);
  parts.push(passAfter);
  // Summary lines
  parts.push("Test Suites: 1 failed, 418 passed, 419 total");
  parts.push("Tests: 1 failed, 1247 passed, 1248 total");
  parts.push("Time: 38.41 s");
  parts.push("error Command failed with exit code 1.");
  // Additional noise lines for collapsing
  const noise = repeat("progress step ok", 200);
  parts.push(noise);
  // Final output
  return parts.join("\n");
}

const log = generateLog();
const outDir = join(fileURLToPath(new URL("../fixtures/", import.meta.url)) );
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "build.log"), log, "utf8");

// generate sample_code.txt (~10-13 KB)
const sampleParts = [];
sampleParts.push(`// src/modules/checkout/promo.ts
const MAX_STACKABLE = 2;

export function validatePromo(code, userId, now) {
  // Look up the promo record and reject unknown, expired or exhausted codes.
  const promo = promos[code];
  if (!promo) return { valid: false, reason: "unknown_code" };
  const expiresAt = promo.expiresAt;
  if (expiresAt <= now) return { valid: false, reason: "expired" };
  const perUserLimit = promo.perUserLimit;
  const used = countUsage(code, userId);
  if (used >= perUserLimit) return { valid: false, reason: "limit_reached" };
  const discountPercent = Math.min(promo.discountPercent, 30);
  const left = perUserLimit - used;
  return {
    valid: true,
    discountPercent,
    left,
    expiresAt,
    stackable: left > 1 ? Math.min(left, MAX_STACKABLE) : 0,
  };
}

`);
for (let i = 1; i <= 39; i++) {
  sampleParts.push(`function tier${i}(base, promo) {
  // Tier ${i}: capped discount with a conservative floor.
  const pct = Math.min(promo.discountPercent, 30);
  if (!promo || base <= 0 || pct <= 0) return base;
  const floor = base - Math.round(base * pct / ${i + 1});
  return Math.max(floor, base * (1 - pct / 100));
}

`);
}
const sampleCode = sampleParts.join("");
writeFileSync(join(outDir, "sample_code.txt"), sampleCode, "utf8");

console.log(`build.log written (${log.length} bytes)`);
console.log(`sample_code.txt written (${sampleCode.length} chars)`);
