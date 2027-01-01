// Focus: the tasks you keep in view, as four columns, and under them, in one line, the ones put aside, which come
// back by themselves (hqlib/aside.py decides when). What somebody else asks you to look at is on the To review
// page (reviews.js). Loaded after board.js and settle.js, whose helpers it uses.
const focusState = () => (ui.board && ui.board.focus) || { ids: [], carry: [] };
const focusIds = () => focusState().ids || [];
const parkedOf = (t) => (t && !focusIds().includes(t.id) && (focusState().parked || {})[t.id]) || null;
const focusTasks = () => focusIds().filter((id) => id !== secId()).map(taskById).filter((t) => t && isOpen(t));
const parkedTasks = () => Object.keys(focusState().parked || {}).map(taskById).filter((t) => t && isOpen(t) && t.id !== secId() && parkedOf(t));
const toReview = (t) => Boolean(t.review) && isOpen(t) && !focusIds().includes(t.id) && !parkedOf(t);
// Needs you leaves out what is put aside or to be reviewed; of the todos it counts those of the tasks in Focus.
// A question asked after its task was put aside counts all the same: a session is stopped on it.
const inPlay = () => tasks().filter((t) => !parkedOf(t) && !toReview(t));
const asksAside = (t) => Boolean(parkedOf(t)) && openAsks(t).some((a) => Math.max(Date.parse(a.ts) || 0, Date.parse(a.snoozed_until) || 0) > Date.parse(parkedOf(t).at));
const askTasks = () => tasks().filter((t) => !toReview(t) && (!parkedOf(t) || asksAside(t)));
const todoTasks = () => tasks().filter((t) => isOpen(t) && (focusIds().includes(t.id) || t.id === secId()));
const strayTasks = () => inPlay().filter((t) => isOpen(t) && t.id !== secId() && !focusIds().includes(t.id));

const nextMonday = () => dayIn((1 - new Date().getDay() + 7) % 7 || 7);
const thisMonday = () => dayIn(-((new Date().getDay() + 6) % 7));
// Put aside until there is news, with nothing on it HQ could see any on.
function blindWait(t, p) {
  if (p.how !== "news") return false;
  return !watched(t).some((w) => (w.kind === "wait" ? (w.looks || w.due) && !(w.event && w.event.over) : ["pr", "jenkins", "jira", "task"].includes(w.kind) && !w.event)) && !myOpen(t).some((x) => x.due || putOff(x));
}
// Those nothing will bring back are gone through once a week, from Monday on.
const weeklyDue = (t, p) => (p.how === "hand" || blindWait(t, p)) && thisMonday() > String(p.asked || p.at || "").slice(0, 10);

function cameBack(t) {
  const b = (focusState().back || {})[t.id];
  return b && b.why ? `<div class="td-back">${T("Back: ", "回来了：")}${esc(T(b.why.en, b.why.zh))}</div>` : "";
}
// What Put aside opens: when the task comes back.
function parkPop(t) {
  const aside = parkedOf(t), day = `parkday:${t.id}`, picking = ui.parkDay === t.id;
  const item = (word, how, until, tip) => `<button class="mitem" role="menuitem" data-action="td-park" data-task="${esc(t.id)}" data-how="${how}" data-day="${until}"><span>${word}${tip ? `<small>${tip}</small>` : ""}</span></button>`;
  return `<div class="menu" role="menu">
    ${item(T("Until there is news", "等有动静"), "news", "", T("Its PR, issue or document moves, or a session has a question for you", "PR、工单、文档有更新，或 session 有问题问你"))}
    ${item(T("Tomorrow", "明天"), "date", dayIn(1))}${nextMonday() === dayIn(1) ? "" : item(T("Next Monday", "下周一"), "date", nextMonday())}
    ${picking ? `<div class="td-day"><input type="date" class="note" data-key="${esc(day)}" min="${dayIn(1)}" value="${esc(draft(day))}" aria-label="${T("The day it comes back", "哪天回来")}"><button class="btn small" data-action="td-park" data-task="${esc(t.id)}" data-how="date">${T("OK", "好")}</button></div>`
      : `<button class="mitem" role="menuitem" data-action="td-day" data-task="${esc(t.id)}"><span>${T("Pick a day…", "选一天…")}</span></button>`}
    ${item(T("No time set", "不定时间"), "hand", "", T("Gone through with you every Monday, so it isn't forgotten", "每周一带你过一遍，不会忘掉"))}<hr>
    ${aside ? `<button class="mitem" role="menuitem" data-action="td-unpark" data-task="${esc(t.id)}"><span>${T("No longer put aside", "不放着了")}<small>${t.review ? T("Back to To review; ☆ puts it in Focus", "回到「待审」；要放进「今天」点 ☆") : T("Only on its project's page; ☆ puts it in Focus", "只留在项目页里；要放进「今天」点 ☆")}</small></span></button>` : ""}
    ${toReview(t) ? "" : `<button class="mitem" role="menuitem" data-action="td-review" data-task="${esc(t.id)}"><span>${T("Move to To review", "移到待审")}<small>${T("You are only asked to look at it: a PR, a document", "别人请你看的：PR、文档")}</small></span></button>`}</div>`;
}
// On every card and in the task's window (`place`): a task needn't be in Focus to be put aside.
function parkMenu(t, place = "") {
  const aside = parkedOf(t), key = `park|${place}${t.id}`, open = ui.dateMenu === key;
  return `<span class="dsplit td-park ${aside ? "on" : ""}"><button class="btn small ghost" data-action="date-menu" data-key="${esc(key)}" aria-haspopup="menu" aria-expanded="${open}" title="${aside ? `${parkedHow(t, aside)} · ${T("click to change", "点击修改")}` : T("Out of sight until it can go on", "先不看它，能推进了再回来")}">${T("Put aside", "先放着")} ▾</button>${open ? parkPop(t) : ""}</span>`;
}
const parkedHow = (t, p) => p.how === "date" ? T(`Back ${dayWord(p.until)}`, `${dayWord(p.until)}回来`)
  : p.how === "hand" ? T("You take it back yourself", "你自己拿") : blindWait(t, p) ? T("HQ can't see any news on it: gone through every Monday", "HQ 看不到它的动静，每周一带你过一遍") : T("Back when there is news", "有动静时回来");
