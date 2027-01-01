// Cleaning up git worktrees that finished work left behind (`hq worktrees`): the status bar's count, the
// window it opens, and the question when a task is closed. hq looks once a day and after a task is
// closed (WorktreesController); nothing is removed until the user picks it here.

// The window's state, kept while it is closed: a removal goes on without it.
//   data: what `hq worktrees list` said; sel: paths picked; open: groups unfolded; busy: what is being
//   asked of hq; run: { n, all, name } while removing; done: the last removal's [{ it, ok, why, back }]
const wtNew = () => ({ step: "list", data: null, sel: null, open: new Set(), busy: "", run: null, done: null, error: "" });
const wtOn = () => pref("hq-worktrees", "1") !== "0";
const wtSize = (kb) => (kb >= 1048576 ? `${(kb / 1048576).toFixed(1)} GB` : `${kb ? Math.max(1, Math.round(kb / 1024)) : 0} MB`);
const wtSum = (xs) => xs.reduce((n, i) => n + (i.kb || 0), 0);
const wtFind = (path) => ((ui.wt && ui.wt.data && ui.wt.data.items) || []).find((i) => i.path === path);
const wtPicked = () => ((ui.wt && ui.wt.data && ui.wt.data.items) || []).filter((i) => ui.wt.sel.has(i.path) && (i.g === "ok" || i.g === "look"));
const wtDirs = (n) => T(`${n} folder${n === 1 ? "" : "s"}`, `${n} 个目录`);

function wtChip() {
  const w = ui.board && ui.board.worktrees;
  if (ui.wt && ui.wt.run) return `<span class="sgroup jump wt-chip" data-action="wt-open"><span class="np">${T("Removing worktrees", "正在删 worktree")} <b>${ui.wt.run.n}/${ui.wt.run.all}</b></span></span>`;
  const left = ui.wt && ui.wt.step === "done" && !ui.wt.seen ? (ui.wt.done || []).filter((x) => !x.ok).length : 0;
  if (left) return `<span class="sgroup jump wt-chip" data-action="wt-open"><span class="np"><b>${left}</b> ${T(`worktree${left === 1 ? "" : "s"} not removed`, "个 worktree 没有删")}</span></span>`;
  if (!w || !w.n || !wtOn()) return "";
  return `<span class="sgroup jump wt-chip" data-action="wt-open" title="${T("Folders of finished work whose code is merged. Click to see them; nothing is removed until you say so", "已经做完、代码已合并的目录。点击查看；你确认之前什么都不会删")}"><span class="np"><b>${w.n}</b> ${T(`worktree${w.n === 1 ? "" : "s"} can go`, "个 worktree 可清理")} · ${wtSize(w.kb)}</span></span>`;
}

// ------------------------------------------------------------------ words
function wtWhy(y) {
  const files = (y.files || []).map((f) => `<code>${esc(f)}</code>`);
  const some = files.slice(0, 3).join(T(", ", "、")) + (files.length > 3 ? T(` and ${files.length - 3} more`, ` 等 ${files.length} 项`) : "");
  switch (y.k) {
    case "task": return T(`${esc(y.task)} is still open`, `${esc(y.task)} 还没结束`);
    case "pr": return T(`PR #${y.n} is still open`, `PR #${y.n} 还没合并`);
    case "dirty": return T(`${y.n} uncommitted change${y.n === 1 ? "" : "s"}: `, `有 ${y.n} 处没提交的改动：`) + some;
    case "files": return T("Only here, not in git: ", "只有这里有、不在 git 里：") + some + (y.kb ? ` (${wtSize(y.kb)})` : "");
    case "busy": return T("A program is running in it", "有程序正在里面运行");
    case "busy?": return T("Can't tell whether a program is using it", "查不出有没有程序在用它");
    case "hq": return T("hq itself runs from it", "hq 自己就装在这里");
    case "nested": return T("Another worktree is inside it", "里面还有另一个 worktree");
    case "loose": return T("Its commits are on no branch: they would be lost", "它的提交不在任何分支上，删了会丢");
    case "unmerged": return T(`${y.n} commit${y.n === 1 ? "" : "s"} not merged (the branch stays)`, `有 ${y.n} 个提交没有合并（分支会留着）`);
    case "hidden": return T("Git was told not to look at these, so edits in them don't show: ", "git 被设成不看这些文件，里面的改动显示不出来：") + some;
    case "midway": return T("A rebase, merge or bisect is half done in it", "里面有做到一半的 rebase、merge 或 bisect");
    case "submodule": return T("It has submodules, which git won't remove", "它带有 submodule，git 不肯删");
    case "link": return T("Its folder is a link to another place", "这个目录是指向别处的链接");
    case "stuck": return T("Can't be deleted (in use, or not writable): ", "删不掉（被占用，或没有写权限）：") + some;
    case "partly": return T("Only partly removed: delete what is left of the folder yourself", "只删掉了一部分，剩下的文件要你自己删");
    case "changed": return T("It changed since you looked", "和你看到时不一样了");
    case "unknown": return T("No PR and no task says what it was for", "没有 PR 或任务说明它是做什么的");
    default: return T("git can't read it", "git 读不出它的状态");
  }
}
const wtWhys = (i) => (i.why || []).map(wtWhy).join(T("; ", "；"));
function wtInfo(i) {
  const pr = (i.prs || []).find((p) => p.state === "MERGED") || (i.prs || [])[0];
  const word = { MERGED: T("merged", "已合并"), CLOSED: T("closed", "已关闭"), OPEN: T("open", "未合并") };
  return [pr && `PR #${pr.n} ${word[pr.state] || ""}`, (i.tasks || []).map((t) => t.id).join(" "), i.date,
    i.sessions && T(`${i.sessions} conversation${i.sessions === 1 ? "" : "s"} started here`, `在这里开过 ${i.sessions} 个对话`)].filter(Boolean).map(esc).join(" · ");
}

