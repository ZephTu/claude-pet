// "Waiting for" in the task window (Resources/pet/board/settle.js), with the board around it faked.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SRC = path.join(__dirname, "..", "..", "Resources", "pet", "board", "settle.js");

function board(watch, open = true) {
  const g = {
    console, Date, Math, JSON, ui: { adding: new Set(), drafts: {} }, T: (en) => en, esc: (s) => String(s), list: (x) => x || [], pref: (k, d) => d,
    isOpen: () => open, draft: () => "", webHref: (u) => u, liveFor: () => [], earlierSessions: () => [], taskById: () => null, tasks: () => [], inPlay: () => [],
    secId: () => "", relId: (x) => x, dismissBtn: () => "<dismiss>", ago: () => "1h ago", dayWord: (d) => d, daysTo: () => 0,
  };
  vm.createContext(g);
  vm.runInContext(fs.readFileSync(SRC, "utf8"), g);
  g.TASK = { id: "T-1", watch };
  return { g, html: () => vm.runInContext("watchSection(TASK)", g), card: () => vm.runInContext("watchOnCard(TASK, 9)", g) };
}
const pr = (n, state, status) => ({ kind: "pr", key: `o/r#${n}`, url: `https://github.com/o/r/pull/${n}`, name: `PR ${n}`, state,
  ...(status ? { event: { state, status, id: `e${n}`, at: "2026-01-05T09:00:00Z", sent: "2026-01-05T09:00:00Z" } } : {}) });
const count = (h) => (h.match(/<span class="meta">(\d+)</) || [])[1];

test("what was told of its result isn't counted: one line, opened by a click, with nothing to stop", () => {
  const b = board([pr(1, "done", "sent"), pr(2, "running"), pr(3, "failed", "sent"), pr(4, "done", "new")]);
  const h = b.html();
  assert.strictEqual(count(h), "2");
  assert.match(h, /aria-expanded="false">▸ 2 with a result, gone by themselves after 3 days/);
  assert.doesNotMatch(h, /PR 1<|PR 3</);
  assert.strictEqual((h.match(/watch-drop/g) || []).length, 2);
  b.g.ui.watchPast = "T-1";
  const all = b.html();
  assert.match(all, /PR 1<[^]*PR 3</);
  assert.strictEqual((all.match(/watch-drop/g) || []).length, 2, "still only those waited for");
  assert.match(all, /Its session was told/);
  assert.doesNotMatch(b.card(), /PR 1<|PR 3</);
});

test("merged, while its todo waits for another PR too: not told yet, so not folded", () => {
  const b = board([pr(1, "done"), pr(2, "running")]);
  assert.strictEqual(count(b.html()), "2");
  assert.doesNotMatch(b.html(), /with a result/);
  assert.doesNotMatch(b.card(), /PR 1</);
});

test("one told that it is late is still waited for", () => {
  const late = { ...pr(1, "running"), event: { state: "late", status: "sent", id: "e", at: "2026-01-05T09:00:00Z" } };
  const h = board([late]).html();
  assert.strictEqual(count(h), "1");
  assert.doesNotMatch(h, /with a result/);
});

test("all told: no number, and nothing waited for", () => {
  const h = board([pr(1, "done", "sent")]).html();
  assert.strictEqual(count(h), undefined);
  assert.match(h, /Waiting for nothing/);
  assert.match(h, /1 with a result, gone by itself/);
  const closed = board([pr(1, "done", "sent")], false).html();
  assert.match(closed, /1 with a result/);
  assert.doesNotMatch(closed, /Waiting for nothing/, "a closed task");
  assert.strictEqual(board([], false).html(), "");
});
