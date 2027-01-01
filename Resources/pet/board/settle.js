// What a task still waits for, and closing it: the links HQ watches for it (`hq watch`), the dates on
// your todos, and the question about the todos still open when a task is closed (`hq finish`).
// Loaded after board.js, whose helpers it uses.

// ---- dates on your todos: `due` a day, or `later`, not before a day
const dayIso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const dayIn = (n) => { const d = new Date(); return dayIso(new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)); };
const daysTo = (day) => { const now = new Date(); return Math.round((new Date(day + "T00:00:00") - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000); };
function dayWord(day) {
  const n = daysTo(day), d = new Date(day + "T00:00:00");
  if (isNaN(d)) return day;
  if (n === 0) return T("today", "今天");
  if (n === 1) return T("tomorrow", "明天");
  if (n > 1 && n < 7) return d.toLocaleDateString(T("en-US", "zh-CN"), { weekday: "short" });
  return d.toLocaleDateString(T("en-US", "zh-CN"), { month: "short", day: "numeric", year: d.getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}
// `place`: the same todo can be drawn on the page and in its task's window, each with its own menu.
function dateButton(t, x, place) {
  const key = `${place}|${t.id}|${x.i}`, open = ui.dateMenu === key;
  const n = x.due ? daysTo(x.due) : 0;
  const label = putOff(x) ? T(`back ${dayWord(x.later)}`, `${dayWord(x.later)}再提`)
    : x.due ? (n < 0 ? T(`${-n}d overdue`, `过期 ${-n} 天`) : dayWord(x.due))
    : T("Set a date", "定日期");
  const dow = new Date().getDay(), fri = (5 - dow + 7) % 7 || 7, mon = (1 - dow + 7) % 7 || 7;
  const picks = [["due", dayIn(0), T("Do it today", "今天做")],
    ["due", dayIn(fri), dow === 5 || dow === 6 || dow === 0 ? T("By next Friday", "下周五前") : T("By Friday", "周五前")],
    ["later", dayIn(1), T("Bring it back tomorrow", "明天再提")],
    ["later", dayIn(mon), T("Bring it back on Monday", "下周一再提")],
    ["", "", T("No date", "不定日期")]];
  return `<span class="dsplit"><button class="due ${putOff(x) || !x.due ? "" : n < 0 ? "over" : n === 0 ? "now" : "set"}" data-action="date-menu" data-key="${esc(key)}" aria-haspopup="menu" aria-expanded="${open}"
      title="${T("When you want to do it, or see it again", "什么时候做，或者什么时候再提醒")}">${esc(label)}</button>${open ? `<div class="menu" role="menu">${picks.map(([k, day, w]) =>
      `<button class="mitem" role="menuitem" data-action="date-pick" data-task="${esc(t.id)}" data-i="${x.i}" data-text="${esc(x.text)}" data-k="${k}" data-day="${day}"><span class="tick">${(k ? x[k] === day : !x.due && !x.later) ? "✓" : ""}</span>${w}</button>`).join("")}</div>` : ""}</span>`;
}
// "⋯" on an open todo: make it a task of its own. The todo stays, waiting for that task.
function splitButton(t, x) {
  if (x.state !== "open" || !isOpen(t)) return "";
  const key = `split|${t.id}|${x.i}`, open = ui.dateMenu === key, busy = splitting.has(`${t.id}|${x.text}`);
  const item = (start, word, tip) => `<button class="mitem" role="menuitem" data-action="split-todo" data-task="${esc(t.id)}" data-i="${x.i}" data-text="${esc(x.text)}" data-start="${start}" title="${esc(tip)}">${word}</button>`;
  return `<span class="dsplit"><button class="icon more" ${busy ? "disabled" : ""} data-action="date-menu" data-key="${esc(key)}" aria-haspopup="menu" aria-expanded="${open}" title="${T("More", "更多")}">⋯</button>${open ? `<div class="menu" role="menu">
    ${item("", T("Make it its own task", "拆成单独任务"), T("A new card with this as its next step; the todo here waits for it", "建一张新卡，下一步就是这条；这里的待办改成等它完成"))}
    ${item("1", T("…and start it now", "拆出来，现在就开始"), T("The same, and a session starts on the new card", "同上，并在新卡上开一个 session"))}</div>` : ""}</span>`;
}
const splitting = new Set();
async function splitTodo(d) {
  ui.dateMenu = null;
  const key = `${d.task}|${d.text}`;
  if (splitting.has(key)) return;
  splitting.add(key);
  render();
  let id = "";
  try {
    id = JSON.parse(await api("split", { task: d.task, index: Number(d.i), text: d.text })).task;
    toast(T(`Made ${id}; the todo waits for it`, `已建 ${id}，这条待办改成等它完成`));
  } catch (e) { toast(String(e.message || e), true); }
  finally { splitting.delete(key); }
  await refresh();
  if (id && d.start) return launchTask(id, false);
}
async function pickDate(d) {
  ui.dateMenu = null;
  const t = taskById(d.task), x = t && t.todos.find((y) => y.i === Number(d.i) && y.text === d.text);
  if (x) { delete x.due; delete x.later; if (d.k) x[d.k] = d.day; }   // shows at once; the read after saving confirms it
  render();
  return act("todo-date", { task: d.task, index: Number(d.i), text: d.text, ...(d.k ? { [d.k]: d.day } : {}) },
    d.k === "later" ? T(`Back ${dayWord(d.day)}`, `${dayWord(d.day)}再提`) : d.k ? T(`Due ${dayWord(d.day)}`, `定在${dayWord(d.day)}`) : T("Date removed", "已去掉日期"));
}

// ---- what HQ watches for a task: PRs, Jenkins builds, Jira issues, other tasks (WatchController looks every
// few minutes and tells the task's session; one that has ended is only told when you say so)
const watchLen = (sec) => {
  const m = Math.max(1, Math.round(sec / 60)), h = Math.floor(m / 60), r = m % 60;
  if (m < 60) return T(`${m}m`, `${m} 分钟`);
  if (h >= 48) return T(`${Math.round(h / 24)}d`, `${Math.round(h / 24)} 天`);
  return r && h < 10 ? T(`${h}h ${r}m`, `${h} 小时 ${r} 分`) : T(`${h}h`, `${h} 小时`);
};
// [class, words] of one watched link.
function watchWords(w) {
  if (w.kind === "wait") return waitWords(w);
  if (w.kind === "day") return ["late", daysTo(w.day) ? T(`Was for ${dayWord(w.day)}`, `定在${dayWord(w.day)}，已经过了`) : T("For today", "定在今天")];
  if (w.kind === "wrap") return ["ok", w.prs === 0 ? T("quiet for a day, with nothing left on the card", "一天没有动静，卡上也没有剩下的事") : T("its PRs are done and nothing is left on the card", "PR 都结束了，卡上也没有剩下的事")];
  if (w.kind === "next") return ["late", T("“Next” waits on you, but nothing here is yours to do", "“下一步”说等你，但没有要你做的事")];
  const ran = w.started ? ((w.finished ? Date.parse(w.finished) : Date.now()) - Date.parse(w.started)) / 1000 : 0;
  const took = ran > 0 ? T(` after ${watchLen(ran)}`, `，跑了 ${watchLen(ran)}`) : "";
  if (w.kind === "task" && w.state === "drop") return ["late", T("Abandoned", "放弃了，不做了")];
  if (w.kind === "task" && w.state === "none") return ["late", T("No such task any more", "找不到这个任务了")];
  if (w.kind === "task" && w.state !== "done") {
    const x = taskById(w.key);
    return [w.late ? "late" : "run", T("Not done yet", "还没完成") + (x && isOpen(x) ? T(` (${LANE_NAME[lane(x)]})`, `（${LANE_NAME[lane(x)]}）`) : "") + (w.late ? T(", past the time expected", "，超过预计时间") : "")];
  }
  if (w.state === "failed") return ["bad", T("Failed", "失败") + took];
  if (w.state === "drop") return ["late", T("Closed without merging", "没有合并就关闭了")];
  if (w.state === "done") return ["ok", w.kind === "pr" ? T("Merged", "已合并") : w.kind === "jira" || w.kind === "task" ? T("Done", "已完成") : T("Passed", "通过") + took];
  if (w.state === "none") return ["late", T("Can't look it up", "查不到") + (w.why ? T(`: ${w.why}`, `：${w.why}`) : "")];
  if (w.state === "new" || !w.state) return ["run", T("Just added — not looked at yet", "刚开始盯")];
  const plan = w.expect || w.est;
  if (w.kind === "jenkins") {
    if (!ran) return ["run", T("Waiting to start", "还没开始跑")];
    if (w.late) return ["late", T(`Running for ${watchLen(ran)}, past the ${plan ? watchLen(plan) : "time"} expected`, `已跑 ${watchLen(ran)}，超过预计的${plan ? ` ${watchLen(plan)}` : "时间"}`)];
    return ["run", T(`Running for ${watchLen(ran)}`, `已跑 ${watchLen(ran)}`) + (plan ? T(`, about ${watchLen(plan)} expected`, `，预计 ${watchLen(plan)}`) : "")];
  }
  const over = w.late ? T(", past the time expected", "，超过预计时间") : "";
  if (w.kind === "jira") return [w.late ? "late" : "run", T("Not done yet", "还没完成") + over];
  const ci = { failed: T(", CI failed", "，CI 没通过"), running: T(", CI running", "，CI 在跑"), passed: T(", CI passed", "，CI 已通过") }[w.checks] || "";
  return [w.late || w.checks === "failed" ? "late" : "run", T("Waiting to merge", "等合并") + ci + over];
}
// Its links, and what the housekeeper brought up (helpers.js) while that is switched on.
const watched = (t) => list(t.watch).filter((w) => w.kind === "day" ? pref("hq-wake", "1") !== "0" : w.kind === "next" ? pref("hq-stale", "1") !== "0" : w.kind === "wrap" ? waitsOn() : w.kind !== "wait" || waitsOn() || w.explicit);
const waitsOn = () => pref("hq-waits", "1") !== "0";
// What it waits for from other people that has moved (hqlib/waits.py).
const waitNews = (t) => (isOpen(t) && waitsOn() ? list(t.watch).filter((w) => w.kind === "wait" && calls(w)) : []);
const justDue = (e) => Boolean(e.due) && !e.commits && !list(e.builds).length;
// [class, words] of something waited for: what is new, else the last thing known.
function waitWords(w) {
  const e = w.event || {}, pr = w.pr || {}, run = w.run;
  if (untold(w)) {
    const out = [], n = list(e.builds).length, ok = list(e.builds).filter((b) => b.result === "SUCCESS").length;
    if (justDue(e)) { const why = e.why ? ` · ${T(e.why.en, e.why.zh)}` : "";
      return ["late", (w.due && daysTo(e.due) ? T(`Time to ask: was for ${dayWord(e.due)}`, `该问一次了，定在${dayWord(e.due)}`) : T("Time to ask", "该问一次了")) + why]; }
    if (e.over && e.over !== "done") return e.over === "merged" ? ["ok", T("Merged", "已合并")] : ["late", T("Closed without merging", "没有合并就关闭了")];
    if (e.moved) out.push(T(`${e.moved_from} → ${e.moved}`, `状态 ${e.moved_from} → ${e.moved}`));
    if (list(e.prs).length) out.push(T(`${e.prs.length} PR${e.prs.length === 1 ? " names" : "s name"} it`, `有 ${e.prs.length} 个 PR 的标题里写了它`));
    if (e.edits) out.push(T(`edited ${e.edits === 1 ? "once" : `${e.edits} times`}`, `页面改了 ${e.edits} 次`));
    if (e.asked) out.push(T("Your review was asked for again", "又请你 review"));
    if (e.commits) out.push(T(`${e.commits} new commit${e.commits === 1 ? "" : "s"}`, `${e.commits} 个新 commit`));
    if (e.replies) out.push(T(`${e.replies} new repl${e.replies === 1 ? "y" : "ies"}`, `${e.replies} 条新回复`));
    if (n) out.push(ok === n ? T(`${n} build${n === 1 ? "" : "s"} passed`, `${n} 个构建都通过了`) : ok ? T(`${ok} of ${n} builds passed`, `${n} 个构建里 ${ok} 个通过`) : T(`${n} build${n === 1 ? "" : "s"} finished, none passed`, `跑完 ${n} 个构建，都没通过`));
    if (ok && ok < n && e.passed) out.push(T("the last one did", "最后一次通过了"));
    if (e.idle) out.push(T("nothing more for a day", "一天没有再动了"));
    if (e.due) out.push(T("the day to ask is here", "到了该问的日子"));
    return e.calls ? [n && !ok ? "late" : "ok", T("New: ", "有新进展：") + out.join(T(", ", "，"))] : ["run", T("Still at it: ", "对方还在改：") + out.join(T(", ", "，"))];
  }
  const due = w.due ? T(` · reminds you to ask ${dayWord(w.due)}`, ` · ${dayWord(w.due)}提醒你问一次`) : "";
  if (!w.looks) return ["run", (w.url && /^https?:/.test(w.url) ? T("HQ can't look this one up", "HQ 查不到它的进展") : T("HQ can't look this one up: say so when it has come", "HQ 查不到它的进展，等到了说一声")) + (waitsOn() ? due : "")];
  if (!waitsOn()) return ["run", T("Not looked at: switched off under Helpers", "没有在看：在「帮手」里关掉了")];
  if (!w.looked) return ["run", T("Just added — not looked at yet", "刚加上，还没看过")];
  const since = (w.added ? T(` · waiting since ${dayWord(w.added.slice(0, 10))}`, ` · 从${dayWord(w.added.slice(0, 10))}开始等`) : "") + due;
  if (w.info && w.info.status) return ["run", T(`Still ${w.info.status}, nothing new`, `还是 ${w.info.status}，没有新动静`) + since];
  if (pr.draft) return ["run", T("The PR is a draft now", "PR 改成草稿了") + since];
  if (!run) return ["run", T("Nothing new yet", "还没有新动静") + since];
  const how = run.running ? T("is running", "正在跑") : run.result === "SUCCESS" ? T("passed", "通过") : run.result === "ABORTED" ? T("was stopped", "被中止") : T("did not pass", "没通过");
  return ["run", (run.head ? T(`Newest commit: ${run.name} ${how}`, `最新 commit：${run.name} ${how}`) : T(`Newest commit not run yet; last was ${run.name}, on an older one`, `最新 commit 还没跑过，上次 ${run.name} 跑的是旧的`)) + since];
}
const untold = (w) => Boolean(w.event && w.event.status === "new");
// Worth calling you for: not the pushes and failed builds of somebody still trying (waits.calls_you).
const calls = (w) => untold(w) && (w.kind !== "wait" || w.event.calls !== false);
// The session a result is for when none is running: a background one at rest between turns (the pet can't
// tell it), else the task's last one. The message waits in that session's outbox.
const attended = (t) => liveFor(t.id).some((s) => !s.resting);
const watchSession = (t) => (attended(t) ? null : liveFor(t.id)[0] || earlierSessions(t)[0] || null);
// News from other people, and closing the card, are yours to pass on: to the session at work on it too.
const passSession = (t, w) => (["wait", "wrap"].includes(w.kind) && liveFor(t.id)[0]) || watchSession(t);
const wakeItem = (sid, w) => obList(sid).find((x) => list(x.watch).includes(w.event.id));
// Resume the task's last session with it; for dated work with no session to resume, start one.
function wakeButton(t, w) {
  const r = untold(w) ? passSession(t, w) : null, live = r && liveFor(t.id).includes(r);
  if (!r) return untold(w) && w.kind === "day" && !attended(t) ? `<button class="btn small" data-action="do-todo" data-task="${esc(t.id)}" data-text="${esc(w.name)}">▶ ${T("Do it", "去做")}</button>` : "";
  const going = wakeItem(r.sessionId, w);
  // (Behind a message that failed it waits on you, not on the session: the button says so when clicked.)
  const busy = going && (going.state === "sending" || (going.state === "wait" && !obTrouble(r.sessionId)));
  return `<button class="btn small" data-action="watch-wake" data-task="${esc(t.id)}" data-key="${esc(w.key)}" ${busy ? "disabled" : ""}
      title="${esc(live ? T("Tell its session, which is open, to look at this", "它的 session 开着：把这件事告诉它") : T(`Its session has ended: resume "${r.title || r.sessionId.slice(0, 8)}" in the background and tell it this`, `它的 session 已结束：在后台恢复「${r.title || r.sessionId.slice(0, 8)}」，并把这件事告诉它`))}">${busy ? live ? T("Telling it…", "正在告诉它…") : T("Resuming…", "正在恢复…") : w.kind === "wrap" ? T("Have the session check", "让 session 核对") : w.kind === "wait" && justDue(w.event) ? T("Have the session draft it", "让 session 起草消息") : w.kind === "wait" ? T("Have the session check", "让 session 复查") : T("Resume and tell it", "恢复并告诉它")}</button>`;
}
// "Who: what", its PR, and since when; with news, a button to have it checked and one to go on waiting.
function waitRow(t, w, full) {
  const [cls, words] = watchWords(w), news = untold(w);
  const what = w.what || (w.of !== "pr" ? T("news of it", "有更新") : w.pr && w.pr.own ? T("to review", "review") : T("to update", "更新"));
  const link = w.url ? ` <a href="${webHref(w.url)}" data-action="link" data-url="${esc(w.url)}" title="${esc(w.url)}">${esc(w.name ? w.name.replace(/^PR [^/]+\//, "PR ") : w.url)}</a>` : "";
  const more = !full ? "" : `${news ? (passSession(t, w) ? "" : T(" · no session to tell", " · 没有可以告诉的 session")) : w.event && w.event.status === "sent" ? T(` · last news ${ago(w.event.sent)}, its session was told`, ` · 上次有进展是${ago(w.event.sent)}，已告诉 session`) : ""}
    ${list((w.event || {}).builds).slice(0, 8).map((b) => `<br><a href="${webHref(b.url)}" data-action="link" data-url="${esc(b.url)}">${esc(b.name)}</a> ${esc(b.result)}`).join("")}
    ${news ? list(w.event.prs).slice(0, 8).map((b) => `<br><a href="${webHref(b.url)}" data-action="link" data-url="${esc(b.url)}">${esc(b.name)}</a>${b.base ? ` → ${esc(b.base)}` : ""}`).join("") : ""}
    ${news && w.event.reply ? `<br><a href="${webHref(w.event.reply)}" data-action="link" data-url="${esc(w.event.reply)}">${T("The latest reply", "最近一条回复")}</a>` : ""}
    ${w.then ? `<br>${T("Then: ", "等到后：")}${esc(w.then)}` : ""}`;
  return `<div class="wrow ${cls}"><span class="dot"></span><div class="w-t"${w.auto ? ` title="${esc(T("Added by HQ: you reviewed this PR and have not approved it", "HQ 自己加的：你 review 过这个 PR，还没批准"))}"` : ""}>${w.who ? `<b>${esc(w.who)}</b>${T(": ", "：")}` : ""}${esc(what)}${link}<small><span data-watch="${esc(`${t.id} ${w.key}`)}">${esc(words)}</span>${more}</small>
    ${news && (full || calls(w)) ? `<div class="w-acts">${wakeButton(t, w)}<button class="lnk" data-action="watch-seen" data-id="${esc(w.event.id)}" title="${esc(justDue(w.event) ? T("HQ reminds you again in three days", "三天后再提醒你") : T("You have seen it: HQ goes on looking for what comes after", "你看过了：HQ 接着看后面的"))}">${justDue(w.event) ? T("Three more days", "再等三天") : T("Seen, still waiting", "知道了，接着等")}</button></div>` : ""}</div>
    ${full ? `<button class="lnk" data-action="watch-drop" data-task="${esc(t.id)}" data-url="${esc(`wait:${w.key}`)}" title="${esc(w.of === "pr" ? T("HQ stops looking, until you review the PR again", "HQ 不再查它，等你再次 review 这个 PR 才重新开始") : T("HQ stops looking and takes it off the card", "HQ 不再查它，并从卡上去掉"))}">${T("Stop waiting", "不等了")}</button>` : ""}</div>`;
}
// On Needs you: news, for you to have looked at or not.
const freshWaits = () => inPlay().filter((t) => isOpen(t) && t.id !== secId()).flatMap((t) => waitNews(t).map((w) => [t, w]));
// A task whose PRs are all merged or closed, with nothing left on its card: close it, or say there is more.
const freshWraps = () => inPlay().filter(isOpen).flatMap((t) => watched(t).filter((w) => w.kind === "wrap" && untold(w)).map((w) => [t, w]));
function wrapRow(t, w) {
  return `<div class="wrow ok"><span class="dot"></span><div class="w-t">${T("Ready to close: ", "可以收尾了：")}${esc(watchWords(w)[1])}<small>${w.name ? `${T("Its next step says: ", "“下一步”写着：")}${esc(w.name)}` : ""}</small>
    <div class="w-acts"><button class="btn small" data-action="wrap-close" data-task="${esc(t.id)}">${T("Close the task", "关掉这张卡")}</button>${wakeButton(t, w)}<button class="lnk" data-action="hp-dismiss" data-id="${esc(w.key)}">${T("Not done yet", "还有事")}</button></div></div></div>`;
}
function watchRow(t, w, full) {
  if (w.kind === "wait") return waitRow(t, w, full);
  const [cls, words] = watchWords(w), own = ["day", "next", "wrap"].includes(w.kind);
  if (w.kind === "wrap") return wrapRow(t, w);
  const wake = wakeButton(t, w), r = untold(w) ? watchSession(t) : null;
  const told = !full || !w.event ? "" : w.event.status === "sent" ? T("Its session was told", "已告诉 session")
    : attended(t) ? T("Its session hasn't been told yet", "还没告诉 session") : r ? "" : T("No session to tell", "没有可以告诉的 session");
  return `<div class="wrow ${cls}"><span class="dot"></span><div class="w-t">${w.kind === "task" ? `${relId(w.key)} ${esc((taskById(w.key) || {}).title || "")}` : own ? esc(w.name)
      : `<a href="${webHref(w.url)}" data-action="link" data-url="${esc(w.url)}" title="${esc(w.url)}">${esc(w.name)}</a>`}<small><span data-watch="${esc(`${t.id} ${w.key}`)}">${esc(words)}</span>${told ? ` · ${told}` : ""}${full && w.then && !(w.event && w.event.status === "sent") ? `<br>${T("Then: ", "有结果后：")}${esc(w.then)}` : ""}</small></div>
    ${wake}${full && !watchEnded(w) ? own ? dismissBtn(w.key) : `<button class="lnk" data-action="watch-drop" data-task="${esc(t.id)}" data-url="${esc(`watch:${w.url}`)}" title="${esc(T(`Stop watching ${w.name}`, `不再盯 ${w.name}`))}">${T("Stop watching", "不盯了")}</button>` : ""}</div>`;
}
// "Running for 3h" moves on between rebuilds (paintLive).
function paintWatches() {
  document.querySelectorAll("[data-watch]").forEach((el) => {
    const [id, key] = [el.dataset.watch.split(" ")[0], el.dataset.watch.replace(/^\S+ /, "")];
    const w = list((taskById(id) || {}).watch).find((x) => x.key === key), s = w && watchWords(w)[1];
    if (s && el.textContent !== s) el.textContent = s;
  });
}
// Its result was told: not waited for any more. hq drops it 3 days later. (One with a result and no event waits
// with the others that its todo names.)
const watchEnded = (w) => w.kind !== "wait" && Boolean(w.event) && !untold(w) && ["done", "failed", "drop", "none"].includes(w.state);
// On a card: what is still going or has news; the rest is only in the window.
// `line`: only those of one of the card's three lines (watchLine, habits.js).
function watchOnCard(t, max, line) {
  if (!isOpen(t)) return "";
  const rank = { bad: 0, ok: 1, late: 2, run: 3 };
  const xs = watched(t).filter((w) => (!line || watchLine(w) === line) && (untold(w) || !(["done", "failed", "drop"].includes(w.state) || watchEnded(w))))
    .sort((a, b) => calls(b) - calls(a) || rank[watchWords(a)[0]] - rank[watchWords(b)[0]]);
  return xs.slice(0, max).map((w) => watchRow(t, w)).join("") + (xs.length > max ? `<div class="w-more">${T(`${xs.length - max} more waited for`, `还在等 ${xs.length - max} 件`)}</div>` : "");
}
function watchSection(t) {
  const all = watched(t), xs = all.filter((w) => !watchEnded(w)), past = all.filter(watchEnded), open = ui.watchPast === t.id, on = ui.adding.has(`${t.id}:watch`), k = `addwatch:${t.id}`;
  if (!isOpen(t) && !all.length) return "";
  return `<div class="sec-h"><h3>${T("Waiting for", "在等什么")} ${xs.length ? `<span class="meta">${xs.length}</span>` : ""}</h3>
      ${isOpen(t) ? `<button class="lnk w-add ${on ? "on" : ""}" data-action="toggle-add" data-what="watch" data-task="${esc(t.id)}">${on ? T("Cancel", "取消") : T("+ Add one", "＋ 加一件")}</button>` : ""}</div>
    ${on ? `<div class="row nowrap addbox"><input class="note" data-key="${esc(k)}" data-task="${esc(t.id)}" data-enter="addwatch" placeholder="${T("@Name what they are to do, with a PR, Jira or Confluence link; or a PR, build, issue or T-12 to see finished", "@谁 要做什么 加 PR、Jira 或 Confluence 链接；或只写 PR、构建、Jira 链接、T-12，等它结束")}" value="${esc(draft(k))}"
        title="${T("Optional: the day to ask them again, ~12-28 or ~3d; and at the end what to do then, => check it again. After a bare link, how long it should take: ~12h", "可以写哪天提醒你问一次，如 ~12-28 或 ~3d；末尾可以写等到后做什么，如 => 再复查一遍。只写链接时，还可以写预计时长 ~12h")}">
      <button class="btn small primary" data-action="watch-add" data-task="${esc(t.id)}">${T("Add", "加上")}</button></div>` : ""}
    ${xs.map((w) => watchRow(t, w, true)).join("") || (!isOpen(t) ? "" : `<div class="empty">${T("Waiting for nothing. A PR you asked changes on comes here by itself, and Claude adds what it waits for.", "没有在等的事。你要求修改过的 PR 会自己出现在这里，Claude 在等什么时也会加上。")}</div>`)}
    ${past.length ? `<button class="td-fold stray" data-action="watch-past" data-task="${esc(t.id)}" title="${T("While an open todo names one, it stays until that todo is done", "还有没做完的待办写着它时，等待办做完才消失")}" aria-expanded="${open}">${open ? "▾" : "▸"} ${T(`${past.length} with a result, gone by ${past.length === 1 ? "itself" : "themselves"} after 3 days`, `已有结果 ${past.length} 个，3 天后自动消失`)}</button>${open ? past.map((w) => watchRow(t, w, true)).join("") : ""}` : ""}`;
}
async function watchAdd(task) {
  const k = `addwatch:${task}`, text = (ui.drafts[k] || "").trim();
  if (!text) return;
  try { await api("watch", { action: "add", task, text }); }
  catch (e) { return toast(String(e.message || e), true); }   // what you typed stays, to be put right
  delete ui.drafts[k];
  ui.adding.delete(`${task}:watch`);
  toast(T("Added — you are told when something happens", "加上了，有进展会告诉你"));
  await refresh();
}

// ---- tasks that came out of one another: `from: T-…` on the newer card is the only record
// A task continued on a new card is still that task: what came out of its earlier cards counts.
function lineOf(t) {
  const line = [t.id];
  for (let x = t, was; (was = x.from && taskById(x.from)) && !line.includes(was.id) && was.next === `continued in ${x.id}`; x = was) line.push(was.id);
  return line;
}
function spunFrom(t) {
  const line = lineOf(t);
  return tasks().filter((x) => line.includes(x.from) && !line.includes(x.id)).sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
}
// The open tasks that watch this one.
function waitingFor(t) {
  const line = lineOf(t);
  return tasks().filter((x) => x.id !== t.id && isOpen(x) && list(x.watch).some((w) => w.kind === "task" && line.includes(w.key) && !(w.event && w.event.status === "sent")));
}
function relId(id) {
  const t = taskById(id);
  return t ? `<span class="tid link" data-action="goto" data-task="${esc(id)}" title="${esc(t.title)}">${esc(id)}</span>` : `<span class="tid">${esc(id)}</span>`;
}
// On a card: the task it came from, and the last two that came out of it.
function relOnCard(t) {
  const kids = spunFrom(t), ids = kids.slice(-2).map((x) => relId(x.id));
  return (t.from ? `<div class="kc-rel">${T(`From ${relId(t.from)}`, `从 ${relId(t.from)} 衍生`)}</div>` : "")
    + (kids.length ? `<div class="kc-rel">${kids.length > 2 ? T(`Led to ${kids.length} tasks, last ${ids.join(", ")}`, `衍生了 ${ids.join("、")} 等 ${kids.length} 个`) : T(`Led to ${ids.join(", ")}`, `衍生了 ${ids.join("、")}`)}</div>` : "");
}
function relSection(t) {
  const on = ui.adding.has(`${t.id}:spin`), [k, bg, fo] = ["spin", "spinbg", "spinfocus"].map((x) => `${x}:${t.id}`);
  const row = (word, id) => {
    const x = taskById(id);
    return `<div class="relrow"><span class="r-k">${word}</span>${relId(id)}<div class="r-t">${x ? esc(x.title) : `<span class="faint">${T("not on the board any more", "已经不在看板上")}</span>`}${x && isOpen(x) && x.next ? `<small>${esc(x.next)}</small>` : ""}</div>
      ${x ? `<span class="r-s">${x.status === "abandoned" ? STATUS_SHORT.abandoned : lane(x) === "done" ? T("Done", "完成") : LANE_NAME[lane(x)]}</span>` : ""}</div>`;
  };
  return `<div class="sec-h"><h3>${T("Related tasks", "相关任务")}</h3>
      <button class="lnk w-add ${on ? "on" : ""}" data-action="toggle-add" data-what="spin" data-task="${esc(t.id)}">${on ? T("Cancel", "取消") : T("+ New task from this", "＋ 衍生任务")}</button></div>
    ${on ? `<div class="addbox spinbox">
      <input class="note" data-key="${esc(k)}" data-task="${esc(t.id)}" data-enter="spin" placeholder="${T("What to do", "要做什么")}" value="${esc(draft(k))}">
      <textarea class="note grow" rows="2" data-key="${esc(bg)}" placeholder="${T("Background (optional)", "背景（可不填）")}">${esc(draft(bg))}</textarea>
      <div class="row nowrap"><label class="meta"><input type="checkbox" data-key="${esc(fo)}" ${ui.drafts[fo] === true ? "checked" : ""}> ${T("Add it to Focus too", "同时放进「今天」")}</label><span class="spacer"></span>
        <button class="btn small primary" data-action="spin-off" data-task="${esc(t.id)}">${T("Create", "建卡")}</button></div></div>` : ""}
    ${t.from ? row(T("From", "来自"), t.from) : ""}${spunFrom(t).map((x) => row(T("Led to", "衍生了"), x.id)).join("")}${waitingFor(t).map((x) => row(T("Waits for this", "在等它"), x.id)).join("")}
    ${t.from || spunFrom(t).length || waitingFor(t).length || on ? "" : `<div class="empty">${T("None. A session makes one when you ask it to open a task for something.", "还没有。跟 session 说「另开一个任务：…」，它也会建。")}</div>`}`;
}
const spinning = new Set();
async function spinOff(task) {
  const [k, bg, fo] = ["spin", "spinbg", "spinfocus"].map((x) => `${x}:${task}`);
  const sent = [k, bg, fo].map((x) => [x, ui.drafts[x]]);
  const title = (ui.drafts[k] || "").trim(), t = taskById(task);
  if (!t || spinning.has(task)) return;
  if (!title) return toast(T("Write what to do first", "先写一下要做什么。"), true);
  const plain = (s) => String(s).replace(/"/g, "'").replace(/\s+/g, " ").trim().replace(/[。.!！]+$/, "").toLowerCase();
  const same = spunFrom(t).find((x) => isOpen(x) && plain(x.title) === plain(title));
  if (same) return toast(T(`${same.id} is that task already; none was made`, `${same.id} 已经是这件事了，没有再建。`), true);
  spinning.add(task);
  try {
    const id = String(await api("new", { title, goal: (ui.drafts[bg] || "").trim(), from: task, focus: ui.drafts[fo] === true })).split("\n")[0].trim();
    const more = sent.some(([x, v]) => x !== fo && ui.drafts[x] !== v);   // typed on meanwhile: kept, and the form with it
    for (const [x, v] of sent) if (ui.drafts[x] === v) delete ui.drafts[x];
    saveDrafts();
    if (!more) ui.adding.delete(`${task}:spin`);
    toast(T(`Created ${id}`, `已创建 ${id}`));
  } catch (e) { return toast(String(e.message || e), true); }   // what you typed stays
  finally { spinning.delete(task); }
  await refresh();
}

// Tells the task's session, resuming the last one when it has ended, as a message sent from its conversation does.
function watchWake(task, key) {
  const t = taskById(task), w = t && list(t.watch).find((x) => x.key === key);
  const r = w && untold(w) && w.msg ? passSession(t, w) : null;
  if (!r) return refresh();
  const sid = r.sessionId, was = wakeItem(sid, w), text = w.msg[T("en", "zh")];
  const stuck = obTrouble(sid);
  if (stuck && stuck !== was) {
    toast(T("An earlier message to it wasn't sent — send it again or drop it first", "之前有一条给它的消息没发出去——先重发或删掉那条"), true);
    return openTaskAt(task, sid);
  }
  if (was && ["wait", "sending"].includes(was.state)) return;
  if (was) outboxAct("ob-retry", sid, was.id);
  else outboxAdd(sid, { text, atts: [], message: text, watch: [w.event.id], ...obTask(sid, task) });
  render();
}
// The last of a task's sessions, when all have ended: read now, not from what was shown a while ago. None when one
// is open that takes no messages, or when the folder of the last one is gone: it can't be resumed.
async function lastEnded(t) {
  if (liveFor(t.id).length) return null;
  const rows = await apiJSON("history", { task: t.id });
  ui.history[t.id] = { at: Date.now(), rows: list(rows) };
  if (liveFor(t.id).length) {           // it came up meanwhile
    if (doTarget(t) || doBlocked(t)) return null;
    throw new Error(T("Its session is just coming up: try again in a moment", "它的 session 正在起来，稍等一下再试"));
  }
  const last = earlierSessions(t)[0];
  return last && !last.gone ? last : null;
}
// Resumes that session with a message, as one typed to it would (the outbox), and waits for how it went.
// { session, resumed }, or nothing when it didn't get there: said by then, and not left in the outbox, since
// what it came from takes it back. (`handed`, on the item: whose it is. So it can't be edited there, and a drop is final.)
async function tellEnded(t, sid, message, key) {
  if (obTrouble(sid)) {
    openTaskAt(t.id, sid);
    throw new Error(T("An earlier message to its session is stuck here: settle that one first", "之前有一条给它的消息还卡在这里，先处理那条"));
  }
  outboxAdd(sid, { text: message, atts: [], message, handed: key, ...obTask(sid, t.id) });
  const x = obList(sid).slice(-1)[0], there = () => Object.values(ui.outbox).some((l) => l.includes(x));
  toast(T(`Resuming ${t.id}'s session with it`, `正在恢复 ${t.id} 的 session，并把消息带给它`));
  openTaskAt(t.id, sid);
  while (["wait", "sending"].includes(x.state) && there()) await new Promise((ok) => setTimeout(ok, 250));
  if (["sent", "unsure"].includes(x.state)) return { session: sid, resumed: true };
  if (there()) {
    ui.outbox[sid] = obList(sid).filter((y) => y !== x);
    if (!ui.outbox[sid].length) delete ui.outbox[sid];
    outboxChanged(sid);
    pumpOutbox(sid);
  }
}
// The session has it, or is coming up with it: the watcher must not tell it a second time.
function watchTold(sid, item) {
  if (!item.watch) return;
  api("watch", { action: "sent", session: sid, ids: item.watch, task: item.task || "" }).then(() => refresh(), (e) => toast(String(e.message || e), true));
}

// ---- closing a task with todos still open: each goes to a new card, is dropped, or was done
const openTodosOf = (t) => list(t && t.todos).filter((x) => x.state === "open" && x.text);
const closing = (t, status) => Boolean(t) && isOpen(t) && !isOpen({ status }) && openTodosOf(t).length > 0;
// `status`: what the task becomes; "" for one closed already, whose leftovers are being settled.
function askClose(id, status) {
  if (ui.orcaAsk) closeOrcaAsk();
  if (ui.finishAsk) answerFinishAsk(null);
  if (ui.trustAsk) closeTrustAsk();
  if (ui.wtAsk) answerWtAsk(false);
  const t = taskById(id);
  ui.closeAsk = { task: id, status, dflt: (status || t.status) === "abandoned" ? "drop" : "move", picks: {}, busy: false };
  render();   // draws it
  const b = $("#confirm [data-action=close-go]");
  if (b) b.focus();
}
// A todo as `hq finish` is told it: with its owner, as two people's may read the same.
const settleName = (x) => (x.owner ? `@${x.owner} ${x.text}` : x.text);
const closeKey = (x) => `${x.owner || ""}|${x.text}`;
function drawCloseAsk() {
  const a = ui.closeAsk, box = $("#confirm");
  if (!a) return;
  const t = taskById(a.task);
  // The todos as they are now: one ticked meanwhile is gone, one added is there to pick for.
  const xs = openTodosOf(t);
  if (!t || (!xs.length && !a.status)) return endCloseAsk();
  const pick = (x) => a.picks[closeKey(x)] || a.dflt;
  const moved = xs.filter((x) => pick(x) === "move").length;
  const word = esc(STATUS_SHORT[t.status] || t.status);
  const seg = (x) => `<span class="cl-pick" role="group">${[["move", T("New card", "转到新卡")], ["drop", T("Won't do", "不做")], ["done", T("Already done", "已做完")]].map(([k, l]) =>
    `<button class="${pick(x) === k ? "on" : ""}" aria-pressed="${pick(x) === k}" data-action="close-pick" data-key="${esc(closeKey(x))}" data-k="${k}" ${a.busy ? "disabled" : ""}>${l}</button>`).join("")}</span>`;
  const go = !a.status ? (moved ? T(`Move ${moved} to a new card`, `${moved} 条转到新卡`) : T("Save", "保存"))
    : moved ? T(`Close, ${moved} to a new card`, `关闭，${moved} 条转到新卡`) : T("Close the task", "关闭任务");
  // Drawn again over itself: the focus and the list's scroll stay.
  const had = box.contains(document.activeElement) && document.activeElement.dataset;
  const top = (box.querySelector(".cl-list") || {}).scrollTop || 0;
  box.innerHTML = `<div class="panel cl-panel" role="dialog" aria-label="${T("Close the task", "关闭任务")}">
    <div class="stitle">${a.status ? T(`${esc(a.task)} has ${xs.length} todo${xs.length === 1 ? "" : "s"} still open`, `${esc(a.task)} 还有 ${xs.length} 条没做完`)
      : T(`${esc(a.task)} is ${word}, with ${xs.length} todo${xs.length === 1 ? "" : "s"} still open`, `${esc(a.task)} ${word}，还留着 ${xs.length} 条没做完`)}</div>
    <div class="meta">${a.status ? T("Settle each one, then close. Moved ones go to one new card that points back to this one.", "逐条选好再关。转走的会放进一张新卡，并链接回这张。")
      : T("Settle each one. Moved ones go to one new card that points back to this one.", "逐条选好。转走的会放进一张新卡，并链接回这张。")}</div>
    <div class="cl-list">${xs.map((x) => `<div class="cl-row"><div class="cl-t">${x.owner ? `<span class="who ${x.owner === "me" ? "me" : x.owner === "claude" ? "cl" : ""}">${esc(OWNER_LABEL(x.owner))}</span> ` : ""}${esc(x.text)}</div>${seg(x)}</div>`).join("")}</div>
    <div class="row cf-btns"><button class="btn ghost" data-action="close-cancel" ${a.busy ? "disabled" : ""}>${a.status ? T("Not yet", "先不关") : T("Cancel", "取消")}</button>
      <button class="btn" data-action="close-all" data-k="drop" ${a.busy ? "disabled" : ""}>${T("Drop them all", "全部不做")}</button>
      <button class="btn primary" data-action="close-go" ${a.busy ? "disabled" : ""}>${a.busy ? T("Saving…", "正在保存…") : go}</button></div>
  </div>`;
  box.hidden = false;
  delete box.dataset.ask;
  box.querySelector(".cl-list").scrollTop = top;
  if (had && had.action) {
    const el = [...box.querySelectorAll(`[data-action="${had.action}"]`)].find((b) => (b.dataset.key || "") === (had.key || "") && (b.dataset.k || "") === (had.k || ""));
    if (el) el.focus();
  }
}
function endCloseAsk() {
  ui.closeAsk = null;
  const box = $("#confirm");
  box.hidden = true;
  box.innerHTML = "";
}
function pickClose(k, key) {
  const a = ui.closeAsk;
  if (!a) return;
  for (const x of openTodosOf(taskById(a.task))) if (key === undefined || closeKey(x) === key) a.picks[closeKey(x)] = k;
  drawCloseAsk();
}
async function doClose() {
  const a = ui.closeAsk;
  if (!a || a.busy) return;
  const settle = { move: [], drop: [], done: [] };
  for (const x of openTodosOf(taskById(a.task))) settle[a.picks[closeKey(x)] || a.dflt].push(settleName(x));
  a.busy = true;
  drawCloseAsk();
  if (a.status) {
    // Up while it saves, so a failure leaves the choices where they were.
    const ok = await setStatus(a.task, a.status, settle, () => { if (ui.closeAsk === a) endCloseAsk(); });
    if (!ok && ui.closeAsk === a) { a.busy = false; drawCloseAsk(); }
    return ok;
  }
  try {
    const r = await apiObj("finish", { task: a.task, ...settle });
    if (ui.closeAsk === a) endCloseAsk();
    toast(closedWords(a.task, r, false));
  } catch (e) {
    if (ui.closeAsk === a) { a.busy = false; drawCloseAsk(); }
    toast(String(e.message || e), true);
  }
  await refresh();
}
function closedWords(id, r, closed) {
  const lead = closed ? T(`${id} closed`, `${id} 已关闭`) : T(`${id} settled`, `${id} 处理好了`);
  return lead + (r && r.to ? T(`, ${r.moved} todo${r.moved === 1 ? "" : "s"} moved to ${r.to}`, `，${r.moved} 条转到 ${r.to}`) : "");
}
// In a closed task's window: what it was closed with.
function leftOpen(t) {
  const n = isOpen(t) ? 0 : openTodosOf(t).length;
  if (!n) return "";
  return `<div class="stillrun left"><span>${T(`Closed with ${n} todo${n === 1 ? "" : "s"} still open`, `关闭时还留着 ${n} 条没做完的待办`)}</span>
    <button class="btn small" data-action="close-left" data-task="${esc(t.id)}">${T("Settle them", "逐条处理")}</button></div>`;
}
