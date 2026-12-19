import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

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

// ---------- CacheStore ----------

export class CacheStore {
  constructor(filePath, { maxEntries = 2000 } = {}) {
    this.filePath = filePath;
    this.maxEntries = maxEntries;
    this.map = new Map();
  }

  get size() {
    return this.map.size;
  }

  load() {
    this.map.clear();
    if (!existsSync(this.filePath)) return;
    let raw;
    try {
      raw = readFileSync(this.filePath, "utf8");
    } catch {
      return;
    }
    for (const line of raw.split("\n")) {
      const t = line.trim();
      if (!t) continue;
      let obj;
      try {
        obj = JSON.parse(t);
      } catch {
        continue;
      }
      if (!obj || typeof obj !== "object" || typeof obj.hash !== "string") continue;
      this.map.set(obj.hash, obj);
    }
    this.evict();
  }

  get(hash) {
    return this.map.get(hash);
  }

  set(entry) {
    if (!entry || typeof entry !== "object" || typeof entry.hash !== "string") return;
    this.map.set(entry.hash, entry);
    this.persist(entry);
    this.evict();
  }

  evict() {
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next();
      if (oldest.done) break;
      this.map.delete(oldest.value);
    }
  }

  persist(entry) {
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      appendFileSync(this.filePath, JSON.stringify(entry) + "\n");
    } catch {
      // запись не должна ломать вызывающий код
    }
  }
}

// ---------- Ledger ----------

export class Ledger {
  constructor(filePath) {
    this.filePath = filePath;
  }

  append(event) {
    if (!event || typeof event !== "object") return;
    const e = { ...event };
    e.t = new Date().toISOString();
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      appendFileSync(this.filePath, JSON.stringify(e) + "\n");
    } catch {
      // журнал недоступен — событие остаётся в памяти
    }
    return e;
  }

  readAll() {
    if (!existsSync(this.filePath)) return [];
    let raw;
    try {
      raw = readFileSync(this.filePath, "utf8");
    } catch {
      return [];
    }
    const out = [];
    for (const line of raw.split("\n")) {
      const t = line.trim();
      if (!t) continue;
      try {
        out.push(JSON.parse(t));
      } catch {
        // битая строка пропускается
      }
    }
    return out;
  }
}

// ---------- Агрегация ledger ----------

const toNum = (v) => (typeof v === "number" && isFinite(v) ? v : 0);

export function aggregateLedger(entries, { sessionID = null } = {}) {
  const agg = {
    rulesCount: 0,
    rulesBefore: 0,
    rulesAfter: 0,
    llmOk: 0,
    llmFail: 0,
    llmMsSum: 0,
    llmMsCount: 0,
    skipCounts: {},
    subCount: 0,
    subBefore: 0,
    subAfter: 0,
    pullOk: 0,
    pullFail: 0,
  };
  let llmBefore = 0;
  let llmAfter = 0;
  for (const ev of Array.isArray(entries) ? entries : []) {
    if (!ev || typeof ev !== "object") continue;
    if (sessionID != null && ev.sessionID !== sessionID) continue;
    switch (ev.type) {
      case "rules":
        agg.rulesCount += 1;
        agg.rulesBefore += toNum(ev.before);
        agg.rulesAfter += toNum(ev.after);
        break;
      case "llm":
        if (ev.ok === true) agg.llmOk += 1; else agg.llmFail += 1;
        if (ev.ok === true) {
          llmBefore += toNum(ev.before);
          llmAfter += toNum(ev.after);
        }
        if (typeof ev.ms === "number" && isFinite(ev.ms)) {
          agg.llmMsSum += ev.ms;
          agg.llmMsCount += 1;
        }
        break;
      case "skip":
        const reason = ev.reason;
        if (typeof reason === "string") agg.skipCounts[reason] = (agg.skipCounts[reason] || 0) + 1;
        break;
      case "substituted":
        agg.subCount += 1;
        agg.subBefore += toNum(ev.before);
        agg.subAfter += toNum(ev.after);
        break;
      case "pull":
        if (ev.ok === true) agg.pullOk += 1; else agg.pullFail += 1;
        break;
    }
  }
  // Суммы символов LLM-хвостов нужны formatStats, но не входят в публичный список полей агрегата.
  Object.defineProperty(agg, "llmBefore", { value: llmBefore, enumerable: false });
  Object.defineProperty(agg, "llmAfter", { value: llmAfter, enumerable: false });
  return agg;
}

