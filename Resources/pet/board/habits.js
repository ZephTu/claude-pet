// What the user kept having to type or go elsewhere for, as lines and buttons: sessions the network
// cut off and going on with them, a task's three lines (for you / waiting / Claude's), merging the PRs
// that wait for it, and "from now on?" about something said in a chat.
// Loaded after board.js, settle.js and projects.js, whose helpers it uses.

// ---- sessions a network failure stopped (ReviveController; not on Windows)
function renderRevive() {
  const box = $("#revive"), r = ui.revive || {}, xs = list(r.stopped);
  box.hidden = !xs.length;
  // (The page under it is that much shorter.)
  const fit = () => document.documentElement.style.setProperty("--rv-h", box.hidden ? "0px" : `${box.offsetHeight + 10}px`);
  if (!xs.length) { box.innerHTML = ""; return fit(); }
  const auto = r.on && xs.some((x) => !x.gaveUp && !x.byHand), stuck = xs.filter((x) => x.gaveUp).length, n = xs.length;
  const name = (x) => { const s = ui.sessions.find((y) => y.sessionId === x.session) || {};
    return `<button class="lnk" data-action="peek" data-session="${esc(x.session)}" title="${esc(s.title || "")}">${esc(s.task || s.title || s.project || x.session.slice(0, 8))}</button>`; };
  const why = xs.some((x) => x.refused) ? T("the API refused the network it came from: check your VPN", "API 拒绝了当前网络的请求，看看 VPN 是不是断了") : "";
  const then = ui.reviving ? T("telling them to go on…", "正在让它们接着做…") : r.trying ? T("trying one first, then the rest", "先试一个，通了再叫起其余的")
    : auto ? T("they go on by themselves once the network is back", "网络恢复后自动接着做")
    : r.paused ? T("the pet is paused: nothing goes on by itself", "小猫暂停着，不会自动接着做")
    : r.on ? (stuck === n ? T("tried twice, still cut off: it's yours now", "自动试过两次还是断，等你处理") : T("go on with them in their terminals", "要去它们的终端里继续"))
    : T("going on by itself is switched off under Helpers", "「帮手」里关掉了自动续跑");
  box.innerHTML = `<span class="rv-dot"></span><span class="rv-t"><b>${T(`${n} session${n === 1 ? "" : "s"} cut off by the network`, `${n} 个 session 断线停住`)}</b> ${xs.slice(0, 4).map(name).join(" ")}${n > 4 ? ` +${n - 4}` : ""}
      <small>${esc([then, why].filter(Boolean).join(T("; ", "；")))}</small></span>
    <button class="btn small" data-action="hb-revive" ${ui.reviving ? "disabled" : ""} title="${T("Tell each of them to go on now, without waiting for the check", "不等检查，现在就让它们都接着做")}">${n === 1 ? T("Go on now", "现在继续") : T("Go on with all now", "现在全部继续")}</button>`;
  fit();
}
addEventListener("resize", () => renderRevive());
async function reviveAll() {
  if (ui.reviving) return;
  ui.reviving = true; renderRevive();
  try {
    const r = await apiObj("revive");
    toast(!r.sent && !r.left ? T("They go on already", "它们已经在接着做了") : r.left ? T(`${r.sent} told to go on, ${r.left} couldn't be: see their terminals`, `已让 ${r.sent} 个继续，${r.left} 个没发进去，去它的终端看看`) : T(`${r.sent} told to go on`, `已让 ${r.sent} 个继续`), Boolean(r.left && !r.sent));
  } catch (e) { toast(String(e.message || e), true); }
  ui.reviving = false;
  return refresh();
}