// ------------------------------------------------------------------ the window
async function openWorktrees() {
  // A removal that left some is shown until its list was seen, even with nothing else to clean.
  const told = ui.wt && ui.wt.step === "done" && !ui.wt.seen && (ui.wt.done || []).some((x) => !x.ok);
  if (told) ui.wt.seen = true;
  else if (!ui.wt || !(ui.wt.run || ui.wt.busy)) ui.wt = wtNew();
  if (ui.drawer) ui.drawer = null;
  ui.settings = false;
  $("#settings").hidden = true;
  ui.modal = { type: "worktrees" };
  render();
  drawWorktrees();
  if (told || ui.wt.run || ui.wt.busy) return;
  await wtAsk(T("Reading…", "正在读取…"), { action: "list" });
  // What is picked from is fresh: a day-old look says nothing of what was put in a folder since.
  const d = ui.wt.data;
  if (d && !(Date.now() - Date.parse(d.at || "") < 5 * 60 * 1000)) await wtLook();
}
const wtLook = () => wtAsk(T("Looking at every worktree… about ten seconds", "正在逐个检查 worktree……大约十秒"), { action: "scan" });
// Asks hq, and shows what it says now. What was picked stays picked while it can still go.
async function wtAsk(busy, args) {
  const w = ui.wt;
  if (w.busy) return null;
  w.busy = busy;
  w.error = "";
  drawWorktrees();
  let r = null;
  try { r = await apiObj(args.action === "list" ? "worktrees" : "worktrees-do", args); wtTake(w, r); }
  catch (e) { w.error = String(e.message || e); }
  w.busy = "";
  drawWorktrees();
  return r;
}
function wtTake(w, data) {
  const was = w.data, g = (i) => i.g === "ok" || i.g === "look";
  const before = new Map(((was && was.items) || []).map((i) => [i.path, i]));
  // Picked by itself: what can go and wasn't listed as that before. Never one to look at, nor one that
  // was removed once and brought back.
  w.sel = new Set(data.items.filter((i) => g(i) && (w.sel && w.sel.has(i.path) ? i.g === "ok" || before.get(i.path).sig === i.sig
    : i.g === "ok" && !i.restored && (before.get(i.path) || {}).g !== "ok")).map((i) => i.path));
  w.data = data;
}

