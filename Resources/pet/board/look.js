// The secretary's look: what it proposes on Needs you (at most three, each with its source), and its
// part of the Helpers page. What it finds and how it checks that is hqlib/look.py.
// Loaded after board.js, jobs.js and settle.js, before helpers.js, and uses their helpers.
const lui = { asking: "", busy: new Set() };

const lookData = () => (ui.board && ui.board.look) || {};
const lookItems = () => list(lookData().items);
const lookOpen = () => lookItems().filter((x) => x.status === "new").length;
const LOOK_WHY = () => [["handled", T("Already dealt with", "已经处理了")], ["minor", T("Not important", "不重要")], ["never", T("Never this sort of thing", "以后别提这类")]];
// A proposal the program held back.
const LOOK_CUT = () => ({ unproven: T("What it said didn't pass the check, so you weren't shown it", "它的说法没通过核对，所以没给你看"), changed: T("It changed while the secretary was looking", "看的时候情况已经变了"),
  unread: T("GitHub couldn't be read to check it: tried again next time", "核对时 GitHub 读不到，下次再看"), room: T("Three were up already", "已经有 3 条了") });
const lookPR = (url) => { const m = /github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/.exec(url || ""); return m ? `${m[1]}#${m[2]}` : ""; };

// The button is the program's own words, and says what it does; the model writes only the reason.
function lookDoes(x) {
  const d = x.do, many = list(x.facts).length > 1;
  switch (d.kind) {
    case "wake": return [T(`Hand it to ${d.task}`, `让 ${d.task} 去办`), `${T("Its session is told", "会告诉它的 session")}${T(": ", "：")}${d.text}`, T(`Handed to ${d.task}`, `已交给 ${d.task}`)];
    case "date": return [many ? T(`Set all to ${d.day.slice(5)}`, `都定到 ${d.day.slice(5)}`) : T(`Set to ${d.day.slice(5)}`, `定到 ${d.day.slice(5)}`),
      many ? T(`These ${x.facts.length} todos get this day`, `给这 ${x.facts.length} 条待办定上日期`) : T("The todo gets this day", "给这条待办定上日期"), T(`Dated ${d.day}`, `已定到 ${d.day}`)];
    case "card": return [T("Make a task", "开一张卡"), `${T("A new task, no session started", "新建一张任务卡，不会开 session")}${T(": ", "：")}${d.text}`, x.made ? T(`Made ${x.made}`, `已建 ${x.made}`) : T("Made", "已建卡")];
    case "todo": return [T("Note it as my todo", "记成我的待办"), `${d.task}${T(": ", "：")}${d.text}`, T(`Noted on ${d.task}`, `已记到 ${d.task}`)];
    default: return [T(`Open ${d.task}`, `打开 ${d.task}`), "", T(`Opened ${d.task}`, `已打开 ${d.task}`)];
  }
}
function lookSources(x) {
  const seen = new Set();
  return list(x.facts).map((f) => {
    const name = f.url ? lookPR(f.url) || f.src : f.task || f.src;
    if (seen.has(name)) return "";
    seen.add(name);
    return f.url ? `<a class="lnk" href="${webHref(f.url)}" data-action="link" data-url="${esc(f.url)}" title="${esc(f.text)}">${esc(name)}</a>`
      : f.task ? `<button class="lnk" data-action="goto" data-task="${esc(f.task)}" title="${esc(f.text)}">${esc(name)}</button>` : `<span title="${esc(f.text)}">${esc(name)}</span>`;
  }).filter(Boolean).join(" · ");
}
function lookRow(x) {
  const [go, says, did] = lookDoes(x), id = esc(x.id), busy = lui.busy.has(x.id) || ui.handing.has("look|" + x.id);
  if (x.status !== "new") {
    const why = (LOOK_WHY().find(([k]) => k === x.reason) || [])[1];
    return `<div class="lk-row lk-done"><span class="lk-did">${x.status === "done" ? `✓ ${x.made ? `<button class="lnk" data-action="goto" data-task="${esc(x.made)}">${esc(did)}</button>` : esc(did)}` : T("Turned down", "不提了")}${T(": ", "：")}${esc(x.title)}${why && x.status === "refused" ? ` <span class="meta">${why}</span>` : ""}</span>
      ${x.status === "done" && ["wake", "open"].includes(x.do.kind) ? "" : `<button class="lnk" data-action="lk-undo" data-id="${id}" ${busy ? "disabled" : ""}>${T("Undo", "撤销")}</button>`}</div>`;
  }
  const act = lui.asking === x.id
    ? `<span class="meta">${T("Why not?", "为什么不用？")}</span>${LOOK_WHY().map(([k, name]) => `<button class="btn small" data-action="lk-no" data-id="${id}" data-k="${k}" ${busy ? "disabled" : ""}>${name}</button>`).join("")}<button class="lnk" data-action="lk-keep">${T("Back", "返回")}</button>`
    : `<button class="btn small primary" data-action="lk-go" data-id="${id}" ${busy ? "disabled" : ""}>${esc(go)}</button><button class="btn small" data-action="lk-ask" data-id="${id}" ${busy ? "disabled" : ""}>${T("No thanks", "不用")}</button>`;
  return `<div class="lk-row"><b class="lk-t">${esc(x.title)}</b><p class="lk-w">${esc(x.why)}</p>${says ? `<p class="lk-s">${esc(says)}</p>` : ""}
    <div class="lk-act">${act}<span class="lk-src">${T("From", "依据")} ${lookSources(x)}</span></div></div>`;
}
/** The box on Needs you; nothing at all when there is nothing to say. */
function renderLook() {
  const box = $("#look"), items = lookItems(), l = lookData(), last = l.last || {};
  box.hidden = !items.length;
  if (!items.length) return void (box.innerHTML = "");
  const passed = list(l.passed), wasOpen = Boolean(box.querySelector("details[open]"));
  box.innerHTML = `<div class="lk-h"><span class="name">${T("The secretary suggests", "秘书提议")}</span><span class="cnt">${lookOpen()}</span>
      ${last.at ? `<span class="hint">${T(`Looked ${jwhen(last.at)} at ${last.cards} tasks and ${last.prs} PRs, changed nothing`, `${jwhen(last.at)} 看过 ${last.cards} 张卡和 ${last.prs} 个 PR，只读`)}</span>` : ""}</div>
    ${items.map(lookRow).join("")}
    ${passed.length ? `<details ${wasOpen ? "open" : ""}><summary>${T(`${passed.length} seen and left out`, `看过但没提的 ${passed.length} 条`)}</summary>${passed.map((p) => `<p class="lk-w">${esc(p.text)}<br><span class="meta">${esc(p.why || LOOK_CUT()[p.cut] || "")}</span></p>`).join("")}</details>` : ""}`;
}

