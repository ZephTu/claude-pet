// The board's messages: Zulip conversations waiting for a reply, and drafts to send (Zulip messages,
// comments on Jira issues and Confluence pages, emails: a draft's `ch`). A draft a task's session wrote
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
// ui.drafts["mx:D-3"] holds typed text until a read of hq's file has it; ui.drafts["mxto:D-3"] a recipient.
// An email's boxes are "mxto:" and "mxsub:". It isn't sent from here: mx-mail opens it in Gmail.
// Buttons carry data-action="mx-…"; board.js's click handler hands them to messagesAction().

const mx = { v: {}, side: "in", older: new Set(), doneOpen: false, sentOpen: false, busy: new Map(), pics: new Map(),
  save: {}, saving: {}, savedNo: {}, asked: new Set(), going: new Set(), copied: new Map(), keep: "", skew: 0, looked: 0, wait: 0,
  cur: new Map(), folded: new Set() };      // in tasks' windows: task → { id, hand } of the draft open there; tasks whose drafts are folded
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
    if (sent) toast(sent.ch ? T(`Commented on ${sent.name}`, `已评论到 ${sent.name}`) : T(`Sent to ${sent.name}`, `已发给 ${sent.name}`));
    else if (d && d.err) toast(mxErr(d.err, d.ch), true);
  }
  for (const d of v.drafts || []) if (d.state === "queued" || d.state === "sending") mx.going.add(d.id);
  if (!v.convs) return;
  // A session's comment names an issue or a page: have its title looked up, once, for the card to show.
  const unknown = !v.on ? [] : v.drafts.filter((d) => d.ch && d.ch !== "email" && !d.to && !d.err && !mx.asked.has(d.id + d.name));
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
function messagesTab() { return mx.v.on === true || (mx.v.on === false && !mx.v.convs); }
function messagesCount() { return mx.v.on ? (mx.v.convs || []).filter((c) => c.new).length + (mx.v.drafts || []).length : 0; }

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
  for (const el of document.querySelectorAll("#msgs [data-mxpic]")) {
    const p = el.dataset.mxpic;
    if (mx.pics.has(p)) continue;
    mx.pics.set(p, null);
    apiObj("read-asset", { path: p }).then((r) => r.url || "", () => "").then((u) => {
      mx.pics.set(p, u);
      document.querySelectorAll(`#msgs [data-mxpic="${CSS.escape(p)}"]`).forEach((x) => { x.innerHTML = mxPic(p); });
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
function mxConv(c) {
  const old = c.msgs.filter((m) => m.id <= c.cut), now = c.msgs.filter((m) => m.id > c.cut);
  const d = (mx.v.drafts || []).find((x) => x.key === c.key), busy = mx.busy.get(c.key), k = esc(c.key);
  const reviews = (c.prs || []).map((p) => {
    const t = p.task && taskById(p.task);
    if (busy === p.key) return `<span class="mx-st run">${T(`Starting the review of #${p.n}…`, `正在开始 review #${p.n}…`)}</span>`;
    if (t && isOpen(t)) {
      const ready = (mx.v.drafts || []).find((x) => x.key === c.key && x.task === p.task);
      return `<button class="mx-st ${ready ? "" : "run"}" ${ready ? `data-action="mx-show" data-id="${esc(ready.id)}"` : `data-action="goto" data-task="${esc(p.task)}"`} title="${T("Open the task", "打开这个任务")}">${ready
        ? T(`${p.task} reviewed #${p.n}; see its reply`, `${p.task} review 完了 #${p.n}，看它写的回复`) : T(`${p.task} is reviewing #${p.n}`, `${p.task} 在 review #${p.n}`)}</button>`;
    }
    return `<button class="btn small primary" data-action="mx-review" data-id="${k}" data-url="${esc(p.url)}" data-pr="${esc(p.key)}" ${busy ? "disabled" : ""}
      title="${T("Makes a task and starts a session on it, with this conversation", "新建任务并开一个 session，带上这段对话")}">${T(`Review #${p.n}`, `开始 review #${p.n}`)}</button>`;
  }).join("");
  const write = busy === "ai" ? `<span class="mx-st run">${T("Claude is drafting…", "Claude 在起草…")}</span>`
    : d ? `<button class="btn small" data-action="mx-show" data-id="${esc(d.id)}">${T("See the draft", "看草稿")}</button>`
      : `<button class="btn small" data-action="mx-reply" data-id="${k}">${T("Reply", "回复")}</button>
         <button class="btn small" data-action="mx-ai" data-id="${k}" title="${T("One model call: this uses tokens", "调一次模型，会用 token")}">${T("Let Claude draft", "让 Claude 起草")}</button>`;
  return `<article class="mx" id="mxc-${esc(hashText(c.key))}"><div class="mx-top">${c.new ? `<i class="mx-new" title="${T("New", "新消息")}"></i>` : ""}<span class="mx-av" aria-hidden="true">${esc(c.kind === "channel" ? "#" : [...c.name][0] || "?")}</span><b title="${esc(c.name)}">${esc(c.name)}</b><span class="t">${mxWhen(c.ts)}</span></div>
    ${old.length ? (mx.older.has(c.key) ? old.map(mxMsg).join("") : `<button class="btn small ghost mx-older" data-action="mx-older" data-id="${k}">${T(`${old.length} earlier`, `前面 ${old.length} 条`)}</button>`) : ""}${now.map(mxMsg).join("")}
    <div class="mx-act">${reviews}${write}<span class="end"></span>
      <button class="btn small ghost" data-action="link" data-url="${esc(c.url)}">${T("Open in Zulip", "在 Zulip 打开")}</button>
      <button class="btn small ghost" data-action="mx-done" data-id="${k}" title="${T("Folds it here; Zulip's unread marks stay as they are", "只在这里收起来，不改 Zulip 的已读状态")}">${T("No reply needed", "不用回")}</button></div></article>`;
}
const MX_CH = { jira: "Jira", confluence: "Confluence", email: "Email" };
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
    ${d.opened ? `<div class="mx-where">${T(`Opened in Gmail ${mxWhen(Date.parse(d.opened) / 1000)}. `, `${mxWhen(Date.parse(d.opened) / 1000)} 在 Gmail 里打开过。`)}${T("Once you have sent it, press It's sent.", "发出去以后点「已发出」收起。")}</div>` : ""}
    <div class="mx-row"><button class="btn small ${d.opened ? "" : "primary"}" data-action="mx-mail" data-id="${id}" ${text.trim() && !mx.busy.has(d.id) ? "" : "disabled"}>${d.opened ? T("Open again", "再打开一次") : T("Open in Gmail", "在 Gmail 里打开")}</button>
      ${d.opened ? `<button class="btn small primary" data-action="mx-mailed" data-id="${id}">${T("It's sent", "已发出")}</button>` : ""}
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
const mxOfTask = (t) => (mx.v.on && t.id !== secId() ? (mx.v.drafts || []).filter((d) => d.task === t.id) : []);
const mxGoing = (d) => d.state === "queued" || d.state === "sending";
const mxText0 = (key) => ui.drafts[key] ?? ((mx.v.drafts || []).find((d) => `mx:${d.id}` === key) || {}).body ?? "";
const mxCount = (n) => T(`${n} message${n === 1 ? "" : "s"} to send`, `${n} 条消息等你发出`);
// `busy`: there are questions to answer under it, so none opens by itself. Which one is open is kept until
// it is gone, picked by `hand` or not: a new draft must not take the place of the one being read, nor the
// next one open its Send under a click on this one's.
function mxDock(t, busy) {
  const ds = mxOfTask(t);
  if (!ds.length) return "";
  const fold = mx.folded.has(t.id), next = ds.find((d) => !mxGoing(d));
  let c = mx.cur.get(t.id);
  if (!c || !ds.some((d) => d.id === c.id)) {
    c = busy || fold || !next ? null : { id: next.id, hand: false };
    if (c) mx.cur.set(t.id, c); else mx.cur.delete(t.id);
  }
  const cur = c && (c.hand || !busy) ? c.id : "";
  // One on its way out shows even when folded: it can still be taken back.
  return `<div class="tw-out ${!fold && busy && cur ? "pick" : ""}"><div class="tw-ah"><button class="tw-fold" data-action="mx-outfold" data-id="${esc(t.id)}" aria-expanded="${!fold}"><span class="tw">${fold ? "▸" : "▾"}</span>${mxCount(ds.length)}</button></div>
    ${ds.map((d) => (mxGoing(d) || (!fold && d.id === cur) ? mxDraft(d, true) : fold ? "" : mxLine(d, T("Edit and send", "改和发送")))).join("")}</div>`;
}
function mxOnCard(t) {
  const n = mxOfTask(t).length;
  return n ? `<button class="mx-kc" data-action="mx-open" data-task="${esc(t.id)}">✉ ${mxCount(n)}</button>` : "";
}
// A draft as one line; a click opens it where it is edited.
function mxLine(d, go) {
  const text = ui.drafts[`mx:${d.id}`] ?? d.body;
  return `<button class="mx-line" data-action="mx-show" data-id="${esc(d.id)}"><span class="mx-ch">${MX_CH[d.ch] || "Zulip"}</span><b>${esc(d.name)}</b>${d.err || d.late || d.fixed || d.gone
    ? `<span class="warn" title="${esc(d.err ? mxErr(d.err, d.ch) : T("Something changed since it was written", "写完草稿后有变化"))}">!</span>` : ""}<span class="x">${esc(clipText(d.subject ? `${d.subject} · ${text}` : text, 200))}</span><span class="go"${mxGoing(d)
    ? ` data-mxleft="${d.state === "queued" ? d.send_at : 0}">${mxLeft(d.state === "queued" ? d.send_at : 0)}` : `>${go}`}</span></button>`;
}
// The draft a ```draft block in a conversation became: found by where it goes and the words the session
// wrote. None for a block of before the page was on, an older version, or one long gone.
const MX_VIA = { zulip: "", jira: "jira", confluence: "confluence", email: "email", "e-mail": "email", mail: "email", gmail: "email", "邮件": "email" };      // messages.py, MSG_VIA
const mxFlat = (s) => String(s || "").replace(/[ \t\n\r\f\v\u00a0\u3000]+/g, " ").replace(/^ | $/g, "");      // messages.py, text_hash
const mxName = (s) => mxFlat(String(s || "").replace(/\*\*|@/g, "")).toLowerCase();      // messages.py, msg_norm
function mxBlockDraft(via, to, subject, body) {
  const key = String(via || "").toLowerCase(), ch = Object.hasOwn(MX_VIA, key) ? MX_VIA[key] : undefined, v = mx.v;
  if (!v.on || ch === undefined || !to || !body.trim()) return null;
  const was = hashText(mxFlat(body));
  const fits = [...(v.drafts || []), ...(v.sent || []), ...(v.dropped || [])].filter((d) => d.was === was && (d.ch || "") === ch
    && mxName(d.asked ?? d.name) === mxName(to) && (ch !== "email" || mxName(d.first_subject ?? d.subject) === mxName(subject)));
  return fits.find((d) => d.task === ui.drawer) || fits[0] || null;
}
function mxBlockState(via, to, subject, body) {
  const d = mxBlockDraft(via, to, subject, body);
  if (!d) return "";
  if (d.state === "dropped") return `<span class="df-st">${T("Discarded", "已丢掉")}</span>`;
  if (d.state === "sent") return `<span class="df-st ok">✓ ${mxWhen(Date.parse(d.ended) / 1000)} ${d.changed ? T("sent (you edited it)", "已发出（你改过）") : T("sent", "已发出")}</span>`;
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
// `inTask`: in its task's window, where whose it is needs no saying.
function mxDraft(d, inTask) {
  const id = esc(d.id), going = d.state === "queued" || d.state === "sending";
  const head = `<div class="mx-top"><span class="mx-ch">${MX_CH[d.ch] || "Zulip"}</span><b title="${esc(d.name)}">${esc(d.name)}</b>${going ? "" : `<button class="btn small ghost end" data-action="mx-drop" data-id="${id}">${T("Discard", "丢掉")}</button>`}</div>${d.to && d.to.url ? `<div class="mx-where">${T("Comment", "评论")} · <a href="${webHref(d.to.url)}" data-action="link" data-url="${esc(d.to.url)}">${esc(d.to.title)}</a></div>` : ""}`;
  if (going) {
    return `<article class="mx" id="mxd-${id}">${head}<div class="mx-body">${esc(d.body)}</div><div class="mx-row">${d.state === "queued"
      ? `<button class="btn small primary" data-action="mx-undo" data-id="${id}">${T("Take back", "撤回")}</button>` : ""}<span class="mx-st run" data-mxleft="${d.state === "queued" ? d.send_at : 0}">${mxLeft(d.state === "queued" ? d.send_at : 0)}</span></div></article>`;
  }
  const key = `mx:${d.id}`, text = ui.drafts[key] ?? d.body, toKey = `mxto:${d.id}`, to = d.to ? d.name : ui.drafts[toKey] ?? d.name;
  const from = d.by === "me" ? T("written by you", "你写的") : d.by === "claude" ? T("drafted by Claude", "Claude 起草")
    : inTask ? "" : `<button class="linkish" data-action="goto" data-task="${esc(d.task || "")}">${T(`from ${esc(d.task || "")}'s session`, `${esc(d.task || "")} 的 session`)}</button>`;
  if (d.ch === "email") return mxMail(d, head, from);
  return `<article class="mx" id="mxd-${id}">${head}
    ${d.late ? `<div class="mx-warn">${d.late.n > 1 ? T(`${d.late.n} more messages came in after this was written, the last: “${esc(d.late.text)}”`, `写完草稿后，对方又发了 ${d.late.n} 条，最后一条：“${esc(d.late.text)}”`)
      : T(`Another message came in after this was written: “${esc(d.late.text)}”`, `写完草稿后，对方又发了一条：“${esc(d.late.text)}”`)}</div>` : ""}${d.fixed ? `<div class="mx-warn">${d.fixed.n > 1 ? T(`${d.fixed.n} messages were edited after this was written; the last now says: “${esc(d.fixed.text)}”`, `写完草稿后，对方改过前面的 ${d.fixed.n} 条消息，最后一条现在是：“${esc(d.fixed.text)}”`)
      : T(`A message was edited after this was written; it now says: “${esc(d.fixed.text)}”`, `写完草稿后，对方改过前面的消息，现在是：“${esc(d.fixed.text)}”`)}</div>` : ""}${d.gone ? `<div class="mx-warn">${d.gone > 1 ? T(`${d.gone} of the messages this answers were deleted on Zulip`, `这条草稿回复的消息，对方在 Zulip 上删掉了 ${d.gone} 条`) : T("A message this answers was deleted on Zulip", "这条草稿回复的消息，对方在 Zulip 上删掉了")}</div>` : ""}${d.err ? `<div class="mx-warn bad">${esc(mxErr(d.err, d.ch))}</div>` : ""}
    ${d.to ? "" : `<input data-key="${esc(toKey)}" aria-label="${d.ch ? T("Comment on", "评论到") : T("To", "收件人")}" placeholder="${d.ch === "jira" ? T("Issue key or link", "Jira 单号或链接") : d.ch ? T("Page link", "页面链接") : T("Full name on Zulip", "Zulip 上的全名")}" value="${esc(to)}">`}
    <textarea class="grow" data-key="${esc(key)}" rows="2" aria-label="${d.ch ? T("Comment on", "评论到") : T("Message to", "发给")} ${esc(d.name)}" placeholder="${d.ch ? T("Write a comment…", "写评论…") : T("Write a reply…", "写回复…")}">${esc(text)}</textarea>
    <div class="mx-row"><button class="btn small primary" data-action="mx-send" data-id="${id}" data-name="${esc(to)}" data-ch="${esc(d.ch || "")}" ${text.trim() && to.trim() && !mx.busy.has(d.id) ? "" : "disabled"}>${mxSendTo(to, d.ch)}</button><span class="src">${from}</span></div></article>`;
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
      <p>${T("Your Zulip direct messages here, read every few minutes without using any tokens. Reply yourself, let Claude draft, or start a review from a PR link; nothing goes out until you press Send.",
        "把 Zulip 私聊收到这里，每几分钟收一次，不用 token。可以自己回、让 Claude 起草，也可以从 PR 链接直接开始 review。你点「发给」之前，什么都不会发出去。")}</p>
      <button class="btn primary" data-action="mx-on" ${mx.busy.has("on") ? "disabled" : ""}>${T("Turn on", "打开")}</button></div>`;
    return;
  }
  const f = ui.filter.trim().toLowerCase(), hit = (...xs) => !f || xs.some((x) => String(x || "").toLowerCase().includes(f));
  const convs = v.convs.filter((c) => hit(c.name, ...c.msgs.map((m) => m.text))), typing = document.activeElement && document.activeElement.closest("#msgs .mx-out .mx");
  // A filter never hides the draft being written, or one to a conversation it shows.
  const drafts = v.drafts.filter((d) => hit(d.name, d.body, d.ch, d.subject, d.to && d.to.title) || d.id === mx.keep || (typing && typing.id === `mxd-${d.id}`) || convs.some((c) => c.key === d.key));
  const day = new Date().toDateString(), sent = v.sent.filter((d) => new Date(d.ended).toDateString() === day && hit(d.name, d.body, d.subject));
  const done = v.handled.filter((c) => hit(c.name, c.text));
  const fold = (what, open, label) => `<button class="btn small ghost mx-fold" data-action="mx-fold" data-m="${what}" aria-expanded="${open}">${open ? "▾" : "▸"} ${label}</button>`;
  const [ofTasks, own] = [drafts.filter(mxTaskOf), drafts.filter((d) => !mxTaskOf(d))];
  const page = `<div class="vhead"><h1>${T("Messages", "消息")}</h1>${mxFetched()}<button class="btn small ghost" data-action="mx-fetch" ${mx.busy.has("fetch") ? "disabled" : ""}>${mx.busy.has("fetch") ? T("Fetching…", "正在收…") : T("Fetch now", "现在收")}</button>
      <span class="seg mx-pick">${[["in", T("Received", "收到"), convs.length], ["out", T("To send", "待发"), drafts.length]].map(([m, l, n]) => `<button class="${mx.side === m ? "on" : ""}" data-action="mx-side" data-m="${m}">${l} ${n}</button>`).join("")}</span></div>
    <div class="mx-cols" data-side="${mx.side}">
      <section class="mx-in"><h2 class="mx-h">${T("Received", "收到")} <span>${convs.length ? T(`${convs.length} conversation${convs.length > 1 ? "s" : ""}`, `${convs.length} 个对话`) : ""}</span></h2>
        ${convs.map(mxConv).join("") || `<div class="mx-empty">${f ? T("Nothing matches the filter.", "没有匹配的对话。") : T("All dealt with. New direct messages show up here.", "都处理完了。有新私聊会出现在这里。")}</div>`}
        ${done.length ? fold("doneOpen", mx.doneOpen, T(`Dealt with ${done.length}`, `处理过的 ${done.length}`)) + (mx.doneOpen ? done.map((c) => `<div class="mx-sent"><span>${esc(c.name)}</span><span>${c.me ? T("You: ", "我：") : ""}${esc(c.text)}</span><button class="btn small ghost" data-action="mx-back" data-id="${esc(c.key)}">${T("Put back", "放回去")}</button></div>`).join("") : "") : ""}</section>
      <section class="mx-out"><h2 class="mx-h">${T("To send", "待发")} <span>${drafts.length ? T(`${drafts.length} draft${drafts.length > 1 ? "s" : ""}`, `${drafts.length} 条草稿`) : ""}</span></h2>
        ${ofTasks.length ? `<div class="mx-sub">${T("Written in tasks: open one to edit and send it on its card", "任务里写的，点开到任务卡里改和发送")}</div>${ofTasks.map((d) => mxLine(d, `${esc(d.task)} →`)).join("")}` : ""}
        ${ofTasks.length && own.length ? `<div class="mx-sub">${T("Edited and sent from this page", "直接在这一页改和发送")}</div>` : ""}${own.map((d) => mxDraft(d)).join("")}
        ${drafts.length ? "" : `<div class="mx-empty">${f ? T("Nothing matches the filter.", "没有匹配的草稿。") : T("No drafts. The ones sessions write land here by themselves.", "没有待发的草稿。session 写好的草稿会自动放到这里。")}</div>`}
        ${sent.length ? fold("sentOpen", mx.sentOpen, T(`Sent today ${sent.length}`, `今天发出的 ${sent.length}`)) + (mx.sentOpen ? sent.map((d) => `<div class="mx-sent"><span>${d.ch === "email" ? `Email · ${esc(d.name)}` : d.ch ? `${MX_CH[d.ch]} · <a href="${webHref(d.link || d.to.url)}" data-action="link" data-url="${esc(d.link || d.to.url)}">${esc(d.name)}</a>` : esc(d.name)}</span><span>${esc(d.subject || d.body)}</span></div>`).join("") : "") : ""}</section></div>`;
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
  const send = card.querySelector('[data-action="mx-send"]'), to = card.querySelector("input"), mail = card.querySelector('[data-action="mx-mail"]');
  if (mail) {
    const lost = card.querySelector(".mx-lost");
    lost.textContent = mxNoAddress(to.value, lost.dataset.cc, lost.dataset.bcc);
    mail.disabled = mx.busy.has(mail.dataset.id) || !card.querySelector("textarea").value.trim();
  }
  if (!send) return;
  if (to) { send.dataset.name = to.value; send.innerHTML = mxSendTo(to.value, send.dataset.ch); }
  send.disabled = mx.busy.has(send.dataset.id) || !card.querySelector("textarea").value.trim() || !send.dataset.name.trim();
}

// ---- doing
function mxFocus(id) {
  const d = (mx.v.drafts || []).find((x) => x.id === id), t = mxTaskOf(d);
  if (d && ui.modal) closePeek();
  if (t) {
    mx.cur.set(t.id, { id, hand: true }); mx.folded.delete(t.id);
    if (ui.drawer !== t.id) revealTask(t.id); else { ui.twView = "conv"; render(); }
  } else {
    mx.side = "out"; mx.keep = id;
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
async function mxDo(what, id, msg, undo) {
  try { await mxAct(what, { id }); if (msg) toast(msg, false, undo); }
  catch (e) { toast(String(e.message || e), true); }
  await refresh();
}
function messagesSwitch(on) {
  return mxBusy("on", "on", async () => {
    await mxAct(on ? "on" : "off");
    if (on) { ui.mode = "messages"; savePref("hq-mode", "messages"); }
  });
}
function messagesSetting(row) {
  if (mx.v.on === undefined) return "";
  return row(T("Messages page", "「消息」页"), T("Your Zulip direct messages on the board, read every few minutes, and a place to send replies from. Uses the account in ~/.zuliprc", "把 Zulip 私聊收到看板上，每几分钟收一次，回复也从这里确认后发出。用 ~/.zuliprc 里的账号"),
    `<input type="checkbox" data-action="mx-pref" ${mx.v.on ? "checked" : ""}>`);
}
async function messagesAction(d, el) {
  const id = d.id;
  switch (d.action) {
    case "mx-on": return messagesSwitch(true);
    case "mx-side": mx.side = d.m; return render();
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
    case "mx-ai": return mxBusy(id, "ai", () => mxAct("ai", { id }));
    case "mx-review": return mxBusy(id, d.pr, async () => {
      const r = await mxAct("review", { id, url: d.url });
      if (r.error) toast(T(`${r.task} is made, but no session started: ${r.error}`, `${r.task} 建好了，但 session 没启动：${r.error}`), true);
      else toast(r.existing ? T(`${r.task} is on this PR already`, `已经有 ${r.task} 在看这个 PR 了`) : T(`${r.task}: a session started, with this conversation`, `新建了 ${r.task}，session 已经带着这段对话开始了`));
    });
    case "mx-done": {
      const c = (mx.v.convs || []).find((x) => x.key === id);
      return mxDo("done", id, T(`${c ? c.name : id}: put away`, `${c ? c.name : id} 的对话收起来了`), () => mxDo("back", id));
    }
    case "mx-back": return mxDo("back", id);
    case "mx-drop":
      await mxSave(id);     // Undo brings back what was typed too
      return mxDo("drop", id, T("Draft discarded", "草稿丢掉了"), () => mxDo("restore", id));
    case "mx-send": {
      const card = el.closest(".mx"), box = card.querySelector("textarea"), who = card.querySelector("input"), key = `mx:${id}`;
      const text = box.value, shown = el.dataset.name;      // as on screen, not as in mx.v
      if (!text.trim() || !shown.trim() || mx.busy.has(id)) return;
      ui.drafts[key] = text;
      clearTimeout(mx.save[id]);
      delete mx.save[id];
      return mxBusy(id, "send", async () => {
        await mx.saving[id];      // one under way must not land after this text
        const r = await mxAct("queue", Object.assign({ id, text, shown }, who ? { to: shown } : {}));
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
      return mxDo("mailed", id, T("Put away as sent", "记为已发出"));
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