// The same reasons, to the last file, are one group, from three folders of a repository on.
const wtKey = (i) => `${i.main}|${JSON.stringify((i.why || []).map((y) => ({ ...y, kb: 0 })))}`;
function wtBox(paths, label) {
  const on = paths.filter((p) => ui.wt.sel.has(p)).length;
  return `<input type="checkbox" data-action="wt-sel" data-paths="${esc(JSON.stringify(paths))}" aria-label="${esc(label)}" ${on === paths.length ? "checked" : ""} ${on && on < paths.length ? "data-mid" : ""}>`;
}
function wtRow(i, { sub = false, why = true } = {}) {
  const w = ui.wt, off = w.busy ? "disabled" : "";
  const btns = i.g === "look" ? `<button class="btn small" data-action="wt-keep" data-path="${esc(i.path)}" ${off} title="${T("Locks it (git worktree lock): not listed for cleaning again, and git won't remove it", "给它上锁（git worktree lock）：以后不再提示，git 也不会删它")}">${T("Always keep", "一直保留")}</button>`
    : i.g === "keep" && i.ours ? `<button class="btn small" data-action="wt-unkeep" data-path="${esc(i.path)}" ${off}>${T("Stop keeping", "不再保留")}</button>` : "";
  return `<div class="wt-r ${sub ? "sub" : ""}">${i.g === "ok" || i.g === "look" ? wtBox([i.path], i.name) : ""}
    <div class="nm" title="${esc(i.path)}">${esc(i.name)}<div class="meta">${wtInfo(i)}</div>${why && wtWhys(i) ? `<div class="wt-why">${wtWhys(i)}</div>` : ""}${i.g === "keep" && !i.ours ? `<div class="meta">${T("Locked by git", "被 git 锁着")}${i.reason ? `: ${esc(i.reason)}` : ""}</div>` : ""}</div>
    <span class="sz">${wtSize(i.kb)}</span>${btns ? `<span class="wt-btns">${btns}</span>` : ""}</div>`;
}
const wtFineBtn = (i) => `<button class="btn small wt-fine" data-action="wt-fine-ask" data-path="${esc(i.path)}" ${ui.wt.busy ? "disabled" : ""}>${T("These can always go…", "这类都算可删…")}</button>`;
const wtHeld = (i, ks = ["files", "hidden"]) => (i.why || []).filter((y) => ks.includes(y.k)).flatMap((y) => y.files);
const wtCodes = (xs) => `<div class="wt-files">${xs.map((x) => `<code>${esc(x)}</code>`).join(" ")}</div>`;
function wtGroup(k, xs, title, why, btns = "") {
  const open = ui.wt.open.has(k), paths = xs.map((i) => i.path);
  return `<div class="wt-g">${wtBox(paths, title)}<div class="nm">${esc(title)} <span class="meta">${wtDirs(xs.length)}</span>${why ? `<div class="wt-why">${why}</div>` : ""}</div>
    <span class="sz">${wtSize(wtSum(xs))}</span><span class="wt-btns">${btns}<button class="btn small" data-action="wt-fold" data-k="${esc(k)}" aria-expanded="${open}">${open ? T("Fold", "收起") : T("Show", "展开")}</button></span></div>` +
    (open ? xs.map((i) => wtRow(i, { sub: true, why: false })).join("") : "");
}
const wtBy = (xs, key) => { const m = new Map(); for (const i of xs) m.set(key(i), [...(m.get(key(i)) || []), i]); return [...m]; };

