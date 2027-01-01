// The To review page: what others ask the user to look at, by whose move it is. The PRs come from the
// duty officer's queue (hqlib/review.py: every open PR the user is asked to review or has reviewed; hq
// reads GitHub every 10 minutes); documents and the rest are cards marked for it (`review:` on the card,
// hqlib/toreview.py). The queue's settings, and the rules its reviews go by (hqlib/memory.py), are on the
// Helpers page. Nothing here posts on GitHub: a review is posted from its card (messages.js, mxReview).
// Loaded after helpers.js and uses its rows, and those of board.js, projects.js, settle.js and today.js.
const rq = { busy: new Set(), left: false, adding: false, show: "all" };

const reviews = () => (ui.board || {}).reviews || null;
// In line for its first look, which HQ starts by itself: nothing for the user to do (with the scan off, nothing starts).
const rqInLine = (r) => r.group === "yours" && r.held === "busy" && Boolean((intakeJob() || {}).enabled);
const reviewsYours = () => list((reviews() || {}).prs).filter((r) => r.group === "yours" && !rqInLine(r)).length;
const rqBtn = (r, act, label, cls = "", title = "") => `<button class="btn small ${cls}" data-action="rv-${act}" data-key="${esc(r.key)}" ${title ? `title="${esc(title)}"` : ""} ${rq.busy.has(r.key) ? "disabled" : ""}>${rq.busy.has(r.key) ? T("Starting…", "正在开…") : label}</button>`;
const rvToday = (attrs) => `<button class="lnk" data-action="rv-today" ${attrs} title="${T("To be done today: put it in Focus", "今天就要做：放进「今天」")}">${T("Into Focus", "放进今天")}</button>`;
const RV_KIND = { pr: "PR", doc: T("Doc", "文档"), other: T("Other", "其它") };
const rvTag = (k) => `<span class="rv-kind ${k}">${RV_KIND[k]}</span>`;
const rqDay = (iso) => esc(dayWord(localDate(iso)));

