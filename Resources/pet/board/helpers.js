// The top of the board's Helpers page: who works beside you, by how far each may go. The housekeeper
// follows rules, with no model (hqlib/house.py, watch.py); the secretary only proposes; the duty
// officer takes in one duty's work. Below them are the scheduled jobs (jobs.js).
// Loaded after board.js, jobs.js, projects.js, settle.js and look.js, and uses their helpers.
const hui = { house: null, error: "", secError: "", more: false };

async function loadHelpers() {
  const [h, s] = await Promise.allSettled([apiObj("house"), apiObj("secretary")]);
  if (h.status === "fulfilled") { hui.house = h.value; hui.error = ""; } else hui.error = String(h.reason.message || h.reason);
  if (s.status === "fulfilled") { ui.secretary = s.value; hui.secError = ""; } else hui.secError = String(s.reason.message || s.reason);
  return JSON.stringify([hui.house, hui.error, hui.secError, ui.secretary]);
}

const partOn = (k) => pref("hq-" + k, "1") !== "0";
// What the housekeeper brought up on a day that no running session has taken: the tab counts these.
const dueNow = () => tasks().filter((t) => isOpen(t) && !liveFor(t.id).length).flatMap((t) => watched(t).filter((w) => w.kind === "day"));

const HELPERS = () => [
  ["house", T("Housekeeper", "管家"), T("Follows rules", "有规矩的手"), T("Passes on results, brings up dated work, tidies", "盯结果、到点叫醒、清理、标过期"), T("No model", "不用模型"), true],
  ["secretary", T("Secretary", "秘书"), T("Knows your work", "懂你的脑子"), T("Answers about the board, looks for what was missed", "回答看板上的事、找漏掉的事"),
    secGo() ? T("On call", "随叫随到") : T("Not set up", "没设置"), secGo()],
  ["duty", T("Duty officer", "值班员"), T("One duty each", "一项职责一个"), T("Makes a task when work is due, or when you are asked to review a PR", "到点的活、请你 review 的 PR，都由它建卡"),
    dutyOn() ? T("On", "开着") : T("Off", "没启用"), dutyOn()],
];
const dutyOn = () => Boolean((intakeJob() || {}).enabled) || allRecur().some((j) => j.enabled);
const secGo = () => Boolean(ui.secretary && ui.secretary.ready && ui.secretary.job);
const hpPick = () => { const k = pref("hq-helper", "house"); return ["house", "secretary", "duty"].includes(k) ? k : "house"; };

function renderHelpers() {
  const box = $("#helpers");
  const on = hpPick();
  box.innerHTML = `<div class="jhead"><h1>${T("Helpers", "帮手")}</h1></div>
    <div class="hp-team">${HELPERS().map(([k, name, what, does, tag, lit]) => `<button class="hp-card ${k === on ? "on" : ""}" data-action="hp-pick" data-k="${k}" aria-pressed="${k === on}">
      <span class="hp-n"><b>${name}</b><small>${what}</small><span class="hp-tag ${lit ? "lit" : ""}">${tag}</span></span><span class="hp-d">${does}</span></button>`).join("")}</div>
    <div class="hp-panel">${on === "house" ? housePanel() : on === "secretary" ? secretaryPanel() : dutyPanel()}</div>`;
}

const hpSwitch = (label, on, attrs) => `<button class="switch ${on ? "on" : ""}" role="switch" aria-checked="${Boolean(on)}" aria-label="${esc(label)}" ${attrs}><span></span></button>`;
const hpRow = (title, tip, ctl) => `<div class="hp-row"><div class="hp-t">${title}<small>${tip}</small></div>${ctl}</div>`;
const hpHead = (title, n) => `<h3>${title}${n ? ` <span class="meta">${n}</span>` : ""}</h3>`;
const hpNote = (text) => `<div class="empty">${text}</div>`;