// ---------- Формат статистики ----------

const RULES_TOOL = "shell";

const approxTokens = (chars) => {
  if (typeof chars !== "number" || !isFinite(chars) || chars <= 0) return 0;
  return Math.round(chars / 4);
};

const modelStateText = (ms) => {
  if (!ms || typeof ms !== "object") return "missing";
  switch (ms.state) {
    case "ready": return "ready";
    case "missing": return "missing";
    case "error": return "error";
    case "pulling": return `pulling ${toNum(ms.percent)} %`;
    default: return "missing";
  }
};

export function formatStats(agg, opts = {}) {
  const o = opts || {};
  const a = agg || {};
  const model = o.model !== undefined ? o.model : DEFAULTS.model;
  const qualityModel = o.qualityModel !== undefined ? o.qualityModel : DEFAULTS.qualityModel;
  const qualityMode = o.qualityMode !== undefined ? o.qualityMode : DEFAULTS.qualityMode;
  const modelStates = Array.isArray(o.modelStates) ? o.modelStates : [];

  const rulesCount = toNum(a.rulesCount);
  const rulesBefore = toNum(a.rulesBefore);
  const rulesAfter = toNum(a.rulesAfter);
  const subCount = toNum(a.subCount);
  const subBefore = toNum(a.subBefore);
  const subAfter = toNum(a.subAfter);
  const llmOk = toNum(a.llmOk);
  const llmFail = toNum(a.llmFail);
  const llmMsSum = toNum(a.llmMsSum);
  const llmMsCount = toNum(a.llmMsCount);
  const llmSaved = toNum(a.llmBefore) - toNum(a.llmAfter);
  const avgMs = llmMsCount > 0 ? llmMsSum / llmMsCount : 0;

  const skipCounts = a.skipCounts && typeof a.skipCounts === "object" ? a.skipCounts : {};
  const skipForeign = toNum(skipCounts.foreign_model);
  const skipNotReady = toNum(skipCounts.model_not_ready);

  const lines = [];
  lines.push(`Правила (${RULES_TOOL}): ${rulesCount} результатов, ${rulesBefore} → ${rulesAfter} симв. (≈ ${approxTokens(rulesBefore + rulesAfter)} токенов)`);
  lines.push(`LLM-выжимки: ok ${llmOk} / fail ${llmFail}, средняя задержка ${Math.round(avgMs)} мс, сэкономлено ${llmSaved} симв. (≈ ${approxTokens(llmSaved)} токенов)`);
  lines.push(`Подмены в истории: ${subCount} результатов, ${subBefore} → ${subAfter} симв. (≈ ${approxTokens(subBefore + subAfter)} токенов)`);
  lines.push(`Пропуски: чужая модель ${skipForeign}, модель не готова ${skipNotReady}`);
  const st = modelStates.find((m) => m && m.model === model);
  lines.push(`Модель: ${model} (${st ? modelStateText(st) : "missing"}), quality: ${qualityModel} (${qualityMode})`);
  for (const ms of modelStates) {
    if (!ms || typeof ms !== "object") continue;
    if (ms.state === "pulling") {
      lines.push(`Загрузка модели: ${ms.model} ${toNum(ms.percent)} %`);
    } else if (ms.state === "missing") {
      lines.push(`Установите модель: ollama pull ${ms.model}`);
    }
  }
  return lines.join("\n");
}

// ---------- Ollama Client ----------

const NORMALIZE_MODEL = (n) => String(n || "").endsWith(":latest") ? String(n).slice(0, -7) : String(n);

export async function ollamaTags(baseUrl, fetchImpl = fetch) {
  const resp = await fetchImpl(`${baseUrl}/api/tags`);
  if (!resp.ok) throw new Error(`Ollama tags: ${resp.status} ${resp.statusText}`);
  const body = await resp.json();
  return (body.models || []).map((m) => m.name);
}

export async function ollamaPs(baseUrl, fetchImpl = fetch) {
  const resp = await fetchImpl(`${baseUrl}/api/ps`);
  if (!resp.ok) throw new Error(`Ollama ps: ${resp.status} ${resp.statusText}`);
  const body = await resp.json();
  return (body.models || []).map((m) => ({ name: m.name, size: m.size, sizeVram: m.size_vram }));
}