function wtListBody() {
  const w = ui.wt, d = w.data, of = (g) => d.items.filter((i) => i.g === g);
  const sec = (title, tip) => `<div class="wt-sec"><b>${title}</b><span class="meta">${tip}</span></div>`;
  const ok = of("ok"), look = of("look"), use = of("use"), keep = of("keep");
  const back = (d.removed || []).slice(0, 30);
  const fold = (k, title, n, body) => n ? `<button class="tgrp fold" data-action="wt-fold" data-k="${k}" aria-expanded="${w.open.has(k)}">${w.open.has(k) ? "▾" : "▸"} ${title} · ${n}</button>${w.open.has(k) ? body() : ""}` : "";
  return `<div class="meta wt-top"><span>${d.at ? T(`Last looked ${esc(ago(d.at))}.`, `上次检查：${esc(ago(d.at))}。`) : T("Not looked yet.", "还没检查过。")} ${wtOn() ? T("Looked at once a day, and after a task is closed.", "每天自动检查一次，任务结束后也查。") : T("The automatic look is off (Settings → Sessions).", "自动检查已关（设置 → Sessions）。")}</span>
      <button class="btn small" data-action="wt-look" ${w.busy ? "disabled" : ""}>${T("Look now", "现在检查")}</button></div>
    ${(d.errors || []).map((e) => `<div class="wt-why">${T("PRs not looked up", "没查到 PR")}: ${esc(e)}</div>`).join("")}
    ${sec(T("Can go", "可以删"), T("Code merged, nothing uncommitted, the task is closed, no program is using it, and what else is in it can be made again", "代码已合并、没有未提交的改动、任务已结束、没有程序在用，剩下的都能重新生成"))}
    ${wtBy(ok, (i) => i.main).map(([m, xs]) => wtGroup("repo:" + m, xs, xs[0].repo, "")).join("") || `<div class="empty">${T("None", "没有")}</div>`}
    ${look.length ? sec(T("Look first", "先看一眼"), T("Holds files found nowhere else, or its use can't be told. Not picked by itself", "里面有别处没有的文件，或看不出用途。默认不选")) +
      wtBy(look, wtKey).map(([k, xs]) => (xs.length < 3 ? xs.map((i) => wtRow(i)).join("") : wtGroup("why:" + k, xs, xs[0].repo, wtWhys({ why: xs[0].why.map((y) => ({ ...y, kb: 0 })) }), wtHeld(xs[0], ["files"]).length ? wtFineBtn(xs[0]) : ""))).join("") : ""}
    ${use.length ? sec(T("In use", "还在用"), T("Can't be picked", "不能选")) + `<div class="wt-use">${use.map((i) => wtRow(i)).join("")}</div>` : ""}
    ${fold("keep", T("Always kept", "一直保留"), keep.length, () => keep.map((i) => wtRow(i)).join(""))}
    ${fold("removed", T("Removed in the last 30 days", "最近 30 天删掉的"), back.length, () => back.map(wtBackRow).join(""))}`;
}
const wtBackRow = (r) => `<div class="wt-r"><div class="nm" title="${esc(r.path)}">${esc(r.name)}<div class="meta">${esc([r.branch || String(r.head || "").slice(0, 9), r.at && ago(r.at)].filter(Boolean).join(" · "))}</div></div>
  <span class="wt-btns"><button class="btn small" data-action="wt-restore" data-path="${esc(r.path)}" ${ui.wt.busy ? "disabled" : ""} title="${T("Checks its branch out in the same place again (git worktree add). Files git ignored don't come back", "在原来的位置重新检出它的分支（git worktree add）。git 忽略的文件不会回来")}">${T("Bring the folder back", "重建目录")}</button></span></div>`;