function housePanel() {
  const part = (k, title, tip) => hpRow(title, tip, hpSwitch(title, partOn(k), `data-action="hp-part" data-k="${k}" data-on="${partOn(k) ? "" : "1"}"`));
  const ac = (ui.secretary || {}).autoclose, last = ac && ac.last;
  const h = hui.house || { soon: [], next: [], log: [] };
  const soon = list(h.soon).filter((x) => partOn("wake") || x.status === ""), next = partOn("stale") ? list(h.next) : [], log = list(h.log);
  const shown = hui.more ? log : log.slice(0, 8);
  return `<p class="hp-lead">${T("Works by rule: no model, no tokens of its own. (A session it tells something takes a turn, as when you write to it.)", "按规则办事，不用模型，自己不花 token。（它告诉 session 一件事，那个 session 会回一轮，和你发消息一样。）")}</p>
    ${part("watch", T("Pass on results", "盯结果"), T("PRs, builds, Jira issues and other tasks a task waits for: its session is told when there is a result", "任务在等的 PR、构建、Jira 单和别的任务，有结果就告诉它的 session"))}
    ${part("waits", T("What you wait for", "在等什么"), T("A PR you asked changes on, and what a task waits for from someone on a PR, a Jira issue or a Confluence page: the pet says when it is worth another look or time to ask, and you decide whether the session takes it up. The board also says when a card can be closed", "你要求修改过的 PR，和任务在等别人做的事（PR、Jira 单子、Confluence 页面）：值得再看一眼、或该问一次了，小猫说一声，要不要交给 session 由你定；卡片可以收尾时看板上也会写出来"))}
    ${part("wake", T("Bring up dated work", "到点叫醒"), T("A Claude todo with a day: that morning its session is told, or its card gets a button", "带日期的 Claude 待办：那天早上告诉它的 session；session 不在了，卡片上出按钮"))}
    ${part("stale", T("Out-of-date next steps", "卡片过期"), T("“Next” has waited on you for a day, yet nothing on the card is yours to answer or do: its session is asked to put it right", "“下一步”说等你已经一天，卡上却没有要你回答或去做的事：让它的 session 改"))}
    ${ac ? hpRow(T("Tick finished todos", "勾掉办完的待办"), `<span title="${esc(secCloseTip())}">${T("Its PR merged, its issue closed, its build passed", "待办等的 PR 合并了、单子关了、构建过了")}</span>${last ? ` · ${T("last", "上次")} ${ago(last.at)}` : ""}`,
      hpSwitch(T("Tick finished todos", "勾掉办完的待办"), ac.enabled, `data-action="hp-sec" data-op="secretary-autoclose" data-on="${ac.enabled ? "" : "1"}"`)) : ""}
    ${part("tidy", T("Tidy up", "清理"), T("Once a day: unbinds sessions of finished tasks once quiet for a week and clears HQ's own leftovers. Worktrees are only listed: you pick what goes", "每天一次：解绑已结束任务里安静了一周的 session，清掉 HQ 自己的旧数据。worktree 只列出来，删哪些由你定") + ` <button class="lnk" data-action="wt-open">${T("See worktrees", "看 worktree")}</button>`)}
    ${hui.error ? `<div class="jwarn">${esc(hui.error)}</div>` : ""}
    ${hpHead(T("Coming up", "接下来会叫醒"), soon.length)}
    ${!partOn("wake") && soon.length ? hpNote(T("Switched off: nothing will be brought up.", "已关闭：到日子也不会提。")) : ""}
    ${soon.map(soonRow).join("") || hpNote(hui.house ? T("Nothing dated. A Claude todo counts when it opens with a day (“01-05 …”) or you give it one.", "没有带日期的。Claude 待办以日期开头（“01-05 …”），或你给它定了日期，就会列在这里。") : jt("loading"))}
    ${next.length ? hpHead(T("“Next” looks out of date", "“下一步”看着过期"), next.length) + next.map((x) => hpItem(x, esc(x.text), wakeOf(x) + dismissBtn(x.id))).join("") : ""}
    ${hpHead(T("What it did", "做过的事"))}
    ${shown.map((x) => `<div class="hp-row"><div class="hp-t"><span title="${esc(list(x.did).join("\n"))}">${logWords(x)}</span><small>${x.task ? `${relId(x.task)} · ` : ""}<span data-ago="${esc(x.at)}">${ago(x.at)}</span></small></div>
      ${x.undone ? `<span class="hp-tag">${T("Undone", "已撤销")}</span>` : x.undo ? `<button class="btn small" data-action="hp-undo" data-id="${esc(x.id)}">${T("Undo", "撤销")}</button>` : ""}</div>`).join("") || (hui.house ? hpNote(T("Nothing yet.", "还没有。")) : "")}
    ${log.length > shown.length || hui.more ? `<button class="lnk" data-action="hp-more">${hui.more ? T("Show less", "收起") : T(`${log.length - shown.length} earlier`, `更早的 ${log.length - shown.length} 条`)}</button>` : ""}`;
}
const hpItem = (x, text, ctl) => `<div class="hp-row"><div class="hp-t">${text}<small>${relId(x.task)} ${esc(x.title)}</small></div><span class="hp-ctl">${ctl}</span></div>`;
const dismissBtn = (id) => `<button class="lnk" data-action="hp-dismiss" data-id="${esc(id)}">${T("Leave it", "不用管")}</button>`;
// The button its card has too: resume its last session with this, or start one.
const wakeOf = (x) => { const t = taskById(x.task), w = t && watched(t).find((y) => y.key === x.id); return w ? wakeButton(t, w) : ""; };
function soonRow(x) {
  const how = { new: "", sent: T("its session was told", "已告诉 session"), dismissed: T("left alone", "不用管"), past: T("long past", "早就过了") }[x.status] || "";
  return hpItem(x, `<b class="hp-day ${x.status === "new" ? "hp-now" : ""}">${esc(dayWord(x.day))}</b> ${esc(list(x.texts).join(T("; ", "；")))}`,
    x.status === "new" ? wakeOf(x) + dismissBtn(x.id) : how ? `<span class="hp-tag">${how}</span>` : dismissBtn(x.id));
}
function logWords(x) {
  const t = esc(x.text || ""), how = { done: x.what === "pr" ? T("merged", "已合并") : x.what === "jenkins" ? T("passed", "通过") : T("done", "已完成"), failed: T("failed", "失败"), news: T("has news", "有新进展"), due: T("is due to be asked about", "该问一次了"),
    drop: T("given up", "没做成就关了"), late: T("running late", "超时"), none: T("not found", "查不到") }[x.state] || "";
  switch (x.kind) {
    case "tick": return `${x.state === "drop" ? T("Dropped a todo", "把待办标成不做") : T("Ticked a todo", "勾掉了待办")}${T(": ", "：")}${t}`;
    case "back": return `${T("Yours to do now", "可以做了，放回「等你」")}${T(": ", "：")}${t}`;
    case "told": return `${T("Told its session", "告诉了 session")}${T(": ", "：")}${t} ${how}`;
    case "wake": return `${T(`Brought up on its day (${x.day})`, `到日子了（${x.day}），交给了 session`)}${T(": ", "：")}${t}`;
    case "wrap": return `${T("Told its session the card can probably be closed", "告诉 session：这张卡可以收尾了")}`;
    case "next": return `${T("Asked its session to put “next” right", "让 session 改“下一步”")}${T(": ", "：")}${t}`;
    default: return x.n ? T(`Unbound ${x.n} session${x.n === 1 ? "" : "s"} of finished tasks`, `解绑了 ${x.n} 个已结束任务的 session`) : T("Cleared HQ's own leftovers", "清掉了 HQ 自己的旧数据");
  }
}

