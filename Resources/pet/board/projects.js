// The board's Projects & duties page, and the ＋ New window. Loaded after board.js and jobs.js and
// uses their helpers (api, act, esc, T, toast, render, refresh, markdown, laneCol, kcard,
// loadJobs, scheduleText, jwhen…).
//
// The list page is where every project's state shows at a glance: each card names the tasks
// waiting on you and the ones running, projects with a live session come first (Active first),
// and the cards drag into your order. While the search box filters, the tasks it matches — closed
// ones too — are listed above the projects.
//
// Two kinds of project sit at the top (PROJECT.md `kind:`): a goal (◆) has an end — done-when
// criteria, a deadline, optional phases its tasks go through; a duty (↻) is ongoing — healthy-when
// criteria, and work that comes in: tasks made from its templates ("常见的活"), recurring jobs that
// make them on a timetable ("定期来活"), and sources that make them by themselves ("自动来活":
// GitHub review requests so far, set up in PROJECT.md's Auto intake section and scanned by the
// `intake-scan` job, `hq intake`; the others make nothing yet and aren't shown). A goal can sit under a
// duty. Tasks in no project are "Not in a project".
//
// ui.proj: "" the list page, a project's name its page, "(none)" the tasks in no project.
// Buttons here carry data-action="p-…"; board.js's click handler (which does the two-click
// confirms) hands them to projAction().

ui.proj = pref("hq-proj", "");
// Which part of a project's page is being edited ("<name>|<part>"), and whose recurring-job form
// is open.
const pui = { edit: null, recur: null, recurId: "", doneAll: new Set(), briefOpen: new Set(), closedOpen: false, busy: false, removing: null };

const AUTO_SOURCES = [
  ["qahub-ci", T("QA Hub CI failures", "QA Hub 的 CI 失败"), T("a failed CI job of yours becomes a task", "你的 CI job 失败了就建一个任务")],
  ["github-review", T("GitHub review requests", "GitHub 上请你 review"), T("a PR waiting on your review becomes a task", "有 PR 等你 review 就建一个任务")],
  ["jira-filter", T("Jira filter", "Jira 过滤器"), T("a new issue in your filter becomes a task", "过滤器里出现新 issue 就建一个任务")],
];
// The sources that make tasks (hq's INTAKE_SOURCES); the others are switches only, for now.
const INTAKE_READY = ["github-review"];
// The sources the board shows: those that make tasks, and one switched on before (so it can be
// switched off).
const shownSources = (on) => AUTO_SOURCES.filter(([k]) => INTAKE_READY.includes(k) || (on && on.has(k)));
// What a new Common work section starts as, and the hint in an empty one.
const TPL_SAMPLE = () => T(`### Weekly meeting
title: Weekly meeting {week}
goal: Gather this week's work and the topics to raise
- [ ] @claude sum up this week's PRs and Jira progress
- [ ] @me read it through and add topics`, `### 周会准备
title: 周会 {week}
goal: 整理本周的产出，准备周会议题
- [ ] @claude 汇总本周的 PR 和 Jira 进展
- [ ] @me 过一遍，补充要讨论的事`);
const INTAKE_JOB = "intake-scan";
const intakeJob = () => ((typeof jui !== "undefined" && jui.data && jui.data.jobs) || []).find((j) => j.id === INTAKE_JOB) || null;
// What a new Auto intake section starts as: every key, with what it does in the hint under it.
const INTAKE_SAMPLE = () => T(`### github-review
repos: owner/repo
workdir: ~/code/repo
run: yes
permissions: ask
done: manual
prompt: Review {url} with /code-review. Put the comments on the task card and ask me before posting anything to GitHub.`,
`### github-review
repos: owner/repo
workdir: ~/code/repo
run: yes
permissions: ask
done: manual
prompt: 用 /code-review 审 {url}。把意见写在任务卡上，问过我之后再发到 GitHub。`);
const projTasks = (name) => listed().filter((t) => (t.project || "") === name);
const projLabel = (pr, name) => (pr && pr.title) || name;
const goalsUnder = (name) => projects().filter((p) => p.defined && p.kind === "goal" && p.parent === name);
const recurJobs = (name) => ((typeof jui !== "undefined" && jui.data && jui.data.jobs) || []).filter((j) => j.recur && j.recur.project === name);
// Everything that comes on a timetable, whichever duty it is in (the Helpers page).
const allRecur = () => ((typeof jui !== "undefined" && jui.data && jui.data.jobs) || []).filter((j) => j.recur);
const recurStart = (j) => (j.recur.start ? T("starts by itself", "建好就开始") : T("card only", "只建卡"));
// The form sets a day and a time; a job given another timetable among the scheduled jobs is edited there.
const recurSimple = (s) => Boolean(s) && (["daily", "weekdays"].includes(s.kind) || (s.kind === "weekly" && (s.days || []).length === 1));
// The latest task a recurring job made: hq fills the title's {date} and {week}, so the title says which.
function recurLast(j) {
  const tpl = ((projectByName(j.recur.project) || {}).templates || []).find((x) => x.name === j.recur.template);
  if (!tpl) return null;
  const day = "\\d{4}-\\d\\d-\\d\\d";
  // (A card keeps a title's " as '.)
  const re = new RegExp("^" + (tpl.title || tpl.name).replace(/"/g, "'").split(/(\{(?:date|日期)(?:\s*\+\s*\d{1,3})?\}|\{(?:week|周)\})/)
    .map((x, i) => (i % 2 ? (/week|周/.test(x) ? "W\\d\\d" : day) : x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))).join("") + "$");
  const n = (t) => Number(String(t.id).slice(2)) || 0;
  return tasks().filter((t) => t.project === j.recur.project && re.test(t.title)).sort((a, b) => n(b) - n(a))[0] || null;
}
const nextRecur = (name) => recurJobs(name).filter((j) => j.enabled && (j.next || [])[0]).map((j) => j.next[0]).sort()[0] || "";
const ptitle = (name) => { const pr = projectByName(name); return projLabel(pr, name); };

function goToProject(name) {
  grabLaneScrolls();   // under the page being left, before ui.proj names the next one
  ui.mode = "projects"; savePref("hq-mode", "projects");
  ui.proj = name || ""; savePref("hq-proj", ui.proj);
  ui.drawer = null;
  if (ui.modal) closePeek();
  closeRecur();
  pui.edit = null; pui.removing = null;
  refresh(true);
}
window.hqShowProject = goToProject;
// The recurring-job form's drafts: a job being changed has its own, so what a new one was being given is kept.
const recurKey = (name) => `${pui.recurId ? "pre" : "pr"}:${name}:`;
function closeRecur() {
  if (pui.recurId) clearDrafts(recurKey(pui.recur));
  pui.recur = null; pui.recurId = "";
}

// The four lanes' counts of a set of open tasks: {you, run, ready, blocked}.
function laneCounts(ts) {
  const n = { you: 0, run: 0, ready: 0, blocked: 0 };
  for (const t of ts) { const l = lane(t); if (l in n) n[l]++; }
  return n;
}
const laneBar = (n) => { const total = LANES.reduce((s, l) => s + n[l], 0);
  return `<div class="lbar">${total ? LANES.filter((l) => n[l]).map((l) => `<i class="l-${l}" style="flex:${n[l]}"></i>`).join("") : ""}</div>`; };
const laneNums = (n) => `<div class="lcs">${LANES.map((l) => `<span class="lc l-${l} ${n[l] ? "" : "none"}" title="${esc(LANE_HINT[l])}"><i></i>${n[l]} ${LANE_NAME[l]}</span>`).join("")}</div>`;
// A goal's progress: its criteria ticked when it has some, else its tasks done.
function progress(pr) {
  const crit = pr.criteria || [];
  if (pr.kind === "goal" && crit.length) {
    const d = crit.filter((c) => c.done).length;
    return { d, n: crit.length, what: T(`${d} of ${crit.length} done-when ticked`, `完成标准 ${crit.length} 条达成 ${d} 条`) };
  }
  const st = pr.stats || {};
  const n = (st.open || 0) + (st.done || 0);
  return { d: st.done || 0, n, what: T(`${st.done || 0} of ${n} tasks done`, `${n} 个任务完成了 ${st.done || 0} 个`) };
}
const bigProg = (p) => (p.n ? `<div class="bigprog" title="${esc(p.what)}"><span class="bar"><i style="width:${Math.round(100 * p.d / p.n)}%"></i></span>${p.d}/${p.n}</div>` : "");

// ------------------------------------------------------------------ the list
// The tasks a card names: waiting on you, then running (with something for you first) — up to CARD_TASKS, then "+N more" (a click
// there opens the project). The other lanes are only counted. The order holds while the pointer
// is over the list (steady()), so a refresh doesn't move the line you are about to click.
const CARD_TASKS = 4;
const CARD_LANES = ["you", "run"];
function cardTasks(name, open) {
  const key = `plist:t:${name}`;
  const pick = steady(key, open.filter((t) => CARD_LANES.includes(lane(t))),
    (a, b, was) => CARD_LANES.indexOf(lane(a)) - CARD_LANES.indexOf(lane(b)) || !forYou(a) - !forYou(b) || laneOrder(a, b, was));
  if (!pick.length) return "";
  const shown = pick.slice(0, CARD_TASKS), more = pick.length - shown.length;
  return `<div class="ptasks" data-okey="${esc(key)}">${shown.map((t) => { const l = lane(t);
    return `<div class="ptask l-${l}" data-action="open-task" data-task="${esc(t.id)}" title="${esc(LANE_NAME[l])} · ${esc(t.title)}"><i></i><span class="tid" data-task="${esc(t.id)}">${esc(t.id)}</span><span class="t">${esc(t.title)}</span>${l === "run" && forYou(t) ? `<span class="owed">${T(`${forYou(t)} for you`, `${forYou(t)} 件等你`)}</span>` : ""}</div>`; }).join("")}
    ${more ? `<div class="ptask more" data-action="p-open" data-p="${esc(name)}">${T(`+${more} more`, `还有 ${more} 个`)}</div>` : ""}</div>`;
}
// When a session last did something in the project, as "● 3m ago".
function actTag(name) {
  const at = projectActivity(name);
  return at ? `<span class="act" title="${T("Latest session activity in this project", "这个项目里 session 最近的动静")}">● <span data-pago="${esc(name)}">${ago(new Date(at).toISOString())}</span></span>` : "";
}
// Active first: projects with a live session first, newest activity first; the rest keep your
// dragged order (the sort is stable). Held while the pointer is over the grid (see steady()).
function activeOrder(key, list) {
  if (!ui.activeFirst) return list;
  return steady(key, list, (a, b, was) => {
    const x = hotAct(projectActivity(a.name)), y = hotAct(projectActivity(b.name));
    return y - x || (x === HOT ? was(a, b) : 0);
  }, (p) => p.name);
}

