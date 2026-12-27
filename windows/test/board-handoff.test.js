// A message handed to a task whose sessions have ended goes to the last of them, resumed: handOff
// (Resources/pet/board/board.js) with lastEnded and tellEnded (settle.js), the rest of the board faked.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const BOARD = path.join(__dirname, "..", "..", "Resources", "pet", "board");
const read = (f) => fs.readFileSync(path.join(BOARD, f), "utf8").replace(/\r\n/g, "\n");
const src = read("board.js"), from = src.indexOf("async function handOff("), handOff = src.slice(from, src.indexOf("\n}\n", from) + 3);

// `ends`: what becomes of the message in the outbox.
function board({ live = [], rows = [], ends = "sent", stuck = false, comes = null } = {}) {
  const did = [], toasts = [];
  const g = {
    console, Date, Math, JSON, Object, setTimeout: (f) => setImmediate(f), T: (en) => en, list: (x) => (Array.isArray(x) ? x : []), esc: String, pref: (k, d) => d,
    ui: { handing: new Set(), handed: {}, history: {}, outbox: {}, adding: new Set(), sessions: live }, render() {}, refresh() {},
    toast: (m, bad) => { toasts.push([m, Boolean(bad)]); }, doTarget: () => live.find((s) => s.takes) || null, doBlocked: () => null, liveFor: () => live,
    sendOnce: async (s, m) => { did.push(["send", s.sessionId, m]); return {}; }, apiJSON: async (op, a) => { did.push([op, a.task]); if (comes) live.push(comes); return rows; },
    earlierSessions: (t) => g.ui.history[t.id].rows, obTask: (sid, task) => ({ task, resume: { task } }),
    obList: (sid) => g.ui.outbox[sid] || [], obTrouble: () => stuck, outboxChanged() {}, pumpOutbox() {}, openTaskAt: (id, sid) => { did.push(["open", id, sid]); },
    outboxAdd: (sid, item) => {
      const x = { state: "wait", ...item };
      (g.ui.outbox[sid] = g.ui.outbox[sid] || []).push(x);
      did.push(["resume", sid, item.message]);
      assert.strictEqual(item.handed, "k");
      setImmediate(() => { if (ends === "dropped") delete g.ui.outbox[sid]; else x.state = ends; });
    },
    ensureLaunchDir: async () => "/w", launchPlace: () => "terminal", skipPerms: () => false, stayOnBoard: () => true, stayWith() {}, PLACES: { terminal: "Terminal" }, ANSWER_THERE: () => "",
    startSession: async (op, a) => { did.push([op, a.prompt]); return { session: "new" }; },
  };
  vm.createContext(g);
  vm.runInContext(read("settle.js"), g);
  vm.runInContext(handOff, g);
  g.TASK = { id: "T-1", title: "x" };
  return { g, did, toasts, go: (resume = true) => vm.runInContext(`handOff(TASK, "k", "told", "prompt", (p) => "started " + p, ${resume})`, g) };
}
const ROWS = [{ sessionId: "s-2", title: "the last" }, { sessionId: "s-1" }];
const kinds = (b) => b.did.map((x) => x[0]);

test("all ended: the last one is resumed with the message, and no new one starts", async () => {
  const b = board({ rows: ROWS }), got = await b.go();
  assert.deepStrictEqual({ ...got }, { session: "s-2", resumed: true });
  assert.deepStrictEqual(b.did, [["history", "T-1"], ["resume", "s-2", "told"], ["open", "T-1", "s-2"]]);
  assert.strictEqual(b.g.ui.handed.k.to, "the last");
});

test("one that never had a session gets a new one, with the whole prompt", async () => {
  const b = board();
  assert.strictEqual((await b.go()).started, true);
  assert.deepStrictEqual(b.did.at(-1), ["launch", "prompt"]);
});

test("a live one is told; with one open that takes no messages, an older one isn't brought back", async () => {
  const b = board({ live: [{ sessionId: "s-3", takes: true }], rows: ROWS });
  assert.strictEqual((await b.go()).session, "s-3");
  assert.deepStrictEqual(kinds(b), ["send"]);
  const c = board({ live: [{ sessionId: "s-3" }], rows: ROWS });
  await c.go();
  assert.deepStrictEqual(kinds(c), ["launch"]);
});

test("the folder of the last one is gone: a new one starts, and not an older one", async () => {
  const b = board({ rows: [{ ...ROWS[0], gone: true }, ROWS[1]] });
  await b.go();
  assert.deepStrictEqual(kinds(b), ["history", "launch"]);
});

test("one that came up while it looked is told, or waited for; no older one is brought back", async () => {
  const b = board({ rows: ROWS, comes: { sessionId: "s-2", takes: true } });
  assert.strictEqual((await b.go()).session, "s-2");
  assert.deepStrictEqual(kinds(b), ["history", "send"]);
  const c = board({ rows: ROWS, comes: { sessionId: "s-2" } });
  assert.strictEqual(await c.go(), undefined);
  assert.deepStrictEqual(kinds(c), ["history"]);
  assert.match(c.toasts[0][0], /just coming up/);
});

test("not resumed: nobody has it, and it isn't left behind to go out later", async () => {
  for (const ends of ["failed", "dropped"]) {
    const b = board({ rows: ROWS, ends });
    assert.strictEqual(await b.go(), undefined, ends);
    assert.deepStrictEqual({ ...b.g.ui.outbox }, {}, ends);
    assert.strictEqual(b.g.ui.handed.k, undefined);
    assert.ok(!kinds(b).includes("launch"));
  }
});

