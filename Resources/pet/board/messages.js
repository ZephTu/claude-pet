// The board's messages: Zulip conversations, each to be handed to the task it is about (hq says which:
// `match`), whose session then takes it further; and drafts to send (Zulip messages, comments on Jira
// issues and Confluence pages, emails: a draft's `ch`). What waits for the user shows on the Messages page
// and in that task's window (mxIn). A draft a task's session wrote
// is edited and sent in that task's window (mxDock), and is one line on the Messages page; any other is
// edited on the page. A draft's boxes are in one of the two places, never both. Loaded after board.js and
// projects.js and uses their helpers (api, apiObj, esc, T, toast, render, refresh, tasks, openDrawer…).
//
// What it shows is hq's (`hq messages`, read by the pet from a file: op "messages"); every button is
// one op "message". Messages are what other people wrote: shown as text, with web links, and nothing
// else of the board's own Markdown (no local paths, no hq blocks) — see mxText.
//
// A click on Send starts a countdown that runs in the pet, not here: the page only shows it.
//
// What Send sends is what its card shows: the box's text and the name on the button, read from the
// page at the click. The data here may be newer than the page (a redraw waits for a held mouse
// button), so it is never what goes out.
//
// ui.drafts["mx:D-3"] holds typed text until a read of hq's file has it; ui.drafts["mxto:D-3"] a recipient;
// ui.drafts["mxn:dm:7"] what the user adds for Claude when handing a conversation over.
// An email's boxes are "mxto:" and "mxsub:". It isn't sent from here: mx-mail opens it in Gmail.
// Buttons carry data-action="mx-…"; board.js's click handler hands them to messagesAction().

const mx = { v: {}, older: new Set(), doneOpen: false, sentOpen: false, busy: new Map(), pics: new Map(),
  save: {}, saving: {}, savedNo: {}, asked: new Set(), going: new Set(), copied: new Map(), keep: "", skew: 0, looked: 0, wait: 0, fell: new Set(),
  cur: new Map(), folded: new Set(),      // in tasks' windows: task → { id, hand } of the draft open there; tasks whose drafts are folded
  pick: new Map(), picking: "", chip: new Map(), inOpen: new Map() };      // handing over, by conversation: the task picked ("": a new one), whose picker is open, what Claude is to do, open in a task's window
const mxAct = (what, args = {}) => apiObj("message", Object.assign({ do: what }, args));

// ---- reading
function takeMessages(text, readNo) {
  let v = {};
  try { v = JSON.parse(text || "{}") || {}; } catch (e) { return; }   // caught mid-write: the last one stands
  mx.v = v;
  // A send that ended since the last read: say how.
  const by = Object.fromEntries((v.drafts || []).map((d) => [d.id, d]));
  for (const id of [...mx.going]) {
    const sent = (v.sent || []).find((d) => d.id === id), d = by[id];
    if (d && (d.state === "queued" || d.state === "sending")) continue;
    mx.going.delete(id);
    if (sent) toast(sent.ch === "github" ? T(`On GitHub: ${mxVerdict(sent.verdict)}, ${sent.name}`, `已发到 GitHub：${mxVerdict(sent.verdict)}，${sent.name}`) : sent.ch ? T(`Commented on ${sent.name}`, `已评论到 ${sent.name}`) : T(`Sent to ${sent.name}`, `已发给 ${sent.name}`));
    else if (d && d.err) toast(mxErr(d.err, d.ch), true);
  }
  for (const d of v.drafts || []) if (d.state === "queued" || d.state === "sending") mx.going.add(d.id);
  // Handed over, and not sent when the board went away (restoreDrafts): waiting again.
  const rv = ({ key }) => /^rv:/.test(key), back = ui.handBack || [];
  ui.handBack = back.filter((x) => !rv(x));
  for (const { key } of back.filter(rv)) api("review-do", { action: "uncheck", key: key.slice(3) }).then(() => refresh(), (e) => toast(String(e.message || e), true));
  if (!v.convs) return;
  for (const { key, task } of ui.handBack.splice(0)) {
    const id = /^mx:/.test(key) ? key.slice(3) : "", c = id && v.convs.find((x) => x.key === id);
    if (c && c.hand && c.hand.task === task) mxAct("unhand", { id, task }).then(() => refresh(), (e) => toast(String(e.message || e), true));
  }
  // One that waited for a session which has ended since: what was picked and typed is back in its place.
  for (const c of v.convs) {
    const w = c.wait, k = w && w.off && `${c.key} ${w.at}`;
    if (k && !mx.fell.has(k)) { mx.fell.add(k); mxPutBack(c, w); }
  }
  // A session's comment names an issue or a page: have its title looked up, once, for the card to show.
  const unknown = !v.on ? [] : v.drafts.filter((d) => d.ch && d.ch !== "email" && d.ch !== "other" && !d.to && !d.err && !mx.asked.has(d.id + d.name));
  if (unknown.length) {
    unknown.forEach((d) => mx.asked.add(d.id + d.name));
    mxAct("lookup").then(() => refresh("timer"), () => { /* the next fetch tries again */ });
  }
  for (const k of Object.keys(ui.drafts)) {
    const m = /^mx(to|sub)?:(.+)$/.exec(k), id = m && m[2], d = id && by[id];
    if (!m || mx.busy.has(id)) continue;
    if (m[1] && !(d && d.ch === "email")) { if (!d || d.to) delete ui.drafts[k]; continue; }    // known now: the box is gone, and its name with it
    if (d) {
      const flat = (s) => (m[1] ? s.replace(/\s+/g, " ") : s).trim();
      if (flat(ui.drafts[k]) === flat((m[1] === "to" ? d.name : m[1] ? d.subject : d.body) || "") && !mx.save[id] && !mx.saving[id] && readNo > (mx.savedNo[id] || 0)) delete ui.drafts[k];
      continue;
    }
    // Sent from another board while something else was typed here (or typed after the click).
    const sent = (v.sent || []).find((x) => x.id === id), typed = ui.drafts[k];
    delete ui.drafts[k];
    if (sent && typed.trim() && !mxSameText(typed, sent.body)) mxKeepTyped(sent, typed);
  }
}
// `shown` is a sent text as hq shows it: on one line, cut at 200 characters.
function mxSameText(text, shown) {
  const t = text.replace(/\s+/g, " ").trim();
  return shown.endsWith("…") ? t.startsWith(shown.slice(0, -1)) : t === shown;
}
async function mxKeepTyped(sent, text) {
  try {
    if (!sent.key) throw new Error(text);
    const d = await mxAct("reply", { id: sent.key });
    await mxAct("edit", { id: d.id, text: d.body.trim() ? `${d.body}\n\n${text}` : text });
    toast(T(`Another text went out to ${sent.name}. What you typed here is kept as a new draft.`, `发给 ${sent.name} 的是另一份内容，你在这里输入的存成了新草稿`));
  } catch (e) { toast(T(`Not sent to ${sent.name}, only typed here: `, `没发给 ${sent.name}、只在这里输入过的内容：`) + text, true); }
  refresh();
}
// On, or not decided yet (a zuliprc is there): then the page offers it. Turned off: Settings has the switch.
function messagesTab() { return mx.v.on === true || (mx.v.on === false && (!mx.v.convs || mx.v.unused === true)); }
function messagesCount() { return mx.v.on ? (mx.v.convs || []).filter((c) => !c.hand && !mxWaits(c)).length + (mx.v.drafts || []).length : 0; }

