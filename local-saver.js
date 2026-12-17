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

const FILE_EXT = "ts|tsx|js|jsx|mjs|cjs|py|json|md|css|html|go|rs|java|cs|sql|yml|yaml|toml";
const PATH_RE = new RegExp(`[\\w./\\\\-]+\\.(?:${FILE_EXT})\\b`, "g");
const FILE_LINE_RE = new RegExp(`([\\w./\\\\-]+\\.(?:${FILE_EXT})):(\\d+)(?::\\d+)?`, "g");
const IDENT_RE = /\b[A-Za-z_][A-Za-z0-9_]{5,}\b/g;

const JS_KEYWORDS = new Set([
  "export", "function", "return", "const", "class", "import", "from", "default",
  "async", "await", "typeof", "switch", "case", "break", "continue", "while",
  "else", "throw", "catch", "finally", "instanceof",
]);

export function extractAnchors(originalText, tool) {
  if (!originalText) return [];
  const anchors = [];
  const max = 20;
  const add = (v) => {
    if (anchors.length >= max) return;
    if (!anchors.includes(v)) anchors.push(v);
  };
  if (tool === "read") {
    for (const m of originalText.matchAll(PATH_RE)) add(m[0]);
    for (const m of originalText.matchAll(FILE_LINE_RE)) add(`${m[1]}:${m[2]}`);
    for (const m of originalText.matchAll(IDENT_RE)) {
      const id = m[0];
      if (JS_KEYWORDS.has(id)) continue;
      // Real code names: camelCase, PascalCase or snake_case/CONSTANT.
      if (!/[A-Z]/.test(id.slice(1)) && !id.includes("_")) continue;
      add(id);
    }
  } else if (tool === "shell") {
    const errorRe = /error|fail|exception|assert/i;
    const lines = originalText.split(/\r?\n/);
    const matched = [];
    for (const line of lines) {
      if (!errorRe.test(line)) continue;
      matched.push(line);
      if (matched.length >= 10) break;
    }
    // Paths and file:line first — the most reliable anchors.
    for (const line of matched) {
      for (const m of line.matchAll(PATH_RE)) add(m[0]);
    }
    for (const line of matched) {
      for (const m of line.matchAll(FILE_LINE_RE)) add(`${m[1]}:${m[2]}`);
    }
    for (const line of matched) {
      for (const m of line.matchAll(IDENT_RE)) add(m[0]);
    }
    for (const line of matched) {
      for (const m of line.matchAll(/\b\d+\b/g)) add(m[0]);
    }
  }
  return anchors;
}

export function validateSummary(summary, originalText, tool, { maxSummaryChars = 1400 } = {}) {
  const s = String(summary ?? "").trim();
  if (s.length < 20) return { ok: false, summary: s, reason: "too_short" };
  let trimmed = s;
  if (trimmed.length > maxSummaryChars) {
    const max = maxSummaryChars;
    const sub = trimmed.slice(0, max);
    const boundaries = ["\n", ". ", "! ", "? ", "; "];
    let idx = -1;
    for (const b of boundaries) {
      const i = sub.lastIndexOf(b);
      if (i > idx) idx = i;
    }
    if (idx >= 0 && idx >= max * 0.5) {
      trimmed = sub.slice(0, idx);
    } else {
      trimmed = sub;
    }
    trimmed = trimmed.trim();
  }
  if (trimmed.length > 0.35 * originalText.length) return { ok: false, summary: trimmed, reason: "too_long_ratio" };
  const anchors = extractAnchors(originalText, tool);
  if (anchors.length >= 3) {
    const lower = trimmed.toLowerCase();
    let found = 0;
    for (const a of anchors) if (lower.includes(a.toLowerCase())) found++;
    if (found / anchors.length < 0.5) return { ok: false, summary: trimmed, reason: "anchors" };
  }
  return { ok: true, summary: trimmed };
}

export function pickSummaryPrompt(tool, text) {
  let instruction;
  if (tool === "read") {
    instruction = "Сожми фрагмент кода в техническое описание для разработчика. Сохрани пути файлов, имена функций/классов/экспортов, сигнатуры, константы и ключевые ветки логики. Не пересказывай однотипные повторы по отдельности. Ответь только описанием.";
  } else if (tool === "shell") {
    instruction = "Сожми вывод команды в сводку. Сохрани все ошибки дословно, пути с номерами строк, названия упавших тестов/шагов, итоговые счётчики и предупреждения. Убери повторяющийся шум. Ответь только сводкой.";
  } else {
    instruction = "Сожми текст в краткое резюме на языке исходника. Сохрани факты, числа, имена, даты, ссылки и выводы. Ответь только резюме.";
  }
  return `${instruction}\n\n---\n${text}`;
}

const NOISE_MIN_COUNT = 10;