function projCard(pr, underParent) {
  const open = projTasks(pr.name).filter(isOpen);
  const n = laneCounts(open);
  const st = pr.stats || {};
  const crit = pr.criteria || [];
  const kv = [];
  if (pr.kind === "goal") {
    if (crit.length) kv.push(`${T("done when", "完成标准")} <b>${crit.filter((c) => c.done).length}/${crit.length}</b>`);
    if (pr.due && !projectClosed(pr)) kv.push(dueText(pr.due));
    if (pr.parent && !underParent) kv.push(`<span>↻ ${esc(ptitle(pr.parent))}</span>`);
    if ((pr.phases || []).length) kv.push(`${T("phases", "阶段")} <b>${pr.phases.length}</b>`);
  } else {
    kv.push(`${T("done this week", "本周完成")} <b>${st.done_7d || 0}</b>`);
    if (crit.length) kv.push(`${T("healthy when", "健康标准")} <b>${crit.length}</b>`);
    const nx = nextRecur(pr.name);
    if (nx) kv.push(`${T("next ↻", "下次来活")} <b>${esc(jwhen(nx))}</b>`);
    const kids = goalsUnder(pr.name).length;
    if (kids) kv.push(`◆ <b>${kids}</b>`);
  }
  const tpls = pr.kind === "duty" ? (pr.templates || []) : [];
  // Dragging puts it elsewhere in your order — not a finished one, nor one drawn under its duty.
  const movable = !underParent && !projectClosed(pr) && projectNames().includes(pr.name);
  return `<div class="pcard k-${esc(pr.kind)} ${projectClosed(pr) ? "closed" : ""}" data-action="p-open" data-p="${esc(pr.name)}"
    title="${T("Open its page", "打开它的页面")}${movable ? T(" · drag to reorder", " · 拖动调整顺序") : ""}"${movable ? ` draggable="true" data-drag-project="${esc(pr.name)}" data-kind="${esc(pr.kind)}"` : ""}>
    <div class="pt">${projIcon(pr.name, "", false)}${kindIcon(pr)}<span class="nm">${esc(projLabel(pr, pr.name))}</span>${actTag(pr.name)}
      <span class="st s-${esc(pr.status || "active")}">${PSTATUS_LABEL[pr.status] || esc(pr.status || "")}</span></div>
    ${pr.goal ? `<div class="pg">${esc(pr.goal.replace(/\s+/g, " "))}</div>` : `<div class="pg none">${pr.kind === "duty" ? T("No scope written yet", "还没写职责范围") : T("No goal written yet", "还没写目标")}</div>`}
    ${pr.kind === "goal" ? bigProg(progress(pr)) : ""}
    ${open.length ? laneBar(n) + laneNums(n) + cardTasks(pr.name, open) : `<div class="lcs"><span class="lc none">${T("No open tasks", "没有进行中的任务")}</span></div>`}
    ${kv.length ? `<div class="kv">${kv.join("")}</div>` : ""}
    ${tpls.length ? `<div class="tplchips">${tpls.map((x) => `<button class="tplchip" data-action="p-tpl-new" data-p="${esc(pr.name)}" data-t="${esc(x.name)}" title="${T("Make a task from this template now", "用这个模板马上建一个任务")}${x.title ? ": " + esc(x.title) : ""}">＋ ${esc(x.name)}</button>`).join("")}</div>` : ""}
  </div>`;
}
const addCard = (kind) => `<button class="pcard add" data-action="p-create" data-k="${kind}">${kind === "goal" ? T("＋ New project", "＋ 新项目") : T("＋ New duty", "＋ 新职责")}
  <span>${kind === "goal" ? T("Something with an end: a goal, done-when, maybe a deadline and phases", "有终点的事：目标、完成标准，可以有截止日期和阶段")
    : T("Something you keep looking after: work comes in from time to time", "长期负责的事：时不时会来活")}</span></button>`;

function projList() {
  const all = projects();
  const f = filterText();
  const match = (pr) => !f || [pr.name, pr.title, pr.goal].join(" ").toLowerCase().includes(f);
  const live = (kind) => activeOrder("plist:" + kind, all.filter((p) => p.defined && p.kind === kind && !projectClosed(p) && match(p)));
  const goals = live("goal"), duties = live("duty");
  const closed = all.filter((p) => projectClosed(p) && match(p));
  const untyped = all.filter((p) => !p.kind && match(p));
  const loose = listed().filter((t) => isOpen(t) && !t.project);
  const sec = (icon, kind, title, sub, n) => `<div class="sec-h k-${kind}">${icon ? `<i class="ki ${kind}">${icon}</i>` : ""}${title}<span class="c">${n}</span><span class="sub">${sub}</span></div>`;
  let html = `<div class="vhead"><h1>${T("Projects & duties", "项目与职责")}</h1>
      <span class="meta">${T(`${goals.length} projects · ${duties.length} duties`, `${goals.length} 个项目 · ${duties.length} 个职责`)}</span><span class="spacer"></span>
      <button class="btn small" data-action="p-create" data-k="goal">${T("＋ New project", "＋ 新项目")}</button>
      <button class="btn small" data-action="p-create" data-k="duty">${T("＋ New duty", "＋ 新职责")}</button></div>`;
  if (!listed().length) html += renderOnboarding();
  if (f) html += taskHits();
  // While filtering, a section shows only when something in it matches.
  if (!f || goals.length) html += sec("◆", "goal", T("Projects", "项目"), T("have an end — a goal, done-when, tasks under them", "有终点——目标、完成标准、下面挂任务"), goals.length) +
    `<div class="pgrid" data-okey="plist:goal">${goals.map((x) => projCard(x)).join("")}${f ? "" : addCard("goal")}</div>`;
  if (!f || duties.length) html += sec("↻", "duty", T("Duties", "职责"), T("ongoing — work comes in from time to time", "长期负责——时不时来活"), duties.length) +
    `<div class="pgrid" data-okey="plist:duty">${duties.map((x) => projCard(x)).join("")}${f ? "" : addCard("duty")}</div>`;
  if (untyped.length) {
    html += sec("", "none", T("Not set up yet", "还没定类型"), T("listed projects without a PROJECT.md kind — say what each one is", "列表里有、但还没说是项目还是职责的"), untyped.length) +
      `<div class="plist">${untyped.map((p) => `<div class="prow"><span class="nm link" data-action="p-open" data-p="${esc(p.name)}">${esc(projLabel(p, p.name))}</span>
        <span class="meta">${T(`${projTasks(p.name).filter(isOpen).length} open`, `${projTasks(p.name).filter(isOpen).length} 个进行中`)}</span><span class="spacer"></span>
        <button class="btn small" data-action="p-kind" data-p="${esc(p.name)}" data-k="goal">${T("◆ It's a project", "◆ 设为项目")}</button>
        <button class="btn small" data-action="p-kind" data-p="${esc(p.name)}" data-k="duty">${T("↻ It's a duty", "↻ 设为职责")}</button></div>`).join("")}</div>`;
  }
  // Tasks (open or closed) in no project, while some project has a directory they could match.
  const byDir = listed().some((t) => !t.project) && all.some((p) => (p.paths || []).length);
  if (!f) html += `<div class="sec-h">${T("Not in a project", "未归属")}<span class="sub">${T("one-off tasks", "零散任务")}</span>
      ${byDir ? `<span class="spacer"></span><button class="btn small ghost" data-action="proj-auto" title="${T("Put each task with no project into the project whose default directory holds its workdir", "把没有项目的任务，按它的工作目录归到默认目录包含它的项目里")}">${T("Assign by directory", "按目录归属")}</button>` : ""}</div>
    <div class="plist"><div class="prow link" data-action="p-open" data-p="(none)"><span class="nm">${T(`${loose.length} open task${loose.length === 1 ? "" : "s"} in no project`, `${loose.length} 个进行中的任务没有归属`)}</span><span class="spacer"></span><span class="meta">${T("Open ›", "打开 ›")}</span></div>
      ${cardTasks("(none)", loose)}</div>`;
  if (closed.length) {
    html += `<div class="sec-h fold ${pui.closedOpen ? "open" : ""}" data-action="p-closed">${T("Finished", "已结束")}<span class="c">${closed.length}</span><span class="sub">${pui.closedOpen ? T("click to fold", "点击收起") : T("click to show", "点击展开")}</span></div>
      ${pui.closedOpen ? `<div class="pgrid">${closed.map((x) => projCard(x)).join("")}</div>` : ""}`;
  }
  return html;
}

// While the search box filters: every task it matches, open ones first, then the closed ones —
// older and abandoned too — so any task can be found by its id or title. Each part last active
// first (hq's lastActive, as the Finished list orders), then the higher id.
const HITS_MAX = 30;
function taskHits() {
  const at = (t) => String(t.lastActive || t.closed || t.updated || "");
  const when = (t) => at(t).slice(0, 10);
  const hits = listed().filter((t) => taskMatches(t))
    .sort((a, b) => isOpen(b) - isOpen(a) || at(b).localeCompare(at(a)) || String(b.id).localeCompare(String(a.id), undefined, { numeric: true }));
  const head = `<div class="sec-h">${T("Matching tasks", "匹配的任务")}<span class="c">${hits.length}</span><span class="sub">${T("closed ones too", "包括已结束的")}</span></div>`;
  if (!hits.length) return head + `<div class="empty hits-none">${T("No task matches.", "没有匹配的任务。")}</div>`;
  const shown = hits.slice(0, HITS_MAX);
  return head + `<div class="donelist hits">${shown.map((t) => {
    const open = isOpen(t), pr = t.project ? projectByName(t.project) : null;
    return `<div class="dl ${open ? "" : "shut"}" data-action="open-task" data-task="${esc(t.id)}"><span class="id tid" data-task="${esc(t.id)}">${esc(t.id)}</span><span class="t">${esc(t.title)}</span>
      ${t.project ? `<span class="pj">${projIcon(t.project, "", false)}${kindIcon(pr)}${esc(projLabel(pr, t.project))}</span>` : ""}
      ${open ? `<span class="ln l-${lane(t)}">${LANE_NAME[lane(t)]}</span>` : `<span class="stag ${esc(t.status)}">${STATUS_SHORT[t.status] || esc(t.status)}</span>`}
      <span class="d">${esc(when(t))}</span></div>`; }).join("")}
    ${hits.length > shown.length ? `<div class="meta hits-more">${T(`${hits.length - shown.length} more — type a little more to narrow it down`, `还有 ${hits.length - shown.length} 个——多输入几个字缩小范围`)}</div>` : ""}</div>`;
}

// ------------------------------------------------------------------ a project's page
const editing = (name, part) => pui.edit === name + "|" + part;
const editBtn = (name, part) => `<button class="icon pe" data-action="p-edit" data-p="${esc(name)}" data-part="${part}" title="${T("Edit", "编辑")}">✎</button>`;
// A textarea editing one PROJECT.md section in place, its draft kept under pe:<name>:<part>.
function sectionEditor(name, part, hint) {
  return `<textarea class="grow pedit" data-key="pe:${esc(name)}:${part}" rows="4" placeholder="${esc(hint || "")}">${esc(draft(`pe:${name}:${part}`))}</textarea>
    <div class="row pe-acts"><span class="meta">${T("Markdown; saved into PROJECT.md", "Markdown，存进 PROJECT.md")}</span><span class="spacer"></span>
      <button class="btn small ghost" data-action="p-cancel">${T("Cancel", "取消")}</button>
      <button class="btn small primary" data-action="p-save" data-p="${esc(name)}" data-part="${part}">${T("Save", "保存")}</button></div>`;
}
const mdOr = (text, none) => (text ? `<div class="md">${markdown(text)}</div>` : `<div class="empty">${none}</div>`);

