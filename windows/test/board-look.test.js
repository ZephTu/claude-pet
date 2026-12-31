// What the secretary proposes (Resources/pet/board/look.js), run with a stand-in for the rest of the board.
//   cd windows; node --test test/
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SRC = path.join(__dirname, "..", "..", "Resources", "pet", "board", "look.js");

function board(items, fail) {
  const did = [];
  const g = {
    T: (en) => en, esc: String, list: (x) => x || [], ui: { board: { look: { items } }, drafts: {}, handing: new Set() }, toast: () => {}, refresh: async () => {}, render() {},
    apiObj: async (op, b) => { if (fail) throw new Error("no"); did.push([op, b.action, b.id]); return {}; },
    openDrawer: (id) => did.push(["open", id]),
    openTaskAt: () => { throw new Error("needs a session"); },
  };
  vm.createContext(g);
  vm.runInContext(fs.readFileSync(SRC, "utf8"), g);
  return { did, go: (id) => vm.runInContext(`lookGo(${JSON.stringify(id)})`, g) };
}
const item = { id: "L1", status: "new", title: "Open it", why: "Closed", facts: [{ text: "x", task: "" }], do: { kind: "open", task: "T-1" } };

test("opening a task records it and opens its window, which needs no session", async () => {
  const b = board([item]);
  await b.go("L1");
  assert.deepStrictEqual(b.did, [["look-do", "take", "L1"], ["open", "T-1"]]);
});

test("one that couldn't be recorded opens nothing", async () => {
  const b = board([item], true);
  await b.go("L1");
  assert.deepStrictEqual(b.did, []);
});