function drawWorktrees() {
  if (!ui.modal || ui.modal.type !== "worktrees") return;
  const w = ui.wt, box = $("#modal"), p = w.data ? wtPicked() : [];
  const had = box.querySelector(".wt-body"), top = had && box.dataset.wt === w.step ? had.scrollTop : 0;
  const f = box.contains(document.activeElement) ? document.activeElement.dataset : null;
  let title = T("Clean up worktrees", "清理 worktree"), body = "", foot = "";
  if (w.run) {
    title = T("Removing", "正在删除");
    body = `<div class="wt-bar"><i style="width:${Math.round((100 * w.run.n) / w.run.all)}%"></i></div><p>${w.run.n} / ${w.run.all} · ${esc(w.run.name)}</p>
      <p class="meta">${T("You can close this window; it goes on. Closing the board stops after the current one.", "可以关掉这个窗口，会接着删；关掉看板则删完当前这个就停。")}</p>`;
  } else if (w.step === "sure") {
    const lost = p.filter((i) => wtHeld(i).length), other = p.filter((i) => i.g === "look" && !wtHeld(i).length);
    title = T("Remove these?", "确认删除");
    body = `<p>${T(`Remove <b>${p.length}</b> folder${p.length === 1 ? "" : "s"}, freeing <b>${wtSize(wtSum(p))}</b>.`, `删除 <b>${p.length}</b> 个目录，释放 <b>${wtSize(wtSum(p))}</b>。`)}</p>
      <p class="meta">${T("Each is looked at again first: one that changed or is in use is left. Branches and commits stay, so a folder can be brought back.", "删之前逐个重新检查，有新改动或被占用的会跳过。分支和提交都留着，之后可以重建目录。")}</p>
      ${lost.length ? `<p class="wt-why">${T(`${lost.length} of them hold${lost.length === 1 ? "s" : ""} files found nowhere else. Those can't be brought back:`, `其中 ${lost.length} 个带有别处没有的文件，删了找不回来：`)}</p>${lost.map((i) => `<div class="wt-r"><div class="nm">${esc(i.name)}${wtCodes(wtHeld(i))}</div><span class="sz">${wtSize((i.why.find((y) => y.k === "files") || {}).kb)}</span></div>`).join("")}` : ""}
      ${wtBy(p.filter((i) => i.g === "ok"), (i) => i.main).map(([, xs]) => `<p class="meta"><b>${esc(xs[0].repo)}</b> ${wtDirs(xs.length)}${T(": ", "：")}${esc(xs.map((i) => i.name).join(T(", ", "、")))}</p>`).join("")}
      ${other.map((i) => `<div class="wt-r"><div class="nm">${esc(i.name)}<div class="wt-why">${wtWhys(i)}</div></div></div>`).join("")}`;
    foot = `<span class="meta"></span><button class="btn" data-action="wt-back">${T("Back", "返回")}</button><button class="btn wt-del" data-action="wt-go">${T(`Remove ${p.length}`, `删除 ${p.length} 个`)}</button>`;
  } else if (w.step === "fine") {
    const i = wtFind(w.fine) || { why: [] }, files = wtHeld(i, ["files"]);
    title = T("Can these always go?", "这类都算可删？");
    body = `<p>${T(`From now on these files don't hold back any worktree of <b>${esc(i.repo)}</b>. Folders with nothing else in the way are picked for removal, and the files are deleted with them:`, `以后 <b>${esc(i.repo)}</b> 的任何 worktree 里有下面这些文件，都不再算“要先看一眼”。没有别的问题的目录会被选上，文件会跟着目录一起删掉：`)}</p><ul class="wt-list">${files.map((x) => `<li><code>${esc(x)}</code></li>`).join("")}</ul>`;
    foot = `<span class="meta"></span><button class="btn" data-action="wt-back">${T("Back", "返回")}</button><button class="btn primary" data-action="wt-fine">${T("They can go", "都算可删")}</button>`;
  } else if (w.step === "done") {
    const ok = w.done.filter((x) => x.ok), left = w.done.filter((x) => !x.ok);
    title = T("Cleaned up", "清理完成");
    body = `<p>${T(`Removed <b>${ok.length}</b> folder${ok.length === 1 ? "" : "s"}, freeing <b>${wtSize(wtSum(ok.map((x) => x.it)))}</b>.`, `删了 <b>${ok.length}</b> 个目录，释放 <b>${wtSize(wtSum(ok.map((x) => x.it)))}</b>。`)}</p>
      ${left.length ? `<p class="wt-why">${T(`${left.length} left as they are:`, `${left.length} 个没有删：`)}</p>${left.map((x) => `<div class="wt-r"><div class="nm">${esc(x.it.name)}<div class="wt-why">${x.why}</div></div></div>`).join("")}` : ""}
      ${ok.length ? `<p class="meta">${T("Removed one by mistake? Bring it back under “Removed in the last 30 days” in the list.", "删错了？在列表最下面的「最近 30 天删掉的」里可以重建目录。")}</p>` : ""}`;
    foot = `<span class="meta"></span><button class="btn" data-action="wt-list">${T("Back to the list", "回到列表")}</button>`;
  } else if (w.data) {
    body = wtListBody();
    foot = `<span class="meta">${w.busy ? esc(w.busy) : T(`<b>${p.length}</b> picked, ${wtSize(wtSum(p))}. Branches and commits stay.`, `已选 <b>${p.length}</b> 个，释放 <b>${wtSize(wtSum(p))}</b>。分支和提交都保留。`)}</span>
      <button class="btn wt-del" data-action="wt-sure" ${p.length && !w.busy ? "" : "disabled"}>${T("Remove the picked…", "删除所选…")}</button>`;
  } else body = `<div class="empty">${esc(w.busy)}</div>`;
  box.innerHTML = `<div class="panel wt" role="dialog" aria-label="${title}"><div class="phead"><div class="stitle">${title}</div><span style="flex:1"></span><button class="btn small" data-action="close-modal" title="Esc">✕</button></div>
    <div class="wt-body">${w.error ? `<p class="wt-why">${esc(w.error)}</p>` : ""}${body}</div>${foot ? `<div class="wt-foot">${foot}</div>` : ""}</div>`;
  box.hidden = false;
  box.dataset.wt = w.step;
  box.querySelectorAll("[data-mid]").forEach((x) => { x.indeterminate = true; });
  box.querySelector(".wt-body").scrollTop = top;
  if (f && f.action) {
    const el = [...box.querySelectorAll(`[data-action="${f.action}"]`)].find((x) => ["path", "paths", "k"].every((n) => (x.dataset[n] || "") === (f[n] || "")));
    if (el) el.focus({ preventScroll: true });
  }
}

