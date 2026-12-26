// The recurring-job form on a duty's page (Resources/pet/board/projects.js), run with a stand-in
// for the rest of the board: what each button sends, and what the form keeps.
//   cd windows; node --test test/
"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SRC = path.join(__dirname, "..", "..", "Resources", "pet", "board", "projects.js");
const job = (id, template, more) => ({ id, enabled: true, schedule: { kind: "weekly", hour: 8, minute: 30, days: [2] }, recur: { project: "team", template, start: true }, ...more });

function board(jobs) {
  const sent = [], toasts = [];
  const g = {
    window: {}, document: { querySelector: () => null, addEventListener() {} }, localStorage: { getItem: () => null, setItem() {} },
    console, setTimeout, clearTimeout,
    ui: { drafts: {}, board: { projects: [{ name: "team", kind: "duty", paths: ["/x"], templates: [{ name: "daily", todos: [] }, { name: "weekly", todos: [] }] }] } },
    jui: { data: { jobs } }, jlang: () => "en", jt: (k) => k, JT: { en: { days: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] } },
    pref: (k, d) => d, savePref() {}, T: (en) => en, esc: (s) => String(s), list: (x) => x || [],
    $: () => ({ addEventListener() {} }), projectByName: (n) => g.ui.board.projects.find((p) => p.name === n), render() {}, refresh: async () => {}, saveDrafts() {},
    draft: (k) => g.ui.drafts[k] || "", grabLaneScrolls() {}, toast: (m, bad) => toasts.push([m, Boolean(bad)]), scheduleText: () => "", jwhen: () => "",
    api: async (op, body) => { sent.push([op, JSON.parse(JSON.stringify(body))]); },
  };
  vm.createContext(g);
  vm.runInContext(fs.readFileSync(SRC, "utf8"), g);
  const at = (code) => vm.runInContext(code, g);
  return { g, sent, toasts, pui: at("pui"), act: at("projAction"), form: () => at("intake")(g.projectByName("team")) };
}

test("a job is changed in place, and stays on or paused as it is", async () => {
  const b = board([job("j1", "weekly", { enabled: false })]);
  await b.act({ action: "p-recur-edit", p: "team", id: "j1" });
  assert.match(b.form(), /value="weekly" selected/);
  b.g.ui.drafts["pre:team:time"] = "09:15";
  await b.act({ action: "p-recur-save", p: "team" });
  assert.deepStrictEqual(b.sent, [["recur-save", { id: "j1", project: "team", template: "weekly", schedule: { kind: "weekly", hour: 9, minute: 15, days: [2] }, start: true }]]);
  assert.strictEqual(b.pui.recur, null);
  assert.deepStrictEqual(Object.keys(b.g.ui.drafts), []);
});

test("one deleted meanwhile isn't made again; deleting it shuts its form", async () => {
  const b = board([job("j1", "weekly")]);
  await b.act({ action: "p-recur-edit", p: "team", id: "j1" });
  b.g.jui.data.jobs = [];
  await b.act({ action: "p-recur-save", p: "team" });
  assert.deepStrictEqual(b.sent, []);
  assert.strictEqual(b.toasts[0][1], true);
  assert.strictEqual(b.pui.recur, null);
  b.g.jui.data.jobs = [job("j2", "weekly")];
  await b.act({ action: "p-recur-edit", p: "team", id: "j2" });
  await b.act({ action: "p-job-del", id: "j2" });
  assert.strictEqual(b.pui.recur, null);
});

test("a job whose template is gone isn't put on another one unasked", async () => {
  const b = board([job("j1", "old")]);
  await b.act({ action: "p-recur-edit", p: "team", id: "j1" });
  assert.match(b.form(), /selected disabled>old \(gone\)/);
  await b.act({ action: "p-recur-save", p: "team" });
  assert.deepStrictEqual(b.sent, []);
  b.g.ui.drafts["pre:team:tpl"] = "daily";
  await b.act({ action: "p-recur-save", p: "team" });
  assert.strictEqual(b.sent[0][1].template, "daily");
});

test("＋ opens a new one with its own drafts, also while another is being changed", async () => {
  const b = board([job("j1", "weekly")]);
  b.g.ui.drafts["pr:team:time"] = "10:00";
  await b.act({ action: "p-recur-edit", p: "team", id: "j1" });
  await b.act({ action: "p-recur", p: "team", add: "1" });
  assert.strictEqual(b.pui.recur, "team");
  await b.act({ action: "p-recur-save", p: "team" });
  assert.deepStrictEqual(b.sent[0][1], { id: "", project: "team", template: "daily", schedule: { kind: "weekdays", hour: 10, minute: 0, days: [1] }, start: false });
  await b.act({ action: "p-recur", p: "team", add: "1" });
  await b.act({ action: "p-recur", p: "team" });        // Cancel
  assert.strictEqual(b.pui.recur, null);
});

test("＋ works after the duty was renamed with a job's form open", async () => {
  const b = board([job("j1", "weekly")]);
  await b.act({ action: "p-recur-edit", p: "team", id: "j1" });
  b.g.ui.board.projects[0].name = "crew";
  await b.act({ action: "p-recur", p: "crew", add: "1" });
  assert.strictEqual(b.pui.recur, "crew");
  assert.strictEqual(b.pui.recurId, "");
});