// ---- drawing
const MX_SHOT = /\[([^\]\n]*)\]\((?:https?:\/\/[^/\s)]+)?\/?(user_uploads\/[^\s)]+)\)/g;
function mxInline(s) {
  const keep = [];
  const hold = (html) => `\u0000${keep.push(html) - 1}\u0000`;
  // A link's text may hold code already put aside; nothing in it is a link of its own.
  const label = (t) => esc(t).replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>").replace(/\u0000(\d+)\u0000/g, (_, i) => keep[Number(i)]);
  const a = (url, t) => hold(`<a href="${webHref(url)}" data-action="link" data-url="${esc(url)}">${label(t)}</a>`);
  s = String(s).replace(/\u0000/g, "");
  s = s.replace(/`([^`\n]+)`/g, (_, c) => hold(`<code>${esc(c)}</code>`));
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, t, u) => a(u, t));
  s = s.replace(URL_CHARS, (u) => {
    const trail = (u.match(/[.,;:!?)\]*]+$/) || [""])[0], url = trail ? u.slice(0, -trail.length) : u;
    const pr = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)$/.exec(url);
    return a(url, pr ? `${pr[1]}#${pr[2]}` : url) + trail;
  });
  s = s.replace(/@_?\*\*([^*|\n]+)(?:\|\d+)?\*\*/g, (_, n) => hold(`<b>@${esc(n)}</b>`));
  return esc(s).replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>").replace(/\u0000(\d+)\u0000/g, (_, i) => keep[Number(i)]);
}
// A message as Zulip would show the common cases: code and quote blocks, bold, links, mentions.
function mxText(m) {
  const site = mx.v.site || "";
  let pics = (m.images || []).length;
  const text = String(m.text || "").replace(MX_SHOT, (all, name, path) =>
    /\.(png|jpe?g|gif|webp)$/i.test(path) && pics-- > 0 ? "" : `[${name || path.split("/").pop()}](${site}/${path})`);
  const out = [];
  let code = null, plain = [];
  const flush = () => { const t = plain.join("\n").trim(); if (t) out.push(`<span class="mx-t">${mxInline(t)}</span>`); plain = []; };
  for (const line of text.split("\n")) {
    const f = /^\s*(`{3,}|~{3,})\s*(\S*)/.exec(line);
    if (code) {
      if (f && !f[2] && f[1].length >= code.fence.length) {
        const t = code.lines.join("\n");
        out.push(code.lang === "quote" ? `<blockquote>${mxInline(t.trim())}</blockquote>` : `<pre>${esc(t)}</pre>`);
        code = null;
      } else code.lines.push(line);
    } else if (f) { flush(); code = { fence: f[1], lang: f[2].toLowerCase(), lines: [] }; }
    else plain.push(line);
  }
  if (code) out.push(`<pre>${esc(code.lines.join("\n"))}</pre>`);
  flush();
  return out.join("") + (m.images || []).map((p) =>
    `<button class="mx-shot" data-action="link" data-path="${esc(p)}" data-mxpic="${esc(p)}" title="${T("Open the picture", "打开图片")}" aria-label="${T("Open the picture", "打开图片")}">${mxPic(p)}</button>`).join("");
}
const mxPic = (p) => { const u = mx.pics.get(p); return typeof u === "string" && u ? `<img src="${esc(u)}" alt="">` : `<span class="meta">${u === "" ? T("Picture", "图片") : "…"}</span>`; };
function mxLoadPics() {
  for (const el of document.querySelectorAll("#msgs [data-mxpic], #tw-foot [data-mxpic]")) {
    const p = el.dataset.mxpic;
    if (mx.pics.has(p)) continue;
    mx.pics.set(p, null);
    apiObj("read-asset", { path: p }).then((r) => r.url || "", () => "").then((u) => {
      mx.pics.set(p, u);
      document.querySelectorAll(`[data-mxpic="${CSS.escape(p)}"]`).forEach((x) => { x.innerHTML = mxPic(p); });
    });
  }
}
function mxWhen(ts) {
  const d = new Date(ts * 1000), now = new Date(), two = (n) => String(n).padStart(2, "0");
  const days = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 864e5);
  const hm = `${two(d.getHours())}:${two(d.getMinutes())}`;
  return days <= 0 ? hm : days === 1 ? T(`yesterday ${hm}`, `昨天 ${hm}`) : `${two(d.getMonth() + 1)}-${two(d.getDate())} ${hm}`;
}
function mxFetched() {
  if (mx.v.error) return `<span class="meta warn" title="${esc(mx.v.error)}">${T("Couldn't fetch Zulip: ", "没收到 Zulip 消息：")}${esc(clipText(mx.v.error, 90))}</span>`;
  if (!mx.v.last_scan) return `<span class="meta">${T("Fetching Zulip…", "正在收 Zulip…")}</span>`;
  const min = Math.max(0, Math.round((Date.now() - Date.parse(mx.v.last_scan)) / 60000));
  return `<span class="meta">${min < 1 ? T("Zulip fetched just now", "刚刚收过 Zulip") : min < 60 ? T(`Zulip fetched ${min} min ago`, `${min} 分钟前收过 Zulip`)
    : T(`Zulip fetched at ${mxWhen(Date.parse(mx.v.last_scan) / 1000)}`, `${mxWhen(Date.parse(mx.v.last_scan) / 1000)} 收过 Zulip`)}</span>`;
}
const clipText = (s, n) => { s = String(s || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n) + "…" : s; };

function mxMsg(m) {
  return `<div class="mx-m ${m.me ? "me" : ""}"><span class="w">${m.me ? T("You", "我") : esc(m.who)} ${mxWhen(m.ts)}${m.edited ? ` · <span title="${mxWhen(m.edited)}">${T("edited", "已编辑")}</span>` : ""}</span>${mxText(m)}</div>`;
}
// ---- handing a conversation to a task
const mxConvOf = (key) => (mx.v.convs || []).find((c) => c.key === key);
// A task picked, and a chip pressed, are for what the conversation said then: once it says more, or is
// about another PR, "approve and merge" must be pressed again. A chip is for one task, too.
const mxSaid = (c) => [mxSeen(c), c.pr ? c.pr.key : "", c.doc ? c.doc.url : ""].join(" ");
const mxPicked = (c) => { const p = mx.pick.get(c.key); return p && p.said === mxSaid(c) ? p : null; };
const mxChipOf = (c, t) => { const p = mx.chip.get(c.key); return p && p.said === mxSaid(c) && p.task === (t ? t.id : "") ? p.v : ""; };
// Handed over while the task's session was stopped on a prompt: the pet tells it once it goes on.
const mxWaits = (c) => (c.wait && !c.wait.off ? c.wait : null);
// The session that would take it is stopped on a prompt in its terminal, and no other can.
const mxStuck = (t) => (t && !doTarget(t) && doBlocked(t)) || null;
function mxPutBack(c, w) {
  const k = `mxn:${c.key}`;
  if (w.note && !draft(k).trim()) { ui.drafts[k] = w.note; saveDrafts(); }
  if (w.seen !== mxSeen(c) || w.off === "changed") return;       // it says something else now: to be picked again
  mx.pick.set(c.key, { task: w.task, said: mxSaid(c) });
  mx.chip.set(c.key, { v: w.do || "", task: w.task, said: mxSaid(c) });
}
function mxForget(key) { mx.pick.delete(key); mx.chip.delete(key); mx.picking = ""; }
// The task it would go to: the one picked, else the one hq matched. None: a new one.
function mxTaskFor(c) {
  const w = mxWaits(c), p = mxPicked(c), id = w ? w.task : p ? p.task : c.match && c.match.task;
  return (id && taskById(id)) || null;
}
// pr | newpr | doc | talk, for that task: the PR the message names is only looked at *again* in its own task.
function mxAbout(c, t) {
  if (t ? c.match && c.match.task === t.id : !c.match) return c.about;
  if (c.pr && (c.about === "newpr" || c.match.why === "ref")) return "newpr";
  return c.doc ? "doc" : "talk";
}
// What Claude is to do, on a PR ("web#40").
const mxAim = (v, pr) => ({ check: T(`Check the changes in #${pr.split("#")[1]}`, `复查 #${pr.split("#")[1]} 的新改动`), merge: T(`If ${pr} is good, approve and merge`, `${pr} 没问题就批准并合并`),
  review: T(`Review #${pr.split("#")[1]}`, `review #${pr.split("#")[1]}`), doc: T("Review this document", "review 这份文档"), do: T("Do what they ask", "按对方说的处理"), brief: T("Only tell me first", "先只告诉我情况") })[v] || "";
function mxChips(c, t) {
  const about = mxAbout(c, t), pr = c.pr ? c.pr.key.split("/").pop() : "", last = t && c.match && c.match.task === t.id && c.match.why === "last";
  return [...(about === "pr" ? ["check", "merge"] : about === "newpr" ? ["review"] : about === "doc" ? ["doc"] : []), ...(about === "talk" || last ? ["do"] : []), "brief"].map((v) => [v, mxAim(v, pr)]);
}
const MX_OFF = { ended: () => T("Not handed over: the session ended before it could take it.", "没交成：session 在接手之前就结束了。"),
  failed: () => T("Not handed over: it couldn't be sent to the session (its terminal may be closed, or can't be typed into).", "没交成：发不到那个 session（终端可能关了，或者没法往里输入）。"),
  closed: () => T("Not handed over: the task was closed meanwhile. Handing it over now opens the task again.", "没交成：等的时候任务关了。现在再交，会重新打开它。"),
  changed: () => T("Not handed over: they edited or deleted some of this after you handed it over. Look again first.", "没有交：你点了之后，对方改过或删过这里的消息。先看一眼再交。") };
const MX_HINT = {
  "": () => T("Nothing picked: Claude reads the messages, works out the next step, does it and writes the reply for you to look over.", "什么都不选：Claude 自己读消息，判断下一步，做完写好回复给你看。"),
  check: () => T("Looks only at what changed since the last review and tells you whether it is good.", "只看上次 review 之后的改动，告诉你有没有问题。"),
  merge: () => T("Your go-ahead to approve and merge this PR; with any doubt, Claude asks you first.", "等于你同意批准并合并这个 PR；有疑问时 Claude 会先问你。"),
  review: () => T("Reviews the PR and drafts the reply.", "把这个 PR 看一遍，写好回复给你看。"), doc: () => T("Reads the document and drafts the reply.", "把这份文档看一遍，写好回复给你看。"),
  do: () => T("Does what they ask in the messages; approving, merging and posting are asked first.", "照对方在消息里提的去做；批准、合并、对外发东西之前会先问你。"),
  brief: () => T("Changes nothing: tells you where things stand and what it suggests.", "只看不动手，把情况和建议告诉你。") };
const mxNewTitle = (c) => { const m = c.msgs.filter((x) => !x.me).pop(), about = mxAbout(c, null), who = c.name.split(" ")[0];
  return about === "newpr" ? `Review PR #${c.pr.n}` : about === "doc" ? `Review ${clipText((c.doc.title || T(`${who}'s document`, `${who} 的文档`)), 60)}`
    : `${who}${T(": ", "：")}${clipText(mxPlain(m ? m.text : ""), 40)}`; };
// A message on one line: a link is its text.
const mxPlain = (s) => String(s || "").replace(/\[([^\]\n]*)\]\([^)\s]*\)/g, "$1").replace(/@_?\*\*([^*|\n]+)(?:\|\d+)?\*\*/g, "@$1").replace(/https:\/\/github\.com\/[\w.-]+\/([\w.-]+)\/pull\/(\d+)\S*/g, "$1#$2");
function mxWhy(c, t) {
  const m = c.match;
  if (mxPicked(c) && mxPicked(c).task !== (m ? m.task : "")) return T("you picked it", "你选的");
  if (!t) return c.about === "newpr" ? T("no task has this PR yet", "还没有任务在看这个 PR") : c.about === "doc" ? T("no task has this document yet", "还没有任务在看这份文档") : T("no task fits: pick one, or make a new one", "没有对得上的任务，可以自己选，也可以新建");
  const was = isOpen(t) ? "" : T("; it is closed and will open again", "；它已经关闭，会重新打开");
  return (m.why === "last" ? T("you last dealt with them from this task", "你上次就是在这个任务里和对方来往的") : T(`${m.item || "this document"} is in its links`, `${m.item || "这份文档"} 在这个任务的链接里`)) + was;
}
// Which prompt a session is stopped on, and the way there.
function mxStuckAt(s) {
  const p = (ui.dots || {})[s.sessionId] || {}, what = p.promptAsk ? "" : p.approveText || s.waitingOn || "";
  return `<div class="mx-stuck"><i></i><div>${p.promptAsk ? (p.askKind === "plan" ? T("Claude is stopped in its terminal: a plan waits for your approval", "Claude 停在终端，计划写好了等你批准") : T("Claude is stopped in its terminal: it asked you a question", "Claude 停在终端，有问题等你回答"))
    : what ? `${T("Claude is stopped in its terminal, waiting for your OK:", "Claude 停在终端，等你批准：")}<code title="${esc(clipText(what, 600))}">${esc(clipText(what, 300))}</code>` : T("Claude is stopped in its terminal, waiting for you", "Claude 停在终端，等你处理")}</div>
    <button class="btn small" data-action="jump" data-session="${esc(s.sessionId)}">↗ ${REMOTE ? T("See it", "去看看") : T("Go to the terminal", "去终端处理")}</button></div>`;
}
// One that waits for that prompt to be answered.
function mxWaiting(c) {
  const w = mxWaits(c), t = taskById(w.task), s = mxStuck(t), more = c.msgs.filter((m) => !m.me && m.id > w.seen).length, k = esc(c.key);
  const pr = /([^/]+)\/pull\/(\d+)/.exec(w.url || ""), said = [w.do ? esc(mxAim(w.do, pr ? `${pr[1]}#${pr[2]}` : "")) : "", w.note ? esc(clipText(w.note, 200)) : ""].filter(Boolean).join(T("; ", "；"));
  return `<div class="mx-stand"><i></i><span><b>${s ? T("Noted.", "已记下，") : T("About to go to Claude.", "马上交给 Claude。")}</b>${s ? T(` ${esc(w.task)} gets it by itself once its terminal is dealt with`, `终端那边处理完就自动交给 ${esc(w.task)}`) : T(" It waits while you type in a terminal", "你在终端里打字时会稍等一下")}
      ${said ? `<small>${T("What you want: ", "你的要求：")}${said}</small>` : ""}${more ? `<small>${T(`${more} newer message${more > 1 ? "s are" : " is"} not part of it: take it back and hand it over again to include ${more > 1 ? "them" : "it"}`, `之后又来的 ${more} 条不会一起交；想带上就撤回再交`)}</small>` : ""}</span>
    <button class="btn small ghost" data-action="mx-unhand" data-of="${esc(w.id || "")}" data-id="${k}" data-task="${esc(w.task)}">${T("Take back", "撤回")}</button></div>${s ? mxStuckAt(s) : ""}`;
}
// What to do with a conversation: which task (`inTask`: this one), what for, and the button. The button
// carries what it was drawn for: a newer message, or another match, must not slip in under the click.
function mxDo(c, inTask) {
  if (mxWaits(c)) return mxWaiting(c);
  const stuck = mxStuck(inTask || mxTaskFor(c));
  const t = inTask || mxTaskFor(c), k = esc(c.key), busy = mx.busy.get(c.key), chips = mxChips(c, t), about = mxAbout(c, t);
  const set = mxChipOf(c, t), on = chips.some(([v]) => v === set) ? set : "", picking = !inTask && mx.picking === c.key;
  const url = on === "doc" || (!on && about === "doc") ? c.doc && c.doc.url : about === "talk" ? "" : c.pr && c.pr.url;
  const own = (mx.v.drafts || []).find((x) => x.key === c.key && !mxTaskOf(x));
  const open = picking ? tasks().filter((x) => isOpen(x) && x.id !== secId()).sort((a, b) => Number(focusIds().includes(b.id)) - Number(focusIds().includes(a.id))) : [];
  if (picking && t && !isOpen(t)) open.unshift(t);
  return `${inTask ? "" : `<div class="mx-to"><button data-action="mx-pick" data-id="${k}" aria-expanded="${picking}">${t ? `<b>${esc(t.id)}</b> ${esc(t.title)}` : `<b>${T("New task", "新任务")}</b> ${esc(mxNewTitle(c))}`} ▾</button><span>${esc(mxWhy(c, t))}</span></div>
    ${picking ? `<div class="mx-tasks">${open.map((x) => `<button data-action="mx-task" data-id="${k}" data-task="${esc(x.id)}"><b>${esc(x.id)}</b> ${esc(x.title)}</button>`).join("")}<button data-action="mx-task" data-id="${k}" data-task="">＋ ${T("New task: ", "新任务：")}${esc(mxNewTitle(c))}</button></div>` : ""}`}
    <p class="mx-hint">${T("What Claude is to do (optional)", "想让 Claude 做什么（可以不选）")}</p>
    <div class="mx-chips">${chips.map(([v, l]) => `<button data-action="mx-chip" data-id="${k}" data-task="${esc(t ? t.id : "")}" data-said="${esc(mxSaid(c))}" data-v="${v}" aria-pressed="${on === v}">${l}</button>`).join("")}<span class="rest">
      <button data-action="${own ? "mx-show" : "mx-reply"}" data-id="${own ? esc(own.id) : k}">${own ? T("See the draft", "看草稿") : T("Only reply", "只回复")}</button>
      <button data-action="link" data-url="${esc(c.url)}">${T("Open in Zulip", "在 Zulip 打开")}</button>
      <button data-action="mx-done" data-id="${k}" title="${T("Folds it here; Zulip's unread marks stay as they are", "只在这里收起来，不改 Zulip 的已读状态")}">${T("Nothing to do", "不用处理")}</button></span></div>
    <p class="mx-hint">${MX_HINT[on]()}</p>
    ${c.wait && c.wait.off ? `<div class="mx-warn">${MX_OFF[c.wait.off] ? MX_OFF[c.wait.off]() : ""}</div>` : ""}${stuck ? mxStuckAt(stuck) : ""}
    <div class="mx-go"><textarea class="grow" rows="1" data-key="mxn:${k}" aria-label="${T("Add for Claude", "补充给 Claude 的话")}" placeholder="${T("Add a line for Claude (optional)", "补充一句给 Claude（可以不写）")}">${esc(draft(`mxn:${c.key}`))}</textarea>
      <button class="btn small primary" data-action="mx-hand" data-id="${k}" data-task="${esc(t ? t.id : "")}" data-about="${about}" data-do="${on}" data-url="${esc(url || "")}" data-seen="${mxSeen(c)}" ${busy ? "disabled" : ""}>${busy ? T("Handing over…", "正在交给 Claude…") : stuck ? T("Hand over once it's free", "处理完就交给 Claude") : t ? T("Claude, carry on", "让 Claude 继续") : T("New task, Claude starts", "建任务，让 Claude 开始")}</button></div>`;
}
const mxSeen = (c) => Math.max(0, ...c.msgs.filter((m) => !m.me).map((m) => m.id));
const mxUntold = (n) => T(`${n} other new message${n > 1 ? "s were" : " was"} not given to it`, `另有 ${n} 条新消息没带给它`);
// Where one that was handed over stands, from its task: [class, words, the draft it wrote].
function mxStands(c) {
  const h = c.hand, t = taskById(h.task), at = Date.parse(h.at), live = liveFor(h.task);
  const d = (mx.v.drafts || []).find((x) => x.key === c.key && x.task === h.task && Date.parse(x.at) >= at);
  if (d) return ["draft", mxGoing(d) ? T("Sending…", "正在发出…") : T("the reply is written: look it over and send", "回复写好了，等你发出"), d];
  if (!t) return ["idle", T("not on the board", "不在看板上")];
  const a = openAsks(t).filter((x) => Date.parse(x.ts) >= at).pop();
  if (a) return ["ask", T("waits for you: ", "等你决定：") + clipText(askQ(a), 90)];
  if (live.some(onPrompt)) return ["ask", T("waits for you in its terminal", "在终端里等你确认")];
  if (live.some((s) => s.state === "busy") || Date.now() - at < 90000) return ["working", T("Claude is on it", "Claude 正在处理")];
  return ["idle", live.length ? T("Claude has answered: see what it says", "Claude 说完了，看看结果") : T("its session has ended: see what it says", "session 已结束，看看结果")];
}
async function mxHand(d) {
  const key = d.id, c = mxConvOf(key), nk = `mxn:${key}`, note = draft(nk).trim();
  if (!c || mx.busy.has(key)) return;
  return mxBusy(key, "hand", async () => {
    // What was typed since the click stays in the box.
    const clear = () => { if (draft(nk).trim() === note) { delete ui.drafts[nk]; saveDrafts(); } };
    // It got to nobody: waiting again as it was, for that task.
    const back = async (task) => {
      if (note && !draft(nk).trim()) { ui.drafts[nk] = note; saveDrafts(); }
      mx.pick.set(key, { task, said: mxSaid(c) });
      mx.chip.set(key, { v: d.do, task, said: mxSaid(c) });
      await mxAct("unhand", { id: key, task });
    };
    // A PR nobody looks at yet: a task by the rules of the duty that watches its repository, and a session of its own.
    if (!d.task && d.about === "newpr") {
      const words = [d.do === "brief" ? T("Only tell me where things stand first; change nothing.", "先只告诉我情况，什么都不要改。") : "", note].filter(Boolean).join(" ");
      const r = await startSession("message", { do: "review", id: key, url: d.url, note: words });
      if (r.cancelled) return;
      if (r.existing) {
        mx.pick.set(key, { task: r.task, said: mxSaid(c) });
        return toast(T(`${r.task} has this PR already. Click again to give it the message.`, `${r.task} 已经在看这个 PR 了，再点一次就交给它`));
      }
      if (r.error) {
        await back(r.task);
        return toast(T(`${r.task} is made, but no session started: ${r.error}`, `${r.task} 建好了，但 session 没启动：${r.error}`), true);
      }
      clear(); mxForget(key);
      return toast(T(`${r.task}: a session started, with what they asked`, `新建了 ${r.task}，session 已经带着对方的请求开始了`) + (r.left ? T(". ", "。") + mxUntold(r.left) : ""));
    }
    // Its session is stopped on a prompt: the pet hands it over once that is answered.
    const stuck = d.task && mxStuck(taskById(d.task));
    if (stuck) {
      await mxAct("hand", { id: key, seen: d.seen, aim: d.do, url: d.url, note, task: d.task, wait: true, session: stuck.sessionId });
      clear(); mxForget(key);
      return toast(T(`Noted: ${d.task} gets it once its terminal is dealt with`, `已记下，终端那边处理完就交给 ${d.task}`));
    }
    const r = await mxAct("hand", { id: key, seen: d.seen, aim: d.do, url: d.url, note, ...(d.task ? { task: d.task } : { title: mxNewTitle(c) }) });
    clear(); mxForget(key);
    await refresh();      // a task just made, or opened again
    const got = await handOff(taskById(r.task), `mx:${key}`, r.text, r.prompt, (place) => T(`${r.task}: a session started with it (${place})`, `${r.task} 新开了一个 session（${place}）来处理`), true);
    if (got) { if (got.session && !got.started && !got.resumed) openTaskAt(r.task, got.session); return; }
    await back(r.task);
  });
}
function mxConv(c) {
  const old = c.msgs.filter((m) => m.id <= c.cut), now = c.msgs.filter((m) => m.id > c.cut), k = esc(c.key), [cls, words, d] = c.hand ? mxStands(c) : [];
  return `<article class="mx" id="mxc-${esc(hashText(c.key))}"><div class="mx-top">${c.new && !c.hand ? `<i class="mx-new" title="${T("New", "新消息")}"></i>` : ""}<span class="mx-av" aria-hidden="true">${esc(c.kind === "channel" ? "#" : [...c.name][0] || "?")}</span><b title="${esc(c.name)}">${esc(c.name)}</b><span class="t">${mxWhen(c.ts)}</span></div>
    ${old.length ? (mx.older.has(c.key) ? old.map(mxMsg).join("") : `<button class="btn small ghost mx-older" data-action="mx-older" data-id="${k}">${T(`${old.length} earlier`, `前面 ${old.length} 条`)}</button>`) : ""}${now.map(mxMsg).join("")}
    ${c.hand ? `<button class="mx-stat ${cls}" ${d ? `data-action="mx-show" data-id="${esc(d.id)}"` : `data-action="mx-open" data-task="${esc(c.hand.task)}"`}><i></i><span><b>${esc(c.hand.task)}</b> ${esc(words)}</span><span class="r">${T("Open →", "打开 →")}</span></button>
    <div class="mx-chips">${c.hand.left ? `<span class="mx-untold">${mxUntold(c.hand.left)}</span>` : ""}<span class="rest"><button data-action="mx-unhand" data-id="${k}" data-task="${esc(c.hand.task)}" ${mx.busy.has(c.key) ? "disabled" : ""} title="${T("Back to waiting, to hand it over again or to another task", "放回「等你处理」，可以重新交，或者换个任务")}">${T("Hand over again", "重新交")}</button>
      <button data-action="link" data-url="${esc(c.url)}">${T("Open in Zulip", "在 Zulip 打开")}</button><button data-action="mx-done" data-id="${k}" title="${T("Folds it here; the task goes on", "只在这里收起来，任务照常进行")}">${T("No reply needed", "不用回")}</button></span></div>` : mxWaits(c) ? `<div class="mx-to"><button data-action="mx-open" data-task="${esc(c.wait.task)}"><b>${esc(c.wait.task)}</b> ${esc((taskById(c.wait.task) || {}).title || "")}</button></div>${mxDo(c)}` : mxDo(c)}</article>`;
}
// In a task's window, over the questions and drafts: what came in about it and nobody has taken up yet.
// The first is open when nothing else waits there (`busy`), the others are a line each.
const mxFor = (t) => (mx.v.on && t.id !== secId() ? (mx.v.convs || []).filter((c) => !c.hand && (mxTaskFor(c) || {}).id === t.id) : []);
function mxIn(t, busy) {
  return mxFor(t).map((c, i) => {
    const open = mx.inOpen.get(c.key) ?? (!i && !busy), last = c.msgs.filter((m) => !m.me).pop();
    return `<div class="tw-in"><button class="tw-fold" data-action="mx-infold" data-id="${esc(c.key)}" data-open="${open ? "1" : ""}" aria-expanded="${open}"><span class="tw">${open ? "▾" : "▸"}</span>${T("New on Zulip", "Zulip 新消息")} · ${esc(c.name)} ${mxWhen(c.ts)}${open ? "" : `<span class="x">${esc(clipText(mxPlain(last && last.text), 90))}</span>`}</button>
      ${open ? c.msgs.filter((m) => m.id > c.cut).map(mxMsg).join("") + mxDo(c, t) : ""}</div>`;
  }).join("");
}
// Whether what comes in about this task goes to its session without a click.
function mxAuto(t) {
  if (!mx.v.on || !isOpen(t) || t.id === secId()) return "";
  return `<label class="mx-auto"><input type="checkbox" data-action="mx-auto" data-task="${esc(t.id)}" ${list(mx.v.auto).includes(t.id) ? "checked" : ""}><span>${T("Give new messages to Claude by itself", "新消息自动交给 Claude")}<small>${T("Zulip messages about this task go to its running session without a click; uses more tokens. Approving, merging and sending still wait for you.",
    "对得上这个任务的 Zulip 消息，session 开着时不用点就开始处理，会多用 token。批准、合并、发消息仍然等你。")}</small></span></label>`;
}
const MX_CH = { jira: "Jira", confluence: "Confluence", email: "Email", github: "GitHub" };
const mxCh = (d) => esc(d.ch === "other" ? d.via : MX_CH[d.ch] || "Zulip");      // other: a channel HQ can't send to
const mxSentIt = (id, primary) => `<button class="btn small ${primary ? "primary" : ""}" data-action="mx-mailed" data-id="${id}" title="${T("You sent it yourself, somewhere else: it is put away as sent, and the session is told", "你已经在别处自己发出去了：记为已发出，session 也会知道")}">${T("Already sent", "我已发过")}</button>`;
const mxCopy = (id, primary) => `<button class="btn small ${primary ? "primary" : "ghost"}" data-action="mx-copy" data-id="${id}">${T("Copy the text", "复制正文")}</button>`;
// "Bob Li <bob@example.com>, Chen": the addresses, and the names that have none. Rather a name too many
// among those than one left out without a word.
function mxAddresses(s) {
  const to = [], lost = [];
  const plain = String(s || "").replace(/\[([^\]]*)\]\(([^)]*)\)/g, "$1 <$2>").replace(/mailto:/gi, "").replace(/[*`]/g, "").replace(/["“][^"“”]*["”]\s*(?=<)/g, "");
  for (const part of plain.split(/[,;，；、\n]+|\s+(?:and|&)\s+|\s*[和与|/]\s*/i)) {
    const found = part.match(/[A-Za-z0-9.!#$%&'+=?^_{}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g);
    if (found) to.push(...found.filter((a, i) => ![...to, ...found.slice(0, i)].some((b) => b.toLowerCase() === a.toLowerCase())));
    else if (/[^\s<>()（）"“”.]/.test(part)) lost.push(part.trim());
  }
  return { to, lost };
}
// Gmail's window for a new message, filled in. It refuses a link of more than about 8,000 characters
// (a Chinese one counts as nine): then the text is left out, to be pasted. No url: too long even so.
const MX_MAIL_MAX = 7500;
function mxMailLink(to, more, subject, body) {
  const all = (s) => mxAddresses(s).to.join(",");
  const ask = { authuser: mx.v.email, view: "cm", fs: "1", to: all(to), cc: all(more.cc), bcc: all(more.bcc), su: subject, body };
  const link = (skip) => "https://mail.google.com/mail/?" + Object.entries(ask).filter(([k, v]) => v && k !== skip).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join("&");
  const long = link().length > MX_MAIL_MAX, url = link(long ? "body" : "");
  return { url: url.length > MX_MAIL_MAX ? "" : url, long };
}
const mxNoAddress = (...who) => {
  const lost = who.flatMap((s) => mxAddresses(s).lost).join(T(", ", "、"));
  return lost ? T(`No address for ${lost}: pick them in Gmail`, `${lost} 没有邮箱地址，到 Gmail 里再选`) : "";
};
function mxMail(d, head, from) {
  const id = esc(d.id), box = (k, v) => ui.drafts[`${k}:${d.id}`] ?? (v || "");
  const text = box("mx", d.body), to = box("mxto", d.name), subject = box("mxsub", d.subject), lost = mxNoAddress(to, d.cc, d.bcc);
  const long = mxMailLink(to, d, subject, text).long;
  return `<article class="mx" id="mxd-${id}">${head}
    <input data-key="mxto:${id}" aria-label="${T("To", "收件人")}" placeholder="${T("Email addresses", "收件人邮箱")}" value="${esc(to)}">
    ${d.cc ? `<div class="mx-where">${T("Cc", "抄送")} ${esc(d.cc)}</div>` : ""}${d.bcc ? `<div class="mx-where">${T("Bcc", "密送")} ${esc(d.bcc)}</div>` : ""}<div class="mx-where mx-lost" data-cc="${esc(d.cc || "")}" data-bcc="${esc(d.bcc || "")}">${esc(lost)}</div>
    <input data-key="mxsub:${id}" aria-label="${T("Subject", "主题")}" placeholder="${T("Subject", "主题")}" value="${esc(subject)}">
    <textarea class="grow" data-key="mx:${id}" rows="2" aria-label="${T("Email to", "发给")} ${esc(d.name)}" placeholder="${T("Write the email…", "写邮件…")}">${esc(text)}</textarea>
    ${long ? `<div class="mx-where">${mx.copied.get(d.id) === text ? T("The text is too long for the link. It is copied: paste it in Gmail.", "正文太长，放不进链接。已经复制好，在 Gmail 里粘贴。") : T("The text is too long for the link: opening Gmail copies it, for you to paste there.", "正文太长，放不进链接：打开 Gmail 时会替你复制好，在那里粘贴。")}</div>` : ""}
    ${d.opened ? `<div class="mx-where">${T(`Opened in Gmail ${mxWhen(Date.parse(d.opened) / 1000)}. `, `${mxWhen(Date.parse(d.opened) / 1000)} 在 Gmail 里打开过。`)}${T("Once you have sent it, press Already sent.", "发出去以后点「我已发过」收起。")}</div>` : ""}
    <div class="mx-row"><button class="btn small ${d.opened ? "" : "primary"}" data-action="mx-mail" data-id="${id}" ${text.trim() && !mx.busy.has(d.id) ? "" : "disabled"}>${d.opened ? T("Open again", "再打开一次") : T("Open in Gmail", "在 Gmail 里打开")}</button>
      ${mxSentIt(id, d.opened)}
      <button class="btn small ghost" data-action="mx-copy" data-id="${id}" title="${T("To paste into a reply in Gmail", "回复已有邮件时，粘贴到那封邮件里")}">${T("Copy the text", "复制正文")}</button><span class="src">${from}</span></div></article>`;
}
function mxErr(e, ch) {
  const on = MX_CH[ch] || "Zulip";
  const t = clipText(e.text, 200);
  return e.kind === "who" && ch ? T(`Where does this go? ${t}`, `不确定评论到哪里：${t.replace(/^not an issue key on (\S+): /, "这不是 $1 上的 Jira 单号：").replace(/^not a page link on (\S+): /, "这不是 $1 上的页面链接：").replace(/^(\S+) isn't there, or you can't see it$/, "$1 不存在，或者你没有权限看").replace(/^(\S+) is in a service desk project.*$/, "$1 在客服项目里，评论客户能看到，请直接在 Jira 里写")}`)
    : e.kind === "who" ? T(`Who is this for? On Zulip: ${t}`, `不确定发给谁：${t.replace(/^nobody called (.+)$/, "Zulip 上没有叫 $1 的人").replace(/^(.+) could be (.+)$/, "$1 可能是 $2")}`)
    : e.kind === "unsure" ? T(`It may have gone out: the connection broke before ${on} answered (${t}). Look in ${on} before sending it again.`, `可能已经发出去了：${on} 还没回应，连接就断了（${t}）。先去 ${on} 看一眼再决定要不要重发。`)
      : e.kind === "stopped" ? TM("Not sent: the countdown was interrupted (Claude Pet quit, or the Mac slept). The text is still here.", "没发出去：倒数被打断了（Claude Pet 退出，或 Mac 睡眠）。内容还在。")
        : e.kind === "network" ? T(`Not sent: can't reach ${on} (${t}). The text is still here.`, `没发出去：连不上 ${on}（${t}）。内容还在，可以再发一次。`)
          : T(`Not sent: ${on} refused it (${t}). The text is still here.`, `没发出去：${on} 拒绝了（${t}）。内容还在。`);
}
// ---- in a task's window: its drafts above the message box, one open at a time
// The task whose window holds the draft: not the secretary's (a chat of its own), nor one the board lacks.
function mxTaskOf(d) {
  const t = d && d.task && d.task !== secId() ? taskById(d.task) : null;
  return t || null;
}
// (A review for GitHub has nothing to do with the page: it shows with that off, too.)
const mxOfTask = (t) => (t.id !== secId() ? (mx.v.drafts || []).filter((d) => d.task === t.id && (mx.v.on || d.ch === "github")) : []);
const mxGoing = (d) => d.state === "queued" || d.state === "sending";
const mxText0 = (key) => ui.drafts[key] ?? ((mx.v.drafts || []).find((d) => `mx:${d.id}` === key) || {}).body ?? "";
const mxCount = (ds) => { const n = ds.length; return ds.every((d) => d.ch === "github") ? T(`${n} review${n === 1 ? "" : "s"} to post on GitHub`, `${n} 条 review 等你发到 GitHub`) : T(`${n} message${n === 1 ? "" : "s"} to send`, `${n} 条消息等你发出`); };
// `busy`: there are questions to answer under it, so none opens by itself. Which one is open is kept until
// it is gone, picked by `hand` or not: a new draft must not take the place of the one being read, nor the
// next one open its Send under a click on this one's.
function mxDock(t, busy) {
  const ds = mxOfTask(t);
  if (!ds.length) return "";
  const fold = mx.folded.has(t.id), late = (cur) => ds.some((d) => d.late && !mxGoing(d) && (fold || d.id !== cur)), next = ds.find((d) => !mxGoing(d));
  let c = mx.cur.get(t.id);
  if (!c || !ds.some((d) => d.id === c.id)) {
    c = busy || fold || !next ? null : { id: next.id, hand: false };
    if (c) mx.cur.set(t.id, c); else mx.cur.delete(t.id);
  }
  const cur = c && (c.hand || !busy) ? c.id : "";
  // One on its way out shows even when folded: it can still be taken back.
  return `<div class="tw-out ${!fold && busy && cur ? "pick" : ""}"><div class="tw-ah"><button class="tw-fold" data-action="mx-outfold" data-id="${esc(t.id)}" aria-expanded="${!fold}"><span class="tw">${fold ? "▸" : "▾"}</span>${mxCount(ds)}${late(cur) ? `<span class="late">${T("written before their newest messages: look at those first", "写在对方的新消息之前，先别急着发")}</span>` : ""}</button></div>
    ${ds.map((d) => (mxGoing(d) || (!fold && d.id === cur) ? mxDraft(d, true) : fold ? "" : mxLine(d, T("Edit and send", "改和发送")))).join("")}</div>`;
}
function mxOnCard(t) {
  const ds = mxOfTask(t), cs = mxFor(t).filter((c) => !mxWaits(c)), m = cs.length && cs[0].msgs.filter((x) => !x.me).pop();
  return (m ? `<button class="mx-kc in" data-action="mx-open" data-task="${esc(t.id)}">Zulip · ${esc(cs[0].name.split(" ")[0])}${T(": ", "：")}${esc(clipText(mxPlain(m.text), 60))}${cs.length > 1 ? T(` (+${cs.length - 1})`, `（还有 ${cs.length - 1} 条）`) : ""}</button>` : "") + (ds.length ? `<button class="mx-kc" data-action="mx-open" data-task="${esc(t.id)}">✉ ${mxCount(ds)}</button>` : "");
}
// A draft as one line; a click opens it where it is edited.
function mxLine(d, go) {
  const text = ui.drafts[`mx:${d.id}`] ?? d.body;
  return `<button class="mx-line" data-action="mx-show" data-id="${esc(d.id)}"><span class="mx-ch">${mxCh(d)}</span><b>${esc(d.name)}</b>${d.err || d.late || d.fixed || d.gone
    ? `<span class="warn" title="${esc(d.err ? mxErr(d.err, d.ch) : T("Something changed since it was written", "写完草稿后有变化"))}">!</span>` : ""}<span class="x">${esc(clipText(d.subject ? `${d.subject} · ${text}` : text, 200))}</span><span class="go"${mxGoing(d)
    ? ` data-mxleft="${d.state === "queued" ? d.send_at : 0}">${mxLeft(d.state === "queued" ? d.send_at : 0)}` : `>${go}`}</span></button>`;
}
// The draft a ```draft block in a conversation became: found by where it goes and the words the session
// wrote. None for a block of before the page was on, an older version, or one long gone.
const MX_VIA = { zulip: "", jira: "jira", confluence: "confluence", email: "email", "e-mail": "email", mail: "email", gmail: "email", "邮件": "email", github: "github" };      // messages.py, MSG_VIA
const mxFlat = (s) => String(s || "").replace(/[ \t\n\r\f\v\u00a0\u3000]+/g, " ").replace(/^ | $/g, "");      // messages.py, text_hash
const mxName = (s) => mxFlat(String(s || "").replace(/\*\*|@/g, "")).toLowerCase();      // messages.py, msg_norm
function mxBlockDraft(via, to, subject, body) {
  const key = mxFlat(via).toLowerCase(), ch = Object.hasOwn(MX_VIA, key) ? MX_VIA[key] : "other", v = mx.v;
  if (!(v.on || ch === "github") || !key || !to || !body.trim()) return null;
  const was = hashText(mxFlat(body));
  const fits = [...(v.drafts || []), ...(v.sent || []), ...(v.dropped || [])].filter((d) => d.was === was && (d.ch !== "other" ? (d.ch || "") === ch : d.via.slice(0, 30).toLowerCase() === mxFlat(via).slice(0, 30).toLowerCase())
    && mxName(d.asked ?? d.name) === mxName(to) && (ch !== "email" || mxName(d.first_subject ?? d.subject) === mxName(subject)));
  return fits.find((d) => d.task === ui.drawer) || fits[0] || null;
}
function mxBlockState(via, to, subject, body) {
  const d = mxBlockDraft(via, to, subject, body);
  if (!d) return "";
  if (d.state === "dropped" && d.again) return `<span class="df-st">${T("You had sent the version before this one", "上一版你已经发出了，这版没放进待发")}</span><button class="df-st" data-action="mx-again" data-id="${esc(d.id)}">${T("Send this one too", "这版也要发")}</button>`;
  if (d.state === "dropped") return `<span class="df-st">${T("Discarded", "已丢掉")}</span>`;
  if (d.state === "sent") return `<span class="df-st ok">✓ ${mxWhen(Date.parse(d.ended) / 1000)} ${d.hand ? T("sent by you", "你自己发的") : d.changed ? T("sent (you edited it)", "已发出（你改过）") : T("sent", "已发出")}</span>`;
  if (mxGoing(d)) return `<span class="df-st">${T("Sending…", "正在发出…")}</span>`;
  return `<button class="df-st" data-action="mx-show" data-id="${esc(d.id)}">${d.task === ui.drawer && !ui.modal ? T("Not sent: edit and send below ↓", "待发，在下面改和发送 ↓") : T("Not sent: edit and send →", "待发，去改和发送 →")}</button>`;
}
// A conversation isn't drawn again when a draft in it goes out: what its blocks say changes in place.
function mxPaintBlocks() {
  for (const el of document.querySelectorAll(".draftv .df-slot")) {
    const copy = el.parentElement.querySelector('[data-action="copy-draft"]'), html = mxBlockState(el.dataset.via, el.dataset.to, el.dataset.subject, copy ? copy.dataset.text : "");
    if (el.drawn !== html) { el.drawn = html; el.innerHTML = html; }
  }
}
// A review of a pull request: how it goes out is the button that is clicked, the session's own word first.
const mxVerdict = (v) => ({ REQUEST_CHANGES: "Request changes", COMMENT: T("comment only", "只发评论"), APPROVE: T("Approve", "批准") }[v] || "");
// The conversation the review was written in, unless it is the one on show above it.
const mxHow = (d) => (!d.session || !d.task || ui.drawer === d.task && ui.conv && ui.conv.sid === d.session ? ""
  : ` · <button class="linkish" data-action="mx-how" data-task="${esc(d.task)}" data-session="${esc(d.session)}">${T("See how it was reviewed", "看 review 过程")}</button>`);
function mxReview(d, from) {
  const id = esc(d.id), key = `mx:${d.id}`, text = ui.drafts[key] ?? d.body, said = d.suggested || "COMMENT", off = !text.trim() || mx.busy.has(d.id);
  const go = { REQUEST_CHANGES: T("Request changes", "提 Request changes"), COMMENT: T("Comment only", "只发评论"), APPROVE: T("Approve", "批准") };
  const row = typeof reviews === "function" ? list((reviews() || {}).prs).find((r) => r.key.toLowerCase() === d.name.toLowerCase()) : null, n = row && row.behind, gone = row && row.gone;
  const link = d.to && d.to.url, outcome = { REQUEST_CHANGES: T("change it first", "先改再合"), COMMENT: T("comments, nothing that must change", "有意见，没有必须改的"), APPROVE: T("good to merge", "可以合") }[said];
  const btn = (v) => `<button class="btn small ${v === said ? "primary" : ""}" data-action="mx-send" data-verdict="${v}" data-id="${id}" data-name="${esc(d.name)}" data-ch="github" ${off ? "disabled" : ""}>${go[v]}${v === said ? T(" (recommended)", "（推荐）") : ""}</button>`;
  return `<article class="mx" id="mxd-${id}"><div class="mx-top"><span class="mx-ch">GitHub</span><b>${T("Outcome", "结论")}${T(": ", "：")}${outcome}</b></div>
    <div class="mx-where"><a href="${webHref(link)}" data-action="link" data-url="${esc(link)}">${esc(d.name)}</a>${d.commit ? ` · ${T("looked at commit", "看的是 commit")} <code>${esc(d.commit.slice(0, 9))}</code>` : ""}${mxHow(d)}</div>
    ${gone ? `<div class="mx-warn">${T("The author has rewritten the PR since: the commit this is about is no longer in it. Have it looked at again before you approve", "写完之后作者重写了提交（force push），这段说的那个 commit 已经不在 PR 里了。要批准，先让它再看一遍")}</div>` : n ? `<div class="mx-warn">${T(`The author has pushed ${n} commit${n === 1 ? "" : "s"} since: this is about the older code`, `写完之后作者又推了 ${n} 个 commit，这段说的是之前的代码`)}</div>` : ""}${d.err ? `<div class="mx-warn bad">${esc(mxErr(d.err, d.ch))}</div>` : ""}
    <textarea class="grow" data-key="${esc(key)}" rows="4" aria-label="${T("The review for", "要发的 review：")} ${esc(d.name)}" placeholder="${T("What goes to GitHub…", "要发到 GitHub 的内容…")}">${esc(text)}</textarea>
    <div class="mx-row">${[...new Set([said, "COMMENT", ...(said === "COMMENT" ? ["REQUEST_CHANGES"] : [])])].map(btn).join("")}<button class="btn small" data-action="mx-drop" data-id="${id}">${T("Don't post", "先不发")}</button><span class="src">${from || T("posted as it stands here", "发的就是这段文字")}</span></div></article>`;
}
// `inTask`: in its task's window, where whose it is needs no saying.
function mxDraft(d, inTask) {
  const id = esc(d.id), going = d.state === "queued" || d.state === "sending";
  const head = `<div class="mx-top"><span class="mx-ch">${mxCh(d)}</span><b title="${esc(d.name)}">${esc(d.name)}</b>${going ? "" : `<button class="btn small ghost end" data-action="mx-drop" data-id="${id}">${T("Discard", "丢掉")}</button>`}</div>${d.to && d.to.url ? `<div class="mx-where">${d.ch === "github" ? "" : `${T("Comment", "评论")} · `}<a href="${webHref(d.to.url)}" data-action="link" data-url="${esc(d.to.url)}">${esc(d.to.title || d.to.url)}</a></div>` : ""}`;
  if (going) {
    return `<article class="mx" id="mxd-${id}">${head}<div class="mx-body">${esc(d.body)}</div><div class="mx-row">${d.state === "queued"
      ? `<button class="btn small primary" data-action="mx-undo" data-id="${id}">${T("Take back", "撤回")}</button>` : ""}${d.ch === "github" ? `<b>${mxVerdict(d.verdict)}</b>` : ""}<span class="mx-st run" data-mxleft="${d.state === "queued" ? d.send_at : 0}">${mxLeft(d.state === "queued" ? d.send_at : 0)}</span></div></article>`;
  }
  const key = `mx:${d.id}`, text = ui.drafts[key] ?? d.body, toKey = `mxto:${d.id}`, to = d.to ? d.name : ui.drafts[toKey] ?? d.name;
  const from = d.by === "me" ? T("written by you", "你写的") : d.by === "claude" ? T("drafted by Claude", "Claude 起草") : d.by === "hq" ? T("a reminder, from the review queue", "催一句，来自 review 队列")
    : inTask ? "" : `<button class="linkish" data-action="goto" data-task="${esc(d.task || "")}">${T(`from ${esc(d.task || "")}'s session`, `${esc(d.task || "")} 的 session`)}</button>`;
  if (d.ch === "email") return mxMail(d, head, from);
  if (d.ch === "github") return mxReview(d, from);
  const other = d.ch === "other";
  return `<article class="mx" id="mxd-${id}">${head}
    ${d.late ? `<div class="mx-warn">${d.late.n > 1 ? T(`${d.late.n} more messages came in after this was written, the last: “${esc(d.late.text)}”`, `写完草稿后，对方又发了 ${d.late.n} 条，最后一条：“${esc(d.late.text)}”`)
      : T(`Another message came in after this was written: “${esc(d.late.text)}”`, `写完草稿后，对方又发了一条：“${esc(d.late.text)}”`)}</div>` : ""}${d.fixed ? `<div class="mx-warn">${d.fixed.n > 1 ? T(`${d.fixed.n} messages were edited after this was written; the last now says: “${esc(d.fixed.text)}”`, `写完草稿后，对方改过前面的 ${d.fixed.n} 条消息，最后一条现在是：“${esc(d.fixed.text)}”`)
      : T(`A message was edited after this was written; it now says: “${esc(d.fixed.text)}”`, `写完草稿后，对方改过前面的消息，现在是：“${esc(d.fixed.text)}”`)}</div>` : ""}${d.gone ? `<div class="mx-warn">${d.gone > 1 ? T(`${d.gone} of the messages this answers were deleted on Zulip`, `这条草稿回复的消息，对方在 Zulip 上删掉了 ${d.gone} 条`) : T("A message this answers was deleted on Zulip", "这条草稿回复的消息，对方在 Zulip 上删掉了")}</div>` : ""}${d.err ? `<div class="mx-warn bad">${esc(mxErr(d.err, d.ch))}</div>` : ""}
    ${other ? `<div class="mx-where">${T(`HQ can't send to ${esc(d.via)}: copy it, send it there, then press Already sent.`, `HQ 没法直接发到 ${esc(d.via)}：复制过去自己发，发完点「我已发过」。`)}</div>` : d.to ? "" : `<input data-key="${esc(toKey)}" aria-label="${d.ch ? T("Comment on", "评论到") : T("To", "收件人")}" placeholder="${d.ch === "jira" ? T("Issue key or link", "Jira 单号或链接") : d.ch ? T("Page link", "页面链接") : T("Full name on Zulip", "Zulip 上的全名")}" value="${esc(to)}">`}
    <textarea class="grow" data-key="${esc(key)}" rows="2" aria-label="${d.ch && !other ? T("Comment on", "评论到") : T("Message to", "发给")} ${esc(d.name)}" placeholder="${d.ch && !other ? T("Write a comment…", "写评论…") : T("Write a reply…", "写回复…")}">${esc(text)}</textarea>
    <div class="mx-row">${other ? "" : `<button class="btn small primary" data-action="mx-send" data-id="${id}" data-name="${esc(to)}" data-ch="${esc(d.ch || "")}" ${text.trim() && to.trim() && !mx.busy.has(d.id) ? "" : "disabled"}>${mxSendTo(to, d.ch)}</button>`}${other ? mxCopy(id, true) + mxSentIt(id) : mxSentIt(id) + mxCopy(id)}<span class="src">${from}</span></div></article>`;
}
// (A link typed into the box, or a page's long title, isn't a button's width.)
const mxSendTo = (name, ch) => `${ch ? T("Comment on", "评论到") : T("Send to", "发给")} ${esc(ch ? clipText(name.trim(), 40) || "…" : name.trim() || "…")}`;
// Seconds on the clock of the computer that sends: a phone's may be off (see mx-send).
const mxNow = () => Date.now() / 1000 + mx.skew;
function mxLeft(at) {
  const s = Math.ceil(at - mxNow());
  return at && s > 0 ? T(`goes out in ${s} s`, `${s} 秒后发出`) : T("Sending…", "正在发出…");
}
// The countdown on the card; once it is over there is nothing to take back, and the page looks for the
// result itself, in case the pet's own word that something changed doesn't reach it.
setInterval(() => {
  let over = false;
  for (const el of document.querySelectorAll("[data-mxleft]")) {
    const at = Number(el.dataset.mxleft), t = mxLeft(at);
    if (el.textContent !== t) el.textContent = t;
    if (at - mxNow() > 0) continue;
    over = true;
    const undo = el.parentElement.querySelector('[data-action="mx-undo"]');
    if (undo) undo.remove();
  }
  // Less and less often: a send nobody finishes becomes a draft again, but not at once.
  if (!over) mx.wait = 0;
  else if (Date.now() - mx.looked > mx.wait) {
    mx.wait = Math.min(15000, mx.wait * 2 || 1500);
    if (mx.looked) refresh("timer");
    mx.looked = Date.now();
  }
}, 250);

function renderMessages(shown) {
  const box = $("#msgs");
  mxPaintBlocks();
  if (!shown) { if (box.firstChild) box.innerHTML = ""; return; }
  const v = mx.v;
  if (!v.on) {
    box.innerHTML = `<div class="vhead"><h1>${T("Messages", "消息")}</h1></div><div class="mx-empty mx-start">
      <p>${T("Your Zulip direct messages here, read every few minutes without using any tokens. Each is matched to the task it is about: one click has Claude carry on there and draft the reply. Nothing goes out until you press Send.",
        "把 Zulip 私聊收到这里，每几分钟收一次，不用 token。每条消息会对上相关的任务，点一下，Claude 就在那个任务里接着往下做，再把回复写好。你点「发给」之前，什么都不会发出去。")}</p>
      <button class="btn primary" data-action="mx-on" ${mx.busy.has("on") ? "disabled" : ""}>${T("Turn on", "打开")}</button></div>`;
    return;
  }
  const f = ui.filter.trim().toLowerCase(), hit = (...xs) => !f || xs.some((x) => String(x || "").toLowerCase().includes(f));
  const convs = v.convs.filter((c) => hit(c.name, ...c.msgs.map((m) => m.text))), typing = document.activeElement && document.activeElement.closest('#msgs .mx[id^="mxd-"]');
  // A filter never hides the draft being written, or one to a conversation it shows.
  const drafts = v.drafts.filter((d) => hit(d.name, d.body, d.ch, d.subject, d.to && d.to.title) || d.id === mx.keep || (typing && typing.id === `mxd-${d.id}`) || convs.some((c) => c.key === d.key));
  const day = new Date().toDateString(), sent = v.sent.filter((d) => new Date(d.ended).toDateString() === day && hit(d.name, d.body, d.subject));
  const done = v.handled.filter((c) => hit(c.name, c.text));
  const fold = (what, open, label) => `<button class="btn small ghost mx-fold" data-action="mx-fold" data-m="${what}" aria-expanded="${open}">${open ? "▾" : "▸"} ${label}</button>`;
  // A reply you write yourself sits under its conversation; one a task wrote for a conversation it was
  // given is that conversation's line. The rest have a section of their own.
  const under = (c) => drafts.filter((d) => d.key === c.key && !mxTaskOf(d));
  const said = new Set(convs.flatMap((c) => [...under(c), ...(c.hand ? [mxStands(c)[2]] : [])]).filter(Boolean).map((d) => d.id)), rest = drafts.filter((d) => !said.has(d.id));
  const [ofTasks, own] = [rest.filter(mxTaskOf), rest.filter((d) => !mxTaskOf(d))];
  const sec = (h, cs) => (cs.length ? `<h2 class="mx-h">${h} <span>${cs.length}</span></h2>${cs.map((c) => mxConv(c) + under(c).map((d) => mxDraft(d)).join("")).join("")}` : "");
  const page = `<div class="vhead"><h1>${T("Messages", "消息")}</h1>${mxFetched()}<button class="btn small ghost" data-action="mx-fetch" ${mx.busy.has("fetch") ? "disabled" : ""}>${mx.busy.has("fetch") ? T("Fetching…", "正在收…") : T("Fetch now", "现在收")}</button></div>
    <div class="mx-page">
      ${sec(T("For you to deal with", "等你处理"), convs.filter((c) => !c.hand && !mxWaits(c)))}${sec(T("Under way in tasks", "在任务里进行"), convs.filter((c) => c.hand || mxWaits(c)))}
      ${convs.length ? "" : `<div class="mx-empty">${f ? T("Nothing matches the filter.", "没有匹配的对话。") : T("All dealt with. New direct messages show up here.", "都处理完了。有新私聊会出现在这里。")}</div>`}
      ${rest.length ? `<h2 class="mx-h">${T("To send", "待发")} <span>${rest.length}</span></h2>${ofTasks.map((d) => mxLine(d, `${esc(d.task)} →`)).join("")}${own.map((d) => mxDraft(d)).join("")}` : ""}
      ${sent.length ? fold("sentOpen", mx.sentOpen, T(`Sent today ${sent.length}`, `今天发出的 ${sent.length}`)) + (mx.sentOpen ? sent.map((d) => `<div class="mx-sent"><span>${d.ch && !(d.link || d.to && d.to.url) ? `${mxCh(d)} · ${esc(d.name)}` : d.ch ? `${mxCh(d)} · <a href="${webHref(d.link || d.to.url)}" data-action="link" data-url="${esc(d.link || d.to.url)}">${esc(d.name)}</a>` : esc(d.name)}</span><span>${esc(d.subject || d.body)}</span></div>`).join("") : "") : ""}
      ${done.length ? fold("doneOpen", mx.doneOpen, T(`Dealt with ${done.length}`, `处理过的 ${done.length}`)) + (mx.doneOpen ? done.map((c) => `<div class="mx-sent"><span>${esc(c.name)}</span><span>${c.me ? T("You: ", "我：") : ""}${esc(c.text)}</span><button class="btn small ghost" data-action="mx-back" data-id="${esc(c.key)}">${T("Put back", "放回去")}</button></div>`).join("") : "") : ""}</div>`;
  if (!mxKeepBox(box, page)) box.innerHTML = page;
  mxLoadPics();
}
// Redraws everything but the box the cursor is in: a new box would forget what ⌘Z can take back, and every
// pause in typing saves, which redraws. Also for the boxes under a task's conversation (board.js,
// drawTaskFoot). False: the cursor is in none, or its box isn't in the new page.
function mxKeepBox(box, page) {
  const t = document.activeElement;
  if (!t || !["TEXTAREA", "INPUT"].includes(t.tagName) || !t.dataset.key || !box.contains(t)) return false;
  const doc = document.createElement("template");
  doc.innerHTML = page;
  const t2 = doc.content.querySelector(`[data-key="${CSS.escape(t.dataset.key)}"]`);
  const above = (x, top) => { const tags = []; for (; x && x !== top; x = x.parentNode) tags.push(x.tagName); return tags.join(); };
  if (!t2 || above(t, box) !== above(t2, doc.content)) return false;
  const around = (keep, like) => {
    const all = [...like.parentNode.childNodes], at = all.indexOf(like);
    for (const n of [...keep.parentNode.childNodes]) if (n !== keep) n.remove();
    keep.before(...all.slice(0, at));
    keep.after(...all.slice(at + 1));
  };
  // From the box outwards: at each level its parents stay, with the new one's attributes, and all else is new.
  for (let a = t, b = t2; a !== box; a = a.parentNode, b = b.parentNode) {
    for (const x of b.attributes) if (a.getAttribute(x.name) !== x.value) a.setAttribute(x.name, x.value);
    for (const x of [...a.attributes]) if (x.name !== "style" && !b.hasAttribute(x.name)) a.removeAttribute(x.name);
    around(a, b);
  }
  // What was typed is in the new page as well (ui.drafts). Another text there is a newer version of one
  // nobody typed in, or a box that was emptied by sending. (HTML drops a text's first line break.)
  if (t.value.replace(/^\n/, "") !== t2.value.replace(/^\n/, "")) t.value = t2.value;
  const card = t.closest(".mx");
  if (card) mxCheckSend(card);
  return true;
}
// The Send button says what the boxes beside it do.
function mxCheckSend(card) {
  const sends = card.querySelectorAll('[data-action="mx-send"]'), send = sends[0], to = card.querySelector("input"), mail = card.querySelector('[data-action="mx-mail"]');
  if (mail) {
    const lost = card.querySelector(".mx-lost");
    lost.textContent = mxNoAddress(to.value, lost.dataset.cc, lost.dataset.bcc);
    mail.disabled = mx.busy.has(mail.dataset.id) || !card.querySelector("textarea").value.trim();
  }
  if (!send) return;
  if (to) { send.dataset.name = to.value; send.innerHTML = mxSendTo(to.value, send.dataset.ch); }
  for (const b of sends) b.disabled = mx.busy.has(b.dataset.id) || !card.querySelector("textarea").value.trim() || !b.dataset.name.trim();
}

// ---- doing
function mxFocus(id) {
  const d = (mx.v.drafts || []).find((x) => x.id === id), t = mxTaskOf(d);
  if (d && ui.modal) closePeek();
  if (t) {
    mx.cur.set(t.id, { id, hand: true }); mx.folded.delete(t.id);
    if (ui.drawer !== t.id) revealTask(t.id); else { ui.twView = "conv"; render(); }
  } else {
    mx.keep = id;
    if (d && ui.mode !== "messages") { ui.mode = "messages"; savePref("hq-mode", "messages"); }
    if (d) ui.drawer = null;
    render();
  }
  const card = document.getElementById(`mxd-${id}`), box = card && card.querySelector("textarea");
  if (!card) return;
  card.scrollIntoView({ block: "nearest" });
  if (box) { box.focus({ preventScroll: true }); box.setSelectionRange(box.value.length, box.value.length); }
  // A card taller than its room: the end of its text and its buttons.
  const row = card.querySelector(".mx-row");
  if (row) row.scrollIntoView({ block: "nearest" });
}
// Typed text goes to hq a moment after the last key, so it is there on the other boards (and no
// session's newer version replaces it). It stays in ui.drafts until a read shows hq has it.
function mxSave(id) {
  clearTimeout(mx.save[id]);
  delete mx.save[id];
  const d = (mx.v.drafts || []).find((x) => x.id === id), typed = { text: ui.drafts[`mx:${id}`] };
  if (d && d.ch === "email") { typed.to = ui.drafts[`mxto:${id}`]; typed.subject = ui.drafts[`mxsub:${id}`]; }
  for (const k of Object.keys(typed)) if (typed[k] === undefined) delete typed[k];
  if (!Object.keys(typed).length || !d || d.state !== "draft") return mx.saving[id] || Promise.resolve();
  const p = Promise.resolve(mx.saving[id]).then(() => mxAct("edit", { id, ...typed })).catch(() => { /* kept here; Send carries it */ }).then(() => {
    mx.savedNo[id] = ui.readNo;
    if (mx.saving[id] === p) delete mx.saving[id];
  });
  return (mx.saving[id] = p);
}
document.addEventListener("input", (ev) => {
  const m = /^mx(to|sub)?:(.+)$/.exec((ev.target.dataset && ev.target.dataset.key) || "");
  if (!m) return;
  mxCheckSend(ev.target.closest(".mx"));
  if (m[1] && !ev.target.closest(".mx").querySelector('[data-action="mx-mail"]')) return;       // a name is looked up at the click
  clearTimeout(mx.save[m[2]]);
  mx.save[m[2]] = setTimeout(() => mxSave(m[2]), 1200);
});
// The draft you are in stays the open one, whatever a session writes meanwhile.
document.addEventListener("focusin", (ev) => {
  const card = ev.target.closest && ev.target.closest(".tw-out .mx");
  if (card && ui.drawer) mx.cur.set(ui.drawer, { id: card.id.slice(4), hand: true });
});
async function mxBusy(key, what, fn) {
  if (mx.busy.has(key)) return;
  mx.busy.set(key, what); render();
  try { return await fn(); }
  catch (e) { toast(String(e.message || e), true); }
  finally { mx.busy.delete(key); await refresh(); }
}
async function mxDone(what, args, msg, undo) {
  let ok = true;
  try { await mxAct(what, args); if (msg) toast(msg, false, undo); }
  catch (e) { ok = false; toast(String(e.message || e), true); }
  await refresh();
  return ok;
}
function messagesSwitch(on) {
  return mxBusy("on", "on", async () => {
    await mxAct(on ? "on" : "off");
    if (on) { ui.mode = "messages"; savePref("hq-mode", "messages"); }
  });
}
const messagesAuto = (task, on) => mxDone(on ? "auto" : "manual", { id: task });
function messagesSetting(row) {
  if (mx.v.on === undefined) return "";
  return row(T("Messages page", "「消息」页"), T("Your Zulip direct messages on the board, read every few minutes, and a place to send replies from. Uses the account in ~/.zuliprc", "把 Zulip 私聊收到看板上，每几分钟收一次，回复也从这里确认后发出。用 ~/.zuliprc 里的账号"),
    `<input type="checkbox" data-action="mx-pref" ${mx.v.on ? "checked" : ""}>`);
}
async function messagesAction(d, el) {
  const id = d.id;
  switch (d.action) {
    case "mx-on": return messagesSwitch(true);
    case "mx-pick": mx.picking = mx.picking === id ? "" : id; return render();
    case "mx-task": { const c = mxConvOf(id); mxForget(id); if (c) mx.pick.set(id, { task: d.task, said: mxSaid(c) }); return render(); }
    case "mx-chip": el.getAttribute("aria-pressed") === "true" ? mx.chip.delete(id) : mx.chip.set(id, { v: d.v, task: d.task, said: d.said }); return render();
    case "mx-infold": mx.inOpen.set(id, !d.open); return render();
    case "mx-hand": return mxHand({ ...d });
    case "mx-unhand": {
      const w = d.of ? mxWaits(mxConvOf(id) || {}) : null;
      let r = {}, ok = true;
      try { r = await mxAct("unhand", { id, task: d.task, of: d.of }) || {}; } catch (e) { ok = false; toast(String(e.message || e), true); }
      if (r.late) toast(T(`Too late to take back: ${d.task} has it already. To stop it, tell Claude there.`, `来不及撤回，已经交给 ${d.task} 了。要停下来，去那里告诉 Claude`), true);
      await refresh();
      if (r.late || r.gone) return;     // gone: taken back or answered elsewhere, as the page shows now
      const c = mxConvOf(id);      // as it is now: what it names is known again
      if (ok && c) { mxForget(id); mx.pick.set(id, { task: d.task, said: mxSaid(c) }); if (w) mxPutBack(c, w); render(); }
      return;
    }
    case "mx-fold": mx[d.m] = !mx[d.m]; return render();
    case "mx-older": mx.older.add(id); return render();
    case "mx-show": return mxFocus(id);
    case "mx-open": mx.folded.delete(d.task); return revealTask(d.task);
    case "mx-outfold": if (!mx.folded.delete(id)) mx.folded.add(id); return render();
    case "mx-fetch": return mxBusy("fetch", "fetch", async () => {
      const r = await mxAct("fetch");
      toast(r.busy ? T("Already fetching: a moment", "正在收，稍等一下") : r.new ? T(`${r.new} conversation${r.new > 1 ? "s" : ""} with something new`, `${r.new} 个对话有新消息`) : T("Nothing new", "没有新消息"));
    });
    case "mx-reply": {
      try { const r = await mxAct("reply", { id }); await refresh(); mxFocus(r.id); }
      catch (e) { toast(String(e.message || e), true); }
      return;
    }
    case "mx-done": {
      const k = `mxn:${id}`, note = draft(k);
      const c = (mx.v.convs || []).find((x) => x.key === id);
      const ok = await mxDone("done", { id }, T(`${c ? c.name : id}: put away`, `${c ? c.name : id} 的对话收起来了`), () => { if (note) { ui.drafts[k] = note; saveDrafts(); } return mxDone("back", { id }); });
      if (ok) { mxForget(id); if (draft(k) === note) { delete ui.drafts[k]; saveDrafts(); } }
      return;
    }
    case "mx-back": return mxDone("back", { id });
    case "mx-how": return openTaskAt(d.task, d.session);
    case "mx-drop":
      await mxSave(id);     // Undo brings back what was typed too
      return mxDone("drop", { id }, ((mx.v.drafts || []).find((d) => d.id === id) || {}).ch === "github" ? T("Not posted; the card says so", "没有发，卡片上记了一笔") : T("Draft discarded", "草稿丢掉了"), () => mxDone("restore", { id }));
    case "mx-send": {
      const card = el.closest(".mx"), box = card.querySelector("textarea"), who = card.querySelector("input"), key = `mx:${id}`;
      const text = box.value, shown = el.dataset.name;      // as on screen, not as in mx.v
      if (!text.trim() || !shown.trim() || mx.busy.has(id)) return;
      ui.drafts[key] = text;
      clearTimeout(mx.save[id]);
      delete mx.save[id];
      return mxBusy(id, "send", async () => {
        await mx.saving[id];      // one under way must not land after this text
        const r = await mxAct("queue", Object.assign({ id, text, shown }, who ? { to: shown } : {}, el.dataset.verdict ? { verdict: el.dataset.verdict } : {}));
        mx.savedNo[id] = ui.readNo;     // its text stays in ui.drafts until a later read has it
        if (r.to) delete ui.drafts[`mxto:${id}`];
        saveDrafts();
        if (r.state === "queued") {
          const off = r.send_at - 8 - Date.now() / 1000;
          mx.skew = Math.abs(off) > 2 ? off : 0;
        } else toast(r.err ? mxErr(r.err, r.ch) : r.ch ? T(`This is ${r.name}${r.ch === "jira" ? `: “${r.to.title}”` : ""}. If that's right, press Comment again.`, `${r.ch === "jira" ? `${r.name} 是「${r.to.title}」` : `页面是「${r.name}」`}。没错的话，再点一次评论`)
          : T(`This goes to ${r.name}. If that's right, press Send again.`, `收件人是 ${r.name}。没错的话，再点一次发给`), true);
      });
    }
    case "mx-copy": return copyText(el.closest(".mx").querySelector("textarea").value, T("Copied", "已复制"));
    case "mx-mailed":
      await mxSave(id);
      return mxDone("mailed", { id }, T("Put away as sent; the session will know", "记为已发出，session 会知道"), () => mxDone("restore", { id }));
    case "mx-again":
      if (await mxDone("restore", { id })) mxFocus(id);
      return;
    case "mx-mail": {
      const card = el.closest(".mx"), [to, subject] = [...card.querySelectorAll("input")].map((x) => x.value), text = card.querySelector("textarea").value;
      if (!text.trim() || mx.busy.has(id)) return;
      const { url, long } = mxMailLink(to, card.querySelector(".mx-lost").dataset, subject, text);      // as on screen, as in mx-send
      if (!url) return toast(T("Too many recipients, or too long a subject, for Gmail's link", "收件人太多或主题太长，Gmail 的链接放不下"), true);
      // Both before any await: a phone's browser allows them only in the tap itself.
      const done = [long && api("copy", { text }), api("openURL", { url })];
      ui.drafts[`mx:${id}`] = text;
      clearTimeout(mx.save[id]);
      delete mx.save[id];
      return mxBusy(id, "mail", async () => {
        await Promise.all(done);
        if (long) mx.copied.set(id, text);
        await mx.saving[id];
        await mxAct("opened", { id, text, to, subject });
        mx.savedNo[id] = ui.readNo;
        if (long) toast(T("The text is too long for the link: it is copied, paste it in Gmail", "正文太长，放不进链接，已经复制好，在 Gmail 里粘贴"));
      });
    }
    case "mx-undo": {
      try {
        const r = await mxAct("unqueue", { id });
        if (r.state === "draft") mx.going.delete(id);
        else toast(T("Too late: it has gone out", "来不及了，已经发出去了"), true);
        await refresh();
        if (r.state === "draft") mxFocus(id);
      } catch (e) { toast(String(e.message || e), true); await refresh(); }
      return;
    }
  }
}
