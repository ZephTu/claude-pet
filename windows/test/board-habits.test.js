// A card's three lines, closing and the Merge buttons (Resources/pet/board/habits.js), with the board around it faked.
//   cd windows; node --test test/
"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const SRC = path.join(__dirname, "..", "..", "Resources", "pet", "board");

function board(t, more = {}) {
  const sent = [], toasts = [];
  const task = { id: "T-1", title: "One", status: "active", todos: [], asks: [], sessions: [], body: "", ...t };
  const todos = (own) => task.todos.filter((x) => x.state === "open" && x.owner === own);
  const g = {
    console, Date, Math, JSON, Set, ui: { handed: {}, handing: new Set(), drafts: {}, noteMoving: new Set(), launching: new Set(), ...more.ui }, T: (en) => en, esc: (s) => String(s), list: (x) => x || [], LABEL: {}, HANDED_MS: 0,
    pref: (k, d) => d, inline: (s) => String(s), isOpen: (x) => !["done", "abandoned"].includes(x.status), secId: () => "", tasks: () => [task], inPlay: () => more.aside ? [] : [task], taskById: (id) => more.board && !more.board.read ? null : id === task.id ? task : null,
    liveFor: () => more.live || [], liveState: (s) => s.state, bgRunning: () => false, earlierSessions: () => [], myOpen: () => todos("me"), putOff: (x) => Boolean(x.later), waitsFor: (x) => x.waits || "", myTodos: () => todos("me").filter((x) => !x.later && !x.waits),
    waitTodos: () => todos("me").filter((x) => x.waits), laterTodos: () => todos("me").filter((x) => x.later), claudeOpenTodos: () => todos("claude"), openAsks: () => task.asks, pendingAsks: () => task.asks, isLater: () => false, askQ: (a) => a.q,
    logEntries: () => [], doTarget: () => null, doBlocked: () => false, ago: () => "now", dayWord: (d) => d, daysTo: () => 0, webHref: (u) => u, mxCount: (d) => `${d.length} drafts`, mxOfTask: () => [], mxFor: () => more.mail || [], mxWaits: () => null,
    taskMatches: () => true, filterText: () => "", draft: () => "", dismissBtn: () => "", toast: (m) => toasts.push(m), render() {}, holdTimed: () => false, refresh: async () => { if (more.board) more.board.read = true; }, addEventListener() {},
    document: { hidden: false }, launchTask: (id) => sent.push(["launch", id]), noteMove: more.noteMove, apiObj: async (op, b) => { sent.push([op, b]); return more.api ? more.api(op, b) : {}; }, api: async (op, b) => { sent.push([op, b]); }, saveDrafts() {},
  };
  vm.createContext(g);
  const src = ["settle.js", "habits.js"].map((f) => fs.readFileSync(path.join(SRC, f), "utf8")).join("\n");
  const own = fs.readFileSync(path.join(SRC, "board.js"), "utf8").match(/^const forYou = [^]*?;$/m)[0];
  vm.runInContext(src + "\n" + own, g);
  g.TASK = task;
  const run = (js) => vm.runInContext(js, g), flat = (h) => h.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  return { g, task, sent, toasts, run, card: () => flat(run('cardLines(TASK, "", 3)')), window: () => flat(run("taskLines(TASK)")), html: () => run("taskLines(TASK)") };
}
const me = (text, more) => ({ state: "open", owner: "me", text, ...more });
const wrap = { kind: "wrap", key: "wrap:T-1:x", name: "", prs: 1, event: { id: "w", status: "new" } };
const pr = (n) => ({ kind: "pr", key: `o/r#${n}`, url: `https://github.com/o/r/pull/${n}`, name: `PR ${n}`, state: "running" });

test("a template's goal is none; a real one is started from, unless the task is blocked", () => {
  const goal = (body) => board({ body }).run("goalOf(TASK)");
  assert.strictEqual(goal("## Goal\n<what done looks like>\n\n## Todo\n"), "");
  assert.strictEqual(goal("## 目标\n<做完是什么样>\n"), "");
  assert.strictEqual(goal("## Goal\nShip the <b> page\n"), "Ship the <b> page");
  assert.match(board({ body: "## Goal\nShip it\n" }).card(), /Claude next Start from the goal: Ship it/);
  assert.doesNotMatch(board({ body: "## Goal\nShip it\n", status: "blocked" }).card(), /Start from/);
});

test("closing is offered only on hq's word, and not with something open", () => {
  const worked = { sessions: [{ sessionId: "a" }] };
  assert.doesNotMatch(board(worked).card() + board(worked).window(), /close/i);
  const b = board({ ...worked, watch: [wrap] });
  assert.match(b.card(), /^For you .*Ready to close.*Close the task.*Waiting nothing/);
  assert.match(b.window(), /^Nothing left: it can be closed.*For you Ready to close/);
  assert.match(b.html(), /data-action="wrap-close"/);
  for (const more of [{ live: [{ state: "busy" }] }, { mail: [{}] }]) assert.doesNotMatch(board({ ...worked, watch: [wrap] }, more).window(), /Nothing left/);
  assert.match(board({ ...worked, watch: [wrap], todos: [me("x")] }).window(), /^2 things for you/);
});