// Its card has news of it (its author still trying things, mostly): that says it best (settle.js, waitWords).
const rqNews = (r, w) => Boolean(r.group === "author" && w && waitsOn() && untold(w));
// What its author did, in words: `x` as review.py's since_then has it.
function rqDid(x) {
  const n = [];
  if (x.commits) n.push(T(`${x.commits} new commit${x.commits === 1 ? "" : "s"}`, `又推了 ${x.commits} 个 commit`));
  if (x.replied) n.push(T("the author answered", "作者回复了"));
  if (x.builds) n.push(T(`${x.builds} new test run${x.builds === 1 ? "" : "s"}`, `有 ${x.builds} 次新的测试运行`));
  if (x.reasked) n.push(T("asks for your review again", "又请你 review"));
  return n.join(T(", ", "，"));
}
// What somebody wrote about it on Zulip, waiting for the user (hqlib/prtalk.py): their words, and the way there.
const rqSaid = (r) => (r.said ? `<small class="rv-said">${T(`${esc(r.said.name)} on Zulip, ${mxWhen(r.said.ts)}: `, `${esc(r.said.name)} ${mxWhen(r.said.ts)} 在 Zulip 上说：`)}<a href="${webHref(r.said.url)}" data-action="link" data-url="${esc(r.said.url)}" title="${T("Open the conversation in Zulip", "在 Zulip 打开这段对话")}">${esc(clipText(mxPlain(r.said.text), 160))}</a></small>` : "");
// The last word on Zulip about a PR that waits for the others, theirs or the user's own: who and when, and the way there.
function rqTalk(r) {
  const t = r.talk, link = (words) => `<a class="rv-talk" href="${webHref(t.url)}" data-action="link" data-url="${esc(t.url)}" title="${T("Open the conversation in Zulip", "在 Zulip 打开这段对话")}">${words}</a>`;
  if (!t) return "";
  return t.me ? link(T(`You wrote on Zulip ${mxWhen(t.ts)}`, `你 ${mxWhen(t.ts)} 在 Zulip 上说过`)) + T(` (${esc(t.with)})`, `（${esc(t.with)}）`)
    : link(T(`${esc(t.name)} wrote on Zulip ${mxWhen(t.ts)}`, `${esc(t.name)} ${mxWhen(t.ts)} 在 Zulip 上说过`));
}
// Has its session look again, or a new one: what they wrote, and what is new on GitHub, go along.
const rqCheck = (r, t, main) => rqBtn(r, "check", T("Look again", "复查"), main ? "primary" : "", t ? T(`Tells the session of ${t.id} to look at this PR again; one that has ended is resumed`, `让 ${t.id} 的 session 再看一遍这个 PR；已结束的会恢复`) : T("Makes a card and starts a session on it", "建一张卡，开一个 session 再看一遍"));
const rqLeave = (r) => `<button class="lnk" data-action="rv-leave" data-key="${esc(r.key)}" title="${T("Out of the list until its author does something", "先从列表里拿掉，作者有新动静再出现")}">${T("Leave it", "不用管")}</button>`;
// What to say of one PR (`w`: the card's wait for it).
function rqWords(r, duty, w) {
  const said = [];
  if (r.group === "yours" && r.why === "answer") said.push(T("Looked at: say what goes to GitHub", "已看完，等你定怎么回") + (r.behind ? T(`; ${r.behind} new commit${r.behind === 1 ? "" : "s"} since`, `；之后又推了 ${r.behind} 个 commit`) : ""));
  if (r.why === "card") said.push(T("Has a card, with nothing under way", "有卡，现在没有在看"));
  if (r.why === "again") said.push(T("Since you looked: ", "你看过之后：") + rqDid(r) + (r.at ? T(` (last ${rqDay(r.at)})`, `（最近是${rqDay(r.at)}）`) : ""));
  if (r.why === "first") {
    const held = r.held === "busy" && !rqInLine(r) ? "" : r.held;       // (no scan, no turn)
    said.push({ big: T(`Changes more than ${duty.ask_over} lines: starts when you say`, `改动超过 ${duty.ask_over} 行，等你点`), cap: T("Today's number is used up", "今天的次数用完了，等你点"),
      week: T("90% of the week's quota is used: starts when you say", "本周额度已用 90%，等你点"), busy: T("Its turn comes at one of the next scans", "排队中，轮到了自动开始"),
      unread: T("GitHub didn't say enough; asked again at the next scan", "GitHub 没读全，下次再看") }[held]
      || (r.asked ? T(`Asked for your review ${rqDay(r.asked)}`, `${rqDay(r.asked)}请你 review`) : T("Asks for your review", "请你 review")));
  }
  if (r.group === "looking") said.push(T("A session is looking at it", "session 正在看"));
  if (r.group === "author" && r.mine) {
    const news = rqNews(r, w), did = rqDid(r.since || {});
    said.push(T(`You last wrote ${r.talk ? "on GitHub " : ""}${rqDay(r.mine)}`, `你${rqDay(r.mine)}回过`) + (news ? "" : did ? T("; since then: ", "，之后：") + did : r.talk ? T("; nothing there since", "，之后 GitHub 上没有新动静") : T("; nothing since", "，之后没有新动静")));
    if (news) said.push(esc(waitWords(w)[1]));
    if (r.talk) said.push(rqTalk(r));
  }
  return said;
}

function rqRow(r, duty) {
  const t = r.task && taskById(r.task), w = t && watched(t).find((x) => x.kind === "wait" && x.key === r.url.toLowerCase());
  const size = r.group === "yours" || r.group === "looking" ? ` · +${r.added || 0} −${r.deleted || 0}` : "";
  const open = t ? `<button class="btn small ${r.why === "answer" ? "primary" : ""}" data-action="goto" data-task="${esc(r.task)}">${r.why === "answer" ? T("See its findings", "看结论") : T("Open the card", "打开卡片")}</button>` : "";
  let ctl = "";
  if (r.group === "yours") {
    const again = r.why === "again" || r.why === "said";
    ctl = t ? (again ? (!r.said && w && wakeButton(t, w)) || rqCheck(r, t, true) : "") + open + rvToday(`data-task="${esc(r.task)}"`) + (r.why === "said" ? rqLeave(r) : "")
      : (again ? rqCheck(r, null, true) : rqBtn(r, "start", T("Look at it", "开始看"), rqInLine(r) ? "" : "primary")) + rvToday(`data-key="${esc(r.key)}"`) + rqLeave(r);
  } else if (r.group === "looking") ctl = open;
  else if (r.group === "author") {
    ctl = r.nudge === "open" ? `<span class="hp-tag">${T("Draft in Messages", "草稿在「消息」里")}</span>` : r.nudge === "sent" ? `<span class="hp-tag">${T("Asked", "催过了")}</span>`
      : r.nudge && !rqNews(r, w) ? rqBtn(r, "nudge", T("Draft a reminder", "起草催一句")) : "";
    ctl += rqCheck(r, t) + open;
  } else ctl = `<button class="lnk" data-action="rv-unleave" data-key="${esc(r.key)}">${T("Bring back", "放回来")}</button>`;
  const [repo, n] = r.key.split("#");
  return `<div class="hp-row ${r.group === "author" || r.group === "left" ? "rv-dim" : ""}">${rvTag("pr")}<div class="hp-t"><a href="${webHref(r.url)}" data-action="link" data-url="${esc(r.url)}" title="${esc(repo)}">#${esc(n)}</a> ${esc(r.title)}
    <small>${[esc(r.author) + size, ...rqWords(r, duty, w), ...(t ? [relId(r.task)] : [])].join(" · ")}</small>${rqSaid(r)}</div>${ctl ? `<span class="hp-ctl">${ctl}</span>` : ""}</div>`;
}