function secretaryPanel() {
  const st = ui.secretary || {}, lead = `<p class="hp-lead">${T("Uses a model. Reads the board and drafts; anything it would change, it asks you first.", "用模型。读看板、起草；要改什么都先问你。")}</p>`;
  if (hui.secError) return lead + hpNote(esc(hui.secError));
  if (!ui.secretary) return lead + hpNote(jt("loading"));
  if (!secGo()) return lead + `<button class="btn primary" data-action="open-secretary">${T("Set up…", "设置…")}</button>`;
  const card = secId() && taskById(secId()), n = card ? openAsks(card).length : 0, g = ui.secGlance || {}, fd = st.feed || {}, sch = st.schedule || {};
  // The weekly report has a switch here only while it is on: reports of the user's own come on a timetable (the duty officer).
  const weekly = sch.enabled && sch.reports !== false, r0 = list(st.reports).find((r) => weekly || new Date() - new Date(r.date) < 14 * 86400000);
  return `${lead}<div class="hp-row"><span class="secface${g.busy ? " ring" : ""}">${face(g.busy ? "working" : secAsleep(g.lastAt) ? "sleeping" : "idle", 34)}</span>
      <div class="hp-t">${g.busy ? T("Working…", "正在干活…") : g.lastAt ? T(`Last replied ${ago(g.lastAt)}`, `${ago(g.lastAt)}回过话`) : T("Ask it how a task is doing, or what waits on you", "问它某个任务怎么样了、什么在等你")}
      ${n ? `<small>${T(`${n} proposal${n === 1 ? "" : "s"} waiting on you`, `${n} 条建议在等你回应`)}</small>` : ""}</div>
      <button class="btn small primary" data-action="open-secretary">${T("Open the chat", "打开对话")}</button></div>
    ${lookSwitchRow(st)}
    ${weekly ? hpRow(T("Weekly report", "写周报"), (sch.next ? T(`Next: ${jwhen(sch.next)}. `, `下一次：${jwhen(sch.next)}。`) : "") + T("For one of your own, write it as common work with a time: see Duty officer", "想要自己的写法，写成常见的活再定个时间：见值班员"),
      hpSwitch(T("Weekly report", "写周报"), true, `data-action="hp-sec" data-op="secretary-reports" data-on=""`)) : ""}
    ${hpRow(T("Scan Zulip · Jira", "扫 Zulip · Jira"), `<span title="${esc(secFeedTip())}">${T("New messages and issues become quick notes", "新的私信和单子记进「记一笔」")}</span>${fd.last ? ` · ${T("last", "上次")} ${ago(fd.last.at)}` : ""}`,
      hpSwitch(T("Scan Zulip · Jira", "扫 Zulip · Jira"), fd.enabled, `data-action="hp-sec" data-op="secretary-feed" data-on="${fd.enabled ? "" : "1"}"`))}
    ${r0 ? hpRow(T("Latest report", "最近一份报告"), esc(r0.date), `<button class="btn small" data-action="open" data-path="${esc(r0.path)}">${T("Read", "看")}</button><button class="btn small" data-action="hp-copy" data-path="${esc(r0.path)}">${T("Copy", "复制")}</button>`) : ""}
    ${lookTold(st)}`;
}