test("the next step stays on its line beside something else, and isn't said twice", () => {
  assert.match(board({ next: "wait for Bob to confirm the budget", next_on: "wait", watch: [pr(7)] }).card(), /Waiting .*PR 7.*wait for Bob to confirm the budget/);
  assert.doesNotMatch(board({ next: "wait for PR #7", next_on: "wait", watch: [pr(7)] }).card(), /wait for PR #7/);
  assert.match(board({ next: "you pick the launch date", next_on: "me", todos: [me("look at PR #7")] }).card(), /For you you pick the launch date/);
  assert.doesNotMatch(board({ next: "等你合并 PR #7", next_on: "me", todos: [me("合并 PR #7")] }).card(), /等你合并/);
  const none = board({ next: "None.", next_on: "", sessions: [1] });
  assert.match(none.card(), /Claude next nothing/);
  assert.match(none.window(), /^Nothing open on it/);
});

test("the window's heading goes with its lines", () => {
  assert.match(board({}).window(), /^Nothing written on it yet/);
  assert.match(board({ todos: [{ state: "open", owner: "bob", text: "look" }] }).window(), /^Nothing for you now: it waits/);
  assert.match(board({ todos: [me("once PR #7 merges, x", { waits: "PR #7" })] }).window(), /^Nothing for you now: it waits/);
  assert.match(board({ todos: [me("x", { later: "2999-01-01" })] }).window(), /^Nothing for you now: the rest comes back/);
});

const row = (n, todo) => ({ url: `https://github.com/o/r/pull/${n}`, name: `PR o/r#${n}`, title: "t", head: "h", base: "main", why: "", tasks: [["T-1", "One", todo]] });
test("a Merge button goes with its todo, and names the commit and the branch", async () => {
  const b = board({ todos: [me("合入 PR #7")] }, { ui: { mode: "needs", merges: { prs: [row(7, "合入 PR #7"), row(8, "merge PR #8")] } } });
  assert.match(b.run("mergeBox()"), /pull\/7/);
  assert.doesNotMatch(b.run("mergeBox()"), /pull\/8/, "its todo is ticked");
  assert.strictEqual(board({ todos: [me("合入 PR #7")] }, { aside: true, ui: { merges: { prs: [row(7, "合入 PR #7")] } } }).run("mergeBox()"), "", "put aside");
  await b.run('mergePR("https://github.com/o/r/pull/7", "h", "main")');
  assert.deepStrictEqual(JSON.parse(JSON.stringify(b.sent[0])), ["merge", { url: "https://github.com/o/r/pull/7", head: "h", base: "main" }]);
});

test("an answer from before a merge doesn't bring the PR back, and one that never comes doesn't stop the looks", async () => {
  const waiting = [];
  const b = board({ todos: [me("merge PR #7")] }, { ui: { mode: "needs", merges: { prs: [row(7, "merge PR #7")] } }, api: (op) => (op === "merges" ? new Promise((r) => waiting.push(r)) : { name: "PR", base: "main" }) });
  const old = b.run("loadMerges(true)");
  await b.run('mergePR("https://github.com/o/r/pull/7", "h", "main")');
  waiting[0]({ prs: [row(7, "merge PR #7")] });
  await old;
  assert.strictEqual(b.g.ui.merges.prs.length, 0);
  b.g.ui.mergesBusy = Date.now() - 100000;
  b.run("loadMerges()");
  assert.strictEqual(waiting.length, 3, "asked again");
});

test("a note is filed once however often it is clicked, and its session starts once the board has the task", async () => {
  let filed = 0;
  const state = { read: false }, b = board({}, { board: state, noteMove: async () => { filed++; await new Promise((r) => setTimeout(r, 5)); return { state: "sorted", task: "T-1" }; } });
  await Promise.all([b.run('noteStart("N-1", { kind: "task" })'), b.run('noteStart("N-1", { kind: "task" })')]);
  assert.strictEqual(filed, 1);
  assert.deepStrictEqual(b.sent, [["launch", "T-1"]]);
});

test("an emptied wish isn't kept as it first was; Undo brings your words back", async () => {
  const b = board({}, { ui: { drafts: { "wish:P-1": "" } } });
  await b.run('wishDo("P-1", "keep")');
  assert.deepStrictEqual(b.sent, []);
  b.g.ui.drafts["wish:P-1"] = "mine";
  let undo;
  b.g.toast = (m, bad, f) => { undo = f || undo; };
  await b.run('wishDo("P-1", "keep")');
  await undo();
  assert.strictEqual(b.g.ui.drafts["wish:P-1"], "mine");
});