export function decideLlmCall(psList, model, respectOtherModels) {
  const norm = NORMALIZE_MODEL;
  if (!respectOtherModels) return { allow: true };
  const oursLoaded = psList.some((p) => norm(p.name) === norm(model));
  let foreignLoaded = false;
  for (const p of psList) {
    if (norm(p.name) !== norm(model)) {
      foreignLoaded = true;
      break;
    }
  }
  if (foreignLoaded && !oursLoaded) return { allow: false, reason: "foreign_model" };
  return { allow: true };
}

export async function ensureModel({ baseUrl, model, fetchImpl = fetch, onProgress }) {
  try {
    const tags = await ollamaTags(baseUrl, fetchImpl);
    if (tags.some((t) => t === model || NORMALIZE_MODEL(t) === NORMALIZE_MODEL(model))) {
      return { state: "ready", pulled: false };
    }
    const resp = await fetchImpl(`${baseUrl}/api/pull`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: model, stream: true }),
    });
    if (!resp.ok) throw new Error(`Pull failed: ${resp.status} ${resp.statusText}`);
    const reader = resp.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    const handleLine = (raw) => {
      const line = raw.trim();
      if (!line) return;
      const obj = JSON.parse(line);
      if (obj.error) throw new Error(String(obj.error));
      if (obj.status) {
        const total = typeof obj.total === "number" && obj.total > 0 ? obj.total : undefined;
        onProgress?.({
          status: obj.status,
          completed: obj.completed,
          total: obj.total,
          percent: total ? Math.round(((obj.completed || 0) / total) * 100) : undefined,
        });
      }
    };
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        handleLine(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) handleLine(buffer);
    return { state: "ready", pulled: true };
  } catch (e) {
    return { state: "error", pulled: false, error: String(e?.message || e) };
  }
}

export async function ollamaChat(baseUrl, model, prompt, { timeoutMs = 120000, numPredict = 800, numCtx = 32768, keepAlive = "15m", fetchImpl = fetch } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const t0 = performance.now();
  try {
    const resp = await fetchImpl(`${baseUrl}/api/chat`, {
      method: "POST",
      signal: ctrl.signal,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: prompt }],
        stream: false,
        think: false,
        keep_alive: keepAlive,
        options: { num_ctx: numCtx, num_predict: numPredict, temperature: 0 },
      }),
    });
    if (!resp.ok) throw new Error(`Chat failed: ${resp.status} ${resp.statusText}`);
    const body = await resp.json();
    if (typeof body.error !== "undefined") throw new Error(String(body.error));
    const content = body.message?.content ?? "";
    if (typeof content !== "string" || !content.trim()) throw new Error("empty response");
    return { content, ms: Math.round(performance.now() - t0) };
  } catch (e) {
    if (e?.name === "AbortError" || /timeout/i.test(String(e?.message || ""))) {
      throw new Error(`timeout after ${timeoutMs}ms`);
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// ---------- Tool-result helpers ----------

export function getToolResultText(part) {
  if (part?.type !== "tool-result") return null;
  if (typeof part.result === "string") return part.result;
  if (typeof part.result === "object" && part.result !== null) {
    if (typeof part.result.value === "string") return part.result.value;
    if (typeof part.result.text === "string") return part.result.text;
  }
  if (Array.isArray(part.result)) {
    const texts = [];
    for (const p of part.result) {
      if (p && typeof p === "object" && p.type === "text" && typeof p.text === "string") {
        texts.push(p.text);
      }
    }
    if (texts.length > 0) return texts.join("\n");
  }
  return null;
}

export function setToolResultText(part, text) {
  if (part?.type !== "tool-result" || !part.result) return false;
  if (typeof part.result === "string") {
    part.result = text;
    return true;
  }
  if (typeof part.result === "object" && part.result !== null) {
    if (typeof part.result.value === "string") {
      part.result = { ...part.result, value: text };
      return true;
    }
    if (typeof part.result.text === "string") {
      part.result = { ...part.result, text };
      return true;
    }
  }
  if (Array.isArray(part.result)) {
    const textParts = [];
    for (let i = 0; i < part.result.length; i++) {
      if (part.result[i] && typeof part.result[i] === "object" && part.result[i].type === "text" && typeof part.result[i].text === "string") {
        textParts.push(i);
      }
    }
    if (textParts.length > 0) {
      part.result[textParts[0]].text = text;
      for (let i = textParts.length - 1; i >= 1; i--) {
        part.result.splice(textParts[i], 1);
      }
      return true;
    }
  }
  return false;
}

// ---------- Context rewrite ----------

export function rewriteContext(messages, cache, { keepRecentTurns = 3, contextMinChars = 3000, sessionID = null, target = null } = {}) {
  if (target?.providerID === "ollama") return { changed: 0, events: [] };
  
  let cutIndex;
  let assistantCount = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === "assistant") {
      assistantCount++;
      if (assistantCount === keepRecentTurns) {
        cutIndex = i;
        break;
      }
    }
  }
  
  if (cutIndex === undefined || assistantCount < keepRecentTurns) return { changed: 0, events: [] };
  
  const events = [];
  for (let i = 0; i < cutIndex; i++) {
    const m = messages[i];
    if (!m?.content || !Array.isArray(m.content)) continue;
    
    for (const part of m.content) {
      const text = getToolResultText(part);
      if (text && text.length >= contextMinChars) {
        const hash = hashText(text);
        const entry = cache.get(hash);
        
        if (entry && entry.summary && !entry.failure) {
          const newText = entry.summary + "\n\n[local-saver: сжато локальной моделью " + entry.model + "; оригинал " + text.length + " симв. → " + entry.summary.length + " симв.]";
          
          if (setToolResultText(part, newText)) {
            events.push({ hash, before: text.length, after: newText.length, model: entry.model, sessionID });
          }
        }
      }
    }
  }
  
  return { changed: events.length, events };
}