function parkedRow(t, weekly) {
  const p = parkedOf(t), how = parkedHow(t, p);
  return `<div class="hp-row"><div class="hp-t"><span class="clickable" data-action="goto" data-task="${esc(t.id)}">${esc(t.title)}</span> <span class="tid" data-task="${esc(t.id)}">${esc(t.id)}</span>${isRunning(t) ? ` <span class="td-run">● ${T("running", "在跑")}</span>` : ""}${asksAside(t) ? ` <span class="td-asks">${T("asks you something", "有问题问你")}</span>` : ""}
      <small>${[how, esc(t.next || "")].filter(Boolean).join(" · ")}</small></div>
    <span class="hp-ctl">${weekly ? `<button class="btn small ghost" data-action="td-keep" data-task="${esc(t.id)}">${T("Leave it aside", "接着放")}</button>` : `<button class="lnk" data-action="td-review" data-task="${esc(t.id)}" title="${T("You are only asked to look at it: a PR, a document", "别人请你看的：PR、文档")}">${T("To review", "移到待审")}</button>`}
      <button class="btn small" data-action="td-back" data-task="${esc(t.id)}">${T("Take back", "拿回来")}</button></span></div>`;
}

// The box that adds a task you have: in the page's head, or on a phone in the ＋ sheet (home.js).
function focusPicker() {
  const pickable = listed().filter((t) => isOpen(t) && !focusIds().includes(t.id));
  return `<input class="note pick" list="today-pick" data-key="todaypick" placeholder="${T("Add a task to Focus…", "加一个任务…")}" value="${esc(draft("todaypick"))}">
      <datalist id="today-pick">${pickable.map((t) => `<option value="${esc(t.id + " · " + t.title)}">`).join("")}</datalist>
      <button class="btn small" data-action="today-add">${T("Add", "添加")}</button>`;
}
function pickedTask() {
  const id = (draft("todaypick").match(/T-\d+/i) || [""])[0].toUpperCase();
  return id && taskById(id) ? id : "";
}
function renderToday() {
  const on = focusTasks(), shown = on.filter((t) => taskMatches(t)), aside = parkedTasks();
  const head = isPhone() ? "" : `<div class="vhead"><h1>${T("Focus", "今天")}</h1><span class="meta">${T(`${on.length} task${on.length === 1 ? "" : "s"}`, `${on.length} 个任务`)}</span>
      <span class="spacer"></span>${showDoneToggle()}
      ${focusPicker()}</div>`;
  const by = Object.fromEntries(LANES.concat("done").map((l) => [l, []]));
  for (const t of shown) by[lane(t)].push(t);
  // Active first, over your own order (the sort is stable: ties keep yours); one that came back by itself
  // before them all. Not ticked, your order it is: hq has put that one at its front.
  const back = focusState().back || {}, came = (t) => (back[t.id] ? 1 : 0);
  for (const l of LANES) by[l] = steady("focus:" + l, by[l], (a, b, was) => {
    if (!ui.activeFirst) return 0;
    if (came(a) !== came(b)) return came(b) - came(a);
    const x = hotAct(taskActivity(a)), y = hotAct(taskActivity(b));
    return y - x || (x === HOT ? was(a, b) : 0);
  });
  // What was finished lately, Focus or not, the last finished on top: by when it was closed, not `updated`.
  if (ui.showDone) by.done = listed().filter((t) => recentDone(t) && taskMatches(t)).sort((a, b) => doneAt(b).localeCompare(doneAt(a)));
  const cols = LANES.concat(ui.showDone ? ["done"] : []), dim = focusDim(on);
  const fold = cols.some((l) => by[l].length);   // an empty column is a strip, still there to drop a card on
  const none = on.length || by.done.length ? "" : `<div class="td-none">${aside.length ? T("Nothing in Focus. Take one back from below, or rest a while.", "「今天」里没有任务。从下面拿一个回来，或者歇一会儿。") : T(`Nothing here yet. Add a task with ${isPhone() ? "＋" : "the box"} above, or star ☆ one on its project's page. New tasks join by themselves.`, `这里还没有任务。用上面的${isPhone() ? " ＋ " : "输入框"}加一个，或者在项目页点任务上的 ☆。新建的任务会自动加入。`)}</div>`;
  const lanes = `<div class="board c${cols.length} fit" style="--cols:${cols.map((l) => (fold && !by[l].length ? "46px" : `minmax(0, ${{ you: 1.25, done: .7 }[l] || 1}fr)`)).join(" ")}">${cols.map((l) => laneCol(l, by[l], { okey: "focus:" + l, focus: true, dim, fold, owed: owedIn(by.run) })).join("")}</div>`;
  return head + focusProjBar(on) + filterNote(shown.length, on.length) + (none || lanes) + asideBox(aside);
}
// Under the columns: one line, which opens over their lower part. What is gone through this week comes first in it.
function asideBox(aside) {
  if (!aside.length) return "";
  const weekly = aside.filter((t) => weeklyDue(t, parkedOf(t))), hits = aside.filter((t) => taskMatches(t)), rest = hits.filter((t) => !weekly.includes(t)), open = ui.asideOpen || Boolean(filterText() && hits.length);
  const week = weekly.length ? `<div class="td-week"><div class="td-h"><b>${T(`Still aside? ${weekly.length} with no day set`, `每周过一遍：这 ${weekly.length} 个还放着吗？`)}</b><button class="btn small ghost" data-action="td-keep">${T("Leave them all aside", "都接着放")}</button></div>${weekly.filter((t) => hits.includes(t)).map((t) => parkedRow(t, true)).join("")}</div>` : "";
  return `<section class="td-box"><button class="td-fold" data-action="td-fold" aria-expanded="${open}"><b>${open ? "▾" : "▸"} ${T("Put aside", "先放着")} ${aside.length}</b>${weekly.length ? `<span class="td-due">${T(`${weekly.length} to go through this week`, `${weekly.length} 个该过一遍了`)}</span>` : ""}<span class="meta">${T("Nothing to look at: each comes back up by itself when there is news or its day comes", "不用看：有动静或到日子，会自己回到上面")}</span></button>${open ? `<div class="td-list">${week}${rest.map((t) => parkedRow(t)).join("")}</div>` : ""}</section>`;
}
const focusAdd = (id) => focusIds().includes(id) ? toast(T(`${id} is in Focus already`, `${id} 已经在「今天」里了`))
  : act("focus", { action: "add", tasks: [id] }, T(`${id} is in Focus`, `${id} 放进「今天」了`));