test("maybe sent counts as given: it stays in the outbox, to be looked at", async () => {
  const b = board({ rows: ROWS, ends: "unsure" });
  assert.strictEqual((await b.go()).session, "s-2");
  assert.strictEqual(b.g.ui.outbox["s-2"].length, 1);
});

test("an earlier message stuck there is dealt with first", async () => {
  const b = board({ rows: ROWS, stuck: true });
  assert.strictEqual(await b.go(), undefined);
  assert.deepStrictEqual(kinds(b), ["history", "open"]);
  assert.match(b.toasts[0][0], /earlier message/);
});

test("a todo and the tidying start a new session as before; the others ask for the resume", async () => {
  const b = board({ rows: ROWS });
  await b.go(false);
  assert.deepStrictEqual(kinds(b), ["launch"]);
  assert.match(read("messages.js"), /await handOff\(taskById\(r\.task\), `mx:\$\{key\}`,.*, true\);/);
  assert.match(src, /await handOff\(x\.t, "chose\|" \+ key,[^;]*, true\);/);
  assert.match(read("look.js"), /await handOff\(t, "look\|" \+ id,[\s\S]{0,700}?`\), true\);/);
});

// The outbox's own part, from board.js: what was handed over is not to go out from there a second time.
const part = (a, b) => { const i = src.indexOf(a); return src.slice(i, src.indexOf(b, i) + b.length); };
test("the board went away before it was sent: it goes back; one on its way stays, as maybe sent", () => {
  const item = (state, handed) => ({ state, handed, task: "T-1", at: Date.now() });
  const g = { Date, JSON, Object, ui: { drafts: {}, atts: {}, picks: {}, outbox: {} }, T: (en) => en,
    localStorage: { getItem: () => JSON.stringify({ outbox: { s: [item("wait", "mx:dm:1"), item("sending", "mx:dm:2"), item("wait")] } }) } };
  vm.createContext(g);
  vm.runInContext('const DRAFTS_KEY = "k"; let outboxSeq = 0;' + part("(function restoreDrafts()", "\n})();"), g);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(g.ui.handBack)), [{ key: "mx:dm:1", task: "T-1" }]);
  assert.deepStrictEqual(g.ui.outbox.s.map((x) => [x.handed, x.state]), [["mx:dm:2", "unsure"], [undefined, "failed"]]);
});

test("back where it came from: another look at a PR even with Messages off, a conversation once there are any", () => {
  const sent = [], g = { JSON, Set, ui: { drafts: {}, handBack: [{ key: "rv:o/r#1", task: "T-1" }, { key: "mx:dm:1", task: "T-1" }] }, mx: { v: {}, going: new Set(), fell: new Set(), asked: new Set() }, T: (en) => en,
    toast() {}, refresh() {}, api: async (op, b) => sent.push([op, b.action, b.key]), mxAct: async (what, b) => sent.push([what, b.id, b.task]) };
  vm.createContext(g);
  const js = fs.readFileSync(path.join(BOARD, "messages.js"), "utf8"), i = js.indexOf("function takeMessages(");
  vm.runInContext(js.slice(i, js.indexOf("\n}\n", i) + 3), g);
  vm.runInContext('takeMessages("{}")', g);
  assert.deepStrictEqual(sent, [["review-do", "uncheck", "o/r#1"]]);
  vm.runInContext(`takeMessages('{"convs": [{"key": "dm:1", "hand": {"task": "T-1"}}]}')`, g);
  assert.deepStrictEqual(sent.slice(1), [["unhand", "dm:1", "T-1"]]);
});

test("in the outbox it can't be put back in the box, and a drop is final", () => {
  const undo = [], g = { Object, String, ui: { drafts: {}, atts: {}, wakeDraft: {}, outbox: {} }, T: (en) => en, SEC: "secretary", esc: String, obTask: () => ({}), convsOf: () => [1], outboxChanged() {}, pumpOutbox() {},
    obList: (sid) => g.ui.outbox[sid] || [], toast: (m, bad, f) => undo.push(typeof f) };
  vm.createContext(g);
  vm.runInContext(part("function outboxAct(", "\n}\n") + part("function outboxHtml(", "\n}\n"), g);
  const fill = () => { g.ui.outbox.s = [{ id: 1, state: "unsure", text: "typed" }, { id: 2, state: "wait", text: "given", handed: "k" }, { id: 3, state: "wait", text: "typed too" }]; };
  fill();
  assert.deepStrictEqual([...vm.runInContext("outboxHtml('s')", g).matchAll(/data-action="ob-edit"[^>]*data-id="(\d)"/g)].map((m) => m[1]), ["1", "3"]);
  vm.runInContext("outboxAct('ob-edit', 's', 1)", g);
  assert.deepStrictEqual(g.ui.outbox.s.map((x) => x.id), [2]);
  assert.strictEqual(g.ui.drafts["msg:s"], "typed\n\ntyped too");
  fill();
  undo.length = 0;
  vm.runInContext("outboxAct('ob-drop', 's', 2); outboxAct('ob-drop', 's', 3)", g);
  assert.deepStrictEqual(undo, ["undefined", "function"]);
});
