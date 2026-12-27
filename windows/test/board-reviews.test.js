// The To review page and the duty officer's review settings (Resources/pet/board/reviews.js), run with a
// stand-in for the rest of the board: what is on the page, which buttons a row gets, and what each sends.
//   cd windows; node --test test/
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SRC = path.join(__dirname, "..", "..", "Resources", "pet", "board", "reviews.js");
const row = (n, group, more) => ({ key: `o/r#${n}`, url: `https://github.com/o/r/pull/${n}`, title: `PR <${n}>`, author: "Ann", group, added: 5, deleted: 1, ...more });

function board(prs, { duty = {}, reply = {}, enabled = true, runner = true, waits = [], tasks = [], focus = [], parked = [] } = {}) {
  const sent = [], toasts = [], copied = [];
  const g = {
    LANG: "en", T: (en) => en, esc: (s) => String(s).replace(/</g, "&lt;").replace(/"/g, "&quot;"), list: (x) => (Array.isArray(x) ? x : []),
    ui: { board: { reviews: { at: "2026-01-01T00:00:00Z", prs, count: 2, duties: [{ name: "team", today: 1, repos: ["o/r"], run: true, ask_over: 1000, per_day: 6, ...duty }] } } },
    jui: { data: { runner } }, intakeJob: () => ({ enabled, runs: [] }), lastReal: () => null, isFail: () => false, ago: () => "1m ago", dayWord: (d) => d, localDate: (d) => d,
    tasks: () => tasks, taskById: (id) => tasks.find((t) => t.id === id) || { id }, focusIds: () => focus, parkedOf: (t) => parked.includes(t.id), toReview: (t) => Boolean(t.review) && !focus.includes(t.id) && !parked.includes(t.id),
    filterText: () => "", taskMatches: () => true, lane: (t) => t.lane, openAsks: () => [], waitNews: () => [], untold: (w) => Boolean(w.event), waitsOn: () => true, waitWords: (w) => ["run", w.event.words], draft: () => "", saveDrafts() {}, focusWant: (id) => sent.push(["want", id]), $: () => null,
    watched: () => waits, wakeButton: (t, w) => `<wake ${t.id}>`, relId: (id) => id, webHref: (u) => u,
    projectByName: () => ({ name: "team", title: "Team", intake: {} }), hpHead: (t, n) => `<h>${t} ${n ?? ""}</h>`, hpNote: (t) => `<note>${t}</note>`, hpRow: (a, b, c) => `<row>${a}|${b}|${c}</row>`,
    hpSwitch: (l, on, act) => `<sw ${on} ${act}>`, render() {}, refresh() {}, toast: (m, bad) => toasts.push([m, Boolean(bad)]), copyText: async (t) => copied.push(t),
    mxWhen: () => "16:40", mxPlain: (s) => s.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1"), clipText: (s, n) => s.slice(0, n), handOff: async (...a) => { sent.push(["handOff", a[0].id, a[1], a[2], a[3], a[5]]); return { session: "s" }; },
    api: async (op, b) => { sent.push([op, b && { ...b }]); if (reply.error) throw new Error(reply.error); },
    apiObj: async (op, b) => { sent.push([op, { ...b }]); return reply; }, startSession: async (op, b) => { sent.push([op, { ...b }]); return reply; },
  };
  vm.createContext(g);
  vm.runInContext(fs.readFileSync(SRC, "utf8"), g);
  return { sent, toasts, copied, html: () => vm.runInContext("reviewPanel()", g), page: () => vm.runInContext("renderReviews()", g), g, count: () => vm.runInContext("reviewItems().yours", g) };
}
const make = (...a) => { const b = board(...a); b.act = vm.runInContext("reviewAction", b.g); return b; };

test("each PR has the button for whose move it is", () => {
  const h = make([
    row(1, "yours", { why: "answer", task: "T-1" }), row(2, "yours", { why: "again", commits: 2, replied: 1, at: "d" }), row(3, "yours", { why: "first", held: "big" }),
    row(4, "looking", { task: "T-4" }), row(5, "author", { mine: "d", nudge: "may" }), row(6, "author", { mine: "d" }), row(7, "author", { mine: "d", nudge: "open" }), row(8, "left"),
  ]).page();
  const of = (n) => h.split('<div class="hp-row').find((x) => x.includes(`#${n}</a>`));
  assert.match(of(1), /data-action="goto" data-task="T-1">See its findings/);
  assert.match(of(2), /2 new commits, the author answered/);
  assert.match(of(2), /rv-check"[^>]*>Look again/);
  assert.match(of(3), /more than 1000 lines/);
  assert.match(of(3), /rv-start"[^>]*>Look at it.*rv-leave/s);
  assert.match(of(3), /PR &lt;3>/);
  assert.match(of(4), /Open the card/);
  assert.match(of(5), /rv-nudge/);
  assert.match(of(6), /rv-check"[^>]*>Look again/);
  assert.doesNotMatch(of(6), /rv-nudge|Open the card/);
  assert.match(of(7), /Draft in Messages/);
  assert.strictEqual(of(8), undefined);
  assert.match(h, /1 left alone/);
  assert.match(of(3), /rv-today" data-key="o\/r#3"/);
});

test("waiting for the author: what the card says is new, else what they did since, else nothing", () => {
  const w = (n, event) => ({ kind: "wait", key: `https://github.com/o/r/pull/${n}`, event });
  const b = make([row(1, "author", { mine: "d", task: "T-1", nudge: "may", since: { commits: 2 } }), row(2, "author", { mine: "d", task: "T-2", since: { commits: 1, replied: 2 } }), row(3, "author", { mine: "d", task: "T-3", nudge: "may" })],
    { waits: [w(1, { words: "Still at it: <2> new commits" }), w(2), w(3)] });
  const of = (n) => b.page().split('<div class="hp-row').find((x) => x.includes(`#${n}</a>`));
  assert.match(of(1), /You last wrote d · Still at it: &lt;2> new commits/);
  assert.doesNotMatch(of(1), /since|rv-nudge/);
  assert.match(of(2), /You last wrote d; since then: 1 new commit, the author answered · T-2/);
  assert.match(of(3), /You last wrote d; nothing since/);
  assert.match(of(3), /rv-nudge/);
  b.g.waitsOn = () => false;       // nothing is looked at any more: what the card has may be old
  assert.match(of(1), /since then: 2 new commits/);
});

test("waiting for the author: the last word on Zulip, theirs or the user's", () => {
  const url = "https://z.example.com/#narrow/dm/7";
  const b = make([row(1, "author", { mine: "d", talk: { ts: 1, url, name: "Ann <A>" } }), row(2, "author", { mine: "d", since: { commits: 1 }, talk: { ts: 1, url, me: true, with: "Bo <B>" } }), row(3, "author", { mine: "d" })]);
  const of = (n) => b.page().split('<div class="hp-row').find((x) => x.includes(`#${n}</a>`));
  assert.match(of(1), /You last wrote on GitHub d; nothing there since · <a class="rv-talk" href="https:\/\/z\.example\.com\/#narrow\/dm\/7"[^>]*>Ann &lt;A> wrote on Zulip 16:40<\/a>/);
  assert.match(of(2), /You last wrote on GitHub d; since then: 1 new commit · <a [^>]*>You wrote on Zulip 16:40<\/a> \(Bo &lt;B>\)/);
  assert.match(of(3), /; nothing since/);
  assert.doesNotMatch(of(3), /Zulip/);
});

test("what somebody said on Zulip: their words on the row, and one click takes them to its session", async () => {
  const said = { conv: "dm:7", name: "Ann <A>", ts: 1, text: "[PR 1](https://x) please <look>", url: "https://z.example.com/#narrow/dm/7" };
  const prs = [row(1, "yours", { why: "said", task: "T-1", said }), row(2, "yours", { why: "said", said }), row(3, "author", { mine: "d", task: "T-3" }), row(4, "yours", { why: "again", commits: 1, task: "T-4", said })];
  const reply = { task: "T-1", text: "look again", prompt: "This session… look again" }, b = make(prs, { reply, waits: [{ kind: "wait", key: "https://github.com/o/r/pull/4", event: { words: "" } }] });
  const of = (n) => b.page().split('<div class="hp-row').find((x) => x.includes(`#${n}</a>`));
  assert.match(of(1), /Ann &lt;A> on Zulip, 16:40: <a href="https:\/\/z\.example\.com\/#narrow\/dm\/7"[^>]*>PR 1 please &lt;look></);
  for (const n of [1, 2, 3, 4]) assert.match(of(n), /rv-check"[^>]*>Look again/);
  for (const n of [1, 2]) assert.match(of(n), /rv-leave/);
  for (const n of [1, 3, 4]) assert.match(of(n), /data-action="goto"[^>]*>Open the card/);
  assert.doesNotMatch(of(2), /Open the card/);
  assert.doesNotMatch(of(4), /<wake/, "the session is to get their words too");
  assert.strictEqual(b.count(), 3);
  await b.act({ action: "rv-check", key: "o/r#1" });
  assert.deepStrictEqual(b.sent, [["review-do", { action: "check", key: "o/r#1", lang: "en" }], ["handOff", "T-1", "rv:o/r#1", "look again", "This session… look again", true]]);
  const lost = make(prs, { reply });
  lost.g.handOff = async () => undefined;
  await lost.act({ action: "rv-check", key: "o/r#1" });
  assert.deepStrictEqual(lost.sent.pop(), ["review-do", { action: "uncheck", key: "o/r#1" }]);
  const none = make(prs, { reply: { task: "T-9", session: "s" } });
  await none.act({ action: "rv-check", key: "o/r#2" });
  assert.strictEqual(none.sent.length, 1);
  assert.match(none.toasts[0][0], /T-9: a session has started/);
});

test("the filter box changes the rows, not the tab's number", () => {
  const b = make([row(1, "yours", { why: "first" }), row(2, "yours", { why: "first" })], { tasks: [{ id: "T-7", title: "Doc", review: "doc", lane: "ready", refs: [] }] });
  assert.strictEqual(b.count(), 3);
  b.g.filterText = () => "#2";
  b.g.taskMatches = () => false;
  assert.strictEqual(b.count(), 3);
  assert.match(b.page(), /#2<\/a>/);
  assert.doesNotMatch(b.page(), /#1<\/a>|T-7/);
});

test("news on a PR a card follows: its own button wakes that session", () => {
  const w = { kind: "wait", key: "https://github.com/o/r/pull/2" };
  const h = make([row(2, "yours", { why: "again", commits: 1, task: "T-2" })], { waits: [w] }).page();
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

test("without a job runner: scans go straight to hq, and there is no switch", async () => {
  const b = make([], { runner: false });
  await b.act({ action: "rv-scan" });
  assert.deepStrictEqual(b.sent, [["review-do", { action: "scan" }]]);
  assert.doesNotMatch(b.html(), /p-intake-job|week's quota/);
  assert.match(make([]).html(), /1 today.*week's quota/s);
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

test("one in line for its first look isn't the user's move, unless nothing will start it", () => {
  const prs = [row(1, "yours", { why: "first", held: "busy" }), row(2, "yours", { why: "first", held: "big" })];
  const on = make(prs), off = make(prs, { enabled: false });
  assert.strictEqual(on.count(), 1);
  assert.match(on.page(), /or will<\/b><span class="meta">1.*#1<.*Its turn comes/s);
  assert.strictEqual(off.count(), 2);
  assert.match(on.html(), /1 PR for you to look at/);
});

test("cards to review sit with the PRs; one in Focus or put aside is not on the page", () => {
  const doc = { id: "T-1", title: "The <plan>", review: "doc", lane: "ready", refs: ["Plan https://docs.example.com/1"] };
  const b = make([row(1, "yours", { why: "card", task: "T-4" }), row(2, "yours", { why: "card", task: "T-5" }), row(3, "yours", { why: "first" })], {
    tasks: [doc, { id: "T-2", title: "Numbers", review: "other", lane: "run" }, { id: "T-3", title: "Plan B", review: "doc", lane: "blocked" }, { id: "T-4", title: "x", review: "pr", lane: "ready" },
      { id: "T-5", title: "y", review: "pr", lane: "ready" }, { id: "T-6", title: "Mine", review: "", lane: "ready" }], focus: ["T-5"], parked: [] });
  const h = b.page();
  assert.strictEqual(b.count(), 3);                            // #1 (and not its card again), #3, the document
  assert.match(h, /The &lt;plan>/);
  assert.match(h, /data-action="link" data-url="https:\/\/docs.example.com\/1">Open the document/);
  assert.match(h, /drawer-status" data-task="T-1" data-s="done"/);
  assert.match(h, /or will<\/b>.*Numbers.*Waiting for the others<\/b>.*Plan B/s);
  assert.doesNotMatch(h, /#2<\/a>|Mine/);
  assert.match(h, /1 PR with a task that is in Focus/);
});

test("adding one, and putting one in Focus", async () => {
  const b = make([row(1, "yours", { why: "first" })], { reply: { task: "T-9", kind: "doc" } });
  await vm.runInContext("addReview", b.g)("  ");
  await vm.runInContext("addReview", b.g)(" https://docs.example.com/1 ");
  await b.act({ action: "rv-today", key: "o/r#1" });
  await b.act({ action: "rv-today", task: "T-3" });
  assert.deepStrictEqual(b.sent, [["review-do", { action: "add", key: "https://docs.example.com/1", lang: "en" }], ["review-do", { action: "card", key: "o/r#1", lang: "en" }], ["want", "T-9"], ["want", "T-3"]]);
  assert.match(b.toasts[0][0], /Paste a link/);
  assert.match(b.toasts[1][0], /Added: T-9/);
});