const SHELL_SIGNAL_RE = /error|fail|failed|failure|exception|traceback|assert|fatal|panic|warning|warn|^\s*at\s|File\s+".+",\s*line\s+\d+|:\d+(?::\d+)?|^\s*(Tests?|Test Suites?|Time|Duration|Total|Passed|Failed|Snapshots?)\s*:|exit code|ELIFECYCLE/i;

export function compressShell(text, { minChars = 1500, maxChars = 6000 } = {}) {
  const before = text ? text.length : 0;
  if (!text || before <= minChars) {
    return { text, changed: false, before, after: before, droppedLines: 0, totalLines: 0 };
  }
  const lines = text.split(/\r?\n/);
  const totalLines = lines.length;
  const counts = new Map();
  const normalize = (s) => {
    let ns = s.trim();
    ns = ns.replace(/\d+/g, "#");
    ns = ns.replace(/0x[0-9a-fA-F]+/g, "#");
    ns = ns.replace(/\s+/g, " ");
    return ns;
  };
  for (const line of lines) {
    const sig = normalize(line);
    counts.set(sig, (counts.get(sig) || 0) + 1);
  }
  const isNoise = lines.map((line) => counts.get(normalize(line)) >= NOISE_MIN_COUNT);
  const isSignal = lines.map((line) => SHELL_SIGNAL_RE.test(line));
  const signalIndices = new Set();
  for (let i = 0; i < lines.length; i++) {
    if (isSignal[i]) signalIndices.add(i);
  }
  if (signalIndices.size === 0) {
    return { text, changed: false, before, after: before, droppedLines: 0, totalLines };
  }
  const resultLines = [];
  let i = 0;
  for (; i < Math.min(2, lines.length); i++) resultLines.push(lines[i]);
  while (i < totalLines) {
    if (i >= totalLines - 3) {
      resultLines.push(lines[i]);
      i++;
      continue;
    }
    if (isNoise[i]) {
      let count = 0;
      while (i < totalLines && isNoise[i]) {
        count++;
        i++;
      }
      resultLines.push(`[... ${count} однотипных строк пропущено ...]`);
      continue;
    }
    if (isSignal[i]) {
      resultLines.push(lines[i]);
      i++;
      continue;
    }
    const prevSignal = i > 0 && isSignal[i - 1];
    const nextSignal = i + 1 < totalLines && isSignal[i + 1];
    if (prevSignal || nextSignal) {
      resultLines.push(lines[i]);
    }
    i++;
  }
  let newTextRes = resultLines.join("\n");
  if (newTextRes.length > maxChars) {
    const signalLines = resultLines.filter(l => SHELL_SIGNAL_RE.test(l));
    let signalText = signalLines.join("\n");
    if (signalText.length > maxChars) {
      signalText = signalText.slice(0, maxChars);
    }
    // Build final text within maxChars budget including marker and separators
    const marker = `[local-saver: показано ${signalLines.length} из ${resultLines.length} строк]`;
    const bodyBudget = Math.max(0, maxChars - marker.length - 2);
    const signalBudget = bodyBudget;
    const finalSignalText = signalText.slice(0, Math.max(0, signalBudget));
    const middleBudget = Math.max(0, bodyBudget - finalSignalText.length);
    const prefixLines = resultLines.slice(0, 2);
    const suffixLines = resultLines.slice(-3);
    const middleLines = prefixLines.concat(suffixLines);
    const middlePart = middleLines.join("\n").slice(0, middleBudget);
    newTextRes = finalSignalText + "\n" + middlePart + "\n" + marker;
  }
  if (newTextRes.length > 0.7 * before) {
    return { text, changed: false, before, after: before, droppedLines: 0, totalLines };
  }
  const after = newTextRes.length;
  const droppedLines = totalLines - resultLines.length;
  return { text: newTextRes, changed: true, before, after, droppedLines, totalLines };
}

export function applyRulesToEvent(ev, config) {
  if (ev.tool !== "shell" || ev.status !== "completed") {
    return { changed: false, before: 0, after: 0 };
  }
  if (!ev.result || !Array.isArray(ev.result.content)) {
    return { changed: false, before: 0, after: 0 };
  }
  let changedAny = false;
  let beforeSum = 0;
  let afterSum = 0;
  for (const part of ev.result.content) {
    if (part.type === "text" && typeof part.text === "string") {
      const r = compressShell(part.text, {
        minChars: config.rulesMinChars,
        maxChars: config.rulesMaxChars,
      });
      beforeSum += part.text.length;
      afterSum += r.text.length;
      if (r.changed) {
        part.text = r.text;
        changedAny = true;
      }
    }
  }
  return { changed: changedAny, before: beforeSum, after: afterSum };
}

export default { id: "local-saver", async setup(ctx) {} };