// One at a time, so the window can say how far it is and a board closed midway stops between two.
async function wtRemove(items) {
  const w = ui.wt, done = [];
  if (w.run) return done;
  w.run = { n: 0, all: items.length, name: "" };
  try {
    for (const it of items) {
      w.run.name = it.name;
      drawWorktrees();
      renderCounts();
      try {
        const r = await apiObj("worktrees-do", { action: "remove", path: it.path, sig: it.sig });
        const x = (r.results || [])[0] || {};
        done.push({ it, ok: Boolean(x.ok), why: (x.reasons || []).length ? wtWhys({ why: x.reasons }) : esc(x.why) });
        wtTake(w, r);
      } catch (e) { done.push({ it, ok: false, why: esc(String(e.message || e)) }); }
      w.run.n++;
    }
  } finally { w.run = null; }
  // Both at once, on the window it ran in: opening it again during the refresh starts another.
  w.done = done;
  w.step = "done";
  await refresh();
  return done;
}

// ------------------------------------------------------------------ when a task is closed
// Asked after its sessions were settled: one still running in the folder keeps it in use.
async function wtAfterClose(task) {
  if (!wtOn() || (ui.wt && (ui.wt.run || ui.wt.busy))) return;
  let r = null;
  for (const wait of [0, 4000]) {   // a session just stopped takes a moment to be gone
    if (wait) await new Promise((ok) => setTimeout(ok, wait));
    try { r = await apiObj("worktrees-do", { action: "scan", task }); } catch (e) { return; }   // an hq without it, or no git: nothing to offer
    const mine = r.items.filter((i) => (r.looked || []).includes(i.path));
    if (!mine.some((i) => i.g === "use" && i.why.length === 1 && i.why[0].k === "busy")) break;
  }
  const items = r.items.filter((i) => i.g === "ok" && (r.looked || []).includes(i.path));
  const t = taskById(task);
  await refresh();
  if (!items.length || !t || isOpen(t) || questionUp() || ui.modal || (ui.wt && ui.wt.run)) return;   // the status bar has them
  ui.wtAsk = { task, items };
  drawWtAsk();
}
function drawWtAsk() {
  const a = ui.wtAsk, box = $("#confirm");
  if (!a) { box.hidden = true; box.innerHTML = ""; return; }
  const n = a.items.length, word = esc(STATUS_SHORT[(taskById(a.task) || {}).status] || "");
  delete box.dataset.ask;
  box.innerHTML = `<div class="panel" role="dialog" aria-label="${T("Remove its worktrees?", "删掉它的 worktree？")}">
    <div class="stitle">${T(`${esc(a.task)} is closed. Remove its worktree${n === 1 ? "" : "s"} too?`, `${esc(a.task)} ${word}，它的 worktree 也删掉？`)}</div>
    <div>${wtDirs(n)}${T(", ", "，共 ")}<b>${wtSize(wtSum(a.items))}</b>${T(". The code is merged and nothing is uncommitted. Branches stay.", "。代码都已合并，没有未提交的改动。分支会留着。")}</div>
    <ul class="cf-list">${a.items.map((i) => `<li title="${esc(i.path)}">${esc(i.name)} <span class="meta">${wtSize(i.kb)}</span></li>`).join("")}</ul>
    <div class="row cf-btns"><button class="btn ghost" data-action="wt-ask-keep">${T("Leave them", "先留着")}</button><button class="btn primary" data-action="wt-ask-go">${T("Remove", "删掉")}</button></div></div>`;
  box.hidden = false;
  // It comes up seconds after the click that closed the task: a key meant for elsewhere removes nothing.
  box.querySelector("[data-action=wt-ask-keep]").focus();
}
async function answerWtAsk(go) {
  const a = ui.wtAsk;
  ui.wtAsk = null;
  drawWtAsk();
  if (!a || !go) return;
  if (ui.wt && ui.wt.run) return toast(T("Another removal is still going", "上一次删除还没结束"), true);
  ui.wt = wtNew();
  const done = await wtRemove(a.items), ok = done.filter((x) => x.ok), left = done.filter((x) => !x.ok);
  toast(T(`Removed ${ok.length}, freeing ${wtSize(wtSum(ok.map((x) => x.it)))}`, `删了 ${ok.length} 个目录，释放 ${wtSize(wtSum(ok.map((x) => x.it)))}`) +
    (left.length ? (isPhone() ? T(`; ${left.length} left as they are (see ⋯ for why)`, `；${left.length} 个没有删，原因在 ⋯ 里`) : T(`; ${left.length} left as they are (click the status bar for why)`, `；${left.length} 个没有删，点状态栏看原因`)) : ""), left.length > 0);
  renderCounts();
  if (ui.modal && ui.modal.type === "worktrees") drawWorktrees();
}

