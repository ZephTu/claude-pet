// A message drafted on a task's card (Resources/pet/board/messages.js, mxDraft): sent from here, or copied and
// said to be sent; and what its block in the conversation says. Run with a stand-in for the rest of the board.
//   cd windows; node --test test/
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SRC = path.join(__dirname, "..", "..", "Resources", "pet", "board", "messages.js");
const draft = (more) => ({ id: "D-1", name: "Ann Lee", to: { type: "dm", ids: [7] }, body: "Hi.", state: "draft", task: "T-1", by: "session", was: "h:Hi.", ...more });

function board(view) {
  const sent = [], toasts = [];
  const g = {
    LANG: "en", T: (en) => en, TM: (en) => en, esc: (s) => String(s).replace(/</g, "&lt;").replace(/"/g, "&quot;"), list: (x) => (Array.isArray(x) ? x : []), webHref: (u) => u,
    ui: { drafts: {}, readNo: 1, board: {} }, secId: () => "T-0", taskById: (id) => ({ id }), hashText: (s) => `h:${s}`,
    setInterval() {}, setTimeout, clearTimeout, document: { querySelectorAll: () => [], getElementById: () => null, addEventListener() {} }, saveDrafts() {}, render() {}, revealTask() {}, refresh: async () => {},
    toast: (m, bad, undo) => toasts.push([m, Boolean(bad), undo]), apiObj: async (op, b) => { sent.push([b.do || op, b.id]); return {}; },
  };
  vm.createContext(g);
  vm.runInContext(fs.readFileSync(SRC, "utf8"), g);
  g.V = JSON.stringify({ on: true, convs: [], handled: [], drafts: [], sent: [], dropped: [], ...view });
  vm.runInContext("takeMessages(V, 1)", g);
  const run = (code) => vm.runInContext(code, g);
  return { g, sent, toasts, run, card: () => run("mxDraft(mx.v.drafts[0], true)"), block: (via, to = "Ann Lee", body = "Hi.") => run(`mxBlockState(${JSON.stringify(via)}, ${JSON.stringify(to)}, "", ${JSON.stringify(body)})`) };
}
const actions = (h) => [...h.matchAll(/<button class="btn small ([a-z]*)[^"]*" data-action="(mx-[a-z]+)"/g)].map((m) => `${m[2]}${m[1] === "primary" ? "*" : ""}`);

test("a message can be sent, copied, or said to be sent already", () => {
  assert.deepStrictEqual(actions(board({ drafts: [draft()] }).card()), ["mx-drop", "mx-send*", "mx-mailed", "mx-copy"]);
  assert.deepStrictEqual(actions(board({ drafts: [draft({ ch: "jira", name: "AB-7", to: null, err: { kind: "who", text: "x" } })] }).card()), ["mx-drop", "mx-send*", "mx-mailed", "mx-copy"]);
  assert.deepStrictEqual(actions(board({ drafts: [draft({ ch: "email", to: null })] }).card()), ["mx-drop", "mx-mail*", "mx-mailed", "mx-copy"]);
});

test("for a channel HQ can't send to there is no Send, and its name is shown as text", () => {
  const b = board({ drafts: [draft({ ch: "other", via: "Sl<ack", to: null })] }), h = b.card();
  assert.deepStrictEqual(actions(h), ["mx-drop", "mx-copy*", "mx-mailed"]);
  assert.strictEqual(b.sent.length, 0, "there is nothing to look up for it");
  assert.match(h, /HQ can't send to Sl&lt;ack/);
  assert.doesNotMatch(h, /<ack|mxto:/);
});

test("Already sent is recorded, and can be undone", async () => {
  const b = board({ drafts: [draft()] });
  await b.run('messagesAction({ action: "mx-mailed", id: "D-1" }, null)');
  assert.deepStrictEqual(b.sent.at(-1), ["mailed", "D-1"]);
  const [said, bad, undo] = b.toasts.at(-1), n = b.sent.length;
  assert.ok(/as sent/.test(said) && !bad);
  await undo();
  assert.deepStrictEqual(b.sent.slice(n), [["restore", "D-1"]]);
});

test("the block in the conversation says what became of it", () => {
  assert.match(board({ sent: [draft({ state: "sent", ended: "2026-01-05T10:00:00Z", hand: true })] }).block("Zulip"), /sent by you/);
  assert.match(board({ dropped: [draft({ state: "dropped", again: "D-0" })] }).block("Zulip"), /You had sent the version before.*data-action="mx-again" data-id="D-1"/);
  assert.match(board({ drafts: [draft({ ch: "other", via: "Slack", to: null })] }).block("slack"), /Not sent/);
  assert.match(board({ drafts: [draft({ ch: "other", via: "GitHub", to: null })] }).block("GitHub"), /Not sent/);
  assert.strictEqual(board({ drafts: [draft({ ch: "other", via: "Slack", to: null })] }).block("Teams"), "");
  assert.strictEqual(board({ drafts: [draft()] }).block(""), "");
});

test("what was sent today lists a comment with no link", () => {
  const b = board({ sent: [draft({ state: "sent", ch: "jira", name: "AB-7", to: null, hand: true, ended: new Date().toISOString() })] });
  const box = { firstChild: null, innerHTML: "", querySelector: () => null, querySelectorAll: () => [] };
  Object.assign(b.g, { $: () => box, tasks: () => [], isOpen: () => true });
  Object.assign(b.g.ui, { filter: "" });
  b.run("mx.sentOpen = true; mxKeepBox = () => false; mxLoadPics = () => {}; renderMessages(true)");
  assert.match(box.innerHTML, /<span>Jira · AB-7<\/span>/);
});