// Opening a task that came back by itself is having seen why.
function seenBack(id) {
  const back = focusState().back || {};
  if (!back[id]) return;
  delete back[id];
  api("focus", { action: "seen", tasks: [id] }).catch(() => {});       // (said again at the next refresh)
}

async function parkTask(id, how, until) {
  ui.dateMenu = ui.parkDay = null;
  delete ui.drafts["parkday:" + id];
  try {
    await api("focus", { action: "park", tasks: [id], how, ...(until ? { until } : {}) });
    toast(how === "date" ? T(`${id} is put aside: back ${dayWord(until)}`, `${id} 先放着：${dayWord(until)}回来`) : how === "hand" ? T(`${id} is put aside: you take it back`, `${id} 先放着：你自己拿回来`) : T(`${id} is put aside until there is news`, `${id} 先放着：有动静时回来`), false,
      () => act("focus", { action: "undo", tasks: [id] }));
  } catch (e) { toast(String(e.message || e), true); render(); return false; }
  await refresh();
  return true;
}

async function todayAction(d) {
  const id = d.task, act_ = d.action.slice(3);
  switch (act_) {
    case "park": {
      const day = d.day || draft("parkday:" + id);
      if (d.how === "date" && !(day > dayIn(0))) return toast(T("Pick a day to come", "选一个以后的日子"), true);
      return parkTask(id, d.how, d.how === "date" ? day : "");
    }
    case "day": ui.parkDay = id; render(); { const el = $(`[data-key="parkday:${id}"]`); if (el) el.focus(); } return;
    case "back": return focusAdd(id);
    case "fold": ui.asideOpen = !ui.asideOpen; return render();
    case "keep": return act("focus", { action: "keep", tasks: id ? [id] : parkedTasks().filter((t) => weeklyDue(t, parkedOf(t))).map((t) => t.id) }, T("Asked again next Monday", "下周一再问"));
    case "review": ui.dateMenu = null; return addReview(id);
    case "unpark": ui.dateMenu = null; return act("focus", { action: "remove", tasks: [id] }, T(`${id} is no longer put aside`, `${id} 不放着了`));
  }
}
