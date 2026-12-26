// The duty officer's review queue on the Helpers page (hqlib/review.py works it out): every open PR the
// user is asked to review or has reviewed, by whose move it is. hq reads GitHub every 10 minutes; what
// is here comes with the board, and so do the rules its reviews go by (hqlib/memory.py). Nothing here posts
// on GitHub: a review is posted from its card (messages.js, mxReview).
// Loaded after helpers.js and uses its rows, and those of board.js, projects.js and settle.js.
const rq = { busy: new Set(), left: false };

const reviews = () => (ui.board || {}).reviews || null;
const reviewCount = () => ((intakeJob() || { enabled: true }).enabled && (reviews() || {}).count) || 0;
const reviewsYours = () => list((reviews() || {}).prs).filter((r) => r.group === "yours" && r.held !== "busy").length;
const rqBtn = (r, act, label, cls = "") => `<button class="btn small ${cls}" data-action="rv-${act}" data-key="${esc(r.key)}" ${rq.busy.has(r.key) ? "disabled" : ""}>${rq.busy.has(r.key) ? T("Starting…", "正在开…") : label}</button>`;
const rqDay = (iso) => esc(dayWord(localDate(iso)));

// What to say of one PR: [words, needs the user's eye].
function rqWords(r, duty) {
  const said = [];
  if (r.group === "yours" && r.why === "answer") said.push(T("Looked at: say what goes to GitHub", "已看完，等你定怎么回") + (r.behind ? T(`; ${r.behind} new commit${r.behind === 1 ? "" : "s"} since`, `；之后又推了 ${r.behind} 个 commit`) : ""));
  if (r.why === "card") said.push(T("Has a card, with nothing under way", "有卡，现在没有在看"));
  if (r.why === "again") {
    const n = [];
    if (r.commits) n.push(T(`${r.commits} new commit${r.commits === 1 ? "" : "s"}`, `又推了 ${r.commits} 个 commit`));
    if (r.replied) n.push(T("the author answered", "作者回复了"));
    if (r.builds) n.push(T(`${r.builds} new test run${r.builds === 1 ? "" : "s"}`, `有 ${r.builds} 次新的测试运行`));
    if (r.reasked) n.push(T("asks for your review again", "又请你 review"));
    said.push(T("Since you looked: ", "你看过之后：") + n.join(T(", ", "，")) + (r.at ? T(` (last ${rqDay(r.at)})`, `（最近是${rqDay(r.at)}）`) : ""));
  }
  if (r.why === "first") {
    const held = r.held === "busy" && !(intakeJob() || {}).enabled ? "" : r.held;       // (no scan, no turn)
    said.push({ big: T(`Changes more than ${duty.ask_over} lines: starts when you say`, `改动超过 ${duty.ask_over} 行，等你点`), cap: T("Today's number is used up", "今天的次数用完了，等你点"),
      week: T("90% of the week's quota is used: starts when you say", "本周额度已用 90%，等你点"), busy: T("Its turn comes at one of the next scans", "排队中，轮到了自动开始"),
      unread: T("GitHub didn't say enough; asked again at the next scan", "GitHub 没读全，下次再看") }[held]
      || (r.asked ? T(`Asked for your review ${rqDay(r.asked)}`, `${rqDay(r.asked)}请你 review`) : T("Asks for your review", "请你 review")));
  }
  if (r.group === "looking") said.push(T("A session is looking at it", "session 正在看"));
  if (r.group === "author" && r.mine) said.push(T(`You last wrote ${rqDay(r.mine)}; nothing since`, `你${rqDay(r.mine)}回过，之后没有新动静`));
  return said;
}

function rqRow(r, duty) {
  const t = r.task && taskById(r.task), w = t && watched(t).find((x) => x.kind === "wait" && x.key === r.url.toLowerCase());
  const size = r.group === "yours" || r.group === "looking" ? ` · +${r.added || 0} −${r.deleted || 0}` : "";
  const open = t ? `<button class="btn small ${r.why === "answer" ? "primary" : ""}" data-action="goto" data-task="${esc(r.task)}">${r.why === "answer" ? T("See its findings", "看结论") : T("Open the card", "打开卡片")}</button>` : "";
  let ctl = "";
  if (r.group === "yours") {
    ctl = t ? (r.why === "again" && w ? wakeButton(t, w) : "") + open
      : rqBtn(r, "start", r.why === "again" ? T("Look again", "复查") : T("Look at it", "开始看"), r.held === "busy" ? "" : "primary") + `<button class="lnk" data-action="rv-leave" data-key="${esc(r.key)}" title="${T("Out of the list until its author does something", "先从列表里拿掉，作者有新动静再出现")}">${T("Leave it", "不用管")}</button>`;
  } else if (r.group === "looking") ctl = open;
  else if (r.group === "author") {
    ctl = r.nudge === "open" ? `<span class="hp-tag">${T("Draft in Messages", "草稿在「消息」里")}</span>` : r.nudge === "sent" ? `<span class="hp-tag">${T("Asked", "催过了")}</span>`
      : r.nudge ? rqBtn(r, "nudge", T("Draft a reminder", "起草催一句")) : "";
  } else ctl = `<button class="lnk" data-action="rv-unleave" data-key="${esc(r.key)}">${T("Bring back", "放回来")}</button>`;
  const [repo, n] = r.key.split("#");
  return `<div class="hp-row ${r.group === "author" || r.group === "left" ? "rv-dim" : ""}"><div class="hp-t"><a href="${webHref(r.url)}" data-action="link" data-url="${esc(r.url)}" title="${esc(repo)}">#${esc(n)}</a> ${esc(r.title)}
    <small>${[esc(r.author) + size, ...rqWords(r, duty), ...(t ? [relId(r.task)] : [])].join(" · ")}</small></div>${ctl ? `<span class="hp-ctl">${ctl}</span>` : ""}</div>`;
}

