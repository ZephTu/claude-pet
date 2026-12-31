// Focus and what is put aside (Resources/pet/board/today.js), run with a stand-in for the rest of the board.
//   cd windows; node --test test/
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SRC = path.join(__dirname, "..", "..", "Resources", "pet", "board", "today.js");
const two = (n) => String(n).padStart(2, "0");
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`; };

function board(tasks, focus, more = {}) {
  const sent = [], toasts = [], box = { querySelector: () => ({ focus() {} }) };
  const g = {
    T: (en) => en, esc: (s) => String(s).replace(/</g, "&lt;").replace(/"/g, "&quot;"), ui: { board: { focus: { parked: {}, back: {}, ...focus } }, drafts: {}, ...more.ui },
    tasks: () => tasks, taskById: (id) => tasks.find((t) => t.id === id), isOpen: (t) => !t.done, secId: () => "T-99", dayIn: day, dayWord: (d) => d, draft: (k) => g.ui.drafts[k] || "",
    watched: (t) => t.watched || [], myOpen: () => [], putOff: () => false, openAsks: (t) => t.asks || [], lane: (t) => t.lane || "ready", isRunning: () => false, 
    listed: () => tasks, taskMatches: () => true, filterText: () => "", showDoneToggle: () => "", filterNote: () => "", recentDone: (t) => Boolean(t.done), doneAt: (t) => t.done || "",
    LANES: ["you", "run", "ready", "blocked"], HOT: 9e15, hotAct: (x) => x || 0, taskActivity: (t) => t.act, steady: (key, xs, cmp) => [...xs].sort((a, b) => cmp(a, b, () => 0)), owedIn: () => 0,
    focusDim: () => null, focusProjBar: () => "", laneCol: (l, xs, o) => `<lane ${l}${o.fold && !xs.length ? " slim" : ""}: ${xs.map((t) => t.id).join(" ")}>`,
    $: () => box, render() {}, refresh: async () => {}, toast: (m, bad) => toasts.push([m, Boolean(bad)]), addReview: (id) => sent.push(["review", id]),
    api: async (op, b) => { sent.push([op, JSON.parse(JSON.stringify(b))]); }, act: async (op, b) => { sent.push([op, JSON.parse(JSON.stringify(b))]); },
  };
  vm.createContext(g);
  vm.runInContext(fs.readFileSync(SRC, "utf8"), g);
  const run = (js) => vm.runInContext(js, g);
  return { sent, toasts, box, g, run, act: run("todayAction"), html: () => run("renderToday()") };
}
const three = [{ id: "T-1", title: "One" }, { id: "T-2", title: "Two" }, { id: "T-3", title: "Three" }, { id: "T-4", title: "Four <b>" }];

test("as many as you like, in four lanes; an empty one is a strip", async () => {
  const more = Array.from({ length: 9 }, (_, i) => ({ id: `T-1${i}`, title: "x", lane: "blocked" })), all = [...three.map((t, i) => ({ ...t, lane: ["ready", "you", "ready", "ready"][i] })), ...more];
  const b = board(all, { ids: all.slice(0, 3).concat(more).map((t) => t.id) });
  assert.match(b.html(), /12 tasks.*c4 fit.*46px.*<lane you: T-2><lane run slim: ><lane ready: T-1 T-3><lane blocked: T-10 T-11 .*T-18>/s);
  assert.doesNotMatch(b.html(), /at most|Put aside/);
  await b.act({ action: "td-back", task: "T-4" });
  assert.deepStrictEqual(b.sent, [["focus", { action: "add", tasks: ["T-4"] }]]);
  await b.act({ action: "td-back", task: "T-1" });
  assert.strictEqual(b.sent.length, 1);
});

test("one that came back is first in its lane, then the active ones, if so set; recently done is a fifth", () => {
  const ts = [{ id: "T-1", act: 1 }, { id: "T-2", act: 5 }, { id: "T-3" }, { id: "T-7", done: "2026-01-01" }, { id: "T-8", done: "2026-01-02" }], back = { "T-3": { why: { en: "x", zh: "x" } } };
  const b = board(ts, { ids: ["T-1", "T-2", "T-3"], back }, { ui: { activeFirst: true, showDone: true } });
  assert.match(b.html(), /c5 fit.*<lane ready: T-3 T-2 T-1>.*<lane done: T-8 T-7>/s);
  b.g.ui.activeFirst = false;
  assert.match(b.html(), /<lane ready: T-1 T-2 T-3>/, "your own order, untouched");
});

test("putting aside sends how, and a day only when it is one to come", async () => {
  const b = board(three, { ids: ["T-1"] });
  await b.act({ action: "td-park", task: "T-1", how: "news", day: "" });
  await b.act({ action: "td-park", task: "T-1", how: "date" });
  b.g.ui.drafts["parkday:T-1"] = day(0);
  await b.act({ action: "td-park", task: "T-1", how: "date" });
  b.g.ui.drafts["parkday:T-1"] = day(4);
  await b.act({ action: "td-park", task: "T-1", how: "date" });
  assert.deepStrictEqual(b.sent, [["focus", { action: "park", tasks: ["T-1"], how: "news" }], ["focus", { action: "park", tasks: ["T-1"], how: "date", until: day(4) }]]);
  assert.strictEqual(b.toasts.filter((t) => t[1]).length, 2);
});

test("a task outside Focus is put aside straight away; undo is hq's, which knows how it was", async () => {
  const b = board(three, { ids: ["T-1", "T-2"] }), undo = [];
  b.g.toast = (m, bad, back) => undo.push(back);
  await b.run("parkTask")("T-4", "hand");
  await undo[0]();
  assert.deepStrictEqual(b.sent, [["focus", { action: "park", tasks: ["T-4"], how: "hand" }], ["focus", { action: "undo", tasks: ["T-4"] }]]);
});

test("the menu: its own on a card and in the window; one put aside can be let go", async () => {
  const b = board([...three, { id: "T-5", title: "PR", review: "pr" }], { ids: ["T-1"], parked: { "T-3": { how: "hand", at: day(0) } } }, { ui: { dateMenu: "park|card|T-3" } });
  const menu = (id, place) => b.run(`parkMenu(taskById("${id}"), "${place}")`);
  assert.match(menu("T-3", "card|"), /td-park on".*You take it back yourself.*data-action="td-unpark" data-task="T-3"/s);
  assert.doesNotMatch(menu("T-3", "win|"), /role="menu"/);
  b.g.ui.dateMenu = "park|card|T-5";
  assert.doesNotMatch(menu("T-5", "card|"), /td-unpark|td-review/);
  await b.act({ action: "td-unpark", task: "T-3" });
  assert.deepStrictEqual(b.sent, [["focus", { action: "remove", tasks: ["T-3"] }]]);
});

test("the weekly look: those nothing will bring back, once a week", async () => {
  const pr = { kind: "pr" };
  const b = board([...three.slice(0, 3), { ...three[3], watched: [pr] }], { ids: [], parked: {
    "T-1": { how: "hand", at: day(-9) }, "T-2": { how: "hand", at: day(-20), asked: day(0) }, "T-3": { how: "news", at: day(-9) }, "T-4": { how: "news", at: day(-9) } } });
  assert.doesNotMatch(b.html(), /td-keep/);
  b.g.ui.asideOpen = true;
  const h = b.html();
  assert.match(h, /Still aside\? 2 with/);
  assert.match(h, /Put aside 4<.*2 to go through this week/s);
  await b.act({ action: "td-keep" });
  assert.deepStrictEqual(b.sent, [["focus", { action: "keep", tasks: ["T-1", "T-3"] }]]);
});

test("a search finds one put aside, the ones due for the weekly look too", () => {
  const b = board(three, { ids: ["T-1"], parked: { "T-2": { how: "hand", at: day(-9) }, "T-3": { how: "hand", at: day(-9) } } });
  b.g.filterText = () => "two";
  b.g.taskMatches = (t) => t.title === "Two";
  const fold = b.html().split("td-box")[1];
  assert.match(fold, /aria-expanded="true".*Still aside\? 2 with.*Two/s);
  assert.doesNotMatch(fold, /Three/);
  b.g.taskMatches = () => false;
  assert.match(b.html(), /aria-expanded="false"/);
});

test("what counts as waiting for the user leaves out what is aside or to be reviewed", () => {
  const b = board([...three, { id: "T-5", title: "Doc", review: "doc" }, { id: "T-6", title: "PR", review: "pr" }, { id: "T-99", title: "Secretary" }], { ids: ["T-1", "T-6"], parked: { "T-2": { how: "news", at: day(0) } } });
  const ids = (js) => Array.from(b.run(js), (t) => t.id);
  assert.deepStrictEqual(ids("askTasks()"), ["T-1", "T-3", "T-4", "T-6", "T-99"]);
  assert.deepStrictEqual(ids("todoTasks()"), ["T-1", "T-6", "T-99"]);
  assert.deepStrictEqual(ids("strayTasks()"), ["T-3", "T-4"]);
});

test("a question asked after its task was put aside counts, and the row says so; one from before doesn't", () => {
  const ask = (n) => [{ id: "T-1.1", ts: new Date(Date.now() + n * 60000).toISOString() }], at = new Date().toISOString();
  const b = board([{ ...three[0], asks: ask(5) }, { ...three[1], asks: ask(-5) }, { ...three[2], asks: ask(-5).map((a) => ({ ...a, snoozed_until: new Date(Date.now() + 60000).toISOString() })) }],
    { ids: [], parked: { "T-1": { how: "hand", at }, "T-2": { how: "hand", at }, "T-3": { how: "hand", at } } });
  assert.deepStrictEqual(Array.from(b.run("askTasks()"), (t) => t.id), ["T-1", "T-3"]);
  assert.deepStrictEqual(Array.from(b.run("inPlay()"), (t) => t.id), []);
  b.g.ui.asideOpen = true;
  assert.strictEqual(b.html().split("asks you something").length, 3);
});

test("opening one that came back says it was seen, once", async () => {
  const b = board(three, { ids: ["T-1"], back: { "T-1": { why: { en: "x", zh: "x" } } } });
  b.run('seenBack("T-1"); seenBack("T-1"); seenBack("T-2")');
  assert.deepStrictEqual(b.sent, [["focus", { action: "seen", tasks: ["T-1"] }]]);
});
