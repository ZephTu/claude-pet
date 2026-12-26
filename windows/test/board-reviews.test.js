// The duty officer's review queue on the Helpers page (Resources/pet/board/reviews.js), run with a
// stand-in for the rest of the board: which buttons a PR gets, and what each sends.
//   cd windows; node --test test/
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SRC = path.join(__dirname, "..", "..", "Resources", "pet", "board", "reviews.js");
const row = (n, group, more) => ({ key: `o/r#${n}`, url: `https://github.com/o/r/pull/${n}`, title: `PR <${n}>`, author: "Ann", group, added: 5, deleted: 1, ...more });

function board(prs, { duty = {}, reply = {}, enabled = true, runner = true, waits = [] } = {}) {
  const sent = [], toasts = [], copied = [];
  const g = {
    LANG: "en", T: (en) => en, esc: (s) => String(s).replace(/</g, "&lt;").replace(/"/g, "&quot;"), list: (x) => (Array.isArray(x) ? x : []),
    ui: { board: { reviews: { at: "2026-01-01T00:00:00Z", prs, count: 2, duties: [{ name: "team", today: 1, repos: ["o/r"], run: true, ask_over: 1000, per_day: 6, ...duty }] } } },
    jui: { data: { runner } }, intakeJob: () => ({ enabled, runs: [] }), lastReal: () => null, isFail: () => false, ago: () => "1m ago", dayWord: (d) => d, localDate: (d) => d,
    taskById: (id) => ({ id }), watched: () => waits, wakeButton: (t, w) => `<wake ${t.id}>`, relId: (id) => id, webHref: (u) => u,
    projectByName: () => ({ name: "team", title: "Team", intake: {} }), hpHead: (t, n) => `<h>${t} ${n ?? ""}</h>`, hpNote: (t) => `<note>${t}</note>`, hpRow: (a, b, c) => `<row>${a}|${b}|${c}</row>`,
    hpSwitch: (l, on, act) => `<sw ${on} ${act}>`, render() {}, refresh() {}, toast: (m, bad) => toasts.push([m, Boolean(bad)]), copyText: async (t) => copied.push(t),
    api: async (op, b) => { sent.push([op, b && { ...b }]); if (reply.error) throw new Error(reply.error); },
    apiObj: async (op, b) => { sent.push([op, { ...b }]); return reply; }, startSession: async (op, b) => { sent.push([op, { ...b }]); return reply; },
  };
  vm.createContext(g);
  vm.runInContext(fs.readFileSync(SRC, "utf8"), g);
  return { sent, toasts, copied, html: () => vm.runInContext("reviewPanel()", g), g, count: () => vm.runInContext("reviewCount()", g) };
}
const make = (...a) => { const b = board(...a); b.act = vm.runInContext("reviewAction", b.g); return b; };

test("each PR has the button for whose move it is", () => {
  const h = make([
    row(1, "yours", { why: "answer", task: "T-1" }), row(2, "yours", { why: "again", commits: 2, replied: 1, at: "d" }), row(3, "yours", { why: "first", held: "big" }),
    row(4, "looking", { task: "T-4" }), row(5, "author", { mine: "d", nudge: "may" }), row(6, "author", { mine: "d" }), row(7, "author", { mine: "d", nudge: "open" }), row(8, "left"),
  ]).html();
  const of = (n) => h.split('<div class="hp-row').find((x) => x.includes(`#${n}</a>`));
  assert.match(of(1), /data-action="goto" data-task="T-1">See its findings/);
  assert.match(of(2), /2 new commits, the author answered/);
  assert.match(of(2), /rv-start"[^>]*>Look again/);
  assert.match(of(3), /more than 1000 lines/);
  assert.match(of(3), /rv-start"[^>]*>Look at it.*rv-leave/s);
  assert.match(of(3), /PR &lt;3>/);
  assert.match(of(4), /Open the card/);
  assert.match(of(5), /rv-nudge/);
  assert.doesNotMatch(of(6), /<button/);
  assert.match(of(7), /Draft in Messages/);
  assert.strictEqual(of(8), undefined);
  assert.match(h, /1 left alone/);
});

test("news on a PR a card follows: its own button wakes that session", () => {
  const w = { kind: "wait", key: "https://github.com/o/r/pull/2" };
  const h = make([row(2, "yours", { why: "again", commits: 1, task: "T-2" })], { waits: [w] }).html();
  assert.match(h, /<wake T-2>/);
  assert.doesNotMatch(h, /rv-start/);
});

test("the buttons send their PR and nothing else", async () => {
  const b = make([row(1, "yours", { why: "first" })], { reply: { task: "T-9" } });
  await b.act({ action: "rv-start", key: "o/r#1" });
  await b.act({ action: "rv-leave", key: "o/r#1" });
  await b.act({ action: "rv-set", p: "team", k: "per_day", v: "7" });
  await b.act({ action: "rv-scan" });
  assert.deepStrictEqual(b.sent, [["review-do", { action: "start", key: "o/r#1", lang: "en" }], ["review-do", { action: "leave", key: "o/r#1" }],
    ["review-do", { action: "set", key: "team", set: "per_day=7" }], ["intake-job-now", undefined]]);
  assert.match(b.toasts[0][0], /^T-9/);
});

test("a reminder is a draft, or on the clipboard with Messages off; an error is shown", async () => {
  const on = make([], { reply: { draft: "D-1" } }), off = make([], { reply: { text: "Hi Ann" } }), bad = make([], { reply: { error: "boom" } });
  await on.act({ action: "rv-nudge", key: "o/r#1" });
  await off.act({ action: "rv-nudge", key: "o/r#1" });
  await bad.act({ action: "rv-leave", key: "o/r#1" });
  assert.match(on.toasts[0][0], /nothing is sent/);
  assert.deepStrictEqual(off.copied, ["Hi Ann"]);
  assert.deepStrictEqual(bad.toasts, [["boom", true]]);
});

test("without a job runner: scans go straight to hq, and there is no switch; a paused scan isn't counted", async () => {
  const b = make([], { runner: false });
  await b.act({ action: "rv-scan" });
  assert.deepStrictEqual(b.sent, [["review-do", { action: "scan" }]]);
  assert.doesNotMatch(b.html(), /p-intake-job|week's quota/);
  assert.match(make([]).html(), /1 today.*week's quota/s);
  assert.strictEqual(make([]).count(), 2);
  assert.strictEqual(make([], { enabled: false }).count(), 0);
});

test("first looks off: their limits aren't shown", () => {
  assert.match(make([]).html(), /At most this many a day/);
  assert.doesNotMatch(make([], { duty: { run: false } }).html(), /At most this many a day/);
});

test("what it remembers: a proposal asks, a rule can be forgotten, and each button says which", async () => {
  const b = make([], { duty: { proposed: [{ id: "M-3", text: "Merge <main> first", from: "o/r#1", task: "T-1" }], memory: [{ text: "Say \"must\" once" }] } }), h = b.html();
  assert.match(h, /Merge &lt;main> first\|From o\/r#1 · T-1\|.*rv-remember" data-key="M-3".*rv-decline" data-key="M-3"/);
  assert.match(h, /Remembered\|.*rv-forget" data-key="team" data-set="Say &quot;must&quot; once"/);
  await b.act({ action: "rv-remember", key: "M-3" });
  await b.act({ action: "rv-forget", key: "team", set: "Say \"must\" once" });
  assert.deepStrictEqual(b.sent, [["review-do", { action: "remember", key: "M-3" }], ["review-do", { action: "forget", key: "team", set: "Say \"must\" once" }]]);
  assert.match(make([]).html(), /Nothing yet/);
});