function dutyPanel() {
  const all = list((ui.board || {}).projects), duties = all.filter((p) => list(p.auto).length);
  const jobs = allRecur(), noRunner = (jui.data || {}).runner === false && !jobs.length, can = all.filter((p) => p.kind === "duty" && !["done", "abandoned"].includes(p.status));
  return `<p class="hp-lead">${T("Looks after one duty. For now it takes work in: a task is made in the duty when its time comes, or when someone asks for your review on GitHub. What goes out (comments, approvals, merges) stays with you.", "管一项职责。现在做的是接活：到了时间，或者有人在 GitHub 上请你 review，就在这项职责里建卡。对外的一步（评论、批准、合并）都留给你。")}</p>
    ${hpHead(T("On a timetable", "定期的活"), jobs.length)}
    ${noRunner ? hpNote(T("Scheduled jobs can't run here: not on Windows yet; on a Mac, reinstall Claude Pet.", "这里跑不了定时任务：Windows 上还没有这个功能；Mac 上请重新安装 Claude Pet。")) : `
    ${jobs.map(recurRow).join("") || hpNote(T("None. A weekly report, a hand-over, a check: you write what is to be done and when, and the task is made then.", "没有。周报、交接、巡检都行：做什么、什么时候做由你写，到点就建卡。"))}
    ${can.length ? `<div class="hp-row"><div class="hp-t"><small>${T("Add another:", "再加一件：")} ${can.map((p) => `<button class="lnk" data-action="p-recur-add" data-p="${esc(p.name)}">＋ ${esc(p.title || p.name)}</button>`).join(" · ")}</small></div></div>`
      : `<div class="hp-row"><div class="hp-t"><small>${T("It belongs to a duty: make one with ＋ New first.", "它归在一项职责下：先点 ＋ 新建 建一项。")}</small></div></div>`}`}
    ${hpHead(T("When asked for your review", "有人请你 review"))}
    ${hui.secError ? hpNote(esc(hui.secError)) : intakeScanRow()}
    ${hpHead(T("Duties that take these in", "由这些职责接"), duties.length)}
    ${duties.map((p) => hpRow(esc(p.title || p.name), list(p.auto).map((k) => intakeSummary(p, k)).join(""), `<button class="btn small" data-action="p-open" data-p="${esc(p.name)}">${T("Open", "打开")}</button>`)).join("")
      || hpNote(T("None. Switch it on in a duty's page, under How work comes in.", "还没有。在职责页的「来活方式」里打开。"))}`;
}

