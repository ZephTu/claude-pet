// A review waiting on its task's card to be posted on GitHub (Resources/pet/board/messages.js, mxReview), run
// with a stand-in for the rest of the board: its buttons, and what a click sends.
//   cd windows; node --test test/
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SRC = path.join(__dirname, "..", "..", "Resources", "pet", "board", "messages.js");
const draft = (more) => ({ id: "D-1", ch: "github", name: "o/r#1", to: { url: "https://github.com/o/r/pull/1" }, body: "Fix <a>.", state: "draft", task: "T-1", by: "session", suggested: "REQUEST_CHANGES", commit: "abcdef0123456", ...more });

function board(d, { on = false, behind = 0, gone = false } = {}) {
  const sent = [], toasts = [];
  const g = {
    LANG: "en", T: (en) => en, TM: (en) => en, esc: (s) => String(s).replace(/</g, "&lt;").replace(/"/g, "&quot;"), list: (x) => (Array.isArray(x) ? x : []), webHref: (u) => u,
    ui: { drafts: {}, readNo: 1, board: {} }, secId: () => "T-0", taskById: (id) => ({ id }), clipText: (s) => s, reviews: () => ({ prs: [{ key: "O/r#1", behind, gone }] }),
    setInterval() {}, setTimeout, clearTimeout, document: { querySelectorAll: () => [], addEventListener() {} }, saveDrafts() {}, render() {}, refresh: async () => {},
    toast: (m, bad) => toasts.push([m, Boolean(bad)]), apiObj: async (op, b) => { sent.push([op, { ...b }]); return { state: "queued", send_at: Date.now() / 1000 + 8 }; },
  };
  vm.createContext(g);
  vm.runInContext(fs.readFileSync(SRC, "utf8"), g);
  g.V = JSON.stringify({ on, convs: [], drafts: d ? [d] : [], sent: [], dropped: [] });
  vm.runInContext("takeMessages(V, 1)", g);
  const run = (code) => vm.runInContext(code, g);
  return { g, sent, toasts, run, html: () => run("mxOfTask({ id: 'T-1' }).map((d) => mxDraft(d, true)).join('')") };
}
const buttons = (h) => [...h.matchAll(/<button class="btn small ([a-z]*)" data-action="mx-send" data-verdict="([A-Z_]+)"[^>]*>([^<]*)/g)].map((m) => [m[2], m[1], m[3]]);

test("it shows with Messages off: the outcome, the commit, the text, the session's word first", () => {
  const h = board(draft()).html();
  assert.match(h, /Outcome: change it first/);
  assert.match(h, /<code>abcdef012<\/code>/);
  assert.match(h, /<textarea[^>]*>Fix &lt;a>\.<\/textarea>/);
  assert.deepStrictEqual(buttons(h), [["REQUEST_CHANGES", "primary", "Request changes (recommended)"], ["COMMENT", "", "Comment only"]]);
  assert.match(h, /mx-drop[^>]*>Don't post/);
  assert.doesNotMatch(h, /pushed/);
  assert.strictEqual(board(draft({ ch: "jira" })).html(), "", "others need the page on");
});

test("it opens the conversation the review was written in, unless that is on show", () => {
  const b = board(draft({ session: "s-1" }));
  assert.match(b.html(), /data-action="mx-how" data-task="T-1" data-session="s-1">See how it was reviewed/);
  Object.assign(b.g.ui, { drawer: "T-1", conv: { sid: "s-1" } });
  assert.doesNotMatch(b.html(), /mx-how/);
  b.g.ui.conv.sid = "s-2";
  assert.match(b.html(), /mx-how/);
  assert.doesNotMatch(board(draft()).html(), /mx-how/);
});

test("approving is offered only when the session says so", () => {
  assert.deepStrictEqual(buttons(board(draft({ suggested: "APPROVE" })).html()).map((b) => b[0]), ["APPROVE", "COMMENT"]);
  assert.deepStrictEqual(buttons(board(draft({ suggested: "COMMENT" })).html()).map((b) => b[0]), ["COMMENT", "REQUEST_CHANGES"]);
});

test("commits pushed since are said above the text; so is what went wrong", () => {
  assert.match(board(draft(), { behind: 2 }).html(), /pushed 2 commits since/);
  assert.match(board(draft(), { behind: 2, gone: true }).html(), /no longer in it/);
  assert.match(board(draft({ err: { kind: "unsure", text: "EOF" } })).html(), /before GitHub answered/);
});

test("a click sends the text on screen and that button's verdict", async () => {
  const b = board(draft());
  const card = { querySelector: (s) => (s === "textarea" ? { value: "As I typed it" } : null) };
  b.g.EL = { closest: () => card, dataset: { action: "mx-send", id: "D-1", name: "o/r#1", ch: "github", verdict: "COMMENT" } };
  await b.run("messagesAction(EL.dataset, EL)");
  assert.deepStrictEqual(b.sent, [["message", { do: "queue", id: "D-1", text: "As I typed it", shown: "o/r#1", verdict: "COMMENT" }]]);
});

test("on its way out it says how, and can be taken back", () => {
  const h = board(draft({ state: "queued", verdict: "COMMENT", send_at: Date.now() / 1000 + 8 })).html();
  assert.match(h, /mx-undo.*comment only/s);
  assert.doesNotMatch(h, /textarea/);
});