function criteriaHTML(pr) {
  const crit = pr.criteria || [];
  if (!crit.length) return `<div class="empty">${T("None yet. A line each — what has to be true.", "还没有。一行一条——什么样算达成。")}</div>`;
  if (pr.kind === "duty") return crit.map((c) => `<div class="crit"><span class="sig"></span><span>${esc(c.text)}</span></div>`).join("");
  return crit.map((c) => `<div class="crit"><span class="box ${c.done ? "done" : ""}" data-action="p-check" data-p="${esc(pr.name)}" data-i="${c.i}" data-done="${c.done ? "" : "1"}"
      title="${c.done ? T("Ticked — click to untick", "已达成——点击取消") : T("Tick it when it holds", "达成了就勾上")}">${c.done ? "✓" : ""}</span><span class="${c.done ? "dim" : ""}">${esc(c.text)}</span></div>`).join("");
}
// A project that is only listed in hq.json (no PROJECT.md kind yet) has just its name to edit.
const META_KEYS = (pr) => !pr.kind ? ["name"] : pr.kind === "duty" ? ["name", "title", "jira"] : ["name", "title", "due", "parent", "phases", "jira", "fixVersions"];
const META_LABEL = { name: T("Name", "名字"), title: T("Title", "标题"), due: T("Due", "截止"), parent: T("Under duty", "归在职责下"), phases: T("Phases", "阶段"), jira: "Jira", fixVersions: "Fix versions" };
const metaVal = (pr, k) => (Array.isArray(pr[k]) ? pr[k].join(", ") : pr[k] || "");
function metaHTML(pr) {
  const name = pr.name;
  if (editing(name, "meta")) {
    const duties = projects().filter((p) => p.defined && p.kind === "duty" && p.name !== name);
    const v = (k) => draft(`pm:${name}:${k}`);
    const inp = (k) => k === "parent"
      ? `<select data-key="pm:${esc(name)}:parent"><option value="">${T("(none)", "（不归）")}</option>${duties.map((d) => `<option value="${esc(d.name)}" ${v("parent") === d.name ? "selected" : ""}>↻ ${esc(projLabel(d, d.name))}</option>`).join("")}</select>`
      : `<input data-key="pm:${esc(name)}:${k}" ${k === "due" ? `type="date"` : ""} value="${esc(v(k))}" placeholder="${k === "phases" ? T("Design, Build, Ship", "设计, 开发, 上线") : k === "jira" ? "PROJ-123, PROJ-456" : ""}">`;
    return `<div class="pmeta-form">${META_KEYS(pr).map((k) => `<div class="field"><label>${META_LABEL[k]}</label>${inp(k)}</div>`).join("")}
      <div class="meta">${T("Name: also its folder; renaming moves its tasks and recurring work along", "名字：也是它的文件夹名；改名后它的任务和定期任务会跟着改")}</div>
      ${pr.kind === "goal" ? `<div class="meta">${T("Phases: comma separated, in order; tasks pick one", "阶段：逗号隔开，按先后；任务从中选一个")}</div>` : ""}
      <div class="row pe-acts"><span class="spacer"></span><button class="btn small ghost" data-action="p-cancel">${T("Cancel", "取消")}</button>
        <button class="btn small primary" data-action="p-meta-save" data-p="${esc(name)}">${T("Save", "保存")}</button></div></div>`;
  }
  const refs = (vals) => vals.map((v) => { const r = resolveRef(v); return r.url
    ? `<a href="${webHref(r.url)}" class="ref chip" data-action="link" data-url="${esc(r.url)}" title="${esc(r.url)}">${esc(v)}</a>` : `<span class="chip">${esc(v)}</span>`; }).join(" ");
  // A line of what is set, each a label and its value; nothing for what isn't — ✎ adds it.
  const items = [];
  if (pr.kind === "goal") {
    if (pr.due) items.push([META_LABEL.due, projectClosed(pr) ? esc(pr.due) : dueText(pr.due)]);
    if (pr.parent) items.push([T("Under", "归在"), `<span class="link" data-action="p-open" data-p="${esc(pr.parent)}">↻ ${esc(ptitle(pr.parent))}</span>`]);
    if ((pr.phases || []).length) items.push([META_LABEL.phases, pr.phases.map(esc).join(" → ")]);
  }
  if ((pr.jira || []).length) items.push(["Jira", refs(pr.jira)]);
  if ((pr.fixVersions || []).length) items.push(["Fix", pr.fixVersions.map(esc).join(", ")]);
  if (!pr.kind) items.push([META_LABEL.name, esc(name)]);
  if (!items.length) {
    const unset = pr.kind === "goal" ? T("No due date, phases or Jira", "截止、阶段、Jira 都没填") : T("No Jira", "没填 Jira");
    return `<div class="pmeta none"><span class="pm"><span class="k">${T("Details", "详情")}</span>${unset}</span>${editBtn(name, "meta")}</div>`;
  }
  return `<div class="pmeta">${items.map(([k, v]) => `<span class="pm"><span class="k">${k}</span>${v}</span>`).join("")}${editBtn(name, "meta")}</div>`;
}

// A section inside a group: its heading (✎ to edit in place) and its body.
function infoSec(name, part, title, body, hint, extra = "") {
  return `<section class="pi-sec ${extra}"><h4>${title}${part ? editBtn(name, part) : ""}</h4>${part && editing(name, part) ? sectionEditor(name, part, hint) : body}</section>`;
}
// A labelled group of sections, as a card.
const piGroup = (label, body, cls = "") => `<div class="pi-group ${cls}"><div class="pi-label">${label}</div><div class="pi-card">${body}</div></div>`;
// A long brief is shown in part until opened (per project, until the board reloads). Whether it
// is long is measured once it is on the page (foldBriefs), so a short one never gets the toggle.
function briefHTML(pr) {
  if (!pr.brief) return `<div class="empty">${T("Empty: sessions are told nothing about this project.", "空的：session 不会收到这个项目的任何说明。")}</div>`;
  const open = pui.briefOpen.has(pr.name);
  return `<div class="md pbrief ${open ? "open" : "clamp"}">${markdown(pr.brief)}</div>
    <button class="addrow pbrief-t" data-action="p-brief" data-p="${esc(pr.name)}">${open ? T("Show less", "收起") : T("Show all", "展开全部")}</button>`;
}
// The brief's fold, kept only where the text runs past it (its max-height in board.css).
const BRIEF_MAX = 210;
function foldBriefs(box) {
  for (const el of box.querySelectorAll(".pbrief")) {
    if (el.scrollHeight > BRIEF_MAX + 8) continue;
    el.classList.remove("clamp");
    const t = el.nextElementSibling;
    if (t && t.classList.contains("pbrief-t")) t.remove();
  }
}

function projAside(pr) {
  const name = pr.name, duty = pr.kind === "duty";
  const details = editing(name, "meta") ? piGroup(T("Details", "详情"), metaHTML(pr)) : metaHTML(pr);
  if (!pr.defined || !pr.kind) {
    return `<section class="pi-sec pi-setup"><h4>${T("Not set up yet", "还没定类型")}</h4>
      <p class="dim">${T("Say what this is, and it gets a PROJECT.md with a goal, criteria and a brief to fill in.", "先说它是什么，就会有一份 PROJECT.md，可以填目标、标准和简报。")}</p>
      <div class="row"><button class="btn small" data-action="p-kind" data-p="${esc(name)}" data-k="goal">${T("◆ It's a project", "◆ 设为项目")}</button>
        <button class="btn small" data-action="p-kind" data-p="${esc(name)}" data-k="duty">${T("↻ It's a duty", "↻ 设为职责")}</button></div></section>`
      + details + dirsSec(pr) + removeSec(pr);
  }
  const what = infoSec(name, "goal", duty ? T("Scope", "职责范围") : T("Goal", "目标"), mdOr(pr.goal, T("Not written yet.", "还没写。")),
      duty ? T("What this duty covers", "这个职责管什么") : T("What this project is for", "这个项目要做成什么"), "pi-lead")
    + infoSec(name, "out", T("Out of scope", "不管"), mdOr(pr.out, T("Nothing said.", "没写。")), T("What it leaves to others", "哪些事不归它"), "pi-out")
    + infoSec(name, "done_when", duty ? T("Healthy when", "健康标准") : T("Done when", "完成标准"), criteriaHTML(pr), T("- one criterion per line", "- 一行一条"));
  const forSessions = infoSec(name, "brief", T("Brief", "简报"), briefHTML(pr), T("Repos, branches, rules every session here should know", "仓库、分支、每个 session 都该知道的规矩"))
    + dirsSec(pr);
  return details
    + piGroup(duty ? T("What it is", "这个职责管什么") : T("What it is", "这个项目要做什么"), what)
    + piGroup(T("Given to its sessions", "交给它的 session"), forSessions)
    + removeSec(pr);
}

// Its default directories: a task started in one, with no project yet, joins it. ✎ to add or remove.
// A name only used on cards (not listed in hq.json) has none, and hq can't give it any.
function dirsSec(pr) {
  if (!projectByName(pr.name)) return "";
  const name = pr.name, on = editing(name, "dirs"), paths = pr.paths || [];
  const rows = paths.map((x) => `<div class="pdir"><code title="${esc(x)}">${esc(tildePath(x))}</code>${on ? `<button class="icon x" title="${T("Remove this directory", "删掉这个目录")}" data-confirm="${T("Remove?", "删除？")}" data-action="p-dir-remove" data-p="${esc(name)}" data-path="${esc(x)}">✕</button>` : ""}</div>`).join("");
  const add = on ? `<div class="row nowrap pdir-add"><input class="note" list="pdir-list" data-key="${esc("pdir:" + name)}" data-pdir="${esc(name)}" value="${esc(draft("pdir:" + name))}" placeholder="${T("a directory whose tasks belong here", "一个目录，在里面做的任务归到这里")}">${dirList("pdir-list")}
      <button class="btn small" data-action="p-dir-add" data-p="${esc(name)}">${T("Add", "添加")}</button></div>` : "";
  return `<section class="pi-sec"><h4>${T("Default directories", "默认目录")}${paths.length ? `<span class="c">${paths.length}</span>` : ""}<span class="sub">${T("new tasks there join it", "在这里新建的任务归它")}</span>${editBtn(name, "dirs")}</h4>
    ${on ? `<div class="meta">${T("A new task started here, with no project yet, joins this one.", "在这些目录里新建、还没有项目的任务，默认归到这里。")}</div>` : ""}
    ${rows || (on ? "" : `<div class="empty">${T("None — tasks only join it by hand.", "没有——任务只能手动归到这里。")}</div>`)}${add}</section>`;
}

