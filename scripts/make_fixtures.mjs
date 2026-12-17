import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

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
const outDir = join("%USERPROFILE%/Documents/local-saver/fixtures");
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, "build.log"), log, "utf8");
console.log(`build.log written (${log.length} bytes)`);