/** Its rows on the Helpers page: the switch and the trial, then what it was told. */
function lookSwitchRow(st) {
  const j = st.look;
  if (!j) return "";
  const l = lookData(), last = l.last || {}, tr = l.trial || {};
  const bits = [T("Weekdays at 08:30 and 14:00, three proposals at most, on Needs you; skipped once 80% of the week's quota is used", "工作日 08:30 和 14:00，最多 3 条，放在「等你」；本周额度用掉 80% 就不看了")];
  if (l.stopped) bits.push(`<span class="hp-now">${T("Stopped by itself: fewer than a third were taken. Switch it on again for a new trial", "采纳不到三分之一，已自动停下。重新打开会再试两周")}</span>`);
  else if (last.skipped === "quota") bits.push(`<span class="hp-now">${T("Skipped: over 80% of the week's quota is used", "跳过了：本周额度用掉了 80% 以上")}</span>`);
  if (last.failed) bits.push(`<span class="hp-now" title="${esc(last.failed)}">${T("The last look failed", "上次没看成")}${T(": ", "：")}${esc(String(last.failed).slice(0, 120))}</span>`);
  else if (last.at) bits.push(T(`Last looked ${jwhen(last.at)}`, `上次 ${jwhen(last.at)}`));
  if (tr.start) bits.push(T(`Trial since ${tr.start.slice(5, 10)}: ${tr.taken} of ${tr.of} taken`, `${tr.start.slice(5, 10)} 开始试用：${tr.of} 条里采纳了 ${tr.taken} 条`));
  const on = j.enabled && !l.stopped, name = T("Look the board over", "巡一遍");
  return hpRow(name, bits.join(" · "), `<span class="hp-ctl">${on ? `<button class="btn small" data-action="lk-now" ${j.running ? "disabled" : ""}>${j.running ? T("Looking…", "正在看…") : T("Look now", "现在看一次")}</button>` : ""}
    ${hpSwitch(name, on, `data-action="hp-sec" data-op="secretary-look" data-on="${on ? "" : "1"}"`)}</span>`);
}
function lookTold(st) {
  if (!st.look) return "";
  const l = lookData(), never = list(l.never), said = list(l.said);
  const row = (x, text, action, word) => `<div class="hp-row"><div class="hp-t">${esc(text)}</div><button class="lnk" data-action="${action}" data-id="${esc(x.id)}">${word}</button></div>`;
  return `${never.length ? hpHead(T("Not brought up again", "不再提的"), never.length) + never.map((x) => row(x, x.title, "lk-allow", T("Allow again", "恢复"))).join("") : ""}
    ${hpHead(T("Put it right", "纠正它"), said.length)}
    ${said.map((x) => row(x, x.text, "lk-unsay", T("Remove", "删掉"))).join("")}
    <div class="row nowrap"><input class="note" data-key="look-say" data-enter="look-say" maxlength="300" placeholder="${T("e.g. leave out machine clean-up", "比如：机器清理这类别提了")}" value="${esc(draft("look-say"))}">
      <button class="btn small" data-action="lk-say">${T("Tell it", "告诉它")}</button></div>`;
}