// Deleting it: its tasks (open and closed) move to another project or to none first; PROJECT.md is
// put aside under projects/.removed, never deleted.
function removeSec(pr) {
  const name = pr.name, n = tasks().filter((t) => t.project === name).length;
  const what = pr.kind === "duty" ? T("duty", "职责") : T("project", "项目");
  const jobs = recurJobs(name).length;
  const kept = (pr.defined ? T(" Its PROJECT.md is kept in projects/.removed.", "它的 PROJECT.md 会挪到 projects/.removed 里留着。") : "")
    + (jobs ? T(` Its ${jobs} recurring job${jobs === 1 ? "" : "s"} stay among the scheduled jobs (Helpers page) and fail until deleted.`, `它的 ${jobs} 个定期任务会留在「帮手」页的定时任务里，删掉之前每次都会失败。`) : "");
  if (pui.removing === name && n) {
    const key = "pto:" + name;
    const others = projects().filter((x) => x.name !== name && (!projectClosed(x) || x.name === draft(key)));
    return `<section class="pi-sec premove"><h4>${T(`Delete this ${what}`, `删除这个${what}`)}</h4>
      <div class="row nowrap"><span>${T(`Move its ${n} task${n === 1 ? "" : "s"} to`, `把它的 ${n} 个任务移到`)}</span>
        <select data-key="${esc(key)}"><option value="">${T("(no project)", "（不归项目）")}</option>${others.map((x) => `<option value="${esc(x.name)}" ${draft(key) === x.name ? "selected" : ""}>${x.kind ? KIND_ICON[x.kind] + " " : ""}${esc(projLabel(x, x.name))}</option>`).join("")}</select></div>
      <div class="meta">${T("Closed tasks move too.", "已结束的任务也一起移。")}${kept}</div>
      <div class="row"><span class="spacer"></span><button class="btn small ghost" data-action="p-remove-cancel">${T("Cancel", "取消")}</button>
        <button class="btn small res-drop" data-action="p-remove-confirm" data-p="${esc(name)}">${T("Move &amp; delete", "移走并删除")}</button></div></section>`;
  }
  return `<section class="pi-sec premove"><button class="btn small ghost" data-action="p-remove" data-p="${esc(name)}" ${n ? "" : `data-confirm="${T("Delete?", "删除？")}"`}
    title="${T(n ? "Asks where its tasks go first." : "It has no tasks.", n ? "会先问它的任务移到哪里。" : "它没有任务。")}${esc(kept)}">${T(`Delete this ${what}…`, `删除这个${what}…`)}</button></section>`;
}

// A quick-add line: Enter makes a task in this project (and phase).
function addLine(name, phases) {
  const ph = phases && phases.length ? `<select data-key="pph:${esc(name)}" title="${T("Phase of the new task", "新任务的阶段")}"><option value="">${T("(no phase)", "（不分阶段）")}</option>
      ${phases.map((p) => `<option value="${esc(p)}" ${draft("pph:" + name) === p ? "selected" : ""}>${esc(p)}</option>`).join("")}</select>` : "";
  return `<div class="addline"><input class="note" data-key="pa:${esc(name)}" data-padd="${esc(name)}" value="${esc(draft("pa:" + name))}"
      placeholder="${name === "(none)" ? T("Add a task in no project… (Enter)", "加一个不归属的任务…（回车）") : T("Add a task here… (Enter)", "在这里加一个任务…（回车）")}">${ph}
    <button class="btn small" data-action="p-add" data-p="${esc(name)}">${T("Add", "添加")}</button>
    <button class="btn small ghost" data-action="p-create" data-k="task" data-p="${esc(name === "(none)" ? "" : name)}" title="${T("With a goal, a workdir, a session…", "带目标、工作目录、session……")}">${T("More…", "更多…")}</button></div>`;
}

function board4(items) {
  const by = Object.fromEntries(LANES.map((l) => [l, []]));
  for (const t of items) if (by[lane(t)]) by[lane(t)].push(t);
  return `<div class="board c4">${LANES.map((l) => laneCol(l, steady(`proj:${ui.proj}:${l}`, by[l], laneOrder), { compact: true, noProject: true, okey: `proj:${ui.proj}:${l}`, owed: owedIn(by.run) })).join("")}</div>`;
}
// A goal with phases: a row per phase (and one for tasks in none), each the four lanes.
function phaseRows(pr, items) {
  const phases = pr.phases;
  const grid = `style="grid-template-columns:repeat(4,minmax(0,1fr))"`;
  const rows = phases.concat("").map((ph) => {
    const group = items.filter((t) => (ph ? t.phase === ph : !phases.includes(t.phase)));
    if (!ph && !group.length) return "";
    return `<div class="swim-row prow-ph"><div class="swim-head ph-head"><span class="pt">${ph ? esc(ph) : T("No phase", "未分阶段")}</span><span class="meta">${group.length}</span></div>
      <div class="swim-grid" ${grid}>${LANES.map((l) => `<div class="cell l-${l}" data-lane="${l}" data-okey="${esc(`proj:${ui.proj}:${ph}:${l}`)}">${steady(`proj:${ui.proj}:${ph}:${l}`, group.filter((t) => lane(t) === l), laneOrder).map((t) => kcard(t, { compact: true, noProject: true })).join("")}</div>`).join("")}</div></div>`;
  }).join("");
  return `<div class="swim-cols" ${grid}>${LANES.map((l) => laneHead(l, items.filter((t) => lane(t) === l))).join("")}</div>${rows}`;
}
function doneList(name) {
  // Last active first (hq's lastActive: the newest log line or the moment it closed), then the
  // higher id (T-1000 above T-999) — a fixed order, where a date alone left a day's tasks to shuffle.
  const at = (t) => String(t.lastActive || t.closed || t.updated || "");
  const done = projTasks(name).filter((t) => !isOpen(t))
    .sort((a, b) => at(b).localeCompare(at(a)) || String(b.id).localeCompare(String(a.id), undefined, { numeric: true }));
  if (!done.length) return "";
  const all = pui.doneAll.has(name);
  const shown = all ? done : done.slice(0, 8);
  return `<div class="sec-h">${T("Finished", "已结束")}<span class="c">${done.length}</span></div><div class="donelist">${shown.map((t) =>
    `<div class="dl" data-action="open-task" data-task="${esc(t.id)}"><span class="id tid" data-task="${esc(t.id)}">${esc(t.id)}</span><span class="t">${esc(t.title)}</span>
      ${t.status === "abandoned" ? `<span class="stag abandoned">${STATUS_SHORT.abandoned}</span>` : ""}<span class="d">${esc(t.closed || t.updated || "")}</span></div>`).join("")}
    ${done.length > shown.length || all ? `<button class="addrow" data-action="p-done-all" data-p="${esc(name)}">${all ? T("Show fewer", "收起") : T(`Show all ${done.length}`, `全部 ${done.length} 个`)}</button>` : ""}</div>`;
}