const wtSetting = (row) => row(T("Clean up worktrees", "清理 worktree"), T("Once a day, and after a task is closed, look for git worktrees whose work is finished and merged, and offer to remove them. Nothing is removed until you say so", "每天一次、以及任务结束后，找出已经做完并合并的 git worktree，提示你清理。你确认之前什么都不会删"),
  `<span class="wt-set"><button class="btn small" data-action="wt-open">${T("Open…", "打开…")}</button><input type="checkbox" data-action="wt-pref" aria-label="${T("Look by itself", "自动检查")}" ${wtOn() ? "checked" : ""}></span>`);

// A click on one of its buttons (board.js hands them over).
async function wtClick(d) {
  const w = ui.wt;
  switch (d.action) {
    case "wt-open": return openWorktrees();
    case "wt-ask-keep": return answerWtAsk(false);
    case "wt-ask-go": return answerWtAsk(true);
  }
  if (!w || (w.busy && d.action !== "wt-fold")) return;
  switch (d.action) {
    case "wt-look": return wtLook();
    case "wt-fold": w.open.has(d.k) ? w.open.delete(d.k) : w.open.add(d.k); return drawWorktrees();
    case "wt-back": w.step = "list"; return drawWorktrees();
    case "wt-list": w.step = "list"; return w.data ? drawWorktrees() : wtAsk(T("Reading…", "正在读取…"), { action: "list" });
    case "wt-fine-ask": w.step = "fine"; w.fine = d.path; return drawWorktrees();
    case "wt-sure": w.step = "sure"; return drawWorktrees();
    case "wt-go": {
      const items = wtPicked();
      if (w.run || w.step !== "sure" || !items.length) return;
      await wtRemove(items);
      if (ui.modal && ui.modal.type === "worktrees") { w.seen = true; renderCounts(); return drawWorktrees(); }
      renderCounts();
      const ok = w.done.filter((x) => x.ok);
      return toast(T(`Removed ${ok.length} of ${w.done.length} worktrees`, `删了 ${ok.length} 个 worktree，共选了 ${w.done.length} 个`));
    }
    case "wt-keep": {
      const i = wtFind(d.path);
      await wtAsk(T("Saving…", "正在保存…"), { action: "keep", path: d.path });
      if (!w.error && i) toast(T(`${i.name} is kept from now on`, `${i.name} 会一直保留，不再提示`), false, () => wtAsk(T("Saving…", "正在保存…"), { action: "unkeep", path: d.path }));
      return refresh();
    }
    case "wt-unkeep": await wtAsk(T("Saving…", "正在保存…"), { action: "unkeep", path: d.path }); return refresh();
    case "wt-fine": {
      const path = w.fine, i = wtFind(path);
      w.step = "list";
      if (!i) return drawWorktrees();
      await wtAsk(T("Looking again…", "正在重新检查…"), { action: "fine", path, files: wtHeld(i, ["files"]) });
      if (!w.error) toast(T("From now on these can go", "以后这类都算可删"), false, () => wtAsk(T("Looking again…", "正在重新检查…"), { action: "unfine", path }));
      return refresh();
    }
    case "wt-restore": {
      const r = await wtAsk(T("Bringing it back…", "正在重建…"), { action: "restore", path: d.path });
      if (r) toast(T("The folder is back", "目录已重建"));
      return refresh();
    }
  }
}
function wtPick(el) {
  if (!ui.wt || !ui.wt.sel) return;
  for (const p of JSON.parse(el.dataset.paths)) el.checked ? ui.wt.sel.add(p) : ui.wt.sel.delete(p);
  drawWorktrees();
}