async function lookDo(id, args, ok, then) {
  if (lui.busy.has(id)) return;
  lui.busy.add(id);
  render();
  try {
    const r = await apiObj("look-do", args);
    if (then) then();
    if (r && r.left) toast(r.left, true); else if (ok) toast(ok);
    return r || {};
  } catch (e) { toast(String(e.message || e), true); }
  finally { lui.busy.delete(id); await refresh(true); }
}
// Said by the program, whatever the model wrote.
const LOOK_CARE = "This was suggested by the board's secretary: check it against the card first, and don't send, post, approve, merge or delete anything without asking me.";
async function lookGo(id) {
  const x = lookItems().find((y) => y.id === id);
  if (!x || x.status !== "new" || lui.busy.has(id)) return;
  const d = x.do, did = lookDoes(x)[2];
  if (d.kind === "wake") {
    const t = taskById(d.task);
    if (!t) return refresh(true);
    // Recorded once somebody has it: a click that reached no session leaves the proposal there.
    const got = await handOff(t, "look|" + id, `[HQ board] ${d.text}\n\n${LOOK_CARE}`,
      `This session works on HQ task ${t.id}: ${t.title}. Read the task card, then do this (I picked it on the board; if the card shows it is already dealt with, say so and stop): ${d.text}\n\n${LOOK_CARE}`, (place) => T(`Started a session in ${place}`, `已在 ${place} 开了 session`), true);
    return got && lookDo(id, { action: "take", id });
  }
  const r = await lookDo(id, { action: "take", id }, d.kind === "open" ? "" : did);
  if (r && d.kind === "open") openDrawer(d.task);        // (no session is meant; a closed task may have none)
}
function lookSay(text) {
  if (!text.trim() || lui.busy.has("say")) return;
  ui.drafts["look-say"] = text;       // kept until it is saved
  return lookDo("say", { action: "say", text: text.trim() }, T("It will keep to that", "记住了，下次照这个来"), () => { if (ui.drafts["look-say"] === text) delete ui.drafts["look-say"]; });
}
function lookAction(d) {
  switch (d.action) {
    case "lk-go": return lookGo(d.id);
    case "lk-ask": lui.asking = d.id; return render();
    case "lk-keep": lui.asking = ""; return render();
    case "lk-no": lui.asking = ""; return lookDo(d.id, { action: "refuse", id: d.id, reason: d.k }, T("It won't come up again for 30 days", d.k === "never" ? "以后不提这类了" : "30 天内不再提"));
    case "lk-undo": return lookDo(d.id, { action: "undo", id: d.id }, T("Undone", "已撤销"));
    case "lk-allow": return lookDo(d.id, { action: "allow", id: d.id }, T("It may come up again", "以后可以再提"));
    case "lk-unsay": return lookDo(d.id, { action: "unsay", id: d.id }, T("Removed", "已删掉"));
    case "lk-say": return lookSay(draft("look-say"));
    case "lk-now": return apiObj("secretary-look-now").then((s) => { ui.secretary = s; toast(T("Looking…", "正在看…")); render(); }, (e) => toast(String(e.message || e), true));
  }
}