// A duty's ways of getting work: its templates, recurring jobs, and automatic sources.
function intake(pr) {
  const name = pr.name, tpls = pr.templates || [];
  const tplBox = `<div class="ibox"><h4>${T("Common work", "常见的活")}<span class="c">${tpls.length}</span>${editBtn(name, "templates")}</h4>
    ${tpls.length ? tpls.map((x) => `<div class="irow"><span class="t">${esc(x.name)}<small>${esc(x.title || x.goal || "")}${x.todos.length ? T(` · ${x.todos.length} todos`, ` · ${x.todos.length} 条待办`) : ""}</small></span>
      <button class="btn small" data-action="p-tpl-new" data-p="${esc(name)}" data-t="${esc(x.name)}" title="${T("Make a task from it now", "马上用它建一个任务")}">${T("＋ Make", "＋ 建")}</button></div>`).join("")
      : `<div class="empty">${T("Kinds of task that come up again and again, written once as a template: ＋ Make then gives a card with its title, goal and todos filled in. Say a weekly meeting: \"Weekly meeting {week}\", with Claude summing up the week first. ✎ to write one.",
        "反复会来的几类活，写一次模板，以后点 ＋ 建 就得到一张写好标题、目标和待办的卡。比如周会准备：标题「周会 {week}」，Claude 先汇总本周进展。点 ✎ 写一个。")}</div>`}</div>`;
  const jobs = recurJobs(name);
  const open = pui.recur === name;
  const rk = open ? recurKey(name) : `pr:${name}:`;
  const v = (k, d) => ui.drafts[rk + k] ?? d;
  const tplNow = recurTemplate(pr);
  const freq = v("freq", "weekdays");
  const days = JT[jlang()].days;
  const editJob = open && pui.recurId ? jobs.find((j) => j.id === pui.recurId) : null;
  const form = open ? `<div class="recur-form">
      <select data-key="pr:${esc(name)}:tpl">${tplNow ? "" : `<option value="" selected disabled>${esc(v("tpl", ""))} ${T("(gone)", "（已不在）")}</option>`}${tpls.map((x) => `<option value="${esc(x.name)}" ${tplNow === x.name ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select>
      <select data-key="pr:${esc(name)}:freq">${[["daily", jt("f_daily")], ["weekdays", jt("f_weekdays")], ["weekly", T("every week on", "每周")]].map(([k, w]) => `<option value="${k}" ${freq === k ? "selected" : ""}>${w}</option>`).join("")}</select>
      ${freq === "weekly" ? `<select data-key="pr:${esc(name)}:day">${[1, 2, 3, 4, 5, 6, 0].map((d) => `<option value="${d}" ${String(v("day", "1")) === String(d) ? "selected" : ""}>${days[d]}</option>`).join("")}</select>` : ""}
      <input type="time" data-key="pr:${esc(name)}:time" value="${esc(v("time", "09:00"))}">
      <label class="toggle"><input type="checkbox" data-key="pr:${esc(name)}:start" ${v("start", false) ? "checked" : ""}> <span>${T("Start it too", "建好就开始")}<small>${T("Opens a session that does Claude's todos from the top and stops at the first of yours. It uses your quota each time.", "开一个 session，从上往下做 Claude 的待办，碰到第一条你的就停。每次都会用额度")}</small>${(pr.paths || []).length ? "" : `<small class="warn">${T("This duty has no folder for a session to start in: add one on this page first", "这项职责还没有目录，session 没地方开：先在这一页加一个默认目录")}</small>`}</span></label>
      <button class="btn small primary" data-action="p-recur-save" data-p="${esc(name)}">${T("Save", "保存")}</button>
      <button class="btn small ghost" data-action="p-recur" data-p="${esc(name)}">${T("Cancel", "取消")}</button></div>` : "";
  const recurBox = `<div class="ibox"><h4>${T("Recurring", "定期来活")}<span class="c">${jobs.length}</span>
      ${tpls.length && (!open || editJob) ? `<button class="icon pe" data-action="p-recur" data-add="1" data-p="${esc(name)}" title="${T("Make a task from a template on a timetable", "按时间表用模板建任务")}">＋</button>` : ""}</h4>
    ${jobs.map((j) => `<div class="irow"><span class="t">${esc(j.recur.template)}<small class="full">${esc(scheduleText(j.schedule))} · ${recurStart(j)}${j.enabled && (j.next || [])[0] ? ` · ${T("next", "下次")} ${esc(jwhen(j.next[0]))}` : ""}</small>${tpls.some((x) => x.name === j.recur.template) ? "" : `<small class="warn">${T("This common work is gone: the job will fail until it is back (or delete the job)", "这个常见的活已经不在了：在它回来之前这个定期任务会失败（或者删掉这个任务）")}</small>`}</span>
      ${recurSimple(j.schedule) ? `<button class="icon pe" data-action="p-recur-edit" data-p="${esc(name)}" data-id="${esc(j.id)}" title="${T("Change its time or how it starts", "改时间，或改怎么开始")}">✎</button>` : ""}
      <button class="switch ${j.enabled ? "on" : ""}" data-action="p-job-toggle" data-id="${esc(j.id)}" data-on="${j.enabled ? "" : "1"}" title="${j.enabled ? T("On — click to pause", "开着——点击暂停") : T("Paused — click to switch on", "暂停中——点击打开")}"><span></span></button>
      <button class="icon x" data-confirm="${T("Delete?", "删除？")}" data-action="p-job-del" data-id="${esc(j.id)}" title="${T("Delete this recurring job", "删掉这个定期任务")}">✕</button></div>`).join("")}
    ${form || (jobs.length ? "" : `<div class="empty">${tpls.length ? T("None. ＋ picks a common work and a time — say Mondays at 09:00 — and its card is made then, and a session started on it if you say so (one of the scheduled jobs on the Helpers page).", "没有。点 ＋ 选一个常见的活和时间，比如每周一 09:00，到点自动建出这张卡，要的话还会开 session 开始做（在「帮手」页的定时任务里是一个 job）。") : T("Makes a task from a common work on a timetable — say \"Weekly meeting {week}\" every Monday at 09:00. Write a common work first.", "到点自动用一个常见的活建任务，比如每周一 09:00 建「周会 {week}」。先写一个常见的活。")}</div>`)}</div>`;
  const auto = new Set(pr.auto || []);
  const autoBox = `<div class="ibox"><h4>${T("Comes in by itself", "自动来活")}${editBtn(name, "intake")}</h4>
    ${shownSources(auto).map(([k, label, what]) => `<div class="irow"><span class="t">${esc(label)}${auto.has(k) && INTAKE_READY.includes(k) ? intakeSummary(pr, k) : `<small class="full">${esc(what)}</small>`}</span>
      <button class="switch ${auto.has(k) ? "on" : ""}" data-action="p-auto" data-p="${esc(name)}" data-k="${k}"><span></span></button></div>`).join("")}
    ${INTAKE_READY.some((k) => auto.has(k)) ? intakeScanRow() : ""}
    ${Object.entries(pr.intake || {}).filter(([k]) => !INTAKE_READY.includes(k)).flatMap(([, c]) => c.problems || []).map((x) => `<div class="meta inote warn">${esc(x)}</div>`).join("")}</div>`;
  const autoEdit = editing(name, "intake") ? `<div class="tpl-edit">${sectionEditor(name, "intake", INTAKE_SAMPLE())}
    <div class="meta">${T("A ### heading per source (github-review). repos: (comma-separated, * for any); workdir: where its session runs (default: the duty's first folder); run: yes has a first look at each new PR by itself (a task and a background session; without it they are only listed on Helpers); ask_over: not at one that changes more lines than this (1000; 0: any); per_day: at most so many a day (6); permissions: review lets it run without asking, but only reading files and the PR, with /code-review (it can't edit, run other commands, use other skills or post anything); done: manual (only you close the task) or auto; title: / goal: / prompt: (last: it takes the rest) can use {repo} (owner/name) {name} {number} {title} {url} {author} {branch} {base}.",
      "每个来源一个 ### 标题（github-review）。repos:（逗号分隔，* 表示任意仓库）；workdir: session 在哪个目录跑（默认职责的第一个目录）；run: yes 每个新 PR 自动先看一遍（建任务、在后台起一个 session；不写就只列在帮手页）；ask_over: 改动超过这么多行的等你点（默认 1000，0 表示不限）；per_day: 一天最多自动看几个（默认 6）；permissions: review 让它不问权限，但只能读文件和 PR、用 /code-review（不能改文件、跑别的命令、用别的 skill、发任何东西）；done: manual（只能你来关）或 auto；title: / goal: / prompt:（放最后，后面的行都算它的）可以用 {repo}（owner/name）{name} {number} {title} {url} {author} {branch} {base}。")}</div></div>` : "";
  const tplEdit = editing(name, "templates") ? `<div class="tpl-edit">${sectionEditor(name, "templates", TPL_SAMPLE())}
    <div class="meta">${T("A ### heading per template: title: (with {date} / {week}), goal:, and - [ ] @owner todo lines. {date+1} is the day after: a Claude todo that opens with it comes up on that day.", "每个模板一个 ### 标题：title:（可用 {date} / {week}）、goal:，以及 - [ ] @owner 待办 行。{date+1} 是第二天：Claude 的待办以它开头，到那天才会叫醒 session 去做。")}</div></div>` : "";
  // Folded under the tasks unless opened (remembered per duty) or a template is being edited: the
  // page is for the tasks; its one line says what there is.
  const open2 = intakeOpen(name) || Boolean(tplEdit) || Boolean(autoEdit) || open;
  const on = [...auto].filter((k) => AUTO_SOURCES.some(([x]) => x === k)).length;
  const sum = [T(`${tpls.length} common`, `常见的活 ${tpls.length}`), T(`${jobs.length} recurring`, `定期 ${jobs.length}`),
    T(`${on} by itself on`, `自动来活开了 ${on} 个`)].join(" · ");
  // Held open while a template or recurring job is being edited: the header doesn't fold it then.
  const held = Boolean(tplEdit) || Boolean(autoEdit) || open;
  return `<div class="sec-h ${held ? "" : "fold"} ${open2 ? "open" : ""}" ${held ? "" : `data-action="p-intake" data-p="${esc(name)}"`}
      title="${T("Where its work comes from: templates, recurring jobs, sources", "活从哪来：模板、定期任务、自动来源")}">${T("How work comes in", "来活方式")}<span class="sub">${esc(sum)}${held ? "" : open2 ? T(" · click to fold", " · 点击收起") : T(" · click to show", " · 点击展开")}</span></div>
    ${open2 ? `<div class="intake">${tplBox}${recurBox}${autoBox}</div>${tplEdit}${autoEdit}` : ""}`;
}
// A switched-on source's setup, from PROJECT.md's Auto intake section: what it watches, whether a
// session starts on each task, and who closes it — or what is missing.
function intakeSummary(pr, k) {
  const c = (pr.intake || {})[k];
  if (!c || !(c.repos || []).length) return `<small class="warn">${T("No repositories yet: ✎ to set it up", "还没配置仓库：点 ✎ 写配置")}</small>`;
  const bits = [c.repos.join(", "), c.run ? (c.permissions === "review" ? T("runs a session (read-only, no prompts)", "自动跑（只读，不问权限）") : T("runs a session", "自动跑"))
    : T("listed only: you start each", "只列出来，由你点"), c.done === "auto" ? T("may close itself", "可以自己关") : T("you close it", "你来关")];
  return `<small class="full">${esc(bits.join(" · "))}</small>${(c.problems || []).map((x) => `<small class="warn">${esc(x)}</small>`).join("")}`;
}
// The scan job's row: on or off, when it last ran and what it said, and Scan now.
function intakeScanRow() {
  const j = intakeJob(), last = j ? lastReal(j) : null;
  const when = j && j.running ? T("scanning…", "扫描中…") : last ? `${T("last", "上次")} ${jwhen(last.started)}${last.summary ? " · " + last.summary : ""}` : T("not run yet", "还没扫过");
  const bad = last && isFail(last);
  return `<div class="irow"><span class="t">${T("Scan every 10 minutes", "每 10 分钟扫描一次")}<small class="${bad ? "warn" : ""}" title="${esc(last && last.summary || "")}">${esc(when)}</small></span>
    <button class="btn small" data-action="p-intake-now" ${j && j.running ? "disabled" : ""}>${T("Scan now", "立即扫描")}</button>
    <button class="switch ${j && j.enabled ? "on" : ""}" data-action="p-intake-job" data-on="${j && j.enabled ? "" : "1"}" title="${j && j.enabled ? T("On — click to pause", "开着——点击暂停") : T("Off — click to switch on", "关着——点击打开")}"><span></span></button></div>`;
}
// Tasks that came in by themselves: the open ones and those closed in the last 14 days — so one
// that a session closed by itself (done: auto) is still seen.
const INTAKE_LABEL = { "github-review": T("GitHub review", "GitHub review") };
function intakeLog(name) {
  const cut = new Date(Date.now() - 14 * 864e5).toISOString().slice(0, 10);
  const ts = projTasks(name).filter((t) => t.intake && (isOpen(t) || String(t.closed || t.updated || "") >= cut))
    .sort((a, b) => String(b.id).localeCompare(String(a.id), undefined, { numeric: true }));
  if (!ts.length) return "";
  return `<div class="sec-h">${T("Came in by itself", "自动来活记录")}<span class="c">${ts.length}</span><span class="sub">${T("open, and closed in the last 14 days", "进行中的，和最近 14 天关掉的")}</span></div>
    <div class="donelist">${ts.map((t) => `<div class="dl" data-action="open-task" data-task="${esc(t.id)}" title="${esc((INTAKE_LABEL[t.intake] || t.intake) + " · " + (t.intake_key || ""))}"><span class="id tid" data-task="${esc(t.id)}">${esc(t.id)}</span><span class="t">${esc(t.title)}</span>
      <span class="stag ${esc(t.status)}">${STATUS_SHORT[t.status] || esc(t.status)}</span>
      ${isOpen(t) ? "" : `<span class="d">${t.intake_closed_by === "session" ? T("by its session · ", "session 自己关 · ") : ""}${esc(t.closed || t.updated || "")}</span>`}</div>`).join("")}</div>`;
}
const INTAKE_KEY = "hq-intake-open";
const intakeOpen = (name) => { try { return JSON.parse(localStorage.getItem(INTAKE_KEY) || "[]").includes(name); } catch (e) { return false; } };
function toggleIntake(name) {
  try {
    const l = JSON.parse(localStorage.getItem(INTAKE_KEY) || "[]");
    localStorage.setItem(INTAKE_KEY, JSON.stringify(l.includes(name) ? l.filter((x) => x !== name) : l.concat([name])));
  } catch (e) { /* private mode: stays as it is */ }
}

// The template a recurring-job form is on: its draft, or the first when that is gone since; none for a
// job being changed whose template is gone: it isn't put on another without the user picking it.
function recurTemplate(pr) {
  const tpls = pr.templates || [], mine = pui.recur === pr.name && pui.recurId, picked = ui.drafts[`${mine ? "pre" : "pr"}:${pr.name}:tpl`];
  return tpls.some((x) => x.name === picked) ? picked : mine ? "" : ((tpls[0] || {}).name || "");
}

function projDetail(name) {
  const items = (name === "(none)" ? listed().filter((t) => !t.project) : projTasks(name)).filter((t) => isOpen(t) && taskMatches(t));
  const crumb = (pr) => `<div class="bc"><span class="link" data-action="p-open" data-p="">${T("Projects & duties", "项目与职责")}</span>${pr && pr.parent ? ` › <span class="link" data-action="p-open" data-p="${esc(pr.parent)}">↻ ${esc(ptitle(pr.parent))}</span>` : ""} ›</div>`;
  const n = laneCounts(items);
  if (name === "(none)") {
    return `<div class="pd-head">${crumb(null)}<h1>${T("Not in a project", "未归属")}</h1><div class="r2">${laneNums(n)}</div></div>
      <div class="pd solo"><div class="pd-main">${addLine("(none)")}${board4(items)}</div></div>`;
  }
  const pr = projectByName(name) || { name, defined: false, paths: [], stats: null };
  const duty = pr.kind === "duty";
  const statuses = duty ? ["active", "paused"] : ["active", "paused", "done", "abandoned"];
  const st = pr.stats || {};
  const head = `<div class="pd-head">${crumb(pr)}
    <h1><button class="picon-edit" data-action="pi-open" data-p="${esc(name)}" title="${T("Change its icon", "换图标")}">${projIcon(name, "lg", false)}</button>${kindIcon(pr)}${esc(projLabel(pr, name))}${pr.title && pr.title !== name ? `<span class="pname">${esc(name)}</span>` : ""}
      ${pr.defined && pr.kind ? `<span class="seg pstat">${statuses.map((s) => `<button class="${(pr.status || "active") === s ? "on" : ""}" data-action="p-status" data-p="${esc(name)}" data-s="${s}">${PSTATUS_LABEL[s]}</button>`).join("")}</span>` : ""}</h1>
    <div class="r2">${pr.kind === "goal" ? bigProg(progress(pr)) : pr.kind === "duty"
      ? `<div class="kvs"><span>${T("open", "进行中")} <b>${st.open || 0}</b></span><span>${T("done this week", "本周完成")} <b>${st.done_7d || 0}</b></span>${nextRecur(name) ? `<span>${T("next ↻", "下次来活")} <b>${esc(jwhen(nextRecur(name)))}</b></span>` : ""}</div>` : ""}
      ${laneNums(n)}<span class="spacer"></span>
      ${pr.defined && pr.file ? `<button class="btn small ghost" data-action="open" data-path="${esc(pr.file)}" title="${esc(pr.file)}">PROJECT.md</button>` : ""}
      <button class="btn small primary" data-action="p-create" data-k="task" data-p="${esc(name)}">${T("＋ New task", "＋ 新任务")}</button></div></div>`;
  let main = "";
  if (duty) {
    // Its tasks first; then the projects under it, and how its work comes in (folded).
    main += addLine(name) + `<div class="sec-h">${T("Tasks", "任务")}<span class="c">${items.length}</span></div>` + board4(items);
    const kids = goalsUnder(name);
    if (kids.length) main += `<div class="sec-h k-goal"><i class="ki goal">◆</i>${T("Projects under it", "归在它下面的项目")}<span class="c">${kids.length}</span></div><div class="pgrid">${kids.map((k) => projCard(k, true)).join("")}</div>`;
    main += intake(pr);
  } else {
    const phases = pr.phases || [];
    main += addLine(name, phases);
    if (phases.length) main += phaseRows(pr, items);
    else {
      if (pr.kind === "goal") main += `<div class="mstone">${T("No phases. A long project can be split into phases (Design → Build → Ship); tasks then sit in a row per phase.", "没分阶段。长一点的项目可以分阶段（设计 → 开发 → 上线），任务就按阶段一行一行排。")}
        <button class="btn small ghost" data-action="p-edit" data-p="${esc(name)}" data-part="meta">${T("Add phases", "加阶段")}</button></div>`;
      main += board4(items);
    }
  }
  if (duty) main += intakeLog(name);
  main += doneList(name);
  return head + `<div class="pd"><aside class="pd-info">${projAside(pr)}</aside><div class="pd-main">${main}</div></div>`;
}

function renderProjectsView() {
  const box = $("#proj-view");
  if (ui.proj && ui.proj !== "(none)" && !projectByName(ui.proj) && !listed().some((t) => t.project === ui.proj)) { ui.proj = ""; savePref("hq-proj", ""); }
  box.className = ui.proj ? "detail" : "list";
  box.innerHTML = ui.proj ? projDetail(ui.proj) : `<div class="pscroll">${projList()}</div>`;
  if (ui.proj) foldBriefs(box);
}

// ------------------------------------------------------------------ ＋ New
// One window for a task, a project or a duty (ui.modal.type "create"). Fields keep their drafts
// (nt:* for a task, ng:* a project, nd:* a duty) until created or cancelled.
const CREATE_KINDS = [
  ["task", T("Task", "任务"), T("one piece of work", "一件具体的事")],
  ["goal", T("◆ Project", "◆ 项目"), T("has an end: goal, done-when", "有终点：目标、完成标准")],
  ["duty", T("↻ Duty", "↻ 职责"), T("ongoing: work comes in", "长期负责：时不时来活")],
];
function openCreate(kind, project) {
  if (ui.modal) closePeek();
  ui.drawer = null;
  if (project !== undefined && kind === "task") { ui.drafts["nt:proj"] = project; delete ui.drafts["nt:tpl"]; delete ui.drafts["nt:phase"]; }
  ui.modal = { type: "create", kind: kind || "task" };
  drawCreate();
  render();
  const first = $("#modal [data-first]");
  if (first) first.focus();
}
window.hqNew = openCreate;
const dv = (k, d = "") => ui.drafts[k] ?? d;
// Directories to offer in a path box: where live sessions run and where tasks were worked on.
const knownDirs = () => [...new Set(ui.sessions.map((s) => s.cwd).concat(...tasks().map((t) => list(t.workdirs))).filter(Boolean))].sort();
const dirList = (id) => `<datalist id="${id}">${knownDirs().map((d) => `<option value="${esc(d)}">`).join("")}</datalist>`;
const fld = (label, body, hint, small) => `<div class="f"><div class="fl">${label}${small ? `<small>${small}</small>` : ""}</div>${body}${hint ? `<div class="fh">${hint}</div>` : ""}</div>`;
const tin = (key, ph, extra = "") => `<input class="note" data-key="${key}" value="${esc(dv(key))}" placeholder="${esc(ph || "")}" ${extra}>`;
const tarea = (key, ph, rows = 3) => `<textarea class="grow" data-key="${key}" rows="${rows}" placeholder="${esc(ph || "")}">${esc(dv(key))}</textarea>`;
function projectPicker(key, value, opt = {}) {
  const all = projects();
  const group = (label, list) => list.length ? `<optgroup label="${esc(label)}">${list.map((p) => `<option value="${esc(p.name)}" ${p.name === value ? "selected" : ""}>${p.kind ? KIND_ICON[p.kind] + " " : ""}${esc(projLabel(p, p.name))}</option>`).join("")}</optgroup>` : "";
  const open = (p) => !projectClosed(p) || p.name === value;
  return `<select data-key="${key}">${opt.none}${group(T("Projects", "项目"), all.filter((p) => p.kind === "goal" && open(p)))}${group(T("Duties", "职责"), all.filter((p) => p.kind === "duty" && open(p)))}${group(T("Not set up", "未定类型"), all.filter((p) => !p.kind && open(p)))}</select>`;
}
function createTask() {
  const proj = dv("nt:proj");
  const pr = proj ? projectByName(proj) : null;
  const tpls = pr && pr.kind === "duty" ? pr.templates || [] : [];
  const phases = pr && pr.kind === "goal" ? pr.phases || [] : [];
  const left = fld(T("Title", "标题"), tin("nt:title", T("What is this task?", "这个任务是做什么的？"), "data-first data-csubmit"))
    + fld(T("Goal", "目标"), tarea("nt:goal", T("What done looks like — goes into the card's Goal", "做成什么样——写进任务卡的「目标」"), 4), "", T("optional", "可不填"))
    + fld(T("Belongs to", "归属"), projectPicker("nt:proj", proj, { none: `<option value="">${T("(by workdir, else none)", "（按工作目录，没有就不归属）")}</option>` }))
    + (phases.length ? fld(T("Phase", "阶段"), `<select data-key="nt:phase"><option value="">${T("(none)", "（不分阶段）")}</option>${phases.map((p) => `<option value="${esc(p)}" ${dv("nt:phase") === p ? "selected" : ""}>${esc(p)}</option>`).join("")}</select>`) : "")
    + (tpls.length ? fld(T("Start from common work", "从常见的活开始"), `<div class="pickp">${tpls.map((x) => `<button class="${dv("nt:tpl") === x.name ? "on" : ""}" data-action="p-pick-tpl" data-t="${esc(x.name)}">${esc(x.name)}</button>`).join("")}</div>`,
      T("Fills the title and goal; its todos come along", "填好标题和目标，带上它的待办")) : "");
  const right = fld(T("Workdir", "工作目录"), tin("nt:dir", T("optional — a path; binding a session adds its directory", "可不填——一个路径；绑定 session 会加上它的目录"), `list="nt-dirs"`) + dirList("nt-dirs"))
    + fld(T("Bind a session", "绑定 session"), `<select data-key="nt:session"><option value="">—</option>${ui.sessions.filter((s) => !s.task).map((s) => `<option value="${esc(s.sessionId)}" ${s.sessionId === dv("nt:session") ? "selected" : ""}>${esc(s.title || s.project)}</option>`).join("")}</select>`,
      T("A live session with no task yet", "还没绑任务的、正在运行的 session"))
    + `<label class="toggle cm-check"><input type="checkbox" data-key="nt:focus" ${dv("nt:focus", true) ? "checked" : ""}> ${T("Add it to Focus", "加进「今天」")}</label>`;
  return [left, right];
}
const dirField = (p) => fld(T("Default directory", "默认目录"), tin(p + "dir", T("a repo or folder its work happens in", "在哪个仓库或目录里干它的活"), `list="${p}dirs"`) + dirList(p + "dirs"),
  T("A new task started there, with no project yet, joins this one", "在这个目录里新建、还没有项目的任务，默认归到这里"), T("optional", "可不填"));
function createProject(kind) {
  const p = kind === "goal" ? "ng:" : "nd:";
  const duties = projects().filter((x) => x.defined && x.kind === "duty" && !projectClosed(x));
  const name = fld(T("Name", "名字"), tin(p + "name", kind === "goal" ? "visa-renewal" : "ci-watch", "data-first"), T("A short name — also its folder: letters, digits, - and _", "短名字，也是它的文件夹名：字母、数字、- 和 _"))
    + fld(T("Title", "标题"), tin(p + "title", kind === "goal" ? T("Renew the work visa", "续签工作签证") : T("Watch the nightly CI", "盯夜间 CI")), "", T("optional", "可不填"));
  if (kind === "goal") {
    return [name
      + fld(T("Goal", "目标"), tarea("ng:goal", T("What it is to achieve", "要做成什么")))
      + fld(T("Out of scope", "不管"), tarea("ng:out", T("What it leaves to others", "哪些事不归它"), 2), "", T("optional", "可不填"))
      + fld(T("Done when", "完成标准"), tarea("ng:crit", T("One per line", "一行一条"), 3), T("Ticked off on its page", "在它的页面上勾"), T("one per line", "一行一条")),
    fld(T("Due", "截止"), `<input class="note" type="date" data-key="ng:due" value="${esc(dv("ng:due"))}">`, "", T("optional", "可不填"))
      + (duties.length ? fld(T("Under a duty", "归在职责下"), `<select data-key="ng:parent"><option value="">${T("(none)", "（不归）")}</option>${duties.map((d) => `<option value="${esc(d.name)}" ${dv("ng:parent") === d.name ? "selected" : ""}>↻ ${esc(projLabel(d, d.name))}</option>`).join("")}</select>`, T("A project that is part of something you look after", "属于你长期负责的某件事的项目")) : "")
      + fld(T("Phases", "阶段"), tin("ng:phases", T("Design, Build, Ship", "设计, 开发, 上线")), T("Comma separated, in order — or leave it", "逗号隔开、按先后——不分就不填"), T("optional", "可不填"))
      + fld(T("Brief", "简报"), tarea("ng:brief", T("Given to every session on its tasks: repos, branches, rules", "交给它每个任务的 session：仓库、分支、规矩"), 3), "", T("optional", "可不填"))
      + dirField("ng:")
      + fld(T("First tasks", "先建的任务"), tarea("ng:subs", T("One per line", "一行一个"), 3), "", T("one per line", "一行一个"))];
  }
  return [name
    + fld(T("Scope", "职责范围"), tarea("nd:goal", T("What this duty covers", "这个职责管什么")))
    + fld(T("Out of scope", "不管"), tarea("nd:out", T("What it leaves to others", "哪些事不归它"), 2), "", T("optional", "可不填"))
    + fld(T("Healthy when", "健康标准"), tarea("nd:crit", T("One per line", "一行一条"), 3), "", T("one per line", "一行一条"))
    + fld(T("Brief", "简报"), tarea("nd:brief", T("Given to every session on its tasks", "交给它每个任务的 session"), 3), "", T("optional", "可不填"))
    + dirField("nd:"),
  fld(T("Common work", "常见的活"), tarea("nd:tpl", TPL_SAMPLE(), 7),
    T("A ### heading per kind of task; its page then has a ＋ for each, and can make them on a timetable", "每类活一个 ### 标题；它的页面上每类都有一个「＋ 建」，也能按时间表自动建"), T("optional", "可不填"))
    + fld(T("Comes in by itself", "自动来活"), shownSources(null).map(([k, label, what]) => `<label class="toggle cm-check" title="${esc(what)}"><input type="checkbox" data-key="nd:auto:${k}" ${dv("nd:auto:" + k, false) ? "checked" : ""}> ${esc(label)}</label>`).join(""),
      T("Set it up once the duty is made: ✎ in its How work comes in", "建好以后在它的「来活方式」里点 ✎ 配置"))];
}
function drawCreate() {
  const m = ui.modal;
  if (!m || m.type !== "create") return;
  const box = $("#modal");
  const taScrolls = textScrolls(box);
  const [left, right] = m.kind === "task" ? createTask() : createProject(m.kind);
  box.innerHTML = `<div class="panel cm" role="dialog" aria-label="${T("New", "新建")}">
    <div class="cm-head"><b>${T("New", "新建")}</b><div class="kseg">${CREATE_KINDS.map(([k, n, s]) => `<button class="k-${k} ${m.kind === k ? "on" : ""}" data-action="p-ckind" data-k="${k}"><span class="n">${n}</span><span class="s">${s}</span></button>`).join("")}</div>
      <button class="btn small ghost" data-action="close-modal" title="${T("Close (Esc)", "关闭 (Esc)")}">✕</button></div>
    <div class="cm-body"><div class="cm-col">${left}</div><div class="cm-col">${right}</div></div>
    <div class="cm-foot"><span class="meta">${m.kind === "task" ? T("Enter in the title creates it", "在标题里按回车就创建") : T("Saved as projects/<name>/PROJECT.md", "存成 projects/<名字>/PROJECT.md")}</span><span class="spacer"></span>
      <button class="btn ghost" data-action="p-ccancel">${T("Cancel", "取消")}</button>
      <button class="btn primary" data-action="p-csubmit" ${pui.busy ? "disabled" : ""}>${T("Create", "创建")}</button></div></div>`;
  box.hidden = false;
  fitAllGrow(box);
  restoreTextScrolls(box, taScrolls);
}
function clearDrafts(prefix) { for (const k of Object.keys(ui.drafts)) if (k.startsWith(prefix)) delete ui.drafts[k]; saveDrafts(); }
const lines = (s) => String(s || "").split("\n").map((x) => x.replace(/^\s*(?:[-*]\s+(?:\[[ xX]\]\s+)?)?/, "").trim()).filter(Boolean);

async function submitCreate() {
  const m = ui.modal;
  if (!m || pui.busy) return;
  pui.busy = true;
  try {
    if (m.kind === "task") {
      const title = dv("nt:title").trim(), tpl = dv("nt:tpl");
      if (tpl && !((projectByName(dv("nt:proj")) || {}).templates || []).some((x) => x.name === tpl)) {
        delete ui.drafts["nt:tpl"];
        saveDrafts();
        toast(T(`The common work "${tpl}" is gone — pick again`, `常见的活"${tpl}"已经不在了，请重新选`), true);
        return;
      }
      if (!title && !tpl) { toast(T("Give the task a title", "给任务起个标题"), true); return; }
      const full = dv("nt:focus", true) !== false && focusTasks().length >= focusMax();      // which one makes room is asked
      const out = await api("new", { title, goal: dv("nt:goal").trim(), workdir: dv("nt:dir").trim(), project: dv("nt:proj"), template: tpl, phase: dv("nt:phase"), focus: dv("nt:focus", true) !== false && !full });
      const id = String(out).split("\n")[0].trim();
      const sid = dv("nt:session");
      if (sid) await api("bind", { task: id, session: sid });
      clearDrafts("nt:");
      closePeek();
      toast(T(`Created ${id}`, `已创建 ${id}`));
      if (!full) ui.drawer = id;
      await refresh();
      return full ? focusWant(id) : undefined;
    }
    const p = m.kind === "goal" ? "ng:" : "nd:";
    const title = dv(p + "title").trim();
    let name = dv(p + "name").trim();
    if (!name) name = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    if (!name) { toast(T("Give it a name", "起个名字"), true); return; }
    const dir = dv(p + "dir").trim();
    await api("project", { action: "add", kind: m.kind, title, due: m.kind === "goal" ? dv("ng:due") : "", parent: m.kind === "goal" ? dv("ng:parent") : "", paths: dir ? [dir] : [], names: [name] });
    // The rest one by one: the project exists now, so a failure below leaves it to finish on its page.
    const crit = lines(dv(p + "crit")).map((x) => "- " + x).join("\n");
    const secs = [["goal", dv(p + "goal")], ["out", dv(p + "out")], ["done_when", crit], ["brief", dv(p + "brief")]];
    if (m.kind === "duty") secs.push(["templates", dv("nd:tpl")]);
    for (const [k, text] of secs) if (String(text).trim()) await api("project", { action: "section", names: [name, k, String(text).trim()] });
    const set = [];
    if (m.kind === "goal" && dv("ng:phases").trim()) set.push("phases=" + dv("ng:phases").split(/[,，]/).map((x) => x.trim()).filter(Boolean).join(","));
    // Only the sources the form shows: a draft from before one was hidden doesn't switch it on.
    const on = m.kind === "duty" ? shownSources(null).map(([k]) => k).filter((k) => dv("nd:auto:" + k, false)) : [];
    if (on.length) set.push("auto=" + on.join(","));
    if (set.length) await api("project", { action: "set", names: [name, ...set] });
    // As the page's switch does: a source that makes tasks needs the scan.
    if (on.some((k) => INTAKE_READY.includes(k)) && !(intakeJob() || {}).enabled) await api("intake-job-set", { on: true });
    if (m.kind === "goal") for (const sub of lines(dv("ng:subs"))) await api("new", { title: sub, project: name, focus: false });
    clearDrafts(p);
    toast(m.kind === "goal" ? T(`Project ${name} created`, `已建项目 ${name}`) : T(`Duty ${name} created`, `已建职责 ${name}`));
    goToProject(name);
  } catch (e) {
    toast(String(e.message || e), true);
    refresh();
  } finally {
    pui.busy = false;
    if (ui.modal && ui.modal.type === "create") drawCreate();
  }
}

// ------------------------------------------------------------------ actions
async function projAction(d) {
  const name = d.p;
  const run = async (fn, ok) => { try { await fn(); if (ok) toast(ok); } catch (e) { toast(String(e.message || e), true); } return refresh(true); };
  switch (d.action) {
    case "p-open": return goToProject(name);
    case "p-closed": pui.closedOpen = !pui.closedOpen; return render();
    case "p-intake": toggleIntake(d.p); return render();
    case "p-create": return openCreate(d.k, d.p);
    case "p-ckind": ui.modal.kind = d.k; drawCreate(); { const f = $("#modal [data-first]"); if (f) f.focus(); } return;
    case "p-ccancel": {
      const m = ui.modal;
      clearDrafts(m.kind === "task" ? "nt:" : m.kind === "goal" ? "ng:" : "nd:");
      return closePeek();
    }
    case "p-csubmit": return submitCreate();
    case "p-pick-tpl": {
      const pr = projectByName(dv("nt:proj"));
      const x = pr && (pr.templates || []).find((t) => t.name === d.t);
      if (!x) return;
      if (dv("nt:tpl") === d.t) { delete ui.drafts["nt:tpl"]; return drawCreate(); }
      ui.drafts["nt:tpl"] = d.t;
      // Its {date} is filled when the task is made.
      ui.drafts["nt:title"] = x.title || x.name;
      if (x.goal) ui.drafts["nt:goal"] = x.goal;
      saveDrafts();
      return drawCreate();
    }
    case "p-kind": return run(() => api("project", { action: "set", names: [name, "kind=" + d.k] }), d.k === "goal" ? T("Now a project", "已设为项目") : T("Now a duty", "已设为职责"));
    case "p-status": return run(() => api("project", { action: "set", names: [name, "status=" + d.s] }), T("Status saved", "状态已保存"));
    case "p-check": return run(() => api("project", { action: "check", names: [name, String(d.i), d.done ? "done" : "open"] }));
    case "p-edit": {
      const pr = projectByName(name) || { name };
      const part = d.part;
      if (editing(name, part)) { pui.edit = null; return render(); }
      pui.edit = name + "|" + part;
      if (part === "dirs") {
        render();
        const el = document.querySelector(`#proj-view [data-key="${CSS.escape("pdir:" + name)}"]`);
        if (el) el.focus();
        return;
      }
      if (part === "meta") for (const k of META_KEYS(pr)) ui.drafts[`pm:${name}:${k}`] = metaVal(pr, k);
      // The section as written in PROJECT.md, comments and all (the parsed one drops details).
      else ui.drafts[`pe:${name}:${part}`] = (pr.raw || {})[part] || (part === "intake" ? INTAKE_SAMPLE() : part === "templates" ? TPL_SAMPLE() : "");
      render();
      const el = document.querySelector(`#proj-view [data-key="${CSS.escape(part === "meta" ? `pm:${name}:title` : `pe:${name}:${part}`)}"]`);
      if (el) { el.focus(); if (el.setSelectionRange) el.setSelectionRange(el.value.length, el.value.length); }
      return;
    }
    case "p-cancel": pui.edit = null; return render();
    case "p-save": {
      const key = `pe:${name}:${d.part}`;
      const text = draft(key);
      // The editor stays open with its text until the save went through.
      return run(async () => {
        await api("project", { action: "section", names: [name, d.part, text] });
        if (pui.edit === name + "|" + d.part) pui.edit = null;
        delete ui.drafts[key];
        saveDrafts();
      }, T("Saved", "已保存"));
    }
    case "p-meta-save": {
      const pr = projectByName(name) || {};
      const fields = [];
      const rename = draft(`pm:${name}:name`).trim();
      for (const k of META_KEYS(pr)) {
        if (k === "name") continue;
        let v = draft(`pm:${name}:${k}`).trim();
        if (["phases", "jira", "fixVersions"].includes(k)) v = v.split(/[,，]/).map((x) => x.trim()).filter(Boolean).join(",");
        if (v !== metaVal(pr, k).split(", ").join(["phases", "jira", "fixVersions"].includes(k) ? "," : ", ")) fields.push(`${k}=${v}`);
      }
      const close = () => { if (pui.edit === name + "|meta") pui.edit = null; clearDrafts(`pm:${name}:`); };
      const renaming = rename && rename !== name;
      if (!fields.length && !renaming) { close(); return render(); }
      // Fields first, under the old name; then the rename, which moves the folder and the tasks.
      return run(async () => {
        if (fields.length) await api("project", { action: "set", names: [name, ...fields] });
        if (renaming) {
          await api("project", { action: "rename", names: [name, rename] });
          ui.proj = rename; savePref("hq-proj", rename);
          closeRecur();
        }
        close();
      }, renaming ? T(`Renamed ${name} → ${rename}`, `已改名 ${name} → ${rename}`) : T("Saved", "已保存"));
    }
    case "p-dir-add": return addDir(name);
    case "p-dir-remove": {
      const pr = projectByName(name) || { paths: [] };
      return run(() => api("project", { action: "paths", names: [name, ...pr.paths.filter((x) => x !== d.path)] }), T("Directory removed", "目录已删除"));
    }
    case "p-remove": {
      if (tasks().some((t) => t.project === name)) { pui.removing = name; return render(); }
      return run(async () => { await api("project", { action: "remove", names: [name] }); goToProject(""); }, T(`Deleted ${name}`, `已删除 ${name}`));
    }
    case "p-remove-cancel": pui.removing = null; return render();
    case "p-remove-confirm": {
      const to = draft("pto:" + name);
      return run(async () => {
        await api("project", { action: "remove", names: [name], to });
        pui.removing = null;
        delete ui.drafts["pto:" + name];
        goToProject("");
      }, T(`Deleted ${name}; its tasks moved to ${to || "(no project)"}`, `已删除 ${name}；任务移到了${to || "（不归项目）"}`));
    }
    case "p-add": return addTask(name);
    case "p-brief": pui.briefOpen.has(name) ? pui.briefOpen.delete(name) : pui.briefOpen.add(name); return render();
    case "p-done-all": pui.doneAll.has(name) ? pui.doneAll.delete(name) : pui.doneAll.add(name); return render();
    case "p-tpl-new": {
      try {
        const out = await api("new", { title: "", project: name, template: d.t });
        const id = String(out).split("\n")[0].trim();
        ui.drawer = id;
        toast(T(`Created ${id}`, `已创建 ${id}`));
      } catch (e) { toast(String(e.message || e), true); }
      return refresh(true);
    }
    case "p-auto": {
      const pr = projectByName(name) || {};
      const on = new Set(pr.auto || []);
      on.has(d.k) ? on.delete(d.k) : on.add(d.k);
      pr.auto = [...on];   // shows at once; the refresh confirms it
      render();
      // A source that makes tasks needs the scan: switching one on turns it on too.
      const scan = on.has(d.k) && INTAKE_READY.includes(d.k) && !(intakeJob() || {}).enabled;
      return run(async () => {
        await api("project", { action: "set", names: [name, "auto=" + AUTO_SOURCES.map(([k]) => k).filter((k) => on.has(k)).join(",")] });
        if (scan) await api("intake-job-set", { on: true });
      });
    }
    case "p-intake-job": return run(() => api("intake-job-set", { on: Boolean(d.on) }), d.on ? T("Scan on", "扫描已开启") : T("Scan off", "扫描已关闭"));
    case "p-intake-now": return run(() => api("intake-job-now"), T("Scanning…", "正在扫描…"));
    case "p-recur":
      // ＋ while one is being edited starts a new one; Cancel shuts the form.
      { const was = pui.recur; closeRecur(); pui.recur = was === name && !d.add ? null : name; }
      return render();
    case "p-recur-edit": {
      const j = recurJobs(name).find((x) => x.id === d.id), s = j && j.schedule;
      if (!s) return;
      { const same = pui.recur === name && pui.recurId === d.id; closeRecur(); if (same) return render(); }
      pui.recur = name; pui.recurId = d.id;
      const put = { tpl: j.recur.template, freq: s.kind, day: String((s.days || [1])[0] % 7), start: Boolean(j.recur.start),
        time: `${String(s.hour ?? 9).padStart(2, "0")}:${String(s.minute ?? 0).padStart(2, "0")}` };
      for (const [k, x] of Object.entries(put)) ui.drafts[recurKey(name) + k] = x;
      saveDrafts();
      return render();
    }
    case "p-recur-add":         // from the Helpers page: its page, with the form (or its first template) open
      goToProject(name);
      await refresh(true);
      if (((projectByName(name) || {}).templates || []).length) { pui.recur = name; render(); }
      else await projAction({ action: "p-edit", p: name, part: "templates" });
      { const at = document.querySelector("#proj-view .recur-form, #proj-view .tpl-edit"); if (at) at.scrollIntoView({ block: "center" }); }
      return;
    case "p-recur-save": {
      const pr = projectByName(name) || {};
      const key = recurKey(name), id = pui.recurId, v = (k, dflt) => ui.drafts[key + k] ?? dflt;
      const [hh, mm] = String(v("time", "09:00")).split(":").map(Number);
      const kind = v("freq", "weekdays");
      // The form's Sunday is 0 (as Date#getDay); a job's days are 1–7, Sunday 7.
      const schedule = { kind, hour: hh || 0, minute: mm || 0, days: [Number(v("day", "1")) || 7] };
      const template = recurTemplate(pr);
      if (!template) return toast((pr.templates || []).length ? T("Its common work is gone: pick another", "原来那个常见的活已经不在了，选一个") : T("Write a template first", "先写一个常见的活"), true);
      if (id && !recurJobs(name).some((j) => j.id === id)) { closeRecur(); render(); return toast(T("That recurring job was deleted meanwhile: nothing saved", "这个定期任务已经被删掉了，没有保存"), true); }
      return run(async () => {
        // One that is there keeps the rest of its settings, on or paused too (BoardWindow.swift).
        await api("recur-save", { id, project: name, template, schedule, start: Boolean(v("start", false)) });
        if (pui.recur === name && pui.recurId === id) closeRecur();
        clearDrafts(key);
      }, T("Recurring job saved — it is also among the scheduled jobs on the Helpers page", "已保存——在「帮手」页的定时任务里也能看到"));
    }
    case "p-job-toggle": return run(() => api("job-enable", { id: d.id, on: Boolean(d.on) }));
    case "p-job-del":
      if (pui.recurId === d.id) closeRecur();
      return run(() => api("job-delete", { id: d.id }), T("Deleted", "已删除"));
  }
}
async function addDir(name) {
  const key = "pdir:" + name;
  const v = draft(key).trim();
  if (!v) return;
  const pr = projectByName(name) || { paths: [] };
  try {
    await api("project", { action: "paths", names: [name, ...pr.paths, v] });
    delete ui.drafts[key];
    saveDrafts();
    toast(T("Directory added", "目录已添加"));
  } catch (e) { toast(String(e.message || e), true); }
  refresh(true);
}
async function addTask(name) {
  const key = "pa:" + name;
  const title = draft(key).trim();
  if (!title) return;
  const phase = draft("pph:" + name);
  delete ui.drafts[key];
  saveDrafts();
  try {
    const out = await api("new", { title, project: name === "(none)" ? "" : name, phase, focus: false });
    toast(T(`Created ${String(out).split("\n")[0].trim()}`, `已创建 ${String(out).split("\n")[0].trim()}`));
  } catch (e) { ui.drafts[key] = title; toast(String(e.message || e), true); }
  refresh(true);
}