// A card to review that no PR of the queue stands for: a document, something handed over, several PRs at once.
function rvCard(t) {
  const ln = lane(t), g = ln === "run" ? "looking" : ln === "blocked" ? "author" : "yours", asks = openAsks(t), news = waitNews(t)[0], wrap = watched(t).find((w) => w.kind === "wrap" && untold(w));
  const link = list(t.refs).map((r) => (/https?:\/\/\S+/.exec(String(r)) || [])[0]).find(Boolean);
  const says = asks.length ? T("Has a question for you", "有问题问你") : news ? esc(waitWords(news)[1]) : wrap ? T("Ready to close", "可以收尾了") : g === "looking" ? T("A session is looking at it", "session 正在看") : esc(t.next || "");
  const open = (main) => `<button class="btn small ${main ? "primary" : ""}" data-action="goto" data-task="${esc(t.id)}">${T("Open the card", "打开卡片")}</button>`;
  const ctl = g !== "yours" ? open() : (link && !asks.length && !news && !wrap ? `<button class="btn small primary" data-action="link" data-url="${esc(link)}">${t.review === "pr" ? T("Open the PR", "打开 PR") : T("Open the document", "打开文档")}</button>` : open(true))
    + `<button class="lnk" data-action="drawer-status" data-task="${esc(t.id)}" data-s="done" title="${T("Reviewed: closes its card", "看完了：关掉这张卡")}">${T("Done", "看完了")}</button>` + rvToday(`data-task="${esc(t.id)}"`);
  return { kind: t.review, group: g, html: `<div class="hp-row ${g === "author" ? "rv-dim" : ""}">${rvTag(t.review)}<div class="hp-t"><span class="clickable" data-action="goto" data-task="${esc(t.id)}">${esc(t.title)}</span><small>${[says, relId(t.id)].filter(Boolean).join(" · ")}</small></div><span class="hp-ctl">${ctl}</span></div>` };
}
const rqDuty = (q, r) => q.duties.find((d) => d.repos.some((x) => x === "*" || x.toLowerCase() === r.key.split("#")[0].toLowerCase())) || q.duties[0];
/** What is on the page: {rows: [{kind, group, html}], yours, elsewhere}. One in Focus or put aside is there, not here. */
function reviewItems() {
  const q = reviews(), rows = [], has = new Set();
  let yours = 0, elsewhere = 0;
  for (const r of q ? list(q.prs) : []) {
    const t = r.task && taskById(r.task);
    if (t && (focusIds().includes(t.id) || parkedOf(t))) { elsewhere++; continue; }
    if (t) has.add(t.id);
    const group = rqInLine(r) ? "looking" : r.group;
    if (group === "yours") yours++;         // (the tab's number: the filter box doesn't change it)
    if (filterText() && !(t && taskMatches(t)) && ![r.key, r.title, r.author].join(" ").toLowerCase().includes(filterText())) continue;
    rows.push({ kind: "pr", group, html: rqRow(r, rqDuty(q, r)) });
  }
  for (const t of tasks()) if (toReview(t) && !has.has(t.id)) {
    const x = rvCard(t);
    if (x.group === "yours") yours++;
    if (taskMatches(t)) rows.push(x);
  }
  return { rows, yours, elsewhere };
}
function renderReviews() {
  const { rows, elsewhere } = reviewItems(), q = reviews(), shown = rows.filter((r) => rq.show === "all" || r.kind === rq.show);
  const part = (k, title, none) => { const xs = shown.filter((r) => r.group === k); return xs.length || none ? `<div class="td-h"><b>${title}</b><span class="meta">${xs.length || ""}</span></div>${xs.length ? `<div class="td-box">${xs.map((r) => r.html).join("")}</div>` : `<div class="td-none">${none}</div>`}` : ""; };
  const left = shown.filter((r) => r.group === "left"), n = (k) => rows.filter((r) => r.group !== "left" && (k === "all" || r.kind === k)).length;
  return `${isPhone() && !rq.adding ? "" : `<div class="vhead"><h1>${T("To review", "待审")}</h1><span class="meta">${T("What others ask you to look at: none of it is in Focus", "别人请你看的都在这里，不进「今天」")}</span><span class="spacer"></span>
      <button class="btn small ${rq.adding ? "on" : ""}" data-action="rv-adding" aria-expanded="${rq.adding}">${T("＋ Add one", "＋ 加一个")}</button></div>`}
    <div class="td-body">${rq.adding ? `<div class="row nowrap rv-add"><input class="note" data-key="rvadd" data-enter="review" value="${esc(draft("rvadd"))}" placeholder="${T("A PR or document link, a few words, or a task's id", "贴 PR 或文档链接，写一句话，或填任务编号")}"><button class="btn small primary" data-action="rv-add" ${rq.busy.has("add") ? "disabled" : ""}>${rq.busy.has("add") ? T("Adding…", "正在加…") : T("Add", "添加")}</button></div>` : ""}
    <div class="rv-chips">${[["all", T("All", "全部")], ...Object.entries(RV_KIND)].map(([k, name]) => `<button class="qchip ${rq.show === k ? "on" : ""}" aria-pressed="${rq.show === k}" data-action="rv-show" data-k="${k}">${name} ${n(k) || ""}</button>`).join("")}</div>
    ${part("yours", T("Your move", "该你看"), T("Nothing for you to look at.", "没有要你看的。"))}
    ${part("looking", T("A session is looking, or will", "session 在看，或排着队"))}
    ${part("author", T("Waiting for the others", "等对方"))}
    ${left.length ? `<button class="lnk rv-left" data-action="rv-left">${rq.left ? T("Hide those left alone", "收起不用管的") : T(`${left.length} left alone`, `不用管的 ${left.length} 个`)}</button>${rq.left ? `<div class="td-box">${left.map((r) => r.html).join("")}</div>` : ""}` : ""}
    <p class="meta td-note">${[elsewhere ? T(`${elsewhere} PR${elsewhere === 1 ? "" : "s"} with a task that is in Focus or put aside: not listed here.`, `另有 ${elsewhere} 个 PR 跟着「今天」或「先放着」里的任务，不在这里列。`) : "",
      q ? (q.at ? T(`GitHub read ${ago(q.at)}.`, `GitHub ${ago(q.at)}看过。`) : "") : T("PRs come in by themselves once a duty takes them in: see Duty officer under Helpers.", "让职责接 PR 以后，请你 review 的会自己进来：见「帮手 → 值班员」。")].filter(Boolean).join(" ")}</p></div>`;
}
/** A link, some words or a task's id, onto the page. */
async function addReview(text) {
  text = String(text || "").trim();
  if (!text) return toast(T("Paste a link or write a few words", "贴个链接，或写一句话"), true);
  if (rq.busy.has("add")) return;
  rq.busy.add("add");
  render();
  try {
    const r = await apiObj("review-do", { action: "add", key: text, lang: LANG });
    if (draft("rvadd").trim() === text) { delete ui.drafts.rvadd; saveDrafts(); }
    toast(r.listed ? T("It is in the list already", "它已经在列表里了") : r.existing ? T(`${r.task} is on To review now`, `${r.task} 移到「待审」了`) : T(`Added: ${r.task}`, `加好了：${r.task}`));
  } catch (e) { toast(String(e.message || e), true); } finally { rq.busy.delete("add"); render(); refresh(true); }
}

function reviewPanel() {
  const q = reviews(), j = intakeJob(), on = Boolean(j && j.enabled), noRunner = (jui.data || {}).runner === false;
  if (!q) return hpNote(T("No duty takes these in. Switch GitHub reviews on in a duty's page, under How work comes in, and name the repositories.", "还没有职责接这个。在职责页的「来活方式」里打开 GitHub review，写上仓库。"));
  const last = j ? lastReal(j) : null, repos = [...new Set(q.duties.flatMap((d) => d.repos))], n = reviewsYours();
  const when = j && j.running ? T("looking now…", "正在看…") : q.at ? T(`last ${ago(q.at)}`, `上次 ${ago(q.at)}`) : T("not looked yet", "还没看过");
  const bad = last && isFail(last) ? `<br><span class="hp-bad">${esc(last.summary || T("The last look failed", "上次没看成"))}</span>` : "";
  const now = `<button class="btn small" data-action="rv-scan" ${j && j.running || rq.busy.has("scan") ? "disabled" : ""}>${T("Look now", "现在看一次")}</button>`;
  const watch = T("Watch GitHub", "盯着 GitHub");
  return `<div class="hp-row"><div class="hp-t"><b>${watch}</b> · ${esc(repos.join(", ").replace("*", T("any repository", "所有仓库")))}<small>${noRunner ? T("Only when you click: nothing runs on a timetable here", "只在你点的时候看：这里跑不了定时任务") : on ? T("Every 10 minutes, by rule: no model", "每 10 分钟一次，按规则算，不用模型") : T("Off: nothing is looked up, and no session starts", "关着：不查 GitHub，也不开 session")} · ${when}${bad}</small></div>
      <span class="hp-ctl">${now}${noRunner ? "" : hpSwitch(watch, on, `data-action="p-intake-job" data-on="${on ? "" : "1"}"`)}</span></div>
    ${hpRow(n ? T(`${n} PR${n === 1 ? "" : "s"} for you to look at`, `有 ${n} 个 PR 该你看`) : T("No PR waits for you", "没有 PR 在等你"), T("They are on the To review page, with the documents", "都在「待审」页，和文档放在一起"), `<button class="btn small" data-action="mode" data-m="review">${T("To review", "去看")}</button>`)}
    ${q.duties.map((d) => rqMemory(d) + rqSettings(d)).join("")}`;
}

// What it remembers: rules it proposes from what the user decided; none counts before they say so.
function rqMemory(d) {
  const btn = (act, key, label, cls, set) => `<button class="${cls}" data-action="rv-${act}" data-key="${esc(key)}" ${set ? `data-set="${esc(set)}"` : ""} ${rq.busy.has(set || key) ? "disabled" : ""}>${label}</button>`;
  const from = (x) => [x.from && T(`From ${esc(x.from)}`, `来自 ${esc(x.from)}`), x.task && relId(x.task)].filter(Boolean).join(" · ");
  const asks = list(d.proposed), has = list(d.memory);
  return `${hpHead(T("What it remembers", "它记得的"), asks.length + has.length)}
    ${hpNote(T("Read before every review. It only proposes; a rule counts once you click Remember. Kept in the duty's PROJECT.md, where you can edit them.", "每次 review 前先读这几条。它只能提议，你点「记住」才算数。存在职责的 PROJECT.md 里，可以直接改。"))}
    ${asks.map((x) => hpRow(esc(x.text), from(x), `<span class="hp-ctl">${btn("remember", x.id, T("Remember", "记住"), "btn small primary")}${btn("decline", x.id, T("Not so", "不对"), "btn small")}</span>`)).join("")}
    ${has.map((x) => hpRow(esc(x.text), [T("Remembered", "已记住"), from(x)].filter(Boolean).join(" · "), `<span class="hp-ctl">${btn("forget", d.name, T("Forget", "忘掉"), "lnk", x.text)}</span>`)).join("")}
    ${asks.length || has.length ? "" : `<div class="hp-row"><div class="hp-t"><small>${T("Nothing yet: it proposes a rule once you have decided the same way twice.", "还没有：你同样的决定做过两次，它才会提议。")}</small></div></div>`}`;
}

function rqSettings(d) {
  const p = projectByName(d.name), set = (label, on, k, v) => hpSwitch(label, on, `data-action="rv-set" data-p="${esc(d.name)}" data-k="${k}" data-v="${v}"`);
  const auto = T("Have a first look by itself", "新的请求，自动先看一遍"), big = T(`Ask first about more than ${d.ask_over || 1000} lines`, `超过 ${d.ask_over || 1000} 行的，先问我`);
  const step = (n, sign, label) => `<button class="btn small" aria-label="${label}" data-action="rv-set" data-p="${esc(d.name)}" data-k="per_day" data-v="${n}" ${n < 1 ? "disabled" : ""}>${sign}</button>`;
  const problems = Object.values((p || {}).intake || {}).flatMap((c) => list(c.problems));
  return `${hpHead(T("How it works", "怎么做"))}
    <div class="hp-row"><div class="hp-t">${esc((p || {}).title || d.name)}<small>${T("The duty whose cards these become; the prompt and the folder are set there", "建的卡归在这项职责；提示词和工作目录在那里改")}</small>${problems.map((x) => `<small class="hp-bad">${esc(x)}</small>`).join("")}</div><button class="btn small" data-action="p-open" data-p="${esc(d.name)}">${T("Open", "打开")}</button></div>
    ${hpRow(auto, T("A card and a session for each new PR. Off: they are only listed, and you start each", "每个新 PR 建一张卡，开一个 session。关掉就只列出来，由你一个个点"), set(auto, d.run, "run", d.run ? "no" : "yes"))}
    ${d.run ? hpRow(big, T("They wait on the To review page, under Your move", "留在「待审」的「该你看」里等你点"), set(big, Boolean(d.ask_over), "ask_over", d.ask_over ? 0 : 1000))
      + hpRow(T("At most this many a day by itself", "一天最多自动看几个"), T(`${d.today || 0} today. Two at a time`, `今天已经看了 ${d.today || 0} 个。同时最多 2 个`) + ((jui.data || {}).runner === false ? "" : T("; none once 90% of the week's quota is used", "；本周额度用到 90% 就停")), `<span class="hp-ctl rv-step">${step(d.per_day - 1, "−", T("One fewer", "少一个"))}<b>${d.per_day}</b>${step(d.per_day + 1, "＋", T("One more", "多一个"))}</span>`) : ""}
    ${hpRow(T("When the author has changed something", "作者改完以后"), T("It is only listed: you say whether to look again", "只列出来，要不要复查由你点"), "")}
    ${hpRow(T("What it never does by itself", "不会自己做的"), T("Comment, approve, merge or push. It asks on the card first", "发评论、批准、合并、推代码。都先在卡上问你"), "")}`;
}

async function reviewAction(d) {
  const act = d.action.slice(3);
  if (act === "left") { rq.left = !rq.left; return render(); }
  if (act === "show") { rq.show = d.k; return render(); }
  if (act === "adding") { rq.adding = !rq.adding; render(); const el = $('[data-key="rvadd"]'); if (el) el.focus(); return; }
  if (act === "add") return addReview(draft("rvadd"));
  if (act === "today" && d.task) return focusAdd(d.task);
  const mark = act === "scan" ? "scan" : act === "forget" ? d.set : d.key || d.p;
  if (rq.busy.has(mark)) return;
  rq.busy.add(mark);
  render();
  try {
    if (act === "scan") {
      if ((jui.data || {}).runner === false) await api("review-do", { action: "scan" }); else await api("intake-job-now");
      toast(T("Looking at GitHub…", "正在看 GitHub…"));
    } else if (act === "start") {
      const r = await startSession("review-do", { action: "start", key: d.key, lang: LANG });
      if (r.cancelled) return;
      if (r.error) toast(r.error, true); else toast(r.existing ? T(`${r.task} has it already`, `${r.task} 已经在管这个 PR`) : T(`${r.task}: a session has started on it`, `${r.task}：session 开始看了`));
    } else if (act === "check") {
      const r = await startSession("review-do", { action: "check", key: d.key, lang: LANG });
      if (r.cancelled) return;
      if (r.error) return toast(r.error, true);
      if (!r.text) return toast(r.existing ? T(`${r.task} has it already`, `${r.task} 已经在管这个 PR`) : T(`${r.task}: a session has started on it`, `${r.task}：session 开始看了`));
      // It got to nobody (said by then): as it was before the click.
      const got = await handOff(taskById(r.task), `rv:${d.key}`, r.text, r.prompt, (place) => T(`${r.task}: a session started with it (${place})`, `${r.task} 新开了一个 session（${place}）来复查`), true);
      if (!got) await api("review-do", { action: "uncheck", key: d.key });
    } else if (act === "today") {              // no card yet: one is made, with no session
      const r = await apiObj("review-do", { action: "card", key: d.key, lang: LANG });
      await refresh();
      focusAdd(r.task);
    } else if (act === "nudge") {
      const r = await apiObj("review-do", { action: "nudge", key: d.key });
      if (r.text) await copyText(r.text, T("Reminder copied: paste it where you talk to them", "催一句的话已复制，粘贴给对方就行")); else toast(T("Drafted on the Messages page: nothing is sent until you do", "起草好了，在「消息」里；你点了才会发"));
    } else if (act === "set") await api("review-do", { action: "set", key: d.p, set: `${d.k}=${d.v}` });
    else await api("review-do", Object.assign({ action: act, key: d.key }, d.set ? { set: d.set } : {}));
  } catch (e) { toast(String(e.message || e), true); } finally { rq.busy.delete(mark); render(); refresh(true); }
}