function reviewPanel() {
  const q = reviews(), j = intakeJob(), on = Boolean(j && j.enabled), noRunner = (jui.data || {}).runner === false;
  if (!q) return hpNote(T("No duty takes these in. Switch GitHub reviews on in a duty's page, under How work comes in, and name the repositories.", "还没有职责接这个。在职责页的「来活方式」里打开 GitHub review，写上仓库。"));
  const last = j ? lastReal(j) : null, repos = [...new Set(q.duties.flatMap((d) => d.repos))], rows = list(q.prs);
  const dutyOf = (r) => q.duties.find((d) => d.repos.some((x) => x === "*" || x.toLowerCase() === r.key.split("#")[0].toLowerCase())) || q.duties[0];
  const group = (k) => rows.filter((r) => r.group === k);
  const part = (k, title, none) => { const xs = group(k); return xs.length || none ? hpHead(title, xs.length) + (xs.map((r) => rqRow(r, dutyOf(r))).join("") || hpNote(none)) : ""; };
  const when = j && j.running ? T("looking now…", "正在看…") : q.at ? T(`last ${ago(q.at)}`, `上次 ${ago(q.at)}`) : T("not looked yet", "还没看过");
  const bad = last && isFail(last) ? `<br><span class="hp-bad">${esc(last.summary || T("The last look failed", "上次没看成"))}</span>` : "";
  const now = `<button class="btn small" data-action="rv-scan" ${j && j.running || rq.busy.has("scan") ? "disabled" : ""}>${T("Look now", "现在看一次")}</button>`;
  const watch = T("Watch GitHub", "盯着 GitHub");
  const left = group("left");
  return `<div class="hp-row"><div class="hp-t"><b>${watch}</b> · ${esc(repos.join(", ").replace("*", T("any repository", "所有仓库")))}<small>${noRunner ? T("Only when you click: nothing runs on a timetable here", "只在你点的时候看：这里跑不了定时任务") : on ? T("Every 10 minutes, by rule: no model", "每 10 分钟一次，按规则算，不用模型") : T("Off: nothing is looked up, and no session starts", "关着：不查 GitHub，也不开 session")} · ${when}${bad}</small></div>
      <span class="hp-ctl">${now}${noRunner ? "" : hpSwitch(watch, on, `data-action="p-intake-job" data-on="${on ? "" : "1"}"`)}</span></div>
    ${q.at ? `${part("yours", T("Your move", "该你动"), T("Nothing: no PR waits for you.", "没有：没有 PR 在等你。"))}
    ${part("looking", T("Being looked at", "它在看"))}
    ${part("author", T("Waiting for the author", "等作者"))}
    ${left.length ? `<div class="hp-row"><button class="lnk" data-action="rv-left">${rq.left ? T("Hide those left alone", "收起不用管的") : T(`${left.length} left alone`, `不用管的 ${left.length} 个`)}</button></div>${rq.left ? left.map((r) => rqRow(r, dutyOf(r))).join("") : ""}` : ""}` : ""}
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
    ${d.run ? hpRow(big, T("They wait under Your move", "留在「该你动」里等你点"), set(big, Boolean(d.ask_over), "ask_over", d.ask_over ? 0 : 1000))
      + hpRow(T("At most this many a day by itself", "一天最多自动看几个"), T(`${d.today || 0} today. Two at a time`, `今天已经看了 ${d.today || 0} 个。同时最多 2 个`) + ((jui.data || {}).runner === false ? "" : T("; none once 90% of the week's quota is used", "；本周额度用到 90% 就停")), `<span class="hp-ctl rv-step">${step(d.per_day - 1, "−", T("One fewer", "少一个"))}<b>${d.per_day}</b>${step(d.per_day + 1, "＋", T("One more", "多一个"))}</span>`) : ""}
    ${hpRow(T("When the author has changed something", "作者改完以后"), T("It is only listed: you say whether to look again", "只列出来，要不要复查由你点"), "")}
    ${hpRow(T("What it never does by itself", "不会自己做的"), T("Comment, approve, merge or push. It asks on the card first", "发评论、批准、合并、推代码。都先在卡上问你"), "")}`;
}

async function reviewAction(d) {
  const act = d.action.slice(3);
  if (act === "left") { rq.left = !rq.left; return render(); }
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
    } else if (act === "nudge") {
      const r = await apiObj("review-do", { action: "nudge", key: d.key });
      if (r.text) await copyText(r.text, T("Reminder copied: paste it where you talk to them", "催一句的话已复制，粘贴给对方就行")); else toast(T("Drafted on the Messages page: nothing is sent until you do", "起草好了，在「消息」里；你点了才会发"));
    } else if (act === "set") await api("review-do", { action: "set", key: d.p, set: `${d.k}=${d.v}` });
    else await api("review-do", Object.assign({ action: act, key: d.key }, d.set ? { set: d.set } : {}));
  } catch (e) { toast(String(e.message || e), true); } finally { rq.busy.delete(mark); render(); refresh(true); }
}
