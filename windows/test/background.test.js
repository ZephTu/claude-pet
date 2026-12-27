// Background sessions as `claude agents --json` lists them: on the board (board.js, mergeBackground) and in the
// Windows app (windows/board.js), whose copies of SessionControl.swift's rules are run on their own here.
//   cd windows; node --test test/
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", "..", ...p), "utf8");
const fn = (src, name) => { const m = src.match(new RegExp(`^function ${name}\\([^]*?^}`, "m")); assert.ok(m, name); return m[0]; };
const page = vm.createContext({ Date });
vm.runInContext(fn(read("Resources", "pet", "board", "board.js"), "agentState") + fn(read("Resources", "pet", "board", "board.js"), "mergeBackground"), page);
const app = vm.createContext({});
vm.runInContext(fn(read("windows", "board.js"), "agentStatus") + fn(read("windows", "board.js"), "copiedAs"), app);

const row = (more) => ({ id: "1111aaaa", sessionId: "s-1", kind: "background", name: "Review", cwd: "/w/repo", ...more });

test("one the pet has no record of is on its task's card, idle when at rest", () => {
  const [s] = page.mergeBackground([], [row({ task: "T-1", state: "blocked" })]);
  assert.deepStrictEqual([s.task, s.state, s.bgId, s.project], ["T-1", "idle", "1111aaaa", "repo"]);
  assert.strictEqual(page.mergeBackground([], [row({ state: "working", pid: 9 })])[0].state, "busy");
  assert.strictEqual(page.mergeBackground([], [row({ state: "blocked", pid: 9 })])[0].state, "waiting");
  assert.strictEqual(page.mergeBackground([], [row({ status: "idle", state: "done", pid: 9 })])[0].state, "idle");
  assert.strictEqual(page.mergeBackground([], [row({ kind: "interactive" })]).length, 0);
});

test("one the pet tracks keeps its record, without the terminal it inherited", () => {
  const s = { sessionId: "s-1", task: "T-2", state: "busy", terminal: { kind: "iterm2" }, title: "Mine" };
  const out = page.mergeBackground([s], [row({ state: "done" })]);
  assert.strictEqual(out.length, 1);
  assert.deepStrictEqual([s.task, s.state, s.terminal, s.background, s.title], ["T-2", "busy", null, true, "Mine"]);
});

test("whether a message may stop it, and whether a copy went on instead", () => {
  assert.strictEqual(app.agentStatus({ state: "blocked" }), "idle");
  assert.strictEqual(app.agentStatus({ state: "blocked", pid: 9 }), "blocked");
  assert.strictEqual(app.agentStatus({ status: "Waiting", state: "blocked" }), "waiting");
  assert.strictEqual(app.copiedAs("note: … so this started a copy as 2222bbbb.\nbackgrounded · 2222bbbb", "1111aaaa"), "2222bbbb");
  assert.strictEqual(app.copiedAs("backgrounded · 1111aaaa · a name", "1111aaaa"), "");
  assert.strictEqual(app.copiedAs("hello", "1111aaaa"), "");
});

test("one at rest: its task's history is read once each time, and says when it last spoke", () => {
  const src = read("Resources", "pet", "board", "board.js"), asked = [], ui = { history: { "T-1": { rows: [] } } };
  const c = vm.createContext({ ui, ensureHistory: (id) => asked.push(id), historyRow: (id, sid) => ((ui.history[id] || {}).rows || []).find((r) => r.sessionId === sid) });
  vm.runInContext(fn(src, "readResting"), c);
  const s = { sessionId: "s-1", task: "T-1", resting: true, updatedAt: "2026-01-05T08:00:00Z" };
  c.readResting([s]);
  assert.deepStrictEqual([asked.length, s.updatedAt], [1, null], "what was read before it came to rest is dropped");
  ui.history["T-1"] = { rows: [{ sessionId: "s-1", lastAt: "2026-01-05T09:00:00Z" }] };
  c.readResting([s]);
  assert.deepStrictEqual([asked.length, s.updatedAt], [1, "2026-01-05T09:00:00Z"]);
  c.readResting([{ ...s, resting: false }]);
  c.readResting([s]);
  assert.strictEqual(asked.length, 2, "it worked in between");
});