// ---- a task's goal, when its card has one: enough to start on with no next step written
function goalOf(t) {
  const m = String(t.body || "").replace(/<!--[^]*?-->/g, "").match(/^##[ \t]+(?:目标|goal)[ \t]*\n([^]*?)(?=^##[ \t]|(?![^]))/im);
  const text = m ? m[1].split("\n").filter((l) => l.trim() && !/^\s*>/.test(l)).join(" ").replace(/\s+/g, " ").trim() : "";
  // (The template's "<what done looks like>" is no goal: is_placeholder in hqlib/core.py.)
  return text.length > 3 && /[\p{L}\p{N}]/u.test(text.replace(/<[^<>\n]{1,80}>|@\S+/g, "")) && !/^(?:tbd|todo|待定|待补|[-…. ]+)$/i.test(text) ? text : "";
}

// ---- the three lines: what you are to do, what it waits for, what Claude still does
// (hq says "" of a next step like "None".)
const nextOn = (t) => (!t.next ? "" : t.next_on ?? (t.status === "blocked" ? "wait" : "claude"));
const hasNext = (t) => Boolean(isOpen(t) ? nextOn(t) : t.next);
// The line something watched is on: news to pass on and a task to close are yours, dated work is Claude's.
const watchLine = (w) => (w.kind === "wrap" || w.kind === "next" || (w.kind === "wait" && calls(w)) ? "you" : w.kind === "day" ? "claude" : "wait");
const newsOf = (t) => (isOpen(t) ? watched(t).filter((w) => untold(w) && watchLine(w) === "you") : []);
// Whether a line says what the next step says: it names the same PRs, issues and builds.
function saysNext(t, said) {
  const ids = (s) => new Set(String(s).match(/[A-Z][A-Z0-9]*-\d+|\d+/g) || []), want = ids(t.next), have = ids(said.join(" "));
  return said.includes(t.next) || (want.size > 0 && [...want].every((x) => have.has(x)));
}
const waitsNow = (t) => watched(t).filter((w) => !["wrap", "next", "day"].includes(w.kind)).filter((w) => untold(w) ? watchLine(w) === "wait" : !(["done", "failed", "drop"].includes(w.state) || watchEnded(w)));
const othersTodos = (t) => t.todos.filter((x) => x.state === "open" && !["me", "claude"].includes(x.owner));
const draftsOf = (t) => (typeof mxOfTask === "function" ? mxOfTask(t) : []);
const working = (t) => liveFor(t.id).some((s) => ["busy", "waiting"].includes(liveState(s)) || bgRunning(s));
// hq found it finished (house.py: quiet for a while, nothing left on the card) and nothing came up since: it can be closed.
function allDone(t) {
  return isOpen(t) && newsOf(t).some((w) => w.kind === "wrap") && forYou(t) === 1 && !working(t) && !draftsOf(t).length
    && !(typeof mxFor === "function" && mxFor(t).some((c) => !mxWaits(c)));
}
// A goal to start from, on a card nobody has worked on.
const freshGoal = (t) => (!hasNext(t) && t.status !== "blocked" && !list(t.sessions).length ? goalOf(t) : "");
const NONE = () => `<span class="faint">${T("nothing", "没有")}</span>`;
const line3 = (cls, name, html) => `<div class="l3 ${cls} ${html ? "" : "none"}"><span class="k">${name}</span><div class="v">${html || NONE()}</div></div>`;
const L3 = { you: () => T("For you", "要你做"), wait: () => T("Waiting", "在等"), claude: () => T("Claude next", "Claude 还做") };

// On a card: `you` is the card's own rows (its asks and todos, to be answered and ticked there).
function cardLines(t, you, max, compact) {
  const on = nextOn(t), held = waitTodos(t), others = othersTodos(t), mine = claudeOpenTodos(t), goal = freshGoal(t);
  const next = (line, said) => (on === line && !saysNext(t, said) ? `<span class="l3-n" title="${esc(t.next)}">${esc(t.next)}</span>` : "");
  const named = (line) => watched(t).filter((w) => watchLine(w) === line).map((w) => `${w.name || ""} ${w.url || ""} ${w.what || ""}`);
  const news = watchOnCard(t, max, "you"), watch = watchOnCard(t, max, "wait"), due = watchOnCard(t, max, "claude");
  const yours = you + news + (newsOf(t).some((w) => w.kind === "next") ? "" : next("me", [...openAsks(t).map((a) => `${a.id} ${askQ(a)}`), ...myTodos(t).map((x) => x.text), t.waiting_on_me || "", ...named("you")]));
  const wait = [watch, next("wait", [...named("wait"), ...others.slice(0, 1).map((x) => x.text), ...held.slice(0, 1).map((x) => x.text)]),
    ...others.slice(0, 1).map((x) => `<span class="l3-n" title="${esc(x.text)}">@${esc(x.owner)} ${esc(x.text)}</span>`),
    held.length ? `<div class="kc-wait" title="${esc(held.map((x) => x.text).join("\n"))}">${T(`${held.length} todo${held.length === 1 ? "" : "s"} of yours, after: ${esc(waitsFor(held[0]))}`, `你有 ${held.length} 条待办等它：${esc(waitsFor(held[0]))}`)}</div>` : ""].join("");
  const claude = due + (on === "claude" ? next("claude", []) + (mine.length ? ` <span class="l3-c">${T(`+${mine.length} todo${mine.length === 1 ? "" : "s"}`, `另有 ${mine.length} 条待办`)}</span>` : "")
    : mine.length && !due ? `<span class="l3-n" title="${esc(mine.map((x) => x.text).join("\n"))}">${esc(mine[0].text)}</span>${mine.length > 1 ? ` <span class="l3-c">+${mine.length - 1}</span>` : ""}`
    : goal ? `<span class="l3-n" title="${esc(goal)}">${T("Start from the goal: ", "从目标开始：")}${esc(goal)}</span>` : "");
  const rows = [[yours, "you", you || news], [wait, "wait", watch], [claude, "claude", due]];
  return `<div class="l3s">${rows.filter(([html]) => html || !compact).map(([html, k, rich]) => line3(k + (rich ? " rich" : ""), L3[k](), html)).join("")}</div>`;
}

// In the task's window: whose move it is, in words, and the same three lines.
function taskLines(t) {
  const on = nextOn(t), full = (x) => `<div>${inline(x)}</div>`, next = hasNext(t) ? `<div class="l3-next">${inline(t.next)}</div>` : "";
  const asks = openAsks(t), drafts = draftsOf(t), some = (xs, fn, n = 3) => xs.slice(0, n).map(fn).join("") + (xs.length > n ? `<div class="l3-c">${T(`${xs.length - n} more below`, `下面还有 ${xs.length - n} 条`)}</div>` : "");
  // (A todo whose PR has a Merge button here is that button.)
  const merges = mergesOf(t), todos = myTodos(t).filter((x) => !asMerge(t, x)), news = newsOf(t);
  const you = (asks.length ? `<div>${T(`${asks.length} question${asks.length === 1 ? "" : "s"} to answer, under the conversation`, `${asks.length} 个问题要回答，在对话下面`)}</div>` : "")
    + (t.waiting_on_me ? full(t.waiting_on_me) : "") + some(todos, (x) => full(x.text)) + merges.map((r) => mergeRow(r, true)).join("")
    + (drafts.length ? `<div>${esc(mxCount(drafts))}</div>` : "")
    + some(news, (w) => `<div>${esc(w.kind === "wrap" ? T("Ready to close", "可以收尾了") : w.kind === "next" ? "" : `${w.who || ""}${T(": ", "：")}${w.what || w.name || ""}`)} <small>${esc(watchWords(w)[1])}</small></div>`) + (on === "me" ? next : "");
  const ws = waitsNow(t), wait = (on === "wait" ? next : "")
    + some(ws, (w) => `<div>${esc(w.who ? `${w.who}${T(": ", "：")}${w.what || ""}` : w.name || w.url || "")} <small>${esc(watchWords(w)[1])}</small></div>`)
    + some(othersTodos(t), (x) => `<div>@${esc(x.owner)} ${inline(x.text)}</div>`)
    + some(waitTodos(t), (x) => `<div>${inline(x.text)} <small>${T("yours, once that is there", "等到后归你做")}</small></div>`);
  const mine = claudeOpenTodos(t), goal = mine.length ? "" : freshGoal(t);
  const claude = (on === "claude" ? next : "") + some(mine, (x) => full(x.text)) + (goal ? `<div>${T("Start from the goal: ", "从目标开始：")}${esc(goal)}</div>` : "");
  const later = laterTodos(t).length + pendingAsks(t).filter(isLater).length, n = forYou(t) + drafts.length, done = allDone(t), busy = working(t);
  const [cls, words] = !isOpen(t) ? ["", LABEL[t.status] || t.status] : done ? ["ok", T("Nothing left: it can be closed", "都做完了，可以关掉")]
    : n ? ["you", T(`${n} thing${n === 1 ? "" : "s"} for you`, `等你做 ${n} 件事`)] : on === "me" ? ["you", T("Its next step is yours", "下一步归你")]
    : busy ? ["info", T("Nothing for you now: a session is on it", "你现在不用管，session 在做")]
    : wait ? ["info", T("Nothing for you now: it waits", "你现在不用管，在等结果")]
    : claude ? ["idle", T("Nobody is on it: start or resume a session", "没有在跑：开一个或接上 session")] 
    : later ? ["info", T("Nothing for you now: the rest comes back on its day", "你现在不用管，其余的到日子再提")]
    : list(t.sessions).length || logEntries(t).length ? ["idle", T("Nothing open on it", "没有没做完的事")] : ["idle", T("Nothing written on it yet", "卡上还没写什么")];
  const at = t.lastActive || t.updated, old = at ? ago(String(at).replace(" ", "T")) : "", key = `${t.id}|status`, h = ui.handed[key];
  const asked = h && Date.now() - h.at < HANDED_MS, ask = isOpen(t) && !done && t.id !== secId() && (doTarget(t) || earlierSessions(t)[0]);
  const bar = `<div class="l3-bar ${cls}"><span class="w"><b>${esc(words)}</b>${old ? `<small>${T(`card updated ${old}`, `卡片${/^\d/.test(old) ? " " : ""}${old}更新`)}</small>` : ""}</span>
      ${done ? `<button class="btn small primary" data-action="wrap-close" data-task="${esc(t.id)}">${T("Close it", "关掉")}</button>` : ask ? `<button class="btn small" data-action="hb-where" data-task="${esc(t.id)}" ${ui.handing.has(key) || asked || busy && doBlocked(t) ? "disabled" : ""}
        title="${T("Its session checks how things stand and puts the card right; these lines change with it", "让它的 session 核对现状、更新任务卡，这几行会跟着变")}">${ui.handing.has(key) ? T("Asking…", "正在问…") : asked ? T("Asked", "已经在问了") : T("Where is it now?", "现在到哪了")}</button>` : ""}</div>`;
  return bar + (isOpen(t) ? `<div class="l3s">${line3("you", L3.you(), you)}${line3("wait", L3.wait(), wait)}${line3("claude", L3.claude(), claude)}</div>` : t.next ? `<div class="l3s">${line3("", T("Next", "下一步"), next)}</div>` : "");
}
function askWhere(id) {
  const t = taskById(id);
  const what = "check how things stand now (PRs, builds, todos) and bring the card up to date in your hq-update: status, state and next; tick what is done, drop what no longer applies. Start nothing new. Then answer in three short lines: what I have to do, what it waits for, what you would do next. If nothing is left, say that it can be closed.";
  return handOff(t, `${id}|status`, `[HQ board] Where does ${id} stand? Please ${what}`,
    t && `This session works on HQ task ${id}: ${t.title}. Read the task card, then ${what}`,
    (place) => T(`Started a session on ${id} (${place}) to look`, `已在 ${id} 上新开一个 session（${place}）去看`), true);
}

// ---- the PRs your todos ask you to merge (`hq merge`): merged here with two clicks, on your word alone
const MERGE_WORD = /合并|合入|merge|land/i, MERGE_EVERY = 60000, MERGE_PATIENCE = 90000;      // (hq reads the words closely: merge.py)
const mergeTodos = (of = tasks()) => of.filter((t) => isOpen(t) && myOpen(t).some((x) => !putOff(x) && MERGE_WORD.test(x.text)));
// A task's PRs to merge, while the todo that asks for it is open.
const mergesOf = (t) => (isOpen(t) ? list((ui.merges || {}).prs).filter((r) => list(r.tasks).some(([id, , todo]) => id === t.id && myOpen(t).some((x) => x.text === todo))) : []);
// Whether a todo shows as its PRs' Merge buttons.
const asMerge = (t, x) => mergesOf(t).some((r) => r.tasks.some(([id, , todo]) => id === t.id && todo === x.text));
const MERGE_WHY = { draft: T("still a draft", "还是草稿"), conflict: T("has conflicts", "有冲突"), failed: T("CI failed", "CI 没过"), running: T("CI is running", "CI 在跑"),
  changes: T("changes were asked for", "有人要求修改"), review: T("needs an approval", "还缺批准"), rights: T("your login can't merge there", "你的账号在那个仓库没有合并权限"),
  behind: T("its branch is behind", "分支落后了"), blocked: T("the repository's rules don't allow it yet", "仓库规则还不允许"), checking: T("GitHub is still checking it", "GitHub 还在检查") };
// Looked up while they show (Needs you, or the window of a task with one), once a minute.
async function loadMerges(force) {
  const shows = mergeTodos().filter((t) => (ui.mode === "needs" && inPlay().includes(t)) || ui.drawer === t.id), now = Date.now();
  if (!shows.length || document.hidden && !force || !force && (now - (ui.mergesBusy || 0) < MERGE_PATIENCE || now - (ui.mergesAt || 0) < MERGE_EVERY)) return;
  ui.mergesBusy = now;
  const no = ui.mergesNo = (ui.mergesNo || 0) + 1, was = JSON.stringify(ui.merges);
  let got;
  try { got = await apiObj("merges"); } catch (e) { got = { prs: list((ui.merges || {}).prs), error: String(e.message || e) }; }
  if (no !== ui.mergesNo) return;       // asked again since: this answer may be from before a merge
  ui.merges = got;
  ui.mergesBusy = 0; ui.mergesAt = Date.now();
  if (JSON.stringify(ui.merges) !== was) holdTimed() ? ui.pendingRender = true : render();
}
function mergeRow(r, inTask) {
  const busy = (ui.merging || new Set()).has(r.url), why = r.why ? MERGE_WHY[r.why] || r.why : "";
  const facts = [why ? "" : r.ci ? `<span class="ok">${T("CI passed", "CI 通过")}</span>` : T("no CI on it", "没有 CI"), why ? `<span class="late">${esc(why)}</span>` : T("no conflicts", "无冲突"),
    r.approved ? `<span class="ok">${T("approved", "已批准")}</span>` : "", r.files ? T(`${r.files} file${r.files === 1 ? "" : "s"}, +${r.plus} −${r.minus}`, `${r.files} 个文件，+${r.plus} −${r.minus}`) : "",
    r.aside ? `<span class="late">${T(`goes into ${esc(r.base)}, not the main branch`, `合进 ${esc(r.base)}，不是主分支`)}</span>` : ""].filter(Boolean).join(" · ");
  return `<div class="mg" title="${esc(list(r.tasks).map((x) => x[2]).filter(Boolean).join("\n"))}"><div class="mg-t"><a href="${webHref(r.url)}" data-action="link" data-url="${esc(r.url)}" title="${esc(r.url)}">${esc(r.title || r.name)}</a>
      <small>${esc(r.name)} · ${facts}</small>${inTask ? "" : `<div class="meta src">${list(r.tasks).map(([id, title]) => `<span class="tid link" data-action="goto" data-task="${esc(id)}">${esc(id)}</span> ${esc(title)}`).join(" · ")}</div>`}</div>
    <button class="btn small ${why ? "" : "primary"}" data-action="hb-merge" data-url="${esc(r.url)}" data-head="${esc(r.head)}" data-base="${esc(r.base)}" data-confirm="${esc(T(`Merge into ${r.base}?`, `确认合并到 ${r.base}`))}" ${why || busy ? "disabled" : ""}>${busy ? T("Merging…", "合并中…") : T("Merge", "合并")}</button></div>`;
}
function mergeBox() {
  const m = ui.merges || {}, ts = mergeTodos(inPlay()).filter((t) => taskMatches(t, ...myOpen(t).map((x) => x.text))), all = list(m.prs).filter((r) => ts.some((t) => mergesOf(t).includes(r)));
  const err = m.error && mergeTodos().length ? `<div class="meta">${T("Couldn't ask GitHub about the PRs to merge", "没能向 GitHub 查询要合并的 PR")}: ${esc(m.error)}</div>` : "";
  return all.length || err ? `<div class="inbox-list merges"><div class="tgrp">${T("Waiting for you to merge", "等你合并")} <span>${all.length || ""}</span></div>${all.map((r) => mergeRow(r)).join("")}${err}</div>` : "";
}
async function mergePR(url, head, base) {
  ui.merging = ui.merging || new Set();
  if (ui.merging.has(url)) return;
  ui.merging.add(url); render();
  try {
    const r = await apiObj("merge", { url, head, base });
    ui.mergesNo = (ui.mergesNo || 0) + 1;       // (a look under way may still have it)
    ui.merges.prs = list(ui.merges.prs).filter((x) => x.url !== url);
    toast(T(`${r.name} merged into ${r.base}`, `${r.name} 已合并到 ${r.base}`));
  } catch (e) { toast(String(e.message || e), true); }
  ui.merging.delete(url);
  loadMerges(true);
  return refresh();
}

// ---- "from now on?": something you told a session that sounds meant for good (`hq prefs`)
const wishes = () => list((ui.board || {}).prefs);
function wishBar(w, inTask) {
  const k = "wish:" + w.id, busy = ui.wishing === w.id, b = (act, word, tip, cls = "") => `<button class="btn small ${cls}" data-action="hb-wish" data-id="${esc(w.id)}" data-act="${act}" title="${esc(tip)}" ${busy ? "disabled" : ""}>${word}</button>`;
  return `<div class="wish"><div class="wish-h"><b>${T("From now on, too?", "以后都这样？")}</b><small>${T("You said this", "你在对话里说的")}${inTask || !w.task ? "" : ` · <span class="tid link" data-action="goto" data-task="${esc(w.task)}">${esc(w.task)}</span>`} · ${ago(w.at)}</small></div>
    <textarea class="note" rows="2" data-key="${esc(k)}" aria-label="${T("What to remember", "要记住的话")}">${esc(ui.drafts[k] ?? w.text)}</textarea>
    <div class="row">${b("keep", T("Remember, for every task", "记住，所有任务"), T("Goes into your preferences: every session has it from its next turn", "写进你的偏好，所有 session 下一轮就知道"), "primary")}
      ${w.project ? b("project", T("Only this project", "只这个项目"), T(`Goes into the brief of ${w.project}`, `写进 ${w.project} 的简报`)) : ""}
      ${b("once", T("Just this once", "只这一次"), T("Nothing is written down", "不记录"), "ghost")}</div></div>`;
}
const wishBox = () => { const xs = wishes().filter((w) => !filterText() || w.text.toLowerCase().includes(filterText())); return xs.length ? `<div class="wishes">${xs.map((w) => wishBar(w)).join("")}</div>` : ""; };
const wishOf = (t) => wishes().filter((w) => w.task === t.id).slice(0, 1).map((w) => wishBar(w, true)).join("");
async function wishDo(id, act) {
  if (ui.wishing) return;
  const k = "wish:" + id, text = (ui.drafts[k] || "").trim();
  if (ui.drafts[k] !== undefined && !text && ["keep", "project"].includes(act)) return toast(T("Write what to remember first", "先写上要记住的话"), true);
  ui.wishing = id; render();
  try {
    await api("prefs-do", { action: act, id, text });
    if (act !== "undo") delete ui.drafts[k];
    saveDrafts();
    const said = { keep: T("In your preferences: every session has it from its next turn", "已记进偏好，所有 session 下一轮就知道"), project: T("In the project's brief", "已记进这个项目的简报"), once: T("Just this once, then", "好，只用在这一次"), undo: T("Undone", "已撤销") }[act];
    toast(said, false, act === "undo" ? null : () => { if (text) ui.drafts[k] = text; return wishDo(id, "undo"); });       // (back with your words, not the first ones)
  } catch (e) { toast(String(e.message || e), true); }
  ui.wishing = null;
  return refresh();
}

// ---- a quick note that is to be a task: made and started in one click
async function noteStart(id, dest) {
  const going = ui.noteStarting = ui.noteStarting || new Set();
  if (ui.noteMoving.has(id) || going.has(id)) return;
  going.add(id);          // until the board has the new task: a second click would file the note again
  let r;
  try { r = await noteMove(id, dest, true); } finally { going.delete(id); }
  const tid = r && r.state === "sorted" && (r.task || (r.dest || {}).task);
  if (!tid) return;
  toast(T(`Made ${tid}, starting…`, `已建 ${tid}，正在开 session…`));
  return launchMade(tid);
}
// Starts a session on a task just made, which the board may not have read yet.
async function launchMade(tid) {
  if (!taskById(tid)) await refresh();
  return taskById(tid) ? launchTask(tid, false) : toast(T(`${tid} is made, but the board couldn't read it: press ▶ Start on its card`, `${tid} 建好了，但看板没读到它：到它的卡片上点 ▶ 开始`), true);
}
// Beside the sorter's "new task" guess (or, with none, as another way to take it).
function startChip(x) {
  if (x.error || ["zulip", "jira"].includes(x.via)) return "";
  const d = noteGuesses(x).find((g) => g.kind === "task") || { kind: "task", title: "" };
  return `<button class="chip link dest take" data-action="hb-note-start" data-id="${esc(x.id)}" data-dest="${esc(JSON.stringify(d))}" ${ui.noteMoving.has(x.id) || (ui.noteStarting && ui.noteStarting.has(x.id)) ? "disabled" : ""} title="${T("Makes the task and starts a session that works from its goal", "建好卡，马上开一个 session，从目标做起")}">${T("▶ New task, start now", "▶ 建卡并开始")}</button>`;
}
// Filed as a new task: start it from the toast, or take it back.
function filedToast(r, tid) {
  toast(`${T("Filed", "已放到")}: ${destLabel(r.dest)}`, false, () => noteMove(r.id, { kind: "unsorted" }, true));
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { $("#toast").hidden = true; ui.undoFn = null; }, 15000);
  $("#toast").insertAdjacentHTML("beforeend", ` <button class="btn small primary" data-action="launch" data-task="${esc(tid)}">${T("▶ Start", "▶ 开始")}</button>`);
}
// The task a note became, while nobody has started on it.
const noteFresh = (x) => { const t = x.state === "sorted" && x.dest && x.dest.kind === "task" && x.task && taskById(x.task);
  return t && startsNow(t) && !list(t.sessions).length && !liveFor(t.id).length ? t : null; };

function habitsAction(d) {
  switch (d.action) {
    case "hb-revive": return reviveAll();
    case "hb-where": return askWhere(d.task);
    case "hb-merge": return mergePR(d.url, d.head, d.base);
    case "hb-wish": return wishDo(d.id, d.act);
    case "hb-note-start": return noteStart(d.id, JSON.parse(d.dest));
  }
}
