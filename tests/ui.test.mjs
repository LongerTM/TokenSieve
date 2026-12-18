import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseCommand, formatHelp, registerUi, createRuntime } from "../local-saver.js";

test("parseCommand maps text to actions", () => {
  assert.deepEqual(parseCommand(""), { action: "stats", scope: "session" });
  assert.deepEqual(parseCommand(" all "), { action: "stats", scope: "all" });
  assert.deepEqual(parseCommand("pull"), { action: "pull", which: "base" });
  assert.deepEqual(parseCommand("pull quality"), { action: "pull", which: "quality" });
  assert.deepEqual(parseCommand("pull all"), { action: "pull", which: "all" });
  assert.deepEqual(parseCommand("wat"), { action: "help" });
  assert.match(formatHelp(), /\/localsaver \[session\|all\]/);
});

test("registerUi adds namespaced tool and slash command; tool returns stats text", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ls-"));
  const rt = createRuntime({ config: { enabled: true, model: "qwen3.5:2b", ollamaUrl: "http://127.0.0.1:1", autoPull: false }, dataDir: dir });
  const tools = []; const cmds = []; const synthetic = [];
  const ctx = {
    tool: { transform: async (cb) => cb({ add: (t) => tools.push(t) }) },
    command: { transform: async (cb) => cb({ add: (c) => cmds.push(c) }) },
    session: { synthetic: async (m) => synthetic.push(m) },
  };
  await registerUi(ctx, rt);
  assert.equal(tools.length, 1);
  assert.equal(tools[0].name, "stats");
  assert.equal(tools[0].options.namespace, "localsaver");
  assert.equal(tools[0].options.codemode, false);
  assert.ok(tools[0].input && tools[0].input.type === "object");
  const out = await tools[0].execute({ scope: "session" }, { sessionID: "s1" });
  assert.match(out.content, /Правила/);
  assert.equal(cmds[0].name, "localsaver");
  await cmds[0].execute({ sessionID: "s1", prompt: { text: "" } });
  assert.equal(synthetic.length, 1);
  assert.match(synthetic[0].text, /Правила/);
  assert.equal(synthetic[0].sessionID, "s1");
  await cmds[0].execute({ sessionID: "s1", prompt: { text: "help" } });
  assert.match(synthetic[1].text, /\/localsaver pull/);
  rt.dispose();
});