// ---------- Runtime, Queue, Worker, Hooks ----------

const NEVER_TOOLS = new Set(["edit", "write", "apply_patch", "applypatch", "patch", "localsaver"]);

export function loadConfigFile(path) {
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(DEFAULTS, null, 2));
    return {};
  }
  try {
    const raw = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function collectResultText(ev) {
  if (!ev?.result?.content || !Array.isArray(ev.result.content)) return "";
  const texts = [];
  for (const part of ev.result.content) {
    if (part.type === "text" && typeof part.text === "string") {
      texts.push(part.text);
    }
  }
  return texts.join("\n");
}

export function createRuntime({ config, dataDir, fetchImpl = fetch, onLog = () => {} }) {
  config = mergeConfig(config || {});
  mkdirSync(dataDir, { recursive: true });

  const configPath = join(dataDir, "config.json");
  if (!existsSync(configPath)) {
    writeFileSync(configPath, JSON.stringify(DEFAULTS, null, 2));
  }

  const cachePath = join(dataDir, "cache.jsonl");
  const ledgerPath = join(dataDir, "ledger.jsonl");
  const cache = new CacheStore(cachePath);
  cache.load();
  const ledger = new Ledger(ledgerPath);
  const modelStates = new Map();
  for (const m of [config.model, config.qualityModel]) {
    modelStates.set(m, { state: "missing" });
  }

  const substitutedKeys = new Set();
  for (const entry of ledger.readAll()) {
    if (entry.type === "substituted") {
      substitutedKeys.add(`${entry.sessionID}:${entry.hash}`);
    }
  }

  const logPath = join(dataDir, "local-saver.log");
  const log = (event, data = {}) => {
    try {
      onLog(event, data);
      const line = JSON.stringify({ t: new Date().toISOString(), event, ...data }) + "\n";
      appendFileSync(logPath, line, "utf8");
    } catch {}
  };

  const queue = [];
  const queuedHashes = new Set();
  let draining = false;
  let drainingPromise = null;

  const summarize = async (job) => {
    const useQuality = config.qualityMode === "always" && job.tool === "read";
    const primary = useQuality ? config.qualityModel : config.model;

    
  let state = modelStates.get(primary);
  if (state?.state !== "ready") {
    await ensureModels();
    state = modelStates.get(primary);
    if (state?.state !== "ready") {
      ledger.append({ type: "skip", sessionID: job.sessionID, reason: "model_not_ready" });
      log("skip", { sessionID: job.sessionID, reason: "model_not_ready" });
      return null;
    }
  }



    try {
      const ps = await ollamaPs(config.ollamaUrl, fetchImpl);
      const d = decideLlmCall(ps, primary, config.respectOtherModels);
      if (!d.allow) {
        ledger.append({ type: "skip", sessionID: job.sessionID, reason: d.reason });
        log("skip", { sessionID: job.sessionID, reason: d.reason });
        return null;
      }

      const prompt = pickSummaryPrompt(job.tool, job.text);
      const res = await ollamaChat(config.ollamaUrl, primary, prompt, {
        timeoutMs: config.llmTimeoutMs,
        fetchImpl,
      });

      const v = validateSummary(res.content, job.text, job.tool, {
        maxSummaryChars: config.maxSummaryChars,
      });

      let usedModel = primary;
      if (!v.ok && primary === config.model && config.qualityMode === "auto") {
        const qualityState = modelStates.get(config.qualityModel);
        if (qualityState?.state === "ready") {
          const qualityPs = await ollamaPs(config.ollamaUrl, fetchImpl);
          const qualityD = decideLlmCall(qualityPs, config.qualityModel, config.respectOtherModels);
          if (qualityD.allow) {
            usedModel = config.qualityModel;
            const qualityRes = await ollamaChat(config.ollamaUrl, config.qualityModel, prompt, {
              timeoutMs: config.llmTimeoutMs,
              fetchImpl,
            });
            const qualityV = validateSummary(qualityRes.content, job.text, job.tool, {
              maxSummaryChars: config.maxSummaryChars,
            });
            if (qualityV.ok) {
              v.ok = true;
              v.summary = qualityV.summary;
            }
          }
        }
      }

      if (v.ok) {
        const entry = {
          hash: job.hash,
          sessionID: job.sessionID,
          tool: job.tool,
          before: job.text.length,
          after: v.summary.length,
          model: usedModel,
          ms: res.ms,
          summary: v.summary,
        };
        ledger.append({ type: "llm", ...entry, ok: true });
        cache.set(entry);
      } else {
        const entry = {
          hash: job.hash,
          sessionID: job.sessionID,
          tool: job.tool,
          before: job.text.length,
          after: 0,
          model: usedModel,
          ms: res.ms,
          failure: v.reason,
        };
        ledger.append({ type: "llm", ...entry, ok: false, reason: v.reason });
        cache.set(entry);
      }
    } catch (err) {
      const isTimeout = err.message.includes("timeout");
      ledger.append({
        type: "llm",
        sessionID: job.sessionID,
        tool: job.tool,
        hash: job.hash,
        before: job.text.length,
        after: 0,
        model: primary,
        ms: 0,
        ok: false,
        reason: isTimeout ? "timeout" : "error",
      });
      log("llm_error", { err: String(err) });
    } finally {
      queuedHashes.delete(job.hash);
    }
  };

  const drain = async () => {
    if (draining) return drainingPromise;
    drainingPromise = (async () => {
      draining = true;
      try {
        while (queue.length > 0) {
          const job = queue.shift();
          await summarize(job);
        }
      } finally {
        draining = false;
        drainingPromise = null;
      }
    })();
    return drainingPromise;
  };

  const handleExecuteAfter = async (ev) => {
    const started = Date.now();
    try {
      if (!config.enabled) return;

      const rules = applyRulesToEvent(ev, config);
      if (rules.changed) {
        ledger.append({
          type: "rules",
          sessionID: ev.sessionID,
          tool: ev.tool,
          before: rules.before,
          after: rules.after,
        });
      }

      if (ev.status !== "completed") return;

      const full = collectResultText(ev);
      if (full.length < config.llmMinChars) return;
      if (NEVER_TOOLS.has(ev.tool) || ev.tool.startsWith("localsaver")) return;

      const hash = hashText(full);
      if (cache.get(hash) || queuedHashes.has(hash)) return;

      queue.push({ hash, sessionID: ev.sessionID, tool: ev.tool, text: full });
      queuedHashes.add(hash);
      drain();
    } catch (err) {
      log("handleExecuteAfter_error", { err: String(err) });
    } finally {
      log("execute_after", { tool: ev?.tool, hook_ms: Date.now() - started });
    }
  };

  const describeResultForm = (part) => {
    const res = part?.result;
    const out = { partType: part?.type, resultType: res === null ? "null" : Array.isArray(res) ? "array" : typeof res };
    if (res && typeof res === "object") {
      if (Array.isArray(res)) {
        out.length = res.length;
        out.itemTypes = res.slice(0, 5).map((p) => (p && typeof p === "object" ? `${p.type}:${Object.keys(p).join(",")}` : typeof p));
      } else {
        out.keys = Object.keys(res).slice(0, 12);
        if (typeof res.value === "string") out.valueType = `string(${res.value.length})`;
        else if (res.value !== undefined) out.valueType = typeof res.value;
        if (typeof res.text === "string") out.textType = `string(${res.text.length})`;
        else if (res.text !== undefined) out.textType = typeof res.text;
      }
    } else if (typeof res === "string") {
      out.length = res.length;
    }
    return out;
  };
  let contextFormLogged = false;

  const handleContext = (ev) => {
    const started = Date.now();
    try {
      if (!contextFormLogged) {
        contextFormLogged = true;
        let form = null;
        try {
          for (const m of ev?.messages || []) {
            if (!Array.isArray(m?.content)) continue;
            for (const part of m.content) {
              if (part?.type === "tool-result") {
                form = { model: ev?.model, messageRole: m.role, ...describeResultForm(part) };
                break;
              }
            }
            if (form) break;
          }
        } catch {}
        log("context_form", { form });
      }
      const r = rewriteContext(ev.messages, cache, {
        keepRecentTurns: config.keepRecentTurns,
        contextMinChars: config.contextMinChars,
        sessionID: ev.sessionID,
        target: ev.model,
      });

      for (const e of r.events) {
        const key = ev.sessionID + ":" + e.hash;
        if (!substitutedKeys.has(key)) {
          substitutedKeys.add(key);
          ledger.append({ type: "substituted", ...e });
        }
      }

      log("context", { changed: r.changed, hook_ms: Date.now() - started });
    } catch (err) {
      log("handleContext_error", { err: String(err) });
    }
  };

  const stats = (scope, sessionID) => {
    const agg = aggregateLedger(ledger.readAll(), { sessionID: scope === "all" ? null : sessionID });
    return formatStats(agg, {
      model: config.model,
      qualityModel: config.qualityModel,
      qualityMode: config.qualityMode,
      modelStates: modelStatus(),
    });
  };

  const modelStatus = () => {
    return Array.from(modelStates.entries()).map(([model, state]) => ({ model, ...state }));
  };

  const pull = async (which) => {
    const models = which === "base" ? [config.model] : which === "quality" ? [config.qualityModel] : [config.model, config.qualityModel];
    const results = [];
    for (const model of models) {
      const state = modelStates.get(model);
      if (state?.state === "ready") {
        results.push({ model, state: "ready" });
        continue;
      }

      state.state = "pulling";
      const result = await ensureModel({
        baseUrl: config.ollamaUrl,
        model,
        fetchImpl,
        onProgress: (p) => {
          state.percent = p.percent;
          state.state = "pulling";
        },
      });

      state.state = result.state === "ready" ? "ready" : "error";
      state.error = result.error;

      ledger.append({
        type: "pull",
        model,
        ok: result.state === "ready",
        ms: 0,
        error: result.error,
      });
      log("pull", { model, ok: result.state === "ready", error: result.error });
      results.push({ model, state: result.state, error: result.error });
    }
    return results;
  };

  const modelEnsurePromises = new Map();
  const ensureModels = async () => {
    const run = async (model) => {
      const state = modelStates.get(model);
      if (state?.state === "ready") return;
      if (modelEnsurePromises.has(model)) return modelEnsurePromises.get(model);
      const task = (async () => {
        try {
          const result = await ensureModel({
            baseUrl: config.ollamaUrl,
            model,
            fetchImpl,
            onProgress: (p) => {
              state.percent = p.percent;
              state.state = "pulling";
            },
          });
          state.state = result.state === "ready" ? "ready" : "error";
          state.error = result.error;
          ledger.append({
            type: "pull",
            model,
            ok: result.state === "ready",
            ms: 0,
            error: result.error,
          });
          log("pull", { model, ok: result.state === "ready", error: result.error });
        } catch (err) {
          log("ensure_error", { err: String(err) });
        }
      })();
      modelEnsurePromises.set(model, task);
      try {
        await task;
      } finally {
        modelEnsurePromises.delete(model);
      }
    };

    if (config.autoPull) {
      await run(config.model);
    }
    if (config.autoPullQuality || config.qualityMode === "always") {
      await run(config.qualityModel);
    }
  };

  const dispose = () => {
    queue.length = 0;
    queuedHashes.clear();
  };

  const idle = () => drainingPromise ?? Promise.resolve();

  return {
    config,
    cache,
    ledger,
    modelStates,
    log,
    handleExecuteAfter,
    handleContext,
    summarize,
    idle,
    stats,
    modelStatus,
    pull,
    ensureModels,
    dispose,
  };
}

export function parseCommand(text) {
  const parts = String(text ?? "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (parts.length === 0 || (parts.length === 1 && parts[0] === "session")) {
    return { action: "stats", scope: "session" };
  }
  if (parts.length === 1 && parts[0] === "all") {
    return { action: "stats", scope: "all" };
  }
  if (parts[0] === "pull") {
    if (parts.length === 1) return { action: "pull", which: "base" };
    if (parts.length === 2 && ["base", "quality", "all"].includes(parts[1])) {
      return { action: "pull", which: parts[1] };
    }
    return { action: "help" };
  }
  return { action: "help" };
}

export function formatHelp() {
  return [
    "/localsaver [session|all] — показать статистику экономии",
    "/localsaver pull [base|quality|all] — скачать модели Ollama",
    "/localsaver help — эта справка",
  ].join("\n");
}

export async function registerUi(ctx, runtime, { log = () => {} } = {}) {
  try {
    if (ctx?.tool?.transform) {
      await ctx.tool.transform((editor) => editor.add({
        name: "stats",
        description: "Show local-saver statistics: chars and estimated tokens saved by compression (scope: session or all).",
        input: {
          type: "object",
          properties: {
            scope: { type: "string", enum: ["session", "all"] },
          },
        },
        options: { namespace: "localsaver", codemode: false },
        execute: async (input, tctx) => ({
          content: runtime.stats(input?.scope === "all" ? "all" : "session", tctx?.sessionID ?? null),
        }),
      }));
    }
  } catch (err) {
    log("ui_error", { err: String(err) });
  }

  try {
    if (ctx?.command?.transform) {
      await ctx.command.transform(({ add }) => add({
        name: "localsaver",
        description: "LocalSaver: statistics and model downloads",
        execute: async (arg) => {
          try {
            const cmd = parseCommand(arg?.prompt?.text ?? "");
            let text;
            if (cmd.action === "stats") {
              text = runtime.stats(cmd.scope, arg?.sessionID ?? null);
            } else if (cmd.action === "pull") {
              text = `Запускаю загрузку: ${cmd.which}…`;
              await ctx.session.synthetic({
                sessionID: arg?.sessionID,
                text,
                description: "LocalSaver",
              });
              const res = await runtime.pull(cmd.which);
              text = "LocalSaver pull: " + res
                .map((r) => `${r.model} — ${r.state}${r.error ? " (" + r.error + ")" : ""}`)
                .join("; ");
            } else {
              text = formatHelp();
            }
            await ctx.session.synthetic({
              sessionID: arg?.sessionID,
              text,
              description: "LocalSaver stats",
            });
          } catch (err) {
            log("ui_error", { err: String(err) });
          }
        },
      }));
    }
  } catch (err) {
    log("ui_error", { err: String(err) });
  }
}

export default { id: "local-saver", async setup(ctx) {
  try {
    const dataDir = join(homedir(), ".config", "opencode", "local-saver");
    const configPath = join(dataDir, "config.json");
    const config = mergeConfig(loadConfigFile(configPath));
    const runtime = createRuntime({ config, dataDir });
    runtime.log("setup", { model: config.model, dataDir });
    runtime.ensureModels();
    await ctx.tool.hook("execute.after", (ev) => runtime.handleExecuteAfter(ev));
    await ctx.session.hook("context", (ev) => runtime.handleContext(ev));
    await registerUi(ctx, runtime, { log: runtime.log });
    return () => runtime.dispose();
  } catch (err) {
    return () => {};
  }
} };