document.addEventListener("keydown", (ev) => {
  const el = ev.target;
  if (ev.key !== "Enter" || ev.shiftKey || ev.isComposing || ui.composing || ev.keyCode === 229) return;
  if (el.dataset && el.dataset.padd !== undefined && el.tagName === "INPUT") { ev.preventDefault(); return addTask(el.dataset.padd); }
  if (el.dataset && el.dataset.pdir !== undefined && el.tagName === "INPUT") { ev.preventDefault(); return addDir(el.dataset.pdir); }
  // In the ＋ New window: Enter in the task's title, or ⌘Enter anywhere, creates.
  if (ui.modal && ui.modal.type === "create" && el.closest && el.closest("#modal")
      && ((el.dataset && el.dataset.csubmit !== undefined) || ev.metaKey)) { ev.preventDefault(); submitCreate(); }
});
// A dropdown in the ＋ New window changes what it shows (a project's phases, a duty's templates);
// board.js has saved its draft by now.
document.addEventListener("change", (ev) => {
  const el = ev.target;
  if (!ui.modal || ui.modal.type !== "create" || el.tagName !== "SELECT" || !el.closest("#modal")) return;
  if (el.dataset.key === "nt:proj") { delete ui.drafts["nt:tpl"]; delete ui.drafts["nt:phase"]; }
  drawCreate();
});
$("#new-task").addEventListener("click", () => openCreate("task"));