function recurRow(j) {
  const pr = projectByName(j.recur.project), last = recurLast(j), run = list(j.runs).find((r) => r.status !== "skipped");
  const gone = !pr || !list(pr.templates).some((x) => x.name === j.recur.template);
  const when = `${esc(scheduleText(j.schedule))} · ${recurStart(j)} · ${j.enabled ? ((j.next || [])[0] ? T(`next ${esc(jwhen(j.next[0]))}`, `下次 ${esc(jwhen(j.next[0]))}`) : "") : T("paused", "暂停中")}`;
  const bad = gone ? T("Its common work is gone: it will fail until that is back", "这个常见的活已经不在了：到点会失败，要先把它加回来")
    : run && run.status !== "ok" && run.status !== "running" ? T(`Its last run failed: see it among the scheduled jobs below`, `上次没跑成：在下面的定时任务里看原因`) : "";
  return hpRow(`<b>${esc(j.recur.template)}</b> · <button class="lnk" data-action="p-open" data-p="${esc(j.recur.project)}">${esc((pr || {}).title || j.recur.project)}</button>`,
    when + (last ? `<br>${T("Last one", "最近一次")} ${relId(last.id)} ${esc(last.title)} · ${esc(STATUS_WORD[last.status] || last.status)}` : "") + (bad ? `<br><span class="hp-bad">${bad}</span>` : ""),
    `<span class="hp-ctl"><button class="btn small" data-action="hp-run" data-id="${esc(j.id)}" ${j.running || gone ? "disabled" : ""}>${T("Run now", "现在就跑")}</button>${hpSwitch(j.recur.template, j.enabled, `data-action="p-job-toggle" data-id="${esc(j.id)}" data-on="${j.enabled ? "" : "1"}"`)}</span>`);
}

async function helpersAction(d) {
  const run = async (fn, ok) => { try { await fn(); if (ok) toast(ok); } catch (e) { toast(String(e.message || e), true); } return refresh(true); };
  switch (d.action) {
    case "hp-pick": savePref("hq-helper", d.k); return render();
    case "hp-part": savePref("hq-" + d.k, d.on ? "1" : "0"); return render();
    case "hp-more": hui.more = !hui.more; return render();
    case "hp-sec": return run(async () => { ui.secretary = await apiObj(d.op, { on: Boolean(d.on) }); }, d.on ? T("On", "已开启") : T("Off", "已关闭"));
    case "hp-copy": return apiObj("read-doc", { path: d.path, cwd: "" }).then((r) => (r.text ? copyText(r.text, T("Report copied", "周报已复制")) : toast(T("Nothing to copy: open it with Read", "读不到内容，点「看」打开"), true)), (e) => toast(String(e.message || e), true));
    case "hp-run": return run(() => api("job-run", { id: d.id }), T("Running: its task shows in a moment, unless one of that title is still open", "在跑了，任务卡一会儿就出来；同名的卡还开着就不再建")).then(() => setTimeout(() => refresh(true), 2500));
    case "hp-undo": return run(() => api("house-do", { action: "undo", id: d.id }), T("Undone", "已撤销"));
    case "hp-dismiss": return run(() => api("house-do", { action: "dismiss", id: d.id }), T("It won't come up again", "不再提了"));
  }
}
