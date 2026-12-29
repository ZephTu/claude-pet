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
    T: (en) => en, esc: (s) => String(s).replace(/</g, "&lt;").replace(/"/g, "&quot;"), ui: { board: { focus: { parked: {}, back: {}, max: 3, ...focus } }, drafts: {}, ...more.ui },
    tasks: () => tasks, taskById: (id) => tasks.find((t) => t.id === id), isOpen: (t) => !t.done, secId: () => "T-99", dayIn: day, dayWord: (d) => d, draft: (k) => g.ui.drafts[k] || "",
    watched: (t) => t.watched || [], myOpen: () => [], putOff: () => false, openAsks: (t) => t.asks || [], lane: (t) => t.lane || "ready", isRunning: () => false, questionUp: () => Boolean(more.asking),
    listed: () => tasks, taskMatches: () => true, filterText: () => "", showDoneToggle: () => "", filterNote: () => "", kcard: (t) => `<card ${t.id}>`, recentDone: () => false, LANE_NAME: { done: "Done" },
    $: () => box, render() {}, refresh: async () => {}, toast: (m, bad) => toasts.push([m, Boolean(bad)]), addReview: (id) => sent.push(["review", id]),
    api: async (op, b) => { sent.push([op, JSON.parse(JSON.stringify(b))]); }, act: async (op, b) => { sent.push([op, JSON.parse(JSON.stringify(b))]); },
  };
  vm.createContext(g);
  vm.runInContext(fs.readFileSync(SRC, "utf8"), g);
  const run = (js) => vm.runInContext(js, g);
  return { sent, toasts, box, g, run, act: run("todayAction"), html: () => run("renderToday()") };
}
const three = [{ id: "T-1", title: "One" }, { id: "T-2", title: "Two" }, { id: "T-3", title: "Three" }, { id: "T-4", title: "Four <b>" }];

test("a full Focus asks which task makes room; that one is put aside, the new one goes in", async () => {
  const b = board(three, { ids: ["T-1", "T-2", "T-3"] });
  await b.act({ action: "td-back", task: "T-4" });
  assert.deepStrictEqual(b.sent, []);
  assert.match(b.box.innerHTML, /3 are being pushed on already.*make room for “Four &lt;b>”.*td-swap" data-task="T-1"/s);
  await b.act({ action: "td-swap", task: "T-2" });
  assert.deepStrictEqual(b.sent, [["focus", { action: "park", tasks: ["T-2"], how: "hand", why: "swap" }], ["focus", { action: "add", tasks: ["T-4"] }]]);
  assert.strictEqual(b.box.hidden, true);
});

test("both, or neither; with room nothing is asked; a question on screen isn't replaced", async () => {
  const b = board(three, { ids: ["T-1", "T-2", "T-3"] });
  await b.act({ action: "td-back", task: "T-4" });
  await b.act({ action: "td-close" });
  assert.deepStrictEqual(b.sent, []);
  await b.act({ action: "td-back", task: "T-4" });
  await b.act({ action: "td-anyway" });
  assert.deepStrictEqual(b.sent, [["focus", { action: "add", tasks: ["T-4"] }]]);
  const room = board(three, { ids: ["T-1"] });
  await room.act({ action: "td-back", task: "T-4" });
  assert.deepStrictEqual(room.sent, [["focus", { action: "add", tasks: ["T-4"] }]]);
  const busy = board(three, { ids: ["T-1", "T-2", "T-3"] }, { asking: true });
  await busy.act({ action: "td-back", task: "T-4" });
  assert.ok(!busy.box.innerHTML && busy.toasts[0][1]);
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

test("a full Focus: the new one can be put aside instead, unless it is already", async () => {
  const b = board(three, { ids: ["T-1", "T-2", "T-3"] });
  await b.act({ action: "td-back", task: "T-4" });
  assert.match(b.box.innerHTML, /data-action="td-aside"/);
  await b.act({ action: "td-aside" });
  assert.deepStrictEqual(b.sent, [["focus", { action: "park", tasks: ["T-4"], how: "news" }]]);
  assert.strictEqual(b.box.hidden, true);
  const swap = board(three, { ids: ["T-1", "T-2", "T-3"] });
  await swap.act({ action: "td-back", task: "T-4" });
  swap.g.ui.fullAsk.busy = true;
  await swap.act({ action: "td-aside" });
  await swap.act({ action: "td-anyway" });
  assert.deepStrictEqual(swap.sent, []);
  const back = board(three, { ids: ["T-1", "T-2", "T-3"], parked: { "T-4": { how: "news", at: day(0) } } });
  await back.act({ action: "td-back", task: "T-4" });
  assert.doesNotMatch(back.box.innerHTML, /td-aside/);
});

test("the weekly look: those nothing will bring back, once a week", async () => {
  const pr = { kind: "pr" };
  const b = board([...three.slice(0, 3), { ...three[3], watched: [pr] }], { ids: [], parked: {
    "T-1": { how: "hand", at: day(-9) }, "T-2": { how: "hand", at: day(-20), asked: day(0) }, "T-3": { how: "news", at: day(-9) }, "T-4": { how: "news", at: day(-9) } } });
  const h = b.html();
  assert.match(h, /Still aside\? 2 with/);
  assert.match(h, /Put aside 2</);
  await b.act({ action: "td-keep" });
  assert.deepStrictEqual(b.sent, [["focus", { action: "keep", tasks: ["T-1", "T-3"] }]]);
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

test("the most at once goes 3, 4, 5 and round", async () => {
  for (const [max, next] of [[3, "4"], [4, "5"], [5, "3"]]) {
    const b = board(three, { ids: [], max });
    await b.act({ action: "td-max" });
    assert.deepStrictEqual(b.sent, [["focus", { action: "max", tasks: [next] }]]);
  }
});

test("opening one that came back says it was seen, once", async () => {
  const b = board(three, { ids: ["T-1"], back: { "T-1": { why: { en: "x", zh: "x" } } } });
  b.run('seenBack("T-1"); seenBack("T-1"); seenBack("T-2")');
  assert.deepStrictEqual(b.sent, [["focus", { action: "seen", tasks: ["T-1"] }]]);
});
