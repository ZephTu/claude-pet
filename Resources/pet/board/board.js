// HQ board. Everything is read from and written through the `hq` CLI via the
// native bridge (BoardWindow.swift); this page holds no state worth keeping.
"use strict";

// The app's language (Settings → Language in the pet's menu), set before this script runs; the
// page reloads when it changes. T("English", "中文") picks one — every word the board shows goes
// through it. Technical terms (session, todo, ask, Resume…) may stay English in the Chinese.
const LANG = window.PET_LANG === "zh" ? "zh" : "en";
const T = (en, zh) => (LANG === "zh" ? zh : en);
// TM: words about the computer the board runs on. On Windows (window.PET_OS, set by its board
// window and on a phone it serves) that is a PC: "the Mac" reads "the PC" / "电脑" there. Only for
// the page's own wording — never a title or anything else the user wrote.
const ON_PC = window.PET_OS === "windows";
const TM = (en, zh) => T(ON_PC ? en.replace(/\bMac\b/g, "PC") : en, ON_PC ? zh.replace(/ ?\bMac\b ?/g, "电脑") : zh);
document.documentElement.lang = LANG;

const ORDER = ["waiting-on-me", "blocked", "active", "done", "abandoned"];
// A status is named after the Focus column it puts a task in (see lane()): active is Ready,
// waiting-on-me is Needs you. Only the names: the stored values (and hq's) stay as they are.
const LABEL = {
  "waiting-on-me": T("Needs you", "等你"), blocked: T("Blocked", "等别人"), active: T("Ready", "待推进"),
  done: T("Done", "已完成"), abandoned: T("Abandoned", "已放弃"),
};
// How an ask can be answered. An ask is answered in words: you write in its box and send it
// (⌘Enter). Sent empty it is Yes — "go ahead / as you suggested"; with words, the words are the
// answer. ✕ makes it a No (the words say why, or what instead), and the rest — Later (the ask
// stays open, out of sight until tomorrow), To todo, No context — sit behind ⋯.
// (Of 285 answers given on the board by 2026-11, 93% were Yes, most of them with a note; 6% No;
// To todo and No context were never used.)
const RESOLUTIONS = [
  ["do", T("Yes", "可以"), T("Yes — go ahead, or as you suggested. With a note, the note is your answer (\"A+C\", \"run it once\")", "可以——去做，或按你的建议来。写了说明，说明就是你的回答（如“A+C”“跑一次”）")],
  ["drop", T("No", "不要"), T("No — don't do it. A note can say why, or what instead", "不要——别做。说明里可以写原因，或者换成什么")],
  ["todo", T("To todo", "转待办"), T("Something I'll do myself — make it an @me todo on this task and close the ask", "这是我自己要去做的事——在这个任务里加一条 @me 待办，并关掉这个问题")],
  ["snooze", T("Later", "稍后"), T("Not now — keep the question, but hide it until tomorrow: it leaves Needs you and the cat's badge, and the session is told you'll answer later", "先不答——问题留着，但藏到明天：它会离开「等你」和小猫的角标，session 会被告知你稍后再答")],
];
const MORE_RESOLUTIONS = [["archive", T("No context", "不了解背景"), T("I can't answer this — park it", "我答不了——先归档")]];
const ASK_MENU = ["snooze", "todo", "archive"];   // the answers behind an ask's ⋯
const resInfo = (r) => RESOLUTIONS.concat(MORE_RESOLUTIONS).find((x) => x[0] === r) || [r, r, ""];
// The answer an ask has been given a pick for (✕ or one from ⋯); none means Yes. ("do" is what a
// pick was before T-108, still in a saved draft: no pick either; nor is "always", the retired
// "Yes, always".)
const askPick = (id) => (ui.picks[id] && ui.picks[id] !== "do" && ui.picks[id] !== "always" ? ui.picks[id] : "");
// What an ask goes out as, which its tag and Send button say: its pick, else your words, else
// Claude's suggestion.
// ("missing": a choice with nothing picked and no recommended option: it can't go yet.)
const askVerdict = (id) => askPick(id) || (optMissing(id) ? "missing" : optAsSuggested(id) || !answerNote(id) ? "suggested" : "answer");
const verdictLabel = (v) => (v === "suggested" ? T("As suggested", "按建议") : v === "answer" ? T("Your answer", "你的回答")
  : v === "missing" ? T("Pick one", "还没选") : resInfo(v)[1]);
const projects = () => (ui.board && Array.isArray(ui.board.projects) ? ui.board.projects : []);
const projectNames = () => projects().map((p) => p.name);
// Terminals the board can type into; anything else gets Jump only.
// wt / console: Windows Terminal and a console window (the Windows shell types into the session's
// console); the Mac never records those kinds.
const SENDABLE = { orca: "Orca", iterm2: "iTerm2", terminal: "Terminal", wt: "Windows Terminal", console: "Console" };
const TERMINAL_NAME = { vscode: "VS Code", ghostty: "Ghostty", orca: "Orca", iterm2: "iTerm2", terminal: "Terminal" };
// Can the board deliver a message to this session? A terminal it can type into, or a background
// session between turns — that one is continued with the message (BoardBridge.sendBackground).
function canMessage(s) {
  if (!s) return false;
  if (SENDABLE[s.terminal && s.terminal.kind]) return true;
  // "waiting" is still mid-turn (a permission prompt or question is open): continuing it now
  // would stop that turn and throw the pending step away.
  return Boolean(s.background && s.bgId && s.state !== "busy" && s.state !== "waiting");
}
// The session's state as the pet shows it (its dots correct a wait that was answered or closed
// since the state file was written); the file's state for sessions the pet doesn't list.
function liveState(s) {
  const p = s && (ui.dots || {})[s.sessionId];
  return p && p.state ? p.state : s ? s.state : "";
}
// A terminal session stopped on a permission prompt or a question menu takes typed keys as its
// answer: the Return that submits a message would pick the highlighted option ("Yes") for
// something the user never saw. Nothing is typed into it until it has been answered there.
const onPrompt = (s) => Boolean(s && SENDABLE[s.terminal && s.terminal.kind] && liveState(s) === "waiting");
const ON_PROMPT = () => T("It is waiting on a prompt in its terminal — answer it there first (↗ Jump), then message it.",
  "它在终端里等你确认或回答——先跳到终端（↗）在那里处理，再给它发消息。");
// Can the board type into this session right now?
const canSendNow = (s) => canMessage(s) && !onPrompt(s);
// Esc for a session mid-turn: pressed in its terminal, it interrupts the turn as it would there.
// Only terminals that can take a lone key (Orca, iTerm2, and on Windows a console); Terminal.app
// always adds a Return.
const INTERRUPTIBLE = { orca: true, iterm2: true, wt: true, console: true };
// No Stop hook follows an Esc: the pet's record stays busy and only turns quiet (about 10 s later,
// Claude Code's own status says idle), so the button stays away that long and for good once quiet:
// a second Esc on a stopped session opens Claude Code's rewind menu.
const ESC_HOLD_MS = 12_000;
const escHeld = (sid) => Date.now() - ((ui.interrupted || {})[sid] || 0) < ESC_HOLD_MS;
const canInterrupt = (s) => Boolean(s && !s.background && INTERRUPTIBLE[s.terminal && s.terminal.kind]
  && liveState(s) === "busy" && !((ui.dots || {})[s.sessionId] || {}).quiet && !escHeld(s.sessionId));
const escButton = (s) => canInterrupt(s)
  ? `<button class="icon esc" data-action="interrupt" data-session="${esc(s.sessionId)}" title="${T("Interrupt — press Esc in its terminal to stop this turn; the session stays open for your next message", "中断——在它的终端里按 Esc，停下这一轮；session 还开着，可以接着发消息")}">Esc</button>`
  : "";
// What a send needs beyond the text: a background session goes by its short id. (It goes on with the
// permissions it was started with: skip permissions is for sessions the board starts or resumes.)
// A session `claude agents` lists as background: its short id, which tells the app it is in no
// terminal even when its record still names one (written before the pet knew better).
const bgOf = (sid) => { const s = ui.sessions.find((x) => x.sessionId === sid); return s && s.background ? s.bgId || "" : ""; };
const sendExtra = (s) => (s && s.background && !SENDABLE[s.terminal && s.terminal.kind] ? { bg: s.bgId } : {});

// How sessions start (skip permissions, where they open) and what finishing a task does to its
// live sessions are one choice for the Mac's board and every phone's: the app keeps it
// (BoardPrefs), and the "pet" read brings it with every refresh.
const SHARED_PREFS = ["hq-skip-perms", "hq-launch", "hq-finish-stop", "hq-watch", "hq-waits", "hq-wake", "hq-stale", "hq-tidy", "hq-worktrees", "hq-revive"];
let sharedPrefs = null;   // null until the first read
// A choice just made, until a read started after its save brings it back (one sent before has the
// old value): key → { value, after: the last read started when the save landed }.
const prefsSaving = {};
function pref(key, dflt) {
  if (sharedPrefs && SHARED_PREFS.includes(key) && key in sharedPrefs) return sharedPrefs[key];
  try { return localStorage.getItem(key) ?? dflt; } catch (e) { return dflt; }
}
function savePref(key, value) {
  try { localStorage.setItem(key, value); } catch (e) { /* private mode */ }
  if (SHARED_PREFS.includes(key)) {
    (sharedPrefs ||= {})[key] = value;
    const mine = prefsSaving[key] = { value };
    api("board-prefs", { prefs: { [key]: value } })
      .catch((e) => toast(String(e.message || e), true))
      .finally(() => { if (prefsSaving[key] === mine) mine.after = ui.readNo; });
  }
}
// The first read: a choice made on this Mac before the app kept it moves to the app.
function takeSharedPrefs(prefs, readNo) {
  const first = sharedPrefs === null;
  sharedPrefs = Object.assign({}, prefs || {});
  for (const [k, p] of Object.entries(prefsSaving)) {
    if (p.after !== undefined && readNo > p.after) delete prefsSaving[k];
    else sharedPrefs[k] = p.value;
  }
  if (!first || REMOTE) return;
  const missing = {};
  for (const k of SHARED_PREFS) {
    let v = null;
    try { v = localStorage.getItem(k); } catch (e) { /* private mode */ }
    if (v !== null && !(k in sharedPrefs)) { missing[k] = v; sharedPrefs[k] = v; }
  }
  if (Object.keys(missing).length) api("board-prefs", { prefs: missing }).catch(() => {});
}
// ---- quick phrases: replies you send often, offered above the message and answer boxes and after
// a ";". The app keeps the list (BoardPhrases), so the Mac's board and every phone's share it; the
// "pet" read brings it with every refresh.
let phrasesSaving = null;   // a change, until a read started after its save brings it back
function takePhrases(list, readNo) {
  if (!Array.isArray(list)) return;   // a failed read says nothing about the list
  if (phrasesSaving && !(phrasesSaving.after !== undefined && readNo > phrasesSaving.after)) return;
  phrasesSaving = null;
  ui.phrases = list;
}
// The same phrase, as the app sees it (QuickPhrases.key): case, white space and closing punctuation aside.
const phraseKey = (s) => String(s || "").toLowerCase().split(/\s+/).filter(Boolean).join(" ").replace(/[。.!！?？~～,，、;；…]+$/, "");
// One change, as QuickPhrases.apply makes it: shown at once, then sent; the app applies it to the
// list as stored now, so the Mac and a phone editing at once don't undo each other.
function applyPhrase(list, action, text, at) {
  const k = phraseKey(text), i = list.findIndex((p) => phraseKey(p) === k), out = list.slice();
  if (action === "add" && i < 0) out.push(text);
  if (action === "insert" && i < 0) out.splice(Math.max(0, Math.min(at ?? out.length, out.length)), 0, text);
  if (action === "remove" && i >= 0) out.splice(i, 1);
  if (action === "up" && i > 0) [out[i - 1], out[i]] = [out[i], out[i - 1]];
  return out;
}
function changePhrase(action, text, at) {
  if (!Array.isArray(ui.phrases)) return;
  ui.phrases = applyPhrase(ui.phrases, action, text, at);
  const mine = phrasesSaving = {};
  apiObj("phrases", { action, text, at })
    .then((r) => { if (phrasesSaving === mine && Array.isArray(r.phrases)) ui.phrases = r.phrases; })
    .catch((e) => toast(String(e.message || e), true))
    .finally(() => { if (phrasesSaving === mine) mine.after = ui.readNo; render(); });
  render();
}
// false: not added (already there, or the list hasn't come yet) — the caller keeps what was typed.
function addPhrase(text) {
  if (!Array.isArray(ui.phrases)) { toast(T("Quick phrases are still loading", "短语还在读取"), true); return false; }
  if (ui.phrases.some((p) => phraseKey(p) === phraseKey(text))) { toast(T("Already a quick phrase", "已经有这个短语了")); return false; }
  changePhrase("add", text);
  toast(T("Quick phrase added", "短语已添加"));
  return true;
}
// All, the page of every task, is gone: whoever had it open lands on the Projects & duties list.
function startMode() {
  const m = pref("hq-mode", "today");
  if (m !== "all") return m;
  savePref("hq-mode", "projects");
  savePref("hq-proj", "");
  return "projects";
}
const ui = {
  board: null, sessions: [], peekOpen: new Set(), peeks: {}, hlSession: null, hlTimer: 0,
  conv: null, twView: "conv", askFold: new Set(),   // the open task's window: its conversation, the half a narrow one shows, folded questions
  drafts: {}, wakeDraft: {}, attBusy: new Map(), outbox: {}, obTimer: {}, obTurn: {}, statusPending: {}, statusSeq: {}, statusMore: null, statusQ: {}, readNo: 0, readDone: 0, hqOpen: new Set(), filter: "", busy: false, modal: null, recent: [], undoFn: null, msgOpen: new Set(), extraOpen: new Set(), kcReply: new Map(), atts: {}, sending: new Set(), resuming: new Set(), launching: new Set(), resumeMenu: null, orcaAsk: null, resolving: new Set(), picks: {}, moreRes: new Set(), showLater: new Set(), handed: {}, handing: new Set(), noteOpen: new Set(), noteMoving: new Set(), history: {}, historyLoading: new Set(), histAll: new Set(), adding: new Set(), logAll: new Set(), resOpen: new Set(), projOpen: false, doneOpen: new Set(), refMore: new Set(),
  mode: startMode(),
  // The task open in the side drawer ("@sessions": the list of live sessions), and whether the
  // boards show a column of recently finished tasks.
  drawer: null, diffOpen: new Set(),
  // What changed on each card since it was last opened (see cardChanges).
  seenCards: null, seenWrites: [], ownEdits: [], drawerChg: null, chgMemo: new Map(), showDone: pref("hq-show-done", "0") === "1",
  sgroupBy: pref("hq-sgroupby", "list"),
  scollapsed: new Set(JSON.parse(pref("hq-scollapsed", "[]"))), activeFirst: pref("hq-activefirst", "1") === "1", shown: {}, hover: new Set(), heldBack: false,
  // Tasks whose open @claude todos are unfolded (folded by default).
  claudeOpen: new Set(JSON.parse(pref("hq-claude-todos-open", "[]"))),
  // `hq status --focus` flags by task id ({kind, text, text_zh}), and when they were last read.
  flags: {}, flagsAt: 0, flagsKey: "", flagsIds: "", flagsLoading: false,
};

// ------------------------------------------------------------------ bridge
// On the Mac the page talks to the app through WebKit; on a phone (Settings → Phone access, the
// app serving the board over the local network: BoardServer) it posts the same requests over HTTP,
// with the token it was paired with.
const NATIVE = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.hq;
const REMOTE = !NATIVE && Boolean(window.HQ_REMOTE);
if (REMOTE) document.documentElement.classList.add("remote");
// The token: in this browser's storage, and in a cookie as well — iOS gives a web app added to
// the Home Screen its own storage, and brings the site's cookies along, not the rest.
const TOKEN_KEY = "hq-remote-token";
// Answers already had, by request, with their tag (see api).
const remoteMemo = new Map();
function remoteToken() {
  const m = document.cookie.match(/(?:^|;\s*)hq-token=([\w-]+)/);
  return pref(TOKEN_KEY, "") || (m ? m[1] : "");
}
function setRemoteToken(tok) {
  try { if (tok) localStorage.setItem(TOKEN_KEY, tok); else localStorage.removeItem(TOKEN_KEY); } catch (e) { /* private mode */ }
  // Unpaired (or removed on the Mac): the board kept on this phone goes too.
  if (!tok) {
    try { for (const k of Object.keys(localStorage)) if (k.startsWith("hq-kept:")) localStorage.removeItem(k); } catch (e) { /* storage off */ }
    remoteMemo.clear();
  }
  document.cookie = tok ? `hq-token=${tok}; max-age=31536000; path=/; SameSite=Strict` : "hq-token=; max-age=0; path=/";
}
// The pairing code from the Mac's QR code: #pair=<code>, taken out of the address bar and traded
// for this phone's own token (the Mac spends the code: a copy of the link pairs nothing). Every
// request waits for the trade.
let pairingClaim = null;
(function takePairing() {
  const m = location.hash.match(/[#&]pair=([\w-]+)/);
  if (!m) return;
  history.replaceState(null, "", location.pathname + location.search);
  if (REMOTE) pairingClaim = claimPairing(m[1]);
})();
// Trades a code for this phone's token. Fails quietly when this phone is paired already (an old
// link opened again); otherwise says why, in the pairing box when it is up — keeping what was
// typed — or on a pairing screen.
async function claimPairing(code) {
  let msg;
  try {
    const { r, j } = await post(code, { op: "pair" });
    if (j.result && j.result.token) {
      setRemoteToken(j.result.token);
      // "Not paired yet", left by a read before the code was typed, would stay up until the
      // board arrives — over a slow link, many seconds.
      if ($("#error")) $("#error").hidden = true;
      toast(T("Paired — loading the board…", "配对成功，正在加载看板…"));
      return true;
    }
    msg = r.status === 429 && j.error ? j.error
      : TM("That code is mistyped, used already or lapsed — check it, or press Pair a phone on the Mac for a new one", "这个配对码输错了、已经用过或过期了——核对一下，或者在 Mac 上再点一次「配对手机」");
  } catch (e) {
    msg = e.message;
  }
  if (remoteToken()) return false;
  const box = $("#pairing"), err = $("#pair-err");
  if (box && !box.hidden && err) { err.textContent = msg; err.hidden = false; } else showPairing(msg);
  return false;
}
async function post(token, body, have) {
  let r;
  const headers = { "Content-Type": "application/json", "X-HQ-Token": token, "X-HQ-Device": encodeURIComponent(deviceName()) };
  if (have) headers["X-HQ-Have"] = have;
  try {
    r = await fetch("/api", { method: "POST", cache: "no-store", headers, body: JSON.stringify(body) });
  } catch (e) {
    // (`lost`: the request may have got there before the connection went.)
    throw Object.assign(new Error(TM("Can't reach the Mac — is it awake, on this Wi-Fi, with phone access on?", "连不上 Mac——它醒着吗？和手机在同一个 Wi-Fi 吗？手机访问开着吗？")), { lost: true });
  }
  let j = {};
  try { j = await r.json(); } catch (e) { /* not JSON: a status line says enough */ }
  return { r, j };
}
// What the Mac's list of phones calls this one. iPadOS Safari says "Macintosh"; its touch screen
// gives it away.
function deviceName() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "iPad";
  if (/Android/.test(ua)) return "Android";
  return "";
}
// The board itself is also kept in the phone's storage: opened again, or reloaded, the page asks
// whether it changed instead of fetching a megabyte first. (Only the board: the rest is small, or
// changes every few seconds.)
const KEPT_OPS = ["board"];
const KEPT_PREFIX = "hq-kept:";
function keptMemo(key) {
  if (!KEPT_OPS.includes(JSON.parse(key)[0])) return null;
  try {
    const m = JSON.parse(localStorage.getItem(KEPT_PREFIX + key) || "null");
    if (m && m.tag) { remoteMemo.set(key, m); return m; }
  } catch (e) { /* none kept, or storage off */ }
  return null;
}
function keepMemo(key, tag, result) {
  if (!KEPT_OPS.includes(JSON.parse(key)[0])) return;
  try { localStorage.setItem(KEPT_PREFIX + key, JSON.stringify({ tag, result })); }
  catch (e) { try { localStorage.removeItem(KEPT_PREFIX + key); } catch (e2) { /* storage off */ } }
}
// Changes made from this board (an answer, a tick, a status, a log line) are yours: what each one
// did is read from the moment it is made (ownPatch), and recorded once the read after it is in
// (absorbOwn). Only what the change itself names — not whatever else differs from the last read,
// which may be old (a phone left locked) — so what someone else changed meanwhile stays marked.
const OWN_OPS = new Set(["resolve", "reopen", "snooze", "delivered", "todo", "set", "log", "ref", "workdir", "addtodo", "todo-date", "finish", "watch", "split"]);
function ownTask(op, args) {
  if (!OWN_OPS.has(op) || !args) return "";
  if (args.task) return String(args.task);
  const m = String(args.id || "").match(/^(.+)\.\d+$/);
  return m ? m[1] : "";
}
async function api(op, args = {}) {
  const own = ownTask(op, args);
  if (!own) return apiCall(op, args);
  const e = { task: own, op, args };
  ui.ownEdits.push(e);
  ui.chgMemo.clear();
  try {
    const r = await apiCall(op, args);
    e.after = ui.readNo;
    return r;
  } catch (err) {
    ui.ownEdits = ui.ownEdits.filter((x) => x !== e);
    ui.chgMemo.clear();
    throw err;
  }
}
async function apiCall(op, args) {
  if (NATIVE) return NATIVE.postMessage(Object.assign({ op }, args));
  if (!REMOTE) throw new Error(T("Open this page from Claude Pet (Task Board…)", "请从 Claude Pet 打开此页（Task Board…）"));
  // What happens on the phone itself rather than on the Mac.
  const local = remoteLocal(op, args);
  if (local) return local;
  if (pairingClaim) await pairingClaim;
  const token = remoteToken();
  if (!token) { showPairing(""); throw new Error(T("This phone isn't paired yet", "这台手机还没配对")); }
  // The answer last time, by request: the Mac sends {same: true} when it hasn't changed — the
  // board is polled every few seconds, and over Tailscale's relay or a phone's data plan the
  // whole board each time is too much.
  const key = JSON.stringify([op, args]);
  const memo = remoteMemo.get(key) || keptMemo(key);
  const { r, j } = await post(token, Object.assign({ op }, args), memo && memo.tag);
  if (j.same && memo && r.ok) return memo.result;
  if (j.tag && r.ok && !j.error) {
    remoteMemo.delete(key);
    remoteMemo.set(key, { tag: j.tag, result: j.result });
    if (remoteMemo.size > 40) remoteMemo.delete(remoteMemo.keys().next().value);
    keepMemo(key, j.tag, j.result);
  }
  // A token the Mac doesn't know (removed, or never paired): forget it, so the page stops asking
  // with it every few seconds — the Mac shuts out an address that keeps trying wrong tokens.
  if (j.pair) { setRemoteToken(""); showPairing(j.error || ""); }
  if (j.error) throw new Error(j.error);
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return j.result;
}
// On a phone: copy to the phone's clipboard, open links in its browser, type a folder instead of
// picking one on the Mac's screen. Returns a promise, or null for a request that goes to the Mac.
function remoteLocal(op, args) {
  if (op === "copy") {
    // Too late after the tap (an await came between): show it to copy by hand.
    if (!localCopy(args.text || "")) window.prompt(T("Copy it from here:", "从这里复制："), args.text || "");
    return Promise.resolve({ ok: true });
  }
  // Opening a file or a terminal happens on the Mac's screen, where no one is looking.
  if (["open", "openPath", "attach"].includes(op)) return Promise.reject(new Error(TM("That opens on the Mac — not from the phone", "这个要在 Mac 上打开，手机上打不开")));
  if (op === "openURL") {
    // As the Mac opens them: the web and mail only, nothing that runs script.
    if (!/^\s*(https?:|mailto:)/i.test(args.url || "")) return Promise.reject(new Error(T("Not a web link", "不是网页链接")));
    window.open(args.url, "_blank", "noopener");
    return Promise.resolve({ ok: true });
  }
  if (op === "pick-folder") {
    const p = window.prompt(args.message || TM("Folder on the Mac (e.g. ~/code/app)", "Mac 上的目录（比如 ~/code/app）"), args.path || "");
    return Promise.resolve({ path: (p || "").trim() });
  }
  return null;
}
// The phone's clipboard: navigator.clipboard needs https, which a local address doesn't have; the
// older way works while the tap that asked for it is still being handled.
function localCopy(text) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.cssText = "position:fixed;top:0;left:0;opacity:0;";
  document.body.appendChild(ta);
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
  ta.remove();
  return ok;
}
// A phone without a token, or with one the Mac no longer knows: how to pair it.
function showPairing(why) {
  let box = $("#pairing");
  if (!box) { box = document.createElement("div"); box.id = "pairing"; document.body.appendChild(box); }
  // Asked again by every refresh: leave a link being pasted alone.
  if (!box.hidden && box.innerHTML && (!why || box.dataset.why === why)) return;
  box.dataset.why = why;
  box.innerHTML = `<div class="panel">
    <h2>${TM("Pair this phone with the Mac", "把这台手机和 Mac 配对")}</h2>
    ${why ? `<p class="meta warn">${esc(why)}</p>` : ""}
    <ol>
      <li>${TM("On the Mac, open the board's <b>Settings → Phone access</b> and turn it on.", "在 Mac 上打开看板的 <b>设置 → 手机访问</b>，打开它。")}</li>
      <li>${T("Press <b>Pair a phone</b>, then type the 8-character code shown under the QR code here — or scan the QR code with the camera (that pairs Safari, not a Home Screen app).", "点 <b>配对手机</b>，把二维码下面的 8 位配对码输到这里——或者用相机扫二维码（扫码配对的是 Safari，不是主屏幕上的 App）。")}</li>
    </ol>
    <div class="row"><input id="pair-link" type="text" placeholder="${T("Pairing code, e.g. K7QM-3XPA", "配对码，比如 K7QM-3XPA")}" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false">
      <button class="btn primary" data-action="pair-paste">${T("Pair", "配对")}</button></div>
    <p class="meta warn" id="pair-err" hidden></p></div>`;
  box.hidden = false;
}
// Return in the code box pairs, as the button does.
document.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" && !ev.isComposing && ev.target && ev.target.id === "pair-link") { ev.preventDefault(); pairFromLink(ev.target.value); }
});
// A pairing code as typed: case, spaces and dashes don't matter; O, I and L read as 0, 1, 1
// (RemoteAccess.normalizeCode). Or the whole link, pasted.
function pairingCode(text) {
  const s = String(text || "");
  const m = s.match(/pair=([\w-]+)/);
  if (m) return m[1];
  const c = s.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return /^[0-9A-HJKMNP-TV-Z]{8}$/.test(c) ? c : "";
}
async function pairFromLink(text) {
  const code = pairingCode(text);
  const err = $("#pair-err");
  const fail = (msg) => { if (err) { err.textContent = msg; err.hidden = false; } else toast(msg, true); };
  if (!code) {
    return fail(/^\s*(https?:\/\/|\d+\.\d+\.)/i.test(String(text || ""))
      ? TM("That's the Mac's address, not a pairing code: press Pair a phone on the Mac and type the 8-character code under the QR code.", "这是 Mac 的地址，不是配对码：在 Mac 上点「配对手机」，输入二维码下面的 8 位配对码。")
      : T("A pairing code has 8 letters and digits, like K7QM-3XPA", "配对码是 8 位字母和数字，比如 K7QM-3XPA"));
  }
  if (err) err.hidden = true;
  setRemoteToken("");
  pairingClaim = claimPairing(code);
  if (!(await pairingClaim)) return;
  const box = $("#pairing");
  if (box) box.hidden = true;
  refresh();
  openStream();
}
async function apiJSON(op, args) { return JSON.parse(await api(op, args)); }
// For ops whose reply is an object already (launch) — or JSON text, either way.
async function apiObj(op, args) { const r = await api(op, args); return typeof r === "string" ? JSON.parse(r || "{}") : (r || {}); }

async function act(op, args, ok) {
  try {
    await api(op, args);
    if (ok) toast(ok);
  } catch (e) {
    toast(String(e.message || e), true);
  }
  await refresh();
}

// ------------------------------------------------------------------ helpers
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// A web link's href, escaped: the real address, so text copied from the board pastes with it
// (not the page's own pet://…/board.html#). Clicks still go through data-url — see the guard
// below. Anything but the web or mail gets "#": an href is never a script.
const webHref = (url) => (/^\s*(https?:|mailto:)/i.test(String(url ?? "")) ? esc(String(url).trim()) : "#");
// A link the board opens itself never follows its href: not in this window (the Mac opens web
// links in the browser through data-url; a phone would leave the board), whatever handler
// runs later and however long it takes.
document.addEventListener("click", (ev) => {
  if (ev.target.closest && ev.target.closest("a[data-action]")) ev.preventDefault();
}, true);
// Copying a selection: a link that only stands for something the board does (a file, a heading,
// href="#") would paste as a link to pet://…/board.html#. It goes out as its text; a web link
// keeps its real address.
document.addEventListener("copy", (ev) => {
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount || !ev.clipboardData) return;
  const isLocal = (a) => !/^(https?:|mailto:)/i.test(a.getAttribute("href") || "");
  const box = document.createElement("div");
  let inside = false;   // a selection within one link's text: the browser would copy it as that link
  for (let i = 0; i < sel.rangeCount; i++) {
    const r = sel.getRangeAt(i);
    const at = r.commonAncestorContainer.nodeType === 1 ? r.commonAncestorContainer : r.commonAncestorContainer.parentElement;
    const a = at && at.closest("a");
    if (a && isLocal(a)) inside = true;
    box.appendChild(r.cloneContents());
  }
  const local = [...box.querySelectorAll("a")].filter(isLocal);
  if (!local.length && !inside) return;   // nothing to fix: the browser's own copy, styles and all
  for (const a of local) a.replaceWith(...a.childNodes);
  // What the page only hides with its own styles would show where it is pasted.
  box.querySelectorAll("button, [hidden], [aria-hidden='true'], .feed-msgs:not(.open), svg").forEach((x) => x.remove());
  ev.clipboardData.setData("text/html", box.innerHTML);
  ev.clipboardData.setData("text/plain", sel.toString());
  ev.preventDefault();
});
// The static labels in board.html are English; in Chinese they are set here once (the page
// reloads when the language changes).
if (LANG === "zh") {
  $("#search").placeholder = "筛选任务";
  $("#capture").placeholder = REMOTE ? "记一笔…（回车）" : `记一笔…（${ON_PC ? "Ctrl+" : "⌘"}回车建卡就开工）`;
  $(".capture").title = "记一句话、一个链接或粘贴一张截图；回车后自动分拣（新任务、某个任务的待办或记录、更新某个任务、你的待办），去向在「等你」里看。按 ⌘ 回车（Windows 上是 Ctrl+回车）：建成新任务后马上开 session";
  $("#search").title = "每个页面都筛选：任务按编号、标题、关联、项目；问题和待办也按自己的文字。在项目与职责页，匹配的任务（包括已结束的）列在最上面";
  $("#new-task").textContent = "＋ 新建";
  $('[data-action="open-settings"]').title = "设置：session 怎么开";
  $("#guide").title = "使用说明：HQ 怎么用";
  $("#needs .vhead h1").textContent = "等你处理";
}
function ago(iso) {
  if (!iso) return "";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (isNaN(s)) return "";
  if (s < 90) return T("just now", "刚刚");
  if (s < 3600) return T(`${Math.round(s / 60)}m ago`, `${Math.round(s / 60)} 分钟前`);
  if (s < 86400 * 2) return T(`${Math.round(s / 3600)}h ago`, `${Math.round(s / 3600)} 小时前`);
  return T(`${Math.round(s / 86400)}d ago`, `${Math.round(s / 86400)} 天前`);
}
function toast(msg, bad, undo) {
  const t = $("#toast");
  ui.undoFn = undo || null;
  t.innerHTML = `<span>${esc(msg)}</span>` +
    (undo ? ` <button class="btn small" data-action="undo-toast">${T("Undo", "撤销")}</button>` : "");
  t.className = bad ? "bad" : "";
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; ui.undoFn = null; }, undo ? 8000 : bad ? 6000 : 2200);
}

// A failure with ways on: buttons (data-action, handled like any other) after the message.
function toastWith(msg, buttons) {
  const t = $("#toast");
  ui.undoFn = null;
  t.innerHTML = `<span>${esc(msg)}</span>${buttons}`;
  t.className = "bad with";
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 15000);
}

// Every one-click change that is easy to hit by accident can be taken back.
const RECENT_MS = 60 * 60 * 1000;
const FINISHED_SHOWN = 3;
const STALE_DAYS = 3;       // a todo older than this shows its age in amber   // finished todos shown on a task before they fold
const TODO_STATE = { open: "open", done: "done", dropped: "drop", drop: "drop" };
async function changeTodo(task, i, to, from, text) {
  const label = { done: T("Done", "已完成"), drop: T("Won't do", "不做"), open: T("Reopened", "已恢复") }[to] || to;
  try {
    await api("todo", { task, index: i, state: to, text });
    if (to !== "open") ui.recent = ui.recent.filter((r) => !(r.task === task && r.i === i))
      .concat([{ task, i, text, to, from: TODO_STATE[from] || "open", at: Date.now() }]);
    else ui.recent = ui.recent.filter((r) => !(r.task === task && r.i === i));
    toast(`${label}: ${text}`, false, to === "open" ? null : () => undoTodo(task, i));
  } catch (e) { toast(String(e.message || e), true); }
  await refresh();
}
async function undoTodo(task, i) {
  const r = ui.recent.find((x) => x.task === task && x.i === i);
  ui.recent = ui.recent.filter((x) => x !== r);
  await act("todo", { task, index: i, state: r ? r.from : "open", text: r ? r.text : "" }, T("Undone", "已撤销"));
}
const tasks = () => (ui.board ? ui.board.tasks : []);
// The secretary's own card (hq.json's `secretary`) is its notebook, not a piece of your work: the
// task lists and their counts leave it out. Its asks (its proposals) still show in Needs you, and
// in its window.
const secId = () => (ui.board && ui.board.secretary) || "";
const listed = () => tasks().filter((t) => t.id !== secId());
const taskById = (id) => tasks().find((t) => t.id === id);
const isOpen = (t) => ["waiting-on-me", "blocked", "active"].includes(t.status);
// ---- drafts survive the pet quitting: what you typed, the images you added and the answers you
// picked are kept in localStorage (per machine), and put back when the board loads.
const DRAFTS_KEY = "hq-drafts-v1";
let outboxSeq = 0;   // the outbox's item ids (see send)
(function restoreDrafts() {
  try {
    const d = JSON.parse(localStorage.getItem(DRAFTS_KEY) || "{}");
    Object.assign(ui.drafts, d.drafts || {});
    Object.assign(ui.atts, d.atts || {});
    Object.assign(ui.picks, d.picks || {});
    // Messages that were still in the outbox when the pet quit: never sent by themselves now (it
    // may be much later), but kept for you to send again or take back (for a week). One that was
    // on its way may have gone in. One handed over (tellEnded) goes back to what it came from.
    for (const [sid, list] of Object.entries(d.outbox || {})) {
      const back = (Array.isArray(list) ? list : []).filter((x) => x && x.handed && ["wait", "failed"].includes(x.state));
      ui.handBack = [...(ui.handBack || []), ...back.map((x) => ({ key: x.handed, task: x.task }))];
      const left = (Array.isArray(list) ? list : []).filter((x) => !back.includes(x)).filter((x) => x && x.state !== "sent" && Date.now() - (x.at || 0) < 7 * 86400000).map((x) => Object.assign(x, {
        id: ++outboxSeq, hold: false,
        state: sid !== "secretary" && (x.state === "sending" || x.state === "unsure") ? "unsure" : "failed",
        err: x.err || T("The board restarted before it was sent", "还没发出去看板就重启了") }));
      if (left.length) ui.outbox[sid] = left;
    }
  } catch (e) { /* nothing kept, or storage off */ }
})();
function saveDrafts() {
  clearTimeout(saveDrafts.t);
  saveDrafts.t = setTimeout(() => {
    const drafts = Object.fromEntries(Object.entries(ui.drafts).filter(([, v]) => v !== "" && v != null));
    const atts = Object.fromEntries(Object.entries(ui.atts).filter(([, v]) => v && v.length));
    try { localStorage.setItem(DRAFTS_KEY, JSON.stringify({ drafts, atts, picks: ui.picks, outbox: ui.outbox })); } catch (e) { /* full or off */ }
  }, 300);
}
// Drop what belonged to asks that are no longer open (answered elsewhere, or reopened then closed).
function pruneDrafts() {
  if (!ui.board) return;
  const open = new Set(tasks().flatMap((t) => pendingAsks(t).map((a) => a.id)));
  const gone = (id) => !open.has(id);
  for (const k of Object.keys(ui.drafts)) { const m = /^(?:note|push|opt|optown):(.+)$/.exec(k); if (m && gone(m[1])) delete ui.drafts[k]; }
  for (const k of Object.keys(ui.drafts)) if (/^(?:add)?grant:/.test(k)) delete ui.drafts[k];   // retired standing grants
  for (const k of Object.keys(ui.atts)) { const m = /^ask:(.+)$/.exec(k); if (m && gone(m[1])) delete ui.atts[k]; }
  for (const id of Object.keys(ui.picks)) if (gone(id)) delete ui.picks[id];
  if (ui.optNote) for (const id of [...ui.optNote]) if (gone(id)) ui.optNote.delete(id);
  // A held prompt's own words and plan feedback go once no session is held on it any more
  // (answered in its terminal, or it timed out). Only on a read that has the pet's dots: without
  // the pet there is nothing to tell a held prompt by.
  const dots = Object.values(ui.dots || {});
  if (dots.length) {
    const held = new Set(dots.map((p) => p.promptAsk).filter(Boolean));
    if (ui.modal && ui.modal.ask) held.add(ui.modal.ask);
    for (const k of Object.keys(ui.drafts)) { const m = /^(?:(?:qother|qnote):(.+):\d+|planfb:(.+))$/.exec(k); if (m && !held.has(m[1] || m[2])) delete ui.drafts[k]; }
    if (ui.qaOwn) for (const k of [...ui.qaOwn]) { const m = /^(?:qother|qnote):(.+):\d+$/.exec(k); if (m && !held.has(m[1])) ui.qaOwn.delete(k); }
    if (ui.qaTouched) for (const k of [...ui.qaTouched]) { const m = /^(.+):\d+$/.exec(k); if (m && !held.has(m[1])) ui.qaTouched.delete(k); }
  }
  // The note under a task's asks (extraBox) goes once the task has none open to send it with.
  const asking = new Set(tasks().filter((t) => openAsks(t).length).map((t) => t.id));
  for (const id of [...ui.extraOpen]) if (!asking.has(id)) ui.extraOpen.delete(id);
  // What was written in it moves to the box of the session that asked last (parkExtra).
  for (const k of new Set([...Object.keys(ui.drafts), ...Object.keys(ui.atts)])) {
    const m = /^extra:(.+)$/.exec(k);
    if (!m || asking.has(m[1])) continue;
    const t = taskById(m[1]);
    const last = t && (t.asks || []).filter((a) => a.session).reduce((x, y) => (!x || String(y.ts) > String(x.ts) ? y : x), null);
    parkExtra(takeExtra(k), last && last.session);
  }
}
window.addEventListener("pagehide", () => { clearTimeout(saveDrafts.t); saveDrafts.t = null; try {
  localStorage.setItem(DRAFTS_KEY, JSON.stringify({ drafts: ui.drafts, atts: ui.atts, picks: ui.picks, outbox: ui.outbox })); } catch (e) { /* */ } });

// Open asks you are to answer now; ones put off with "Later" stay open but out of sight until
// they come back (snoozed_until, local time), and pendingAsks counts both.
const isLater = (a) => Boolean(a.snoozed_until) && new Date(a.snoozed_until) > new Date();
const pendingAsks = (t) => (t.asks || []).filter((a) => a.state === "open");
const openAsks = (t) => pendingAsks(t).filter((a) => !isLater(a));
const laterAsks = (t) => pendingAsks(t).filter(isLater);
// When the first of them comes back: "tomorrow", or its date when put off longer (`later until`).
function laterBack(later) {
  const first = new Date(Math.min(...later.map((a) => new Date(a.snoozed_until).getTime())));
  const tomorrow = new Date(); tomorrow.setDate(tomorrow.getDate() + 1);
  if (first.toDateString() === tomorrow.toDateString()) return T("back tomorrow", "明天回来");
  if (first.toDateString() === new Date().toDateString()) return T("back later today", "今天晚些回来");
  return T(`back ${first.toLocaleDateString("en", { month: "short", day: "numeric" })}`, `${first.getMonth() + 1}月${first.getDate()}日回来`);
}
// "2 for later · back tomorrow", and the asks themselves when opened.
function laterLine(t) {
  const later = laterAsks(t);
  if (!later.length) return "";
  const open = ui.showLater.has(t.id);
  return `<button class="btn small ghost later-toggle" data-action="show-later" data-task="${esc(t.id)}"
      title="${T("Questions put off with Later — on the board or in the chat. They come back by themselves (tomorrow, or the day given); open them to answer now", "用“稍后”推迟的问题（看板上或聊天里）。到时会自己回来（明天，或指定的那天）；点开可以现在就回答")}">${open ? T("Hide", "收起") : T(`${later.length} for later · ${laterBack(later)}`, `${later.length} 条稍后再答 · ${laterBack(later)}`)}</button>` +
    (open ? later.map((a) => askCard(t, a)).join("") : "");
}
const liveFor = (id) => ui.sessions.filter((s) => s.task === id);
// The API error that ended a session's last turn (hq reads it from the conversation): it is not running,
// and will not go on by itself. "" while it works or waits on you.
const turnError = (s) => { if (["busy", "waiting"].includes(liveState(s))) return "";
  return s.error !== undefined ? s.error || "" : (s.task && (historyRow(s.task, s.sessionId) || {}).error) || ""; };
// Its turn is over but commands it started (a build, a test run…) are still running under it.
// Not idle: it will have something to say when they finish. (A `claude --bg` session is another
// thing — s.background — and says so with its own tag.)
const bgRunning = (s) => s.state !== "busy" && s.state !== "waiting" && dotClass(s) === "idle bg";
// One word for where a task's live sessions stand, for its row and its Focus card: working beats
// running in the background beats idle.
const liveTag = (live) => {
  if (!live.length) return "";
  const [cls, word] = live.some((x) => x.state === "busy") ? ["", T("working", "在干活")]
    : live.some(bgRunning) ? ["bg", T("in background", "后台在跑")]
    : live.every(turnError) ? ["err", T("stopped on an error", "出错停了")]
    : ["idle", live.length === 1 ? T("idle", "空闲") : T(`${live.length} idle`, `${live.length} 个空闲`)];
  return `<span class="live ${cls}" title="${T("Its live sessions", "它在跑的 session")}">${word}</span>`;
};
// The pet's red dot, on the board: this session finished and you haven't looked yet. Peek, Jump,
// a reply (from here or its terminal) or opening its task with its last reply showing clears it,
// same as in the pet's list. All of them are listed from the status bar's red chip.
const newTag = (sid) => (ui.unread && ui.unread[sid]
  ? `<span class="newtag" title="${T("Finished — not looked at yet. Opening its task, Peek, Jump or a reply clears it.", "干完了一轮，你还没看。打开它的任务、Peek、Jump 或回复它就会消失。")}">${T("new", "新")}</span>` : "");
// A session's dot, drawn exactly as in the pet's list (pet.js dotClass — keep the two in step):
// colour says whether it wants you, shape and motion what it is doing. Sessions the pet doesn't
// list (a `claude --bg` one, say) fall back to their plain state.
function dotClass(s) {
  const p = (ui.dots || {})[s.sessionId];
  if (!p) return s.state === "busy" || s.state === "waiting" ? s.state : "idle";
  if (p.quiet) return "quiet";
  if (p.state === "waiting") return p.asks === "permission" ? "waiting approve" : "waiting reply";
  if (p.state === "busy") return p.agent ? "busy agent" : p.struggle ? "busy struggling" : "busy";
  return p.background ? "idle bg" : "idle";
}
const DOT_TIP = { quiet: T("Gone quiet — nothing heard for a while", "没动静了——有一阵子没有消息"), "waiting approve": T("Waiting for your approval", "等你授权"),
  "waiting reply": T("Waiting for your answer", "等你回答"), "busy agent": T("Waiting on an agent it sent off", "在等它派出去的 agent"),
  "busy struggling": T("Working — the last several calls failed", "在干活——最近几次调用都失败了"), busy: T("Working", "在干活"), "idle bg": T("Turn over — something it started is still running in the background", "这一轮结束了——它启动的东西还在后台跑"), idle: T("Idle", "空闲") };
// A session's status word, as the pet's list says it (pet.js row status — keep in step): what it
// is running, "1 in background", "Answered"… Sessions the pet doesn't list fall back to the state.
function statusWord(s) {
  const p = (ui.dots || {})[s.sessionId];
  if (turnError(s)) return T("Stopped on an error", "出错停了");
  if (!p) return LANG === "zh" ? ({ busy: "在干活", waiting: "等你", idle: "空闲" }[s.state] || s.state || "?") : s.state || "?";
  if (p.state === "waiting") return p.asks === "permission" ? T("Needs approval", "等你授权")
    : p.askKind === "plan" ? T("Plan to approve", "等你批准计划") : T("Awaiting reply", "等你回答");
  if (p.activity) return p.activity;
  if (p.quiet) return T("No recent activity", "最近没有动静");
  if (p.state === "busy") return T("Working", "在干活");
  if (p.background) return T(`${p.background} in background`, `${p.background} 个在后台跑`);
  return p.replied ? T("Answered", "已回复") : T("Idle", "空闲");
}
// How much context a session carries, as the pet's list shows it: tokens, and their share of the
// auto-compact window (ContextBudget) — 100% is "about to compact". Amber from two thirds, red from 80%.
function ctxTag(s) {
  const d = (ui.dots || {})[s.sessionId] || {};
  const p = d.context;
  if (p == null) return "";
  const k = (n) => n >= 999500 ? `${Math.round(n / 1e5) / 10}M` : `${Math.round(n / 1000)}k`;
  const tokens = d.contextTokens ? `${k(d.contextTokens)} · ` : "";
  const title = d.contextTokens ? T(`Context: ${k(d.contextTokens)} of the ${k(d.contextBudget)} auto-compact window — every turn re-sends it`, `上下文：${k(d.contextTokens)}，自动 compact 门槛是 ${k(d.contextBudget)}——每一轮都要重新发送一次`) : T("Context used", "已用上下文");
  return ` · <span class="ctx ${p >= 80 ? "hi" : p >= 67 ? "mid" : ""}" title="${title}">${tokens}${p}% ctx</span>`;
}
// Allow / Deny for a session stuck on a permission prompt — the same answer the pet's alert card
// gives (pet-emit holds the hook open; first answer wins, terminal or here). Shown only while the
// pet can still answer it: the dots carry an askId only while a pet-emit is holding that prompt.
// The text and the askId come from the same snapshot (the pet's dots), and the text is the whole
// command / path / URL / arguments, not the bubble's 48-character phrase.
// Allow takes two clicks, and the second must land on the same prompt: the board rebuilds every few
// seconds and rows can move, so a first click only arms THIS askId ("Allow?"); a click on another
// row's Allow arms that one instead of approving it.
// `narrow`: a Focus card's width — a question's options show without their descriptions.
function approveBar(s, narrow) {
  const p = (ui.dots || {})[s.sessionId];
  if (p && p.state === "waiting" && p.promptAsk) {
    return (ui.approvedPlans && ui.approvedPlans.has(p.promptAsk)) || (ui.qaSent && ui.qaSent.has(p.promptAsk)) ? "" : promptBar(s, p, narrow);
  }
  if (!p || p.state !== "waiting" || p.asks !== "permission" || !p.askId) return "";
  const armed = ui.allowArmed && ui.allowArmed.ask === p.askId;
  const data = `data-session="${esc(s.sessionId)}" data-ask="${esc(p.askId)}"`;
  // Who asks, when it isn't the session itself; then the part to look at (the `rm -rf`), over the whole of it.
  const lead = list(p.approveLead);
  const who = p.asker ? `<div class="ap-who" title="${esc(p.askerType ? T(`A subagent of this session (${p.askerType})`, `这个 session 派出的 subagent（${p.askerType}）`) : T("A subagent of this session", "这个 session 派出的 subagent"))}">${T(`Asked by its subagent “${esc(p.asker)}”`, `它的 subagent「${esc(p.asker)}」在问`)}</div>` : "";
  return `<div class="approve"><div class="ap-head"><span class="ap-k">${T("Approve", "批准")}</span>
      <button class="btn small ${armed ? "armed" : ""}" data-action="decide" data-behavior="allow" ${data}
        title="${armed ? T("Click again to allow it", "再点一下就允许") : T("Allow — click twice", "允许——要点两下")}">${armed ? T("Allow?", "允许？") : T("Allow", "允许")}</button>
      <button class="btn small ghost" data-action="decide" data-behavior="deny" ${data}>${T("Deny", "拒绝")}</button></div>
    ${who}${lead.length ? `<div class="ap-lead"><small>${T("Look at this", "先看这句")}</small>${lead.map((x) => `<code>${esc(x)}</code>`).join("")}${p.approveMore > 0 ? `<small>${T(`and ${p.approveMore} more like it`, `这类的还有 ${p.approveMore} 句`)}</small>` : ""}</div>
      <small class="ap-all">${String(p.approveText).length >= 2000 ? T("The command, its first 2,000 characters", "命令的前 2000 个字符") : T("The whole command", "完整命令")}</small>` : ""}
    <code class="ap-what">${esc(p.approveText || s.waitingOn || T("this tool call", "这次工具调用"))}</code></div>`;
}
// A question menu (AskUserQuestion) or a plan (ExitPlanMode) the session has up in its terminal.
// A question is answered right in the bar (qaBody): every question's options are buttons, and Send
// answers is on once each has a pick or your own words; the dialog (openPrompt, "Open…") shows the
// same picks with each option's description in full. A plan is reviewed in the dialog. The
// pet-emit holding the prompt hands the picks, or the feedback, back to Claude Code; a plan is
// approved by pressing Enter in the terminal (a hook's "allow" is ignored for it). Shown only
// while the pet is holding the prompt (`promptAsk`).
function promptBar(s, p, narrow) {
  const plan = p.askKind === "plan";
  const qs = plan ? null : promptPreview(s.sessionId, p.promptAsk);
  const n = qs ? qs.length : 0;
  const head = `<div class="ap-head"><span class="ap-k">${plan ? T("Plan", "计划") : n > 1 ? T(`Question · ${n}`, `提问 · ${n} 题`) : T("Question", "提问")}</span>
      <button class="btn small ${n ? "ghost" : "primary"}" data-action="open-prompt" data-session="${esc(s.sessionId)}"
        ${n ? `title="${T("Open it in a dialog, with every option's description", "在对话框里打开，看每个选项的说明")}"` : ""}>${plan ? T("Review plan…", "看计划…") : n ? T("Open…", "展开…") : T("Answer…", "回答…")}</button></div>`;
  if (n) return `<div class="approve prompt qform" data-ask="${esc(p.promptAsk)}">${head}${qaBody(s.sessionId, p.promptAsk, qs, narrow)}</div>`;
  // A plan, or a question whose menu hasn't been read yet (promptPreview).
  const what = esc(s.waitingOn || (plan ? T("A plan is ready for your approval", "计划写好了，等你批准") : T("It asked you a question", "它问了你一个问题")));
  return `<div class="approve prompt">${head}<div class="ap-what">${what}</div></div>`;
}
// The picks made for one prompt, by its id: one Set per question. The card's bar, the session
// rows, Peek and the dialog all show the same prompt, so a pick made in one is in all of them.
function qaPicks(ask, n) {
  const all = ui.qaPicks || (ui.qaPicks = new Map());
  if (!all.has(ask)) {
    all.set(ask, Array.from({ length: n }, () => new Set()));
    if (all.size > 20) all.delete(all.keys().next().value);
  }
  return all.get(ask);
}
// How many questions still have neither a pick nor your own words.
const qaLeft = (ask, qs) => qs.filter((q, i) => !qaPicks(ask, qs.length)[i].size && !(draft(promptOtherKey({ ask }, i)) || "").trim() && !qaRecsFor(ask, i, q).length).length;
// An option Claude marked as recommended — "(Recommended)" ends its label, as Claude Code writes
// it, or （推荐）: a question left untouched goes as it. The label goes back exactly as it was.
const REC_LABEL_RE = /\s*[(（]\s*(?:recommended|推荐)\s*[)）]/i;
const qaRecs = (q) => (Array.isArray(q.options) ? q.options : []).filter((o) => o && o.label && REC_LABEL_RE.test(o.label)).map((o) => o.label).slice(0, q.multiSelect ? 99 : 1);
const promptNoteKey = (m, i) => `qnote:${m.ask}:${i}`;
// A pick-any question once touched is exactly its ticks, none ticked included: its first click
// starts from the recommended ticks, and the recommendation no longer stands in after that.
const qaTouched = () => ui.qaTouched || (ui.qaTouched = new Set());
const qaRecsFor = (ask, i, q) => q.multiSelect && qaTouched().has(`${ask}:${i}`) ? [] : qaRecs(q);
// The first click on a pick-any question: its picks start from what was shown ticked.
function qaSeed(ask, i, q, cur) {
  if (!q.multiSelect || qaTouched().has(`${ask}:${i}`)) return;
  if (!cur.size && !(draft(promptOtherKey({ ask }, i)) || "").trim()) qaRecs(q).forEach((l) => cur.add(l));
  qaTouched().add(`${ask}:${i}`);
}
const qaLeftText = (left) => left ? T(`${left} to go`, `还差 ${left} 题`) : T("All answered", "都答好了");
// The questions as buttons: ○/◉ for one choice (a second click takes it back), ☐/☑ for several.
// "Your own words" opens a box under them: for one choice it replaces the pick, for several it
// goes with them. Narrow, the options leave their descriptions out, but for the one picked.
function qaBody(sid, ask, qs, narrow) {
  const picks = qaPicks(ask, qs.length);
  const data = `data-session="${esc(sid)}" data-ask="${esc(ask)}"`;
  const body = qs.map((q, i) => {
    const opts = Array.isArray(q.options) ? q.options.filter((o) => o && o.label) : [];
    const key = promptOtherKey({ ask }, i), nkey = promptNoteKey({ ask }, i);
    const own = draft(key), note = draft(nkey);
    const ownOpen = Boolean(own) || (ui.qaOwn && ui.qaOwn.has(key));
    const noteOpen = Boolean(note) || (ui.qaOwn && ui.qaOwn.has(nkey));
    // Untouched, the recommended option(s) are what goes: drawn dashed, as ticked by default.
    const recs = !picks[i].size && !(own || "").trim() ? qaRecsFor(ask, i, q) : [];
    const chips = opts.map((o) => {
      const on = picks[i].has(o.label) || recs.includes(o.label);
      const rec = REC_LABEL_RE.test(o.label);
      return `<button class="qchip ${picks[i].has(o.label) ? "on" : ""} ${recs.includes(o.label) ? "def" : ""}" data-action="qa-pick" ${data} data-q="${i}" data-label="${esc(o.label)}" ${o.description ? `title="${esc(o.description)}"` : ""}>
        ${q.multiSelect ? (on ? "☑" : "☐") : on ? "◉" : "○"} ${esc(rec ? o.label.replace(REC_LABEL_RE, "").trim() : o.label)}${rec && !narrow ? `<span class="qc-rec">${T("recommended", "推荐")}</span>` : ""}${!narrow && o.description ? `<span class="qc-d">${esc(o.description)}</span>` : ""}</button>`;
    }).join("");
    const picked = narrow && !q.multiSelect ? opts.find((o) => picks[i].has(o.label) && o.description) : null;
    return `<div class="qa-q">
      <div class="qa-t">${q.header && qs.length > 1 ? `<span class="qa-h">${esc(q.header)}</span>` : ""}${esc(q.question || "")}${q.multiSelect ? `<small>${T("pick any", "可多选")}</small>` : ""}</div>
      <div class="qchips">${chips}<button class="qchip own ${ownOpen ? "on" : ""}" data-action="qa-own" ${data} data-q="${i}">✎ ${T("Own words", "自己写")}</button>${noteOpen ? "" : `<button class="qchip own" data-action="qa-note" ${data} data-q="${i}" title="${T("Say a little more with your pick", "选了之后再补充几句")}">＋ ${T("Note", "补充")}</button>`}</div>
      ${picked ? `<div class="qa-d">${esc(picked.description)}</div>` : ""}
      ${ownOpen ? `<textarea class="grow qa-own" rows="1" data-key="${esc(key)}" placeholder="${q.multiSelect ? T("Goes with the ones ticked", "和勾选的一起发") : T("Replaces the pick above", "写了就代替上面的选择")}">${esc(own)}</textarea>` : ""}
      ${noteOpen ? `<textarea class="grow qa-own qa-note" rows="1" data-key="${esc(nkey)}" placeholder="${T("A note sent with your pick — leave it empty to send none", "补充一句，和选的一起发；不写就不发")}">${esc(note)}</textarea>` : ""}
    </div>`;
  }).join("");
  const left = qaLeft(ask, qs);
  const busy = ui.qaBusy && ui.qaBusy.has(ask);
  return `${body}<div class="qa-foot"><span class="qa-left">${qaLeftText(left)}</span>
    <button class="btn small primary" data-action="qa-send" ${data} ${left || busy ? "disabled" : ""}>${T("Send answers", "发送回答")}</button></div>`;
}
// Draws again everything that shows a prompt: the page, and Peek or the dialog when open.
function qaRedraw() {
  render();
  const m = convTop();
  if (m && !m.secretary) drawPeek(false, m);
  else if (ui.modal && ui.modal.type === "prompt") drawPrompt();
}
// Typing your own words doesn't redraw (the cursor would jump): it only clears a one-choice
// question's pick, and turns every copy of the bar's Send on or off.
function qaSync(el) {
  const m = /^qother:(.+):(\d+)$/.exec(el.dataset.key || "");
  if (!m) return;
  const [, ask, i] = m;
  const qs = ui.promptPreview && ui.promptPreview.get(ask);
  if (!qs) return;
  const q = qs[Number(i)] || {};
  if (el.value.trim() && !q.multiSelect && qaPicks(ask, qs.length)[i].size) {
    qaPicks(ask, qs.length)[i].clear();
    document.querySelectorAll(`.qchip[data-action="qa-pick"][data-ask="${CSS.escape(ask)}"][data-q="${i}"]`).forEach((b) => {
      b.classList.remove("on");
      b.firstChild.textContent = b.firstChild.textContent.replace("◉", "○");
      const d = b.closest(".qa-q").querySelector(".qa-d");   // a narrow bar's line for the pick
      if (d) d.remove();
    });
  }
  const [onS, offS] = q.multiSelect ? ["☑", "☐"] : ["◉", "○"];
  const picked = qaPicks(ask, qs.length)[i];
  document.querySelectorAll(`.qchip[data-action="qa-pick"][data-ask="${CSS.escape(ask)}"][data-q="${i}"]`).forEach((b) => {
    if (picked.has(b.dataset.label)) return;
    const def = !el.value.trim() && !picked.size && qaRecsFor(ask, Number(i), q).includes(b.dataset.label);
    b.classList.toggle("def", def);
    b.firstChild.textContent = b.firstChild.textContent.replace(def ? offS : onS, def ? onS : offS);
  });
  const left = qaLeft(ask, qs);
  document.querySelectorAll(`.qform[data-ask="${CSS.escape(ask)}"]`).forEach((bar) => {
    bar.querySelector(".qa-left").textContent = qaLeftText(left);
    bar.querySelector('[data-action="qa-send"]').disabled = Boolean(left) || Boolean(ui.qaBusy && ui.qaBusy.has(ask));
  });
}
// A prompt answered from the board: its bars stay away until the pet's next read says it is gone
// (as an approved plan's do), and what was picked or written for it is dropped.
function qaAnswered(ask) {
  (ui.qaSent ||= new Set()).add(ask);
  if (ui.qaSent.size > 40) ui.qaSent.delete(ui.qaSent.values().next().value);
  if (ui.qaPicks) ui.qaPicks.delete(ask);
  if (ui.qaOwn) for (const k of [...ui.qaOwn]) if (k.includes(ask)) ui.qaOwn.delete(k);
  if (ui.qaTouched) for (const k of [...ui.qaTouched]) if (k.startsWith(`${ask}:`)) ui.qaTouched.delete(k);
  for (const k of Object.keys(ui.drafts)) if (k.includes(ask)) delete ui.drafts[k];
  saveDrafts();
}
// The questions of a held prompt, read once per prompt (the session's dot carries only its id):
// null until they arrive. The redraw then waits like any timed one (holdTimed): a rebuild
// between mousedown and mouseup would lose a click on Answer…. A read that fails (a phone
// waking up, a slow pet-emit) is tried again on a redraw a few seconds later.
function promptPreview(sid, ask) {
  const seen = ui.promptPreview || (ui.promptPreview = new Map());
  if (!ask) return null;
  if (seen.has(ask)) return seen.get(ask);
  seen.set(ask, null);
  if (seen.size > 40) seen.delete(seen.keys().next().value);
  const retry = () => setTimeout(() => {
    if (seen.get(ask) !== null) return;
    seen.delete(ask);
    ui.pendingRender = true;
    flushPending();
  }, 5000);
  apiObj("prompt", { session: sid }).then((d) => {
    if (!d || d.ask !== ask || !Array.isArray(d.questions)) return retry();
    seen.set(ask, d.questions.filter((q) => q && typeof q === "object"));
    ui.pendingRender = true;
    flushPending();
    // Peek's bar too, when it shows this session: its own redraws follow its transcript.
    for (const m of convsOf(sid)) redrawPeek(m);
  }, retry);
  return null;
}

// Hands a held prompt's answers back (pet-emit gives them to Claude Code). True once answered.
async function qaSend(sid, ask) {
  const qs = ui.promptPreview && ui.promptPreview.get(ask);
  const answers = qs && promptAnswers({ questions: qs, ask, picks: qaPicks(ask, qs.length) });
  const busy = ui.qaBusy || (ui.qaBusy = new Set());
  // (Nor while its dialog is sending it.)
  if (!answers || busy.has(ask) || (ui.modal && ui.modal.type === "prompt" && ui.modal.ask === ask && ui.modal.busy)) return false;
  busy.add(ask);
  qaRedraw();
  let ok = false;
  try {
    await api("answer-question", { session: sid, ask, bg: bgOf(sid), answers });
    qaAnswered(ask);
    ok = true;
  } catch (e) {
    toast(String(e.message || e), true);
  }
  busy.delete(ask);
  qaRedraw();
  return ok;
}

async function openPrompt(sid) {
  let d;
  try { d = await apiObj("prompt", { session: sid }); }
  catch (e) { return toast(String(e.message || e), true); }
  const s = ui.sessions.find((x) => x.sessionId === sid);
  ui.modal = { type: "prompt", sid, title: (s && (s.title || s.project)) || sid.slice(0, 8), kind: d.kind, ask: d.ask,
    plan: d.plan || "", questions: Array.isArray(d.questions) ? d.questions.filter((q) => q && typeof q === "object") : [], busy: false };
  // The same picks the bars on the page show (qaPicks): what was ticked there is ticked here.
  ui.modal.picks = qaPicks(d.ask, ui.modal.questions.length);
  drawPrompt();
}
const promptOtherKey = (m, i) => `qother:${m.ask}:${i}`;
const planFeedbackKey = (m) => `planfb:${m.ask}`;
// question text → what goes back: the picked labels (several joined with ", "), and your own
// words after them when you wrote any. Null while a question has neither.
function promptAnswers(m) {
  const out = {};
  for (const [i, q] of m.questions.entries()) {
    const picked = [...(m.picks[i] || [])];
    const own = (draft(promptOtherKey(m, i)) || "").trim();
    let parts = q.multiSelect ? [...picked, ...(own ? [own] : [])] : own ? [own] : picked.slice(0, 1);
    if (!parts.length) parts = qaRecsFor(m.ask, i, q);
    if (!parts.length) return null;
    // A note rides on the answer text: Claude reads it there for certain, one field fewer to trust.
    const note = (draft(promptNoteKey(m, i)) || "").trim();
    out[String(q.question || "")] = parts.join(", ") + (note ? ` — ${note}` : "");
  }
  return Object.keys(out).length ? out : null;
}
function drawPrompt() {
  const m = ui.modal;
  const box = $("#modal");
  const head = `<div class="phead">
      <div><div class="meta">${m.kind === "plan" ? T("Plan to approve", "等你批准的计划") : T("Question to answer", "等你回答的问题")}</div>
        <div class="stitle ctx-title">${esc(m.title)}</div></div>
      <span style="flex:1"></span>
      <button class="btn small ghost" data-action="jump" data-session="${esc(m.sid)}" title="${T("Answer it in its terminal instead", "改去它的终端里回答")}">↗ Jump</button>
      <button class="btn small ghost" data-action="close-modal" title="${T("Close (Esc)", "关闭 (Esc)")}">✕</button>
    </div>`;
  let body, foot;
  if (m.kind === "plan") {
    body = `<div class="md plan-md">${m.plan ? markdown(m.plan) : `<div class="empty">${T("(no plan text)", "（没有计划内容）")}</div>`}</div>`;
    const fb = draft(planFeedbackKey(m));
    foot = `<div class="prompt-foot">
      <textarea class="grow" rows="2" data-key="${esc(planFeedbackKey(m))}" placeholder="${T("What to change — sent back, and it keeps planning", "要改什么——发回给它，它继续规划")}">${esc(fb)}</textarea>
      <div class="row-btns">
        <button class="btn small" data-action="plan-feedback" title="${T("Send it back (⌘Enter)", "发回去（⌘回车）")}" ${m.busy || !fb.trim() ? "disabled" : ""}>${T("Keep planning", "继续规划")}</button>
        <button class="btn small primary" data-action="plan-approve" ${m.busy ? "disabled" : ""} title="${T("Presses Enter in its terminal: the dialog's first option, “Yes”, and it starts", "在它的终端里按回车：选对话框的第一项「Yes」，开始执行")}">${T("Approve", "批准")}</button>
      </div></div>`;
  } else {
    body = m.questions.map((q, i) => {
      const picked = m.picks[i] || new Set();
      // Untouched, the recommended option(s) go, as on the bars: drawn dashed and ticked.
      const recs = !picked.size && !(draft(promptOtherKey(m, i)) || "").trim() ? qaRecsFor(m.ask, i, q) : [];
      const opts = (Array.isArray(q.options) ? q.options : []).map((o) => {
        const on = picked.has(o.label) || recs.includes(o.label);
        return `<button class="qopt ${picked.has(o.label) ? "on" : ""} ${recs.includes(o.label) ? "def" : ""}" data-action="prompt-pick" data-q="${i}" data-label="${esc(o.label)}">
          <span class="qo-l">${q.multiSelect ? (on ? "☑" : "☐") : on ? "◉" : "○"} ${esc(o.label)}</span>
          ${o.description ? `<span class="qo-d">${esc(o.description)}</span>` : ""}</button>`;
      }).join("");
      return `<section class="ctx-sec qblock">
        ${q.header ? `<h4>${esc(q.header)}${q.multiSelect ? T(" · pick any", " · 可多选") : ""}</h4>` : ""}
        <div class="q-text">${esc(q.question || "")}</div>
        <div class="qopts">${opts}</div>
        <input class="q-other" data-key="${esc(promptOtherKey(m, i))}" value="${esc(draft(promptOtherKey(m, i)))}" placeholder="${T("Or in your own words…", "或者自己写…")}">
        <input class="q-other" data-key="${esc(promptNoteKey(m, i))}" value="${esc(draft(promptNoteKey(m, i)))}" placeholder="${T("A note sent with your pick — leave it empty to send none", "补充一句，和选的一起发；不写就不发")}">
      </section>`;
    }).join("");
    foot = `<div class="prompt-foot"><div class="row-btns">
      <button class="btn small primary" data-action="prompt-send" ${m.busy || !promptAnswers(m) ? "disabled" : ""}>${T("Send answers", "发送回答")}</button></div></div>`;
  }
  box.innerHTML = `<div class="panel ppanel prompt-panel" role="dialog" aria-label="${T("Prompt", "提问")}">${head}
    <div class="peek-body">${body}</div>${foot}</div>`;
  box.hidden = false;
}
// The prompt went away (answered in the terminal, or replaced): the dialog has nothing to answer.
function checkPrompt() {
  const m = ui.modal;
  const p = (ui.dots || {})[m.sid];
  if (m.busy || (p && p.promptAsk === m.ask)) return;
  closePeek();
  toast(T("That prompt was answered or closed in its terminal", "这个提问已经在终端里回答或关掉了"));
}
// Typing doesn't redraw the dialog (the cursor would jump); it only turns its buttons on or off.
// Your own words for a single-choice question replace its pick.
function syncPromptButtons(el) {
  const m = ui.modal;
  const other = /^qother:[^:]*:(\d+)$/.exec(el.dataset.key || "");
  if (other && el.value.trim()) {
    const i = Number(other[1]);
    const q = m.questions[i] || {};
    if (!q.multiSelect && m.picks[i] && m.picks[i].size) {
      m.picks[i] = new Set();
      document.querySelectorAll(`#modal .qopt[data-q="${i}"]`).forEach((b) => { b.classList.remove("on"); b.querySelector(".qo-l").textContent = "○ " + b.dataset.label; });
    }
  }
  if (other) {   // own words take the dashed default away, an emptied box brings it back
    const i = Number(other[1]);
    const q = m.questions[i] || {};
    const [onS, offS] = q.multiSelect ? ["☑", "☐"] : ["◉", "○"];
    const picked = m.picks[i] || new Set();
    document.querySelectorAll(`#modal .qopt[data-q="${i}"]`).forEach((b) => {
      if (picked.has(b.dataset.label)) return;
      const def = !el.value.trim() && !picked.size && qaRecsFor(m.ask, i, q).includes(b.dataset.label);
      b.classList.toggle("def", def);
      b.querySelector(".qo-l").textContent = `${def ? onS : offS} ${b.dataset.label}`;
    });
  }
  const send = $("#modal [data-action=prompt-send]");
  if (send) send.disabled = m.busy || !promptAnswers(m);
  const fb = $("#modal [data-action=plan-feedback]");
  if (fb) fb.disabled = m.busy || !(draft(planFeedbackKey(m)) || "").trim();
}
async function promptSubmit(op, args, ok) {
  const m = ui.modal;
  m.busy = true;
  drawPrompt();
  try {
    await api(op, { session: m.sid, ask: m.ask, bg: bgOf(m.sid), ...args });
    // An approved plan's box stays away until the next hook clears it: one Enter per plan.
    if (op === "plan-approve") (ui.approvedPlans ||= new Set()).add(m.ask);
    qaAnswered(m.ask);
    closePeek();
    toast(ok);
  } catch (e) {
    m.busy = false;
    drawPrompt();
    toast(String(e.message || e), true);
  }
  refresh();
}

const dot = (s) => { const c = dotClass(s); return `<span class="dot ${c}" data-dot="${esc(s.sessionId)}" title="${esc(DOT_TIP[c] || c)}"></span>`; };
// A session's status words (and its context, with `ctx`), marked so paintLive can redo them alone.
const swHtml = (s, ctx) => esc(statusWord(s)) + (ctx ? ctxTag(s) : "");
const statusSpan = (s, ctx) => { const h = swHtml(s, ctx); return `<span data-sw="${esc(s.sessionId)}"${ctx ? ` data-ctx="1"` : ""} data-was="${esc(h)}">${h}</span>`; };
// The pet's dots fields that only the dot and the status words show; the rest (its state, a
// prompt to approve, gone quiet…) decide buttons and order, and redraw the page.
const PAINT_ONLY = ["activity", "context", "contextTokens", "contextBudget", "agent", "struggle", "replied"];
function shapeOfDots(dots) {
  const out = {};
  for (const [sid, d] of Object.entries(dots || {})) {
    out[sid] = Object.fromEntries(Object.entries(d || {}).filter(([k]) => !PAINT_ONLY.includes(k)));
  }
  return out;
}
// hq's session records change their updatedAt with every hook a session fires (each tool call).
// The page is keyed on what that time decides — the order sessions show in (newest first), the
// order of the unread list, and whether a session moved in the last two minutes (Active first) —
// not on the time itself; paintLive keeps the "3m ago" words current.
function shapeOfSessions(sessions) {
  const at = (s) => Date.parse(s.updatedAt) || 0;
  const replied = (s) => Date.parse((s.lastReply && s.lastReply.ts) || s.updatedAt) || 0;
  const ids = (xs) => xs.map((x) => x.sessionId);
  return JSON.stringify([
    list(sessions).map((x) => { const { updatedAt, ...rest } = x; return Object.assign(rest, { hot: hotAct(at(x)) === HOT }); }),
    ids(list(sessions).slice().sort((a, b) => at(b) - at(a))),
    ids(list(sessions).slice().sort((a, b) => replied(b) - replied(a))),
  ]);
}
// When a session last did something, as the page shows it ("3m ago"; `short`: "3m").
const sessAgo = (s, short) => { const a = ago(s.updatedAt); return short ? a.replace(" ago", "").replace(/前$/, "") : a; };
const agoSpan = (s, short) => `<span data-sago="${esc(s.sessionId)}"${short ? ` data-short="1"` : ""}>${esc(sessAgo(s, short))}</span>`;
// A refresh that changed nothing the page is built from: redo, where they are, the words that
// change anyway — the dots and status words (what a session is running, its context) and the
// "3m ago"s. No rebuild, so no click lost under the pointer and no box losing its cursor.
function paintLive() {
  paintWatches();
  const byId = new Map(list(ui.sessions).map((s) => [s.sessionId, s]));
  const put = (el, v) => { if (el.textContent !== v) el.textContent = v; };
  document.querySelectorAll("[data-sago]").forEach((el) => { const s = byId.get(el.dataset.sago); if (s) put(el, sessAgo(s, el.dataset.short)); });
  document.querySelectorAll("[data-pago]").forEach((el) => { const at = projectActivity(el.dataset.pago); put(el, at ? ago(new Date(at).toISOString()) : ""); });
  document.querySelectorAll("[data-ago]").forEach((el) => put(el, ago(el.dataset.ago)));
  document.querySelectorAll("[data-dot]").forEach((el) => {
    const s = byId.get(el.dataset.dot);
    if (!s) return;
    const c = dotClass(s);
    if (el.className !== "dot " + c) { el.className = "dot " + c; el.title = DOT_TIP[c] || c; }
  });
  document.querySelectorAll("[data-sw]").forEach((el) => {
    const s = byId.get(el.dataset.sw);
    if (!s) return;
    const html = swHtml(s, el.dataset.ctx);
    if (el.dataset.was !== html) { el.innerHTML = html; el.dataset.was = html; }
  });
}
const draft = (key) => ui.drafts[key] ?? "";
const list = (v) => (Array.isArray(v) ? v : []);

// ------------------------------------------------------------------ data
// The page is rebuilt from data. A rebuild between a button's mousedown and mouseup swaps the
// element under the pointer, and the browser then fires no click at all — which is what "the
// first click sometimes does nothing" was. So: skip rebuilds when nothing changed, and hold a
// timed rebuild while a mouse button is down.
// One read at a time for the timer: over a slow link (Tailscale's relay) a read takes longer than
// the 4 seconds between them, and reads piling up on one another never finish.
// But a read that never answers must not stop the timer for good: past READ_HOLD_MS the timer may
// start another (the Mac gives up on a stuck hq after 15 s; a phone's slow link gets longer). The
// late one still lands if it ever does — readBoard keeps an older read from undoing a newer one.
const READ_HOLD_MS = REMOTE ? 60000 : 25000;
async function refresh(force) {
  ui.reading = (ui.reading || 0) + 1;
  ui.readAt = Date.now();
  let held = true;
  const release = () => { if (held) { held = false; ui.reading--; } };
  const timer = setTimeout(release, READ_HOLD_MS);
  try { return await readBoard(force); } finally {
    clearTimeout(timer); release();
    // A push that came while this read ran may be about a change it missed.
    if (ui.pushQueued && !ui.reading) { ui.pushQueued = false; refresh("timer"); }
  }
}
async function readBoard(force) {
  let sig = null;
  // On a phone over a slow link the first board can take a while: say so, rather than an empty page.
  if (REMOTE && !ui.board && !ui.loadNote) {
    ui.loadNote = setTimeout(() => {
      if (!ui.board && remoteToken()) toast(TM("Loading the board from the Mac… over a slow connection this takes a while", "正在从 Mac 加载看板……网络慢时要等一会儿"));
    }, 3000);
  }
  const readNo = ++ui.readNo;
  try {
    const [boardText, sessionsText, agentsText, unreadText, jobsSig, msgsText] = await Promise.all([api("board"), api("sessions"), api("agents"),
      api("pet").catch(() => "{}"), (ui.mode === "jobs" || ui.mode === "projects") && typeof loadJobs === "function" ? Promise.all([loadJobs(), ui.mode === "jobs" ? loadHelpers() : ""]).then((x) => x.join("\u0001")) : "",
      api("messages").catch(() => null)]);   // not read: what it said last stands (Windows never answers: no page)
    // Reads overlap (a timer's, one after a save); an older one finishing last must not put back
    // what a newer one has already shown.
    if (readNo < ui.readDone) { if (force !== "timer") render(); return; }
    ui.readDone = readNo;
    const pet = JSON.parse(unreadText || "{}");
    // What only a session's dot and status words show (what it is running, its context) changes
    // with every tool call: that repaints those words in place (paintLive), not the whole page.
    const sessions = JSON.parse(sessionsText);
    sig = boardText + "\u0001" + shapeOfSessions(sessions) + "\u0001" + agentsText + "\u0001" + JSON.stringify(Object.assign({}, pet, { dots: shapeOfDots(pet.dots) })) + "\u0001" + jobsSig + "\u0001" + (msgsText ?? ui.msgsText)
      + "\u0001" + dayIn(0);   // a new day brings back what was put off until it
    ui.board = JSON.parse(boardText);
    if (msgsText !== null && typeof takeMessages === "function") { ui.msgsText = msgsText; takeMessages(msgsText, readNo); }   // see messages.js
    for (const [id, p] of Object.entries(ui.statusPending)) {
      if (p.after !== undefined && readNo > p.after) delete ui.statusPending[id];   // read after the save: hq has it
      else { const t = taskById(id); if (t) t.status = p.status; }
    }
    ui.unread = pet.unread || {};
    ui.dots = pet.dots || {};
    ui.usage = pet.usage || null;
    ui.clickTarget = pet.clickTarget || "";   // empty: no pet behind this board (--render-board)
    ui.skin = pet.skin || ui.skin || "cat";    // the secretary wears the pet's face
    ui.secGlance = pet.secretary || null;
    ui.revive = pet.revive || null;            // sessions the network cut off (habits.js)
    if (pet.prefs) takeSharedPrefs(pet.prefs, readNo);
    takePhrases(pet.phrases, readNo);   // not when the read failed: it said nothing about them
    takeSeen(pet.seenCards, readNo);
    absorbOwn(readNo);
    baselineSeen();
    if ($("#pairing")) $("#pairing").hidden = true;
    pruneDrafts();
    ui.sessions = readResting(mergeBackground(sessions, JSON.parse(agentsText || "[]")));
    // (After the sessions: which task a session works on is this read's.)
    if (ui.modal && ui.modal.type === "peek" && !ui.modal.secretary && document.visibilityState === "visible") markPeekSeen(ui.modal.sid);
    $("#error").hidden = true;
  } catch (e) {
    $("#error").textContent = String(e.message || e);
    $("#error").hidden = false;
  }
  if (force !== "timer" || sig === null || sig !== ui.lastSig) {
    ui.lastSig = sig;
    // Only a timed rebuild waits for the mouse button; one you caused shows at once. (A native
    // dropdown's menu swallows the mouseup, so waiting for it could hold the board stale.)
    // Nor while the pointer rests on an Approve box: the row under it must not change while aimed at.
    // Nor while text is selected (a reply you are copying from): the rebuild would drop it.
    if (holdTimed() && force === "timer") ui.pendingRender = true;
    else render();
  } else {
    // Not under a held pointer or a selection, as a rebuild isn't.
    if (!holdTimed()) paintLive();
    flushPending();   // nothing new, but one held back (past a selection's minute) still shows
  }
  if (convTop()) refreshPeek();
  else if (ui.modal && ui.modal.type === "prompt") checkPrompt();
  loadFlags();
  sessionFinishes();
}
window.hqRefresh = refresh;

// The Focus cards' ⚠ lines: `hq status --focus` reads each task's sessions, so it runs once a
// minute (and when the Focus list changes), not on every few-second refresh; it never holds one up.
const FLAGS_EVERY_MS = 60000;
// Text selected on the page (not inside a box: render keeps a box's own selection). A timed redraw
// waits for it to be cleared, but not for more than a minute, so a forgotten one can't freeze the board.
const SELECT_HOLD_MS = 60000;
function textSelected() {
  const sel = window.getSelection();
  return Boolean(sel && !sel.isCollapsed && String(sel).trim());
}
// The button and the Approve box hold it only for a while too: a press whose mouseup never came
// (the window lost the mouse mid-click) or a pointer left resting on an Approve box would
// otherwise hold every timed redraw until the next click — a turn that ended while you were away
// (answering from a phone, say) would not show.
const PRESS_HOLD_MS = 15000, APPROVE_HOLD_MS = 10000;
const holdTimed = () => (ui.pointerDown && Date.now() - (ui.pressAt || 0) < PRESS_HOLD_MS)
  || (ui.overApprove && Date.now() - (ui.movedAt || 0) < APPROVE_HOLD_MS)
  || (textSelected() && Date.now() - (ui.selectSince || Date.now()) < SELECT_HOLD_MS) || dateTyping();
// A date half typed has no value yet: a redraw would empty its box.
function dateTyping() {
  const el = document.activeElement, on = Boolean(el && el.type === "date");
  ui.dateSince = on ? ui.dateSince || Date.now() : 0;
  return on && Date.now() - ui.dateSince < SELECT_HOLD_MS;
}
// The redraw held back, once nothing holds it any more.
function flushPending() {
  if (!ui.pendingRender || holdTimed()) return;
  ui.pendingRender = false;
  setTimeout(render, 0);
}
function showFlags(flags) {
  const key = JSON.stringify(flags);
  if (key === ui.flagsKey) return;
  ui.flags = flags; ui.flagsKey = key;
  // A timed redraw, so it waits for the mouse button, the Approve box and a selection as refresh() does.
  if (holdTimed()) ui.pendingRender = true;
  else render();
}
async function loadFlags() {
  const ids = list(focusState().ids).join(",");
  // One at a time, but one that never answered doesn't hold them off for good.
  if ((ui.flagsLoading && Date.now() - ui.flagsLoading < READ_HOLD_MS) || (Date.now() - ui.flagsAt < FLAGS_EVERY_MS && ids === ui.flagsIds)) return;
  const mine = ui.flagsLoading = Date.now();
  try {
    const r = JSON.parse(await api("status"));
    const flags = {};
    for (const t of list(r.tasks)) if (list(t.flags).length) flags[t.id] = t.flags;
    ui.flagsAt = Date.now(); ui.flagsIds = ids;
    showFlags(flags);
  } catch (e) {
    // An old hq without `status`, or hq failing: no ⚠ rather than stale ones; try again in a minute.
    console.warn("hq status:", e);
    ui.flagsAt = Date.now();
    showFlags({});
  } finally {
    if (ui.flagsLoading === mine) ui.flagsLoading = 0;
  }
}
// From the pet: a click on a session opens its task here (Settings → "Clicking a session on the
// pet opens"), with that session picked out and its conversation open.
window.hqReveal = (id, sid) => refresh().then(() => {
  clearTimeout(ui.hlTimer);   // a second click soon after the last window closed: keep the new pick
  ui.hlSession = sid && id && id !== secId() && taskById(id) ? sid : null;
  if (ui.hlSession) { showInFilter(taskById(id)); return openTaskAt(id, sid); }
  render();
  if (id) revealTask(id);
});

// ------------------------------------------------------------------ render
// Background sessions (claude --bg) have no terminal; `claude agents --json` names them. Mark the
// ones the pet already tracks, and add any it doesn't.
// One whose process has gone to rest between turns has no `status`, only a `state` ("blocked" when its
// last reply left something to you, "done"), and no process: idle (SessionControl.status(of:)).
function agentState(a) {
  const st = String(a.status || a.state || "").toLowerCase();
  if (a.status) return st;
  return ["blocked", "done", "stopped", "failed"].includes(st) && !(a.pid > 1) ? "idle" : st === "blocked" ? "waiting" : "busy";
}
function mergeBackground(sessions, agents) {
  const bg = (Array.isArray(agents) ? agents : []).filter((a) => a.kind === "background");
  const byId = new Map(sessions.map((s) => [s.sessionId, s]));
  for (const a of bg) {
    const s = byId.get(a.sessionId);
    // `claude attach` / `stop` take the short id that `claude agents` prints, not the session id.
    // It runs in no terminal: a handle on its record was inherited from whatever started it
    // (a pet opened from a terminal tab), and typing there would miss it.
    if (s) { s.background = true; s.bgId = a.id; s.terminal = null; s.title = s.title || a.name; continue; }
    sessions.push({ sessionId: a.sessionId, title: a.name, cwd: a.cwd, project: (a.cwd || "").split("/").pop(), task: a.task || null,
                    state: agentState(a), resting: agentState(a) === "idle", updatedAt: a.startedAt ? new Date(a.startedAt).toISOString() : null,
                    terminal: null, background: true, bgId: a.id, lastText: "" });
  }
  return sessions;
}
// One at rest has no process, so hq says nothing of when it last spoke, nor of an error that stopped it:
// its task's history does, read once each time it comes to rest.
function readResting(sessions) {
  const was = ui.rested || new Set();
  ui.rested = new Set(sessions.filter((s) => s.resting && s.task).map((s) => s.sessionId));
  for (const s of sessions.filter((x) => ui.rested.has(x.sessionId))) {
    if (!was.has(s.sessionId)) delete ui.history[s.task];
    if (!ui.history[s.task]) ensureHistory(s.task);
    s.updatedAt = (historyRow(s.task, s.sessionId) || {}).lastAt || null;
  }
  return sessions;
}

// Where "New session" opens: the user's choice, else the terminal most sessions run in.
// On Windows (window.PET_OS, set by its board window) "terminal" is a Windows Terminal tab, and
// there is no iTerm2.
const PLACES = window.PET_OS === "windows"
  ? { orca: "Orca", terminal: "Windows Terminal", bg: T("Background", "后台") }
  : { orca: "Orca", iterm2: "iTerm2", terminal: "Terminal", bg: T("Background", "后台") };
// Sessions the board starts or resumes skip Claude Code's permission prompts — the user's choice,
// remembered; off unless ticked.
const skipPerms = () => pref("hq-skip-perms", "0") === "1";
// Stay on the board: a session the board starts or resumes opens its terminal tab in the
// background, and its conversation window opens here instead — carry on from the board.
// On a phone it is on unless turned off: there, the conversation is the only window onto a session.
const stayOnBoard = () => pref("hq-stay", REMOTE ? "1" : "0") === "1";
function launchOptions() {
  return `<label class="skipperm" title="${T("Start and resume sessions with --dangerously-skip-permissions: Claude won't stop to ask before running commands or editing files", "新开和续上的 session 带 --dangerously-skip-permissions：Claude 跑命令、改文件前不再停下来问")}">
    <input type="checkbox" data-action="skip-perms" ${skipPerms() ? "checked" : ""}> ${T("skip permissions", "跳过权限确认")}</label>
    <label class="skipperm" title="${T("Open the session's terminal tab in the background and keep working here, in its conversation window", "终端标签页在后台打开，留在这里、在它的对话窗口里接着干")}">
    <input type="checkbox" data-action="stay-board" ${stayOnBoard() ? "checked" : ""}> ${T("stay on board", "留在看板上")}</label>`;
}
// After starting or resuming a session with "stay on board": its conversation window, which
// fills in as the session comes up.
function stayWith(sid, title, task) {
  if (!stayOnBoard() || !sid) return;
  openPeek(sid, null, { starting: true, title, task });
}
// ---- earlier sessions of a task, to resume one (hq history). Fetched when shown, kept a minute.
const HISTORY_MS = 60 * 1000;
function ensureHistory(taskId) {
  const h = ui.history[taskId];
  if ((h && Date.now() - h.at < HISTORY_MS) || ui.historyLoading.has(taskId)) return;
  ui.historyLoading.add(taskId);
  apiJSON("history", { task: taskId })
    .then((rows) => { ui.history[taskId] = { at: Date.now(), rows: Array.isArray(rows) ? rows : [] }; })
    .catch(() => { ui.history[taskId] = { at: Date.now(), rows: [] }; })
    .finally(() => { ui.historyLoading.delete(taskId); render(); });
}
// Ended sessions of a task, newest first (a live one is listed with the live sessions instead).
// Live is what the sessions list says now, not what the history read said up to a minute ago: a
// session just stopped from here (or closed in its terminal) was missing from both lists until
// that read expired — no Resume for it. Such a row also brings the read forward, for its last words.
function earlierSessions(t) {
  ensureHistory(t.id);
  const live = new Set(ui.sessions.map((s) => s.sessionId));
  const h = ui.history[t.id];
  const rows = (h || {}).rows || [];
  if (h && Date.now() - h.at > 5000 && rows.some((r) => r.live && !live.has(r.sessionId))) {
    h.at = 0;
    ensureHistory(t.id);
  }
  return rows.filter((r) => !live.has(r.sessionId));
}
// ---- Resume opens a session in the terminal it last used (T-145): the one picked for it on the
// board (▾), else the one it last ran in (the pet's hook records it; hq history's `terminal`), else
// where new sessions open. Windows Terminal's kind is "wt".
const KIND_PLACE = { orca: "orca", iterm2: "iterm2", terminal: "terminal", wt: "terminal" };
function resumePicks() {
  try { const m = JSON.parse(pref("hq-resume-term", "{}")); return m && typeof m === "object" && !Array.isArray(m) ? m : {}; } catch (e) { return {}; }
}
// Kept for the 300 sessions picked most recently.
function rememberResume(sid, place) {
  const m = resumePicks();
  delete m[sid];
  m[sid] = place;
  const keys = Object.keys(m);
  for (const k of keys.slice(0, Math.max(0, keys.length - 300))) delete m[k];
  savePref("hq-resume-term", JSON.stringify(m));
}
function resumePlace(r) {
  const picked = resumePicks()[r.sessionId];
  if (picked && picked !== "bg" && PLACES[picked]) return { place: picked, why: T("picked for it last time", "上次给它选的") };
  const ran = KIND_PLACE[r.terminal];
  if (ran && PLACES[ran]) return { place: ran, why: T("where it last ran", "它上次跑在这里") };
  const p = launchPlace();
  return { place: p === "bg" ? "terminal" : p, why: T("where new sessions open", "新 session 默认开在这里") };
}
// An ended session of a task that a message can bring back (`claude --resume`, with the message):
// what Resume needs to know, or null. Not one that is running, nor one not (yet) in the task's history.
function resumeFor(sid, task) {
  if (!sid || sid === SEC || !task || !taskById(task) || ui.sessions.some((s) => s.sessionId === sid)) return null;
  const r = historyRow(task, sid);
  return r ? { task, dir: r.cwd || "", name: r.title || "", place: resumePlace(r).place } : null;
}
const historyRow = (task, sid) => (((ui.history[task] || {}).rows) || []).find((r) => r.sessionId === sid);
const resumeTip = (r) => {
  const { place, why } = resumePlace(r);
  return T(`Resume it: claude --resume in ${r.cwd || "its directory"}${skipPerms() ? " (skipping permissions)" : ""}, in ${PLACES[place]} (${why}) — ▾ for another terminal`,
    `续上它：在 ${r.cwd || "它原来的目录"} 里 claude --resume${skipPerms() ? "（跳过权限确认）" : ""}，开在 ${PLACES[place]}（${why}）——▾ 换个终端`);
};
// ↻ Resume · <terminal> ▾ — the menu resumes it in the terminal clicked and remembers that.
// `go` is the small kind on a board card. Each drawing of a row gets its own menu key.
function resumeSplit(t, r, kind, extraTip = "") {
  const key = `${kind}|${t.id}|${r.sessionId}`;
  const open = ui.resumeMenu === key;
  const { place } = resumePlace(r);
  const busy = ui.resuming.has(r.sessionId);
  const data = `data-task="${esc(t.id)}" data-session="${esc(r.sessionId)}" data-dir="${esc(r.cwd || "")}" data-name="${esc(r.title || "")}"`;
  const b = kind === "go" ? "go" : "btn small";
  const ran = KIND_PLACE[r.terminal];
  return `<span class="rsplit">
    <button class="${b}" data-action="resume" ${data} data-place="${esc(place)}" title="${esc(resumeTip(r) + extraTip)}" ${busy ? "disabled" : ""}>${kind === "go" ? "Resume" : "↻ Resume"}<span class="rwhere"> · ${esc(PLACES[place])}</span></button><button class="${b} caret-btn ${open ? "on" : ""}" data-action="resume-menu" data-key="${esc(key)}" title="${T("Resume it in another terminal", "换个终端续上")}" aria-haspopup="menu" aria-expanded="${open}" ${busy ? "disabled" : ""}>▾</button>
    ${open ? `<div class="menu" role="menu"><div class="mh">${T("Resume it in", "在哪里续上")}</div>
      ${Object.entries(PLACES).filter(([k]) => k !== "bg").map(([k, v]) => `<button class="mitem" role="menuitem" data-action="resume" ${data} data-where="${k}" data-pick="1"><span class="tick">${k === place ? "✓" : ""}</span>${esc(v)}${k === ran ? `<span class="why">${T("last ran here", "上次跑在这里")}</span>` : ""}</button>`).join("")}
      <div class="mf">${T("It resumes there now, and opens there next time too", "选了就在那里续上，这个 session 以后也默认开在那里")}</div></div>` : ""}
  </span>`;
}
// Resuming elsewhere while Orca keeps the session in a sleeping tab: Orca would resume it there
// too once that workspace opens. Asked in its own small window: close that tab first, or go back
// to Orca.
function drawOrcaAsk() {
  const box = $("#confirm");
  const a = ui.orcaAsk;
  if (!a) return closeOrcaAsk();
  const data = `data-task="${esc(a.task)}" data-session="${esc(a.session)}" data-dir="${esc(a.dir || "")}" data-name="${esc(a.name || "")}" data-trust="${esc(a.trust || "")}"`;
  const to = esc(PLACES[a.where]);
  box.innerHTML = `<div class="panel" role="dialog" aria-label="${T("A sleeping tab in Orca", "Orca 里的休眠标签页")}">
    <div class="stitle">${T(`${esc(a.name || a.session.slice(0, 8))} still has a sleeping tab in Orca`, `「${esc(a.name || a.session.slice(0, 8))}」在 Orca 里还有一个休眠的标签页`)}</div>
    <div class="meta">${T(`Once you open that workspace in Orca, Orca resumes the session there by itself — beside the one in ${to}, both writing the same conversation. Closing it opens that workspace in Orca first (its other sleeping tabs wake up too), then closes this session's tab.`,
      `改在 ${to} 续上后，下次在 Orca 里打开那个工作区，Orca 会在那里自己再续上一份，两份会同时写同一段对话。关掉它时会先在 Orca 里打开那个工作区（里面别的休眠标签页也会醒来），再关掉这个 session 的标签页。`)}</div>
    <div class="row cf-btns"><button class="btn ghost" data-action="orca-ask-cancel">${T("Cancel", "取消")}</button>
      <button class="btn" data-action="resume" ${data} data-where="orca" data-pick="1">${T("Resume in Orca instead", "回 Orca 续上")}</button>
      <button class="btn primary" data-action="resume" ${data} data-where="${esc(a.where)}" data-pick="${a.pick ? "1" : ""}" data-close-orca="1">${T(`Close it, resume in ${to}`, `关掉它，在 ${to} 续上`)}</button></div>
  </div>`;
  box.hidden = false;
  box.dataset.ask = "orca";
  box.querySelector("[data-action=orca-ask-cancel]").focus();
}
// The box is shared with the finish question (drawFinishAsk): only ever one of them is up.
// A message that was waiting on the answer (pumpResume) goes back to "not sent" unless the
// answer is a Resume (`answered`).
function closeOrcaAsk(answered) {
  const a = ui.orcaAsk;
  ui.orcaAsk = null;
  if (a && !answered) obHeld(a.session, T("not resumed", "没有恢复"));
  const box = $("#confirm");
  if (box.dataset.ask === "orca") { box.hidden = true; box.innerHTML = ""; delete box.dataset.ask; }
}
// ---- a folder Claude Code doesn't trust yet
// Claude Code asks about a new folder before anything else, with No selected, and a background
// session just fails there. So the Mac starts nothing in one and says `untrusted`; this asks, and
// sends the same request again with the answer. Everything that starts a session goes through here.
// Answers what the request did, or { cancelled } when nothing was started (`busy`: another question
// was up). `args.trust` "terminal": answered already, before a question about its Orca tab.
async function startSession(op, args, call = apiObj) {
  const there = async (a) => {
    const where = a.where === "bg" ? "terminal" : a.where;
    return { ...await call(op, { ...a, trust: "terminal", where, focus: true }), answerIn: PLACES[where] };
  };
  if (args.trust === "terminal") return there(args);
  const r = await call(op, args);
  if (!r || !r.untrusted) return r;
  if (questionUp()) {
    toast(T("Answer the question on screen first, then try again", "先回答屏幕上的问题，再试一次"), true);
    return { cancelled: true, busy: true };
  }
  const pick = await askTrust(r, REMOTE || !args.where);   // no place to pick: it only runs in the background
  if (!pick) return { cancelled: true };
  return pick === "yes" ? call(op, { ...args, trust: "yes", folder: r.folder }) : there(args);
}
const questionUp = () => Boolean(ui.finishAsk || ui.orcaAsk || ui.closeAsk || ui.trustAsk || ui.wtAsk);
const ANSWER_THERE = (r) => T(`Answer Claude Code's question in ${r.answerIn}: pick Yes (No is selected)`, `去 ${r.answerIn} 里回答 Claude Code 的提问：选 Yes（默认选中的是 No）`);
function askTrust(r, noTerminal) {
  const box = $("#confirm");
  const title = r.home ? T("The home folder can only be confirmed in the terminal", "主目录只能在终端里确认") : T("Trust this folder and start the session?", "信任这个目录，再开 session？");
  const why = r.home
    ? T("Claude Code doesn't normally keep trust in the home folder: it asks there every time. A folder of its own suits this better.", "Claude Code 一般不会记住对主目录的信任，每次都要在终端里选。建议换一个具体的目录。")
    : T("Claude Code asks once about a folder it hasn't worked in: the settings and hooks in it can run code without asking. Only trust what you know.", "Claude Code 第一次进一个目录要你确认：里面的设置和 hooks 可以不经询问就运行代码。只信任你认识的内容。") + T(" ", "") +
      (r.repo ? T("It won't ask again anywhere in this repository, its worktrees included.", "信任后，这个仓库的子目录和 worktree 也不再问。") : T("It won't ask again in the folders inside it either.", "信任后，它的子目录也不再问。"));
  box.innerHTML = `<div class="panel tr-panel" role="dialog" aria-label="${esc(title)}">
    <div class="stitle">${esc(title)}</div>
    <div class="tr-path">${esc(tildePath(r.folder))}</div>
    <div class="meta">${esc(why)}</div>
    <div class="row cf-btns"><button class="btn ghost" data-action="trust-pick" data-pick="">${T("Cancel", "取消")}</button>
      ${noTerminal ? "" : `<button class="btn ${r.home ? "primary" : ""}" data-action="trust-pick" data-pick="terminal">${T("Answer in the terminal", "去终端里确认")}</button>`}
      ${r.home ? "" : `<button class="btn primary" data-action="trust-pick" data-pick="yes">${T("Trust and start", "信任并启动")}</button>`}</div>
  </div>`;
  box.hidden = false;
  box.dataset.ask = "trust";
  box.querySelector("[data-pick='']").focus();
  return new Promise((ok) => { ui.trustAsk = ok; });
}
function closeTrustAsk(pick) {
  const ok = ui.trustAsk;
  ui.trustAsk = null;
  const box = $("#confirm");
  if (box.dataset.ask === "trust") { box.hidden = true; box.innerHTML = ""; delete box.dataset.ask; }
  if (ok) ok(pick || null);
}
function earlierList(t) {
  const rows = earlierSessions(t);
  if (!rows.length) return "";
  const shown = ui.histAll.has(t.id) ? rows : rows.slice(0, 3);
  return `<div class="meta past-h">${T("Earlier sessions", "以前的 session")}</div>` + shown.map((r) => `<div class="bsess past">
      <span class="dot idle"></span>
      <div style="flex:1;min-width:0"><div class="stitle">${esc(r.title || r.sessionId.slice(0, 8))}</div>
        <div class="meta">${T("ended", "已结束")} · ${ago(r.lastAt)}${r.lastText ? " · " + esc(r.lastText.slice(0, 90)) : ""}</div></div>
      <div class="icons">
        <button class="icon" data-action="peek" data-session="${esc(r.sessionId)}" title="${T("Read its conversation", "看它的对话")}">${ICON.peek}</button>
        ${resumeSplit(t, r, "row")}
        <button class="icon" data-confirm="${T("Remove?", "移除？")}" data-action="forget-session" data-task="${esc(t.id)}" data-session="${esc(r.sessionId)}" title="${T("Remove it from this task's sessions (the conversation itself is kept)", "从这个任务的 session 列表里去掉（对话本身保留）")}">✕</button>
      </div></div>`).join("") +
    (rows.length > 3 ? `<button class="btn small ghost" data-action="hist-all" data-task="${esc(t.id)}">${ui.histAll.has(t.id) ? T("Show fewer", "收起") : T(`Show all ${rows.length}`, `显示全部 ${rows.length} 个`)}</button>` : "");
}
function launchPlace() {
  const saved = pref("hq-launch", "");
  if (PLACES[saved]) return saved;
  const counts = {};
  for (const s of ui.sessions) { const k = s.terminal && s.terminal.kind; if ((k === "orca" || k === "iterm2") && PLACES[k]) counts[k] = (counts[k] || 0) + 1; }
  return Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || "terminal";
}
function launchDir(t) {
  const w = list(t.workdirs)[0];
  if (w) return w;
  const pr = projects().find((p) => p.name === t.project);
  return pr && pr.paths[0] ? pr.paths[0] : "";
}
// A task with no folder yet (made on the board or from a quick note, no session bound): ask for
// one, keep it on the card, and start there. "" when the picker is cancelled.
async function ensureLaunchDir(t) {
  const have = launchDir(t);
  if (have) return have;
  const r = await apiObj("pick-folder", { path: "", message: T(`${t.id} has no folder yet — pick the one its sessions should start in`, `${t.id} 还没有目录——选一个 session 要开在里面的目录`) });
  if (!r.path) return "";
  // Start there even if it can't be kept (an older hq without `workdir`): launch expands the ~.
  try { await api("workdir", { action: "add", task: t.id, path: r.path }); } catch (e) { toast(String(e.message || e), true); return r.path; }
  await refresh();
  return launchDir(taskById(t.id) || t) || r.path;
}
// ---- "▶ Do it" on an @claude todo: hand it to the task's live session, or start one for it.
const DO_PROMPT = (t, text) => `This session works on HQ task ${t.id}: ${t.title}. Read the task card, then do this todo from it: "${text}". Tick it on the card when it's done, or say what is blocking it.`;
const HANDED_MS = 30 * 60 * 1000;   // how long a handed-over todo says so
function doItButton(t, x) {
  if (x.state !== "open" || x.owner !== "claude") return "";
  const key = `${t.id}|${x.text}`;
  const h = ui.handed[key];
  if (ui.handing.has(key)) return `<button class="btn small ghost doit" disabled>${T("Handing…", "交接中…")}</button>`;
  if (h && Date.now() - h.at < HANDED_MS) {
    return `<button class="btn small ghost doit" title="${esc(T(`Handed to ${h.to} ${ago(new Date(h.at).toISOString())} — click to hand it over again`, `${ago(new Date(h.at).toISOString())}交给了 ${h.to}——再点一下会再交一次`))}" data-action="do-todo" data-task="${esc(t.id)}" data-text="${esc(x.text)}">✓ ${esc(h.to.length > 18 ? h.to.slice(0, 18) + "…" : h.to)}</button>`;
  }
  const s = doTarget(t);
  const held = !s && doBlocked(t);
  const tip = s ? T(`Send it to ${s.title || s.project} as a message${s.state === "busy" ? " (busy — it will queue)" : ""}`, `作为一条消息发给 ${s.title || s.project}${s.state === "busy" ? "（正忙——会排队）" : ""}`)
    : held ? `${held.title || held.project}: ${ON_PROMPT()}`
    : T("No session on this task can take a message — start one that does this todo", "这个任务没有能收消息的 session——新开一个来做这条待办");
  return `<button class="btn small doit" title="${esc(tip)}" data-action="do-todo" data-task="${esc(t.id)}" data-text="${esc(x.text)}">▶ ${T("Do it", "去做")}</button>`;
}
// The live session to hand a task's todo to: one the board can type into, most recently active first.
function doTarget(t) {
  return liveFor(t.id).filter(canSendNow)
    .sort((a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")))[0] || null;
}
// A session on the task that could take the todo but is stopped on a prompt: the todo waits for
// it rather than going to a second, new session.
const doBlocked = (t) => liveFor(t.id).filter(canMessage).find(onPrompt) || null;
// Types a message into a session, answering { unsure, error } when no turn was seen to start or the
// Mac gave no answer: it may well be there, so it counts as given. Sending it again could deliver it
// twice. Only what surely didn't go in throws.
const sendOnce = (s, text, queue) => apiObj("send", { session: s.sessionId, text, queue, outbox: true, ...sendExtra(s) })
  .catch((e) => { if (e.lost) return { unsure: true, error: String(e.message || e) }; throw e; });

// Hand a task something to do: as a message to its live session (queued when it is busy), or
// to a new session started the way "New session" would, when none can take one. Nothing goes to
// a session stopped on a prompt. `key` marks the button that asked, so it can say who got it.
// `resume`: when all its sessions have ended, the last one is resumed with the message (tellEnded):
// it knows what was done. Returns who has it, { session, started: a new one }, or nothing when nobody does.
async function handOff(t, key, message, prompt, started, resume) {
  if (!t || ui.handing.has(key)) return;
  let got, last;
  ui.handing.add(key);
  render();
  try {
    if (resume && !doTarget(t) && !doBlocked(t)) last = await lastEnded(t);
    const s = doTarget(t);
    if (s) {
      const busy = s.state === "busy";
      const r = await sendOnce(s, message, busy);
      got = { session: s.sessionId };
      ui.handed[key] = { to: s.title || s.project, at: Date.now() };
      if (r.unsure) return toast(T(`May not have gone in: ${r.error || ""}`, `可能没提交：${r.error || ""}`), true), got;
      toast(T(`${busy ? "Queued for" : "Sent to"} ${s.title || s.project}`, `${busy ? "已排队发给" : "已发给"} ${s.title || s.project}`));
    } else if (doBlocked(t)) {
      throw new Error(`${doBlocked(t).title || doBlocked(t).project}: ${ON_PROMPT()}`);
    } else if (last) {
      got = await tellEnded(t, last.sessionId, message, key);
      if (got) ui.handed[key] = { to: last.title || last.sessionId.slice(0, 8), at: Date.now() };
    } else {
      const dir = await ensureLaunchDir(t);
      if (!dir) return toast(T("No folder picked — the session needs one to start in", "没有选目录——session 得有个目录才能开"));
      const place = launchPlace();
      const r = await startSession("launch", { task: t.id, title: t.title, dir, where: place, prompt, skip: skipPerms(), focus: !stayOnBoard() })
        .catch((e) => { if (e.lost) return { lost: String(e.message || e) }; throw e; });
      if (r && r.cancelled) return;
      if (r && r.lost) return toast(T(`A session may have started: ${r.lost}`, `session 可能已经开了：${r.lost}`), true), { started: true };
      got = { session: r && r.session, started: true };
      stayWith(r && r.session, `${t.id} ${t.title}`, t.id);
      ui.handed[key] = { to: T("a new session", "新 session"), at: Date.now() };
      toast(r && r.answerIn ? ANSWER_THERE(r) : started(PLACES[place]));
      setTimeout(() => refresh(), 2500);
    }
  } catch (e) { toast(String(e.message || e), true); }
  finally { ui.handing.delete(key); render(); }
  return got;
}
// "New session" / "▶ Start" on a task. `look`: it only reports, and waits.
async function launchTask(id, look) {
  ui.launchMenu = null;
  const t = taskById(id);
  // Locked from the click until the board has had time to show the new session: a second click
  // would start another one on the task.
  if (!t || ui.launching.has(t.id)) return;
  ui.launching.add(t.id);
  render();
  const free = () => { ui.launching.delete(t.id); render(); };
  let dir = "";
  try { dir = await ensureLaunchDir(t); } catch (e) { free(); return toast(String(e.message || e), true); }
  if (!dir) return free(), toast(T("No folder picked — the session needs one to start in", "没有选目录——session 得有个目录才能开"));
  const place = launchPlace();
  const does = startsNow(t) && !look ? T("it reads the card and does the next step", "它会读任务卡，直接做下一步") : T("it reads the card and reports", "它会读任务卡并汇报");
  try {
    const r = await startSession("launch", { task: t.id, title: t.title, dir, where: place, prompt: LAUNCH_PROMPT(t, look), skip: skipPerms(), focus: !stayOnBoard() });
    if (r.cancelled) return free();
    toast(r.answerIn ? ANSWER_THERE(r) : place === "bg" ? T(`Started in the background on ${t.id} — Peek or Attach from its card`, `已在后台为 ${t.id} 开了 session——可从任务卡上 Peek 或 Attach`)
      : stayOnBoard() ? T(`Started on ${t.id} — ${does}`, `已为 ${t.id} 开了 session——${does}`) : T(`Started in ${PLACES[place]} on ${t.id} — ${does}`, `已在 ${PLACES[place]} 里为 ${t.id} 开了 session——${does}`));
    stayWith(r && r.session, `${t.id} ${t.title}`, t.id);
  } catch (e) {
    if (!e.lost) { free(); setTimeout(() => refresh(), 2500); return toast(String(e.message || e), true); }
    toast(T(`A session may have started: ${e.message || e}`, `session 可能已经开了：${e.message || e}`), true);
  }
  setTimeout(async () => { try { await refresh(); } finally { free(); } }, 2500);
}
function doTodo(taskId, text) {
  const t = taskById(taskId);
  // Brought up on its day too: the session that gets it here isn't told of it a second time.
  const due = t && list(t.watch).find((w) => w.kind === "day" && untold(w) && w.name === text);
  const told = (got) => { if (got && due) watchTold(got.session || "", { watch: [due.event.id], task: taskId }); return got; };
  return handOff(t, `${taskId}|${text}`,
    `[HQ board] Please do this todo on ${taskId}'s card now: "${text}". Tick it on the card when it's done, or say what is blocking it.`,
    t && DO_PROMPT(t, text),
    (place) => T(`Started a session on ${taskId} (${place}) to do it`, `已在 ${taskId} 上新开一个 session（${place}）去做`)).then(told);
}

// ---- "Tidy todos": have the task's session check its open @claude todos against how things
// stand now, and tick or drop each in its hq-update. Same hand-off as Do it.
const TIDY_ASK = "check each against how things stand now (PR merged? cluster deleted? run finished?) and, in your hq-update, tick the finished ones with `done: <text>` and drop the obsolete ones with `drop: <text>`, the text copied exactly from the card. Leave the ones still to do open and don't start on them now.";
const TIDY_PROMPT = (t) => `This session works on HQ task ${t.id}: ${t.title}. Read the task card, then tidy its open @claude todos: ${TIDY_ASK}`;
const claudeOpenTodos = (t) => t.todos.filter((x) => x.state === "open" && x.owner === "claude");
// The list itself goes with the message: a running session only has the one it was given at start
// (maybe compacted away since), and a `done:` whose text doesn't match fails the whole hq-update.
// Same cap as hq's SessionStart list: the newest 20 that fit in 2000 characters.
function tidyList(t) {
  const items = claudeOpenTodos(t);
  const shown = [];
  let used = 0;
  for (const x of items.slice().reverse()) {
    if (shown.length >= 20 || (shown.length && used + x.text.length > 2000)) break;
    shown.unshift(x);
    used += x.text.length;
  }
  const more = items.length - shown.length;
  return `The open @claude todos (${items.length}), text exactly as on the card:\n` + shown.map((x) => `- ${x.text}`).join("\n")
    + (more ? `\n- … ${more} older ones not shown — read the card's todo section` : "");
}
function tidyButton(t) {
  const n = claudeOpenTodos(t).length;
  if (!n) return "";
  const key = `${t.id}|tidy`;
  const h = ui.handed[key];
  if (ui.handing.has(key)) return `<button class="btn small ghost tidy" disabled>${T("Handing…", "交接中…")}</button>`;
  if (h && Date.now() - h.at < HANDED_MS) {
    return `<button class="btn small ghost tidy" title="${esc(T(`Handed to ${h.to} ${ago(new Date(h.at).toISOString())} — click to hand it over again`, `${ago(new Date(h.at).toISOString())}交给了 ${h.to}——再点一下会再交一次`))}" data-action="tidy-todos" data-task="${esc(t.id)}">✓ ${esc(h.to.length > 18 ? h.to.slice(0, 18) + "…" : h.to)}</button>`;
  }
  const s = doTarget(t);
  const held = !s && doBlocked(t);
  const what = T(`check Claude's ${n} open todo${n === 1 ? "" : "s"} against how things stand now and tick or drop each`, `对照现状检查 Claude 的 ${n} 条未完成待办，逐条勾掉或不做`);
  const tip = s ? T(`Ask ${s.title || s.project} to ${what}${s.state === "busy" ? " (busy — it will queue)" : ""}`, `让 ${s.title || s.project} ${what}${s.state === "busy" ? "（正忙——会排队）" : ""}`)
    : held ? `${held.title || held.project}: ${ON_PROMPT()}`
    : T(`No session on this task can take a message — start one to ${what}`, `这个任务没有能收消息的 session——新开一个来${what}`);
  return `<button class="btn small ghost tidy" title="${esc(tip)}" data-action="tidy-todos" data-task="${esc(t.id)}">${T("Tidy todos", "整理待办")}</button>`;
}
function tidyTodos(taskId) {
  const t = taskById(taskId);
  return handOff(t, `${taskId}|tidy`,
    `[HQ board] Please tidy the open @claude todos on ${taskId}'s card: ${TIDY_ASK}` + (t ? "\n" + tidyList(t) : ""),
    t && TIDY_PROMPT(t),
    (place) => T(`Started a session on ${taskId} (${place}) to tidy its todos`, `已在 ${taskId} 上新开一个 session（${place}）整理待办`));
}

// A card with nothing on it yet (no next step, todos or log) gets a different opening: the
// title alone is not a brief, and a session left to guess raised several asks about what it
// imagined the task to be. It asks one thing — what to work on — and waits.
const emptyCard = (t) => !hasNext(t) && !goalOf(t) && !t.todos.length && !logEntries(t).length && !pendingAsks(t).length;
const LAUNCH_PROMPT = (t, look) => emptyCard(t)
  ? `This session works on HQ task ${t.id}: ${t.title}. The task card is new and empty. Don't guess what the task is from its title and don't plan anything yet. Reply in one short line, ending with an hq-asks block holding exactly one ask — what should we work on first in ${t.id}? (in the language the task card is written in) — and wait for my answer.`
  : startsNow(t) && !look && !hasNext(t)
  ? `This session works on HQ task ${t.id}: ${t.title}. The task card has a goal and no next step yet. Read it, say in one line what you are starting on, then work out the first step towards the goal and do it, without waiting for my go-ahead; put the steps after it on the card. If the goal can be read in ways that lead to different work, don't guess: ask the one question that settles it in an hq-asks block, and wait. If that step is outward-facing or hard to undo, say so and wait for my instructions.`
  : startsNow(t) && !look
  ? `This session works on HQ task ${t.id}: ${t.title}. Read the task card, say in one line what you are starting on, then do its next step without waiting for my go-ahead. If that step waits on me or on someone else, is out of date, or is outward-facing or hard to undo, don't do it: say so in three short lines — where it stands, the next step, and anything waiting on me — and wait for my instructions.`
  : `This session works on HQ task ${t.id}: ${t.title}. Read the task card, then reply in three short lines — where it stands, the next step, and anything waiting on me — and wait for my instructions before doing the work.`;
// Whether a new session has a next step (or, on a new card, a goal) to start on, not one that waits on someone else (of 102 opened on the board in a month, 42 were
// only ever told "go ahead").
const startsNow = (t) => isOpen(t) && t.status !== "blocked" && lane(t) !== "blocked" && Boolean(hasNext(t) || (goalOf(t) && !list(t.sessions).length));
const launchWord = (t) => (ui.launching.has(t.id) ? T("Starting…", "正在开…") : startsNow(t) ? T("▶ Start", "▶ 开始") : T("New session", "新 session"));
const launchLook = (t) => (startsNow(t) ? `<button class="mitem" role="menuitem" data-action="launch" data-look="1" data-task="${esc(t.id)}" title="${T("It reads the card, tells you where things stand and waits", "它读任务卡、汇报情况，然后等你发话")}"><span class="tick"></span>${T("Look first, wait for me", "先看看再说")}</button>` : "");

function render() {
  saveDrafts();
  // Never yank an open dropdown out from under the pointer.
  if (ui.dragging) return;
  // Nor rebuild a box an input method (Pinyin…) is composing in: the new box would get the raw
  // letters and the candidate window would close. Catch up when the composition ends.
  if (ui.composing) { ui.renderPending = true; return; }
  const active = document.activeElement;
  if (active && active.tagName === "SELECT") return;
  ui.pendingRender = false;   // this redraw is the one that was held back
  projIconStyles();
  const key = active && active.dataset ? active.dataset.key : null;
  const sel = key && "selectionStart" in active ? [active.selectionStart, active.selectionEnd] : null;
  // Which copy it was: the conversation window, the task drawer and the page can each show a box
  // with the same key (an ask's note box is in Needs you and in the drawer).
  const regionOf = (x) => (x.closest("#modal, #drawer") || {}).id || "";
  const activeRegion = active && active.closest ? regionOf(active) : "";
  const taScrolls = textScrolls(document);
  const replyScrolls = [...document.querySelectorAll(".ask-reply-body[data-reply]")].filter((x) => x.scrollTop > 0)
    .map((x) => [x.dataset.reply, regionOf(x), x.scrollTop]);
  // Peek panes are rebuilt every refresh; keep where the reader was (bottom = newest by default).
  const scrolls = {};
  document.querySelectorAll(".peek[data-sid]").forEach((p) => {
    scrolls[p.dataset.sid] = p.scrollHeight - p.scrollTop - p.clientHeight < 8 ? "bottom" : p.scrollTop;
  });
  // So are Focus's lanes: each keeps its own scroll, or a refresh every few seconds would throw a
  // long lane back to its top.
  grabLaneScrolls();

  ui.chgMemo.clear();   // the board may have changed since the last drawing
  syncConv();         // which session the open task's window shows
  markDrawerSeen();   // before anything is drawn: the tags it clears don't show
  renderCounts();
  renderRevive();     // see habits.js, as for what follows it
  loadMerges();
  renderUnreadPop();
  // Five pages: Focus (the tasks you keep in view: today.js), To review (what others ask you to look at:
  // reviews.js), Projects & duties (projects.js: every project,
  // with what is running and waiting on you in each), Needs you (every unanswered ask and your
  // todos) with its count on the tab, and Helpers (helpers.js, with the scheduled jobs of jobs.js).
  const withMsgs = typeof messagesTab === "function" && messagesTab();
  if (!["today", "review", "projects", "needs", "jobs"].includes(ui.mode) && !(ui.mode === "messages" && (withMsgs || !ui.board))) ui.mode = "today";
  const need = needCount();
  // Each tab carries its count; only Needs you's is lit, because only it asks something of you.
  // (Helpers': dated work whose day has come and that no running session has taken.)
  // Projects & duties counts the open tasks, as All did.
  const tabN = { today: focusTasks().length, review: reviewItems().yours, projects: listed().filter(isOpen).length, needs: need, messages: withMsgs ? messagesCount() : 0, jobs: dueNow().length };
  if (isPhone()) homeHtml($("#mode"), homeNav(["today", "review", "projects", "needs", ...(withMsgs ? ["messages"] : []), "jobs"], tabN));
  else $("#mode").homeWas = "", $("#mode").innerHTML = [["today", T("Focus", "今天")], ["review", T("To review", "待审")], ["projects", T(`<span>Projects<span class="wide"> &amp; duties</span></span>`, `<span>项目<span class="wide">与职责</span></span>`)], ["needs", T("Needs you", "等你")], ...(withMsgs ? [["messages", T("Messages", "消息")]] : []), ["jobs", T("Helpers", "帮手")]].map(([m, label]) =>
    `<button class="tab ${ui.mode === m ? "on" : ""}" data-action="mode" data-m="${m}"${ui.mode === m ? ` aria-current="page"` : ""}${m === "needs" ? ` title="${T("Unanswered asks, your todos and unsorted notes", "未回应的问题、你的待办和未分拣的记录")}"` : m === "projects" ? ` title="${T("Every project and duty, with what is running and waiting on you in each; the number counts open tasks", "所有项目和职责，每个里面在跑、在等你的任务；数字是进行中的任务数")}"` : ""}>${label}${tabN[m] ? `<span class="n ${m === "needs" ? "hot" : ""}">${tabN[m]}</span>` : ""}</button>`).join("");
  $("#today").hidden = ui.mode !== "today";
  $("#review").hidden = ui.mode !== "review";
  $("#review").innerHTML = ui.mode === "review" ? renderReviews() : "";
  $("#needs").hidden = ui.mode !== "needs";
  $("#jobs").hidden = ui.mode !== "jobs";
  $("#msgs").hidden = ui.mode !== "messages";
  if (typeof renderMessages === "function") renderMessages(ui.mode === "messages");   // see messages.js
  $("#projects").hidden = ui.mode !== "projects";
  if (ui.mode === "jobs" && typeof renderJobsView === "function") { renderHelpers(); renderJobsView(); }   // see helpers.js, jobs.js
  // Only the page on show holds cards: a hidden page's leftovers would double ids like kc-<id>,
  // and a lookup would find the invisible copy.
  const chipsAt = $("#today-focus > .pfbar")?.scrollLeft;   // a phone's project chips are one line that scrolls
  $("#today-focus").innerHTML = ui.mode === "today" ? renderToday() : "";
  if (chipsAt && $("#today-focus > .pfbar")) $("#today-focus > .pfbar").scrollLeft = chipsAt;
  $("#proj-view").innerHTML = "";
  if (ui.mode === "projects" && typeof renderProjectsView === "function") renderProjectsView();   // see projects.js
  // Needs you as well: drawn only while it shows (its count on the tab comes from the data).
  if (ui.mode === "needs") renderNeeds();
  else for (const id of ["needs-calm", "asks-h", "mytodos-h", "chose-h", "notes-h", "asks", "mytodos", "chose", "notes"]) { const el = $("#" + id); if (el && el.firstChild) el.innerHTML = ""; }
  renderCaptureAtts();
  homeSync();         // a phone's top line and sheets: home.js
  renderSettings();
  keepConvScroll(renderDrawer);

  document.querySelectorAll(".peek[data-sid]").forEach((p) => {
    const v = scrolls[p.dataset.sid];
    p.scrollTop = v === undefined || v === "bottom" ? p.scrollHeight : v;
  });
  paintTaskIds();
  paintArmed();
  fitAllGrow();
  restoreLaneScrolls();   // after the text boxes have their height back
  // Put the cursor back only if the box you were typing in was rebuilt — one that wasn't (the
  // conversation window's reply box, say) keeps it. And look for its stand-in in the same place:
  // a session's message box in the Sessions column shares its key with the conversation window's
  // reply box, and grabbing the first match moved the cursor to the one hidden behind the window.
  if (key && !active.isConnected) {
    // …and a visible one: a hidden page's boxes can stay in the DOM.
    const el = [...document.querySelectorAll(`[data-key="${CSS.escape(key)}"]`)]
      .find((x) => regionOf(x) === activeRegion && x.getClientRects().length);
    if (el) {
      // Without moving anything: focusing a box (and putting its caret back) scrolls it into view,
      // so a task's drawer read further down, with the cursor left in an ask's answer box at its
      // top, jumped back up to that box on every refresh.
      const held = [];
      for (let p = el.parentElement; p; p = p.parentElement) if (p.scrollHeight > p.clientHeight) held.push([p, p.scrollTop]);
      el.focus({ preventScroll: true });
      if (sel && sel[0] !== null && el.setSelectionRange) el.setSelectionRange(sel[0], sel[1]);
      for (const [p, top] of held) p.scrollTop = top;
    }
  }
  restoreTextScrolls(document, taScrolls);
  for (const [k, region, top] of replyScrolls) {
    document.querySelectorAll(`.ask-reply-body[data-reply="${CSS.escape(k)}"]`).forEach((x) => { if (regionOf(x) === region) x.scrollTop = top; });
  }
  phraseBarSync();
  slashPlace();
  if (ui.closeAsk) drawCloseAsk();   // its todos as they are now
}

// Every task id on the page — chips, row ids — takes the colour of the lane its task is in.
function paintTaskIds() {
  const st = Object.fromEntries(tasks().map((t) => { const ln = lane(t); return [t.id, ln === "done" ? t.status : ln]; }));
  document.querySelectorAll(".chip[data-task], .tid[data-task]").forEach((el) => {
    const s = st[el.dataset.task];
    if (!s) return;
    el.dataset.st = s;
    if (!el.title) el.title = STATUS_SHORT[s] || LANE_NAME[s] || s;
  });
}

// What Needs you holds: unanswered asks (not the ones put off till later) and your open todos, of the
// tasks in Focus (askTasks, todoTasks: today.js).
function needCount() {
  return unsortedNotes().length + askTasks().reduce((n, t) => n + openAsks(t).length, 0) + livePrompts().length +
    todoTasks().reduce((n, t) => n + myTodos(t).length + (t.waiting_on_me ? 1 : 0), 0) + freshWaits().length + freshWraps().length;
}
// The status bar at the bottom: where things stand, at a glance — sessions by state, tasks by
// status, what is waiting on you (click → Needs you), and the quota on the right.
function renderCounts() {
  // First, in red: sessions that finished a turn you haven't looked at — click for the list.
  const np = (n, label) => `<span class="np"><b>${n}</b> ${label}</span>`;   // wraps as one on a phone
  const fresh = unreadSessions().length;
  const chg = changedCards().length;
  $("#counts").innerHTML = (fresh ? `<span class="sgroup jump unread-chip ${ui.unreadPop === true ? "on" : ""}" data-action="unread-pop" title="${T("Sessions that finished and you haven't looked at — click for the list", "干完一轮、你还没看的 session——点击看列表")}"><span class="udot"></span>${np(fresh, T(`new repl${fresh === 1 ? "y" : "ies"}`, "条新回复"))}</span>` : "") +
    (chg ? `<span class="sgroup jump chg-chip ${ui.unreadPop === "cards" ? "on" : ""}" data-action="chg-pop" title="${T("Cards that changed since you last opened them — click for the list", "上次打开之后变过的卡——点击看列表")}"><span class="udot"></span>${np(chg, T(`updated card${chg === 1 ? "" : "s"}`, "张卡有更新"))}</span>` : "") + countsHtml();
  $("#quota").innerHTML = usageChips();
}
// Sessions by state, what waits on you, worktrees to clean: the status bar's, and a phone's ⋯ sheet's.
function countsHtml() {
  const by = (st) => ui.sessions.filter((x) => x.state === st).length;
  const asks = askTasks().reduce((n, t) => n + openAsks(t).length, 0);
  const later = askTasks().reduce((n, t) => n + laterAsks(t).length, 0);
  const mine = todoTasks().reduce((n, t) => n + myTodos(t).length + (t.waiting_on_me ? 1 : 0), 0);
  const part = (n, label, cls = "") => n ? `<span class="sp ${cls}"><b>${n}</b> ${label}</span>` : "";
  const loose = unsortedNotes().length;
  // Task counts are on the tabs; the status bar says what the sessions are doing, what waits on
  // you (click → Needs you), and the quota on the right.
  const np = (n, label) => `<span class="np"><b>${n}</b> ${label}</span>`;   // wraps as one on a phone
  return `<span class="sgroup jump" data-action="open-sessions" title="${T("Live Claude Code sessions — click for the list", "正在运行的 Claude Code session——点击看列表")}">${np(ui.sessions.length, T(`session${ui.sessions.length === 1 ? "" : "s"}`, "个 session"))}` +
      `${part(by("busy"), T("working", "在干活"))}${part(by("waiting"), T("waiting on you", "等你"), "warn")}</span>` +
    (asks || mine || later || loose ? `<span class="sgroup jump" data-action="mode" data-m="needs" title="${T("Open Needs you", "打开「等你」")}">` +
      [asks ? np(asks, T(`ask${asks === 1 ? "" : "s"}`, "个问题")) : "", mine ? np(mine, T(`todo${mine === 1 ? "" : "s"}`, "条待办")) : "",
       loose ? np(loose, T(`unsorted note${loose === 1 ? "" : "s"}`, "条未分拣")) : ""].filter(Boolean).join(" · ") +
      `${later ? `<span class="sp">${T(`${later} for later`, `${later} 条稍后再答`)}</span>` : ""}</span>` : "") + wtChip();
}
// The page leaves room under it for what is along its bottom: the status bar, or a phone's bar of pages.
try {
  const bars = new ResizeObserver(() => document.body.style.setProperty("--statusbar-h", `${Math.ceil($(isPhone() ? "#mode" : "#statusbar").offsetHeight)}px`));
  bars.observe($("#statusbar"));
  bars.observe($("#mode"));
} catch (e) { /* no ResizeObserver: the CSS fallback */ }
// The subscription's 5-hour and weekly limits — percent used and when each resets — as the
// statusline last saw them (see BoardBridge.usageSnapshot). Nothing when there is no fresh copy.
function untilText(iso) {
  const m = Math.max(0, Math.round((new Date(iso).getTime() - Date.now()) / 60000));
  if (isNaN(m)) return "";
  if (m < 60) return T(`${m}m`, `${m}分钟`);
  if (m < 24 * 60) return T(`${Math.floor(m / 60)}h ${m % 60}m`, `${Math.floor(m / 60)}小时${m % 60}分`);
  return T(`${Math.floor(m / 1440)}d ${Math.floor((m % 1440) / 60)}h`, `${Math.floor(m / 1440)}天${Math.floor((m % 1440) / 60)}小时`);
}
function usageChips() {
  const u = ui.usage;
  if (!u) return "";
  const one = (label, long, w) => {
    if (!w || w.used == null) return "";
    const p = Math.round(w.used);
    const r = w.resets_at ? untilText(w.resets_at) : "";
    return `<span class="quota ${p >= 90 ? "hi" : p >= 70 ? "mid" : ""}" title="${T(`${long}: ${p}% used${r ? ` · resets in ${r}` : ""}`, `${long}：已用 ${p}%${r ? ` · ${r}后重置` : ""}`)}">${label}
      <span class="qbar"><i style="width:${Math.min(100, p)}%"></i></span><b>${p}%</b>${r ? `<span class="qr">${T(`resets ${r}`, `${r}后重置`)}</span>` : ""}</span>`;
  };
  return one(T("5h", "5小时"), T("5-hour limit", "5 小时额度"), u.five_hour) + one(T("week", "每周"), T("Weekly limit", "每周额度"), u.seven_day);
}

// Question menus (AskUserQuestion) the pet is holding in a session's terminal: Needs you lists
// them above the asks, in the same bar as their Focus card, since they can't wait like an ask.
function livePrompts() {
  return ui.sessions.map((s) => ({ s, p: (ui.dots || {})[s.sessionId] }))
    .filter(({ p }) => p && p.state === "waiting" && p.promptAsk && p.askKind === "question" && !(ui.qaSent && ui.qaSent.has(p.promptAsk)));
}
// What "All as recommended" sends: every choice (an ask with options) that has an answer, picked
// or recommended, and every held question menu with one for each question. A Yes/No ask is not
// one of them — often it is a go-ahead (merge, push), which wants a look of its own.
function recAll() {
  const asks = [];
  for (const t of askTasks()) for (const a of openAsks(t)) if (askOpts(a) && askVerdict(a.id) !== "missing" && taskMatches(t, a.text)) asks.push([t, a]);
  const prompts = [];
  for (const { s, p } of livePrompts()) {
    const qs = ui.promptPreview && ui.promptPreview.get(p.promptAsk);
    if (qs && qs.length && !qaLeft(p.promptAsk, qs) && !(ui.qaBusy && ui.qaBusy.has(p.promptAsk))) prompts.push({ s, p, n: qs.length });
  }
  return { asks, prompts };
}
async function answerAllRecommended() {
  const { asks, prompts } = recAll();
  let n = 0;
  for (const { s, p } of prompts) if (await qaSend(s.sessionId, p.promptAsk)) n++;
  const byTask = new Map();
  for (const [t, a] of asks) byTask.set(t.id, (byTask.get(t.id) || []).concat([a.id]));
  // One resolveAll per task: one message per session, and its toast's Undo reopens that task's.
  // A task's shared note goes only when every open ask of it goes with it.
  for (const [tid, ids] of byTask) {
    const t = taskById(tid);
    await resolveAll(tid, ids, !t || openAsks(t).some((a) => !ids.includes(a.id)));
  }
  if (n && !byTask.size) toast(T(`${n} question menu${n === 1 ? "" : "s"} answered — they carry on`, `交回了 ${n} 个终端里的提问——它们会接着干`));
  return refresh();
}
function liveAsk({ s, p }) {
  const t = s.task ? taskById(s.task) : null;
  const name = String(s.title || s.project || "").replace(t ? new RegExp(`^${t.id}\\b\\s*`) : /^$/, "");
  return `<div class="askset live-ask"><div class="meta">${t ? `<span class="chip link" data-action="goto" data-task="${esc(t.id)}">${esc(t.id)}</span>` : ""}${esc(name)}
    · <span class="live-tag" title="${T("It is stopped on this menu in its terminal; the pet holds it for up to 10 minutes, then only the terminal can answer", "它停在终端的选择框上；桌宠最多扣住 10 分钟，之后只能回终端回答")}">${T("waiting in its terminal", "终端在等")}</span></div>${promptBar(s, p, false)}</div>`;
}

function renderAsks() {
  const items = [];
  let total = 0;
  for (const t of askTasks()) for (const a of openAsks(t)) { total++; if (taskMatches(t, a.text)) items.push([t, a]); }
  const live = livePrompts().map(liveAsk).join("");
  items.sort((x, y) => String(x[1].ts).localeCompare(String(y[1].ts)));
  const later = askTasks().filter((t) => laterAsks(t).length && taskMatches(t, ...laterAsks(t).map((a) => a.text)));
  const laterHtml = later.map((t) => `<div class="later-of">${t.id === secId() ? secChip() : `<span class="chip link" data-action="goto" data-task="${esc(t.id)}">${esc(t.id)}</span>`}${laterLine(t)}</div>`).join("");
  const head = "";
  if (!items.length && total) return head + live + `<div class="group-title">${T("Claude is asking", "Claude 在问")}</div>` + filterNote(0, total) + laterHtml;
  if (!items.length && live) return head + live + laterHtml;
  if (!items.length) return head + `<div class="calm"><svg viewBox="0 0 16 16"><path d="M3 8.5l3 3 7-7"/></svg>${T("Claude has nothing waiting on an answer from you", "Claude 没有在等你回答的问题")}</div>` + laterHtml;
  const byTask = new Map();
  for (const [t, a] of items) byTask.set(t, (byTask.get(t) || []).concat([a]));
  return head + live + `<div class="group-title">${T("Claude is asking", "Claude 在问")} <span class="meta">${items.length}</span></div>` + filterNote(items.length, total) + [...byTask].map(([t, asks]) => renderAskGroup(t, asks)).join("") + laterHtml;
}

// A task's open asks, under the reply that raised them. With several, each is answered in its own
// box and one Send at the bottom (⌘Enter in any of the boxes) records them all and types a single
// message into the session; one left empty goes as Yes — as suggested, which the button counts.
// ids: the asks shown (a search can hide some): Send answers only those.
function renderAskGroup(t, asks, extra = {}) {
  const target = groupTarget(asks);
  if (asks.length < 2) return `<div class="askset">${askReply(t, asks)}${asks.map((a) => askCard(t, a, { ...extra, extraKey: target ? extraKey(t) : "" })).join("")}${extraBox(t, target)}</div>`;
  const sending = asks.some((a) => ui.resolving.has(a.id)), missing = asks.some((a) => askVerdict(a.id) === "missing");
  const allPush = target && asks.every((a) => wantPush(a));
  return `<div class="askgroup">${askReply(t, asks)}${asks.map((a) => askCard(t, a, { ...extra, group: true, sharedTarget: Boolean(target) })).join("")}
    ${extraBox(t, target)}
    <div class="askbar">
      ${target ? `<label class="push" title="${T("Type all the answers into that session as one message, so it carries on now", "把所有回答合成一条消息发给那个 session，让它马上接着干")}">
        <input type="checkbox" data-action="push-group" data-ids="${esc(asks.map((a) => a.id).join(" "))}" ${allPush ? "checked" : ""}>
        ${T("send to", "现在发给")} <b>${esc(target.title || target.project)}</b>${T(" now", "")}${target.state === "busy" ? T(" (busy — it will queue)", "（正忙——会排队）") : ""}</label>` : `<span style="flex:1"></span>`}
      ${extraToggle(t, target)}
      <button class="btn small primary" data-action="resolve-all" data-task="${esc(t.id)}" data-ids="${esc(asks.map((a) => a.id).join(" "))}" ${sending || missing ? "disabled" : ""}
        title="${T(`Record every answer${target ? " and send them in one message" : ""}; an empty box goes as Yes — as Claude suggested (⌘Enter)`, `记下每个回答${target ? "，并合成一条消息发出" : ""}；空着的按 Claude 的建议回答（⌘回车）`)}">${sending ? T("Sending…", "发送中…") : groupSendWords(asks.map((a) => a.id))}</button>
    </div></div>`;
}
// The words on a group's Send, and on a lone ask's: what goes out. noteFlip() redraws them in place.
function groupSendWords(ids) {
  const sug = ids.filter((id) => askVerdict(id) === "suggested").length;
  return T(`Send ${ids.length} answers`, `发送 ${ids.length} 个回答`) + (sug ? `<span class="sug">${T(` · ${sug} as suggested`, ` · ${sug} 个按建议`)}</span>` : "") + "<kbd>⌘↩</kbd>";
}
function askSendWords(v) {
  if (v === "missing") return T("Pick an option first", "先选一项");
  return (v === "suggested" ? T("✓ Go ahead as suggested", "✓ 按建议做") : v === "answer" ? T("Send answer", "发送回答")
    : `${T("Send: ", "发送：")}${esc(resInfo(v)[1])}`) + "<kbd>⌘↩</kbd>";
}
// The one live session every ask in a group came from, if the board can type into it.
function groupTarget(asks) {
  const ts = asks.map(pushTarget);
  return ts[0] && ts.every((x) => x && x.sessionId === ts[0].sessionId) ? ts[0] : null;
}
// Anything else for the session besides the answers: ＋ Add a note opens one more box under a
// task's asks, and its words go after the answers in the same message. Offered only where the
// board can type into the session that asked them all; written in, it goes now even with
// "send to … now" unticked (there is nowhere to keep it for later).
const extraKey = (t) => "extra:" + t.id;
const extraShown = (t) => ui.extraOpen.has(t.id) || Boolean(draft(extraKey(t))) || Boolean((ui.atts[extraKey(t)] || []).length);
function extraToggle(t, target) {
  if (!target) return "";
  const on = extraShown(t);
  return `<button class="btn small ghost ask-extra-t ${on ? "on" : ""}" data-action="ask-extra" data-task="${esc(t.id)}"
    title="${on ? T("Take the note away (its words go too)", "去掉补充（写的内容一起删掉）") : T("Say something more to the session, sent with the answers", "再跟 session 说点别的，和回答一起发过去")}">${on ? T("− Note", "− 补充") : T("＋ Note", "＋ 补充")}</button>`;
}
function extraBox(t, target) {
  if (!target || !extraShown(t)) return "";
  const k = extraKey(t);
  return `<div class="ask-extra">
    <textarea class="note grow ask-note" rows="2" data-key="${esc(k)}" data-att="${esc(k)}"
      placeholder="${esc(T(`Anything else for ${target.title || target.project} — sent after the answers · paste images too`, `还想跟 ${target.title || target.project} 说的——跟在回答后面一起发 · 可以粘贴图片`))}"
      title="${T("Sent with the answers, as one message, now. ⌘Enter sends; Enter is a new line", "和回答合成一条消息，马上发出。⌘回车发送，回车换行")}">${esc(draft(k))}</textarea>
    ${attachStrip(k)}</div>`;
}
// Send takes the note out of its box at once ({text, atts}, null when empty): what is written while
// the answers go out stays for later, and a second Send can't send the same note again.
function takeExtra(k) {
  const x = { text: (ui.drafts[k] || "").trim(), atts: ui.atts[k] || [] };
  delete ui.drafts[k]; delete ui.atts[k];
  ui.extraOpen.delete(k.replace(/^extra:/, ""));
  return x.text || x.atts.length ? x : null;
}
// Its words with any pasted images (a path each), as the message carries them.
const extraText = (x) => (x ? [x.text, ...x.atts.map((a) => a.path)].filter(Boolean).join("\n") : "");
// The note goes under a heading line of its own, as written.
const withExtra = (msg, x) => (x ? `${msg}\n\nAlso:\n${tidyLines(extraText(x))}` : msg);
// What the user wrote, as it is sent: its lines kept, trailing spaces and runs of blank lines gone.
function tidyLines(text) {
  return String(text || "").replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}
// Not sent with answers that were (the message didn't get through, or the asks were answered
// another way): the note moves to the session's own message box — the drawer's row, Peek — where
// it goes as a message of its own. Asks that weren't answered take it back under them.
function parkExtra(x, sid) {
  if (!x || !sid) return;
  const k = "msg:" + sid, cur = (ui.drafts[k] || "").trim();
  ui.drafts[k] = [cur, x.text].filter(Boolean).join("\n\n");
  if (x.atts.length) ui.atts[sid] = [...(ui.atts[sid] || []), ...x.atts];
}
function restoreExtra(x, k) {
  if (!x) return;
  ui.drafts[k] = [x.text, (ui.drafts[k] || "").trim()].filter(Boolean).join("\n\n");
  if (x.atts.length) ui.atts[k] = [...x.atts, ...(ui.atts[k] || [])];
}

// The reply that raised a task's asks, above them, so you answer with what Claude said in front
// of you instead of opening its terminal to read it. hq keeps it with each ask (`context`, the
// reply without its hq blocks, up to 6000 characters); this is the newest ask's. Open unless you
// fold it — remembered per reply, so the next reply opens again. A redraw keeps where you had
// scrolled it to (render()).
const REPLY_FOLD_KEY = "hq-reply-fold";
const replyFold = (() => { try { return JSON.parse(localStorage.getItem(REPLY_FOLD_KEY) || "[]"); } catch (e) { return []; } })();
function toggleReplyFold(id) {
  const i = replyFold.indexOf(id);
  if (i >= 0) replyFold.splice(i, 1); else replyFold.push(id);
  if (replyFold.length > 200) replyFold.splice(0, replyFold.length - 200);
  try { localStorage.setItem(REPLY_FOLD_KEY, JSON.stringify(replyFold)); } catch (e) { /* private mode */ }
}
// A reply's key for its fold and scroll: a hash of its text, the same whichever of its asks is shown.
function replyKey(text) {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0;
  return "r" + h.toString(36) + "." + text.length;
}
function askReply(t, asks) {
  const withCtx = asks.filter((a) => a.context);
  if (!withCtx.length) return "";
  const a = withCtx.reduce((x, y) => (String(y.ts) > String(x.ts) ? y : x));
  const earlier = withCtx.filter((x) => x.context !== a.context).length;
  const key = replyKey(a.context);
  const open = !replyFold.includes(key);
  return `<div class="ask-reply ${open ? "open" : ""}" data-from="${esc(a.session || "")}" data-of="${esc(t.id)}">
    <button class="ask-reply-h" data-action="ask-reply" data-id="${esc(key)}" title="${open ? T("Fold", "收起") : T("Show what Claude said when it asked", "看 Claude 提问时说了什么")}">
      <span class="tw">${open ? "▾" : "▸"}</span>${T("Claude's last reply", "Claude 的最后一段回复")}<span class="meta">${ago(a.ts)}${earlier
        ? T(` · ${earlier} of these came with an earlier reply — click its question`, ` · 其中 ${earlier} 条来自更早的回复，点问题文字看`) : ""}</span></button>
    ${open ? `<div class="md ask-reply-body" data-reply="${esc(key)}">${markdown(a.context)}</div>` : ""}
  </div>`;
}

// Opening a task's window reads the conversation it shows: that session's "new" tag goes, here and
// on the pet. Its other sessions keep theirs until you turn to their tab. Run by render(): when the
// window opens, and again while it stays open with the board in front and nothing over it (a turn
// that ends under your eyes is read too).
function markDrawerSeen() {
  const t = drawerTask();
  const opened = ui.drawer !== ui.drawerSeen;
  ui.drawerSeen = ui.drawer;
  markCardSeen(t, opened);
  const sid = t && ui.conv ? ui.conv.sid : "";
  const turned = sid !== ui.convSeen && (opened || Boolean(ui.conv && ui.conv.picked));   // a tab just picked is read, as an opened window is
  ui.convSeen = sid;
  if (!sid || !(turned || convInView())) return;
  markPeekSeen(sid);   // the asks it raised on other tasks
  if (!ui.unread || !ui.unread[sid]) return;
  delete ui.unread[sid];
  api("seen", { sessions: [sid] }).catch(() => {});
}
// The board is what you are looking at: its window in front, with nothing over it (a conversation or
// the secretary in #modal, Settings, or on a phone the full-screen reader).
const boardInFront = () => document.visibilityState === "visible" && document.hasFocus()
  && !ui.modal && !ui.settings && !(document.body.classList.contains("reading") && matchMedia("(max-width: 640px)").matches);
// The task window's conversation too: a narrow window may be showing its other half.
const convInView = () => boardInFront() && Boolean($("#tw-conv") && $("#tw-conv").getClientRects().length);

// ---- What changed on a card since you last opened it. Each card's look when its drawer was
// last open — its status, next step, open asks, todos, newest log entry and links — is kept by
// the app (BoardSeen), one record for the Mac's board and every phone's: a card read on the phone
// is read on the Mac too. What differs now marks the card ("updated"), its new asks ("new"), and,
// in the drawer, each thing that changed, for as long as the drawer stays open. Opening the
// drawer reads the card; so does a Peek of its session (markPeekSeen). A card the store doesn't know
// yet (the first time, a new task) starts out read. What you change yourself, from this board, is
// read as you make it (absorbOwn).
const fnv = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return (h >>> 0).toString(36); };
const todoKey = (x) => fnv(`${x.state}|${x.owner || ""}|${x.text}`);
const logKey = (l) => `${l.date}|${l.text}`;
function cardSnap(t, logs = logEntries(t)) {
  return {
    s: t.status || "", n: fnv(t.next || ""), a: pendingAsks(t).map((a) => a.id), t: t.todos.map(todoKey),
    l: logs.length ? logs[logs.length - 1].date : "", lx: [], r: mergeRefs(list(t.refs)).map(fnv),
  };
}
// Log lines hq writes for what was done on the board — a tick ("todo #3 → done (board)"), a status
// it changed on its own ("(auto, board)") — are never new: they are yours.
const BOARD_LOG = /\((?:auto, )?board\)/;
// What one of your changes (ui.ownEdits) did to the card, as a patch to its record: only what the
// change names, and only once the card shows it.
function ownPatch(seen, t, e, now) {
  const p = {}, a = e.args || {};
  const add = (k, xs) => { const have = list(p[k] || seen[k]); const more = xs.filter((x) => !have.includes(x)); if (more.length) p[k] = have.concat(more); };
  for (const f of e.op === "set" ? list(a.fields) : []) {
    const i = String(f).indexOf("="), k = String(f).slice(0, i), v = String(f).slice(i + 1);
    if (k === "status" && now.s === v) p.s = now.s;
    if (k === "next" && (t.next || "") === v) p.n = now.n;
  }
  if (e.op === "todo") add("t", t.todos.filter((x) => x.text === a.text).map(todoKey));
  if (e.op === "finish") {
    const named = [...list(a.move), ...list(a.drop), ...list(a.done)];
    if (a.status && now.s === a.status) p.s = now.s;
    add("t", t.todos.filter((x) => named.includes(settleName(x)) || named.includes(x.text)).map(todoKey));
    add("lx", logEntries(t).filter((l) => /open todo\(s\) moved to T-/.test(l.text)).map(logKey));
  }
  if (e.op === "addtodo") add("t", t.todos.filter((x) => x.text && String(a.text || "").includes(x.text)).map(todoKey));
  if (e.op === "resolve" || e.op === "reopen") add("a", now.a.filter((id) => id === a.id));
  if (e.op === "log") add("lx", logEntries(t).filter((l) => l.text.trim() === String(a.message || "").trim()).map(logKey));
  if (e.op === "ref") {
    const r = String(a.ref || "");
    add("r", mergeRefs(list(t.refs)).filter((x) => r && (r.includes(unmarkedRef(x)) || unmarkedRef(x).includes(r))).map(fnv));
  }
  // An answer or a tick can move the status by itself: hq logs that as "(auto, board)".
  const st = logEntries(t).filter((l) => /^status\b.*→/.test(l.text)).pop();
  const m = st && st.text.match(/→\s*([\w-]+)\s*\(auto, board\)/);
  if (m && m[1] === now.s && e.op !== "set") p.s = now.s;
  return p;
}
function withOwn(seen, t, edits, now) {
  let r = seen;
  for (const e of edits) r = Object.assign({}, r, ownPatch(r, t, e, now));
  return r;
}
const NO_CHANGE = { any: false, status: null, next: false, asks: [], todos: [], logs: [], refs: [] };
// What differs between the card now and the record of it (your own changes taken as read); null
// when there is no record — the secretary's card isn't opened in a drawer, so it is never marked.
// Worked out once per card per drawing (ui.chgMemo, emptied by render and whenever the record or
// your changes move).
function cardChanges(t) {
  if (ui.chgMemo.has(t.id)) return ui.chgMemo.get(t.id);
  const c = cardChangesNow(t);
  ui.chgMemo.set(t.id, c);
  return c;
}
function cardChangesNow(t) {
  const rec = ui.seenCards && ui.seenCards[t.id];
  if (!rec || t.id === secId()) return null;
  const logs = logEntries(t), now = cardSnap(t, logs);
  const mine = ui.ownEdits.filter((e) => e.task === t.id);
  const seen = mine.length ? withOwn(rec, t, mine, now) : rec;
  const had = (k) => new Set(list(seen[k])), A = had("a"), Tt = had("t"), R = had("r"), X = had("lx");
  const c = {
    status: (seen.s || "") !== now.s ? seen.s || "" : null, next: seen.n !== now.n,
    asks: now.a.filter((x) => !A.has(x)), todos: now.t.filter((x) => !Tt.has(x)),
    logs: logs.filter((l) => l.date > (seen.l || "") && !BOARD_LOG.test(l.text)).map(logKey).filter((k) => !X.has(k)),
    refs: now.r.filter((x) => !R.has(x)),
  };
  c.any = c.status !== null || c.next || c.asks.length + c.todos.length + c.logs.length + c.refs.length > 0;
  return c;
}
// What a card marks: in its open drawer, everything read since it opened (ui.drawerChg); anywhere
// else, what changed since it was last opened.
const shownChanges = (t) => (ui.drawerChg && ui.drawerChg.id === t.id && ui.drawer === t.id ? ui.drawerChg.c : cardChanges(t)) || NO_CHANGE;
function changeWords(c, t) {
  const n = (k, one, many, zh) => (c[k].length ? T(`${c[k].length} ${c[k].length === 1 ? one : many}`, `${c[k].length} ${zh}`) : "");
  return [
    c.status !== null ? T(`status ${LABEL[c.status] || c.status || "—"} → ${LABEL[t.status] || t.status}`, `状态 ${LABEL[c.status] || c.status || "—"} → ${LABEL[t.status] || t.status}`) : "",
    c.next ? T("next step changed", "下一步变了") : "",
    n("asks", "new ask", "new asks", "个新问题"), n("todos", "new or changed todo", "new or changed todos", "条待办新增或变动"),
    n("logs", "log entry", "log entries", "条新日志"), n("refs", "new link", "new links", "个新链接"),
  ].filter(Boolean).join(T(", ", "、"));
}
const chgTag = (t) => {
  const c = cardChanges(t);
  return c && c.any ? `<span class="chgtag" title="${esc(T("Changed since you last opened it: ", "自你上次打开后：") + changeWords(c, t))}">${T("updated", "有更新")}</span>` : "";
};
const askNew = (t, a) => shownChanges(t).asks.includes(a.id);
const askNewTag = (t, a) => (askNew(t, a) ? `<span class="newtag chg" title="${T("New since you last opened its task", "你上次打开这个任务之后新来的")}">${T("new", "新")}</span>` : "");

// The record, as the "pet" read brings it, with this board's own writes on top until a read
// started after they were saved brings them back (as takeSharedPrefs does). A write is a patch:
// the app merges its fields into the card's record (SeenCards.merge), so two boards writing
// different fields of one card don't undo each other.
function takeSeen(store, readNo) {
  if (!store || typeof store !== "object" || Array.isArray(store)) return;   // a failed read says nothing about it
  ui.seenWrites = ui.seenWrites.filter((w) => !(w.after !== undefined && readNo > w.after));
  const all = Object.assign({}, store);
  for (const w of ui.seenWrites) for (const [id, p] of Object.entries(w.cards)) all[id] = p && all[id] ? Object.assign({}, all[id], p) : p;
  ui.seenCards = all;
  ui.chgMemo.clear();
}
function putSeen(cards) {
  if (!ui.seenCards || !Object.keys(cards).length) return;
  for (const [id, p] of Object.entries(cards)) ui.seenCards[id] = p && ui.seenCards[id] ? Object.assign({}, ui.seenCards[id], p) : p;
  ui.chgMemo.clear();
  const w = { cards };
  ui.seenWrites.push(w);
  api("card-seen", { cards }).catch(() => {}).finally(() => { w.after = ui.readNo; });
}
// After a read of the board: a card the record doesn't have yet starts out read; a task gone from
// the board leaves it.
function baselineSeen() {
  if (!ui.seenCards || !tasks().length) return;
  const put = {};
  for (const t of tasks()) if (!ui.seenCards[t.id]) put[t.id] = cardSnap(t);
  for (const id of Object.keys(ui.seenCards)) if (ui.seenCards[id] && !taskById(id)) put[id] = null;
  putSeen(put);
}
// The first read after one of your changes has been saved: what it did goes into the record.
function absorbOwn(readNo) {
  const done = ui.ownEdits.filter((e) => e.after !== undefined && readNo > e.after);
  if (!done.length) return;
  ui.ownEdits = ui.ownEdits.filter((e) => !done.includes(e));
  ui.chgMemo.clear();
  if (!ui.seenCards) return;
  const put = {};
  for (const e of done) {
    const t = taskById(e.task), seen = ui.seenCards[e.task];
    if (!t || !seen) continue;
    const p = ownPatch(Object.assign({}, seen, put[e.task] || {}), t, e, cardSnap(t));
    if (Object.keys(p).length) put[e.task] = Object.assign(put[e.task] || {}, p);
  }
  putSeen(put);
}
// The drawer open on a card, with the board in front (markDrawerSeen): the card is read. What had
// changed stays marked in it until it closes, along with what changes while it is open.
function markCardSeen(t, opened) {
  if (opened || !ui.drawerChg || ui.drawerChg.id !== (t && t.id)) ui.drawerChg = null;
  if (!t || !ui.seenCards || !(opened || boardInFront())) return;
  const c = cardChanges(t);
  if (!c) return;
  if (!ui.drawerChg) ui.drawerChg = { id: t.id, c };
  else if (c.any) {
    const d = ui.drawerChg.c, join = (k) => d[k].concat(c[k].filter((x) => !d[k].includes(x)));
    ui.drawerChg.c = { any: true, status: d.status !== null ? d.status : c.status, next: d.next || c.next,
      asks: join("asks"), todos: join("todos"), logs: join("logs"), refs: join("refs") };
  }
  if (c.any) putSeen({ [t.id]: cardSnap(t) });
}
// A Peek shows its session's conversation, asks and all: those asks are read, and so is the card
// of the task it works on — what the card says it did is what you just read — so its "updated" tag
// goes with the session's "new" one, on opening and while it stays open (on the same terms as the
// pet's dot: the page showing). Not asks another session of that task raised: Peek didn't show
// them, so they keep their "new". And not while the task's drawer is open under the Peek: the
// drawer reads its card itself, and marks what changed (markCardSeen).
function markPeekSeen(sid) {
  if (!ui.seenCards || !sid) return;
  const put = {};
  const s = ui.sessions.find((x) => x.sessionId === sid);
  const own = s && s.task ? taskById(s.task) : null;
  if (own && own.id !== secId() && ui.drawer !== own.id && ui.seenCards[own.id] && (cardChanges(own) || NO_CHANGE).any) {
    const seenA = new Set(list(ui.seenCards[own.id].a));
    const snap = cardSnap(own);
    const other = new Set(pendingAsks(own).filter((a) => a.session && a.session !== sid).map((a) => a.id));
    snap.a = snap.a.filter((id) => seenA.has(id) || !other.has(id));
    put[own.id] = snap;
  }
  for (const t of tasks()) {
    const seen = ui.seenCards[t.id];
    if (!seen || put[t.id]) continue;
    const ids = pendingAsks(t).filter((a) => a.session === sid && !list(seen.a).includes(a.id)).map((a) => a.id);
    if (ids.length) put[t.id] = { a: list(seen.a).concat(ids) };
  }
  putSeen(put);
}
// The cards with something new, most recently active first: the status bar's blue chip lists them.
function changedCards() {
  if (!ui.seenCards) return [];
  return listed().filter((t) => (isOpen(t) || recentDone(t)) && ui.drawer !== t.id && (cardChanges(t) || NO_CHANGE).any)
    .sort((a, b) => String(b.lastActive || "").localeCompare(String(a.lastActive || "")));
}
function renderChangedPop(el) {
  const xs = changedCards();
  if (!xs.length) { ui.unreadPop = false; el.hidden = true; el.innerHTML = ""; return; }
  el.innerHTML = `<div class="up-h"><b>${T("Updated cards", "有更新的卡")}</b><span class="meta">${xs.length}</span><span class="spacer"></span>
      <button class="icon x" data-action="chg-pop" title="${T("Close (Esc)", "关闭（Esc）")}">✕</button></div>
    <div class="up-list">${xs.map((t) => `<button class="up-row" data-action="chg-go" data-task="${esc(t.id)}" title="${T("Open the task", "打开这个任务")}">
        <span class="up-t"><span class="tid">${esc(t.id)}</span>${esc(t.title)}</span>
        <span class="up-r">${esc(changeWords(cardChanges(t), t))}</span></button>`).join("")}</div>`;
}

// Every session with a "new" tag, newest reply first: the status bar's red chip lists them, so
// they are found without scanning every card (on a phone, every page of them).
function unreadSessions() {
  const u = ui.unread || {};
  const at = (s) => Date.parse((s.lastReply && s.lastReply.ts) || s.updatedAt) || 0;
  return ui.sessions.filter((s) => u[s.sessionId]).sort((a, b) => at(b) - at(a));
}
function renderUnreadPop() {
  const el = $("#unread-pop");
  if (ui.unreadPop === "cards") { el.hidden = false; return renderChangedPop(el); }
  const xs = unreadSessions();
  if (!xs.length) ui.unreadPop = false;
  el.hidden = !ui.unreadPop;
  if (!ui.unreadPop) { el.innerHTML = ""; return; }
  el.innerHTML = `<div class="up-h"><b>${T("New replies", "新回复")}</b><span class="meta">${xs.length}</span><span class="spacer"></span>
      <button class="icon x" data-action="unread-pop" title="${T("Close (Esc)", "关闭（Esc）")}">✕</button></div>
    <div class="up-list">${xs.map((s) => {
      const t = s.task ? taskById(s.task) : null;
      const title = String(s.title || s.project || s.sessionId.slice(0, 8));
      const r = s.lastReply && s.lastReply.text ? plainText(s.lastReply.text) : plainText(s.lastText);
      const sec = t && t.id === secId();
      return `<button class="up-row" data-action="unread-go" data-session="${esc(s.sessionId)}" title="${t && !sec ? T("Open its task", "打开它的任务") : sec ? T("Open the secretary", "打开秘书") : T("Peek — open the conversation", "Peek——打开对话")}">
        <span class="up-t">${t && !sec ? `<span class="tid">${esc(t.id)}</span>${esc(t.title)}` : sec ? T("Secretary", "秘书") : esc(title)}</span>
        <span class="meta up-m">${t && !sec ? esc(title.replace(new RegExp("^" + t.id.replace(/[-]/g, "\\-") + "\\s*"), "") || title) + " · " : t ? "" : T("no task", "没有任务") + " · "}<span data-ago="${esc((s.lastReply && s.lastReply.ts) || s.updatedAt || "")}">${ago((s.lastReply && s.lastReply.ts) || s.updatedAt)}</span></span>
        ${r ? `<span class="up-r">${esc(r)}</span>` : ""}</button>`;
    }).join("")}</div>`;
}
// A row of that list: the task's drawer opens with that session picked out (opening it reads its
// reply); one with no task opens its conversation.
function unreadGo(sid) {
  ui.unreadPop = false;
  const s = ui.sessions.find((x) => x.sessionId === sid);
  const t = s && s.task ? taskById(s.task) : null;
  render();
  if (!t) return openPeek(sid);
  if (t.id === secId()) return openSecretary();
  showInFilter(t);
  openTaskAt(t.id, sid);
}

// The secretary's asks are labeled as its own and open its window, not its (hidden) card.
const secChip = () => `<span class="chip link sec" data-action="open-secretary" title="${T("Open the secretary", "打开秘书")}">${T("Secretary", "秘书")}</span>`;
// An ask: its question, a box for your answer, ✕ (No), ⋯ (the rare answers) and, on its own, Send
// — whose words say what goes out. In a group the tag on the right says it instead, and the group's
// Send sends.
function askCard(t, a, opt = {}) {
  const pick = askPick(a.id);
  const v = askVerdict(a.id);
  const attKey = "ask:" + a.id;
  const sec = t.id === secId();
  const meta = sec ? `${secChip()}<span class="chip link" data-action="open-secretary">${esc(a.id)}</span>${ago(a.ts)}`
    : opt.inTask ? `<span class="chip">${esc(a.id)}</span>${ago(a.ts)}`
    : `<span class="chip link" data-action="goto" data-task="${esc(t.id)}">${esc(a.id)}</span>${esc(t.title)} · ${ago(a.ts)}`;
  const o = askOpts(a), own = o && optOwn(a.id);
  const [dockCls, dockWord] = opt.dock ? dockTag(a) : [];
  // A choice shows its note box only when asked for (＋ Note, ✎ None of these) or already written in.
  const noteShown = !o || own || (ui.optNote && ui.optNote.has(a.id)) || Boolean(draft("note:" + a.id)) || Boolean((ui.atts[attKey] || []).length);
  return `
    <div class="card ask v-${dockCls || v}${askNew(t, a) ? " chg" : ""}" data-ask="${esc(a.id)}">
      <div class="meta">${askNewTag(t, a)}${meta}</div>
      <div class="ask-text clickable" title="${T("Show where this came from", "看看它从哪来")}" data-action="ctx" data-kind="ask" data-task="${esc(t.id)}" data-id="${esc(a.id)}">${esc(askQ(a))}${o && o.multi ? `<small class="qa-multi">${T("pick any", "可多选")}</small>` : ""}</div>
      ${o ? `<div class="qchips ask-opts">${optChips(a, false, opt.dock)}<button class="qchip own ${own ? "on" : ""}" data-action="opt-own" data-id="${esc(a.id)}"
        title="${T("None of these: answer in your own words instead", "上面都不对：不选任何一项，只发你写的话")}">✎ ${T("None of these", "都不是")}</button></div>`
        : opt.dock ? `<div class="qchips ask-opts">${[["do", T("Yes", "可以")], ["drop", T("No", "不要")]].map(([r, w]) => `<button class="qchip ${ui.picks[a.id] === r ? "on" : ""}" data-action="card-pick" data-id="${esc(a.id)}" data-res="${r}" ${ui.resolving.has(a.id) ? "disabled" : ""}>${w}</button>`).join("")}</div>` : ""}
      ${isLater(a) && a.later_note ? `<div class="meta later-note">${T("Put off:", "为什么推迟：")} ${esc(a.later_note)}</div>` : ""}
      ${noteShown ? `<textarea class="note grow ask-note" rows="${opt.dock ? 1 : 2}" data-key="note:${esc(a.id)}" data-att="${esc(attKey)}" placeholder="${esc(opt.dock && !o ? T("Or answer in your own words · paste images too", "或者用自己的话回答 · 可以粘贴图片") : o ? (optOwn(a.id) ? T("Your answer, instead of the options above · paste images too", "你的回答——不选上面任何一项 · 可以粘贴图片") : T("A note sent with your pick — leave it empty to send none", "补充一句，和选的一起发；不写就不发")) : T("Your answer… sent empty, it's Yes — as Claude suggested · paste images too", "写你的回答……留空发送 = 按 Claude 的建议 · 可以粘贴图片"))}"${opt.dock ? "" : ` title="${T("Your answer in words — anything goes. Left empty, it goes as Yes, as Claude suggested. ⌘Enter sends; Enter is a new line", "用文字回答，怎么写都行。留空发送就是按 Claude 的建议。⌘回车发送，回车换行")}"`}>${esc(draft("note:" + a.id))}</textarea>` : ""}
      ${attachStrip(attKey)}
      <div class="row askrow">
        ${opt.group ? `<span class="ask-tag v-${dockCls || v}" title="${T("What this one goes out as when you send", "发送时这一条会怎么回答")}">${esc(dockWord || verdictLabel(v))}</span>` : ""}
        ${o && !noteShown ? `<button class="btn small ghost opt-note" data-action="opt-note" data-id="${esc(a.id)}" title="${T("Say a little more with your pick", "选了之后再补充几句")}">${T("＋ Note", "＋ 补充一句")}</button>` : ""}
        <span class="spacer"></span>
        ${opt.extraKey ? extraToggle(t, pushTarget(a)) : ""}
        ${opt.dock && !o ? "" : `<button class="btn small ghost res-drop ${pick === "drop" ? "on" : ""}" data-action="pick" data-id="${esc(a.id)}" data-res="drop" title="${esc(resInfo("drop")[2])}${T(" — click again to take it back", "——再点一下取消")}">${T("✕ No", "✕ 不要")}</button>`}
        <button class="btn small ghost res-more ${pick && pick !== "drop" ? "on" : ""}" data-action="more-res" data-id="${esc(a.id)}" title="${T("More answers: Later, To todo, No context", "更多回答：稍后、转待办、不了解背景")}">⋯</button>
        ${opt.group ? "" : `<button class="btn small primary ask-send" data-action="resolve" data-id="${esc(a.id)}" data-res="${pick || "do"}"${opt.extraKey ? ` data-extra="${esc(opt.extraKey)}"` : ""} ${ui.resolving.has(a.id) || v === "missing" ? "disabled" : ""}
          title="${esc(pick ? resInfo(pick)[2] : resInfo("do")[2])} (⌘Enter)">${askSendWords(v)}</button>`}
      </div>
      ${ui.moreRes.has(a.id) ? `<div class="ask-menu">${ASK_MENU.map((r) => `<button class="btn small res-${r} ${pick === r ? "on" : ""}" data-action="pick" data-id="${esc(a.id)}" data-res="${r}" title="${esc(resInfo(r)[2])}">${resInfo(r)[1]}</button>`).join("")}</div>` : ""}
      ${pushTarget(a) && !opt.sharedTarget ? `<label class="push" title="${T("Type your answer into that session so it carries on now, instead of waiting for your next message there", "把回答直接发给那个 session，让它马上接着干，不用等你在那边发下一条消息")}">
        <input type="checkbox" data-key="push:${esc(a.id)}" ${wantPush(a) ? "checked" : ""}>
        ${T("send to", "现在发给")} <b>${esc(pushTarget(a).title || pushTarget(a).project)}</b>${T(" now", "")}${pushTarget(a).state === "busy" ? T(" (busy — it will queue)", "（正忙——会排队）") : ""}</label>`
        : pushBlocked(a) && !opt.sharedTarget ? `<div class="onprompt">${T(`${esc(pushBlocked(a).title || pushBlocked(a).project)} is waiting on a prompt in its terminal — the answer reaches it at its next turn`, `${esc(pushBlocked(a).title || pushBlocked(a).project)} 在终端里等你确认或回答——回应会在它下一轮送达`)}</div>` : ""}
    </div>`;
}

// The live session that raised an ask, if the board can type into its terminal.
function pushTarget(a) {
  const s = a.session && ui.sessions.find((x) => x.sessionId === a.session);
  return canSendNow(s) ? s : null;
}
// The session that raised an ask, when it could take the answer but is stopped on a prompt.
function pushBlocked(a) {
  const s = a.session && ui.sessions.find((x) => x.sessionId === a.session);
  return canMessage(s) && onPrompt(s) ? s : null;
}
// Ticked by default while that session sits idle; a busy one would only queue it.
function wantPush(a) {
  const v = ui.drafts["push:" + a.id];
  if (v !== undefined) return v;
  const s = pushTarget(a);
  return Boolean(s) && s.state !== "busy";
}
const RES_TEXT = { do: "Yes", drop: "No", later: "Ask later — needs someone else first", archive: "No context — parked",
  todo: "Made it an @me todo — the user will do it themselves; don't ask again",
  snooze: "Later — the user will answer this later; carry on with what doesn't depend on it" };
// An answer as the session reads it: Yes with a note is the user's own answer, not "Yes — …".
function resText(res, note) {
  if (res === "do") return note ? `Answer: ${note}` : "Yes — go ahead as you suggested";
  if (res === "drop") return "No" + (note ? ` — ${note}` : "");
  return (RES_TEXT[res] || res) + (note && res !== "snooze" ? ` — ${note}` : "");
}
// Answering an ask reads the reply it came with: the asking session's "new" tag goes (here and on
// the pet), as a reply sent from the board clears it. Putting it off till later doesn't.
async function answerAsk(a, res, note) {
  const out = await resolveAsk(a, res, note);
  if (res !== "snooze" && a.session) {
    if (ui.unread) delete ui.unread[a.session];
    api("seen", { sessions: [a.session] }).catch(() => {});
  }
  return out;
}
// "To todo" is the board's own answer: the ask becomes an @me todo on its task, and is closed as
// "do" with a note saying so. Returns what an Undo needs.
async function resolveAsk(a, res, note) {
  if (res === "snooze") { await api("snooze", { id: a.id }); return { snoozed: true }; }
  if (res !== "todo") { await api("resolve", { id: a.id, resolution: res, note }); return null; }
  const task = a.id.replace(/\.\d+$/, "");
  const text = `@me ${a.text}${note ? ` — ${note}` : ""}`.replace(/\s+/g, " ").trim();
  await api("addtodo", { task, text });
  try {
    await api("resolve", { id: a.id, resolution: "do", toTodo: true, note: `made an @me todo — the user will do it${note ? `: ${note}` : ""}` });
  } catch (e) {
    try { await dropMadeTodo({ task, text }); } catch (e2) { /* best effort */ }
    throw e;
  }
  return { task, text };
}
// Undo of "To todo": the todo it added goes too (marked dropped, so the card keeps the trace).
async function dropMadeTodo(made) {
  if (!made) return;
  await refresh();
  const t = taskById(made.task);
  const x = t && t.todos.find((y) => y.state === "open" && (y.owner ? `@${y.owner} ${y.text}` : y.text) === made.text);
  if (x) await api("todo", { task: made.task, index: x.i, state: "drop", text: x.text });
}
// An answer names its ask by id plus the question's opening words — enough for the session to
// match it to what it asked (it never saw the id: hq assigns it after the turn), without
// repeating the whole question back into the prompt.
function gist(text) {
  const t = String(text || "").replace(/\s+/g, " ").trim();
  return t.length > 30 ? t.slice(0, 30) + "…" : t;
}
// One line per ask and its answer. An answer of several lines goes on under its ask, indented,
// so the next ask still starts a line of its own.
function pushMessage(a, res, note) {
  return `[HQ board] ${a.id} "${gist(askQ(a))}": ${resText(res, tidyLines(note))}`;
}
function pushMessageAll(answers) {
  return "[HQ board] Answers:\n" + answers.map(({ a, res, note }) =>
    `- ${a.id} "${gist(askQ(a))}": ${resText(res, tidyLines(note)).replace(/\n+/g, "\n  ")}`).join("\n");
}
// Writing in an ask's box (or pasting an image) turns its "As suggested" into "Your answer", and
// emptying it turns it back. Its edge, tag and Send (and its group's) change in place: rebuilding
// the box under your typing would lose its ⌘Z history.
function noteFlip(id) {
  const v = askVerdict(id);
  for (const c of document.querySelectorAll(`.card.ask[data-ask="${CSS.escape(id)}"]`)) {
    if (c.closest("#tw-foot") || c.classList.contains("v-" + v)) continue;
    c.className = c.className.replace(/\bv-\S+/g, "").trim() + " v-" + v;
    const tag = c.querySelector(".ask-tag");
    if (tag) { tag.className = "ask-tag v-" + v; tag.textContent = verdictLabel(v); }
    const send = c.querySelector(".ask-send");
    if (send) { send.innerHTML = askSendWords(v); send.disabled = v === "missing" || ui.resolving.has(id); }
    const all = c.closest(".askgroup") && c.closest(".askgroup").querySelector('[data-action="resolve-all"]');
    if (all) {
      const ids = String(all.dataset.ids || "").split(" ").filter(Boolean);
      all.innerHTML = groupSendWords(ids);
      all.disabled = ids.some((x) => ui.resolving.has(x) || askVerdict(x) === "missing");
    }
  }
  footSync();
}
// An ask's note with any pasted images: Claude Code reads an image from a path in the prompt.
// A choice's answer is the option(s) as words ("b) Orca"), the note after them — the
// recommended one too: "as you suggested" would leave a session that didn't write the ask, or
// lost it to a compaction, to guess which one.
function answerNote(id) {
  const text = (ui.drafts["note:" + id] || "").trim();
  const imgs = (ui.atts["ask:" + id] || []).map((x) => x.path);
  const a = askById(id);
  if (askOpts(a) && !optOwn(id) && !askPick(id)) {
    const c = optChosen(a);
    if (c.is.length) return [optWords(a, c.is) + (text ? ` — ${text}` : ""), ...imgs].join(" ");
  }
  return [text, ...imgs].filter(Boolean).join(" ");
}
// A choice left as recommended, with nothing added: its tag says As suggested.
function optAsSuggested(id) {
  const a = askById(id);
  if (!askOpts(a) || optOwn(id) || askPick(id) || (ui.drafts["note:" + id] || "").trim() || (ui.atts["ask:" + id] || []).length) return false;
  return optChosen(a).rec;
}
// An ask written as a choice: hq parses its `a) …` lines into `opts` (hqlib ask_options) and the
// board shows them as buttons. Untouched, it goes as the option(s) marked recommended; ✎ None of
// these makes the note box the whole answer, else the box is a note sent along with the pick.
// The picks are kept with the drafts ("opt:<id>": option indexes, "-" for none ticked), so they
// survive a reload as a half-written note does.
const askOpts = (a) => (a && a.opts && Array.isArray(a.opts.options) && a.opts.options.length ? a.opts : null);
function askById(id) { for (const t of tasks()) for (const a of t.asks || []) if (a.id === id) return a; return null; }
const askQ = (a) => (askOpts(a) ? a.opts.question : a.text);
const optOwn = (id) => ui.drafts["optown:" + id] === "1";
function optPicks(id) {
  const v = ui.drafts["opt:" + id];
  return v === undefined || v === "" ? null : v === "-" ? [] : String(v).split(",").map(Number).filter((i) => Number.isInteger(i));
}
// What a choice goes out as: the options picked, or (rec) the recommended ones. A one-choice
// question picked and un-picked is back to the recommendation; a several-choice one, once
// touched, is exactly its ticks.
function optChosen(a) {
  const o = askOpts(a), p = optPicks(a.id);
  if (p !== null && (o.multi || p.length)) return { is: p.filter((i) => o.options[i]), rec: false };
  const r = o.options.map((x, i) => (x.rec ? i : -1)).filter((i) => i >= 0);
  return { is: o.multi ? r : r.slice(0, 1), rec: true };
}
const optWords = (a, is) => is.map((i) => `${a.opts.options[i].key}) ${a.opts.options[i].label}`).join(", ");
function optMissing(id) {
  const a = askById(id);
  if (!askOpts(a)) return false;
  if (optOwn(id)) return !(ui.drafts["note:" + id] || "").trim() && !(ui.atts["ask:" + id] || []).length;
  return !optChosen(a).is.length;
}
// The options as buttons. A click picks (the ask's card and the task's card share the picks);
// Send is what answers.
// strict (a task's window, where only what you picked goes): the recommended one isn't drawn as ticked.
function optChips(a, narrow, strict) {
  const o = a.opts, c = optChosen(a), own = optOwn(a.id), busy = ui.resolving.has(a.id);
  return o.options.map((x, i) => {
    const on = !own && !c.rec && c.is.includes(i), def = !strict && !own && c.rec && c.is.includes(i);
    const mark = o.multi ? (on || def ? "☑" : "☐") : narrow ? "" : x.key;
    const act = `data-action="opt-pick" data-i="${i}"`;
    const tip = [x.desc, x.rec && !strict ? T("Recommended — it goes as this unless you pick another", "推荐——不点也按它回答") : ""].filter(Boolean).join(" · ");
    return `<button class="qchip ${on ? "on" : ""} ${def ? "def" : ""}" ${act} data-id="${esc(a.id)}" ${busy ? "disabled" : ""} ${tip ? `title="${esc(tip)}"` : ""}>${mark ? `<span class="qc-k">${mark}</span>` : ""}${esc(x.label)}${x.rec && !narrow ? `<span class="qc-rec">${T("recommended", "推荐")}</span>` : ""}${x.desc && !narrow ? `<span class="qc-d">${esc(x.desc)}</span>` : ""}</button>`;
  }).join("");
}
// What an answered ask leaves behind of its picks, and putting it back on Undo.
const OPT_KEYS = ["opt:", "optown:"];
function takeOpt(id) { const was = OPT_KEYS.map((k) => ui.drafts[k + id]); OPT_KEYS.forEach((k) => delete ui.drafts[k + id]); ui.optNote && ui.optNote.delete(id); return was; }
function putOpt(id, was) { OPT_KEYS.forEach((k, i) => { if (was && was[i] !== undefined) ui.drafts[k + id] = was[i]; }); }

function renderMyTodos() {
  const items = [];
  let total = 0;
  for (const t of todoTasks())
    for (const x of myTodos(t).concat(waitTodos(t), laterTodos(t))) { if (asMerge(t, x)) continue; total++; if (taskMatches(t, x.text)) items.push([t, x]); }      // (one with a Merge button is that row)
  // A card may still carry the old free-text "waiting on you" field (written before it was
  // folded into @me todos). Show it here as a todo rather than lose it; ticking clears it.
  const waiting = todoTasks().filter((t) => t.waiting_on_me);
  total += waiting.length;
  const legacy = waiting.filter((t) => taskMatches(t, t.waiting_on_me));
  // Newest first; each shows how long it has been waiting (amber after STALE_DAYS).
  const since = (iso) => Date.parse(iso || "") || 0;
  items.sort((a, b) => since(b[1].created) - since(a[1].created));
  legacy.sort((a, b) => since(b.waiting_since) - since(a.waiting_since));
  const age = (iso) => {
    const ms = since(iso);
    if (!ms) return "";
    const days = (Date.now() - ms) / 86400000;
    const label = ago(iso).replace(" ago", "").replace(/前$/, "");
    return `<span class="age ${days >= 7 ? "stale old" : days >= STALE_DAYS ? "stale" : ""}" title="${T("Waiting since", "开始等待于")} ${esc(new Date(ms).toLocaleString())}">${label}</span>`;
  };
  // Recently ticked items stay in view (struck through, with Undo) for an hour. After that,
  // reopen from the task itself — every change is also in the card's log.
  ui.recent = ui.recent.filter((r) => Date.now() - r.at < RECENT_MS);
  const recent = ui.recent.filter((r) => {
    const t = taskById(r.task);
    const x = t && t.todos.find((y) => y.i === r.i);
    return x && x.state !== "open" && taskMatches(t, r.text);
  });
  // By date first, the overdue on top; then the ones with none; what you put off folds at the end.
  const held = items.filter(([, x]) => !putOff(x) && waitsFor(x));
  const dated = items.filter(([, x]) => !putOff(x) && x.due).sort((a, b) => a[1].due.localeCompare(b[1].due));
  const undated = items.filter(([, x]) => !putOff(x) && !x.due && !waitsFor(x));
  const off = items.filter(([, x]) => putOff(x)).sort((a, b) => a[1].later.localeCompare(b[1].later));
  const src = (t) => `<div class="meta src"><span class="tid link" data-action="goto" data-task="${esc(t.id)}">${esc(t.id)}</span> ${esc(t.title)}</div>`;
  const grp = (name, n) => `<div class="tgrp">${name} <span>${n}</span></div>`;
  // What you wait for that has moved: first, with its buttons.
  const fresh = freshWaits().filter(([t, w]) => taskMatches(t, `${w.who} ${w.what || ""} ${w.name}`));
  const news = fresh.length ? `<div class="inbox-list">${grp(T("What you wait for has moved", "等的事有新进展"), fresh.length)}${fresh.map(([t, w]) => `<div class="it-w">${watchRow(t, w)}${src(t)}</div>`).join("")}</div>` : "";
  const wraps = freshWraps().filter(([t, w]) => taskMatches(t, w.name));
  const ends = wraps.length ? `<div class="inbox-list">${grp(T("Ready to close", "可以收尾了"), wraps.length)}${wraps.map(([t, w]) => `<div class="it-w">${watchRow(t, w)}${src(t)}</div>`).join("")}</div>` : "";
  const note = filterNote(items.length + legacy.length, total) + wishBox() + mergeBox() + news + ends;
  const others = strayTasks().flatMap((t) => myTodos(t).filter((x) => taskMatches(t, x.text) && !asMerge(t, x)).map((x) => [t, x]));
  const loose = strayTasks().filter((t) => t.waiting_on_me && taskMatches(t, t.waiting_on_me)), stray = others.length + loose.length;
  const legacyRow = (t) => `
    <div class="todo it">
      <span class="box" title="${T("Handled (you can undo)", "处理好了（可以撤销）")}" data-action="clear-waiting" data-task="${esc(t.id)}"></span>
      <div class="it-t"><span class="t clickable" title="${T("Show context", "查看上下文")}" data-action="ctx" data-kind="waiting" data-task="${esc(t.id)}">${esc(t.waiting_on_me)}</span>${src(t)}</div>
      ${age(t.waiting_since)}
    </div>`;
  const open = ui.strayOpen || Boolean(filterText() && stray);
  const tail = () => `${stray ? `<button class="td-fold stray" data-action="stray-todos" aria-expanded="${open}">${open ? "▾" : "▸"} ${T(`${stray} on tasks outside Focus`, `不在「今天」的任务里还有 ${stray} 条`)}</button>${open ? `<div class="inbox-list">${loose.map(legacyRow).join("")}${others.map(row).join("")}</div>` : ""}` : ""}
    ${parkedTasks().length || reviewItems().yours ? `<p class="meta td-note">${T("What is put aside or to be reviewed isn't counted here.", "放着的任务里的待办、待审的 PR 和文档都不算在这里的数字里。")}</p>` : ""}`;
  const row = ([t, x]) => `
    <div class="todo it">
      <span class="box" title="${T("Mark done (you can undo)", "标为完成（可以撤销）")}" data-action="todo" data-task="${esc(t.id)}" data-i="${x.i}" data-state="done" data-from="open" data-text="${esc(x.text)}"></span>
      <div class="it-t"><span class="t clickable" title="${T("Show context", "查看上下文")}" data-action="ctx" data-kind="todo" data-task="${esc(t.id)}" data-i="${x.i}">${esc(x.text)}</span>${src(t)}</div>
      ${age(x.created)}${dateButton(t, x, "needs")}
      <button class="icon x" title="${T("Won't do (you can undo)", "不做（可以撤销）")}" data-confirm="${T("Won't do?", "不做？")}" data-action="todo" data-task="${esc(t.id)}" data-i="${x.i}" data-state="drop" data-from="open" data-text="${esc(x.text)}">✕</button>
    </div>`;
  if (!items.length && !recent.length && !legacy.length) return `${note || `<div class="empty">${T("Nothing waiting on you.", "没有在等你的事。")}</div>`}${tail()}`;
  // What waits, folded with what it waits for in sight: one filed there wrongly is seen, not lost.
  const conds = [...new Set(held.map(([, x]) => waitsFor(x)))];
  const now = dated.length + legacy.length + undated.length;
  return `${note}<div class="inbox-list">` + (now && (held.length || off.length) ? grp(T("You can do now", "现在能做"), now) : "") + dated.map(row).join("") + legacy.map(legacyRow).join("") + undated.map(row).join("") + recent.map((r) => `
    <div class="todo it ${r.to === "drop" ? "dropped" : "done"}">
      <span class="box ${r.to === "drop" ? "dropped" : "done"}">${r.to === "drop" ? "–" : "✓"}</span>
      <div class="it-t"><span class="t">${esc(r.text)}</span>
        <div class="meta src">${r.to === "drop" ? T("won't do", "不做") : T("done", "已完成")} ${ago(new Date(r.at).toISOString())} · ${T("undo available for an hour", "1 小时内可以撤销")} · <span class="tid link" data-action="goto" data-task="${esc(r.task)}">${esc(r.task)}</span></div></div>
      <button class="btn small" data-action="undo-todo" data-task="${esc(r.task)}" data-i="${r.i}">${T("Undo", "撤销")}</button>
    </div>`).join("") + (held.length ? `<button class="tgrp fold" data-action="wait-todos" aria-expanded="${Boolean(ui.waitTodos)}" title="${T("They can't be started yet, so they aren't counted. Give one a day and it moves up", "还不能开始，所以不计入角标。给它定个日期就会移到上面")}">${ui.waitTodos ? "▾" : "▸"} ${T(`Waiting for something ${held.length}`, `等条件 ${held.length}`)}<span class="conds">${esc(conds.join(T(" · ", "、")))}</span></button>${ui.waitTodos ? held.map(row).join("") : ""}` : "") + (off.length ? `<button class="tgrp fold" data-action="later-todos" aria-expanded="${Boolean(ui.laterTodos)}">${ui.laterTodos ? "▾" : "▸"} ${T(`${off.length} for later, not counted`, `以后再提 ${off.length}，不计入角标`)}</button>${ui.laterTodos ? off.map(row).join("") : ""}` : "") + `</div>${tail()}`;
}

// The scrolling boxes render() rebuilds (Needs you's columns are drawn once): on To review its
// list; in Focus and on a project's page a lane's card list and the lanes' grid where it scrolls as a
// whole (narrow windows), with Focus's list of what is put aside and a project's two columns. Keyed by the page (and the project), the lane and the box's
// place among its kind, so a lane gets its own scroll back even when cards move between lanes. Kept
// across renders in ui.laneScroll, so coming back to a page from another tab finds them where they were.
const LANE_SCROLLERS = { "#today-focus": ".lane-body, .board, .td-list", "#review": ".td-body", "#proj-view": ".lane-body, .board, .pd-info, .pd-main, .pscroll" };
function laneScrollKeys() {
  const seen = {};
  const sel = Object.entries(LANE_SCROLLERS).map(([box, xs]) => xs.split(", ").map((x) => `${box} ${x}`).join(", ")).join(", ");
  return [...document.querySelectorAll(sel)]
    .map((el) => {
      const page = el.closest("#today-focus") ? "focus" : el.closest("#review") ? "review" : "proj:" + (ui.proj || "");
      const base = [page, (el.closest("[data-lane]") || {}).dataset?.lane || "", el.className].join("|");
      seen[base] = (seen[base] || 0) + 1;
      return [el, base + "|" + seen[base]];
    });
}
function grabLaneScrolls() {
  ui.laneScroll = ui.laneScroll || {};
  for (const [el, k] of laneScrollKeys()) ui.laneScroll[k] = el.scrollTop;
}
function restoreLaneScrolls() {
  for (const [el, k] of laneScrollKeys()) if (ui.laneScroll[k]) el.scrollTop = ui.laneScroll[k];
}

// Needs you: what Claude asks (a line instead of a column when nothing), what you are to do, what
// you jotted down.
function renderNeeds() {
  const asks = askTasks().reduce((n, t) => n + openAsks(t).length, 0) + livePrompts().length;
  const todos = todoTasks().reduce((n, t) => n + myTodos(t).length + (t.waiting_on_me ? 1 : 0), 0);
  const unsorted = unsortedNotes().length;
  const h = (ln, name, n, hint) => `<span class="ld"></span><span class="name">${name}</span><span class="cnt">${n}</span><span class="hint">${hint}</span>`;
  const rec = recAll(), recN = rec.asks.length + rec.prompts.reduce((n, x) => n + x.n, 0);
  $("#asks-h").innerHTML = h("you", T("Answer", "回答"), asks, T("Claude is asking", "Claude 在问")) + (recN ? `<button class="btn small all-rec" data-action="all-rec"
    title="${T("Send every choice as it stands — untouched ones as Claude recommended — and every question menu waiting in a terminal that has an answer for each question. Yes/No questions are left for you", "把每道选择题按现在的样子发出——没动过的按 Claude 的推荐；终端在等的提问，每题都有答案的也一起交回。只回答可以/不要的问题不动，留给你")}">${T(`All as recommended (${recN})`, `全部按推荐（${recN}）`)}</button>` : "");
  $("#mytodos-h").innerHTML = h("ready", T("Do", "去做"), todos + freshWaits().length + freshWraps().length, T("what is due comes first", "有日期的在前"));
  $("#notes-h").innerHTML = h("run", T("Jotted", "记下的"), unsorted, T("unsorted, and the last two days", "未分拣的，和最近两天的"));
  $("#asks").innerHTML = asks ? renderAsks() : "";
  $("#asks-lane").hidden = !asks;
  $("#needs-calm").hidden = Boolean(asks);
  $("#needs-calm").innerHTML = asks ? "" : renderAsks();
  $("#needs-cols").classList.toggle("noask", !asks);
  $("#mytodos").innerHTML = renderMyTodos();
  const chose = choseItems();
  $("#chose-lane").hidden = !chose.length;
  $("#chose-h").innerHTML = h("done", T("Decided for you", "替你定的"), chose.length, T("settled without asking", "没问你、直接定的"));
  $("#chose").innerHTML = renderChose(chose);
  $("#notes").innerHTML = renderNotes();
  renderLook();
}

// ---- "Decided for you": what sessions settled without asking (`chose:` in an hq-update, a log line
// that opens with [chose]), for three days or until you say it is fine.
const CHOSE_RE = /^\[chose\]\s+/, CHOSE_DAYS = 3, CHOSE_SHOWN = 5;
// What you have dealt with is in the card's seen record (`ch`), so a phone and the Mac agree.
const choseSeen = (t) => { const r = ui.seenCards && ui.seenCards[t.id]; return list(r && r.ch); };
function choseRecent(t) {
  if (!String(t.body).includes("[chose]") && !list(t.history && t.history.log).join().includes("[chose]")) return [];
  const since = Date.now() - CHOSE_DAYS * 86400000;
  return logEntries(t).filter((e) => CHOSE_RE.test(e.text) && Date.parse(e.date.replace(" ", "T")) >= since).map((e) => {
    const text = e.text.replace(CHOSE_RE, ""), id = hashText(e.date + text);
    return { t, id, key: `${t.id}|${id}`, text, date: e.date };
  });
}
function choseItems() {
  return tasks().filter((t) => t.id !== secId()).flatMap((t) => {
    const seen = choseSeen(t);
    return choseRecent(t).filter((x) => !seen.includes(x.id) && taskMatches(t, x.text));
  }).sort((a, b) => b.date.localeCompare(a.date));
}
function choseSet(key, off, quiet) {
  const [tid, id] = key.split("|"), t = taskById(tid);
  if (!t || !ui.seenCards) return;
  const kept = new Set(choseRecent(t).map((x) => x.id));   // an older one no longer shows: forget it
  const rest = choseSeen(t).filter((x) => x !== id && kept.has(x));
  putSeen({ [tid]: { ch: (off ? rest.concat(id) : rest).slice(-200) } });
  if (off && !quiet) toast(T("Fine as it is", "就这样"), false, () => choseSet(key, false));
  render();
}
async function choseSend(key) {
  const x = choseItems().find((y) => y.key === key), k = "chose:" + key, words = draft(k).trim();
  if (!x || !words) return;
  const what = `without asking me: "${x.text}". Change it: ${words}`;
  const got = await handOff(x.t, "chose|" + key, `[HQ board] On ${x.t.id} you settled this ${what}`,
    `This session works on HQ task ${x.t.id}: ${x.t.title}. Read the task card. An earlier session on it settled this ${what}`,
    (place) => T(`Started a session on ${x.t.id} (${place}) to change it`, `已在 ${x.t.id} 上新开一个 session（${place}）去改`), true);
  if (!got) return;                  // nobody took it: what you wrote stays
  delete ui.drafts[k]; saveDrafts();
  ui.choseEdit = null;
  choseSet(key, true, true);
}
function renderChose(items) {
  const shown = ui.choseAll ? items : items.slice(0, CHOSE_SHOWN);
  return shown.map(({ t, key, text, date }) => {
    const open = ui.choseEdit === key, busy = ui.handing.has("chose|" + key), k = "chose:" + key;
    return `<div class="chose"><div class="c-t">${inline(text)}<div class="meta src"><span class="tid link" data-action="goto" data-task="${esc(t.id)}">${esc(t.id)}</span> ${esc(t.title)} · ${ago(date.replace(" ", "T"))}</div></div>
      <button class="btn small ghost" data-action="chose-ok" data-key="${esc(key)}" title="${T("Fine: take it off this list", "没问题，从这里拿掉")}">${T("OK", "知道了")}</button>
      <button class="btn small ${open ? "on" : ""}" data-action="chose-edit" data-key="${esc(key)}" title="${T("Tell its session what to do instead", "告诉它的 session 改成什么")}">${T("Change", "改")}</button>
      ${open ? `<div class="row nowrap"><input class="note" data-key="${esc(k)}" data-enter="chose" data-ckey="${esc(key)}" placeholder="${T("What it should be instead", "改成什么")}" value="${esc(draft(k))}"><button class="btn small primary" data-action="chose-send" data-key="${esc(key)}" ${busy ? "disabled" : ""}>${busy ? T("Sending…", "发送中…") : T("Send", "发送")}</button></div>` : ""}</div>`;
  }).join("") + (items.length > CHOSE_SHOWN ? `<button class="btn small ghost" data-action="chose-all">${ui.choseAll ? T("Show fewer", "收起") : T(`${items.length - CHOSE_SHOWN} more`, `还有 ${items.length - CHOSE_SHOWN} 条`)}</button>` : "");
}

// ---- quick notes (`hq inbox`): a line, link or screenshot jotted in the header box or with the
// pet's shortcut (⌃⌥⌘N). A cheap model files it — a new task, a todo or a log line on a task, or
// your own todo — and what it isn't sure of waits here. Every note can be moved with a click.
const notes = () => (ui.board && ui.board.inbox) || [];
// A scanned message the sorter would skip waits too, folded away, and isn't counted as to sort.
const unsortedNotes = () => notes().filter((x) => x.state === "unsorted" && !x.skip);
function destLabel(d) {
  if (!d || d.kind === "unsorted") return T("unsorted", "未分拣");
  if (d.kind === "task") return (d.title ? T(`new task “${d.title}”`, `新任务「${d.title}」`) : T("new task", "新任务")) + (d.project ? ` · ${d.project}` : "");
  if (d.kind === "todo") return `${d.task} ${T("todo", "待办")} @${d.owner || "me"}`;
  if (d.kind === "note") return `${d.task} ${T("log", "记录")}`;
  if (d.kind === "update") return `${d.task} ${T("update", "更新")}${updateDetail(d)}`;
  return T("your todo", "我的待办");
}
const STATUS_WORD = { active: T("ready", "待推进"), blocked: T("blocked", "等别人"), "waiting-on-me": T("needs you", "等你"), done: T("done", "完成"), abandoned: T("abandoned", "放弃") };
// What an update changes beyond its log line — so its buttons (close the task, tick this todo or
// that one) read apart. A single todo is named; AppMain.updateDetail says it the same way.
function updateDetail(d) {
  const done = d.done || [];
  const short = (t) => { t = String(t).replace(/^@\S+\s+/, ""); return t.length > 24 ? t.slice(0, 23) + "…" : t; };
  return [d.status ? `→ ${STATUS_WORD[d.status] || d.status}` : "", d.next ? T("next", "下一步") : "", d.state ? T("state", "状态说明") : "",
    done.length === 1 ? `✓ ${short(done[0])}` : done.length ? T(`✓ ${done.length} todos`, `勾掉 ${done.length} 条待办`) : ""]
    .filter(Boolean).map((b) => " · " + b).join("");
}
// The full change, for a sorted update's row and a button's tooltip.
function updateText(d) {
  return [d.status ? `${T("Status", "状态")} → ${STATUS_WORD[d.status] || d.status}` : "", d.next ? `${T("Next", "下一步")}: ${d.next}` : "",
    d.state ? `${T("State", "状态说明")}: ${String(d.state).replace(/\n/g, " / ")}` : "", ...(d.done || []).map((t) => `✓ ${t}`)].filter(Boolean).join("\n");
}
const destKey = (d) => d.kind === "update" ? JSON.stringify([d.task, d.status || "", d.next || "", d.state || "", d.done || []])
  : [d.kind, d.task || "", d.kind === "task" ? d.title : ""].join("|");
// Where a note could go: the model's pick and its alternatives, each once.
function noteGuesses(x) {
  const seen = new Set(), out = [];
  for (const d of [x.dest, ...(x.alts || [])]) {
    if (!d || !d.kind) continue;
    const k = destKey(d);
    if (!seen.has(k)) { seen.add(k); out.push(d); }
  }
  return out;
}
function destChip(x, d, extra = "", label = destLabel(d)) {
  return `<button class="chip link dest ${extra}" data-action="note-move" data-id="${esc(x.id)}" data-dest="${esc(JSON.stringify(d))}" title="${esc(d.kind === "update" ? [updateText(d), d.text].filter(Boolean).join("\n") : d.text || d.title || "")}">${esc(label)}</button>`;
}
// The title of the sorter's "new task" guess. With none, hq has the cheap model write a short one
// when the chip is clicked (the note itself goes into the goal), not the note cut at 60 characters.
function noteTitle(x) {
  const g = noteGuesses(x).find((d) => d.kind === "task");
  return g ? g.title : "";
}
function renderNotes() {
  const all = notes();
  if (!all.length) return "";
  const f = filterText();
  const shown = all.filter((x) => !f || [x.text, x.dest && (x.dest.text || x.dest.title), x.task].join(" ").toLowerCase().includes(f));
  const items = shown.filter((x) => !(x.state === "unsorted" && x.skip));
  const skips = shown.filter((x) => x.state === "unsorted" && x.skip);
  const open = unsortedNotes().length;
  const picker = (x) => {
    const k = "note-pick:" + x.id;
    // Preselect the task it is filed on — not a card it created, which it can't be filed onto.
    const pick = ui.drafts[k] || (x.dest && x.dest.kind === "task" ? "" : x.task) || "";
    const choices = tasks().filter(isOpen).filter((t) => t.id !== secId());
    return `<div class="qnote-pick">
      <select data-key="${esc(k)}"><option value="">${T("Choose a task…", "选一个任务…")}</option>
        ${choices.map((t) => `<option value="${esc(t.id)}" ${t.id === pick ? "selected" : ""}>${esc(t.id)} · ${esc(t.title)}</option>`).join("")}</select>
      <button class="btn small" data-action="note-to-task" data-id="${esc(x.id)}" data-kind="todo" ${pick ? "" : "disabled"}>${T("As a todo", "作为待办")}</button>
      <button class="btn small" data-action="note-to-task" data-id="${esc(x.id)}" data-kind="note" ${pick ? "" : "disabled"}>${T("As a log line", "作为记录")}</button>
      <span class="spacer"></span>
      ${x.dest && x.dest.kind === "task" && x.state === "sorted" ? "" : destChip(x, { kind: "task", title: noteTitle(x) })}
      ${!secId() || (x.dest && x.dest.kind === "me" && x.state === "sorted") ? "" : destChip(x, { kind: "me" })}
      ${x.state === "sorted" ? destChip(x, { kind: "unsorted" }, "ghost") : ""}
    </div>`;
  };
  // A conversation or issue from `hq feed`: its first line is "Zulip · <title> · <url>" (or
  // "Jira · …"); the lines after it are clamped to a few until the note is opened.
  const feedText = (x, isOpen) => {
    const [head, ...body] = String(x.text || "").split("\n");
    const parts = head.split(" · ");
    const url = parts.length >= 3 ? parts.pop() : "";
    const [src, ...title] = parts;
    return `<span class="t"><span class="chip">${esc(src)}</span> ${url ? `<a href="${webHref(url)}" data-action="link" data-url="${esc(url)}" title="${esc(url)}">${esc(title.join(" · "))}</a>` : esc(title.join(" · "))}</span>
      <div class="feed-msgs ${isOpen ? "open" : ""}">${esc(body.join("\n"))}</div>`;
  };
  const imgs = (x) => (x.images || []).map((p, i) => `<span class="chip link" data-action="open" data-path="${esc(p)}" title="${esc(p)}">${T("image", "图")} ${i + 1}</span>`).join(" ");
  const row = (x) => {
    const isOpen = ui.noteOpen.has(x.id);
    const d = x.dest;
    let meta = "", chips = "", side = "";
    if (x.state === "sorting") meta = `<span class="sorting">${T("Sorting…", "分拣中…")}</span>`;
    else if (x.state === "dropped") {
      meta = T("deleted", "已删掉");
      side = `<button class="btn small" data-action="note-restore" data-id="${esc(x.id)}">${T("Restore", "恢复")}</button>`;
    } else if (x.state === "unsorted") {
      meta = x.error ? `<span class="bad">${T("Couldn't sort", "没分拣成")}: ${esc(x.error)}</span>`
        : x.reason ? `${T("Not sure", "没把握")} · ${esc(x.reason)}` : (x.by === "user" ? T("moved back here", "改回了未分拣") : "");
      // A scanned message is never filed by itself: its best guess is the button that takes it.
      const feed = ["zulip", "jira"].includes(x.via);
      // Not "not sure": it waits because it came from outside, whatever the confidence.
      if (feed && !x.error) meta = x.skip ? `${T("Likely nothing for you", "看着不用管")}${x.reason ? ` · ${esc(x.reason)}` : ""}` : esc(x.reason || "");
      // Take is the model's own pick, never an alternative standing in for a pick that failed.
      chips = noteGuesses(x).map((g, i) => feed && i === 0 && g === x.dest && !x.skip && !x.error ? destChip(x, g, "take", `${T("Take", "采纳")} → ${destLabel(g)}`) : destChip(x, g)).join("") + startChip(x) +
        `<button class="chip link ghost" data-action="note-change" data-id="${esc(x.id)}">${isOpen ? T("Fewer", "收起") : T("Somewhere else…", "放别处…")}</button>`;
      side = feed ? `<button class="btn small" title="${T("Drop it (you can restore it)", "不要了（可以恢复）")}" data-action="note-drop" data-id="${esc(x.id)}">${T("Drop", "不要")}</button>`
        : `<button class="icon x" title="${T("Delete (you can restore it)", "删掉（可以恢复）")}" data-action="note-drop" data-id="${esc(x.id)}">✕</button>`;
    } else {
      const tid = x.task || (d && d.task);
      const where = d && d.kind === "task" ? T("new task", "新任务") : d && d.kind === "todo" ? `${T("todo", "待办")} @${esc(d.owner || "me")}`
        : d && d.kind === "note" ? T("log", "记录") : d && d.kind === "update" ? T("update", "更新") : T("your todo", "我的待办");
      meta = `→ ${tid ? `<span class="tid link" data-action="goto" data-task="${esc(tid)}">${esc(tid)}</span> ` : ""}${where}: ${esc(d ? d.text || d.title || "" : "")}` +
        `<span class="by">${x.by === "user" ? T(" · moved by you", " · 你改的") : ""}</span>` +
        (d && d.kind === "update" ? `<div class="upd">${esc(updateText(d)).replace(/\n/g, "<br>")}</div>` : "");
      // The other places — always shown when one of them only adds to this one (closing the task,
      // ticking a todo it wasn't sure of): those are buttons waiting for a click, not guesses.
      const others = noteGuesses(x).filter((g) => destKey(g) !== destKey(d) && (g.kind === "update" || !(g.kind === d.kind && (g.task || "") === (d.task || ""))));
      const waiting = others.filter((g) => g.kind === "update" && g.task === d.task);
      chips = (isOpen ? others : waiting).map((g) => destChip(x, g)).join("");
      const fresh = noteFresh(x);
      side = (fresh ? `<button class="btn small primary" data-action="launch" data-task="${esc(fresh.id)}" ${ui.launching.has(fresh.id) ? "disabled" : ""} title="${T("Start a session on it", "给它开一个 session")}">${launchWord(fresh)}</button>` : "") + `<button class="btn small ${isOpen ? "" : "ghost"}" data-action="note-change" data-id="${esc(x.id)}" title="${T("Put it somewhere else", "放到别处")}">${T("Move", "改")}</button>`;
    }
    return `<div class="qnote it ${x.state} ${isOpen ? "open" : ""}">
      <div class="it-t">${["zulip", "jira"].includes(x.via) ? feedText(x, isOpen) : `<span class="t" title="${esc(x.text)}">${esc(x.text)}</span>`} ${imgs(x)}
        <div class="meta src">${meta}</div>
        ${chips ? `<div class="dests">${chips}</div>` : ""}
        ${isOpen && ["unsorted", "sorted"].includes(x.state) ? picker(x) : ""}
      </div>
      <span class="age" title="${esc(new Date(x.at).toLocaleString())}">${ago(x.at).replace(" ago", "").replace(/前$/, "")}</span>
      ${side}
    </div>`;
  };
  // What the sorter would skip, folded under the list: one click shows them.
  const skipBox = skips.length ? `<button class="chip link ghost skips" data-action="note-skips">${ui.showSkips || f ? "▾" : "▸"} ${T(`${skips.length} likely nothing for you`, `${skips.length} 条看着不用管`)}</button>
    ${ui.showSkips || f ? `<div class="inbox-list notes">${skips.map(row).join("")}</div>` : ""}` : "";
  return `<div class="group-title">${T("Quick notes", "记下的")} ${open ? `<span class="n hot">${open}</span>` : ""}<span class="meta">${T("unsorted, and the last two days", "未分拣的，和最近两天的")}</span></div>${filterNote(shown.length, all.length)}<div class="inbox-list notes">${items.map(row).join("")}</div>${skipBox}`;
}
// Moves a note; the toast's Undo puts it back where it was.
async function noteMove(id, dest, quiet) {
  // One move per note at a time: a new task may wait on the model for its title, and a second
  // click meanwhile would finish first and then be taken back by the first.
  if (ui.noteMoving.has(id)) return toast(T(`${id} is still being filed`, `${id} 还在放`));
  const x = notes().find((n) => n.id === id);
  const back = x && x.state === "sorted" ? x.dest : { kind: "unsorted" };
  if (dest.kind === "task" && !dest.title) toast(T(`${id}: writing a title for the new task…`, `${id}：正在给新任务起标题…`));
  ui.noteMoving.add(id);
  let got = null;
  try {
    const r = await apiObj("note-move", Object.assign({ id }, dest));
    ui.noteOpen.delete(id);
    got = r;
    if (!quiet) toast(`${id} → ${destLabel(r.state === "sorted" ? r.dest : null)}${r.left ? ` (${r.left})` : ""}`, false, () => noteMove(id, back, true));
  } catch (e) { toast(String(e.message || e), true); }
  finally { ui.noteMoving.delete(id); }
  await refresh();
  return got;
}
const noteText = (box) => box.value.replace(/\s*\n\s*/g, " ").trim();   // (a phone's box has lines; a note is one)
// `start`: with ⌘Enter, a note filed as a new task has its session started at once.
async function captureSubmit(start) {
  // A picture still being saved goes with its note, by the button or by Enter.
  if (ui.noteWait) return;
  if (ui.attBusy.has("capture")) {
    ui.noteWait = true;
    homeSync();
    if (!isPhone()) toast(T("Adding the picture…", "正在放图片…"));   // (a phone's button says so)
    while (ui.attBusy.has("capture")) await ui.attBusy.get("capture");
    ui.noteWait = false;
    homeSync();
  }
  const box = $("#capture");
  const text = noteText(box);
  const atts = ui.atts.capture || [];
  const images = atts.map((a) => a.path);
  if (!text && !images.length) return;
  box.value = "";
  delete ui.atts.capture;
  saveDrafts();
  renderCaptureAtts();
  if (ui.homeSheet) homeShut();
  let x;
  try { x = await apiObj("note-add", { text, images }); }
  catch (e) {
    // Put back what was typed and pasted, unless something new is already in the box.
    const now = $("#capture");
    if (!now.value && !(ui.atts.capture || []).length) { now.value = text; ui.atts.capture = atts; renderCaptureAtts(); }
    return toast(String(e.message || e), true);
  }
  toast(T("Noted — sorting…", "记下了，正在分拣…"));
  refresh();
  try {
    const r = await apiObj("note-sort", { id: x.id });
    const made = r.state === "sorted" && r.dest.kind === "task" && r.task;
    if (made && start) {
      await refresh();
      return launchMade(made);
    }
    if (made) filedToast(r, made);
    else if (r.state === "sorted") toast(`${T("Filed", "已放到")}: ${destLabel(r.dest)}`, false, () => noteMove(r.id, { kind: "unsorted" }, true));
    else toast(T("Not sure where it goes — it's waiting in Needs you", "没把握放哪——在「等你」里等你挑"));
  } catch (e) { toast(String(e.message || e), true); }
  refresh();
}
function renderCaptureAtts() {
  const list = ui.atts.capture || [];
  $("#capture-atts").innerHTML = list.map((a, i) => `<span class="att mini" title="${esc(a.path)}"><img src="${a.url}" alt=""><button class="icon" title="${T("Remove", "移除")}" data-action="att-remove" data-session="capture" data-i="${i}">✕</button></span>`).join("");
}

function renderWaitingUnused() {
  const items = tasks().filter((t) => isOpen(t) && t.waiting_on_me);
  if (!items.length) return "";
  return `<h3>${T("Waiting on you", "等你处理")} · ${items.length}</h3>` + items.map((t) => `
    <div class="card">
      <div class="meta"><span class="chip link" data-action="goto" data-task="${esc(t.id)}">${esc(t.id)}</span>${esc(t.title)}</div>
      <div class="ask-text clickable" title="${T("Show context", "查看上下文")}" data-action="ctx" data-kind="waiting" data-task="${esc(t.id)}">${esc(t.waiting_on_me)}</div>
      <div class="row"><button class="btn small" data-action="clear-waiting" data-task="${esc(t.id)}">${T("Handled", "处理好了")}</button></div>
    </div>`).join("");
}

const projectByName = (name) => projects().find((p) => p.name === name) || null;

// ---- A project's icon and color (T-063): on its tasks' cards, so a Focus of several projects
// reads at a glance. Its icon is what hq says (`icon`: a picture as a data URL, or a short text —
// an emoji or a letter or two), else a square drawn from its name: the first character of a
// Chinese name, the initials of two words, or a word's first two letters. Its color, behind that
// and down the card's left edge, is one of PROJ_HUES picked from its name; two projects asking for
// the same one take the next free hue, in the order the projects are listed (a project added later
// never changes an earlier one's; reordering or removing projects can swap two that collide).
// Pictures go into one <style> (by a hash of the name), not into every card's HTML. On a phone (no
// hover to name the icon) the card also shows the project's name (board.css .proj-n).
const PROJ_HUES = [212, 28, 146, 334, 266, 48, 186, 2, 96, 300, 236, 166];
function projHue(name) {
  const ps = projects();
  const key = ps.map((p) => p.name).join("\n");
  if (ui.hueKey !== key) {
    ui.hueKey = key;
    ui.hues = new Map();
    const used = new Set();
    for (const p of ps) {
      let i = parseInt(fnv(p.name), 36) % PROJ_HUES.length;
      for (let k = 0; k < PROJ_HUES.length && used.has(i); k++) i = (i + 1) % PROJ_HUES.length;
      used.add(i);
      ui.hues.set(p.name, PROJ_HUES[i]);
    }
  }
  return ui.hues.has(name) ? ui.hues.get(name) : PROJ_HUES[parseInt(fnv(name), 36) % PROJ_HUES.length];
}
const projTitle = (name) => { const pr = projectByName(name); return (pr && pr.title) || name; };
function projMono(name) {
  const label = String(projTitle(name)).replace(/^[^\p{L}\p{N}]+/u, "").trim() || String(name);   // not 《 or a quote
  if (/^[㐀-鿿豈-﫿]/.test(label)) return label[0];
  const words = label.split(/[\s\-_.·/:]+/).filter((w) => /^[A-Za-z]/.test(w));
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  const w = [...(words[0] || label.replace(/\s+/g, ""))];
  return w.length ? w[0].toUpperCase() + (w[1] || "").toLowerCase() : "?";
}
// The icon of project `name`, sized by `cls` (none: a line's text; "md", "lg"). No project: "".
function projIcon(name, cls = "", tip = true) {
  if (!name) return "";
  const pr = projectByName(name), ic = (pr && pr.icon) || null;
  const title = tip ? ` title="${esc(projTitle(name))}"` : "";
  const style = `style="--ph:${projHue(name)}"`;
  if (ic && ic.image) return `<span class="picon img ${cls}" data-pi="${fnv(name)}" ${style}${title}></span>`;
  if (ic && ic.text) return `<span class="picon txt ${cls}" ${style}${title}>${esc(ic.text)}</span>`;
  return `<span class="picon mono ${cls}" ${style}${title}>${esc(projMono(name))}</span>`;
}
// The pictures, one rule each, rewritten only when one changes.
function projIconStyles() {
  const pics = projects().filter((p) => p.icon && p.icon.image);
  const key = pics.map((p) => p.name + "\u0001" + p.icon.v).join("\n");
  if (key === ui.piconKey) return;
  ui.piconKey = key;
  let el = document.getElementById("picon-style");
  if (!el) { el = document.createElement("style"); el.id = "picon-style"; document.head.appendChild(el); }
  el.textContent = pics.map((p) => `.picon.img[data-pi="${fnv(p.name)}"]{background-image:url("${String(p.icon.image).replace(/["\\\n]/g, "")}")}`).join("\n");
}
// The phases a task's project goes through (a goal's, in order), for the drawer's picker.
const phasesOf = (t) => { const pr = projectByName(t.project || ""); return (pr && pr.kind === "goal" && pr.phases) || []; };
const projectClosed = (pr) => Boolean(pr && pr.defined && ["done", "abandoned"].includes(pr.status));
// Days from today to a YYYY-MM-DD date (negative: past), or null.
function daysUntil(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ""));
  if (!m) return null;
  const now = new Date();
  return Math.round((new Date(+m[1], m[2] - 1, +m[3]) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
}
function dueText(day) {
  const n = daysUntil(day);
  if (n === null) return "";
  const short = String(day).slice(5);
  const left = n > 0 ? T(`${n}d left`, `还剩 ${n} 天`) : n === 0 ? T("today", "今天") : T(`${-n}d late`, `过期 ${-n} 天`);
  return `<span class="pdue ${n < 0 ? "late" : n <= 7 ? "soon" : ""}" title="${T("Due", "截止")} ${esc(day)}">${T("due", "截止")} ${esc(short)} · ${left}</span>`;
}
const PKIND_LABEL = { goal: T("project", "项目"), duty: T("duty", "职责") };
const PSTATUS_LABEL = { active: T("active", "进行中"), paused: T("paused", "暂停"), done: T("done", "已完成"), abandoned: T("abandoned", "已放弃") };
// What a project heading says after its name: a goal's progress and deadline, a duty's load.
function projectSummary(pr) {
  if (!pr || !pr.defined) return "";
  const st = pr.stats || {};
  const bits = [];
  if (pr.kind) bits.push(`<span class="ptag ${esc(pr.kind)}">${PKIND_LABEL[pr.kind]}</span>`);
  if (pr.status && pr.status !== "active") bits.push(`<span class="ptag st">${PSTATUS_LABEL[pr.status] || esc(pr.status)}</span>`);
  if (pr.kind === "goal") {
    const total = (st.open || 0) + (st.done || 0);
    if (pr.due && !projectClosed(pr)) bits.push(dueText(pr.due));
    if (total) {
      const pct = Math.round(100 * (st.done || 0) / total);
      bits.push(`<span class="pprog" title="${T(`${st.done} of ${total} tasks done`, `${total} 个任务完成了 ${st.done} 个`)}"><span class="bar"><span style="width:${pct}%"></span></span>${st.done}/${total}</span>`);
    }
  } else if (pr.kind === "duty") {
    bits.push(`<span class="pload">${T(`${st.open || 0} open`, `${st.open || 0} 进行中`)}${st.done_7d ? T(` · ${st.done_7d} done this week`, ` · 本周完成 ${st.done_7d}`) : ""}</span>`);
  }
  return bits.join("");
}

// Latest activity of a live session in a project: bound to one of its tasks, or working in
// one of its directories.
function projectActivity(name) {
  if (!name) return 0;
  const pr = projects().find((p) => p.name === name);
  const paths = pr ? pr.paths.map((p) => p.replace(/\/+$/, "")) : [];
  let latest = 0;
  for (const s of ui.sessions) {
    const t = s.task && taskById(s.task);
    const cwd = s.cwd || "";
    if ((t && t.project === name) || paths.some((p) => cwd === p || cwd.startsWith(p + "/"))) {
      latest = Math.max(latest, Date.parse(s.updatedAt) || 0);
    }
  }
  return latest;
}

// Within a lane: tasks with a live session first, then ones that had a session, then the rest;
// ties go to open asks, then the most recently updated.
function taskRank(t) { return liveFor(t.id).length ? 2 : list(t.sessions).length ? 1 : 0; }
function compareTasks(a, b) {
  return taskRank(b) - taskRank(a) || openAsks(b).length - openAsks(a).length ||
    String(b.updated).localeCompare(String(a.updated)) || String(a.id).localeCompare(String(b.id));
}
// When its live sessions last did something (0: none) — what Active first orders a lane by.
const taskActivity = (t) => Math.max(0, ...liveFor(t.id).map((s) => Date.parse(s.updatedAt) || 0));
// The cards in a lane: with Active first on, the task whose session moved last comes first (in
// Focus over the order you added them in); the rest as before.
// Two things keep that from shuffling all the time: whatever moved in the last two minutes counts
// as "now" — sessions busy side by side keep their places instead of overtaking each other on
// every few-second refresh — and a lane, card grid or column the pointer is over keeps the order it
// shows until the pointer leaves (see steady()).
const HOT_MS = 2 * 60 * 1000, HOT = 8.64e15;
const hotAct = (ms) => (ms && Date.now() - ms < HOT_MS ? HOT : ms || 0);
function laneOrder(a, b, was = () => 0) {
  if (!ui.activeFirst) return compareTasks(a, b);
  const x = hotAct(taskActivity(a)), y = hotAct(taskActivity(b));
  return y - x || (x === HOT ? was(a, b) : 0) || compareTasks(a, b);
}
// Sorts a lane (or the project cards) by cmp and remembers what it showed under key; ties cmp leaves
// to was() keep that order. While the pointer is over the element carrying data-okey=key, the
// list stays as last shown (new items after), and the redraw waits until the pointer leaves.
function steady(key, items, cmp, idOf = (x) => x.id) {
  const prev = ui.shown[key] || [];
  const at = new Map(prev.map((id, i) => [id, i]));
  const pos = (x) => (at.has(idOf(x)) ? at.get(idOf(x)) : prev.length);
  const was = (a, b) => pos(a) - pos(b);
  const fresh = items.slice().sort((a, b) => cmp(a, b, was));
  let out = fresh;
  if (prev.length && ui.hover.has(key)) {
    out = items.slice().sort((a, b) => was(a, b) || cmp(a, b, was));
    if (out.some((x, i) => x !== fresh[i])) ui.heldBack = true;
  }
  ui.shown[key] = out.map(idOf);
  return out;
}

// The search box filters every tab: a task matches on its id, title, refs or project;
// an ask or a todo also on its own text.
const filterText = () => ui.filter.trim().toLowerCase();
function taskMatches(t, ...own) {
  const f = filterText();
  return !f || [t.id, t.title, list(t.refs).join(" "), t.project || "", ...own].join(" ").toLowerCase().includes(f);
}
// Above a filtered list: how much of it the filter shows, and a way out.
function filterNote(shown, total) {
  if (!filterText() || shown === total) return "";
  const q = esc(ui.filter.trim());
  return `<div class="fnote">${T(`Filter “${q}”: ${shown} of ${total}`, `筛选"${q}"：显示 ${shown} / ${total}`)}<button class="btn small ghost" data-action="clear-filter">${T("Clear", "清除")}</button></div>`;
}

// ------------------------------------------------------------------ lanes
// Focus and a project's page are boards of four columns, worked out from what the card and its sessions say —
// never stored: a session stopped on you puts a task in Needs you; else a session working, or something it
// started still running in the background, in Running (the card and the column say what it has for you); else
// anything you can do now (an open ask, a todo of yours) in Needs you; else a status of blocked, or of needs-you with only todos that wait for something, in Blocked; the
// rest is Ready to push on.
// Dragging a card into another column sets the status that belongs there (Running is the
// sessions' to decide). Recently done is a fifth, optional column.
const LANES = ["you", "run", "ready", "blocked"];
const LANE_NAME = { you: T("Needs you", "等你"), run: T("Running", "在跑"), ready: T("Ready", "待推进"), blocked: T("Blocked", "等别人"), done: T("Recently done", "最近完成") };
const LANE_HINT = {
  you: T("Something you can do now, or a session stopped for you", "你现在能动手的，或 session 停下来等你"),
  run: T("A session is working on it, or something it started runs in the background", "有 session 在干活，或它起的东西还在后台跑"),
  ready: T("Nothing running — start or resume a session", "没在跑——开一个或接上 session"),
  blocked: T("Waiting on someone or something else", "在等别人或别的事"),
  done: T("Finished in the last 3 days", "3 天内完成的"),
};
const STATUS_OF = { you: "waiting-on-me", ready: "active", blocked: "blocked", done: "done" };
const DONE_DAYS = 3;
// Yours to do now; the ones put off (`later`, a day still to come) wait out of the counts and lanes.
const putOff = (x) => Boolean(x.later) && x.later > dayIn(0);
const myOpen = (t) => t.todos.filter((x) => x.state === "open" && x.owner === "me");
// A todo that opens with something it waits for ("once the PR merges, …", "PR 合并后，…"; sessions are
// told to write it so) can't be started yet: it stays out of the counts and lanes too, until you give
// it a day or HQ sees its PR or build finish (which dates it: watch.py). Only for what happens without
// you, by the words in ON: one folded away by mistake costs more than one left in sight. hq reads
// them the same (cards.py, waits_for).
const WAIT_OWN = String.raw`我(?!的)|你|咱|有空|方便|看|读|跑|做|写|改(?!动)|试|装|安装|合并|部署|发布(?!会)|重启|打开|登录|从|跟|和|与|找|向|给|把|将|用(?!户)|问|联系|确认|核对|检查|审(?!批|核)|回复|答复|处理|填|提交|先`;
const WAIT_ON = String.raw`合并|合入|通过|跑完|修完|结束|出来|回来|回复|答复|回信|同意|批准|发布|上线|部署|到货|到账|寄到|变绿|恢复|(?:构建|编译|测试|部署|迁移|重算|同步|发布|审批|评审|训练|CI)\s*完成?|(?:要求|通知|提出)[^，,。；]{0,16}?`;
const WAIT_RES = [String.raw`^(?:once|after|when|as soon as)\s+(?!(?:i|you|we|my|your|there|\w+ing\s+(?:the|an?|it|this|that|these|with|on|to|up|pr|your))\b|\w+ing\s+#)([^,，]{1,60}?\s(?:merges?|merged|lands?|landed|passes|passed|finish(?:es|ed)|complete[sd]|ends|ended|repl(?:y|ies|ied)|answers|answered|approves|approved|returns|returned|ships|shipped|deploys|deployed|closes|closed|arrives|arrived|confirms|confirmed|comes|came|asks|asked|is|are|gets|goes)(?:\s[^,，]{1,40}?)?)[,，]\s*\S`,
  String.raw`^(?:等\s*)?((?!OWN)(?:[（(][^）)]*[）)]|[^，,。；：（(）)])+?\s*(?:ON))(?:(?:以后|之后|后)(?![的续端台面果])[，,]?|(?:的时候|时)[，,])\s*\S`,
  String.raw`^等\s*((?!OWN)(?:[（(][^）)]*[）)]|[^，,。；：（(）)])+?\s*(?:ON))(?:[，,]\s*|再|就)\S`,
  String.raw`^(?:等\s*)?(T-\d+(?:\s*[、和]\s*T-\d+)*\s*(?:完成|做完|结束))(?:以后|之后|后)(?![的续端台面果])[，,]?\s*\S`,
  String.raw`^等\s*(T-\d+(?:\s*[、和]\s*T-\d+)*\s*(?:完成|做完|结束))(?:[，,]\s*|再|就)\S`]
  .map((s) => new RegExp(s.replace("OWN", WAIT_OWN).replace("ON", WAIT_ON), "i"));
const WAIT_URLS = [String.raw`https?://github\.com/[A-Za-z0-9_./-]+/(?:pull|issues)/(\d+)[A-Za-z0-9_./#?=&%-]*`, String.raw`https?://[A-Za-z0-9_.:/#?=&%~+-]*?([A-Za-z0-9_-]+)/?(?![A-Za-z0-9_.:/#?=&%~+-])`].map((s) => new RegExp(s, "g"));
function waitsFor(x) {
  if (x.due || x.later) return "";
  const text = String(x.text).replace(/^[（(][^）)]{1,12}[）)]\s*/, "").replace(WAIT_URLS[0], "#$1").replace(WAIT_URLS[1], "$1");
  for (const re of WAIT_RES) { const m = text.match(re); if (m) return m[1].trim(); }
  return "";
}
const myTodos = (t) => myOpen(t).filter((x) => !putOff(x) && !waitsFor(x));
const waitTodos = (t) => myOpen(t).filter((x) => !putOff(x) && waitsFor(x));
const laterTodos = (t) => myOpen(t).filter(putOff);
const isRunning = (t) => liveFor(t.id).some((s) => liveState(s) === "busy" || bgRunning(s));
// What a task has for you to do now, wherever its card is.
// News on what it waits for, and that it can be closed, are yours to pass on.
const forYou = (t) => openAsks(t).length + myTodos(t).length + (t.waiting_on_me ? 1 : 0)
  + waitNews(t).length + watched(t).filter((w) => w.kind === "wrap" && untold(w)).length;
function lane(t) {
  if (!isOpen(t)) return "done";
  const live = liveFor(t.id);
  if (live.some((s) => liveState(s) === "waiting")) return "you";
  if (isRunning(t)) return "run";
  // Whatever you can do now, as Needs you counts it: a status of blocked doesn't hide it.
  if (forYou(t)) return "you";
  if (t.status === "blocked" || (t.status === "waiting-on-me" && waitTodos(t).length)) return "blocked";
  // Waiting on you only for what you put off: not yet.
  if (t.status === "waiting-on-me" && !laterTodos(t).length) return "you";
  return "ready";
}
// By the day it was closed (hq stamps `closed`), not its last update: a note on a task finished
// weeks ago doesn't bring it back. Cards closed before hq stamped it fall back to `updated`.
const daysSince = (day) => { const d = Date.parse(String(day || "") + "T00:00:00"); return Number.isNaN(d) ? null : Math.floor((Date.now() - d) / 86400000); };
// When a task was closed: `closed_at` to the second, else `closed` (a date: cards closed before
// closed_at was kept), else `updated`. All read as "YYYY-MM-DD…", so they sort as strings.
const doneAt = (t) => String(t.closed_at || t.closed || t.updated || "");
const recentDone = (t) => t.status === "done" && (daysSince(t.closed) ?? t.age_days ?? 99) <= DONE_DAYS;
const KIND_ICON = { goal: "◆", duty: "↻" };
const kindIcon = (pr) => (pr && pr.kind ? `<i class="ki ${esc(pr.kind)}">${KIND_ICON[pr.kind] || ""}</i>` : "");

// An ask on a card answers in one click — Yes or No, with no note, sent on to its session as
// in Needs you; anything longer (a note, Later, To todo) is the drawer's, which "…" opens at it.
// An ask on a task's card: its options, or Yes / No, are picks — nothing goes until the card's
// Send, which answers all the task's asks in one message (cardSend). A Yes / No ask must be
// picked there (or answered in words, or given an answer from ⋯): a card is too small a place to
// let an untouched one go as Yes. Yes is kept as the pick "do" (askPick reads it as no pick).
function quickAnswer(t, a, sendable) {
  const busy = ui.resolving.has(a.id);
  const more = `<button class="qa-b" data-action="ask-answer" data-task="${esc(t.id)}" data-id="${esc(a.id)}"
    title="${T("Answer with a note, Later, To todo… — opens the task at this question", "写说明、稍后、转待办……——打开任务，停在这个问题")}">…</button>`;
  // More asks than the card shows: no Send here, so no picks either — answered in Needs you.
  if (!sendable) return `<span class="qa">${more}</span>`;
  const tag = cardTag(a);
  if (askOpts(a)) return `<span class="qa qa-opts">${optChips(a, true)}${tag}${more}</span>`;
  const btn = (r, label) => `<button class="qa-b res-${r} ${ui.picks[a.id] === r ? "on" : ""}" data-action="card-pick" data-id="${esc(a.id)}" data-res="${r}" ${busy ? "disabled" : ""}
    title="${esc((RESOLUTIONS.find((x) => x[0] === r) || [])[2] || "")}">${label}</button>`;
  return `<span class="qa">${btn("do", T("Yes", "可以"))}${btn("drop", T("No", "不要"))}${tag}${more}</span>`;
}
// What an ask was given in Needs you or the drawer that its buttons on the card don't show —
// words, an image, ✕ No on a choice, an answer from ⋯ — so the card's Send sends nothing unseen.
function cardTag(a) {
  const pick = askPick(a.id);
  const words = (ui.drafts["note:" + a.id] || "").trim(), imgs = (ui.atts["ask:" + a.id] || []).length;
  const label = pick && (askOpts(a) || pick !== "drop") ? resInfo(pick)[1]
    : words || imgs ? (askOpts(a) && !optOwn(a.id) ? T("＋ note", "＋ 补充") : T("✎ your words", "✎ 你写的")) : "";
  return label ? `<span class="qa-tag" title="${esc(words || T("Given in Needs you — opens the task to see it", "在「等你」里给的——打开任务看"))}">${esc(label)}</span>` : "";
}
// Whether a card's ask has an answer to send: a choice with a pick (or its recommendation), a
// Yes / No picked, words written for it, or an answer from ⋯.
const cardReady = (a) => askOpts(a) ? askVerdict(a.id) !== "missing" : ui.picks[a.id] === "do" || Boolean(askPick(a.id)) || Boolean(answerNote(a.id));
// The card's Send, under its asks — only when every open ask is on the card: what isn't shown
// isn't sent.
function cardSend(t, asks) {
  const busy = asks.some((a) => ui.resolving.has(a.id));
  const left = asks.filter((a) => !cardReady(a)).length;
  const words = busy ? T("Sending…", "发送中…") : left ? T(`${left} to pick`, `还差 ${left} 个没选`)
    : asks.length > 1 ? T(`Send ${asks.length} answers`, `发送 ${asks.length} 个回答`) : T("Send answer", "发送回答");
  return `<div class="kc-send"><button class="qa-b qa-go" data-action="card-send" data-task="${esc(t.id)}" data-ids="${esc(asks.map((a) => a.id).join(" "))}" ${busy || left ? "disabled" : ""}
    title="${T("Answer all of them in one message to the session; a choice left alone goes as recommended", "把这些回答合成一条消息发给 session；没动过的选择题按推荐")}">${words}</button></div>`;
}

// A task's card on the boards. Clicking it opens the side drawer with everything; the card itself
// is what you need to decide where to look: what it waits on you for, its next step, and one line
// for its sessions. opt.compact (a project's page): one line of title and of next step.
function kcard(t, opt = {}) {
  const ln = lane(t);
  const star = focusIds().includes(t.id);
  const asks = openAsks(t), mine = myTodos(t);
  const max = opt.compact ? 1 : 2, sendable = asks.length <= max;
  const rows = [
    ...asks.map((a) => `<div class="row ask-q"><span class="q">?</span>${askNewTag(t, a)}<span class="t" data-action="ask-answer" data-task="${esc(t.id)}" data-id="${esc(a.id)}" title="${T("Answer it here or with a note — opens the task", "在详情里回答，可以写说明")}">${esc(askQ(a))}</span>${quickAnswer(t, a, sendable)}</div>`),
    ...(t.waiting_on_me ? [`<div class="row"><span class="q">!</span><span class="t">${esc(t.waiting_on_me)}</span></div>`] : []),
    ...mine.map((x) => `<div class="row"><span class="box" title="${T("Mark done (you can undo)", "标为完成（可以撤销）")}" data-action="todo" data-task="${esc(t.id)}" data-i="${x.i}" data-state="done" data-from="open" data-text="${esc(x.text)}"></span><span class="t">${esc(x.text)}</span></div>`),
  ];
  const send = asks.length && sendable ? cardSend(t, asks) : "";
  const you = rows.length ? `<div class="kc-you">${rows.slice(0, max).join("")}${send}${rows.length > max ? `<span class="more" data-action="ask-answer" data-task="${esc(t.id)}">${T(`${rows.length - max} more →`, `还有 ${rows.length - max} 件 →`)}</span>` : ""}</div>` : "";
  const mail = typeof mxOnCard === "function" ? mxOnCard(t) : "";
  const flags = list(ui.flags[t.id]);
  const chg = ui.drawer === t.id ? "" : chgTag(t);
  // Its project: the icon by its id (the name in its tooltip) and the project's color down its left
  // edge — on a project's own page (noProject) neither, all its cards are that project's.
  const pj = t.project && !opt.noProject;
  const back = opt.focus ? cameBack(t) : "", dim = opt.dim && opt.dim(t);
  return `<div class="kc l-${ln} ${back ? "td-new" : ""} ${opt.compact ? "compact" : ""} ${ln === "done" ? "done" : ""} ${ui.drawer === t.id ? "sel" : ""} ${chg ? "chg" : ""} ${pj ? "has-p" : ""} ${dim ? "pdim" : ""}" id="kc-${esc(t.id)}"
      ${pj ? `style="--ph:${projHue(t.project)}"` : ""}
      data-action="open-task" data-task="${esc(t.id)}" ${isOpen(t) && !kcReplyOn(t) && !kcPrompting(t) && ui.dateMenu !== `park|card|${t.id}` ? `draggable="true" data-drag-card="${esc(t.id)}"` : ""}
      title="${T("Click for details · drag to another column to change its status", "点击看详情 · 拖到别的列改状态")}">
    <div class="kc-top">${pj ? projIcon(t.project) : ""}<span class="id tid" data-task="${esc(t.id)}">${esc(t.id)}</span>${pj ? `<span class="proj-n">${esc(projTitle(t.project))}</span>` : ""}
      ${t.status === "abandoned" ? `<span class="stag abandoned">${STATUS_SHORT.abandoned}</span>` : ""}${chg}
      ${ln === "you" && isRunning(t) ? `<span class="stag running" title="${T("A session is working on it as well", "同时有 session 在干活")}">● ${T("running", "同时在跑")}</span>` : ""}
      ${ln === "run" && forYou(t) ? `<span class="stag needs" title="${T("It has something for you to do now as well", "它同时有你现在能动手的事")}">${T(`${forYou(t)} for you`, `${forYou(t)} 件等你`)}</span>` : ""}
      ${t.stale && isOpen(t) ? `<span class="stag stale" title="${esc(T(`Nobody has updated this card since ${t.updated}: move it on, close it, or turn a recurring todo into a scheduled job`, `这张卡从 ${t.updated} 起没人更新：推进它、关掉它，或者把周期性的待办改成定时任务`))}">${T(`${t.stale}d untouched`, `${t.stale} 天没动`)}</span>` : ""}
      ${flags.length ? `<span class="kflag" title="${esc(flags.map((x) => T(x.text, x.text_zh || x.text)).join("\n"))}">⚠</span>` : ""}
      ${isOpen(t) ? `<span class="kc-acts">${t.id === secId() ? "" : parkMenu(t, "card|")}<button class="star ${star ? "on" : ""}" data-action="focus-toggle" data-task="${esc(t.id)}" title="${star ? T("In Focus — click to take it off", "在「今天」里——点击拿掉") : T("Add to Focus", "加进「今天」")}">${star ? "★" : "☆"}</button></span>` : ""}</div>
    <div class="kc-title">${esc(t.title)}</div>${back}
    ${ln === "done" ? you + mail : cardLines(t, you + mail, opt.compact ? 1 : 3, opt.compact)}${opt.compact ? "" : relOnCard(t)}
    ${ln === "done" ? "" : kcardSessions(t, opt)}
  </div>`;
}

// The card's last line: its live sessions (dots, the latest words of the one that matters, Peek),
// or, with none, Resume and New.
function cardLaunch(t) {
  const off = ui.launching.has(t.id) ? "disabled" : "", where = PLACES[launchPlace()], key = `card|${t.id}`, open = ui.launchMenu === key;
  if (!startsNow(t)) return `<button class="go" data-action="launch" data-task="${esc(t.id)}" ${off} title="${T(`Start a session on this task (${where})`, `为这个任务新开 session（${where}）`)}">${off ? launchWord(t) : T("New", "新开")}</button>`;
  return `<span class="rsplit launch"><button class="go start" data-action="launch" data-task="${esc(t.id)}" ${off} title="${esc(hasNext(t) ? T(`Start a session (${where}) that does the next step: ${t.next}`, `新开 session（${where}），直接做下一步：${t.next}`) : T(`Start a session (${where}) that works from the goal: ${goalOf(t)}`, `新开 session（${where}），从目标做起：${goalOf(t)}`))}">${launchWord(t)}</button><button class="go start caret-btn ${open ? "on" : ""}" data-action="launch-menu" data-task="${esc(key)}" title="${T("Another way to start", "换个开始方式")}" aria-haspopup="menu" aria-expanded="${open}" ${off}>▾</button>
    ${open ? `<div class="menu" role="menu">${launchLook(t)}</div>` : ""}</span>`;
}
function kcardSessions(t, opt) {
  const live = liveFor(t.id);
  if (!live.length) {
    if (opt.compact) return "";
    const r = earlierSessions(t)[0];
    return `<div class="kc-sess"><span class="line idle">${T("No session", "没有 session")}</span>
      ${r ? resumeSplit(t, r, "go", " · " + (r.title || r.sessionId.slice(0, 8)) + ", " + ago(r.lastAt)) : ""}
      ${cardLaunch(t)}</div>`;
  }
  const order = { waiting: 0, busy: 1 };
  const rank = (s) => order[liveState(s)] ?? (bgRunning(s) ? 2 : 3);
  const sorted = live.slice().sort((a, b) => rank(a) - rank(b) || String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")));
  const s = sorted[0];
  const st = liveState(s);
  const last = plainText(s.lastText);
  const line = st === "busy" && last ? esc(last) : st === "waiting" ? statusSpan(s) : `${statusSpan(s)} · ${agoSpan(s)}`;
  return `<div class="kc-sess${s.sessionId === ui.hlSession ? " hl" : ""}"><span class="stack">${sorted.slice(0, 3).map(dot).join("")}</span>
    ${live.length > 1 ? `<span class="cnt">${live.length}</span>` : ""}
    <span class="line ${st === "busy" ? "" : "idle"}" title="${esc(s.title || "")}${last ? "\n" + esc(last) : ""}">${live.map((x) => outboxMark(x.sessionId)).join("")}${newTag(s.sessionId)}${line}</span>
    ${kcReplyable(t, s) || kcReplyOn(t) ? `<button class="go msgb ${kcReplyOn(t) ? "on" : ""}" data-action="kc-reply" data-task="${esc(t.id)}" data-session="${esc(s.sessionId)}" title="${kcReplyOn(t) ? T("Hide the reply box", "收起回复框") : T("Reply to it here, without opening its conversation", "在这里直接回复，不用打开对话")}">${ICON.message}</button>` : ""}
    <button class="go peekb" data-action="peek" data-session="${esc(s.sessionId)}" title="${T("Peek its conversation", "Peek 它的对话")}">${ICON.peek}</button></div>${approveBar(s, true)}${kcReplyBox(t)}`;
}
// Is the session the card's line shows held on a prompt the board can answer (approveBar)? The
// card doesn't drag then: a click on an option that moved a pixel would pick the card up instead.
function kcPrompting(t) {
  const s = kcSession(t);
  return Boolean(s && approveBar(s, true));   // (none once answered here: ui.qaSent)
}
// A reply box on the card, under its sessions line: the same message box as the drawer's row and
// Peek's (one draft). The line's message button opens it for the session the line shows, and it
// stays with that session (ui.kcReply: task → session) when another one takes the line. It closes
// on that button (the draft is kept), once a message from it went out, or when the session can't
// take one any more. Not for a session whose asks are open on the card: those are answered (Yes /
// No, or … for a note under them). The card doesn't drag while it is open, so a mouse can select
// text in the box.
const kcSession = (t) => {
  const order = { waiting: 0, busy: 1 };
  const rank = (s) => order[liveState(s)] ?? (bgRunning(s) ? 2 : 3);
  return liveFor(t.id).slice().sort((a, b) => rank(a) - rank(b) || String(b.updatedAt || "").localeCompare(String(a.updatedAt || "")))[0];
};
function kcReplyClose(sid) { for (const [k, v] of ui.kcReply) if (v === sid) ui.kcReply.delete(k); }
const kcReplyable = (t, s) => Boolean(s) && canMessage(s) && !openAsks(t).some((a) => a.session === s.sessionId);
function kcReplyTo(t) {
  const sid = ui.kcReply.get(t.id);
  if (!sid) return null;
  const s = liveFor(t.id).find((x) => x.sessionId === sid);
  if (kcReplyable(t, s)) return s;
  ui.kcReply.delete(t.id);   // gone, or asking: not opened again by itself later
  return null;
}
const kcReplyOn = (t) => Boolean(kcReplyTo(t));
function kcReplyBox(t) {
  const s = kcReplyTo(t);
  if (!s) return "";
  const sid = s.sessionId, prompt = onPrompt(s);
  const name = String(s.title || s.project || "").replace(new RegExp("^" + t.id + "\\s+"), "") || s.title || s.project;
  return `<div class="kc-reply"><div class="send" ${prompt ? `title="${esc(ON_PROMPT())}"` : ""}>
      <textarea class="grow" rows="1" data-key="msg:${esc(sid)}" data-session="${esc(sid)}"
        placeholder="${esc(prompt ? ON_PROMPT() : s.state === "busy" ? T(`Reply to ${name} — busy, it will queue`, `回复 ${name}——正忙，会排队`) : T(`Reply to ${name} · paste images too`, `回复 ${name} · 可以粘贴图片`))}">${esc(draft("msg:" + sid))}</textarea>
      ${sendButton(sid, !prompt)}
    </div>${attachStrip(sid)}</div>`;
}

// Among the tasks of a column that are running, those with something for you.
const owedIn = (items) => items.filter((t) => lane(t) === "run" && forYou(t)).length;
function laneHead(ln, items) {
  const n = items.length, owed = ln === "run" ? owedIn(items) : 0;
  return `<div class="lane-h l-${ln}" title="${esc(LANE_HINT[ln])}"><span class="ld"></span><span class="name">${LANE_NAME[ln]}</span><span class="cnt">${n}</span>${owed ? `<span class="owed" title="${T("These have something for you to do now", "这些卡有你现在能动手的事")}">${T(`${owed} for you`, `${owed} 张有事等你`)}</span>` : ""}</div>`;
}
function laneCol(ln, items, opt = {}) {
  return `<section class="lane l-${ln}${opt.fold && !items.length ? " slim" : ""}" data-lane="${ln}"${opt.okey ? ` data-okey="${esc(opt.okey)}"` : ""}>${laneHead(ln, items)}
    <div class="lane-hint">${esc(LANE_HINT[ln])}</div>
    <div class="lane-body">${items.length ? items.map((t) => kcard(t, opt)).join("") : `<div class="lane-empty">${ln === "you" ? opt.owed ? T("What waits on you is in Running", "等你的事都在「在跑」那一列") : T("Nothing waiting on you", "没有在等你的") : "—"}</div>`}</div></section>`;
}
const showDoneToggle = () => `<label class="toggle" title="${T("Show a column of tasks finished in the last 3 days", "多一列：3 天内完成的任务")}"><input type="checkbox" data-action="show-done" ${ui.showDone ? "checked" : ""}> ${T("recently done", "最近完成")}</label>`;

const STATUS_SHORT = LABEL;

// ------------------------------------------------------------------ the task's window
// A task opens in a window in the middle of the board (ui.drawer: its id), laid out around the
// conversation: its sessions as tabs, the one picked shown as Peek shows it (ui.conv, drawn by
// drawPeek), its open questions under that and one box that sends answers and messages alike; the
// next step, todos, log and links down the right. A narrow window shows one half at a time
// (ui.twView). "@sessions" is a drawer on the right instead: every live session (the status bar's
// count opens it).
// The status buttons are the columns a status puts a task in, and the one it is in now is lit.
// Running is no status (its sessions decide), so it shows as a marker; abandoning sits behind ⋯.
const DRAWER_STATUS = [["active", "ready"], ["waiting-on-me", "you"], ["blocked", "blocked"], ["done", "done"]];
const LANE_OF_STATUS = { active: "ready", "waiting-on-me": "you", blocked: "blocked", done: "done", abandoned: "done" };
// Why a task sits in another column than its status's.
function laneWhy(t, ln) {
  if (ln === "run") return T("a session is working on it", "有 session 在干活");
  if (ln === "blocked") return T("your todos on it wait for something else first", "它的待办要先等别的事");
  if (ln === "ready" && t.status === "waiting-on-me" && laterTodos(t).length) return T("your todos on it are put off until later", "它的待办你推到以后了");
  if (ln !== "you") return "";
  if (liveFor(t.id).some((s) => liveState(s) === "waiting")) return T("a session stopped to wait on you (a permission or a question)", "有 session 停下来等你（授权或提问）");
  if (openAsks(t).length || myTodos(t).length) return T("it has an open ask or a todo you can do now", "它有没答的问题，或你现在能做的待办");
  if (forYou(t) && !t.waiting_on_me) return T("there is news on what it waits for, or it can be closed", "它等的事有新进展，或者它可以收尾了");
  return T("its card says it waits on you", "任务卡上写着在等你");
}
function drawerStatus(t, ln, all = false) {
  const open = isOpen(t);
  const mine = LANE_OF_STATUS[t.status];
  const why = open && mine !== ln ? laneWhy(t, ln) : "";
  const btn = ([s, l]) => {
    const on = open ? l === ln : s === t.status;
    const set = why && s === t.status;
    const name = l === "done" ? T("Done", "完成") : LANE_NAME[l];
    const title = set ? T(`Your status is ${name}; it sits in ${LANE_NAME[ln]} because ${why}`, `你设的状态是「${name}」；它在「${LANE_NAME[ln]}」是因为${why}`)
      : on ? (why ? T(`The column it is in now: ${why}`, `它现在所在的列：${why}`) : T("The column it is in now", "它现在所在的列"))
      : T(`Set the status to ${name}`, `把状态改成「${name}」`);
    return `<button class="l-${l} ${on ? "on" : ""} ${set ? "set" : ""}" data-action="drawer-status" data-task="${esc(t.id)}" data-s="${s}" ${on ? `data-on="1"` : ""} title="${esc(title)}">${name}</button>`;
  };
  const n = liveFor(t.id).filter((s) => liveState(s) === "busy" || bgRunning(s)).length;
  const run = ln === "run" ? `<span class="run-now" title="${esc(T("Running is up to its sessions: it shows while one is working", "「在跑」由 session 决定：有 session 在干活时就是在跑"))}">● ${T(`Running · ${n} session${n === 1 ? "" : "s"}`, `在跑 · ${n} 个 session`)}</span>` : "";
  const more = all || ui.statusMore === t.id;   // (all: on a phone's sheet there is room for Abandon)
  return `<div class="dr-status">${run}${DRAWER_STATUS.map(btn).join("")}
    ${t.status === "abandoned" ? `<span class="stag abandoned">${STATUS_SHORT.abandoned}</span>`
      : (all ? "" : `<button class="more ${more ? "on" : ""}" data-action="status-more" data-task="${esc(t.id)}" title="${T("More", "更多")}">⋯</button>`)
        + (more ? `<button class="give-up" data-action="drawer-status" data-task="${esc(t.id)}" data-s="abandoned" title="${T("Close it without finishing", "不做了，关掉这个任务")}">${T("Abandon", "放弃")}</button>` : "")}</div>`;
}
// Redraws around the open task's conversation without moving it. Its list isn't touched, but
// WebKit lays the window out once with the new head still empty (the window is a query container),
// the list is taller for that moment, and one read near its end has its scroll cut to fit — then
// stays cut: every refresh pushed the newest lines out of view.
function keepConvScroll(draw) {
  const body = $("#tw-conv .peek-body");
  if (!body) return draw();
  const top = body.scrollTop, end = body.scrollHeight - top - body.clientHeight < 12;
  const r = draw();
  if (!body.isConnected) return r;   // rebuilt: drawPeek put it where it belongs
  const want = end ? body.scrollHeight - body.clientHeight : top;
  if (Math.abs(body.scrollTop - want) > 1) body.scrollTop = want;   // (setting it stops a glide)
  return r;
}
// A phone's width, or a board window as narrow: a task's window has one line on top, and the rest of
// its controls in a sheet over the bottom (phoneHead, phoneSheet).
const phoneMedia = matchMedia("(max-width: 640px)");
const isPhone = () => phoneMedia.matches;
phoneMedia.addEventListener("change", () => { ui.twSheet = ""; render(); if (ui.conv) drawPeek(false, ui.conv); });
const drawerTask = () => (ui.drawer && ui.drawer !== "@sessions" ? taskById(ui.drawer) || null : null);
function renderDrawer() {
  const el = $("#drawer");
  const t = drawerTask();
  if (ui.drawer && ui.drawer !== "@sessions" && !t) ui.drawer = null;
  if (!ui.drawer) {
    if (!el.hidden && ui.hlSession) hlFade();
    el.hidden = true; el.innerHTML = ""; el.dataset.for = ""; ui.convDrawn = null; ui.statusMore = null; ui.twSheet = "";
    return;
  }
  el.hidden = false;
  const close = `<button class="icon x" data-action="drawer-close" title="${T("Close (Esc)", "关闭（Esc）")}">✕</button>`;
  if (!t) {
    const body0 = el.querySelector(".dr-body"), keep = body0 && el.dataset.for === ui.drawer ? body0.scrollTop : 0;
    el.dataset.for = ui.drawer;
    ui.convDrawn = null;
    el.className = "drawer";
    el.innerHTML = `<div class="dr-head"><div class="r1"><b class="dr-k">${T("Live sessions", "正在运行的 session")}</b><span class="meta">${ui.sessions.length}</span><span class="spacer"></span>
        <span class="seg">${["list", "project"].map((g) => `<button class="${ui.sgroupBy === g ? "on" : ""}" data-action="sgroup-by" data-g="${g}">${g === "list" ? T("List", "列表") : T("Project", "项目")}</button>`).join("")}</span>${close}</div></div>
      <div class="dr-body">${renderSessions()}</div>`;
    if (keep) el.querySelector(".dr-body").scrollTop = keep;
    return;
  }
  const ln = lane(t);
  const pr = t.project ? projectByName(t.project) : null;
  const star = focusIds().includes(t.id);
  el.className = `taskwin l-${ln}`;
  // Its frame stays while the task does: the conversation in it is redrawn by drawPeek alone.
  if (el.dataset.for !== t.id) {
    el.dataset.for = t.id;
    ui.convDrawn = null;
    el.innerHTML = `<div class="tw-win" role="dialog" aria-label="${esc(t.title)}"><div class="dr-head"></div><div class="tw-tabs"></div>
      <div class="tw-two"><div class="tw-left"><div id="tw-conv"></div><div id="tw-foot"></div></div><div class="dr-body"></div></div><div class="tw-sheet" hidden></div></div>`;
  }
  const phone = isPhone();
  const seg = `<span class="seg tw-seg">${[["conv", T("Conversation", "对话")], ["info", T("Task", "任务信息")]].map(([k, w]) => `<button class="${ui.twView === k ? "on" : ""}" data-action="tw-view" data-v="${k}">${w}</button>`).join("")}</span>`;
  const sheet = el.querySelector(".tw-sheet"), panel0 = sheet.querySelector(".tp-p"), sheetTop = panel0 ? panel0.scrollTop : 0;
  sheet.innerHTML = phone ? phoneSheet(t, ln) : "";
  sheet.hidden = !sheet.innerHTML;
  if (sheetTop && !sheet.hidden) sheet.querySelector(".tp-p").scrollTop = sheetTop;
  el.querySelector(".dr-head").innerHTML = phone ? phoneHead(t) : `<div class="r1"><span class="tid" data-task="${esc(t.id)}">${esc(t.id)}</span>
        ${t.project ? `<span class="chip link" data-action="project-panel" data-p="${esc(t.project)}">${projIcon(t.project, "", false)}${kindIcon(pr)}${esc(pr && pr.title && pr.title !== t.project ? pr.title : t.project)}</span>` : ""}<span class="spacer"></span>
        ${isOpen(t) ? `${t.id === secId() ? "" : parkMenu(t, "win|")}<button class="star ${star ? "on" : ""}" data-action="focus-toggle" data-task="${esc(t.id)}" title="${star ? T("In Focus — click to take it off", "在「今天」里——点击拿掉") : T("Add to Focus", "加进「今天」")}">${star ? "★" : "☆"}</button>` : ""}${close}</div>
      <h2>${esc(t.title)}</h2>
      <div class="tw-st">${drawerStatus(t, ln)}${seg}</div>
      ${focusFlags(t)}`;
  const tabs = el.querySelector(".tw-tabs"), tl0 = tabs.querySelector(".tw-tl"), left = tl0 ? tl0.scrollLeft : 0;
  tabs.innerHTML = phone ? "" : taskTabs(t);
  tabs.hidden = phone;
  if (left && !phone) tabs.querySelector(".tw-tl").scrollLeft = left;
  // Its menu opens under the button, pulled back in where the window (which clips it) ends.
  const menu = tabs.querySelector(".launch .menu");
  if (menu) menu.style.left = Math.min(0, tabs.getBoundingClientRect().right - 10 - menu.getBoundingClientRect().right) + "px";
  const rail = el.querySelector(".dr-body"), top = rail.scrollTop;
  rail.innerHTML = renderTaskBody(t);
  rail.scrollTop = top;
  el.querySelector(".tw-two").className = `tw-two v-${ui.twView}`;
  if (!ui.conv) {
    ui.convDrawn = null;
    $("#tw-conv").innerHTML = `<div class="empty tw-none">${ui.historyLoading.has(t.id) ? T("Loading…", "加载中…")
      : T(`No session on this task yet — start one with ${launchWord(t)} above.`, `这个任务还没有 session——点上面的「${launchWord(t)}」开一个。`)}</div>`;
    if (phone && !ui.historyLoading.has(t.id)) $("#tw-conv").innerHTML = `<div class="empty tw-none">${T("No session on this task yet.", "这个任务还没有 session。")}<div class="tp-go">${launchSplit(t)}</div></div>`;
    drawTaskFoot();
  } else if (ui.convDrawn !== ui.conv) { ui.convDrawn = ui.conv; drawPeek(true, ui.conv); }   // (draws the foot too)
  else drawTaskFoot();
}
// A session the pet sent us to stays picked out a moment longer, where its card is.
function hlFade() {
  const sid = ui.hlSession;
  requestAnimationFrame(() => { const row = document.querySelector(".kc-sess.hl, .bsess.hl"); if (row) row.scrollIntoView({ block: "nearest", behavior: "smooth" }); });
  clearTimeout(ui.hlTimer);
  ui.hlTimer = setTimeout(() => { if (ui.hlSession === sid) { ui.hlSession = null; render(); } }, 4000);
}
function openDrawer(id) {
  seenBack(id);
  ui.drawer = id;
  ui.twView = "conv";
  ui.launchMenu = null;
  ui.statusMore = null;
  render();
  const node = document.getElementById("kc-" + id);
  if (node) flashCard(node);
}
// The task's window, turned to one of its sessions.
function openTaskAt(id, sid, opt = {}) {
  if (ui.modal) closePeek();
  if (ui.conv && ui.conv.task === id && ui.conv.sid === sid) {
    ui.conv.picked = true;
    // Resumed from here: it is coming up, no longer ended.
    if (opt.starting && !ui.conv.live) { ui.conv.starting = true; ui.conv.startedAt = Date.now(); ui.convDrawn = null; }
  }
  else setConv(id, sid, { ...opt, picked: true });
  if (ui.drawer !== id) return openDrawer(id);
  ui.twView = "conv";
  render();
}
function setConv(id, sid, opt = {}) {
  const m = ui.conv = Object.assign(peekModel(sid, opt), { task: id, picked: Boolean(opt.picked) });
  refreshPeek(true, m);
}
// Which session the window shows: the tab you picked, else the one that is asking, else the one
// the card's line is about, else the last one that ended. It moves by itself only off a session
// that is gone from the task, or an ended one when another is running.
function syncConv() {
  const t = drawerTask();
  if (!t) { ui.conv = null; return; }
  const m = ui.conv && ui.conv.task === t.id ? ui.conv : null;
  const live = liveFor(t.id);
  if (m && (m.picked || live.some((s) => s.sessionId === m.sid))) return;
  const asking = openAsks(t).filter((a) => live.some((s) => s.sessionId === a.session)).sort((a, b) => String(b.ts).localeCompare(String(a.ts)))[0];
  const last = live.length ? null : earlierSessions(t)[0];
  const sid = asking ? asking.session : live.length ? kcSession(t).sessionId : last ? last.sessionId : "";
  if (!sid) { if (!m || ui.history[t.id]) ui.conv = null; }   // (its earlier sessions are still being read)
  else if (!m || m.sid !== sid) setConv(t.id, sid, { title: last ? last.title : "" });
}
const sessName = (t, s) => String(s.title || s.project || "").replace(new RegExp("^" + t.id + "\\s+"), "") || s.title || s.project || s.sessionId.slice(0, 8);
// Its sessions as tabs: the live ones, and the one on show when it has ended.
function sessTabs(t) {
  const m = ui.conv, live = liveFor(t.id);
  const tab = (sid, on, inner, tip) => `<button class="tw-tab ${on ? "on" : ""}" data-action="tw-tab" data-session="${esc(sid)}" ${on ? `aria-current="true"` : ""} title="${esc(tip)}">${inner}</button>`;
  const tabs = live.map((s) => tab(s.sessionId, m && m.sid === s.sessionId, `${dot(s)}${outboxMark(s.sessionId)}${newTag(s.sessionId)}<span class="tw-n">${esc(sessName(t, s))}</span>`, s.title || s.project || ""));
  const s = m && live.find((x) => x.sessionId === m.sid);
  if (m && !s) tabs.push(tab(m.sid, true, `<span class="dot idle"></span><span class="tw-n">${esc(sessName(t, { title: m.title, sessionId: m.sid }))}</span><span class="chip">${m.starting ? T("starting…", "启动中…") : T("ended", "已结束")}</span>`, m.title));
  return tabs;
}
// Them, New session, and what can be done to the one on show.
function taskTabs(t) {
  const m = ui.conv, s = m && liveFor(t.id).find((x) => x.sessionId === m.sid);
  return `<div class="tw-tl">${sessTabs(t).join("")}</div>${launchSplit(t)}<span class="spacer"></span><div class="icons tw-acts">${s ? sessIcons(s) : m && !m.starting ? endedIcons(t, m.sid) : ""}
      ${m ? `<button class="icon" data-action="rd-files" data-session="${esc(m.sid)}" data-task="${esc(t.id)}" data-title="${esc(m.title)}" title="${T("Files: what this session made, and its folders", "文件：这个 session 写过的文件和它的目录")}">${ICON.files}</button>
      <button class="icon" data-action="copy-all" title="${T("Copy the whole conversation", "复制整段对话")}">${ICON.copy}</button>` : ""}</div>`;
}
function endedIcons(t, sid) {
  const r = historyRow(t.id, sid);
  return r ? resumeSplit(t, r, "row") : "";
}
function sessIcons(s) {
  const id = esc(s.sessionId), bg = s.bgId || s.sessionId;
  return `${s.background
    ? `<button class="icon" data-action="attach" data-session="${esc(bg)}" title="${T("Attach — open it in", "Attach——在这里打开：")} ${esc(PLACES[launchPlace() === "bg" ? "terminal" : launchPlace()])}">${ICON.attach}</button>
       <button class="icon ${ui.stopArmed === bg ? "armed" : ""}" data-action="stop" data-session="${esc(bg)}" title="${T("Stop this background session (its conversation is kept)", "停止这个后台 session（对话保留）")}">${ui.stopArmed === bg ? T("Stop?", "停止？") : ICON.stop}</button>`
    : `${escButton(s)}<button class="icon" data-action="jump" data-session="${id}" title="${T("Jump to its terminal", "Jump——跳到它的终端")}">${ICON.jump}</button>
       <button class="icon ${ui.stopArmed === s.sessionId ? "armed" : ""}" data-action="stop-session" data-session="${id}" title="${T("Stop this session — ends its Claude Code process; the conversation is kept and Resume picks it up", "停止这个 session——结束它的 Claude Code 进程；对话保留，之后可以 Resume 续上")}">${ui.stopArmed === s.sessionId ? T("Stop?", "停止？") : ICON.stop}</button>`}
    <button class="icon" data-confirm="${T("Unbind?", "解绑？")}" data-action="unbind" data-session="${id}" title="${T("Unbind from this task", "从这个任务解绑")}">✕</button>`;
}

// ---- a task's window on a phone: everything above the conversation is one line (close, the title
// with what the session is doing under it, the other half, ⋯), so that the screen is the text's.
function phoneHead(t) {
  const m = ui.conv, live = liveFor(t.id), conv = ui.twView === "conv";
  const sids = [...live.map((s) => s.sessionId), ...(m && !live.some((s) => s.sessionId === m.sid) ? [m.sid] : [])];
  const many = sids.length > 1, at = m ? sids.indexOf(m.sid) + 1 : 0;
  // Another of them wants you: a result not looked at, a prompt it is held on, a message that didn't go.
  const news = sids.some((sid) => !(m && sid === m.sid)
    && ((ui.unread && ui.unread[sid]) || obTrouble(sid) || liveState(live.find((s) => s.sessionId === sid)) === "waiting"));
  return `<div class="tp-h"><button class="icon" data-action="drawer-close" title="${T("Close", "关闭")}" aria-label="${T("Close", "关闭")}">${ICON.back}</button>
      <button class="tp-t" data-action="tw-sheet" data-v="${many ? "ses" : "more"}" aria-haspopup="dialog"><span class="tp-n">${esc(t.title)}</span>
        <span class="tp-l"><span class="tp-s">${phoneStatus(t)}</span>${many ? `<span class="tp-c">${T(`session ${at}/${sids.length}`, `session ${at}/${sids.length}`)} ▾${news ? `<i class="tp-dot"></i>` : ""}</span>` : ""}</span></button>
      <button class="btn small tp-v" data-action="tw-view" data-v="${conv ? "info" : "conv"}">${conv ? T("Task", "任务") : T("Chat", "对话")}</button>
      <button class="icon" data-action="tw-sheet" data-v="more" aria-haspopup="dialog" title="${T("More", "更多")}" aria-label="${T("More", "更多")}">${ICON.more}${focusFlags(t) ? `<i class="tp-dot"></i>` : ""}</button></div>`;
}
function phoneStatus(t) {
  const m = ui.conv;
  const row = (cls, lead, time = "") => `<span class="pstatus ${cls}"><span class="pdot"></span><span class="plead">${lead}</span>${time}</span>`;
  if (!m) return row("", ui.historyLoading.has(t.id) ? T("Loading…", "加载中…") : T("No session yet", "还没有 session"));
  if (m.msgs === null) return row("", T("Loading…", "加载中…"));
  const s = ui.sessions.find((x) => x.sessionId === m.sid) || {}, run = peekRun(m, s), st = peekState(m, s, run);
  const on = st.cls === "busy" && m.turn && run.turnOpen && !m.turn.done;
  return row(st.cls, st.lead, on ? `<span class="tp-time" data-since="${esc(m.turn.start)}">${fmtDur(secsSince(m.turn.start))}</span>` : "");
}
// The conversation is redrawn on its own; the line in the head that tells of it goes along.
function phoneStatusSync() {
  const el = $("#drawer .tp-s"), t = drawerTask();
  if (el && t) el.innerHTML = phoneStatus(t);
}
// What the one line leaves out: the task's sessions (ses), or all that can be done to the task and
// to the session on show (more).
function phoneSheet(t, ln) {
  const [what, id] = (ui.twSheet || "").split("|");
  if (!what || id !== t.id) return "";
  const wrap = (label, html) => `<button class="tp-x" data-action="tw-sheet" data-v="" tabindex="-1" aria-label="${T("Close", "关闭")}"></button><div class="tp-p" role="dialog" aria-label="${esc(label)}">${html}</div>`;
  if (what === "ses") return wrap(T("Sessions", "session"), `<h3>${T("Sessions on this task", "这个任务的 session")}</h3><div class="tp-ses">${sessTabs(t).join("")}</div>`);
  const tile = (icon, word, action, data, cls = "", attrs = "") => `<button class="tp-b ${cls}" data-action="${action}" ${Object.entries(data).map(([k, v]) => `data-${k}="${esc(v)}"`).join(" ")} ${attrs}>${icon}<span>${word}</span></button>`;
  const pr = t.project ? projectByName(t.project) : null, star = focusIds().includes(t.id);
  const m = ui.conv, s = m && liveFor(t.id).find((x) => x.sessionId === m.sid);
  const canPark = isOpen(t) && t.id !== secId(), parkKey = `park|win|${t.id}`, parking = canPark && ui.dateMenu === parkKey;
  const starting = ui.launchMenu === t.id;
  const task = [
    isOpen(t) ? tile(star ? ICON.starOn : ICON.star, star ? T("In Focus", "在「今天」") : T("Add to Focus", "加进「今天」"), "focus-toggle", { task: t.id }, star ? "lit" : "", `aria-pressed="${star}"`) : "",
    canPark ? tile(ICON.aside, parkedOf(t) ? T("Aside ▾", "放着 ▾") : T("Put aside ▾", "先放着 ▾"), "date-menu", { key: parkKey }, `dsplit ${parkedOf(t) ? "lit" : ""} ${parking ? "on" : ""}`, `aria-expanded="${parking}"`) : "",
    tile(ICON.play, launchWord(t).replace(/^▶ /, ""), "launch", { task: t.id }, "", ui.launching.has(t.id) ? "disabled" : ""),
    tile(ICON.opts, T("Start in… ▾", "开在哪里 ▾"), "launch-menu", { task: t.id }, `launch ${starting ? "on" : ""}`, `aria-expanded="${starting}"`),
  ].join("");
  const pop = parking ? `<div class="dsplit td-park tp-pop">${parkPop(t)}</div>` : starting ? `<div class="launch tp-pop">${launchPop(t)}</div>` : "";
  let sess = "";
  if (m) {
    const st = m.msgs === null ? null : peekState(m, s || {}, peekRun(m, s || {})), r = !s && !m.starting ? historyRow(t.id, m.sid) : null;
    const bg = s && s.background ? s.bgId || s.sessionId : "", stop = s && (bg || s.sessionId), armed = Boolean(s) && ui.stopArmed === stop;
    sess = `<h3>${T("This session", "这个 session")}${st && st.bits.length ? `<small>${st.bits.join(" · ")}</small>` : ""}</h3>
      ${r ? `<div class="tp-res">${resumeSplit(t, r, "row")}</div>` : ""}
      <div class="tp-g">${canInterrupt(s) ? tile(ICON.halt, T("Interrupt", "打断"), "interrupt", { session: s.sessionId }) : ""}${tile(ICON.files, T("Files", "文件"), "rd-files", { session: m.sid, task: t.id, title: m.title || "" })}${tile(ICON.copy, T("Copy all", "复制对话"), "copy-all", {})}
      ${s ? tile(ICON.unbind, T("Unbind", "解绑"), "unbind", { session: s.sessionId, confirm: T("Unbind?", "解绑？") })
        + tile(ICON.stop, armed ? T("Stop?", "停止？") : T("Stop", "停止"), bg ? "stop" : "stop-session", { session: stop }, armed ? "armed" : "bad") : ""}</div>`;
  }
  return wrap(t.title, `<div class="tp-id"><span class="tid" data-task="${esc(t.id)}">${esc(t.id)}</span>${t.project ? `<span class="chip link" data-action="project-panel" data-p="${esc(t.project)}">${projIcon(t.project, "", false)}${kindIcon(pr)}${esc(pr && pr.title && pr.title !== t.project ? pr.title : t.project)}</span>` : ""}</div>
    <h2>${esc(t.title)}</h2>${drawerStatus(t, ln, true)}${focusFlags(t)}
    <h3>${T("This task", "这个任务")}</h3><div class="tp-g">${task}</div>${pop}${sess}`);
}
// What takes you away from the sheet closes it; a switch on it (a status, ☆, a menu) leaves it open,
// and so does the first press of one that asks twice.
const SHEET_LEAVES = new Set(["tw-tab", "rd-files", "copy-all", "launch", "resume", "interrupt", "project-panel", "unbind", "stop", "stop-session", "td-park", "td-unpark", "td-review"]);
function sheetLeave(el) {
  const d = el.dataset, box = el.closest(".tw-sheet");
  if (!box || !SHEET_LEAVES.has(d.action)) return;
  if (d.confirm && ui.armed !== confirmKey(d)) return;
  if (d.action === "td-park" && d.how === "date" && (d.day || draft(`parkday:${d.task}`)) < dayIn(1)) return;   // no day yet: it says so
  if ((d.action === "stop" || d.action === "stop-session") && ui.stopArmed !== d.session) return;
  ui.twSheet = "";
  box.hidden = true;   // (emptied by the next redraw: the action still reads its button)
}

// ---- under the conversation: the questions it asked, and one box for answers and messages.
// Only what you picked or wrote goes: an untouched question stays open (unlike Needs you, where an
// untouched one goes as suggested), because the same Send also sends a plain message.
const askGiven = (a) => (askOpts(a) ? askVerdict(a.id) !== "missing" && Boolean(askPick(a.id) || optOwn(a.id) || optPicks(a.id) !== null) : cardReady(a));
function dockTag(a) {
  if (!askGiven(a)) return ["none", askOpts(a) ? T("Pick one", "还没选") : T("Not answered", "还没答")];
  const v = askVerdict(a.id);
  return v === "suggested" ? ["answer", T("Yes", "可以")] : [v, verdictLabel(v)];
}
// The questions of the session on show, and those whose session is no longer running: they have no
// tab to be answered under.
function dockAsks(t) {
  const live = liveFor(t.id), sid = ui.conv && ui.conv.sid;
  return openAsks(t).filter((a) => a.session === sid || !live.some((s) => s.sessionId === a.session));
}
const footGiven = (t) => (ui.askFold.has(t.id) ? [] : dockAsks(t).filter(askGiven));
const recIdx = (a) => (askOpts(a) ? a.opts.options.map((x, i) => (x.rec ? i : -1)).filter((i) => i >= 0).slice(0, a.opts.multi ? undefined : 1) : []);
// The session on show has ended, and a message would resume it.
const footBack = (t) => { const m = ui.conv; return m && !m.live && !m.starting ? resumeFor(m.sid, t.id) : null; };
const footWords = (t) => { const n = footGiven(t).length; return !n && footBack(t) ? T("Resume and send", "恢复并发送") : n ? T(`Send ${n} answer${n === 1 ? "" : "s"}`, `发送 ${n} 个回答`) : T("Send", "发送"); };
// Send, in its own words. On a phone it is a round arrow beside the box — and, with nothing to send
// while the session works, the button that interrupts it (Esc). Not while something of yours is on
// its way to it (a photo being added, answers, a message), nor in the moment after: a second tap on
// Send would stop what the first one started.
const FOOT_HOLD_MS = 1500;
function footHold() { ui.footSent = Date.now(); footSync(); setTimeout(footSync, FOOT_HOLD_MS + 50); }
const footGoing = (t, sid) => ui.footSending > 0 || [...ui.attBusy.keys()].some((k) => k === sid || k.startsWith("ask:"))
  || dockAsks(t).some((a) => ui.resolving.has(a.id)) || obList(sid).some((x) => x.state === "wait" || x.state === "sending");
function footBtn(t) {
  const n = footGiven(t).length, off = footOff(t) ? "disabled" : "", m = ui.conv;
  const btn = (cls, face, tip) => `<button class="btn small primary ${cls}" data-action="tw-send" data-task="${esc(t.id)}" title="${tip}" aria-label="${footWords(t)}" ${off}>${face}</button>`;
  if (!isPhone()) return btn("", footWords(t), T("Send (⌘Enter)", "发送（⌘回车）"));
  const s = m && ui.sessions.find((x) => x.sessionId === m.sid);
  const empty = m && !draft("msg:" + m.sid).trim() && !(ui.atts[m.sid] || []).length;
  const stop = !n && empty && canInterrupt(s) && !footGoing(t, m.sid) && Date.now() - (ui.footSent || 0) > FOOT_HOLD_MS;
  return `<span class="tw-go">${stop
    ? `<button class="btn small" data-action="interrupt" data-session="${esc(m.sid)}" title="${T("Interrupt this turn (Esc)", "打断这一轮（Esc）")}" aria-label="${T("Interrupt this turn (Esc)", "打断这一轮（Esc）")}">${ICON.halt}</button>`
    : btn("", n ? footWords(t) : ICON.send, footWords(t))}</span>`;
}
function footOff(t) {
  const xs = footGiven(t), m = ui.conv, s = m && ui.sessions.find((x) => x.sessionId === m.sid);
  if (dockAsks(t).some((a) => ui.resolving.has(a.id))) return true;
  return !xs.length && !(m && m.live && canSendNow(s)) && !footBack(t);
}
function taskFoot(t) {
  const m = ui.conv, asks = dockAsks(t), fold = ui.askFold.has(t.id);
  const others = new Map();
  for (const a of openAsks(t)) if (!asks.includes(a)) others.set(a.session, (others.get(a.session) || 0) + 1);
  const bars = [...others].map(([sid, n]) => {
    const s = ui.sessions.find((x) => x.sessionId === sid);
    return `<button class="tw-other" data-action="tw-tab" data-session="${esc(sid)}">${T(`“${esc(sessName(t, s))}” has ${n} question${n === 1 ? "" : "s"} for you — answer →`, `「${esc(sessName(t, s))}」有 ${n} 个问题等你回答，去回答 →`)}</button>`;
  }).join("");
  const recs = asks.filter((a) => !askGiven(a) && recIdx(a).length);
  // What Claude said as it asked is in the conversation above — unless another session asked.
  const away = asks.filter((a) => !m || a.session !== m.sid);
  const dock = asks.length ? `<div class="tw-asks ${fold ? "fold" : ""}">
      <div class="tw-ah"><button class="tw-fold" data-action="ask-fold" data-task="${esc(t.id)}" aria-expanded="${!fold}" title="${fold ? T("Show the questions", "展开问题") : T("Fold them, to read the conversation first", "收起，先看上面的对话")}"><span class="tw">${fold ? "▸" : "▾"}</span>${T(`${asks.length} question${asks.length === 1 ? "" : "s"} for you`, `${asks.length} 个问题等你回答`)}</button>
        ${!fold && recs.length ? `<button class="btn small" data-action="ask-rec" data-task="${esc(t.id)}" title="${T("Pick the recommended option of each question not answered yet; Send still sends", "给还没答的选择题都选上推荐项；还要点发送才会发出")}">${T("Pick the recommended", "都选推荐的")}</button>` : ""}</div>
      ${fold ? "" : askReply(t, away) + asks.map((a) => askCard(t, a, { inTask: true, group: true, sharedTarget: true, dock: true })).join("")}</div>` : "";
  const btn = footBtn(t);
  // The messages it wrote for you to send, open for editing unless a question comes first (messages.js).
  const out = typeof mxDock !== "function" ? "" : mxIn(t, asks.length > 0 || mxOfTask(t).length > 0) + mxDock(t, asks.length > 0 && !fold);
  // Stopped by an error: it says why, and that nothing is running.
  const s = m && (ui.sessions.find((x) => x.sessionId === m.sid) || (m.live || m.starting ? null : { sessionId: m.sid, task: t.id, state: "idle" }));
  const err = s && !obList(m.sid).length ? turnError(s) : "", canGo = err && (m.live ? canSendNow(s) : resumeFor(m.sid, t.id));
  const stopped = err ? `<div class="mx-warn bad tw-err"><span>${T("Stopped on an error; it isn't running: ", "出错停了，没有在跑：")}${esc(err)}</span>${
    canGo ? `<button class="btn small" data-action="try-again" data-session="${esc(m.sid)}" data-task="${esc(t.id)}">${T("Try again", "再试一次")}</button>` : ""}</div>` : "";
  if (!m) return out + dock + (asks.length && !fold ? `<div class="send pfoot"><span class="spacer"></span>${btn}</div>` : "");
  return bars + stopped + out + dock + peekFoot(m, { button: btn, hint: asks.length && !fold ? T("Add a line — it goes with the answers you picked", "补充一句，和选好的回答一起发") : "" });
}
function drawTaskFoot() {
  const box = $("#tw-foot"), t = drawerTask();
  if (!box || !t || ui.composing) return;   // (composing: the redraw after it draws this too)
  // Nothing in it changed but what you typed: leave the boxes, and their undo, alone.
  const html = taskFoot(t), bare = html.replace(/(<textarea\b[^>]*>)[^]*?(<\/textarea>)/g, "$1$2").replace(/(data-mxleft="[^"]*">)[^<]*/g, "$1")
    .replace(/<span class="tw-go">[^]*?<\/span>/, "");   // (a phone's Send turns as you type: footSync)
  const same = [...box.querySelectorAll("textarea")].every((x) => x.value === (/^mx:/.test(x.dataset.key) ? mxText0(x.dataset.key) : draft(x.dataset.key)));
  if (box.drawnFoot === bare && same) return footSync();
  box.drawnFoot = bare;
  const body = $("#tw-conv .peek-body");
  const pinned = body && body.scrollHeight - body.scrollTop - body.clientHeight < 12;
  const el = document.activeElement;
  const typing = el && box.contains(el) && ["TEXTAREA", "INPUT"].includes(el.tagName) ? [el.selectionStart, el.selectionEnd, el.dataset.key] : null;
  const docks = [".tw-asks", ".tw-out"].map((q) => [q, (box.querySelector(q) || {}).scrollTop || 0]), ts = textScrolls(box);
  if (typeof mxKeepBox !== "function" || !mxKeepBox(box, html)) box.innerHTML = html;
  fitAllGrow(box);
  if (typing && !el.isConnected) {
    const ta = [...box.querySelectorAll("textarea, input")].find((x) => x.dataset.key === typing[2]);
    if (ta) { ta.focus({ preventScroll: true }); ta.setSelectionRange(typing[0], typing[1]); }
  }
  restoreTextScrolls(box, ts);
  for (const [q, top] of docks) if (top && box.querySelector(q)) box.querySelector(q).scrollTop = top;
  if (pinned) body.scrollTop = body.scrollHeight;
  if (typeof mxLoadPics === "function") mxLoadPics();
  paintArmed();
}
// Typing in a question's box: its tag, its edge and Send change in place (see noteFlip).
function footSync() {
  const t = drawerTask(), box = $("#tw-foot");
  if (!t || !box) return;
  for (const c of box.querySelectorAll(".card.ask[data-ask]")) {
    const a = askById(c.dataset.ask);
    if (!a) continue;
    const [cls, word] = dockTag(a), tag = c.querySelector(".ask-tag");
    c.className = c.className.replace(/\bv-\S+/g, "").trim() + " v-" + cls;
    if (tag) { tag.className = "ask-tag v-" + cls; tag.textContent = word; }
  }
  if (typeof mxCheckSend === "function") box.querySelectorAll(".tw-out .mx").forEach(mxCheckSend);
  const go = box.querySelector(".tw-go"), b = box.querySelector('[data-action="tw-send"]');
  if (go) { const html = footBtn(t); if (go.drawn !== html) { go.outerHTML = html; box.querySelector(".tw-go").drawn = html; } }
  else if (b) { b.textContent = footWords(t); b.disabled = footOff(t); }
}
// Send: the answers given, with what is in the box after them in the same message; with none
// given, what is in the box as a message of its own.
async function taskSend(id) {
  const t = taskById(id), m = ui.conv;
  if (!t || footOff(t)) return;
  // A note on a choice with nothing picked answers nothing yet: say so, rather than leave it behind.
  const half = ui.askFold.has(id) ? null : dockAsks(t).find((a) => askOpts(a) && !askGiven(a) && (draft("note:" + a.id).trim() || (ui.atts["ask:" + a.id] || []).length));
  if (half) {
    toast(T(`${half.id}: pick an option to go with your note (or None of these)`, `${half.id}：先选一个选项（或「都不是」），补充的话才能一起发`), true);
    const ta = document.querySelector(`#tw-foot [data-key="note:${CSS.escape(half.id)}"]`);
    if (ta) ta.focus();
    return;
  }
  const given = footGiven(t);
  if (!given.length) return send(m.sid);
  // (Worked out now: once the answers are in, the board is read again and may not have it.)
  const k = m && "msg:" + m.sid, back = footBack(t);
  const note = m && (m.live || back) ? { text: (ui.drafts[k] || "").trim(), atts: ui.atts[m.sid] || [] } : null;
  const target = given.map(pushTarget).find((x) => x && m && x.sessionId === m.sid);
  const said = Boolean(note && (note.text || note.atts.length));
  if (said && target) { delete ui.drafts[k]; delete ui.atts[m.sid]; }
  await resolveAll(t.id, given.map((a) => a.id), true, { note: said && target ? note : null, noteTo: target, push: true });
  // None of the answers went to the session on show (they were an ended one's): the box is a message of its own.
  if (said && !target && (back || canSendNow(ui.sessions.find((x) => x.sessionId === m.sid)))) send(m.sid, t.id, back);
}

// What `hq status` found off about the task — the card behind its session, idle while the card says
// it waits on a run, untouched for a week, done with a session still running, over budget.
function focusFlags(t) {
  const f = list(ui.flags[t.id]);
  if (!f.length) return "";
  return `<div class="fflags">${f.map((x) => {
    const text = T(x.text, x.text_zh || x.text);
    return `<div class="fflag" title="${esc(text)}">⚠ <span>${esc(text)}</span></div>`;
  }).join("")}</div>`;
}

// ---- related resources: URLs as-is, shorthand (QA-123, repo#45) through hq.json "links" rules
// Titles are cut to a few words; the full title and the URL are in the tooltip.
const REF_LABEL_MAX = 36;
const shortLabel = (t) => (t.length > REF_LABEL_MAX ? t.slice(0, REF_LABEL_MAX).replace(/[\s\-–:,，]+\S*$/, "") + "…" : t);
const KIND_LABEL = { ticket: T("Tickets", "工单"), pr: "Pull requests", doc: T("Docs", "文档"), link: T("Links", "链接"), none: T("Not linked", "未链接") };
function kindOfUrl(u) {
  if (/github\.com\/[^/]+\/[^/]+\/(pull|merge_requests)\/|gitlab\.[^/]+\/.+\/merge_requests\//.test(u)) return "pr";
  if (/\/browse\/[A-Z][A-Z0-9]+-\d+|linear\.app\/|\/issues\/\d+|\/jira\//i.test(u)) return "ticket";
  if (/\/wiki\/|confluence|docs\.google|notion\.(so|site)|\.md(\b|$)|claude\.ai\/artifact/i.test(u)) return "doc";
  return "link";
}
// ---- ref keys: begin (kept free of the page, so a script can run it next to hq's ref_key)
const REF_URL_RE = /https?:\/\/[\x21\x23-\x26\x28-\x3b\x3d\x3f-\x7e]+/g;
// Python's str.split() whitespace, so a collapsed key here is the one hq makes.
const PY_SPACE = /[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/;
// hq's canonical_url, pattern for pattern: a PR's /files tab is the PR, a Jira issue opened from a
// board the issue, a Jenkins console or test report the build; a link to one comment stays its
// own, and any other #fragment is kept.
const URL_TAIL_RE = /[\/).,;:]+$/;
const URL_SPLIT_RE = /^(https?:\/\/)([^/?#]*)([\s\S]*)$/i;
const CANON_GH_ITEM = /^(\/[^/?#]+\/[^/?#]+\/(?:pull|issues)\/[0-9]+)(?:[/?#][\s\S]*)?$/;
const CANON_GH_COMMENT = /#(?:issuecomment-|discussion_r|pullrequestreview-|r)[0-9]+$/;
const CANON_JIRA_BROWSE = /^([\s\S]*?\/browse\/[A-Z][A-Z0-9]+-[0-9]+)(?:[/?#][\s\S]*)?$/;
const CANON_JIRA_PATH = /^([\s\S]*?)\/jira\/[^?#]*\/([A-Z][A-Z0-9]+-[0-9]+)(?:[/?#][\s\S]*)?$/;
const CANON_JIRA_SELECTED = /^([\s\S]*?)\/jira\/[^?#]*\?(?:[^#]*&)?selectedIssue=([A-Z][A-Z0-9]+-[0-9]+)(?:[&#][\s\S]*)?$/;
const CANON_JIRA_COMMENT = /[?&]focusedCommentId=([0-9]+)|#comment-([0-9]+)$/;
const CANON_JENKINS_BUILD = /^((?:\/[^/?#]+)*?(?:\/job\/[^/?#]+)+\/[0-9]+)(?:\/([^?#]*))?(?:[?#][\s\S]*)?$/;
// What may follow a build number on a host not named "jenkins" (hq's JENKINS_VIEW_RE).
const CANON_JENKINS_VIEW = /^(?:|console\w*|testReport\b[\s\S]*|artifact\b[\s\S]*|changes|parameters|pipeline\S*|flowGraphTable|execution\b[\s\S]*|timestamps\b[\s\S]*|injectedEnvVars|display\b[\s\S]*|stages\b[\s\S]*|api\b[\s\S]*)\/?$/;
const isJenkins = (host, view) => host.includes("jenkins") || CANON_JENKINS_VIEW.test(view || "");
function canonicalUrl(url) {
  url = String(url).replace(URL_TAIL_RE, "");
  const m = url.match(URL_SPLIT_RE);
  if (!m) return url;
  const host = m[2].toLowerCase();
  const base = m[1].toLowerCase() + host;
  let rest = m[3];
  const g = host.includes("github") ? rest.match(CANON_GH_ITEM) : null;
  if (g) return base + (CANON_GH_COMMENT.test(rest) ? rest : g[1]);
  const jb = rest.match(CANON_JIRA_BROWSE);
  const j = jb || rest.match(CANON_JIRA_PATH) || rest.match(CANON_JIRA_SELECTED);
  if (j) {
    const c = rest.match(CANON_JIRA_COMMENT);
    return base + (jb ? j[1] : j[1] + "/browse/" + j[2]) + (c ? `?focusedCommentId=${c[1] || c[2]}` : "");
  }
  const b = rest.match(CANON_JENKINS_BUILD);
  if (b && isJenkins(host, b[2])) return base + b[1];
  if (rest.endsWith("#")) rest = rest.slice(0, -1);
  return base + (rest.includes("#") ? rest : rest.replace(/\/+$/, ""));
}
// Which refs are the same — exactly hq's ref_key: a ref with one literal URL is that URL's
// canonical form (trailing `/).,;:` never count); anything else (no URL, a ticket key, or two or
// more URLs) is its text with whitespace collapsed. Never the URL a links rule builds: hq doesn't
// know those.
// The key mark (`! ` before a ref, hq's KEY_MARK): a link the card keeps even when it is a build,
// a run or a comment — those otherwise go to HISTORY.md. It is not part of what the link is.
const keyMarked = (ref) => new RegExp(`^(?:${PY_SPACE.source})?!`).test(String(ref));
function unmarkedRef(ref) {
  const text = String(ref).replace(PY_TRIM, "");
  return text.startsWith("!") ? text.slice(1).replace(new RegExp(`^(?:${PY_SPACE.source})`), "") : text;
}
function refKey(ref) {
  const text = unmarkedRef(ref);
  const urls = text.match(REF_URL_RE) || [];
  if (urls.length === 1) return canonicalUrl(urls[0]);
  return text.split(PY_SPACE).filter(Boolean).join(" ");
}
const lowerHost = (u) => { const m = u.match(URL_SPLIT_RE); return m ? m[1].toLowerCase() + m[2].toLowerCase() + m[3] : u; };
function refUrlIsCanonical(ref) {
  const urls = String(ref).match(REF_URL_RE) || [];
  if (urls.length !== 1) return false;
  const u = urls[0].replace(URL_TAIL_RE, "");
  return lowerHost(u) === canonicalUrl(u);
}
function withCanonicalUrl(ref) {
  const text = String(ref);
  const found = [...text.matchAll(REF_URL_RE)];
  if (found.length !== 1 || refUrlIsCanonical(text)) return text;
  const u = found[0][0].replace(URL_TAIL_RE, "");
  return text.slice(0, found[0].index) + canonicalUrl(u) + text.slice(found[0].index + u.length);
}
// hq's merge_refs, so a card written before hq merged views of one thing shows them as one: the
// canonical URL, the title of an entry already on it (the newest such), else the newest title.
// One with no other of its key stays exactly as written.
const PY_TRIM = new RegExp(`^(?:${PY_SPACE.source})|(?:${PY_SPACE.source})$`, "g");   // str.strip()
function mergeRefs(refs) {
  const order = [], groups = new Map();
  for (let r of refs) {
    r = String(r).replace(PY_TRIM, "");
    if (!r) continue;
    const k = refKey(r);
    if (!groups.has(k)) { groups.set(k, []); order.push(k); }
    groups.get(k).push(r);
  }
  return order.map((k) => {
    const rs = groups.get(k);
    if (new Set(rs).size === 1) return rs[0];
    // The key mark stays with the link whichever entry's title wins.
    const mark = rs.some(keyMarked) ? "! " : "";
    const us = rs.map(unmarkedRef);
    const exact = us.filter(refUrlIsCanonical);
    return mark + withCanonicalUrl(exact.length ? exact[exact.length - 1] : us[us.length - 1]);
  });
}
// Where a link lives, for the Links groups in a task's right rail (kindOfUrl is about what it is).
function refSource(url) {
  const m = String(url || "").match(/^https?:\/\/([^/?#]*)([^?#]*)/i);
  if (!m) return "other";
  const host = m[1].toLowerCase(), path = m[2];
  if (host.includes("github")) return "github";
  if (/\/browse\/[A-Z][A-Z0-9]+-\d+/.test(path) || host.includes("jira") || (host.endsWith("atlassian.net") && /^\/jira(\/|$)/.test(path))) return "jira";
  if (host.includes("confluence") || (host.endsWith("atlassian.net") && /^\/wiki\//.test(path))) return "confluence";
  const b = path.match(CANON_JENKINS_BUILD);
  if (host.includes("jenkins") || (b && isJenkins(host, b[2]))) return "jenkins";
  return "other";
}
// ---- ref keys: end
function resolveRef(ref) {
  const text = unmarkedRef(ref);
  const url = (text.match(new RegExp(REF_URL_RE.source)) || [])[0];
  if (url) {
    const label = text.replace(url, "").replace(/[\s:：,，-]+$/, "").trim();
    return { ref, url, kind: kindOfUrl(url), label: label || url.replace(/^https?:\/\//, "").slice(0, 70) };
  }
  for (const rule of (ui.board && Array.isArray(ui.board.links) ? ui.board.links : [])) {
    let re;
    try { re = new RegExp(rule.match); } catch (e) { continue; }
    const m = text.match(re);
    if (m) return { ref, url: String(rule.url).replace(/\$(\d)/g, (_, n) => m[Number(n)] || ""), kind: rule.kind || "link", label: text };
  }
  return { ref, url: "", kind: "none", label: text };
}
// The Links of a task's right rail, grouped by where they live, newest first; past REF_GROUP_SHOWN
// a group folds behind "N more" (unfolded for this board's life, per task and group).
const REF_GROUPS = [["github", "GitHub"], ["jira", "Jira"], ["confluence", "Confluence"], ["jenkins", "Jenkins"], ["other", T("Other", "其他")]];
const REF_GROUP_SHOWN = 5;
function refGroups(t, refs, editing) {
  const by = {}, fresh = shownChanges(t).refs;
  for (const r of refs.slice().reverse()) (by[refSource(r.url)] = by[refSource(r.url)] || []).push(r);
  const item = (r) => `<div class="ref-i${fresh.includes(fnv(r.ref)) ? " chg" : ""}">${r.url ? `<a href="${webHref(r.url)}" class="ref" data-action="link" data-url="${esc(r.url)}" title="${esc(r.label + "\n" + r.url)}">${esc(shortLabel(r.label))}</a>` : `<span class="ref none" title="${esc(r.label)}">${esc(shortLabel(r.label))}</span>`}
      ${editing ? `<button class="icon x" title="${T("Remove", "移除")}" data-confirm="${T("Remove?", "移除？")}" data-action="ref-remove" data-task="${esc(t.id)}" data-ref="${esc(r.ref)}">✕</button>` : ""}</div>`;
  return REF_GROUPS.filter(([g]) => by[g]).map(([g, name]) => {
    const rs = by[g], key = `${t.id}:${g}`, all = ui.refMore.has(key);
    const more = rs.length - REF_GROUP_SHOWN;
    return `<div class="ref-g"><div class="ref-gh">${esc(name)} <span class="meta">${rs.length}</span></div>
      ${(all ? rs : rs.slice(0, REF_GROUP_SHOWN)).map(item).join("")}
      ${more > 0 ? `<button class="lnk ref-more" data-action="ref-more" data-group="${esc(key)}">${all ? T("Show fewer", "收起") : T(`${more} more`, `还有 ${more} 条`)}</button>` : ""}</div>`;
  }).join("") + processGroup(t, editing);
}
// Process links — a build, a run, a comment — live in the task's HISTORY.md, not on the card (so
// sessions don't read them): one folded group, newest first. Edit offers to keep one on the card.
function processGroup(t, editing) {
  const rs = list(t.history && t.history.links).map(resolveRef).reverse();
  if (!rs.length) return "";
  const key = `${t.id}:process`, open = ui.refMore.has(key);
  const item = (r) => `<div class="ref-i">${r.url ? `<a href="${webHref(r.url)}" class="ref" data-action="link" data-url="${esc(r.url)}" title="${esc(r.label + "\n" + r.url)}">${esc(shortLabel(r.label))}</a>` : `<span class="ref none" title="${esc(r.label)}">${esc(shortLabel(r.label))}</span>`}
      ${editing ? `<button class="icon" title="${T("Keep on the card — a key link sessions see", "留在卡上——作为 session 会看到的关键链接")}" data-action="ref-pin" data-task="${esc(t.id)}" data-ref="${esc(r.ref)}">↑</button>
        <button class="icon x" title="${T("Remove", "移除")}" data-confirm="${T("Remove?", "移除？")}" data-action="ref-remove" data-task="${esc(t.id)}" data-ref="${esc(r.ref)}">✕</button>` : ""}</div>`;
  return `<div class="ref-g proc"><button class="lnk ref-gh" data-action="ref-more" data-group="${esc(key)}"
      title="${T("Builds, runs and comments — kept in HISTORY.md, not read by sessions", "构建、运行和评论——放在 HISTORY.md 里，session 不读")}">${open ? "▾" : "▸"} ${T("Process", "过程")} <span class="meta">${rs.length}</span></button>
    ${open ? rs.map(item).join("") : ""}</div>`;
}
function logEntries(t) {
  // `- 2026-11-20 20:05:18: text` (hq log writes the time since 11/20); older lines carry the day only.
  const parse = (text) => String(text || "").split("\n")
    .map((l) => l.match(/^\s*-\s+(\d{4}-\d{2}-\d{2}(?:[ T]\d{2}:\d{2}(?::\d{2})?)?):\s+(.*)$/))
    .filter(Boolean).map((m) => ({ date: m[1].replace("T", " "), text: m[2] }));
  // What the card budget moved to HISTORY.md (todo ticks, older entries) reads in its place by time.
  const hist = parse(list(t.history && t.history.log).join("\n"));
  const card = parse(String(t.body || "").replace(/^[\s\S]*?(?=^##[ \t]*(?:Log|决策记录))/m, ""));   // (a dated line of its Background isn't one)
  if (!hist.length) return card;
  return hist.concat(card).map((e, i) => [e, i])
    .sort((a, b) => (a[0].date < b[0].date ? -1 : a[0].date > b[0].date ? 1 : a[1] - b[1])).map((x) => x[0]);
}
const PLUS = '<svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10"/></svg>';
const LINK = '<svg viewBox="0 0 16 16"><path d="M6.5 9.5l3-3M7 4.5l1-1a2.5 2.5 0 0 1 3.5 3.5l-1 1M9 11.5l-1 1A2.5 2.5 0 0 1 4.5 9l1-1"/></svg>';

function secHead(title, t, what, tip, count, extra = "") {
  const on = ui.adding.has(`${t.id}:${what}`);
  return `<div class="sec-h"><h3>${title}${count != null ? ` <span class="meta">${count}</span>` : ""}</h3>
    <button class="icon ${on ? "on" : ""}" title="${esc(tip)}" data-action="toggle-add" data-what="${what}" data-task="${esc(t.id)}">${PLUS}</button>${extra}</div>`;
}
// A directory as it reads best: the home directory as ~.
// The home folder as ~ (any /Users/<name> but the shared one: the board doesn't know whose it is).
const tildePath = (p) => String(p).replace(/^\/Users\/(?!Shared(?:\/|$))[^/]+(?=\/|$)/, "~");

// "New session" with its options behind ▾: where it opens, skip permissions, stay on board.
function launchPop(t) {
  // The same task can be drawn twice (a board, and the drawer over it): each menu gets its own radio group.
  const group = `place-${t.id}-${(launchPop.n = (launchPop.n || 0) + 1)}`;
  return `<div class="menu">
      ${launchLook(t) ? launchLook(t) + "<hr>" : ""}<div class="mh">${T("Open new sessions in", "新 session 开在")}</div>
      ${Object.entries(PLACES).map(([k, v]) => `<label><input type="radio" name="${esc(group)}" data-action="launch-place" value="${k}" ${launchPlace() === k ? "checked" : ""}> ${v}</label>`).join("")}
      <hr>${launchOptions()}
    </div>`;
}
function launchSplit(t) {
  const open = ui.launchMenu === t.id;
  return `<span class="launch">
    <button class="btn small primary" data-action="launch" data-task="${esc(t.id)}" ${ui.launching.has(t.id) ? "disabled" : ""} title="${esc(T(`Start a Claude Code session on this task in ${launchDir(t) || "(no directory yet)"} (${PLACES[launchPlace()]}) — it starts bound, reads the card and ${startsNow(t) ? "does the next step" : "reports"}`, `在 ${launchDir(t) || "（还没有目录）"} 里为这个任务新开一个 Claude Code session（${PLACES[launchPlace()]}）——一启动就绑定，读卡后${startsNow(t) ? "直接做下一步" : "汇报"}`))}">${launchWord(t)}</button><button class="btn small primary caret-btn ${open ? "on" : ""}" data-action="launch-menu" data-task="${esc(t.id)}" title="${T("Where new sessions open, and how", "新 session 开在哪里、怎么开")}" aria-expanded="${open}">▾</button>
    ${open ? launchPop(t) : ""}
  </span>`;
}
// A log entry's day, as a heading: Today, Yesterday, or the date.
function logDay(date) {
  const day = String(date).slice(0, 10);
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const now = new Date();
  if (day === iso(now)) return T("Today", "今天");
  if (day === iso(new Date(now.getTime() - 86400000))) return T("Yesterday", "昨天");
  const d = new Date(day + "T00:00:00");
  return isNaN(d) ? day : d.toLocaleDateString(T("en-US", "zh-CN"), { month: "short", day: "numeric", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" });
}
const OWNER_LABEL = (o) => (o === "me" ? T("You", "你") : o === "claude" ? "Claude" : o || "");

function renderTaskBody(t) {
  const k = (f) => `${f}:${t.id}`;
  const chg = shownChanges(t);   // what changed since it was last opened: marked below
  const adding = (what) => ui.adding.has(`${t.id}:${what}`);
  // next: edit, then Save or Cancel — nothing saves on Enter or on blur.
  const field = (name, label, placeholder) => {
    const v = t[name] || "";
    const d = ui.drafts[k(name)];
    const dirty = d !== undefined && d !== v;
    return `<div class="field"><label>${label}</label><div class="row nowrap">
      <input data-key="${k(name)}" data-field="${name}" data-task="${esc(t.id)}" value="${esc(d ?? v)}" placeholder="${esc(placeholder)}">
      ${dirty ? `<button class="btn small primary" data-action="save-field" data-field="${name}" data-task="${esc(t.id)}">${T("Save", "保存")}</button>
        <button class="btn small ghost" data-action="cancel-field" data-field="${name}" data-task="${esc(t.id)}">${T("Cancel", "取消")}</button>` : ""}
    </div></div>`;
  };
  // Open todos first — yours, then Claude's, then anyone else's. Finished ones follow; past
  // FINISHED_SHOWN of them they fold behind "Show N finished" — except ones ticked in the last
  // hour, which stay for an easy undo.
  // By number and text: a tick can renumber the card (the budget moves its oldest closed todo out).
  const tickOf = (x) => ui.recent.find((r) => r.task === t.id && r.i === x.i && (!r.text || r.text === x.text));
  const isRecent = (x) => { const r = tickOf(x); return Boolean(r && Date.now() - r.at < RECENT_MS); };
  const ownerRank = (x) => (x.owner === "me" ? 0 : x.owner === "claude" ? 1 : x.owner ? 2 : 3);
  const openTodos = t.todos.filter((x) => x.state === "open").sort((a, b) => ownerRank(a) - ownerRank(b));
  // Closed todos the card budget moved to HISTORY.md follow the card's own, read-only.
  const histDone = list(t.history && t.history.todos).map((x) => ({ ...x, hist: true }));
  // Latest closed first, by the time hq read from the tick log (`closed`), or until hq has read it
  // back, the tick made here a moment ago; ones with no time (closed by hand on the card) last,
  // in the card's order.
  const closedAt = (x) => {
    const r = !x.hist && !x.closed && tickOf(x);
    return Date.parse(x.closed || "") || (r && r.at) || 0;
  };
  const finished = t.todos.filter((x) => x.state !== "open").concat(histDone.slice().reverse())
    .map((x, k) => [x, k]).sort((a, b) => closedAt(b[0]) - closedAt(a[0]) || a[1] - b[1]).map(([x]) => x);
  const anyTodos = t.todos.length + histDone.length;
  const foldDone = finished.length > FINISHED_SHOWN && !ui.doneOpen.has(t.id);
  // A todo that changed since the card was last opened stays in view too, marked.
  const shownDone = foldDone ? finished.filter((x) => isRecent(x) || chg.todos.includes(todoKey(x))) : finished;
  const hiddenDone = finished.length - shownDone.length;
  // Claude's open todos — its own working list, often long — fold behind one row, in their place
  // after yours; yours and other people's stay in view. The row unfolds them (remembered per task).
  const claudeN = openTodos.filter((x) => x.owner === "claude").length;
  const claudeShown = ui.claudeOpen.has(t.id);
  const todoRow = (x) => {
    const mark = x.state === "done" ? "✓" : x.state === "dropped" ? "–" : "";
    const next = x.state === "open" ? "done" : "open";
    const who = x.owner ? `<span class="who ${x.owner === "me" ? "me" : x.owner === "claude" ? "cl" : ""}">${esc(OWNER_LABEL(x.owner))}</span>` : `<span class="who"></span>`;
    if (x.hist) return `<div class="todo ${x.state} hist" title="${T("In HISTORY.md (card budget)", "在 HISTORY.md 里（卡片预算）")}">
      <span class="box ${x.state}">${mark}</span>${who}<span class="t">${esc(x.text)}</span></div>`;
    return `<div class="todo ${x.state}${chg.todos.includes(todoKey(x)) ? " chg" : ""}">
      <span class="box ${x.state}" title="${x.state === "open" ? T("Mark done", "标为完成") : T("Reopen", "恢复")}" data-action="todo" data-task="${esc(t.id)}" data-i="${x.i}" data-state="${next}" data-from="${x.state}" data-text="${esc(x.text)}">${mark}</span>
      ${who}<span class="t">${esc(x.text)}</span>
      ${x.state === "open" && x.owner === "me" ? dateButton(t, x, "win") : ""}${doItButton(t, x)}${splitButton(t, x)}
      ${x.state === "open" ? `<button class="icon x" title="${T("Won't do", "不做")}" data-confirm="${T("Won't do?", "不做？")}" data-action="todo" data-task="${esc(t.id)}" data-i="${x.i}" data-state="drop" data-from="open" data-text="${esc(x.text)}">✕</button>` : ""}</div>`;
  };
  const claudeChg = !claudeShown && openTodos.some((x) => x.owner === "claude" && chg.todos.includes(todoKey(x)));
  const claudeFold = () => `<button class="todo cfold ${claudeShown ? "on" : ""}${claudeChg ? " chg" : ""}" data-action="claude-todos-toggle" data-task="${esc(t.id)}"
      title="${claudeShown ? T("Fold Claude's todos", "收起 Claude 的待办") : T("Show Claude's open todos", "展开 Claude 的未完成待办")}"><span class="box fold">${claudeShown ? "▾" : "▸"}</span><span class="who cl">Claude</span><span class="t">${T(`Claude's ${claudeN} todo${claudeN === 1 ? "" : "s"}`, `Claude 的 ${claudeN} 条`)}</span></button>`;
  const todoRows = () => {
    const out = [];
    let folded = false;
    for (const x of openTodos) {
      if (x.owner === "claude") {
        if (!folded) { out.push(claudeFold()); folded = true; }
        if (!claudeShown) continue;
      }
      out.push(todoRow(x));
    }
    return out.concat(shownDone.map(todoRow)).join("");
  };
  const todoState = (!anyTodos ? "" : `<span class="meta">${openTodos.length ? T(`${openTodos.length} open`, `${openTodos.length} 条未完成`) : T("all done", "全部完成")}${finished.length ? T(` · ${finished.length} finished`, ` · ${finished.length} 条已结束`) : ""}</span>`) +
    (finished.length > FINISHED_SHOWN
      ? `<button class="btn small ghost" data-action="done-toggle" data-task="${esc(t.id)}">${ui.doneOpen.has(t.id) ? T("Hide finished", "收起已结束的") : T(`Show ${hiddenDone} finished`, `显示 ${hiddenDone} 条已结束的`)}</button>` : "") +
    tidyButton(t);
  const live = liveFor(t.id);
  // The free ones first: one that has an open task would leave it without a session.
  const others = (s) => { const x = s.task && s.task !== t.id && taskById(s.task); return x && isOpen(x) ? x : null; };
  const unbound = ui.sessions.filter((s) => s.task !== t.id).sort((a, b) => Boolean(others(a)) - Boolean(others(b)));
  const leaves = others(unbound.find((s) => s.sessionId === draft(`bindpick:${t.id}`)) || {});
  // The log reads newest first, grouped by day, with the time of day beside each entry.
  const logs = logEntries(t);
  const showLogs = (ui.logAll.has(t.id) ? logs : logs.slice(-3)).slice().reverse();
  let lastDay = "";
  const logHtml = showLogs.map((l) => {
    const day = logDay(l.date);
    const head = day !== lastDay ? `<li class="day">${esc(day)}</li>` : "";
    lastDay = day;
    return `${head}<li class="e${chg.logs.includes(logKey(l)) ? " chg" : ""}"><time title="${esc(l.date)}">${esc(l.date.slice(11, 16))}</time><div>${CHOSE_RE.test(l.text) ? `<span class="chip chose-c">${T("decided for you", "替你定的")}</span> ` : ""}${inline(l.text.replace(CHOSE_RE, ""))}</div></li>`;
  }).join("");
  // One entry per link, merged as hq merges them (a card may predate that): a PR and a comment on
  // it, or a build and its console, are one link.
  const refs = mergeRefs(list(t.refs)).map(resolveRef);
  const resEdit = ui.resOpen.has(t.id);
  const dirs = list(t.workdirs);
  // Settled things — status, project, directories, links — sit in the right rail as
  // plain text; "Edit" turns the first three into menus and opens `next` for editing.
  const editNext = adding("next") || (ui.drafts[k("next")] !== undefined && ui.drafts[k("next")] !== (t.next || ""));
  const tools = `<div class="tools">
      <button class="btn small ${editNext ? "on" : ""}" data-action="toggle-add" data-what="next" data-task="${esc(t.id)}"
        title="${editNext ? T("Done editing", "改完了") : T("Edit status, project and next", "修改状态、项目和下一步")}">${editNext ? T("Done", "完成") : T("Edit", "编辑")}</button>
      <button class="btn small" data-action="open" data-path="${esc(t.path)}" title="${T("Read the card file in the reading area", "在阅读区看任务卡文件")}">${T("Open card", "打开任务卡")}</button>
      ${isOpen(t) && t.id !== secId() ? `<button class="btn small" data-action="continue" data-task="${esc(t.id)}" data-confirm="${T("Continue?", "续？")}"
        title="${T("Continue on a new card dated today: open todos, status, next step and key links come along; this card is closed and its sessions move over", "续到一张今天的新卡：未完成待办、当前状态、下一步和关键链接都带过去；这张卡关闭，绑定的 session 一起换过去")}">${T("Continue today", "续到今天")}</button>` : ""}
    </div>`;
  const head = editNext ? `<div class="now editing">
      <div class="metarow">
        <label>${T("status", "状态")} <select data-action="set-status" data-task="${esc(t.id)}">
          ${ORDER.map((s) => `<option value="${s}" ${s === t.status ? "selected" : ""}>${LABEL[s]}</option>`).join("")}
        </select></label>
        <label>${T("project", "项目")} <select data-action="set-project" data-task="${esc(t.id)}">
          <option value="" ${t.project ? "" : "selected"}>${T("(no project)", "（无项目）")}</option>
          ${projectNames().map((c) => `<option value="${esc(c)}" ${c === t.project ? "selected" : ""}>${esc(c)}</option>`).join("")}
          ${t.project && !projectNames().includes(t.project) ? `<option value="${esc(t.project)}" selected>${esc(t.project)} ${T("(not in list)", "（不在列表里）")}</option>` : ""}
        </select></label>
        ${phasesOf(t).length || t.phase ? `<label>${T("phase", "阶段")} <select data-action="set-phase" data-task="${esc(t.id)}">
          <option value="" ${t.phase ? "" : "selected"}>${T("(none)", "（不分阶段）")}</option>
          ${phasesOf(t).concat(t.phase && !phasesOf(t).includes(t.phase) ? [t.phase] : []).map((x) => `<option value="${esc(x)}" ${x === t.phase ? "selected" : ""}>${esc(x)}</option>`).join("")}
        </select></label>` : ""}
        <span class="spacer"></span>${tools}
      </div>
      ${field("next", T("Next", "下一步"), T("the next concrete step", "下一个具体的步骤"))}
    </div>`
    : `<div class="now lines${chg.next ? " chg" : ""}"${chg.next ? ` title="${T("Changed since you last opened this task", "你上次打开这个任务之后改过")}"` : ""}>
      <div class="now-t">${taskLines(t)}
        ${t.closing && isOpen(t) ? `<div class="meta">${t.closing === "abandoned"
          ? T("Its session abandoned it: it closes once the open questions are answered and the session has acted on them", "session 已经说要放弃：等没答的问题答完、session 处理完再关")
          : T("Its session finished it: it closes as done once the open questions are answered and the session has acted on them", "session 已经说做完了：等没答的问题答完、session 处理完再标为完成")}</div>` : ""}</div>
      ${tools}
    </div>`;
  return `<div class="task-body">
    ${head}
    ${wishOf(t)}
    ${laterLine(t)}
    ${stillRunning(t)}
    ${leftOpen(t)}
    <div class="tcols">
      <div class="tmain">
        ${watchSection(t)}
        ${secHead(T("Todos", "待办"), t, "todo", T("Add a todo", "加一条待办"), null, todoState)}
        ${adding("todo") ? `<div class="row nowrap addbox">
            <input class="note" data-key="${k("addtodo")}" data-task="${esc(t.id)}" data-enter="addtodo" placeholder="${T("e.g. @me send the reply to …   (@me = you, @claude, or a name)", "如 @me 把回复发给 …   （@me = 你，@claude，或人名）")}" value="${esc(draft(k("addtodo")))}">
            <button class="btn small primary" data-action="add-todo" data-task="${esc(t.id)}">${T("Add", "添加")}</button></div>` : ""}
        ${anyTodos ? `<div class="todos">${todoRows()}</div>` : `<div class="empty">${T("No todos.", "没有待办。")}</div>`}

        ${relSection(t)}
        ${secHead(T("Log", "日志"), t, "log", T("Add a note — the task's memory; bound sessions read it", "加一条备注——任务的记忆；绑定的 session 会读它"), logs.length || null)}
        ${adding("log") ? `<div class="addbox"><textarea class="note logbox" data-key="${k("log")}" placeholder="${T("A decision, a finding, a note for whoever picks this up next", "一个决定、一个发现、给下一个接手者的备注")}">${esc(draft(k("log")))}</textarea>
            <div class="row" style="justify-content:flex-end"><button class="btn small primary" data-action="add-log" data-task="${esc(t.id)}" title="${T("Save (⌘Enter)", "保存（⌘回车）")}">${T("Save note", "保存备注")}</button></div></div>` : ""}
        ${showLogs.length ? `<ol class="logs">${logHtml}</ol>` : `<div class="empty">${T("Nothing logged yet.", "还没有日志。")}</div>`}
        ${logs.length > 3 ? `<button class="btn small ghost more" data-action="log-all" data-task="${esc(t.id)}">${ui.logAll.has(t.id) ? T("Show latest 3", "只看最近 3 条") : T(`Show all ${logs.length}`, `显示全部 ${logs.length} 条`)}</button>` : ""}
        <div class="tsess">
          <div class="sec-h"><h3>Sessions <span class="meta">${live.length || ""}</span></h3>
            <button class="icon ${adding("bind") ? "on" : ""}" title="${T("Bind a live session", "绑定一个正在运行的 session")}" data-action="toggle-add" data-what="bind" data-task="${esc(t.id)}">${PLUS}</button></div>
          ${adding("bind") ? `<div class="row nowrap addbox">${unbound.length
              ? `<select class="bind" data-key="${k("bindpick")}"><option value="">${T("Choose a live session…", "选一个正在运行的 session…")}</option>
                  ${unbound.map((s) => `<option value="${esc(s.sessionId)}" ${draft(k("bindpick")) === s.sessionId ? "selected" : ""}>${esc(s.title || s.project)} (${esc(s.project)})${s.task ? T(" · now on ", " · 现在在 ") + esc(s.task) : ""}</option>`).join("")}</select>
                 <button class="btn small ${leaves ? "ghost" : "primary"}" data-action="bind-pick" data-task="${esc(t.id)}">${leaves ? T("Move it here anyway", "仍然转过来") : T("Bind", "绑定")}</button>`
              : `<span class="empty">${T("No other live sessions.", "没有别的正在运行的 session。")}</span>`}</div>${leaves ? `<div class="meta bindwarn">${T(
              `This session is on ${esc(leaves.id)} ${esc(leaves.title)}: moved here, it leaves that task without one. Better: a session of this task's own, with <b>▶ Start</b> or <b>New session</b>.`,
              `这个 session 正在做 ${esc(leaves.id)} ${esc(leaves.title)}，转过来后那个任务就没有 session 了。更好的办法：用 <b>▶ 开始</b> 或 <b>新 session</b> 给这个任务单独开一个。`)}</div>` : ""}` : ""}
          ${earlierList(t)}
        </div>
      </div>
      <aside class="trail">
        <dl class="props">
          <dt>${T("Status", "状态")}</dt><dd><span class="pill${chg.status !== null ? " chg" : ""}" data-st="${esc(t.status)}"${chg.status !== null ? ` title="${esc(T(`Was ${LABEL[chg.status] || chg.status || "—"} when you last opened it`, `你上次打开时是「${LABEL[chg.status] || chg.status || "—"}」`))}"` : ""}>${esc(LABEL[t.status] || t.status || "—")}</span></dd>
          <dt>${T("Project", "项目")}</dt><dd>${esc(t.project || "—")}</dd>
          ${t.phase ? `<dt>${T("Phase", "阶段")}</dt><dd>${esc(t.phase)}</dd>` : ""}
          <dt>${T("Folders", "目录")}</dt><dd>${dirs.map((x) => `<span class="path" title="${esc(x)}"><span class="nm">${esc(tildePath(x).split("/").pop() || tildePath(x))}</span>${resEdit ? ` <button class="lnk x" data-action="workdir-remove" data-task="${esc(t.id)}" data-path="${esc(x)}" title="${T("Remove this folder from the task", "从任务里移除这个目录")}">✕</button>` : ""}</span>`).join("")}
            ${!dirs.length ? `<span class="faint" title="${T("Added by itself when a session is bound; New session uses the project's folder, or asks for one", "绑定 session 时会自动加上；点新 session 时用项目的目录，没有就让你选")}">${T("none yet", "还没有")}</span>` : ""}
            ${!dirs.length || resEdit ? `<button class="lnk" data-action="workdir-add" data-task="${esc(t.id)}">${T("+ Add", "+ 添加")}</button>` : ""}</dd>
          <dt>${T("Links", "链接")}</dt><dd>
            ${refGroups(t, refs, resEdit)}
            <button class="lnk ${resEdit ? "on" : ""}" data-action="toggle-res" data-task="${esc(t.id)}">${resEdit ? T("Done", "完成") : refs.length ? T("Edit", "编辑") : T("+ Add", "+ 添加")}</button>
          </dd>
        </dl>
        ${typeof mxAuto === "function" ? mxAuto(t) : ""}
        ${resEdit ? `<div class="res">
          <div class="row nowrap"><input class="note" data-key="${k("addref")}" data-task="${esc(t.id)}" data-enter="addref" placeholder="${T("URL, or QA-123, repo#45", "网址，或 QA-123、repo#45")}" value="${esc(draft(k("addref")))}">
            <button class="btn small" data-action="add-ref" data-task="${esc(t.id)}">${T("Add", "添加")}</button></div>
          ${!(ui.board && (ui.board.links || []).length) ? `<div class="meta">${T("Shorthand like QA-123 becomes a link once you add a rule under \"links\" in hq.json (see Guide).", "在 hq.json 的 \"links\" 里加上规则后，QA-123 这样的简写就会变成链接（见说明）。")}</div>` : ""}
        </div>` : ""}
      </aside>
    </div>
  </div>`;
}

// Small line icons (currentColor), so the session cards need no button labels.
const ICON = {
  peek: '<svg viewBox="0 0 16 16"><path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/></svg>',
  jump: '<svg viewBox="0 0 16 16"><path d="M9 2.5h4.5V7M13.5 2.5 7 9M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3"/></svg>',
  message: '<svg viewBox="0 0 16 16"><path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z"/></svg>',
  attach: '<svg viewBox="0 0 16 16"><path d="M2.5 4.5h11v8h-11zM5 7.5l2 1.5-2 1.5M8.5 10.5h2.5"/></svg>',
  files: '<svg viewBox="0 0 16 16"><path d="M2 12.5v-9a1 1 0 0 1 1-1h3.2l1.6 2H13a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1z"/></svg>',
  copy: '<svg viewBox="0 0 16 16"><rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2"/></svg>',
  stop: '<svg viewBox="0 0 16 16"><rect x="4" y="4" width="8" height="8" rx="1.5"/></svg>',
  // a task's window on a phone
  back: '<svg viewBox="0 0 16 16"><path d="M10 3 5 8l5 5"/></svg>',
  more: '<svg viewBox="0 0 16 16"><path d="M3.5 8h.01M8 8h.01M12.5 8h.01" stroke-width="2.4"/></svg>',
  star: '<svg viewBox="0 0 16 16"><path d="m8 2 1.8 3.8 4.2.6-3 2.9.7 4.2L8 11.5l-3.7 2 .7-4.2-3-2.9 4.2-.6z"/></svg>',
  starOn: '<svg viewBox="0 0 16 16"><path fill="currentColor" d="m8 2 1.8 3.8 4.2.6-3 2.9.7 4.2L8 11.5l-3.7 2 .7-4.2-3-2.9 4.2-.6z"/></svg>',
  aside: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5"/></svg>',
  play: '<svg viewBox="0 0 16 16"><path d="m5 3.5 7 4.5-7 4.5z"/></svg>',
  opts: '<svg viewBox="0 0 16 16"><path d="M2.5 5h7M13 5h.5M2.5 11H3M6.5 11h7"/><circle cx="11" cy="5" r="1.6"/><circle cx="4.8" cy="11" r="1.6"/></svg>',
  unbind: '<svg viewBox="0 0 16 16"><path d="m6.5 9.5 3-3M7 4.5l1.3-1.3a3 3 0 0 1 4.4 4.4L11.5 9M9 11.5l-1.3 1.3a3 3 0 0 1-4.4-4.4L4.5 7"/></svg>',
  send: '<svg viewBox="0 0 16 16"><path d="M8 13V3.5M3.8 7.5 8 3.3l4.2 4.2" stroke-width="1.9"/></svg>',
  halt: '<svg viewBox="0 0 16 16"><rect x="4" y="4" width="8" height="8" rx="1.8" fill="currentColor"/></svg>',
};

// A finished task whose sessions are still running: say so, with one button to stop them all.
function stillRunning(t) {
  const live = isOpen(t) ? [] : liveFor(t.id).filter((s) => !s.resting);
  if (!live.length) return "";
  const key = "task:" + t.id;
  return `<div class="stillrun" data-action="none" title="">
    <span>${T(`${live.length === 1 ? "A session is" : `${live.length} sessions are`} still running on this ${esc(STATUS_SHORT[t.status] || t.status)} task`, `这个任务${esc(STATUS_SHORT[t.status] || t.status)}，还有 ${live.length} 个 session 在跑`)}</span>
    <button class="btn small ${ui.stopArmed === key ? "armed" : ""}" data-action="stop-task-sessions" data-task="${esc(t.id)}" title="${T("End their Claude Code processes — conversations are kept; Resume picks them up", "结束它们的 Claude Code 进程——对话保留，之后可以 Resume 续上")}">${ui.stopArmed === key ? T("Click again to stop", "再点一下停止") : live.length === 1 ? T("Stop it", "停止") : T("Stop all", "全部停止")}</button>
  </div>`;
}
// Sessions bound to finished tasks, across the board — the Sessions list offers to stop them.
const strays = () => ui.sessions.filter((s) => { const t = !s.resting && s.task && taskById(s.task); return t && !isOpen(t); });
function strayBar() {
  const xs = strays();
  if (!xs.length) return "";
  const key = "strays";
  return `<div class="stillrun">
    <span>${T(`${xs.length === 1 ? "1 session is" : `${xs.length} sessions are`} still running on finished tasks`, `有 ${xs.length} 个 session 还挂在已结束的任务上在跑`)} (${[...new Set(xs.map((s) => s.task))].map(esc).join(", ")})</span>
    <button class="btn small ${ui.stopArmed === key ? "armed" : ""}" data-action="stop-strays" title="${T("End their Claude Code processes — conversations are kept", "结束它们的 Claude Code 进程——对话保留")}">${ui.stopArmed === key ? T("Click again to stop", "再点一下停止") : T("Stop them", "全部停止")}</button>
  </div>`;
}
// Ends one live session: a background one with `claude stop`, a terminal one by ending its process.
async function stopOne(s) {
  if (s.background && !SENDABLE[s.terminal && s.terminal.kind]) await api("stop", { session: s.bgId || s.sessionId });
  else await api("stop-session", { session: s.sessionId });
}
async function stopMany(list, armKey, what) {
  if (ui.stopArmed !== armKey) {
    ui.stopArmed = armKey;
    render();
    toast(T(`Click again to stop ${what} — conversations are kept`, `再点一下停止${what}——对话保留`));
    setTimeout(() => { if (ui.stopArmed === armKey) { ui.stopArmed = null; render(); } }, 4000);
    return;
  }
  ui.stopArmed = null;
  return stopAll(list);
}
async function stopAll(list, lead = "") {
  let ok = 0;
  const errs = [];
  for (const s of list) {
    try { await stopOne(s); ok++; } catch (e) { errs.push(`${s.title || s.sessionId.slice(0, 8)}: ${e.message || e}`); }
  }
  toast(lead + (errs.length ? T(`Stopped ${ok}; ${errs.join("; ")}`, `已停止 ${ok} 个；${errs.join("；")}`) : T(`stopped ${ok} session${ok === 1 ? "" : "s"} — conversations are kept`, `已停止 ${ok} 个 session——对话保留`)), errs.length > 0);
  await refresh();
}
// Finishing a task here (done or abandoned) while it has live sessions asks whether to stop them
// too, unless an answer was remembered (Settings → Sessions changes it). Conversations are kept and
// Resume picks them up. A task its own session finished (that session's hq-update) is handled the
// same way, see sessionFinishes; one finished by `hq set` only gets the "still running" bar.
const finishStop = () => pref("hq-finish-stop", "ask");   // ask | stop | keep
// The new status shows at once; saving it (hq) and reading the board back take a few hundred ms.
// Until a read started after the save, refreshes keep showing the pick (ui.statusPending). Saves of
// one task run one after another, so quick re-picks land in order and the last one wins; only the
// last pick goes on to stop its sessions or ask about them.
// Closing one with todos still open asks about them first (askClose); it comes back here with what
// to do with each (`settle`), and calls `saved` once that is done.
async function setStatus(id, status, settle, saved) {
  if (!settle && closing(taskById(id), status)) { askClose(id, status); return false; }
  const seq = ui.statusSeq[id] = (ui.statusSeq[id] || 0) + 1;
  const latest = () => ui.statusSeq[id] === seq;
  const live = isOpen({ status }) ? [] : liveFor(id);
  const t = taskById(id);
  if (t) t.status = status;
  const pend = ui.statusPending[id] = { status };
  // Yours, from the moment it shows: not "updated" (see ownPatch). api() adds its own once it runs.
  const own = { task: id, op: "set", args: { fields: [`status=${status}`] } };
  ui.ownEdits.push(own);
  render();
  const save = (ui.statusQ[id] || Promise.resolve()).then(() => (settle ? apiObj("finish", { task: id, status, ...settle }) : api("set", { task: id, fields: [`status=${status}`] })));
  ui.statusQ[id] = save.catch(() => {});
  let done;
  try { done = await save; own.after = ui.readNo; if (saved) saved(); }
  catch (e) {
    ui.ownEdits = ui.ownEdits.filter((x) => x !== own);
    toast(String(e.message || e), true);
    if (ui.statusPending[id] === pend) { delete ui.statusPending[id]; await refresh(); }   // a newer pick is still on its way otherwise
    return false;
  }
  if (ui.statusPending[id] === pend) pend.after = ui.readNo;
  if (!latest()) return true;
  const words = settle ? closedWords(id, done, true) : T("Status saved", "状态已保存");
  if (live.length && finishStop() === "stop") { await stopAll(live, words + T("; ", "；")); wtAfterClose(id); return true; }
  toast(words);
  // Asked as soon as the status is saved, from the sessions the board already has: on a phone over
  // a slow link, reading the whole board back first kept it from showing for many seconds.
  if (live.length && finishStop() === "ask" && !ui.closeAsk) { if (ui.orcaAsk) closeOrcaAsk(); if (ui.trustAsk) closeTrustAsk(); if (ui.wtAsk) answerWtAsk(false); ui.finishAsk = { task: id, status }; drawFinishAsk(); }
  await refresh();
  if (ui.finishAsk && ui.finishAsk.task === id) drawFinishAsk();   // the sessions as they are now
  else if (!isOpen({ status })) wtAfterClose(id);   // otherwise once that is answered
  return true;
}
// The question, in its own small window over the board. Its list is the task's sessions at the
// moment of answering, not of asking.
function drawFinishAsk() {
  const box = $("#confirm");
  const a = ui.finishAsk;
  const live = a ? liveFor(a.task) : [];
  const t = a && taskById(a.task);
  // Nothing left to stop, or the task is open again (picked back before the save landed).
  if (!a || !live.length || (t && isOpen(t))) { ui.finishAsk = null; box.hidden = true; box.innerHTML = ""; delete box.dataset.ask; return; }
  // Drawn again over itself (its list brought up to date after a read): the tick and the focus
  // you left in it stay.
  const key = `${a.task}|${a.status}`;
  const again = !box.hidden && box.dataset.ask === key;
  const ticked = again && $("#cf-remember") && $("#cf-remember").checked;
  const had = again && box.contains(document.activeElement) ? document.activeElement : null;
  const hadSel = had ? (had.id ? "#" + had.id : had.dataset.action ? `[data-action=${had.dataset.action}]` : null) : null;
  const word = esc(STATUS_SHORT[a.status] || a.status);
  const n = live.length;
  box.innerHTML = `<div class="panel" role="dialog" aria-label="${T("Stop its sessions?", "停掉它的 session？")}">
    <div class="stitle">${T(`${esc(a.task)} is ${esc(a.status)} — stop ${n === 1 ? "its session" : `its ${n} sessions`} too?`, `${esc(a.task)} ${word}，要把它的 ${n} 个 session 也停掉吗？`)}</div>
    <div class="meta">${T("Their Claude Code processes end; conversations are kept and Resume picks them up.", "结束它们的 Claude Code 进程；对话保留，之后可以 Resume 续上。")}</div>
    <ul class="cf-list">${live.map((s) => `<li>${dot(s)}${esc(s.title || s.project || s.sessionId.slice(0, 8))} <span class="meta">${statusSpan(s)}</span></li>`).join("")}</ul>
    <label class="cf-remember"><input type="checkbox" id="cf-remember"> ${T("Remember my answer and don't ask again (Settings → Sessions changes it)", "记住我的选择，以后不再问（可以在 设置 → Sessions 里改）")}</label>
    <div class="row cf-btns"><button class="btn ghost" data-action="finish-keep">${T("Leave them running", "不停")}</button>
      <button class="btn primary" data-action="finish-stop">${n === 1 ? T("Stop it", "停掉") : T("Stop all", "全部停掉")}</button></div>
  </div>`;
  box.hidden = false;
  box.dataset.ask = key;
  if (ticked) $("#cf-remember").checked = true;
  if (again) { const el = hadSel && box.querySelector(hadSel); if (el) el.focus(); return; }
  // Opened by a refresh, not by your click: Return or Space meant for the box you were typing in
  // must not stop anything, so the safe button takes the focus.
  box.querySelector(a.auto ? "[data-action=finish-keep]" : "[data-action=finish-stop]").focus();
}
function answerFinishAsk(stop) {
  const a = ui.finishAsk;
  const remember = stop !== null && $("#cf-remember") && $("#cf-remember").checked;
  if (remember) savePref("hq-finish-stop", stop ? "stop" : "keep");
  ui.finishAsk = null;
  drawFinishAsk();
  const live = a && stop ? liveFor(a.task) : [];
  if (live.length) return stopAll(live, remember ? T("Remembered; ", "已记住；") : "").then(() => wtAfterClose(a.task));
  if (a && stop !== null) wtAfterClose(a.task);
  if (remember) { toast(T("Remembered — finishing a task leaves its sessions running", "已记住——以后结束任务时不停 session")); render(); }
}

// A session that finished its own task (status done / abandoned in its hq-update) is treated as if
// the task were finished here: the same setting stops its sessions, asks, or leaves them. Not while
// the finishing session is busy (its reply hasn't landed, or background work it started is still
// running); a prompt sent to it after finishing takes the mark away (hq drops it), so a session you
// are still talking to is never stopped; and only within 10 minutes — older ones, from while the
// board was closed, are left to the amber "still running" bar. Each mark is handled once
// ("hq-finish-seen": session|time → when it was handled); one that has to wait — the finisher
// busy, or another finish question already open — stays for a later refresh. Stopping without
// asking leaves the task's other sessions alone while they are working or waiting on you.
const FINISH_FRESH_MS = 10 * 60 * 1000;
function sessionFinishes() {
  const now = Date.now(), at = (s) => Date.parse(s.finished.at) || 0, key = (s) => `${s.sessionId}|${s.finished.at}`;
  let seen = {};
  try { seen = JSON.parse(pref("hq-finish-seen", "{}")) || {}; } catch (e) { seen = {}; }
  if (typeof seen !== "object" || Array.isArray(seen)) seen = {};
  for (const k of Object.keys(seen)) if (!(now - seen[k] < 2 * FINISH_FRESH_MS)) delete seen[k];
  const marks = ui.sessions.filter((s) => s.finished && s.finished.task === s.task && !seen[key(s)] && now - at(s) < FINISH_FRESH_MS);
  const byTask = new Map();
  for (const s of marks) {
    if (liveState(s) === "busy") continue;
    byTask.set(s.task, [...(byTask.get(s.task) || []), s]);
  }
  for (const [id, finishers] of byTask) {
    const t = taskById(id), live = liveFor(id), mode = finishStop();
    if (t && !isOpen(t) && live.length && mode === "ask") {
      if (questionUp()) continue;   // one question at a time; this one waits for the next refresh
      ui.finishAsk = { task: id, status: t.status, auto: true };
      drawFinishAsk();
    } else if (t && !isOpen(t) && live.length && mode === "stop") {
      const mine = new Set(finishers.map((s) => s.sessionId));
      const targets = live.filter((s) => mine.has(s.sessionId) || !["busy", "waiting"].includes(liveState(s)));
      if (targets.length) stopAll(targets, T(`${id} was finished by its session; `, `${id} 已由它的 session 结束；`));
    }
    for (const s of finishers) seen[key(s)] = now;
  }
  savePref("hq-finish-seen", JSON.stringify(seen));
}

// plain: one flat list; "state": grouped by what they are doing, whatever the List | Project toggle says.
function renderSessions(items = ui.sessions, plain = false) {
  if (!items.length) return `<div class="empty">${T("No live Claude Code sessions (Claude Pet sees sessions started after it was installed).", "没有正在运行的 Claude Code session（Claude Pet 只看得到它安装之后启动的 session）。")}</div>`;
  return (items === ui.sessions ? strayBar() : "") + renderSessionList(items, plain);
}
function renderSessionList(items, plain) {
  const openTasks = listed().filter(isOpen);
  const card = (s) => {
    const t = s.task && taskById(s.task);
    const sid = s.sessionId;
    const sorted = openTasks.slice().sort((a, b) =>
      (list(b.workdirs).some((w) => s.cwd && s.cwd.startsWith(w)) ? 1 : 0) -
      (list(a.workdirs).some((w) => s.cwd && s.cwd.startsWith(w)) ? 1 : 0));
    const taskCtl = t
      ? `<span class="tid link" data-task="${esc(t.id)}" data-action="goto" title="${esc(t.title)}">${esc(t.id)}</span>`
      : `<select class="bind mini" data-action="bind-session" data-session="${esc(sid)}" title="${T("Bind this session to a task", "把这个 session 绑定到任务")}">
           <option value="">${T("Bind…", "绑定…")}</option>
           ${sorted.map((x) => `<option value="${esc(x.id)}">${esc(x.id)} ${esc(x.title)}</option>`).join("")}
         </select>`;
    const busy = s.state === "busy";
    const kind = s.terminal && s.terminal.kind;
    const canSend = canMessage(s);
    const prompt = onPrompt(s);
    const why = canSend ? "" : s.background ? T("It is busy in the background — you can message it when its turn ends, or Attach to watch it.", "它正在后台干活——等这一轮结束再发消息，或者 Attach 进去看。")
      : T(`Messaging from the Task Board isn't supported for ${kind ? (TERMINAL_NAME[kind] || kind) + " terminals" : "this session's terminal"} yet — use Jump to open it.`,
          `看板还不支持给${kind ? ` ${TERMINAL_NAME[kind] || kind} 终端` : "这个 session 的终端"}发消息——用 Jump 打开它。`);
    // The message box only takes room when asked for (or while it holds a draft).
    const open = canSend && (ui.msgOpen.has(sid) || Boolean(draft("msg:" + sid)) || Boolean((ui.atts[sid] || []).length));
    // Title and time on the first line; the task, the project and what it is doing on the second;
    // its last words (markdown and hq blocks stripped) below, two lines at most. The buttons
    // appear on hover, over the time.
    const title = s.title || s.project || sid.slice(0, 8);
    return `<div class="session">
      ${dot(s)}
      <div class="body">
        <div class="shead">
          <div class="stitle" title="${esc(title)}">${outboxMark(sid)}${newTag(sid)}${esc(t ? title.replace(new RegExp("^" + t.id.replace(/[-]/g, "\\-") + "\\s*"), "") || title : title)}</div>
          <span class="stime">${agoSpan(s, true)}</span>
        </div>
        <div class="shead">
          <div class="meta smeta">${taskCtl}${s.background ? ` <span class="bgtag">${T("background", "后台")}</span>` : ""} · ${ui.sgroupBy !== "project" && sessionProject(s) && sessionProject(s) !== s.project ? `<span class="pchip">${esc(sessionProject(s))}</span> · ` : ""}${esc(s.project || "")} · ${statusSpan(s, true)}${s.waitingOn ? T(" · waiting: ", " · 在等：") + esc(s.waitingOn) : ""}</div>
          <div class="icons">
            <button class="icon" data-action="peek" data-session="${esc(sid)}" title="${T("Peek — open the recent conversation", "Peek——打开最近的对话")}">${ICON.peek}</button>
            ${s.background
              ? `<button class="icon" data-action="attach" data-session="${esc(s.bgId || sid)}" title="${T("Attach — open it in a terminal", "Attach——在终端里打开")}">${ICON.attach}</button>
                 <button class="icon ${ui.stopArmed === (s.bgId || sid) ? "armed" : ""}" data-action="stop" data-session="${esc(s.bgId || sid)}" title="${T("Stop this background session (its conversation is kept)", "停止这个后台 session（对话保留）")}">${ui.stopArmed === (s.bgId || s.sessionId) ? T("Stop?", "停止？") : ICON.stop}</button>`
              : `${escButton(s)}<button class="icon" data-action="jump" data-session="${esc(sid)}" title="${T("Jump to its terminal", "Jump——跳到它的终端")}">${ICON.jump}</button>
                 <button class="icon ${ui.stopArmed === sid ? "armed" : ""}" data-action="stop-session" data-session="${esc(sid)}" title="${T("Stop this session — ends its Claude Code process; the conversation is kept and Resume picks it up", "停止这个 session——结束它的 Claude Code 进程；对话保留，之后可以 Resume 续上")}">${ui.stopArmed === sid ? T("Stop?", "停止？") : ICON.stop}</button>`}
            <span title="${esc(canSend ? (open ? T("Hide the message box", "收起消息框") : T("Message this session", "给这个 session 发消息")) : why)}"><button class="icon ${open ? "on" : ""}" data-action="toggle-msg" data-session="${esc(sid)}" ${canSend ? "" : "disabled"}>${ICON.message}</button></span>
          </div>
        </div>
        ${approveBar(s)}
        ${plainText(s.lastText) ? `<div class="last">${esc(plainText(s.lastText))}</div>` : ""}
        ${open ? `<div class="send" ${prompt ? `title="${esc(ON_PROMPT())}"` : ""}>
          <textarea class="grow" rows="1" data-key="msg:${esc(sid)}" data-session="${esc(sid)}"
            placeholder="${prompt ? ON_PROMPT() : busy ? T("Busy — it will queue · paste or drop images", "正忙——会排队 · 可粘贴或拖入图片") : T("Message · paste or drop images", "消息 · 可粘贴或拖入图片")}">${esc(draft("msg:" + sid))}</textarea>
          ${sendButton(sid, !prompt)}
        </div>${prompt ? `<div class="onprompt">${ON_PROMPT()}</div>` : ""}${attachStrip(sid)}` : ""}
        ${outboxHtml(sid)}
      </div>
    </div>`;
  };
  if (plain === true) return items.map(card).join("");
  // As a list: what waits on you first, then what is working, then the rest — newest first in each.
  if (plain === "state" || ui.sgroupBy !== "project") {
    const newest = (a, b) => String(b.updatedAt || "").localeCompare(String(a.updatedAt || ""));
    // "In background": its turn is over but something it started is still running — it will be
    // back. Idle is only what has nothing running and nothing to wait for.
    const groupOf = (x) => (x.state === "waiting" || x.state === "busy" ? x.state : bgRunning(x) ? "bg" : "");
    return [["waiting", T("Waiting on you", "等你")], ["busy", T("Working", "在干活")],
      ["bg", T("In background", "后台在跑")], ["", T("Idle", "空闲")]].map(([st, label]) => {
      const group = items.filter((x) => groupOf(x) === st).sort(newest);
      return group.length ? `<div class="group-title">${label} <span class="meta">${group.length}</span></div>${group.map(card).join("")}` : "";
    }).join("");
  }
  // By project: same order as the Tasks column (active first if ticked), "No project" last.
  const names = projectNames();
  let order = [...names];
  const activity = Object.fromEntries(order.map((n) => [n, projectActivity(n)]));
  if (ui.activeFirst) order = order.slice().sort((x, y) => (activity[y] || 0) - (activity[x] || 0));
  const byProject = (n) => items.filter((x) => sessionProject(x) === n);
  const extra = [...new Set(items.map(sessionProject).filter((n) => n && !names.includes(n)))];
  let html = "";
  for (const name of [...order, ...extra, ""]) {
    const group = byProject(name);
    if (!group.length) continue;
    const key = name || "(none)";
    const shut = ui.scollapsed.has(key);
    html += `<div class="group-title proj" data-action="scollapse" data-key="${esc(key)}" title="${T(`Click to ${shut ? "expand" : "collapse"}`, `点击${shut ? "展开" : "收起"}`)}">
      <span class="caret ${shut ? "" : "open"}"><svg viewBox="0 0 16 16"><path d="M6 3.5 10.5 8 6 12.5"/></svg></span>${projIcon(name, "", false)}${esc(name || T("No project", "无项目"))}
      <span class="meta">${group.length}</span></div>`;
    if (!shut) html += group.map(card).join("");
  }
  return html;
}

// A session's last words as plain text: no hq-asks / hq-resolved blocks, code fences, or markdown marks.
function plainText(text) {
  return String(text || "")
    .replace(/```hq-[a-z]+[\s\S]*?(```|$)/g, " ")
    .replace(/```[a-z]*\n?/g, " ")
    .replace(/\[([^\]]+)\]\((?:[^()\s]|\([^()\s]*\))*\)/g, "$1")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/`/g, "")
    .replace(/^\s*(#{1,6}\s+|>\s?)/gm, "")
    .replace(/\s+/g, " ").trim();
}
// A session's project: its task's project if bound, else the project owning its directory.
function sessionProject(s) {
  const t = s.task && taskById(s.task);
  if (t && t.project) return t.project;
  const cwd = (s.cwd || "").replace(/\/+$/, "");
  let best = "", depth = -1;
  for (const pr of projects()) {
    for (const raw of pr.paths) {
      const p = raw.replace(/\/+$/, "");
      if ((cwd === p || cwd.startsWith(p + "/")) && p.length > depth) { best = pr.name; depth = p.length; }
    }
  }
  return best;
}

// ---- Settings: how the board starts sessions and what happens around them. Projects are managed
// on their own pages (Projects & duties). Open on any page (⚙); Esc, Done or a click outside closes it.
function renderSettings() {
  const box = $("#settings");
  // Closed, its suggested phrases go: the next opening reads them afresh.
  if (!ui.settings) { box.hidden = true; box.innerHTML = ""; ui.phraseSugg = undefined; ui.settingsOnTop = false; box.classList.remove("on-top"); return; }
  box.classList.toggle("on-top", Boolean(ui.settingsOnTop));
  const prev = box.querySelector(".settings-body");
  const scroll = prev ? prev.scrollTop : 0;
  box.innerHTML = `<div class="panel" role="dialog" aria-label="${T("Settings", "设置")}">
    <div class="phead"><div class="stitle">${T("Settings", "设置")}</div>
      <span style="flex:1"></span><button class="btn small" data-action="close-settings">${T("Done", "完成")}</button></div>
    <div class="settings-body">${renderSessionSettings()}${renderPhraseSettings()}${REMOTE ? renderThisPhone() : renderPhoneAccess()}</div></div>`;
  box.hidden = false;
  box.querySelector(".settings-body").scrollTop = scroll;   // rebuilt with the board, every few seconds
}
function closeSettings() { ui.settings = false; render(); }
// Quick phrases: the list, a box to add one, and what you have typed to sessions again and again
// (Claude Code's prompt history, read on the Mac) to keep with a tap.
function renderPhraseSettings() {
  const ps = ui.phrases || [];
  const loading = !Array.isArray(ui.phrases);
  if (ui.phraseSugg === undefined) {
    ui.phraseSugg = null;   // loading
    apiObj("phrase-suggest", {}).then((r) => { ui.phraseSugg = Array.isArray(r.suggestions) ? r.suggestions : []; },
      () => { ui.phraseSugg = []; }).then(() => { if (ui.settings) render(); });   // render(): it keeps the cursor and waits for an input method
  }
  const sugg = (ui.phraseSugg || []).filter((x) => !ps.some((p) => phraseKey(p) === phraseKey(x.text)));
  return `<div class="set-h" id="set-phrases">${T("Quick phrases", "快捷短语")}</div><div class="set-list phrase-set">
    <div class="meta">${TM("Replies you send often. While you type in a session's message box or an ask's answer box, they show above it: a tap puts one in at the cursor, without sending. Or type ; and a few letters to pick one with the keyboard. One list for this Mac and your phones.",
      "常发的回复。在 session 的消息框、问题的回答框里打字时，它们列在框的上方：点一下插到光标处，不会直接发出。也可以打 ; 再接几个字，用键盘挑。这台 Mac 和手机共用一份。")}</div>
    ${loading ? `<div class="meta">${T("Loading…", "读取中…")}</div>` : ""}
    ${ps.map((p, i) => `<div class="phrase-row"><span class="ptxt">${esc(p)}</span>
      ${i ? `<button class="icon" data-action="phrase-up" data-text="${esc(p)}" title="${T("Move up", "上移")}">↑</button>` : ""}
      <button class="icon x" data-action="phrase-drop" data-text="${esc(p)}" title="${T("Remove", "删除")}">✕</button></div>`).join("")}
    <div class="row nowrap phrase-add"><input class="note" data-key="phrase-add" data-enter="phrase-add" maxlength="300"
        placeholder="${T("A reply you send often, e.g. Merged — install it", "一句常发的回复，如：合并了，安装吧")}" value="${esc(draft("phrase-add"))}">
      <button class="btn small primary" data-action="phrase-add">${T("Add", "添加")}</button></div>
    ${sugg.length ? `<div class="meta">${T("You send these often — tap one to keep it:", "你常发这些——点一下收下：")}</div>
      <div class="phrase-sugg">${sugg.map((x) => `<button class="chip link" data-action="phrase-keep" data-text="${esc(x.text)}" title="${T(`Sent ${x.count} times`, `发过 ${x.count} 次`)}">＋ ${esc(x.text)} <span class="meta">${x.count}</span></button>`).join("")}</div>` : ""}
  </div>`;
}
// From a chip in the conversation window or a task's drawer: Settings opens over it (see .on-top),
// and closing it goes back there.
function openPhraseSettings() {
  ui.settings = true;
  ui.settingsOnTop = true;
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  ui.phraseSugg = undefined;
  render();
  const h = $("#set-phrases");
  if (h) h.scrollIntoView({ block: "start" });
}
function renderSessionSettings() {
  const row = (title, tip, ctl) => `<div class="set-row"><div><b>${title}</b><div class="meta">${tip}</div></div>${ctl}</div>`;
  return `<div class="set-list">
    ${row(T("New sessions open in", "新 session 开在"), T("Where ▶ New session and ▶ Do it open a session — and ↻ Resume, for a session with no terminal of its own yet", "▶ 新 session 和 ▶ 去做 在哪里开 session；↻ Resume 只在 session 自己没有记下终端时用它"),
      `<select class="bind" data-action="launch-place">${Object.entries(PLACES).map(([k, v]) => `<option value="${k}" ${launchPlace() === k ? "selected" : ""}>${v}</option>`).join("")}</select>`)}
    ${row(T("Skip permissions", "跳过权限确认 (skip permissions)"), T("Start and resume sessions with --dangerously-skip-permissions: Claude won't stop to ask before running commands or editing files", "新开和续上的 session 带 --dangerously-skip-permissions：Claude 跑命令、改文件前不再停下来问"),
      `<input type="checkbox" data-action="skip-perms" ${skipPerms() ? "checked" : ""}>`)}
    ${row(T("Stay on board", "留在看板上"), T("Open the session's terminal tab in the background and carry on here, in its conversation window", "终端标签页在后台打开，留在这里、在它的对话窗口里接着干"),
      `<input type="checkbox" data-action="stay-board" ${stayOnBoard() ? "checked" : ""}>`)}
    ${ui.clickTarget && !REMOTE ? row(T("Clicking a session on the pet opens", "在宠物上点击 session 时打开"), T("A finish bubble, a row in the pet's list, or the jump-to-waiting shortcut. Its task's drawer opens here, with the session picked out and its conversation open; a session bound to no task still goes to its terminal. Also in the pet's right-click menu → Settings", "完成气泡、宠物列表里的一行，或“跳到等待中的 session”快捷键。打开看板上它的任务时，打开这个任务的详情侧栏，并把这个 session 高亮、打开它的对话；没绑定任务的 session 照旧跳终端。宠物右键菜单 → 设置 里也能改"),
      `<select class="bind" data-action="click-target">${[["terminal", T("Its terminal", "它的终端")], ["board", T("Its task on the board", "看板上它的任务")]].map(([k, v]) => `<option value="${k}" ${ui.clickTarget === k ? "selected" : ""}>${v}</option>`).join("")}</select>`) : ""}
    ${typeof messagesSetting === "function" ? messagesSetting(row) : ""}
    ${wtSetting(row)}
    ${row(T("Finishing a task", "结束任务时"), T("When you set a task to done or abandoned here and it still has live sessions", "在看板上把任务改成 done 或 abandoned、它还有 session 在跑时"),
      `<select class="bind" data-action="finish-stop-pref">${[["ask", T("Ask each time", "每次问")], ["stop", T("Stop its sessions", "停掉它的 session")], ["keep", T("Leave them running", "不停")]].map(([k, v]) => `<option value="${k}" ${finishStop() === k ? "selected" : ""}>${v}</option>`).join("")}</select>`)}
    ${row(T("Active first", "活跃的在前"), T("On Projects & duties, projects with a live session come first, most recently active first; in every lane (Focus and a project's page), the task whose session moved last comes first. Off: your own order", "项目与职责里有 session 在跑的项目排最前，最近有动静的在前；每一列里（今天和项目页），session 最近有动静的任务排最上面。不勾：按你自己的顺序"),
      `<input type="checkbox" data-action="active-first" ${ui.activeFirst ? "checked" : ""}>`)}
  </div>`;
}

// ---- Phone access (BoardServer): the board on a phone's browser over the local network, and over
// Tailscale when that is on too. On the Mac: turn it on, pair a phone with a QR code, see and
// remove the paired ones.
const REMOTE_POLL_MS = 3000;
function loadRemote(force) {
  if (REMOTE || ui.remoteLoading || (!force && Date.now() - (ui.remoteAt || 0) < REMOTE_POLL_MS)) return;
  ui.remoteLoading = true;
  const asked = Date.now();
  apiObj("remote")
    .then((st) => {
      const was = JSON.stringify(ui.remoteSt || null);
      ui.remoteSt = st;
      // The code is done with: its phone has paired, or it lapsed or was cancelled. Only a reading
      // taken after the code was made can tell.
      if (ui.remotePair && asked > ui.remotePair.at && !list(st.devices).some((x) => x.id === ui.remotePair.id && !x.paired)) ui.remotePair = null;
      if (JSON.stringify(st) !== was) renderSettings();
    })
    .catch((e) => { ui.remoteSt = { error: String(e.message || e) }; })
    .finally(() => { ui.remoteLoading = false; ui.remoteAt = Date.now(); });
}
function renderPhoneAccess() {
  loadRemote();
  const st = ui.remoteSt || {};
  const row = (title, tip, ctl) => `<div class="set-row"><div><b>${title}</b><div class="meta">${tip}</div></div>${ctl}</div>`;
  const on = Boolean(st.enabled);
  const urls = list(st.urls);
  const devs = list(st.devices);
  const pair = ui.remotePair;
  const tn = st.tailnet || {};
  // The code under the row whose button made it: a code pairs either way, only the link differs.
  const pairPanel = (via) => (pair && (pair.via || "") === via ? `<div class="pair-qr"><img src="${esc(pair.qr)}" alt="">
        <div class="meta">${pair.code ? `<div class="pair-code">${esc(pair.code)}</div>` : ""}
          ${via === "tailnet" ? T(`The phone needs Tailscale on, logged in as ${esc(tn.login || "you")}. `, `手机上要开着 Tailscale，并登录 ${esc(tn.login || "你的账号")}。`) : ""}
          ${T("Scan it with the phone's camera to pair Safari. In the board added to the Home Screen, type the code above instead. A code pairs one phone, once, and lapses in 15 minutes if unused.", "用手机相机扫码，配对的是 Safari；已经添加到主屏幕的看板 App 里，输入上面这个配对码。一个码只能配对一台手机、用一次，15 分钟内不用就失效。")}
          <div class="pair-url"><code>${esc(pair.url)}</code></div>
          <button class="btn small ghost" data-action="remote-pair-close">${T("Hide the code", "收起二维码")}</button></div></div>` : "");
  return `<div class="set-h">${T("Phone access", "手机访问")}</div><div class="set-list">
    ${row(T("Open the board from a phone", "在手机上打开看板"),
      T("Serves this board to a phone or iPad on the same Wi-Fi, once paired. A paired phone can do anything this board can — start sessions, answer permission prompts — and the network carries it unencrypted: turn it on at home, not on a shared network", "让同一个 Wi-Fi 里的手机或 iPad 配对后打开这个看板。配对过的手机能做看板能做的一切——开 session、批准权限请求——而且网络上传的是明文：在家里打开，别在公共网络上开"),
      `<input type="checkbox" data-action="remote-enable" ${on ? "checked" : ""}>`)}
    ${st.error ? `<div class="meta warn">${esc(st.error)}</div>` : ""}
    ${st.notice && !pair ? `<div class="meta warn">${esc(st.notice)}</div>` : ""}
    ${on && st.running ? `<div class="set-row remote-pair"><div><b>${T("Address", "地址")}</b>
        <div class="meta">${urls.map((u) => `<code>${esc(u)}</code>`).join(" · ") || T("no network", "没有网络")}</div></div>
        <button class="btn small primary" data-action="remote-pair">${T("Pair a phone", "配对手机")}</button></div>
      ${pairPanel("")}
      ${row(T("Also over Tailscale", "也通过 Tailscale 访问"),
        TM("For away from home: the board also answers your own devices on this Mac's tailnet — logged in as the same Tailscale user as this Mac, not tagged servers or other people's devices. Tailscale encrypts the way. A phone pairs once more for this address.", "出门在外用：看板也接受这台 Mac 所在 tailnet 上你自己的设备——和这台 Mac 登录同一个 Tailscale 用户的设备，不接受带标签的服务器或别人的设备。Tailscale 一路加密。这个地址要让手机再配对一次。"),
        `<input type="checkbox" data-action="remote-tailnet" ${tn.on ? "checked" : ""}>`)}
      ${tn.on && tn.problem ? `<div class="meta warn">${esc(tn.problem)}</div>` : ""}
      ${tn.on && tn.url ? `<div class="set-row remote-pair"><div><b>${T("Tailscale address", "Tailscale 地址")}</b>
        <div class="meta"><code>${esc(tn.url)}</code>${tn.login ? ` · ${T("for", "仅限")} ${esc(tn.login)}` : ""}</div></div>
        <button class="btn small primary" data-action="remote-pair" data-via="tailnet">${T("Pair over Tailscale", "用 Tailscale 配对")}</button></div>
      ${pairPanel("tailnet")}` : ""}` : ""}
    ${devs.length ? `<div class="set-row devs"><div style="flex:1"><b>${T("Paired phones", "已配对的手机")}</b>
      ${devs.map((x) => `<div class="dev"><span>${esc(x.name)}</span><span class="meta">${x.paired
        ? `${x.lastSeen ? T("last seen", "最近") + " " + ago(x.lastSeen) : ""}${x.lastAddress ? " · " + esc(x.lastAddress) : ""}`
        : T("waiting for its code", "等它配对")}</span>
        <button class="btn small ghost" data-confirm="${T("Remove?", "移除？")}" data-action="remote-revoke" data-id="${esc(x.id)}" title="${T("It can no longer open the board until paired again", "移除后它就打不开看板了，除非重新配对")}">${x.paired ? T("Remove", "移除") : T("Cancel", "作废")}</button></div>`).join("")}
      </div></div>` : ""}
  </div>`;
}
// On the phone: which Mac it is paired with, and a way to unpair.
function renderThisPhone() {
  return `<div class="set-h">${T("This phone", "这台手机")}</div><div class="set-list">
    <div class="set-row"><div><b>${T("Paired with", "已配对")} ${esc(location.host)}</b>
      <div class="meta">${TM("Skip permissions and where sessions open are the Mac's settings: changing them here changes them there too.", "跳过权限确认、session 开在哪，跟 Mac 上的设置是同一份：在这里改，Mac 上也跟着改。")}</div></div>
      <button class="btn small ghost" data-confirm="${T("Unpair?", "取消配对？")}" data-action="remote-forget">${T("Unpair", "取消配对")}</button></div>
  </div>`;
}

// ---- onboarding: an empty board points to /hq-onboard, which turns existing sessions into cards
function renderOnboarding() {
  return `<div class="card onboard">
    <h4>${T("Start from the sessions you already have", "从已有的 session 开始")}</h4>
    <ol>
      <li>${T(`In any Claude Code session, run <code>/hq-onboard</code>. Claude reads your recent sessions, drafts the tasks and the lines of work they belong to — duties and projects, which aren't the same as folders — shows you everything and creates nothing until you confirm. Live sessions get bound to their tasks.`, `在任意 Claude Code session 里运行 <code>/hq-onboard</code>。Claude 会读你最近的 session，起草任务，并把任务归到职责和项目下（按在做什么归，不按目录），全部列给你看，你确认之前不会创建任何东西。正在运行的 session 会绑定到对应的任务。`)}
        <div class="row" style="margin-top:4px"><button class="btn small primary" data-action="copy-onboard">${T("Copy /hq-onboard", "复制 /hq-onboard")}</button></div></li>
      <li>${T(`Adjust anything here afterwards — or start fresh with <b>＋ New project</b> / <b>＋ New duty</b>.`, `之后在这里随便改——或者直接用 <b>＋ 新项目</b> / <b>＋ 新职责</b> 从头开始。`)}</li>
    </ol>
  </div>`;
}


// ------------------------------------------------------------------ peek window
// A session's recent conversation in a large overlay: select and copy freely,
// click links and file paths. Click outside or press Esc to close.
async function act2(op, args) {
  try {
    const r = await api(op, args);
    if (r && r.revealed) toast(T("Shown in Finder (not opened: it could run code)", "已在访达中显示（没有直接打开：它可能会运行代码）"));
  } catch (e) { toast(String(e.message || e), true); }
}
async function copyText(text, msg) {
  try { await api("copy", { text }); toast(msg); } catch (e) { toast(String(e.message || e), true); }
}

// Two places show a conversation: Peek (ui.modal, for a session with no task, or opened over a
// context window) and the open task's window (ui.conv). Both are the same kind of object, drawn by
// the same code into their own box; what is over the task's window keeps it from refreshing.
const convTop = () => (ui.modal ? (ui.modal.type === "peek" ? ui.modal : null) : ui.conv);
const convOf = (el) => (el.closest("#drawer") ? ui.conv : ui.modal);
const convOpen = (m) => Boolean(m) && (m === ui.modal || m === ui.conv);
const convBox = (m) => (m && m === ui.conv ? $("#tw-conv") : $("#modal"));
const convsOf = (key) => [ui.modal && ui.modal.type === "peek" ? ui.modal : null, ui.conv].filter((m) => m && peekKey(m) === key);
function peekModel(sid, opt = {}) {
  const s = sid && ui.sessions.find((x) => x.sessionId === sid || x.sessionId.startsWith(sid));
  return { type: "peek", sid: s ? s.sessionId : sid, title: (s && (s.title || s.project)) || opt.title || sid.slice(0, 8),
    project: s ? s.project : "", cwd: s ? s.cwd : "", live: Boolean(s), msgs: null, sig: "", back: null,
    items: null, turn: null, todos: null, details: {}, openTools: new Set(), openGroups: new Set(),
    fullTools: new Set(), todoOpen: false,
    // Just started from the board: not live yet, but not ended either — it is coming up.
    starting: Boolean(opt.starting) && !s, startedAt: Date.now() };
}
async function openPeek(sid, back, opt = {}) {
  // A task's session opens in the task's window, beside its questions and todos.
  if (!back && !opt.secretary && sid) {
    const s = ui.sessions.find((x) => x.sessionId === sid || x.sessionId.startsWith(sid));
    const id = (s && s.task) || opt.task || (ui.drawer && historyRow(ui.drawer, sid) ? ui.drawer : "");
    if (id && id !== secId() && taskById(id)) return openTaskAt(id, s ? s.sessionId : sid, opt);
  }
  if (opt.secretary) {
    ui.modal = { type: "peek", secretary: true, sec: opt.secretary, sid, title: T("Secretary", "秘书"), project: "", cwd: "",
                 live: false, msgs: null, sig: "", back: back || null, items: null, turn: null, todos: null, details: {},
                 openTools: new Set(), openGroups: new Set(), fullTools: new Set(), todoOpen: false, starting: false,
                 startedAt: Date.now() };
    drawPeek(true);
    return refreshPeek(true);
  }
  ui.modal = Object.assign(peekModel(sid, opt), { back: back || null });
  markPeekSeen(ui.modal.sid);
  drawPeek(true);
  await refreshPeek(true);
}
function closePeek() {
  if (ui.hlSession && ui.modal && ui.modal.sid === ui.hlSession) hlFade();
  const was = ui.modal;
  ui.modal = null;
  $("#modal").hidden = true;
  $("#modal").innerHTML = "";
  // What was picked or written in a question's dialog shows in the bars on the page.
  if (was && was.type === "prompt") render();
}
async function refreshPeek(first, m = convTop()) {
  if (!m) return;
  // Reading it marks its session read on the pet — but a task's window left open behind Settings or
  // another app polls on without anyone looking (see markDrawerSeen).
  const looked = m !== ui.conv || convInView() || Boolean(first && (m.picked || ui.drawer !== ui.drawerSeen));
  let msgs, act = { items: null, turn: null, todos: null, queued: null };
  let secChanged = false;
  if (m.secretary) {
    // Its state first: the session's id is handed out with the first message, and whether it is
    // replying decides the send box.
    try { m.sec = ui.secretary = await apiObj("secretary"); } catch (e) { return toast(String(e.message || e), true); }
    if (!convOpen(m)) return;
    if (m.sec.sessionId && m.sec.sessionId !== m.sid) m.sid = m.sec.sessionId;
    // Its card's state and its open asks too: answering one here (or in Needs you) redraws it.
    const card = taskById(secId());
    const secSig = JSON.stringify([m.sid, m.sec.running, m.sec.waking, m.sec.last, m.sec.state, m.sec.reports, m.sec.schedule, m.sec.files,
      m.sec.runStart, ui.skin, ui.secGlance && ui.secGlance.lastAt, secIdleWord(ui.secGlance && ui.secGlance.lastAt), card ? (card.asks || []).map((a) => [a.id, a.state, isLater(a), a.note]) : null]);
    secChanged = secSig !== m.secSig;
    m.secSig = secSig;
  }
  try {
    msgs = m.secretary && !m.sid ? [] : await apiJSON("peek", { session: m.sid, opened: Boolean(first) && looked, seen: looked });
  } catch (e) { return toast(String(e.message || e), true); }
  if (!convOpen(m)) return;
  // A session that has come up (or ended) since the window opened: send box on or off.
  const s = ui.sessions.find((x) => x.sessionId === m.sid);
  let changed = secChanged;
  if (!m.secretary && Boolean(s) !== m.live) {
    m.live = Boolean(s); changed = true;
    if (s) { m.title = s.title || s.project || m.title; m.project = s.project; m.cwd = s.cwd; m.starting = false; }
  }
  if (m.starting && Date.now() - m.startedAt > 120000) { m.starting = false; changed = true; }
  if (msgs && !Array.isArray(msgs)) {          // --meta form: also says who the session is
    if (!m.live) { if (!m.secretary) m.title = msgs.title || m.title; m.cwd = msgs.cwd || m.cwd;
                   m.project = m.project || (msgs.cwd || "").split("/").pop(); }
    m.found = msgs.found;
    act = { items: msgs.items || null, turn: msgs.turn || null, todos: msgs.todos || null, queued: msgs.queued || null };
    msgs = msgs.messages || [];
  }
  // The session's state counts too: stopping on a permission prompt changes no transcript line,
  // but the status line and the waiting row must say so.
  // Two parts: the conversation (messages, tool rows: what a rebuild redraws) and the live lines
  // above it (status, todos). While Claude works, its token count changes on every poll; that
  // alone only redraws those lines, so the list you are reading or scrolling is left alone.
  // So does the prompt it is held on (Peek's bar under the list: approveBar), and whether that
  // question's options have arrived.
  const bodySig = JSON.stringify([msgs, act.items, s ? liveState(s) : null, s ? peekPromptSig(s) : null]);
  // (The secretary's window shows neither tokens nor todos: only the turn ending counts there.)
  const sig = bodySig + "\u0001" + JSON.stringify(m.secretary ? [act.turn && act.turn.done] : [act.turn, act.todos, act.queued, s ? s.waitingOn || "" : null, s ? s.phase || "" : null]);
  if (sig === m.sig && !changed) return;
  // Never rebuild under a selection the user is making or about to copy.
  // (Nor, in a task's window, under a button being pressed: its questions are redrawn too.)
  if (!first && (peekSelecting() || (m === ui.conv && ui.pointerDown && Date.now() - (ui.pressAt || 0) < PRESS_HOLD_MS))) return;
  const next = { msgs, sig, bodySig, act };
  if (!first && !changed && bodySig === m.bodySig) {   // only the lines above the list
    applyPeek(m, next);
    if (drawPeekLive(m)) return;
  }
  // A rebuild sets the list's scroll position, which stops a trackpad's glide dead: one that
  // comes while you scroll waits until you have stopped for a moment. The new data waits with
  // it, so what is on screen (Copy buttons, the status line) still matches the old list.
  if (!first && !changed && peekScrolling()) { m.next = next; return holdPeek(m); }
  applyPeek(m, next);
  drawPeek(first, m);
}
function peekPromptSig(s) {
  const p = (ui.dots || {})[s.sessionId];
  if (!p || p.state !== "waiting") return null;
  const qs = p.promptAsk && ui.promptPreview ? ui.promptPreview.get(p.promptAsk) : null;
  return [p.asks || "", p.askId || "", p.promptAsk || "", p.askKind || "", Array.isArray(qs)];
}
function applyPeek(m, next) {
  m.next = null;
  m.msgs = next.msgs;
  m.sig = next.sig;
  m.bodySig = next.bodySig;
  Object.assign(m, next.act);
  // An opened row whose call has since finished (or failed) shows its new output.
  for (const id of m.openTools) {
    const t = (m.items || []).find((x) => x.id === id);
    if (t && m.details[id] && m.details[id]._st !== t.status) loadToolDetail(m, id);
  }
}
const PEEK_SCROLL_QUIET_MS = 1000;
const peekScrolling = () => Date.now() - (ui.peekScrollAt || 0) < PEEK_SCROLL_QUIET_MS
  || ui.peekScrollbar;   // its scrollbar is being dragged
// Not while you select text in it either: the rebuild would drop the selection before you copy.
const peekSelecting = () => { const sel = window.getSelection(); return sel && !sel.isCollapsed && ["#modal", "#tw-conv", "#tw-foot"].some((q) => $(q) && $(q).contains(sel.anchorNode)); };
function holdPeek(m) {
  if (m.held) return;
  m.held = setTimeout(function again() {
    if (!convOpen(m)) return;
    if (peekScrolling() || peekSelecting()) { m.held = setTimeout(again, 250); return; }
    m.held = null;
    if (m.next) applyPeek(m, m.next);
    drawPeek(false, m);
  }, 250);
}
// A redraw the board starts on its own (not one you clicked for): waits out a scroll.
function redrawPeek(m) {
  if (peekScrolling()) holdPeek(m); else drawPeek(false, m);
}
// Just the status line and Claude's todos, in place (the reply box is not touched, so this is safe
// mid-composition too). False when the window has not drawn them yet: then the caller rebuilds.
function drawPeekLive(m) { return m === ui.conv ? keepConvScroll(() => drawPeekLive0(m)) : drawPeekLive0(m); }
function drawPeekLive0(m) {
  const box = convBox(m), live = box && box.querySelector(".plive");
  if (!live || m.secretary) return false;
  const s = ui.sessions.find((x) => x.sessionId === m.sid) || {};
  live.innerHTML = peekStatus(m, s, peekRun(m, s)) + peekTodos(m);
  if (m === ui.conv) phoneStatusSync();
  // The queue box, only when it changed: rewriting it resets its own scroll. It sits under the
  // list, so the list's height changes with it — a reader at the bottom stays there.
  const q = box.querySelector(".pqueue-slot"), qh = peekQueue(m, s);
  if (q && q.dataset.h !== slotSig(qh)) {
    const body = box.querySelector(".peek-body");
    const atBottom = body && body.scrollHeight - body.scrollTop - body.clientHeight < 12;
    q.innerHTML = qh; q.dataset.h = slotSig(qh);
    if (atBottom) body.scrollTop = body.scrollHeight;
  }
  box.querySelectorAll("[data-ago]").forEach((el) => { el.textContent = ago(el.dataset.ago); });
  return true;
}
document.addEventListener("wheel", (ev) => {
  if (convTop() && ev.target.closest && ev.target.closest(".peek-body")) ui.peekScrollAt = Date.now();
}, { capture: true, passive: true });
// Scrolling from the keyboard glides too (not while typing in the reply box).
const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "]);
document.addEventListener("keydown", (ev) => {
  if (!convTop() || !SCROLL_KEYS.has(ev.key)) return;
  const t = ev.target;
  if (t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.isContentEditable)) return;
  ui.peekScrollAt = Date.now();
}, true);
// The scrollbar: a left press on the list's own box at its right edge (macOS draws an overlay
// scrollbar over the content, so clientWidth alone does not find it). Only that, so a click or a
// right-click (whose menu can swallow the mouseup) in the conversation never holds Peek.
document.addEventListener("mousedown", (ev) => {
  const b = ev.target;
  ui.peekScrollbar = ev.button === 0 && b.classList && b.classList.contains("peek-body") && ev.offsetX >= b.clientWidth - 16;
}, true);
document.addEventListener("mouseup", () => { ui.peekScrollbar = false; }, true);
// The reply box under a conversation. In a task's window its button also sends the answers above it
// (opt.button), and says so (opt.hint).
function peekFoot(m, opt = {}) {
  const s = ui.sessions.find((x) => x.sessionId === m.sid) || {}, key = m.sid;
  const canSend = m.live && canMessage(s);
  const prompt = canSend && onPrompt(s);
  const pd = (ui.dots || {})[s.sessionId];
  // Answered here, until the hook lets go of it: no bar, and nothing to answer in the terminal.
  const pbar = m.live ? approveBar(s) : "";
  const sent = !pbar && pd && pd.promptAsk && ui.qaSent && ui.qaSent.has(pd.promptAsk);
  const onPromptText = pbar ? T("Answer the prompt above first, then message it", "先处理上面的提问，再给它发消息")
    : sent ? T("Answered — it carries on in a moment", "已回答——它马上接着干") : ON_PROMPT();
  // Ended, but one of its task's: what you write resumes it and goes along.
  const back = !m.live && !m.starting && opt.button ? resumeFor(key, m.task) : null;
  const backHint = back ? T(`Ended. Sending resumes it in ${PLACES[back.place]}, in the background — you stay here.`, `session 已结束。发送后会在 ${PLACES[back.place]} 后台恢复，你留在这里。`) : "";
  const noSend = m.starting ? T("Starting the session — you can type here as soon as it is up", "session 正在启动——起来后就可以在这里输入") : !m.live ? T("This session has ended — history only", "这个 session 已结束——只能看历史") : T("Not supported in this terminal", "这个终端不支持");
  const why = canSend || back ? "" : m.starting ? T("Starting the session…", "session 正在启动…") : !m.live ? T("This session has ended.", "这个 session 已结束。") : T("Messaging isn't supported for this session's terminal yet — use Jump.", "还不支持给这个 session 的终端发消息——用 Jump。");
  const boxed = Boolean(opt.button) && isPhone();   // the photo button sits in the box, which has the line to itself
  return `<div class="send pfoot ${canSend || opt.button ? "" : "disabled"}" title="${why}">
      ${boxed ? `<div class="tp-box">` : ""}<textarea class="grow" rows="1" data-key="msg:${esc(key)}" data-session="${esc(key)}" ${canSend || back ? "" : "disabled"}
        placeholder="${back ? opt.hint || T("Write to it — it comes back and gets this", "写给它——会自动恢复并收到这条") : prompt ? onPromptText : canSend ? opt.hint || (boxed ? T("Reply…", "回复…") : "") || T("Reply to this session — paste or drop images too", "回复这个 session——也可以粘贴或拖入图片") : noSend}">${esc(draft("msg:" + key))}</textarea>
      ${opt.button ? photoButton(key) + (boxed ? "</div>" : "") + opt.button : sendButton(key, canSend && !prompt)}
    </div>${prompt ? `<div class="onprompt">${onPromptText}</div>` : ""}${back ? `<div class="onprompt back">${backHint}</div>` : ""}${canSend || back ? attachStrip(key) : ""}`;
}
function drawPeek(toBottom, m = convTop()) {
  if (ui.composing) { ui.peekPending = ui.peekPending || { toBottom: false }; ui.peekPending.toBottom ||= Boolean(toBottom); return; }
  const box = convBox(m);
  if (!m || !box) return;
  if (m.held) { clearTimeout(m.held); m.held = null; }   // this draw is the one it was holding
  if (m.next) applyPeek(m, m.next);                       // so it shows what it was holding too
  if (m.secretary) return drawSecretary(toBottom);       // its own window: a chat
  const inTask = m === ui.conv;                           // the task's window: no head, its own foot
  // The reply box is rebuilt with the rest; keep the cursor in it.
  const active = document.activeElement;
  // (By its key: the secretary's window also has its asks' note boxes.)
  const typing = active && box.contains(active) && active.tagName === "TEXTAREA" ? [active.selectionStart, active.selectionEnd, active.dataset.key] : null;
  const taScrolls = textScrolls(box);
  const scroll = peekScrollGrab(box, m);
  // The question box under the list scrolls on its own (several questions on a phone): a pick
  // redraws it, and it stays where you were.
  const pp0 = box.querySelector(".pprompt"), ppScroll = pp0 ? pp0.scrollTop : 0;
  const s = ui.sessions.find((x) => x.sessionId === m.sid) || {};
  const key = m.sid;
  // The prompt it is held on, answered here when the pet holds it (approveBar): then the box
  // under it says so instead of sending you to the terminal.
  const pbar = m.live ? approveBar(s) : "";
  const msgs = m.msgs;
  // Messages, with each run of tool calls between them as one block (see peekBlocks).
  const blocks = msgs === null ? null : peekBlocks(m.items || msgs.map((x) => ({ kind: "msg", ...x })));
  m.keys = blocks ? blocks.map((b) => (b.kind === "group" ? `g|${b.tools[0].id}` : b.kind === "event" ? `e|${b.event}|${b.ts}` : `${b.role}|${b.ts}|${b.text}`)) : null;
  const run = peekRun(m, s);
  const queue = peekQueue(m, s);
  outboxPrune(key, m);
  let mi = 0;
  const list = msgs === null ? `<div class="empty">${T("Loading…", "加载中…")}</div>`
    : !blocks.length ? `<div class="empty">${m.found === false ? T("No transcript found for this session on this machine.", "这台机器上找不到这个 session 的对话记录。") : T("No messages yet.", "还没有消息。")}</div>`
    : blocks.map((x) => x.kind === "group" ? `<div class="pmsg ptools">${toolGroup(x, m, run)}</div>` : x.kind === "event" ? peekEvent(x) : `<div class="pmsg ${x.role}${x.command ? " cmd" : ""}">
        <div class="pwho">${x.role === "user" ? T("You", "你") : "Claude"} · <span data-ago="${esc(x.ts)}">${ago(x.ts)}</span>
          <button class="btn small ghost" data-action="copy-msg" data-i="${mi++}" title="${T("Copy this message", "复制这条消息")}">${T("Copy", "复制")}</button></div>
        ${x.command ? `<div class="pcmd">${esc(x.text)}</div>` : peekWords(x)}
      </div>`).join("");
  const chip = m.live ? "" : m.starting ? ` <span class="chip">${T("starting…", "启动中…")}</span>` : ` <span class="chip">${T("ended", "已结束")}</span>`;
  // A phone has no Esc, and full screen no outside: ✕ closes it there.
  const sub = `${esc(m.project || "")} · ${REMOTE
    ? T(`last ${msgs ? msgs.length : "…"} messages`, `最近 ${msgs ? msgs.length : "…"} 条消息`)
    : T(`last ${msgs ? msgs.length : "…"} messages · click outside or Esc to close`, `最近 ${msgs ? msgs.length : "…"} 条消息 · 点外面或按 Esc 关闭`)}`;
  const lines = `<div class="plive">${peekStatus(m, s, run)}${peekTodos(m)}</div>
    <div class="peek-body">${list}</div>
    <div class="pqueue-slot" data-h="${esc(slotSig(queue))}">${queue}</div>
    ${outboxHtml(key)}
    ${pbar ? `<div class="pprompt">${pbar}</div>` : ""}`;
  box.innerHTML = inTask ? lines : `<div class="panel" role="dialog" aria-label="${T("Conversation", "对话")}">
    <div class="phead">
      ${m.back ? `<button class="btn small ghost" data-action="modal-back" title="${T("Back", "返回")}">←</button>` : ""}
      <div><div class="stitle ptitle"><span class="pt">${esc(m.title)}</span>${chip}</div><div class="meta">${sub}</div></div>
      <span style="flex:1"></span>
      ${m.sid ? `<button class="btn small" data-action="rd-files" data-session="${esc(m.sid)}" data-title="${esc(m.title)}" title="${T("What this session made, and its folders", "这个 session 写过的文件和它的目录")}">${T("Files", "文件")}</button>` : ""}
      <button class="btn small" data-action="copy-all">${T("Copy all", "全部复制")}</button>
      ${m.live ? `<button class="btn small" data-action="jump" data-session="${esc(m.sid)}">Jump</button>` : ""}
      <button class="btn small ghost" data-action="close-modal" title="${T("Close (Esc)", "关闭 (Esc)")}">✕</button>
    </div>
    ${lines}
    ${peekFoot(m)}
  </div>`;
  if (inTask) { phoneStatusSync(); drawTaskFoot(); } else
  box.hidden = false;
  fitAllGrow(box);
  if (typing) {
    const ta = [...box.querySelectorAll("textarea")].find((x) => x.dataset.key === typing[2]);
    if (ta) { ta.focus(); ta.setSelectionRange(typing[0], typing[1]); }
  }
  restoreTextScrolls(box, taScrolls);
  const pp = box.querySelector(".pprompt");
  if (pp && ppScroll) pp.scrollTop = ppScroll;
  slashPlace();
  peekScrollPut(box, m, scroll, toBottom);
}
// Where the reader is in the conversation, to put the rebuilt one back there: at the bottom
// (newest) it follows new messages. Peek keeps the last 30 messages, so when one arrives the
// oldest drops off and everything moves up: remember the first message in view (by m.keys, one
// per .pmsg) and where it sat.
function peekScrollGrab(box, m) {
  const body = box.querySelector(".peek-body");
  const atBottom = !body || body.scrollHeight - body.scrollTop - body.clientHeight < 12;
  const prevTop = body ? body.scrollTop : 0;    // the rebuilt list starts at the top otherwise
  let anchor = null;
  if (body && !atBottom && m.keys) {
    const top = body.getBoundingClientRect().top;
    const els = [...body.querySelectorAll(".pmsg")];
    const i = els.findIndex((el) => el.getBoundingClientRect().bottom > top);
    if (i >= 0 && m.keys[i]) anchor = { key: m.keys[i], off: els[i].getBoundingClientRect().top - top };
  }
  return { atBottom, prevTop, anchor };
}
function peekScrollPut(box, m, sc, toBottom) {
  const nb = box.querySelector(".peek-body");
  if (!nb) return;
  if (toBottom || sc.atBottom) { nb.scrollTop = nb.scrollHeight; return; }
  nb.scrollTop = sc.prevTop;
  const j = sc.anchor && m.keys ? m.keys.indexOf(sc.anchor.key) : -1;
  if (j >= 0) {
    const el = nb.querySelectorAll(".pmsg")[j];
    nb.scrollTop += el.getBoundingClientRect().top - nb.getBoundingClientRect().top - sc.anchor.off;
  }
}

// ------------------------------------------------------------------ secretary
// A standing chat with the secretary (SecretaryController): an agent that knows the board, in a
// fixed background session in the HQ root — one run of its job per message. Its window reads like
// a chat with a person, not like Peek: its tool calls and in-between messages are hidden, each turn
// shows only its last reply, its proposals (asks on its own card) are answered right where it
// raised them, and it wears the pet's face. A yes wakes it to carry them out.
const SEC = "secretary";   // the reply box's key, and its send button's session
const peekKey = (m) => (m.secretary ? SEC : m.sid);

// Where the face sits in each state's picture (384 px square): centre x, centre y, diameter.
// A skin without an entry borrows the cat's boxes; a state without one, its idle box.
const FACE = {
  cat:        { idle: [192, 136, 240], reading: [188, 128, 236], working: [176, 132, 236], sleeping: [172, 148, 236] },
  cultivator: { idle: [192, 140, 224], reading: [172, 116, 216], working: [170, 136, 212], sleeping: [180, 136, 212] },
};
// The pet's face, cut from the current skin's picture for that state, `size` px across.
function face(state, size, cls = "") {
  const skin = ui.skin || "cat";
  const boxes = FACE[skin] || FACE.cat;
  const st = boxes[state] ? state : "idle";
  const [cx, cy, d] = boxes[st];
  const k = size / d;
  return `<span class="av ${cls}" aria-hidden="true" style="width:${size}px;height:${size}px;background-image:url('../skins/${encodeURIComponent(skin)}/assets/${st}.png');background-size:${(384 * k).toFixed(1)}px;background-position:${(size / 2 - cx * k).toFixed(1)}px ${(size / 2 - cy * k).toFixed(1)}px"></span>`;
}
// Quiet for an hour: it shows asleep (a message wakes it).
const secAsleep = (iso) => Boolean(iso) && secsSince(iso) > 3600;
// What the idle status line says about the time, so an open window redraws when that changes.
const secIdleWord = (iso) => (iso ? (secAsleep(iso) ? "asleep:" : "") + ago(iso) : "");

async function openSecretary() {
  let st;
  try { st = ui.secretary = await apiObj("secretary"); } catch (e) { return toast(String(e.message || e), true); }
  if (!st.ready || !st.job) { ui.modal = { type: "secretary-setup" }; return drawSecretarySetup(); }
  return openPeek(st.sessionId || "", null, { secretary: st });
}
function drawSecretarySetup(busy) {
  const st = ui.secretary || {};
  const file = (p, ok) => `<li><code>${esc(p)}</code>${ok ? ` <span class="meta">${T("(there — kept)", "（已有——保留）")}</span>` : ""}</li>`;
  const files = st.files || {};
  const box = $("#modal");
  box.innerHTML = `<div class="panel sec-setup" role="dialog" aria-label="${T("Secretary", "秘书")}">
    <div class="phead">${face("idle", 36)}<div><div class="stitle">${T("Secretary", "秘书")}</div><div class="meta">${T("not set up on this board yet", "这个看板还没设置秘书")}</div></div>
      <span style="flex:1"></span><button class="btn small ghost" data-action="close-modal" title="${T("Close (Esc)", "关闭 (Esc)")}">✕</button></div>
    <div class="sec-body">
      <p>${T("The secretary is a Claude session that knows this board. Ask it where things stand and what is waiting on you; it answers from the cards and sessions, and proposes changes (a new task, a note, a todo, closing a task) as questions in <b>Needs you</b>. It changes nothing until you say yes, and it doesn't do the work itself.",
             "秘书是一个了解这个看板的 Claude session。问它各个任务怎么样了、什么在等你；它从任务卡和 session 里找答案，要改看板（建任务、记一笔、加待办、关任务）就作为问题放进 <b>等你</b>，你说同意它才动手。它自己不干活。")}</p>
      <p>${T("Setting it up creates:", "设置会创建：")}</p>
      <ul>
        ${file(st.agent || ".claude/agents/secretary.md", st.agentExists)}
        ${Object.keys(files).map((f) => file(`${st.memory || "secretary"}/${f}`, files[f])).join("")}
        <li>${st.task ? T(`its card, ${esc(st.task)} (there — kept)`, `它自己的任务卡 ${esc(st.task)}（已有——保留）`) : T("its own task card, “Secretary” (its notebook; its asks are its proposals)", "它自己的任务卡“秘书”（它的笔记本；它的提问就是它的建议）")}</li>
        <li>${T("a job “Secretary” among the scheduled jobs, with no schedule: it runs when you message it", "「帮手」页定时任务里的一个任务“秘书”，不定时：你发消息它才运行")}</li>
      </ul>
      <p class="meta">${T("The memory files (who you are, your colleagues, your recurring processes) are yours to edit; the secretary proposes changes to them as a diff.", "记忆文件（你是谁、同事、常做的流程）你可以直接改；秘书要改它们会先给你看 diff。")}</p>
      <div class="row"><span style="flex:1"></span><button class="btn primary" data-action="secretary-setup" ${busy ? "disabled" : ""}>${busy ? T("Setting up…", "设置中…") : T("Set up", "设置")}</button></div>
    </div>
  </div>`;
  box.hidden = false;
}
async function setupSecretary() {
  drawSecretarySetup(true);
  try { ui.secretary = await apiObj("secretary-setup", { lang: LANG }); }
  catch (e) { toast(String(e.message || e), true); return drawSecretarySetup(); }
  toast(T("Secretary set up", "秘书设置好了"));
  refresh();
  return openPeek(ui.secretary.sessionId || "", null, { secretary: ui.secretary });
}

// Messages the board or its schedule sent on your behalf: a line in the middle, not your bubble.
const SEC_NOTES = [
  [/^(Scheduled run:|定时运行：)/, "report", () => T("Scheduled: the weekly report", "定时：写周报")],
  [/^(Write the report that is due now|现在写今天该写的报告|Write this week's report now|现在写本周的周报)/, "report", () => T("You asked for the report now", "你让它现在写一份报告")],
  [/^(I answered your proposals on the board|我在看板上回应了你的建议)/, "wake", () => T("You answered its proposals", "你回应了它的建议")],
];
const secNote = (text) => { const n = SEC_NOTES.find(([re]) => re.test(String(text || "").trim())); return n ? { kind: n[1], text: n[2]() } : null; };
// What it is doing, from the call it is in: a word for the typing bubble and the face to wear.
function secDoing(t) {
  const r = (mood, en, zh) => ({ mood, text: T(en, zh) });
  if (!t) return r("working", "Writing…", "在写回复…");
  const name = t.title || "", label = t.label || "";
  const sub = name === "Bash" ? (label.match(/(?:^|[\s/])hq\s+(\S+)/) || [])[1] || "" : "";
  if (sub === "report") return /\bkeep\b/.test(label) ? r("working", "Filing the report…", "在存报告…") : r("reading", "Gathering what happened…", "在收集进展…");
  if (["status", "board", "asks", "project"].includes(sub)) return r("reading", "Looking over the board…", "在看看板…");
  if (["peek", "history"].includes(sub)) return r("reading", "Checking what the sessions said…", "在看 session 说了什么…");
  if (sub === "show") return r("reading", "Reading a task card…", "在翻任务卡…");
  if (sub) return r("working", "Updating the board…", "在改看板…");
  if (["Write", "Edit", "MultiEdit"].includes(name)) return /daily|weekly/.test(label) ? r("working", "Writing the report…", "在写报告…") : r("working", "Writing it down…", "在记下来…");
  if (name === "Read") return /TASK\.md/.test(label) ? r("reading", "Reading a task card…", "在翻任务卡…") : r("reading", "Reading up…", "在翻资料…");
  if (name === "Grep" || name === "Glob") return r("reading", "Looking something up…", "在查东西…");
  return r("working", "Working on it…", "在忙…");
}
// Its reply without HQ's bookkeeping blocks (card updates, recorded answers), and the proposals
// its hq-asks block raised, one line each.
function secSplit(text) {
  const asks = [];
  const keep = String(text || "").split(/^```/m).map((p, i) => {
    if (i % 2 === 0) return p;
    const nl = p.indexOf("\n");
    const lang = nl >= 0 ? p.slice(0, nl).trim() : "";
    if (!lang.startsWith("hq-")) return "```" + p + "```";
    if (lang === "hq-asks") asks.push(...p.slice(nl + 1).split("\n").map((l) => l.replace(/^\s*(?:[-*]|\d+[.)]|[a-z][.)])\s*/, "").trim()).filter(Boolean));
    return "";
  });
  return { text: keep.join("").replace(/\n{3,}/g, "\n\n").trim(), asks };
}
// The ask's text as hq records it: without a trailing [grant: …] / [授权：…] (sessions from before
// standing grants were retired could still end an ask with one; hq drops it).
const askKey = (s) => String(s || "").replace(/\s*\[(?:grant|授权)[:：][^\[\]]*\]\s*$/i, "").replace(/\s+/g, " ").trim();
const RES_WORD = (s) => (RESOLUTIONS.concat(MORE_RESOLUTIONS).find((r) => r[0] === s) || [])[1] || { later: T("Ask later", "以后再问") }[s] || s;
// One of its proposals: open, a card to answer (the same answers as in Needs you); answered, one line.
function secPropose(a) {
  if (a.state === "open" && !isLater(a)) {
    return `<div class="propose"><div class="ph2">${T("Proposal", "建议")} · ${esc(a.id)}</div><div class="ptext">${esc(a.text)}</div>
      <textarea class="note grow" rows="1" data-key="note:${esc(a.id)}" placeholder="${T("note (optional) — it is your answer", "说明（可选）——写了就按说明办")}">${esc(draft("note:" + a.id))}</textarea>
      <div class="acts">${RESOLUTIONS.map(([r, label, tip]) =>
        `<button class="pb ${r === "do" ? "yes" : ""}" title="${esc(tip)}" data-action="resolve" data-id="${esc(a.id)}" data-res="${r}" ${ui.resolving.has(a.id) ? "disabled" : ""}>${label}</button>`).join("")}</div></div>`;
  }
  const said = a.state === "open" ? T("Later", "稍后再答") : RES_WORD(a.state);
  return `<div class="propose done"><div class="ptext">${esc(a.text)}</div>
    <div class="answered">${T("You:", "你：")} <b>${esc(said)}</b>${a.note ? ` · ${esc(a.note)}` : ""}</div></div>`;
}
// Clock time for the line between turns: today's as 14:05, older ones with their date.
function secWhen(iso) {
  const d = new Date(iso), now = new Date();
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (d.toDateString() === now.toDateString()) return hm;
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${hm}`;
}
function secFeedTip() {
  return T("Zulip direct messages, and Jira issues you are assignee, reporter or watcher of: one quick note per conversation or issue. Each waits under Quick notes with the model's guess: Take files it, Drop deletes it; what looks like nothing for you is folded away.",
    "Zulip 里发给你的私信，以及你是经办人、报告人或关注者的 Jira 单子：每个会话或单子记一条。每条都留在记下的里，带着模型的猜测：点采纳才放进去，不要就删掉；看着不用管的折叠起来。");
}
function secCloseTip() {
  return T("A todo about merging or reviewing a PR is ticked once the PR merged (dropped if it was closed unmerged); one about closing, fixing or following up a Jira issue once the issue is done; one about waiting for a Jenkins build once it passed. A todo with a step after that (\"merge #12, then reinstall\") is left alone, and so is one you reopen. Each tick is a line in the task's log.",
    "待办写的是合并或 review 某个 PR 的，PR 合并后勾掉（没合并就关了的标成不做）；写的是关闭、修复、跟进某个 Jira 单子的，单子完成后勾掉；写的是等某个 Jenkins 构建的，构建成功后勾掉。后面还跟着别的步骤的（“合并 #12，然后重装”）不动，你重新打开的也不动。每次勾选都在任务的 Log 里记一行。");
}
// The scan (`hq feed all`, a job of its own): Zulip mentions and DMs, and Jira issue updates, go to
// the quick notes and are sorted there. Its switch, "scan now" and how the last scan went, as rows of
// class `cls` for the ⋯ menu (the side column draws its own, in secSide).
function secFeedItems(st, cls) {
  const f = st.feed || {};
  const hourly = f.kind === "cron" && f.cron === "0 9-19 * * 1-5";
  const when = hourly ? T("weekdays, hourly 9–19", "工作日 9–19 点每小时") : T("as set in Scheduled", "按定时任务的设置");
  const last = f.last;
  const tip = secFeedTip();
  return `<button class="${cls}" data-action="secretary-feed" data-on="${f.enabled ? "" : "1"}" title="${esc(tip)}"><span class="lbl">${T("Scan into quick notes", "扫进记一笔")}</span><span class="meta">${when}</span><span class="switch ${f.enabled ? "on" : ""}"><span></span></span></button>
    <button class="${cls}" data-action="secretary-feed-now" ${f.running ? "disabled" : ""}><span class="lbl">${f.running ? T("Scanning…", "扫描中…") : T("Scan now", "现在扫一次")}</span>${last ? `<span class="meta one ${last.failed ? "bad" : ""}" title="${esc(last.summary || "")}">${T("last", "上次")} ${ago(last.at)}${last.summary ? ` · ${esc(last.summary)}` : ""}</span>` : ""}</button>`;
}
// Closing finished todos (`hq autoclose`, a job of its own, every 5 minutes): a todo about merging a
// PR, closing a Jira issue or waiting for a Jenkins build is ticked once that is done. Rows as above.
function secCloseItems(st, cls) {
  const f = st.autoclose || {};
  const mins = f.job ? f.everyMinutes : 5;     // not made yet: it will run every 5 minutes
  const every = !f.job || f.kind === "every" ? T(`every ${mins} min`, `每 ${mins} 分钟`) : T("as set in Scheduled", "按定时任务的设置");
  const last = f.last;
  const tip = secCloseTip();
  return `<button class="${cls}" data-action="secretary-autoclose" data-on="${f.enabled ? "" : "1"}" title="${esc(tip)}"><span class="lbl">${T("Tick finished todos", "自动勾选完成的待办")}</span><span class="meta">${every}</span><span class="switch ${f.enabled ? "on" : ""}"><span></span></span></button>
    <button class="${cls}" data-action="secretary-autoclose-now" ${f.running ? "disabled" : ""}><span class="lbl">${f.running ? T("Checking…", "检查中…") : T("Check now", "现在查一次")}</span>${last ? `<span class="meta one ${last.failed ? "bad" : ""}" title="${esc(last.summary || "")}">${T("last", "上次")} ${ago(last.at)}${last.summary ? ` · ${esc(last.summary)}` : ""}</span>` : ""}</button>`;
}
const localDate = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const kindWord = (k) => (k === "weekly" ? T("Weekly report", "周报") : T("Daily report", "日报"));

// The conversation as chat rows: {side: "me" | "it" | "note" | "when", key, html, copy}.
function secRows(m, busy, doing) {
  const st = m.sec || {};
  const items = m.items || (m.msgs || []).map((x) => ({ kind: "msg", ...x }));
  const turns = [];
  for (const it of items) {
    if (it.kind === "msg" && it.role === "user") { turns.push({ user: it, replies: [] }); continue; }
    if (!turns.length) turns.push({ user: null, replies: [] });
    if (it.kind === "msg") turns[turns.length - 1].replies.push(it);
  }
  const card = secId() && taskById(secId());
  const asks = card ? card.asks || [] : [];
  const shown = new Map();   // ask id → the row showing its card
  const rows = [];
  let lastTs = 0;
  const when = (ts) => {
    const t = new Date(ts).getTime();
    if (!isNaN(t) && t - lastTs > 30 * 60 * 1000) rows.push({ side: "when", key: `w|${ts}`, html: esc(secWhen(ts)) });
    if (!isNaN(t)) lastTs = t;
  };
  // The turn it is in: the last one, if its message came after the run began. The transcript lags
  // the run by a few seconds; until the new message is in, every turn shown is finished, and the
  // message just sent from here stands in for it.
  const liveStart = busy && st.runStart ? new Date(st.runStart).getTime() : 0;
  const lastTurn = turns[turns.length - 1];
  const liveIdx = !busy || !lastTurn ? -1
    : liveStart ? (lastTurn.user && new Date(lastTurn.user.ts).getTime() >= liveStart - 1000 ? turns.length - 1 : -1)
    : lastTurn.replies.length ? -1 : turns.length - 1;
  turns.forEach((turn, i) => {
    const live = i === liveIdx;
    let note = null;
    if (turn.user) {
      when(turn.user.ts);
      note = secNote(turn.user.text);
      if (note) rows.push({ side: "note", key: `n|${turn.user.ts}`, html: esc(note.text) });
      else rows.push({ side: "me", key: `u|${turn.user.ts}`, html: esc(turn.user.text).replace(/\n/g, "<br>"), copy: { who: "you", text: turn.user.text } });
    }
    if (live) return;   // its in-between messages stay hidden: the typing bubble stands for them
    // The turn's last reply that says something (one holding only a card update says nothing).
    let reply = null, parts = null;
    for (let j = turn.replies.length - 1; j >= 0 && !reply; j--) {
      const p = secSplit(turn.replies[j].text);
      if (p.text || p.asks.length) { reply = turn.replies[j]; parts = p; }
    }
    if (!reply) return;
    if (!turn.user) when(reply.ts);
    const scope = `${reply.role}|${reply.ts}`;
    if (parts.text) {
      const report = note && note.kind === "report" && (st.reports || []).find((r) => r.date === localDate(reply.ts));
      const html = note && note.kind === "report"
        ? `<div class="report"><div class="rh">📄 <b>${report ? `${kindWord(report.kind)} · ${esc(report.date.slice(5))}` : T("Report", "报告")}</b></div>
            <div class="rb md">${markdown(parts.text, scope)}</div>
            ${report ? `<div class="rf"><button class="lnk" data-action="open" data-path="${esc(report.path)}" title="${T("Read it in the reading area; Open in editor there to edit — it learns from your edits", "在阅读区打开；要改就点那里的“用编辑器打开”——它会照你的修改调整写法")}">${T("Open the full report", "打开全文")}</button></div>` : ""}</div>`
        : `<div class="bub md">${markdown(parts.text, scope)}</div>`;
      rows.push({ side: "it", key: `a|${reply.ts}`, html, copy: { who: "it", text: parts.text } });
    }
    // Each line to the ask hq made of it: the same text, closest in time to this reply (an
    // earlier, answered ask can share the text). Asked again, hq keeps one open ask: the newest
    // message holds its card, the older one keeps just the line.
    const at = new Date(reply.ts).getTime();
    for (const line of parts.asks) {
      const plain = `<div class="propose done"><div class="ptext">${esc(askKey(line))}</div></div>`;
      let a = null;
      for (const x of asks) {
        if ((x.session && x.session !== m.sid) || askKey(x.text) !== askKey(line)) continue;
        if (!a || Math.abs(new Date(x.ts).getTime() - at) < Math.abs(new Date(a.ts).getTime() - at)) a = x;
      }
      if (a && shown.has(a.id)) rows[shown.get(a.id)].html = rows[shown.get(a.id)].plain;
      if (a) shown.set(a.id, rows.length);
      rows.push({ side: "it", key: `q|${reply.ts}|${line}`, html: a ? secPropose(a) : plain, plain });
    }
  });
  // Proposals still waiting whose message has scrolled out of what Peek keeps (or that came
  // before this window was set up): at the end, so none is out of reach.
  const left = asks.filter((a) => a.state === "open" && !isLater(a) && !shown.has(a.id));
  if (left.length) {
    rows.push({ side: "note", key: "n|left", html: T("Still waiting on you", "这些还在等你回应") });
    for (const a of left) rows.push({ side: "it", key: `q|left|${a.id}`, html: secPropose(a) });
  }
  const sent = m.sentMsg;
  if (busy && liveIdx < 0 && sent && (!liveStart || sent.at >= liveStart - 2000)) {
    const n = secNote(sent.text);
    rows.push(n ? { side: "note", key: "n|sent", html: esc(n.text) }
                : { side: "me", key: "u|sent", html: esc(sent.text).replace(/\n/g, "<br>"), copy: { who: "you", text: sent.text } });
  }
  if (busy || st.waking) {
    rows.push({ side: "it", key: "typing", typing: true, html: `<div class="bub typing" aria-label="${T("typing", "正在输入")}"><i></i><i></i><i></i></div>`,
                doing: st.waking && !busy ? T("Carrying out what you said yes to…", "去办你同意的事…") : doing.text });
  } else if (st.last && (st.last.failed || st.last.status === "skipped")) {
    rows.push({ side: "note", key: `x|${st.last.at}`, warn: true,
                html: `<span class="warn">${st.last.status === "skipped" ? T("Your last message was skipped:", "上一条被跳过：") : T("Its last reply didn't finish:", "上一次没回完：")}</span> ${esc(st.last.summary || st.last.status)}` });
  }
  return rows;
}

// The side column (wide windows only), in two layers. On top what wants your eyes: what it keeps
// an eye on and the proposals waiting on your answer (gone when there are none), open by default.
// Below, folded to one line each until opened: its reports, what it does by itself (the weekly
// report, the Zulip · Jira scan, ticking finished todos: a switch and a run-now each, the details
// in their tooltips) and the files it remembers. A section's fold is kept per machine.
const SIDE_OPEN = { watch: true, asks: true, rep: false, auto: false, mem: false };
function sideFolds() { try { const o = JSON.parse(pref("secSide", "{}")); return o && typeof o === "object" ? o : {}; } catch (e) { return {}; } }
function sideOpen(k) { const v = sideFolds()[k]; return typeof v === "boolean" ? v : SIDE_OPEN[k]; }
function toggleSide(k) { const o = sideFolds(); o[k] = !sideOpen(k); savePref("secSide", JSON.stringify(o)); }
const SI = {
  watch: '<path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>',
  asks: '<path d="M2.5 3.5h11v7h-6l-3 2.5v-2.5h-2z"/><path d="M8 5.5v2M8 9h0"/>',
  rep: '<path d="M4 1.5h5L12.5 5v9.5H4z"/><path d="M9 1.5V5h3.5M6.3 8.3h4M6.3 10.8h4"/>',
  auto: '<path d="M9 1.5 3.5 9h4l-1 5.5L12.5 7h-4z"/>',
  mem: '<path d="M2.5 3.2c2-.8 3.8-.8 5.5.5 1.7-1.3 3.5-1.3 5.5-.5v9.8c-2-.8-3.8-.8-5.5.5-1.7-1.3-3.5-1.3-5.5-.5z"/><path d="M8 3.7v10"/>',
  moon: '<path d="M13 9.6A5.5 5.5 0 0 1 6.4 3a5.5 5.5 0 1 0 6.6 6.6z"/>',
  scan: '<path d="M2 9.5 4 3.5h8l2 6V13H2z"/><path d="M2 9.5h3.5l1 1.5h3l1-1.5H14"/>',
  tick: '<rect x="2" y="2" width="12" height="12" rx="3"/><path d="M5 8.2 7.2 10.4 11 5.8"/>',
  run: '<path d="M13 8a5 5 0 1 1-1.5-3.6"/><path d="M12.5 1.8v3h-3"/>',
  pen: '<path d="M10.5 2.5l3 3-8 8h-3v-3z"/>',
  chev: '<path d="M6 3.5 10.5 8 6 12.5"/>',
};
const si = (k) => `<svg viewBox="0 0 16 16" aria-hidden="true">${SI[k]}</svg>`;
function secSide(m, st, o) {
  const card = secId() && taskById(secId());
  const asks = (card ? card.asks || [] : []).filter((a) => a.state === "open" && !isLater(a));
  const sideRes = RESOLUTIONS.filter(([r]) => r === "do" || r === "drop");
  const sec = (k, title, n, sum, inner, extra = "") => {
    const open = sideOpen(k);
    return `<section class="ss sx-${k} ${open ? "open" : ""}">
      <div class="ss-h" data-action="sec-side" data-sec="${k}" role="button" tabindex="0" aria-expanded="${open}" title="${open ? T("Fold", "收起") : T("Open", "展开")}">
        <span class="ss-ic">${si(k)}</span><span class="ttl">${title}</span>${n ? `<span class="cnt">${n}</span>` : ""}
        <span class="sum">${open ? "" : sum}</span>${extra}<span class="chev">${si("chev")}</span></div>
      ${open ? `<div class="ss-b">${inner}</div>` : ""}</section>`;
  };
  // A watched line starts with its task ("盯 T-030：…"): that becomes a link to the task, the rest
  // shows two lines until clicked.
  const full = m.watchFull || (m.watchFull = new Set());
  const watchItem = (l) => {
    const mm = String(l).match(/^\s*(?:盯\s*)?(T-\d+)(?:\s*[:：—–-]\s*|\s+)/i);
    const id = mm ? mm[1].toUpperCase() : "";
    return `<div class="ss-w ${full.has(l) ? "full" : ""}" data-action="sec-watch-full" data-line="${esc(l)}"><div class="tx">${id ? `<span class="tid link" data-action="sec-goto" data-task="${esc(id)}" title="${T("Open this task", "打开这个任务")}">${esc(id)}</span> ` : ""}${esc(mm ? l.slice(mm[0].length) : l)}</div></div>`;
  };
  const watch = sec("watch", T("Keeping an eye on", "替你盯着"), o.watch.length, o.watch.length ? "" : T("nothing now", "现在没有"),
    o.watch.length ? o.watch.map(watchItem).join("") : `<div class="ss-empty">${T("Nothing right now.", "现在没有。")}</div>`);
  const props = asks.length ? sec("asks", T("Waiting on your answer", "待回应"), asks.length, "", asks.map((a) => `<div class="ss-prop"><div class="t">${esc(askKey(a.text))}</div>
      <div class="acts">${sideRes.map(([r, label, tip]) => `<button class="pb ${r === "do" ? "yes" : ""}" title="${esc(tip)}" data-action="resolve" data-id="${esc(a.id)}" data-res="${r}" ${ui.resolving.has(a.id) ? "disabled" : ""}>${label}</button>`).join("")}</div></div>`).join("")) : "";

  const r0 = o.reports[0];
  const writeNow = `<button class="ss-ib" data-action="secretary-report-now" title="${T("Write one now", "让它现在写一份")}" aria-label="${T("Write one now", "让它现在写一份")}" ${o.busy || ui.sending.has(SEC) ? "disabled" : ""}>${si("pen")}</button>`;
  const reps = sec("rep", T("Reports", "报告"), 0, r0 ? `${esc(r0.date.slice(5))} ${kindWord(r0.kind)} · ${o.dayWord(r0.date)}` : T("none yet", "还没有"),
    o.reports.length ? o.reports.slice(0, 6).map((r) => `<button class="ss-row" data-action="open" data-path="${esc(r.path)}" title="${T("Read it in the reading area; Open in editor there to edit — it learns from your edits", "在阅读区打开；要改就点那里的“用编辑器打开”——它会照你的修改调整写法")}">${esc(r.date.slice(5))} ${kindWord(r.kind)}<span class="meta">${o.dayWord(r.date)}</span></button>`).join("")
      : `<div class="ss-empty">${T("None yet — the pen writes one now.", "还没有——点笔让它现在写一份。")}</div>`, writeNow);

  // What it does by itself: one row each — icon, name, run now, switch.
  const fd = st.feed || {}, ac = st.autoclose || {};
  const lastLine = (f) => f.last ? `\n${T("Last", "上次")} ${ago(f.last.at)}${f.last.summary ? ` · ${f.last.summary}` : ""}` : "";
  const runBtn = (action, f, label) => `<button class="ss-ib ${f.running ? "spin" : ""} ${f.last && f.last.failed ? "bad" : ""}" data-action="${action}" ${f.running ? "disabled" : ""}
      title="${esc((f.running ? T("Running…", "正在跑…") : label) + lastLine(f))}" aria-label="${esc(label)}">${si("run")}</button>`;
  const row = (icon, label, tip, on, attrs, run) => `<div class="ss-auto"><span class="ai">${si(icon)}</span><span class="lbl" title="${esc(tip)}">${label}</span>${run || `<span class="ss-ib ghost"></span>`}<button class="switch ${on ? "on" : ""}" ${attrs} title="${esc(tip)}" aria-pressed="${on}" aria-label="${esc(label)}"><span></span></button></div>`;
  const hourly = fd.kind === "cron" && fd.cron === "0 9-19 * * 1-5";
  const mins = ac.job ? ac.everyMinutes : 5;
  const evTip = o.sch.reports === false
    ? T("Scheduled runs use the prompt you wrote in Scheduled; this switch turns the weekly report on and replaces that prompt", "定时运行用的是你在定时任务里写的 prompt；打开这个开关会改成写周报，替换掉那个 prompt")
    : `${o.when}${o.sch.next ? T(` · next: ${o.sch.next}`, ` · 下一次：${o.sch.next}`) : ""}`;
  const autos = [
    // Scheduled runs with a prompt of the user's own: say so on the row, since its switch replaces that prompt.
    // Only while it is on, to switch it off: a report of the user's own is common work on a timetable.
    o.sch.enabled && [o.evening, row("moon", o.sch.reports === false && o.sch.enabled ? T("Runs your own prompt", "在跑你自己的 prompt") : T("Weekly report", "写周报"), evTip, o.evening, `data-action="secretary-reports" data-on="${o.sch.reports === false || !o.sch.enabled ? "1" : ""}"`, "")],
    [fd.enabled, row("scan", T("Scan Zulip · Jira", "扫 Zulip · Jira"), `${hourly ? T("Weekdays, hourly 9–19", "工作日 9–19 点每小时") : T("As set in Scheduled", "按定时任务的设置")}\n${secFeedTip()}`, fd.enabled,
      `data-action="secretary-feed" data-on="${fd.enabled ? "" : "1"}"`, runBtn("secretary-feed-now", fd, T("Scan now", "现在扫一次"))), fd.last && fd.last.failed],
    [ac.enabled, row("tick", T("Tick finished todos", "自动勾完成的待办"), `${!ac.job || ac.kind === "every" ? T(`Every ${mins} min`, `每 ${mins} 分钟`) : T("As set in Scheduled", "按定时任务的设置")}\n${secCloseTip()}`, ac.enabled,
      `data-action="secretary-autoclose" data-on="${ac.enabled ? "" : "1"}"`, runBtn("secretary-autoclose-now", ac, T("Check now", "现在查一次"))), ac.last && ac.last.failed],
  ].filter(Boolean);
  const names = [...(o.sch.enabled ? [T("Weekly report", "写周报")] : []), T("Scan Zulip · Jira", "扫 Zulip · Jira"), T("Tick finished todos", "自动勾完成的待办")];
  const dots = `<span class="dots" title="${esc(autos.map(([on], i) => `${names[i]}: ${on ? T("on", "开") : T("off", "关")}`).join("\n"))}">${autos.map(([on, , bad]) => `<i class="${bad ? "bad" : on ? "on" : ""}"></i>`).join("")}</span>`;
  const auto = sec("auto", T("Runs by itself", "自动做的事"), 0, dots, autos.map(([, h]) => h).join(""));

  const memo = o.mem.length ? sec("mem", T("What it remembers", "它记得的"), 0, "", `<div class="ss-mems">${o.mem.map((f) => `<button class="ss-mem" data-action="open" data-path="${esc(st.memory + "/" + f)}" title="${esc(T("Read it in the reading area; Open in editor there to edit", "在阅读区打开；要改就点那里的“用编辑器打开”") + " · " + f)}">${esc(o.MEM[f] || f)}</button>`).join("")}</div>`) : "";
  return `<aside class="sec-side">${watch}${props}<div class="ss-zone">${T("Reports & settings", "报告和设置")}</div>${reps}${auto}${memo}</aside>`;
}

// The window. Same data as Peek (the session's transcript, its card, its job), drawn as a chat.
function drawSecretary(toBottom) {
  const m = ui.modal, st = m.sec || {};
  const box = $("#modal");
  const active = document.activeElement;
  const typing = active && box.contains(active) && active.tagName === "TEXTAREA" ? [active.selectionStart, active.selectionEnd, active.dataset.key] : null;
  const taScrolls = textScrolls(box);
  const scroll = peekScrollGrab(box, m);
  const run = peekRun(m, {});
  const busy = run.state === "busy";
  const doing = secDoing(run.current);
  const lastAt = (ui.secGlance && ui.secGlance.lastAt) || (st.last && st.last.at);
  const mood = busy || st.waking ? doing.mood : secAsleep(lastAt) ? "sleeping" : "idle";
  const failed = !busy && st.last && (st.last.failed || st.last.status === "skipped");
  const status = busy ? doing.text : st.waking ? T("Carrying out what you said yes to in a moment…", "马上去办你同意的事…")
    : failed ? T("Its last reply didn't finish", "上一次没回完")
    : mood === "sleeping" ? T(`Resting · last replied ${ago(lastAt)} — a message wakes it`, `在休息 · ${ago(lastAt)}回过话，发消息就会叫醒它`)
    : lastAt ? T(`Here · last replied ${ago(lastAt)}`, `在 · ${ago(lastAt)}回过话`) : T("Here", "在");

  let rows = m.msgs === null ? null : secRows(m, busy, doing);
  if (rows && !rows.some((r) => r.side !== "when")) {
    rows = [{ side: "it", key: "intro", html: `<div class="bub">${T("Hi — I keep an eye on the board for you. Ask me how a task is doing, what is waiting on you, or what looks stuck. If something on the board should change, I'll ask you first.",
      "你好，我替你盯着看板。可以问我哪个任务怎么样了、什么在等你、哪些看着卡住了。看板上要改什么，我会先问你。")}</div>` }];
  }
  // Its face goes on the last of its rows in a run, like a chat app.
  m.chat = [];
  const body = rows === null ? `<div class="empty">${T("Loading…", "加载中…")}</div>` : rows.map((r, i) => {
    if (r.side === "when") return `<div class="pmsg when">${r.html}</div>`;
    if (r.side === "note") return `<div class="pmsg snote ${r.warn ? "warn" : ""}">${r.html}</div>`;
    const ci = r.copy ? m.chat.push(r.copy) - 1 : -1;
    const copy = ci >= 0 ? `<button class="copy" data-action="sec-copy" data-i="${ci}" title="${T("Copy this message", "复制这条消息")}">${T("Copy", "复制")}</button>` : "";
    const inner = copy && /^<div class="(bub|report)/.test(r.html) ? r.html.replace(/<\/div>$/, `${copy}</div>`) : r.html;
    if (r.side === "me") return `<div class="pmsg row me"><div class="bub">${r.html}${copy}</div></div>`;
    const lastOfRun = !rows[i + 1] || rows[i + 1].side !== "it";
    return `<div class="pmsg row it ${lastOfRun ? "" : "cont"}">${lastOfRun ? face(r.typing ? mood : "idle", 28) : `<span class="av-gap"></span>`}<div class="it-col">${inner}${r.doing ? `<div class="doing">${esc(r.doing)}</div>` : ""}</div></div>`;
  }).join("");
  m.keys = rows ? rows.map((r) => r.key) : null;

  const sch = st.schedule || {}, reports = st.reports || [];
  const hm = `${String(sch.hour ?? 17).padStart(2, "0")}:${String(sch.minute ?? 0).padStart(2, "0")}`;
  const DAYS = [null, T("Mondays", "每周一"), T("Tuesdays", "每周二"), T("Wednesdays", "每周三"), T("Thursdays", "每周四"), T("Fridays", "每周五"), T("Saturdays", "每周六"), T("Sundays", "每周日")];
  const when = sch.kind === "weekly" && (sch.days || []).length === 1 && DAYS[sch.days[0]] ? `${DAYS[sch.days[0]]} ${hm}`
    : sch.kind === "weekdays" ? T(`weekdays ${hm}`, `工作日 ${hm}`) : sch.kind === "daily" ? T(`daily ${hm}`, `每天 ${hm}`) : T("as set in Scheduled", "按定时任务的设置");
  const dayWord = (date) => { const n = Math.round((new Date(localDate(new Date().toISOString())) - new Date(date)) / 86400000);
    return n === 0 ? T("today", "今天") : n === 1 ? T("yesterday", "昨天") : T(`${n} days ago`, `${n} 天前`); };
  const repPop = `<div class="pop" role="menu"><div class="ph">${T("Reports", "报告")}</div>
    ${reports.length ? reports.map((r) => `<button class="pi" data-action="open" data-path="${esc(r.path)}" title="${T("Read it in the reading area; Open in editor there to edit — it learns from your edits", "在阅读区打开；要改就点那里的“用编辑器打开”——它会照你的修改调整写法")}">${esc(r.date.slice(5))} ${kindWord(r.kind)}<span class="meta">${dayWord(r.date)}</span></button>`).join("")
      : `<div class="pi off">${T("None yet", "还没有")}</div>`}
    <hr><button class="pi" data-action="secretary-report-now" ${busy || ui.sending.has(SEC) ? "disabled" : ""}>${T("Write one now", "让它现在写一份")}</button></div>`;
  const MEM = { "profile.md": T("About you", "关于你"), "people.md": T("Colleagues", "同事"), "playbooks.md": T("Recurring processes", "常做的流程"), "reports.md": T("How reports are written", "报告怎么写") };
  // Always in this order (hq's JSON doesn't keep one); anything new after them, by name.
  const memRank = (f) => { const i = Object.keys(MEM).indexOf(f); return i < 0 ? 99 : i; };
  const mem = Object.keys(st.files || {}).filter((f) => st.files[f]).sort((a, b) => memRank(a) - memRank(b) || a.localeCompare(b));
  const evening = !sch.enabled ? "" : sch.reports === false
    // Its scheduled runs ask what you wrote in Scheduled; turning reports on replaces that.
    ? `<button class="pi" data-action="secretary-reports" data-on="1" title="${T("Turning reports on replaces the prompt you gave it in Scheduled", "开启定时报告会替换你在“定时任务”里给它的 prompt")}">${sch.enabled ? T("Scheduled runs use your own prompt — write reports instead", "定时运行用的是你自己的 prompt——改成写报告") : T("Weekly report", "写周报")}<span class="switch"><span></span></span></button>`
    : `<button class="pi" data-action="secretary-reports" data-on="${sch.enabled ? "" : "1"}" title="${sch.next ? T(`Next: ${esc(sch.next)}`, `下一次：${esc(sch.next)}`) : ""}"><span class="lbl">${T("Weekly report", "写周报")}</span><span class="meta">${when}</span><span class="switch ${sch.enabled ? "on" : ""}"><span></span></span></button>`;
  const morePop = `<div class="pop" role="menu">${evening ? `${evening}<hr>` : ""}<div class="ph">Zulip · Jira</div>${secFeedItems(st, "pi")}<hr><div class="ph">${T("Finished todos", "完成的待办")}</div>${secCloseItems(st, "pi")}
    ${mem.length ? `<hr><div class="ph">${T("What it remembers", "它记着的")}</div>${mem.map((f) => `<button class="pi" data-action="open" data-path="${esc(st.memory + "/" + f)}" title="${T("Read it in the reading area; Open in editor there to edit", "在阅读区打开；要改就点那里的“用编辑器打开”")}">${esc(MEM[f] || f)}<span class="meta">${esc(f.replace(/\.md$/, ""))}</span></button>`).join("")}` : ""}
    <hr><button class="pi" data-action="copy-all">${T("Copy the conversation", "复制整段对话")}</button></div>`;
  const ibtn = (pop, label, svg) => `<div class="popwrap"><button class="ibtn" data-action="sec-pop" data-pop="${pop}" aria-expanded="${m.pop === pop}" aria-label="${label}" title="${label}">${svg}</button>${m.pop === pop ? (pop === "rep" ? repPop : morePop) : ""}</div>`;

  const watch = st.state || [];
  const watchHtml = watch.length ? `<div class="watch ${m.watchOpen ? "open" : ""}">
      <div class="watch-h" data-action="sec-watch"><span class="eye">◉</span><span>${T(`Keeping an eye on ${watch.length} thing${watch.length === 1 ? "" : "s"}`, `替你盯着 ${watch.length} 件事`)}${m.watchOpen ? "" : ` · ${esc(watch[0])}`}</span><span class="car">${m.watchOpen ? "▴" : "▾"}</span></div>
      ${m.watchOpen ? `<ul>${watch.map((l) => `<li>${esc(l)}</li>`).join("")}</ul>` : ""}</div>` : "";

  const sideHtml = secSide(m, st, { watch, reports, sch, when, mem, MEM, busy, evening: sch.reports !== false && sch.enabled, dayWord });

  const key = "msg:" + SEC;
  const keepDraft = box.querySelector(".c-foot textarea") ? null : draft(key);
  const QUICK = [[T("What is waiting on me?", "有什么在等我？")], [T("What looks stuck?", "哪些看着卡住了？")], [T("What happened today?", "今天做了什么？")],
                 [T("Draft a message", "帮我起草消息"), T("Draft a message to ", "帮我起草一条消息，发给 ")]];
  const quick = busy || st.waking ? "" : `<div class="quick">${QUICK.map(([label, fill]) => `<button class="chipq" data-action="sec-quick" ${fill ? `data-fill="${esc(fill)}"` : `data-text="${esc(label)}"`}>${esc(label)}</button>`).join("")}</div>`;
  // While it replies, what you send waits in the outbox and goes when it is done.
  const sendBtn = (busy ? `<button class="sendc stop" data-action="secretary-stop" title="${T("Stop its reply", "让它停下")}" aria-label="${T("Stop", "停止")}"><svg viewBox="0 0 24 24"><rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/></svg></button>` : "")
    + photoButton(SEC) + `<button class="sendc" data-action="send" data-session="${SEC}" title="${busy || st.waking ? T("Send — it reads it when this reply is done (⌘Enter)", "发送——它回完这一条就会读到（⌘回车）") : T("Send (⌘Enter)", "发送（⌘回车）")}" aria-label="${T("Send", "发送")}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg></button>`;

  const sideTop = (box.querySelector(".sec-side") || {}).scrollTop || 0;   // redrawn below: keep its place
  box.innerHTML = `<div class="panel sec-chat" role="dialog" aria-label="${T("Secretary", "秘书")}">
    <div class="c-head">
      ${m.back ? `<button class="btn small ghost" data-action="modal-back" title="${T("Back", "返回")}">←</button>` : ""}
      <span class="secface${busy ? " ring" : ""}">${face(mood, 44, mood === "sleeping" ? "dim" : "")}</span>
      <div class="c-who"><div class="c-name">${T("Secretary", "秘书")}</div>
        <div class="c-status"><span class="sdot ${busy || st.waking ? "busy" : failed ? "bad" : mood === "sleeping" ? "off" : ""}"></span><span>${esc(status)}</span></div></div>
      ${ibtn("rep", T("Reports", "报告"), `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5M10 13h6M10 17h6"/></svg>`)}
      ${ibtn("more", T("More", "更多"), `<svg viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>`)}
      <button class="ibtn" data-action="close-modal" aria-label="${T("Close", "关闭")}" title="${T("Close (Esc)", "关闭 (Esc)")}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
    </div>
    <div class="sec-wrap"><div class="sec-main">
    ${watchHtml}
    <div class="peek-body c-body">${body}</div>
    ${outboxHtml(SEC)}
    <div class="c-foot">${quick}
      <div class="inrow"><textarea class="grow" rows="1" data-key="${key}" data-session="${SEC}" placeholder="${T("Message your secretary — paste or drop images too", "跟秘书说点什么——也可以粘贴或拖入图片")}">${esc(keepDraft ?? draft(key))}</textarea>${sendBtn}</div>
      ${attachStrip(SEC)}
    </div></div>${sideHtml}</div>
  </div>`;
  box.hidden = false;
  fitAllGrow(box);
  const side = box.querySelector(".sec-side");
  if (side) side.scrollTop = sideTop;
  if (typing) {
    const ta = [...box.querySelectorAll("textarea")].find((x) => x.dataset.key === typing[2]);
    if (ta) { ta.focus(); ta.setSelectionRange(typing[0], typing[1]); }
  }
  restoreTextScrolls(box, taScrolls);
  peekScrollPut(box, m, scroll, toBottom);
}
// ------------------------------------------------------------------ peek activity
// Between the messages, Claude's tool calls: one line each, a run of them folded to its newest
// line, a click on a line opens its input and output (fetched then: the list the board polls
// stays summaries). Above the conversation, one line on what the turn is doing now and, when
// Claude keeps one, its todo list.
function fmtDur(sec) {
  sec = Math.max(0, Math.round(sec));
  if (sec < 60) return `${sec}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, "0")}s`;
  return `${Math.floor(sec / 3600)}h ${String(Math.floor((sec % 3600) / 60)).padStart(2, "0")}m`;
}
const fmtTok = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n || 0));
const secsSince = (iso) => (Date.now() - new Date(iso).getTime()) / 1000;
const secsBetween = (a, b) => (new Date(b).getTime() - new Date(a).getTime()) / 1000;
function peekBlocks(items) {
  const out = [];
  for (const it of items) {
    const last = out[out.length - 1];
    if (it.kind !== "tool") out.push(it);
    else if (last && last.kind === "group") last.tools.push(it);
    else out.push({ kind: "group", tools: [it] });
  }
  return out;
}
// Not a message but something that happened in the session: the context was compacted, or a
// hook sent Claude's reply back (which is why the reply after it may hold only a corrected block).
function peekEvent(x) {
  const when = `<span data-ago="${esc(x.ts)}">${ago(x.ts)}</span>`;
  if (x.event === "compact") {
    const how = x.trigger === "auto" ? T("automatically", "自动") : x.trigger === "manual" ? T("/compact", "/compact") : "";
    const size = x.pre ? ` · ${fmtTok(x.pre)} → ${fmtTok(x.post || 0)} tokens` : "";
    return `<div class="pmsg pevent compact" title="${T("Earlier turns were replaced by a summary; Claude goes on from it", "之前的对话换成了一份摘要，Claude 接着摘要往下做")}"><span>${T("Context compacted", "上下文已压缩")}${how ? ` (${how})` : ""}${size} · ${when}</span></div>`;
  }
  const first = String(x.text || "").split("\n")[0];
  return `<div class="pmsg pevent hook" title="${esc(x.text || "")}"><span>${T(`${esc(x.hook || "A")} hook sent the reply back: `, `${esc(x.hook || "")} hook 把回复退回了：`)}${esc(first)} · ${when}</span></div>`;
}
// What the session is doing now, as far as Peek can tell: its state, and the call it is in.
function peekRun(m, s) {
  const state = m.secretary ? (m.sec && m.sec.running ? "busy" : "") : m.live ? liveState(s) : "";
  const turnOpen = state === "busy" || state === "waiting";
  const pending = turnOpen ? (m.items || []).filter((t) => t.kind === "tool" && t.status === "pending") : [];
  return { state, turnOpen, pending: new Set(pending.map((t) => t.id)), current: pending[pending.length - 1] || null };
}
// A call that is still going: in this turn, or a background agent / command not yet finished.
const toolActive = (t, run) => run.pending.has(t.id) || (t.status === "background" && run.state !== "");
function toolRow(t, m, run) {
  const open = m.openTools.has(t.id);
  let ico, cls, time = "", tip = "";
  if (run.pending.has(t.id) && run.state === "waiting" && t === run.current) {
    ico = "?"; cls = "wait"; tip = T("Waiting for you in the terminal", "在终端里等你");
    time = `<span data-since="${esc(t.ts)}">${fmtDur(secsSince(t.ts))}</span>`;
  } else if (run.pending.has(t.id)) {
    ico = '<span class="pspin"></span>'; cls = "run"; tip = T("Running", "运行中");
    time = `<span data-since="${esc(t.ts)}">${fmtDur(secsSince(t.ts))}</span>`;
  } else if (t.status === "background") {
    ico = "⧗"; cls = "bg"; tip = T("Running in the background", "在后台运行");
    if (run.state) time = `<span data-since="${esc(t.ts)}">${fmtDur(secsSince(t.ts))}</span>`;
  } else if (t.status === "pending") {
    ico = "–"; cls = "cut"; tip = T("Stopped before it returned", "没等到结果就停了");
  } else if (t.status === "stopped") {
    ico = "■"; cls = "cut"; tip = T("Stopped", "已停止");
    if (t.endTs && secsBetween(t.ts, t.endTs) >= 1) time = fmtDur(secsBetween(t.ts, t.endTs));
  } else {
    ico = t.status === "error" ? "✗" : "✓"; cls = t.status === "error" ? "err" : "ok";
    tip = t.status === "error" ? T("Failed, or you declined it", "失败了，或者被你拒绝了") : T("Done", "完成");
    if (t.endTs && secsBetween(t.ts, t.endTs) >= 1) time = fmtDur(secsBetween(t.ts, t.endTs));
  }
  if (t.bg) tip += ` (${t.bg})`;
  return `<div class="ptool ${cls}${open ? " open" : ""}" data-action="ptool" data-id="${esc(t.id)}" title="${esc(tip)}">
      <span class="pico">${ico}</span><b class="pname">${esc(t.title)}</b><span class="plabel">${esc(t.label || "")}</span>${t.stat ? `<span class="pstat">${esc(t.stat)}</span>` : ""}<span class="ptime">${time}</span>
    </div>${open ? toolDetail(t, m) : ""}`;
}
function toolDetail(t, m) {
  const d = m.details[t.id];
  if (!d) return `<div class="pdetail"><div class="empty">${T("Loading…", "加载中…")}</div></div>`;
  if (d.err) return `<div class="pdetail"><div class="empty">${esc(d.err)}</div></div>`;
  const LIMIT = 4000;
  const part = (label, text, total, which) => {
    if (!text) return "";
    const full = m.fullTools.has(`${t.id}|${which}`);
    const shown = full ? text : text.slice(0, LIMIT);
    const cut = (total || text.length) - shown.length;
    const capped = (total || 0) > text.length;   // hq sends at most 100k / 200k characters
    const diff = which === "out" && ["Edit", "MultiEdit", "Write"].includes(d.name) && !d.error;
    const body = diff ? shown.split("\n").map((ln) => `<span class="${ln.startsWith("+") ? "dadd" : ln.startsWith("-") ? "drem" : ln.startsWith("@@") ? "dhunk" : ""}">${esc(ln)}</span>`).join("\n") : esc(shown);
    return `<div class="pdlabel">${label}
        <button class="btn small ghost" data-action="copy-tool" data-id="${esc(t.id)}" data-which="${which}">${T("Copy", "复制")}</button>
        ${cut > 0 && !full ? `<button class="btn small ghost" data-action="tool-full" data-id="${esc(t.id)}" data-which="${which}">${T("Show all", "全部显示")}</button>` : ""}</div>
      <pre class="pdpre">${body}${cut > 0 ? `<span class="pdcut">\n… ${T(`${cut.toLocaleString()} more characters`, `还有 ${cut.toLocaleString()} 个字符`)}${full && capped ? T(" — too long to show here; the full text is in the session's transcript", "——太长，这里不显示；完整内容在 session 的对话记录里") : full ? "" : capped ? T(" — Show all or Copy for more", "——全部显示或复制可看更多") : T(" — Show all or Copy for the rest", "——全部显示或复制可看完整内容")}</span>` : ""}</pre>`;
  };
  return `<div class="pdetail">${part(T("Input", "输入"), d.input, d.inputChars, "in")}${part(T("Output", "输出"), d.output, d.outputChars, "out")
    || (d.done ? "" : `<div class="pdlabel">${T("No output yet", "还没有输出")}</div>`)}</div>`;
}
function toolGroup(g, m, run) {
  const n = g.tools.length;
  if (n === 1) return toolRow(g.tools[0], m, run);
  const key = g.tools[0].id;
  const open = m.openGroups.has(key);
  // Folded: the newest call, plus any still going (the rest of the run is one line).
  const shown = open ? g.tools : g.tools.filter((t, i) => i === n - 1 || toolActive(t, run));
  const tally = {};
  for (const t of g.tools) tally[t.title] = (tally[t.title] || 0) + 1;
  const kinds = Object.entries(tally).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, c]) => (c > 1 ? `${esc(k)} ×${c}` : esc(k))).join(" · ");
  const failed = g.tools.filter((t) => t.status === "error").length;
  const hidden = n - shown.length;
  // Every call in the run still going: all are shown, so "0 earlier steps" would say nothing.
  const label = open || !hidden ? T(`${n} steps`, `${n} 步`) : T(`${hidden} earlier step${hidden === 1 ? "" : "s"}`, `前面还有 ${hidden} 步`);
  return `<div class="pgroup" data-action="pgroup" data-key="${esc(key)}"><span class="pcaret">${open ? "▾" : hidden ? "▸" : ""}</span> ${label} · ${kinds}${failed ? ` · <span class="bad">${T(`${failed} failed`, `${failed} 个失败`)}</span>` : ""}</div>`
    + shown.map((t) => toolRow(t, m, run)).join("");
}
// The line under the title: what it is doing now, how long this turn has run, its tokens.
function peekState(m, s, run) {
  const turn = m.turn;
  let lead, cls;
  if (run.state === "busy") {
    const c = run.current;
    cls = "busy";
    lead = s.phase === "compacting" ? T("Compacting the context…", "正在压缩上下文…")
      : c ? `${T("Running", "正在运行")} <b>${esc(c.title)}</b> <span class="plabel">${esc(c.label || "")}</span>` : T("Thinking…", "思考中…");
  } else if (run.state === "waiting") {
    cls = "wait";
    lead = s.waitingOn ? `${T("Waiting for your OK:", "等你批准：")} <span class="plabel">${esc(s.waitingOn)}</span>` : T("Waiting for your answer in the terminal", "在终端里等你回答");
  } else if (m.live) {
    cls = "idle"; lead = T("Idle — its turn is over", "空闲——这一轮已结束");
  } else {
    cls = "ended"; lead = m.starting ? T("Starting…", "启动中…") : T("Not running", "没在运行");
  }
  const bits = [];
  if (turn) {
    if (run.turnOpen && !turn.done) bits.push(`<span title="${T("This turn so far", "这一轮已用时间")}">⏱ <span data-since="${esc(turn.start)}">${fmtDur(secsSince(turn.start))}</span></span>`);
    else bits.push(T(`last turn ${turn.ms ? fmtDur(turn.ms / 1000) : ""}`, `上一轮 ${turn.ms ? fmtDur(turn.ms / 1000) : ""}`).trim());
    bits.push(`<span title="${T("Tokens Claude wrote this turn (thinking included)", "这一轮 Claude 输出的 token（含思考）")}">↓ ${fmtTok(turn.tokens)} tokens</span>`);
    if (turn.context) bits.push(`<span title="${T("Context size at its latest reply", "最近一次回复时的上下文大小")}">${T("context", "上下文")} ${fmtTok(turn.context)}</span>`);
  }
  return { lead, cls, bits };
}
// Above the conversation; on a phone a task's window says it in its head instead (phoneStatus).
function peekStatus(m, s, run) {
  if (m.msgs === null || (m === ui.conv && isPhone())) return "";
  const { lead, cls, bits } = peekState(m, s, run);
  return `<div class="pstatus ${cls}"><span class="pdot"></span><span class="plead">${lead}</span><span style="flex:1"></span><span class="pbits">${bits.join(" · ")}</span></div>`;
}
// Claude's own todo list (TodoWrite / TaskCreate), as it last left it.
function peekTodos(m) {
  const td = m.todos;
  if (!td || !td.length) return "";
  const done = td.filter((t) => t.status === "completed").length;
  const cur = td.find((t) => t.status === "in_progress");
  const now = cur ? ` · ${esc(cur.active || cur.text)}` : done === td.length ? T(" · all done", " · 全部完成") : "";
  const mark = { completed: "☑", in_progress: "◐" };
  return `<div class="ptodo">
    <div class="ptodo-head" data-action="ptodo"><span class="pcaret">${m.todoOpen ? "▾" : "▸"}</span> ${T("Claude's todos", "Claude 的待办")} ${done}/${td.length}${now}</div>
    ${m.todoOpen ? `<div class="ptodo-list">${td.map((t) => `<div class="ptodo-item ${esc(t.status)}"><span>${mark[t.status] || "☐"}</span> ${esc(t.text)}</div>`).join("")}</div>` : ""}
  </div>`;
}
// Messages waiting in Claude Code's queue (sent while it was busy, not taken in yet), oldest
// first, just above the reply box: what it will read when this turn ends. Only while the session
// is live and in a turn: a queue never outlives one.
// Under the list, as the terminal shows it under the conversation: a compaction going on (nothing
// of it is in the transcript until it is over: only the PreCompact hook says so, and the session's
// state has not changed since, so its time is when that came), then what waits in the queue.
// (The slot is rewritten only when this HTML changes, which would also reset the queue's scroll:
// its running time is left out of that comparison — see slotSig — and ticks by itself.)
const slotSig = (h) => h.replace(/(data-since="[^"]*">)[^<]*/g, "$1");
function peekQueue(m, s) {
  const q = m.queued;
  const st = liveState(s);
  const compacting = m.live && st === "busy" && s.phase === "compacting"
    ? `<div class="pcompacting"><span class="spin">✻</span> ${T("Compacting the context…", "正在压缩上下文…")}${s.updatedAt
      ? ` <span class="faint" data-since="${esc(s.updatedAt)}">${fmtDur(secsSince(s.updatedAt))}</span>` : ""}</div>` : "";
  if (!m.live || !q || !q.length || (st !== "busy" && st !== "waiting")) return compacting;
  return compacting + `<div class="pqueue">
    <div class="pqueue-head">${T(`Queued · ${q.length} — it reads ${q.length === 1 ? "this" : "these"} when the turn ends`, `排队中 · ${q.length} 条——这一轮结束后它会读到`)}</div>
    ${q.map((x) => `<div class="pqueue-item"><span class="pqueue-text">${esc(x.text)}</span><span class="pqueue-at" data-ago="${esc(x.ts || "")}">${ago(x.ts)}</span></div>`).join("")}
  </div>`;
}
const toolStatus = (m, id) => ((m.items || []).find((x) => x.id === id) || {}).status;
async function loadToolDetail(m, id) {
  const st = toolStatus(m, id);   // before the fetch: a call that ends meanwhile is fetched again
  try { m.details[id] = await apiJSON("peek-tool", { session: m.sid, id }); } catch (e) { m.details[id] = { err: String(e.message || e) }; }
  m.details[id]._st = st;
  if (convOpen(m)) redrawPeek(m);
}
// Running times tick between refreshes without rebuilding the window.
setInterval(() => {
  if (!convTop()) return;
  document.querySelectorAll("#modal [data-since], #tw-conv [data-since], .tp-s [data-since], .tp-p [data-since]").forEach((el) => { el.textContent = fmtDur(secsSince(el.dataset.since)); });
}, 1000);

document.addEventListener("mousedown", (ev) => {
  // Backdrop only: a drag that starts inside the panel (selecting text) must not close it.
  if (ui.finishAsk && ev.target === $("#confirm")) return answerFinishAsk(null);
  if (ui.closeAsk && ev.target === $("#confirm")) return ui.closeAsk.busy ? undefined : endCloseAsk();
  if (ui.orcaAsk && ev.target === $("#confirm")) return closeOrcaAsk();
  if (ui.trustAsk && ev.target === $("#confirm")) return closeTrustAsk();
  if (ui.wtAsk && ev.target === $("#confirm")) return answerWtAsk(false);
  if (ui.modal && ev.target === $("#modal")) closePeek();
  if (ui.drawer && ev.target === $("#drawer")) {   // around a task's window
    if (document.activeElement && document.activeElement.tagName === "SELECT") document.activeElement.blur();   // (render() waits for a dropdown)
    ui.drawer = null; render();
  }
  if (ui.settings && ev.target === $("#settings")) closeSettings();
});

// ------------------------------------------------------------------ context window
// What an ask / todo / "waiting on you" item is about, and where to go next:
// the reply that raised it, the task card, and the sessions that worked on it.
function openContext(kind, ref) {
  ui.modal = { type: "context", kind, task: ref.task, id: ref.id, i: ref.i };
  drawContext();
}
function drawContext() {
  const m = ui.modal;
  const t = taskById(m.task);
  const box = $("#modal");
  if (!t) { closePeek(); return toast(T("That task is gone", "这个任务已经不在了"), true); }
  const ask = m.kind === "ask" ? (t.asks || []).find((a) => a.id === m.id) : null;
  // The reply that raised it, as when the window opened: answered since (here, on a phone, in its
  // session), the board's data no longer carries it (hq board --json), but this window still shows it.
  if (ask && ask.context) m.context = ask.context;
  const askContext = (ask && ask.context) || m.context || "";
  const todo = m.kind === "todo" ? t.todos.find((x) => x.i === m.i) : null;
  const heading = m.kind === "ask" ? `Ask ${esc(m.id)}` : T("Your todo", "你的待办");
  const text = ask ? ask.text : todo ? todo.text : t.waiting_on_me;
  const live = ui.sessions.filter((s) => s.task === t.id);
  const liveIds = new Set(live.map((s) => s.sessionId.slice(0, 8)));
  const past = list(t.sessions).filter((p) => !liveIds.has(String(p).slice(0, 8)));
  const askSession = ask && ask.session ? ui.sessions.find((s) => s.sessionId === ask.session) : null;
  const sessBtn = (sid, label, isLive) =>
    `<button class="btn small" data-action="ctx-peek" data-session="${esc(sid)}">${label}</button>` +
    (isLive ? ` <button class="btn small ghost" data-action="jump" data-session="${esc(sid)}">Jump</button>` : "");
  const origin = !ask ? "" : `<section class="ctx-sec">
      <h4>${T("Where it came from", "从哪里来的")}</h4>
      <div class="meta">${T(`Raised ${ago(ask.ts)}${ask.session ? ` in ${askSession ? `<b>${esc(askSession.title || askSession.project)}</b> (live)` : `session ${esc(ask.session.slice(0, 8))} (ended)`}` : ""}`,
        `${ask.session ? `在${askSession ? ` <b>${esc(askSession.title || askSession.project)}</b>（运行中）` : ` session ${esc(ask.session.slice(0, 8))}（已结束）`}里，` : ""}${ago(ask.ts)}提出`)}</div>
      ${ask.session ? `<div class="row" style="margin:6px 0">${sessBtn(ask.session, T("Open that conversation", "打开那段对话"), Boolean(askSession))}</div>` : ""}
      ${askContext ? `<div class="md quote" data-from="${esc((ask && ask.session) || "")}" data-of="${esc(t.id)}">${markdown(askContext)}</div>`
        : `<div class="empty">${T("The reply that asked this wasn't recorded (asks from before this was added) — open the conversation above.", "提出这个问题的那条回复没有记录下来（这个功能加上之前的 ask）——打开上面的对话看。")}</div>`}
    </section>`;
  box.innerHTML = `<div class="panel" role="dialog" aria-label="${T("Context", "上下文")}">
    <div class="phead">
      <div><div class="meta">${heading} · <span class="chip link" data-action="ctx-goto" data-task="${esc(t.id)}">${esc(t.id)}</span>${esc(t.title)}</div>
        <div class="stitle ctx-title">${esc(text || "")}</div></div>
      <span style="flex:1"></span>
      <button class="btn small" data-action="ctx-goto" data-task="${esc(t.id)}">${T("Show task", "看任务")}</button>
      <button class="btn small" data-action="open" data-path="${esc(t.path)}">${T("Open card", "打开任务卡")}</button>
      <button class="btn small ghost" data-action="close-modal" title="${T("Close (Esc)", "关闭 (Esc)")}">✕</button>
    </div>
    <div class="peek-body">
      ${origin}
      <section class="ctx-sec">
        <h4>${T("Task", "任务")}</h4>
        <div class="meta">${esc(LABEL[t.status] || t.status)} · ${T(`updated ${t.age_days ?? "?"}d ago`, `${t.age_days ?? "?"} 天前更新`)}</div>
        ${t.next ? `<div style="margin-top:4px">${T("Next: ", "下一步：")}${inline(t.next)}</div>` : ""}
        ${t.waiting_on_me ? `<div style="color:var(--amber)">${T("Waiting on you: ", "等你：")}${inline(t.waiting_on_me)}</div>` : ""}
      </section>
      <section class="ctx-sec">
        <h4>${T("Sessions on this task", "这个任务的 session")}</h4>
        ${live.map((s) => `<div class="row ctx-s">${dot(s)}<span>${esc(s.title || s.project)}</span><span class="meta">${statusSpan(s, true)}</span>${sessBtn(s.sessionId, T("Conversation", "对话"), true)}</div>`).join("")}
        ${past.map((p) => `<div class="row ctx-s"><span class="dot"></span><span class="meta">session ${esc(String(p).slice(0, 8))} · ${T("ended", "已结束")}</span>${sessBtn(String(p), T("History", "历史"), false)}</div>`).join("")}
        ${!live.length && !past.length ? `<div class="empty">${T("No session has been bound to this task yet.", "这个任务还没有绑定过 session。")}</div>` : ""}
      </section>
      <section class="ctx-sec">
        <h4>${T("Task card", "任务卡")}</h4>
        <div class="md">${markdown(t.body || "")}</div>
      </section>
    </div>
  </div>`;
  box.hidden = false;
}

// ------------------------------------------------------------------ markdown
// Small and safe: everything is escaped first; only these constructs become markup.
const FILE_EXT = "md|markdown|html?|txt|log|jsonl|json|ya?ml|toml|csv|tsv|xml|pdf|docx?|xlsx?|pptx?|rtf|png|jpe?g|gif|svg|webp|heic|mp4|mov|" +
  "py|sh|swift|js|mjs|ts|tsx|jsx|css|go|java|kt|c|h|cc|cpp|hpp|rs|rb|sql|ipynb|conf|ini|env|patch|diff";
// A file with a known extension (optionally :line[:col]), or an absolute / ~ path of 2+ parts.
const PATH_BODY =
  "(?:~|\\.{1,2})?\\/?(?:[\\w.@+-]+\\/)*[\\w@+-][\\w.@+-]*\\.(?:" + FILE_EXT + ")(?![\\w])(?::\\d+(?::\\d+)?)?" +
  "|(?:~|\\/)(?:[\\w.@+-]+\\/)+[\\w.@+-]*";
const PATH_RE = new RegExp("(^|[\\s(（\\[\"'“‘:：,，])(" + PATH_BODY + ")", "g");
const PATH_WHOLE = new RegExp("^(?:" + PATH_BODY + ")$");
// A URL is ASCII: it ends at the first space, quote, bracket or non-ASCII character (a Chinese
// comma or full-width bracket right after a link must not become part of it).
// printable ASCII except quotes and angle brackets
const URL_CHARS = /\bhttps?:\/\/[\x21\x23-\x26\x28-\x3b\x3d\x3f-\x7e]+/g;
const URL_RE = URL_CHARS;
// In backticks the whole name is given: letters of any script; spaces only in a full path under a
// home or a temporary folder (`/usr/bin/python3 x.py` and `/review a.md` are commands).
const PATH_TICK = new RegExp("^(?:(?:~|\\.{1,2})?\\/)?(?:[^\\s\\/\"'<>|$*?{}();&:,，、→]+\\/)*[^\\s\\/\"'<>|$*?{}();&:,，、→]+\\.(?:" + FILE_EXT + ")(?::\\d+(?::\\d+)?)?$"
  + "|^(?:~|\\/(?:Users|home|private|tmp|var|Volumes))\\/(?:(?!\\s[~\\/])[^\"'<>|$*?{};&:,，、→\\n])+\\.(?:" + FILE_EXT + ")(?::\\d+(?::\\d+)?)?$", "i");
const looksLikePath = (s) => PATH_WHOLE.test(s.trim()) || PATH_TICK.test(s.trim());
// The target of [text](target), when it is a file here: a path, or a file:// address.
function localTarget(raw) {
  let p = raw.trim().replace(/^<(.*)>$/, "$1").replace(/^file:\/\/(?:localhost)?(?=\/)/i, "").replace(/^\/(?=[a-z]:\/)/i, "").replace(/#[^\/]*$/, "");
  try { p = decodeURIComponent(p); } catch (e) { /* as written */ }
  if (!p || /^[a-z][a-z0-9+.-]+:(?!\d)/i.test(p)) return "";   // another scheme (one letter: a Windows drive)
  return /^(?:(~|\.{1,2})?\/|[a-z]:[\\\/])/i.test(p) || looksLikePath(p) ? p : "";
}

function inline(text) {
  const keep = [];
  const hold = (html) => `\u0000${keep.push(html) - 1}\u0000`;
  // A link's text, finished here: nothing in it becomes a link of its own.
  const label = (t) => esc(t).replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>")
    .replace(/\u0000(\d+)\u0000/g, (_, i) => (keep[Number(i)] || "").replace(/<\/?a\b[^>]*>/g, ""));
  let s = String(text);
  // inline code first; a path inside backticks is still clickable
  s = s.replace(/`([^`\n]+)`/g, (_, c) => hold(looksLikePath(c)
    ? `<code><a href="#" data-action="link" data-path="${esc(c.trim())}">${esc(c)}</a></code>`
    : `<code>${esc(c)}</code>`));
  // One pair of brackets in the text ("[QA] PR 3") or in the URL is part of it (comments.py, INLINE_RE).
  s = s.replace(/\[((?:[^\[\]\n]|\[[^\[\]\n]*\])+)\]\((https?:\/\/(?:[^()\s]|\([^()\s]*\))+)\)/g, (_, t, u) =>
    hold(`<a href="${webHref(u)}" data-action="link" data-url="${esc(u)}">${label(t)}</a>`));
  s = s.replace(/\[([^\[\]\n]+)\]\((<[^>\n]+>|(?:[^()\n]|\([^()\n]*\))+)\)/g, (all, t, u) => {
    const p = localTarget(u);
    return p ? hold(`<a href="#" class="path" data-action="link" data-path="${esc(p)}" title="${esc(p)}">${label(t)}</a>`) : all;
  });
  s = s.replace(URL_RE, (u) => {
    // quotes, brackets and sentence punctuation right after a link belong to the sentence
    const trail = (u.match(/[.,;:!?'"<>)\]]+$/) || [""])[0];
    const url = trail ? u.slice(0, -trail.length) : u;
    return hold(`<a href="${webHref(url)}" data-action="link" data-url="${esc(url)}">${esc(url)}</a>`) + esc(trail);
  });
  s = s.replace(PATH_RE, (all, pre, p) => {
    const trail = (p.match(/[.,;:!?]+$/) || [""])[0];
    const path = trail ? p.slice(0, -trail.length) : p;
    if (!path || path === "/" || /^\.+$/.test(path)) return all;
    return pre + hold(`<a href="#" class="path" data-action="link" data-path="${esc(path)}">${esc(path)}</a>`) + trail;
  });
  s = esc(s).replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[Number(i)]);
}

function peekWords(x) {
  const html = markdown(x.text, `${x.role}|${x.ts}`);
  return `<div class="md">${html}</div>${x.role === "assistant" ? openAllButton(html) : ""}`;
}
// A reply that names several files the reading area shows: one button opens them all.
function openAllButton(html) {
  const box = document.createElement("template");
  box.innerHTML = html;
  const paths = [...new Set([...box.content.querySelectorAll('[data-action="link"][data-path]')].map((a) => a.dataset.path))].filter(rdIsDoc);
  // (The same file by its name and by its path counts once.)
  const files = paths.filter((p) => !paths.some((q) => q !== p && q.endsWith("/" + p.replace(/^\.\//, ""))));
  return files.length < 2 || files.length > 8 ? "" : `<button class="btn small ghost open-all" data-action="open-all" data-paths="${esc(JSON.stringify(files))}" title="${esc(files.join("\n"))}">${T(`Open these ${files.length} files`, `打开这 ${files.length} 个文件`)}</button>`;
}
// Where a link was written: the session that said it, its task, the folder it works in.
function linkFrom(el) {
  const m = el.closest("#modal") ? ui.modal : el.closest("#tw-conv") ? ui.conv : null;
  const run = m && m.detail && m.detail.run, job = m && m.detail && m.detail.job;   // a scheduled job's run
  const said = el.closest("[data-from]"), card = el.closest(".card.ask[data-ask]"), a = card && askById(card.dataset.ask);
  const row = el.closest("[data-task]");
  const session = (said && said.dataset.from) || (a && a.session) || (m && (m.sid || m.session)) || (run && run.sessionId) || "";
  const s = session && ui.sessions.find((x) => x.sessionId === session);
  const task = (said && said.dataset.of) || (a && a.id.replace(/\.\d+$/, "")) || (m && m.task) || (s && s.task)
    || (el.closest("#drawer") && ui.drawer !== "@sessions" ? ui.drawer : "") || (row && row.dataset.task) || "";
  return { session, task: taskById(task) ? task : "", cwd: (m && m.cwd) || (s && s.cwd) || (job && job.cwd) || "" };
}
// The file a reply means. It often gives just a name, or a path from a folder the session has left,
// so hq looks through what the session did (hq find-file). "" once it has said it isn't there.
async function locateFile(raw, at, quiet) {
  if (/^(~?\/|[a-z]:[\\/])/i.test(raw)) return raw;   // a full path says where
  let r = null;
  try { r = await apiJSON("find-file", { path: raw, session: at.session, task: at.task, cwd: at.cwd }); }
  catch (e) { return raw; }   // an hq without find-file: as before, from the session's folder
  if (r && r.path) return r.path;
  if (quiet) return "";
  toast(r && r.gone ? T(`${raw} is no longer there — it was ${tildePath(r.gone)}`, `${raw} 已经不在了——它原来在 ${tildePath(r.gone)}`)
    : T(`Can't find ${raw} — not among the files this session worked on, nor in its folders`, `找不到 ${raw}——这个 session 处理过的文件和它的目录里都没有`), true);
  return "";
}

// Code stays code, but a URL inside it can still be clicked. Matched on the raw text, then
// escaped piece by piece, so an escaped quote can't leak into the link.
function linkifyCode(code) {
  let out = "", last = 0;
  for (const m of code.matchAll(URL_CHARS)) {
    const trail = (m[0].match(/[.,;:!?)\]]+$/) || [""])[0];
    const url = trail ? m[0].slice(0, -trail.length) : m[0];
    out += esc(code.slice(last, m.index)) + `<a href="${webHref(url)}" data-action="link" data-url="${esc(url)}">${esc(url)}</a>`;
    last = m.index + url.length;
  }
  return out + esc(code.slice(last));
}

// What a folded hq block says on its one line: how many answers, or which card fields changed.
function hqSummary(lang, items) {
  if (lang === "hq-resolved") return T(`${items.length} answer${items.length === 1 ? "" : "s"}`, `${items.length} 条`);
  const tally = {};
  // The keys as hq's update_lines reads them: any case, a full-width colon, spaces before it.
  for (const i of items) {
    const m = /^([A-Za-z]+)\s*[:：]/.exec(i);
    const k = m ? m[1].toLowerCase() : i.split(/\s/)[0].slice(0, 12);
    tally[k] = (tally[k] || 0) + 1;
  }
  return Object.entries(tally).map(([k, c]) => esc(c > 1 ? `${k} ×${c}` : k)).join(" · ");
}
function hashText(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

// ------------------------------------------------------------------ reply templates
// A fenced block whose language names a template is drawn by the board, not shown as code: the
// writer (the secretary, any session) gives the content, the board owns the HTML. Nothing a model
// writes is ever put on the page as HTML. ```diff / ```patch: a file change, GitHub style.
// ```draft: a message to send, with a copy button.
const TEMPLATES = {
  diff: (code, key) => diffView(code, key),
  patch: (code, key) => diffView(code, key),
  draft: (code, key) => draftView(code, key),
};

// A unified diff (`diff --git`, `---`/`+++`, `@@` hunks; bare +/- lines work too) as one box per
// file: its name and +/− counts, then old and new line numbers beside each line, removals red,
// additions green, the changed words in a paired -/+ line marked. A long run of unchanged lines
// folds to its first and last three; a click unfolds it (ui.diffOpen, by `key`).
const DIFF_FOLD = 8, DIFF_EDGE = 3;
function parseDiff(code) {
  const lines = code.replace(/\n$/, "").split("\n");
  const files = [];
  // `left`: the lines still due in the open hunk ({o, n} from its @@ counts), null outside one
  // or when its header gave no counts. Inside a hunk, "--- x" / "+++ y" are a removed and an
  // added line (an SQL comment, a C ++i), not the next file's header.
  let f = null, on = 0, nn = 0, numbered = false, left = null, inHunk = false;
  const start = (name) => { f = { name, rows: [], add: 0, del: 0 }; files.push(f); numbered = false; inHunk = false; left = null; };
  const strip = (p) => p.replace(/\t.*$/, "").replace(/^"(.*)"$/, "$1").replace(/^[ab]\//, "").trim();
  const due = () => !inHunk || (left && left.o <= 0 && left.n <= 0);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    let m;
    // (A hunk's lines start with " ", "+" or "-": "diff --git" can't be one of them.)
    if ((m = /^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/.exec(l))) { start(m[2]); f.git = true; continue; }
    if (f && f.git && !f.rows.length && /^(index |new file mode|deleted file mode|old mode|new mode|similarity index|rename from|rename to|Binary files)/.test(l)) continue;
    // A header only outside a hunk and when "+++ " follows: "--- x" alone is a removed line "-- x".
    // In a hunk without counts, only when an @@ comes right after the pair.
    if ((due() || (!left && /^@@/.test(lines[i + 2] || ""))) && l.startsWith("--- ") && (lines[i + 1] || "").startsWith("+++ ")) {
      const oldName = strip(l.slice(4)), newName = strip(lines[i + 1].slice(4));
      const name = newName === "/dev/null" ? oldName : newName;
      if (!f || !f.git || f.rows.length) start(name); else f.name = name;
      i++;
      continue;
    }
    // A hunk header; models often leave out the numbers ("@@" or "@@ … @@"): then no line numbers.
    if (/^@@/.test(l)) {
      if (!f) start("");
      m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l);
      numbered = Boolean(m);
      if (m) { on = Number(m[1]); nn = Number(m[3]); left = { o: m[2] === undefined ? 1 : Number(m[2]), n: m[4] === undefined ? 1 : Number(m[4]) }; }
      else left = null;
      inHunk = true;
      f.rows.push({ t: "hunk", text: l });
      continue;
    }
    if (!f) start("");
    const c = l[0], body = l.slice(1);
    if (c === "+") { f.rows.push({ t: "add", n: numbered ? nn++ : "", text: body }); f.add++; if (left) left.n--; }
    else if (c === "-") { f.rows.push({ t: "del", o: numbered ? on++ : "", text: body }); f.del++; if (left) left.o--; }
    else if (c === "\\") f.rows.push({ t: "note", text: l });
    else { f.rows.push({ t: "ctx", o: numbered ? on++ : "", n: numbered ? nn++ : "", text: c === " " ? body : l }); if (left) { left.o--; left.n--; } }
  }
  return files.filter((x) => x.rows.length || x.name);
}
// The words that changed between a removed line and the added line that replaces it: everything
// between their common start and common end.
function diffMark(a, b) {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  // Nothing in common: the whole line changed, and marking all of it says nothing.
  const wrap = (x) => { const mid = x.length - p - s;
    return (p === 0 && s === 0) || mid <= 0 ? esc(x) : esc(x.slice(0, p)) + `<mark>${esc(x.slice(p, p + mid))}</mark>` + esc(x.slice(p + mid)); };
  return [wrap(a), wrap(b)];
}
function diffView(code, key) {
  const files = parseDiff(code);
  if (!files.length) return `<pre><code>${linkifyCode(code.replace(/\n$/, ""))}</code></pre>`;
  return `<div class="diffv">${files.map((f, fi) => {
    const rows = f.rows;
    const html = rows.map((r) => (r.t === "hunk" || r.t === "note" ? null : esc(r.text)));
    // Pair a run of removals with the run of additions right after it, line by line.
    for (let i = 0; i < rows.length;) {
      if (rows[i].t !== "del") { i++; continue; }
      let d = i; while (d < rows.length && rows[d].t === "del") d++;
      let a = d; while (a < rows.length && rows[a].t === "add") a++;
      for (let k = 0; k < Math.min(d - i, a - d); k++) [html[i + k], html[d + k]] = diffMark(rows[i + k].text, rows[d + k].text);
      i = a;
    }
    const line = (r, i) => r.t === "hunk" ? `<tr class="dv-hunk"><td class="ln" colspan="2"></td><td class="dv-c">${esc(r.text)}</td></tr>`
      : r.t === "note" ? `<tr class="dv-note"><td class="ln" colspan="2"></td><td class="dv-c">${esc(r.text)}</td></tr>`
      : `<tr class="dv-${r.t}"><td class="ln">${r.t === "add" ? "" : r.o}</td><td class="ln">${r.t === "del" ? "" : r.n}</td><td class="dv-c"><span class="sg">${{ add: "+", del: "−", ctx: " " }[r.t]}</span>${html[i] || " "}</td></tr>`;
    const out = [];
    for (let i = 0; i < rows.length;) {
      if (rows[i].t !== "ctx") { out.push(line(rows[i], i)); i++; continue; }
      let j = i; while (j < rows.length && rows[j].t === "ctx") j++;
      const k = `${key}|${fi}|${i}`;
      if (j - i > DIFF_FOLD && !ui.diffOpen.has(k)) {
        // The file's first and last runs keep only the edge next to a change. The folded lines are
        // there, hidden: a click shows them in place, whatever window the diff is in.
        const head = i === 0 ? 0 : DIFF_EDGE, tail = j === rows.length ? 0 : DIFF_EDGE;
        for (let x = i; x < i + head; x++) out.push(line(rows[x], x));
        out.push(`<tr class="dv-fold" data-action="diff-unfold" data-key="${esc(k)}"><td class="ln" colspan="2">⋯</td><td class="dv-c">${T(`Show ${j - i - head - tail} unchanged lines`, `展开 ${j - i - head - tail} 行未改动`)}</td></tr>`);
        for (let x = i + head; x < j - tail; x++) out.push(line(rows[x], x).replace("<tr ", '<tr hidden data-folded="1" '));
        for (let x = j - tail; x < j; x++) out.push(line(rows[x], x));
      } else for (let x = i; x < j; x++) out.push(line(rows[x], x));
      i = j;
    }
    const total = f.add + f.del, blocks = 5;
    const green = total ? Math.round((f.add / total) * blocks) : 0;
    const bar = total ? `<span class="dv-bar">${"<i class=a></i>".repeat(green)}${"<i class=d></i>".repeat(blocks - green)}</span>` : "";
    const name = f.name ? (looksLikePath(f.name) || /\//.test(f.name)
      ? `<a href="#" class="dv-name" data-action="link" data-path="${esc(f.name)}" title="${T("Open", "打开")} ${esc(f.name)}">${esc(f.name)}</a>`
      : `<span class="dv-name">${esc(f.name)}</span>`) : `<span class="dv-name dim">${T("Changes", "改动")}</span>`;
    return `<div class="dv-file"><div class="dv-head">${name}<span class="dv-stat"><span class="a">+${f.add}</span> <span class="d">−${f.del}</span>${bar}</span></div>
      <div class="dv-scroll"><table class="dv-t">${out.join("")}</table></div></div>`;
  }).join("")}</div>`;
}

// A message to send: header lines (to / via / subject / cc, in English or Chinese) until a blank
// line, then the message. Copy copies the message alone, as written (Markdown for Zulip and Slack).
const DRAFT_KEYS = { to: "to", "收件人": "to", "发给": "to", via: "via", channel: "via", "渠道": "via",
  subject: "subject", "主题": "subject", "标题": "subject", cc: "cc", "抄送": "cc", bcc: "bcc", "密送": "bcc",
  verdict: "verdict", "结论": "verdict", commit: "commit" };
function draftView(code) {
  const lines = code.replace(/\n$/, "").split("\n");
  const meta = {};
  let i = 0;
  for (; i < lines.length; i++) {
    const m = /^\s*([A-Za-z]+|[一-鿿]{2,3})\s*[:：]\s*(.*)$/.exec(lines[i]);
    const k = m && Object.hasOwn(DRAFT_KEYS, m[1].toLowerCase()) ? DRAFT_KEYS[m[1].toLowerCase()] : null;
    if (!k || (/^(verdict|commit)$/.test(k) && !/^\s*(via|channel|渠道)\s*[:：]\s*github\s*$/im.test(code))) break;   // a review's; else the message's own words
    meta[k] = m[2].trim();
  }
  if (i && i < lines.length && !lines[i].trim()) i++;
  const body = lines.slice(i).join("\n").replace(/^\n+|\s+$/g, "");
  const who = [meta.to && T(`To ${meta.to}`, `发给 ${meta.to}`), meta.cc && T(`cc ${meta.cc}`, `抄送 ${meta.cc}`), meta.bcc && T(`bcc ${meta.bcc}`, `密送 ${meta.bcc}`), meta.via, meta.verdict, meta.commit && meta.commit.slice(0, 9)].filter(Boolean);
  const st = typeof mxBlockState === "function" ? mxBlockState(meta.via, meta.to, meta.subject, body) : "";      // sent, waiting…: see messages.js
  return `<div class="draftv"><div class="df-head"><span class="df-ico">✉</span><b>${T("Draft", "草稿")}</b>${who.length ? `<span class="df-who">${who.map(esc).join(" · ")}</span>` : ""}
      <span class="df-slot" data-via="${esc(meta.via || "")}" data-to="${esc(meta.to || "")}" data-subject="${esc(meta.subject || "")}">${st}</span>
      <button class="btn small" data-action="copy-draft" data-text="${esc(body)}" title="${T("Copy the message (without the header)", "复制消息正文（不含抬头）")}">${T("Copy", "复制")}</button></div>
    ${meta.subject ? `<div class="df-subj">${esc(meta.subject)}</div>` : ""}
    <div class="df-body md">${markdown(body)}</div></div>`;
}

// The text cut at its ``` fences: outside, inside, outside… One of four backticks or more ends only at
// one as long, so what is written about a block, or a draft with code in it, stays whole.
function fenceParts(text) {
  const parts = [""];
  let open = 0;
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) || []) {
    const n = /^`*/.exec(line)[0].length;
    if (n < 3 || (open > 3 && (n < open || line.slice(n).trim()))) { parts[parts.length - 1] += line; continue; }
    open = open ? 0 : n;
    parts.push(line.slice(n));
  }
  return parts;
}
// `scope` names the message the text is from, so a folded block's open state is that message's
// alone: five replies ending in the same one-line `touch` update must not open together.
function markdown(text, scope = "") {
  const out = [];
  const parts = fenceParts(String(text));
  parts.forEach((part, idx) => {
    if (idx % 2 === 1) {                       // fenced code: drop the language tag line
      const nl = part.indexOf("\n");
      const lang = nl >= 0 ? part.slice(0, nl).trim() : "";
      const code = nl >= 0 && !/\s/.test(lang) ? part.slice(nl + 1) : part;
      // HQ's own blocks are for people too: a titled list with live links, not a code box.
      if (lang === "hq-asks" || lang === "hq-resolved" || lang === "hq-update") {
        const items = code.split("\n").map((l) => l.replace(/^\s*(?:[-*]|\d+[.)])\s*/, "").trim()).filter(Boolean);
        const title = { "hq-asks": T("Asked you", "问了你"), "hq-resolved": T("Answers recorded", "已记下回答"), "hq-update": T("Card updated", "任务卡已更新") }[lang];
        const list = `<ul>${items.map((i) => `<li>${inline(i)}</li>`).join("")}</ul>`;
        // Questions stay open: they are what the reader has to act on. Recorded answers and card
        // updates are bookkeeping — folded to one line that says what changed, opened on a click.
        if (lang === "hq-asks") { out.push(`<div class="hqblock ${lang}"><div class="hqb-t">${title}</div>${list}</div>`); return; }
        const key = `${scope}|${lang}|${hashText(code)}`;
        const open = ui.hqOpen.has(key);
        out.push(`<div class="hqblock ${lang} fold ${open ? "open" : ""}"><div class="hqb-t hqb-fold" data-action="hqfold" data-key="${esc(key)}" title="${T("Click to show or hide", "点击展开或收起")}"><span class="pcaret">${open ? "▾" : "▸"}</span> ${title} · ${hqSummary(lang, items)}</div>${list}</div>`);
        return;
      }
      // Own keys only: an inherited one (`constructor`) must never stand in for a template.
      const tpl = Object.hasOwn(TEMPLATES, lang.toLowerCase()) ? TEMPLATES[lang.toLowerCase()] : null;
      if (tpl) { out.push(tpl(code, `${scope}|${lang}|${hashText(code)}`)); return; }
      out.push(`<pre><code>${linkifyCode(code.replace(/\n$/, ""))}</code></pre>`);
      return;
    }
    let list = null, para = [];
    const flushPara = () => { if (para.length) { out.push(`<p>${para.map(inline).join("<br>")}</p>`); para = []; } };
    const flushList = () => { if (list) { out.push(`<${list.tag}>${list.items.join("")}</${list.tag}>`); list = null; } };
    for (const raw of part.split("\n")) {
      const line = raw.replace(/\s+$/, "");
      let m;
      if (!line.trim()) { flushPara(); flushList(); continue; }
      if ((m = line.match(/^(#{1,6})\s+(.*)$/))) { flushPara(); flushList(); out.push(`<h4>${inline(m[2])}</h4>`); continue; }
      if (/^\s*\|.*\|\s*$/.test(line)) {
        flushPara(); flushList();
        if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) continue;  // separator row
        const cells = line.trim().slice(1, -1).split("|").map((c) => `<td>${inline(c.trim())}</td>`).join("");
        const last = out[out.length - 1];
        if (last && last.startsWith("<table>")) out[out.length - 1] = last.replace("</table>", `<tr>${cells}</tr></table>`);
        else out.push(`<table><tr>${cells}</tr></table>`);
        continue;
      }
      if ((m = line.match(/^(\s*)([-*]|\d+[.)])\s+(.*)$/))) {
        flushPara();
        const tag = /\d/.test(m[2]) ? "ol" : "ul";
        if (!list || list.tag !== tag) { flushList(); list = { tag, items: [] }; }
        const box = m[3].match(/^\[([ xX-])\]\s+(.*)$/);   // task-list items
        const body = box ? `<span class="tick">${{ " ": "☐", x: "☑", X: "☑", "-": "⊟" }[box[1]]}</span> ${inline(box[2])}` : inline(m[3]);
        list.items.push(`<li${m[1].length >= 2 ? ' class="sub"' : ""}${box ? ' class="task-li"' : ""}>${body}</li>`);
        continue;
      }
      if ((m = line.match(/^>\s?(.*)$/))) { flushPara(); flushList(); out.push(`<blockquote>${inline(m[1])}</blockquote>`); continue; }
      // An indented line under an item goes on with it (a board answer of several lines).
      if (list && /^\s{2,}\S/.test(line)) {
        list.items[list.items.length - 1] = list.items[list.items.length - 1].replace(/<\/li>$/, `<br>${inline(line.trim())}</li>`);
        continue;
      }
      flushList();
      para.push(line);
    }
    flushPara(); flushList();
  });
  return out.join("");
}

// Bring a task into view: its details open in the drawer, over whichever page is showing, and its
// card — if the page has one — scrolls into view and flashes. A search that hides it is cleared.
function revealTask(id) {
  const t = taskById(id);
  if (!t) return toast(T(`${id} not found`, `找不到 ${id}`), true);
  // The secretary's card isn't in the lists: its window is where it lives.
  if (id === secId()) return openSecretary();
  showInFilter(t);
  openDrawer(id);
}
function showInFilter(t) { if (!taskMatches(t)) ui.filter = $("#search").value = ""; }

// Scrolls a card into view inside its column and flashes it.
function flashCard(node) {
  node.scrollIntoView({ behavior: "smooth", block: "nearest" });
  node.classList.add("flash");
  setTimeout(() => node.classList.remove("flash"), 1400);
}

// Text boxes that may hold several lines grow with what is in them — up to five lines, then
// they scroll (the cap is max-height in CSS). Run after every rebuild too: a box redrawn with a
// three-line draft would otherwise come back one line tall.
function fitGrow(el) {
  // The conversation above a growing reply box shrinks; if it was at the bottom, keep it there.
  const body = el.closest(".panel, .tw-left")?.querySelector(".peek-body");
  const pinned = body && body.scrollHeight - body.scrollTop - body.clientHeight < 12;
  // Empty: one line, whatever the placeholder would wrap to in a narrow column.
  // Measuring collapses the box for a moment, which loses its own scroll: past the five lines it
  // grows to, typing on the last line showed the first ones.
  const top = el.scrollTop;
  if (!el.value) el.style.height = "";
  else { el.style.height = "auto"; el.style.height = el.scrollHeight + 2 + "px"; }
  el.scrollTop = top;
  if (pinned) body.scrollTop = body.scrollHeight;
}
function fitAllGrow(root = document) { root.querySelectorAll("textarea.grow").forEach(fitGrow); }
// Boxes are rebuilt with the rest of the page (every refresh, every new message in Peek), and a
// new box starts scrolled to its top: a draft longer than the five lines a box grows to showed its
// first lines while you typed at its end. These keep each box where it was scrolled, by its key
// and whether it is in the conversation window (a session's box in the Sessions column shares
// its key with the window's reply box).
function textScrolls(root) {
  return [...root.querySelectorAll("textarea[data-key]")].filter((t) => t.scrollTop > 0)
    .map((t) => [t.dataset.key, Boolean(t.closest("#modal")), t.scrollTop]);
}
function restoreTextScrolls(root, saved) {
  for (const [key, inModal, top] of saved) {
    root.querySelectorAll(`textarea[data-key="${CSS.escape(key)}"]`).forEach((t) => {
      if (Boolean(t.closest("#modal")) === inModal) t.scrollTop = top;
    });
  }
}

// The button a two-click confirm is waiting on, and how it is drawn after every rebuild.
// Leaves out `unarmed`, which paintArmed adds to the armed button: with it the second click's key
// differed from the first's, so it armed again instead of acting.
function confirmKey(d) { return Object.keys(d).filter((k) => k !== "confirm" && k !== "unarmed").sort().map((k) => `${k}=${d[k]}`).join("&"); }
// Also disarms: a button in the modal isn't redrawn by render(), so it would stay armed.
function paintArmed() {
  for (const b of document.querySelectorAll("[data-confirm]")) {
    if (ui.armed && confirmKey(b.dataset) === ui.armed) {
      if (!b.classList.contains("armed")) { b.dataset.unarmed = b.innerHTML; b.classList.add("armed"); b.textContent = b.dataset.confirm; }
    } else if (b.classList.contains("armed")) {
      b.classList.remove("armed");
      if (b.dataset.unarmed !== undefined) b.innerHTML = b.dataset.unarmed;
    }
  }
}

// ------------------------------------------------------------------ actions
// ---- images in a message or an ask's note: pasted or dropped, saved to a file, sent as their
// paths (Claude Code reads an image from a path in the prompt). Keyed by session id, or
// "ask:<id>" for an ask's note.
function attachStrip(sid) {
  const list = ui.atts[sid] || [];
  if (!list.length) return "";
  return `<div class="atts">${list.map((a, i) => `<span class="att" title="${esc(a.path)}"><img src="${a.url}" alt="">
      <button class="icon" title="${T("Remove", "移除")}" data-action="att-remove" data-session="${esc(sid)}" data-i="${i}">✕</button></span>`).join("")}</div>`;
}
// A 128×96 JPEG preview of an image, small enough to keep with the drafts.
function thumbnail(dataURL) {
  return new Promise((ok) => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas"); c.width = 128; c.height = 96;
      const k = Math.max(128 / img.width, 96 / img.height), w = img.width * k, h = img.height * k;
      c.getContext("2d").drawImage(img, (128 - w) / 2, (96 - h) / 2, w, h);
      try { ok(c.toDataURL("image/jpeg", 0.75)); } catch (e) { ok(dataURL); }
    };
    img.onerror = () => ok(dataURL);
    img.src = dataURL;
  });
}
function readAsDataURL(file) {
  return new Promise((ok, fail) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = fail; r.readAsDataURL(file); });
}
// ui.attBusy: images still being saved (a large screenshot takes a moment). A Send clicked right
// after the paste waits for them (SENDS): with no words in the box there was nothing to send yet,
// and the click did nothing.
const SENDS = new Set(["send", "tw-send", "card-send", "resolve", "resolve-all"]);
function addImages(sid, files) {
  const p = Promise.resolve(ui.attBusy.get(sid)).then(() => addImages0(sid, files)).finally(() => { if (ui.attBusy.get(sid) === p) ui.attBusy.delete(sid); footSync(); });
  ui.attBusy.set(sid, p);
  footSync();
  return p;
}
async function addImages0(sid, files) {
  let added = 0;
  for (const f of files) {
    if (!f || !/^image\/(png|jpeg|gif|webp)$/.test(f.type)) { toast(T("Only PNG, JPEG, GIF or WebP images", "只支持 PNG、JPEG、GIF 或 WebP 图片"), true); continue; }
    if (f.size > 20 * 1024 * 1024) { toast(T("That image is larger than 20 MB", "这张图片超过 20 MB"), true); continue; }
    try {
      const url = await readAsDataURL(f);
      const saved = await api("saveImage", { data: url });
      // Only a small preview is kept (it is saved with the draft); the full image is the file.
      (ui.atts[sid] = ui.atts[sid] || []).push({ path: saved.path, url: await thumbnail(url) });
      added++;
    } catch (e) { toast(String(e.message || e), true); }
  }
  if (added && sid.startsWith("ask:")) noteFlip(sid.slice(4));   // an image is an answer too
  if (added) { if (!sid.startsWith("ask:")) ui.msgOpen.add(sid); render(); for (const m of convsOf(sid)) drawPeek(false, m); }
}
// On a phone there is nothing to paste or drop a screenshot from: a button picks photos instead
// (Safari hands over a JPEG, even for a HEIC photo).
const PHOTO_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M21 16l-5-5-8 8"/></svg>`;
const photoButton = (sid) => (REMOTE ? `<button class="icon pick-photo" data-action="pick-photo" data-session="${esc(sid)}" title="${T("Add photos", "添加照片")}" aria-label="${T("Add photos", "添加照片")}">${PHOTO_ICON}</button>` : "");
function pickPhotos(sid) {
  let input = $("#photo-input");
  if (!input) {
    input = document.createElement("input");
    Object.assign(input, { type: "file", accept: "image/*", multiple: true, id: "photo-input", hidden: true });
    input.addEventListener("change", () => { const files = [...input.files]; input.value = ""; if (files.length) addImages(input.dataset.sid, files); });
    document.body.appendChild(input);
  }
  input.dataset.sid = sid;
  input.click();
}
document.addEventListener("paste", (ev) => {
  const box = ev.target.closest && ev.target.closest("textarea[data-session], [data-att]");
  if (!box || !ev.clipboardData) return;
  const files = [...ev.clipboardData.items].filter((i) => i.kind === "file" && i.type.startsWith("image/")).map((i) => i.getAsFile());
  if (!files.length) return;     // plain text pastes as usual
  ev.preventDefault();
  addImages(box.dataset.session || box.dataset.att, files);
});
// ⌘V with an image the web view can't read itself (a BMP, which Deskflow puts on the clipboard):
// the Mac app hands it over as a PNG data URL. False when no message box has the focus.
window.pasteImage = (dataURL) => {
  // The project icon window takes it as its picture (icons.js).
  if (ui.modal && ui.modal.type === "picon" && typeof loadIconPicture === "function") {
    fetch(dataURL).then((r) => r.blob()).then((b) => loadIconPicture(new File([b], "pasted.png", { type: b.type })))
      .catch((e) => toast(String(e.message || e), true));
    return true;
  }
  const el = document.activeElement;
  const box = el && el.closest && el.closest("textarea[data-session], [data-att]");
  if (!box) return false;
  fetch(dataURL).then((r) => r.blob())
    .then((b) => addImages(box.dataset.session || box.dataset.att, [new File([b], "pasted.png", { type: b.type })]))
    .catch((e) => toast(String(e.message || e), true));
  return true;
};
document.addEventListener("dragover", (ev) => {
  const zone = !ui.dragging && ev.target.closest && ev.target.closest(".send, .card.ask, .capture, .c-foot");
  if (!zone || !ev.dataTransfer || ![...ev.dataTransfer.types].includes("Files")) return;
  ev.preventDefault();
  zone.classList.add("dropping");
});
document.addEventListener("dragleave", (ev) => {
  const zone = ev.target.closest && ev.target.closest(".send, .card.ask, .capture, .c-foot");
  if (zone) zone.classList.remove("dropping");
});
document.addEventListener("drop", (ev) => {
  const zone = !ui.dragging && ev.target.closest && ev.target.closest(".send, .card.ask, .capture, .c-foot");
  if (!zone || !ev.dataTransfer || !ev.dataTransfer.files.length) return;
  ev.preventDefault();
  zone.classList.remove("dropping");
  const box = zone.querySelector("textarea[data-session], [data-att]");
  if (box) addImages(box.dataset.session || box.dataset.att, [...ev.dataTransfer.files]);
});

// A busy session queues what it is sent; there is no new turn to wait for.
const isBusy = (sid) => liveState(ui.sessions.find((x) => x.sessionId === sid)) === "busy";

// ---- the outbox: a message you send shows at once, under its conversation, and goes out in the
// background, so you can send and move on. One at a time per session: two typed into one terminal
// at once would mix. ui.outbox: sid → [{ id, text, atts, message, preset, state, err, at, sentAt }],
// state "wait" | "sending" | "sent" (delivered; shown until the conversation has it) | "failed"
// (not sent: safe to send again) | "unsure" (typed in, but no turn was seen to start: sending
// again could deliver it twice, so it is never retried by itself). A failed or unsure one holds
// the ones after it until you deal with it: they must not overtake it.

const OB_SENT_MS = 8000;          // a delivered one stays this long unless the conversation shows it first
const OB_TURN_MS = 15000;         // Orca: after a send that started a turn, the next ones queue behind it
const OB_STUCK_MS = 45000;        // no answer from the terminal by then: maybe sent
const obList = (sid) => ui.outbox[sid] || [];
const obTrouble = (sid) => obList(sid).find((x) => x.state === "failed" || x.state === "unsure");
const obNorm = (x) => String(x || "").replace(/\s+/g, " ").trim();
function outboxSave() {
  saveDrafts();
}
function outboxChanged(sid, toBottom) {
  outboxSave();
  render();
  // Not under a scrolling hand or a selection: those wait (redrawPeek), unless it is your own send.
  for (const m of convsOf(sid)) toBottom ? drawPeek(true, m) : redrawPeek(m);
}
// Delivered ones go once the conversation shows them (its last messages, or Claude Code's queue).
function outboxPrune(sid, m) {
  const list = ui.outbox[sid];
  if (!list) return;
  const seen = m ? [...(m.msgs || []).filter((x) => x.role === "user").slice(-6), ...(m.queued || [])].map((x) => obNorm(x.text)) : [];
  const keep = list.filter((x) => x.state !== "sent" || (Date.now() - x.sentAt < OB_SENT_MS
    && !(x.text && seen.some((t) => t.includes(obNorm(x.text).slice(0, 80))))));
  if (keep.length) ui.outbox[sid] = keep; else delete ui.outbox[sid];
}
function outboxAdd(sid, item) {
  (ui.outbox[sid] = ui.outbox[sid] || []).push(Object.assign({ id: ++outboxSeq, state: "wait", at: Date.now() }, item));
  outboxChanged(sid, true);
  pumpOutbox(sid);
}

// The task a message's session is on, and — when it has ended — what resuming it with the message
// takes (resumeFor).
function obTask(sid, task) {
  const s = ui.sessions.find((x) => x.sessionId === sid);
  const id = task || (s && s.task) || (ui.conv && ui.conv.sid === sid && ui.conv.task) || "";
  const back = s ? null : resumeFor(sid, id);
  return { ...(id ? { task: id } : {}), ...(back ? { resume: back } : {}) };
}
// `task`, `back`: its task and what resuming it takes, when the caller worked them out already.
async function send(sid, task, back) {
  const key = "msg:" + sid;
  const text = (ui.drafts[key] || "").trim();
  const images = ui.atts[sid] || [];
  if (!text && !images.length) return;
  // The button is disabled for such a session; this catches a click from a board seconds old.
  if (sid !== SEC && onPrompt(ui.sessions.find((x) => x.sessionId === sid))) return toast(ON_PROMPT(), true);
  const message = [text, ...images.map((a) => a.path)].filter(Boolean).join("\n");
  delete ui.drafts[key];
  delete ui.atts[sid];
  // A watched result put back to be changed is still that result, while its link is in the words.
  const w = ui.wakeDraft[sid];
  delete ui.wakeDraft[sid];
  outboxAdd(sid, { text, atts: images, message, ...(w && text.includes(w.url) ? { watch: w.ids } : {}), ...obTask(sid, task), ...(back ? { resume: back } : {}) });
}
// preset: a message of the secretary window's own ("Write one now", a quick question); the draft
// in the box stays as it is.
function sendSecretary(preset) {
  if (!preset) return send(SEC);
  // A double click: the same question once.
  if (obList(SEC).some((x) => x.preset && x.text === preset && (x.state === "wait" || x.state === "sending"))) return;
  outboxAdd(SEC, { text: preset, atts: [], message: preset, preset: true });
}

async function pumpOutbox(sid) {
  const list = ui.outbox[sid];
  if (!list || list.some((x) => x.state === "sending")) return;
  const head = list.find((x) => x.state !== "sent");
  if (!head || head.state !== "wait") return;
  clearTimeout(ui.obTimer[sid]);
  if (sid === SEC) return pumpSecretary(head);
  const s = ui.sessions.find((x) => x.sessionId === sid);
  if (head.hold) return;   // its Resume waits on a question (drawOrcaAsk)
  if (!s && head.resume) return pumpResume(sid, head);
  // A copy just made (obFollow) is listed in a moment.
  if (!s && Date.now() - ((ui.obNew || {})[sid] || 0) < OB_UP_MS) { ui.obTimer[sid] = setTimeout(async () => { await refresh(); pumpOutbox(sid); }, 2000); return; }
  // A background session takes a message only between turns: wait for this one to end.
  const bg = s && sendExtra(s).bg;
  if (bg && (isBusy(sid) || Date.now() - (ui.obTurn[sid] || 0) < 5000)) { ui.obTimer[sid] = setTimeout(() => pumpOutbox(sid), 3000); return; }
  head.state = "sending";
  outboxChanged(sid);
  try {
    if (!s) throw new Error(T("that session is not running any more", "这个 session 已经不在运行了"));
    if (onPrompt(s)) throw new Error(ON_PROMPT());
    // Terminal and iTerm2 find a busy session themselves after typing (and only then check that a
    // turn started); Orca without the queue flag waits up to 5 s for a turn first.
    const orca = s.terminal && s.terminal.kind === "orca";
    const queued = isBusy(sid) || (orca && Date.now() - (ui.obTurn[sid] || 0) < OB_TURN_MS);
    // A terminal that never answers (a hung osascript, a permission prompt) must not hold this
    // session's messages forever: by then it is "maybe sent", for you to check.
    // (A background one is stopped and resumed for it, which takes longer.)
    const r = await Promise.race([apiObj("send", { session: sid, text: head.message, queue: queued, outbox: true, ...sendExtra(s) }),
      new Promise((ok) => setTimeout(() => ok({ unsure: true, error: bg ? T("no answer about it", "一直没等到结果") : T("no answer from its terminal", "它的终端一直没有回应") }), bg ? OB_RESUME_MS : OB_STUCK_MS))]);
    if (r.session && r.session !== sid) sid = obFollow(sid, r.session);
    if (r.unsure) { head.state = "unsure"; head.err = r.error || ""; }
    else {
      if (s.task) delete ui.history[s.task];   // what it says of this session (an error, its last words) is over
      head.state = "sent"; head.sentAt = Date.now(); head.queued = Boolean(r.queued || queued);
      if (!head.queued) ui.obTurn[sid] = Date.now();
      watchTold(sid, head);
      setTimeout(() => { outboxPrune(sid, convsOf(sid)[0] || null); outboxChanged(sid); }, OB_SENT_MS + 100);
      setTimeout(refresh, 1200);
    }
  } catch (e) {
    head.state = e.lost ? "unsure" : "failed"; head.err = String(e.message || e);
  }
  if (head.state !== "sent") toast(head.state === "unsure" ? T(`Maybe not sent: ${head.err}`, `可能没发出去：${head.err}`) : T(`Not sent: ${head.err}`, `没发出去：${head.err}`), true);
  outboxChanged(sid);
  pumpOutbox(sid);
}
// A message to an ended session: `claude --resume` with it, in the terminal the session last used,
// in the background. The command carries the message (`delivered`), except into a tab Orca wakes
// and resumes by itself, or a session that turns out to be running: then it is sent once the
// session is up. "Delivered" only when the session is seen running; otherwise "maybe", as for any other.
const OB_UP_MS = 60000;
const OB_RESUME_MS = 120000;      // no answer about the resume by then: maybe sent
const ASK_FIRST = () => T("answer the question on screen first, then send again", "先回答屏幕上的问题，再重发");
async function pumpResume(sid, head) {
  const b = head.resume, t = taskById(b.task);
  const end = (state, err) => {
    Object.assign(head, { state, err: err || "" }, state === "sent" ? { sentAt: Date.now() } : {});
    if (state !== "sent") toast(state === "unsure" ? T(`Maybe not sent: ${err}`, `可能没发出去：${err}`) : T(`Not sent: ${err}`, `没发出去：${err}`), true);
    else setTimeout(() => { outboxPrune(sid, convsOf(sid)[0] || null); outboxChanged(sid); }, OB_SENT_MS + 100);
    outboxChanged(sid);
    pumpOutbox(sid);
  };
  head.state = "sending";
  outboxChanged(sid);
  let delivered = false, doubt = "";
  if (!b.done) {
    if (ui.resuming.has(sid)) { head.state = "wait"; ui.obTimer[sid] = setTimeout(() => pumpOutbox(sid), 2000); return; }
    ui.resuming.add(sid);
    try {
      // Each request has its own time limit: the one for the folder's trust waits on you, not on it.
      const r = await startSession("resume", { task: b.task, session: sid, dir: b.dir || (t && launchDir(t)) || "", where: b.place, skip: skipPerms(), name: b.name, focus: false, text: head.message },
        (op, args) => Promise.race([apiObj(op, args), new Promise((ok) => setTimeout(() => ok({ silent: true }), OB_RESUME_MS))]));
      if (r.cancelled) return end("failed", r.busy ? ASK_FIRST() : T("not resumed", "没有恢复"));
      if (r.silent) return end("unsure", T("no answer about resuming it — check its terminal", "一直没等到恢复的结果——去它的终端看一眼"));
      if (r.orcaAsleep) {
        if (questionUp()) return end("failed", ASK_FIRST());
        head.state = "wait"; head.hold = true;
        ui.orcaAsk = { task: b.task, session: sid, dir: b.dir, name: b.name, where: b.place, pick: false, trust: r.answerIn ? "terminal" : "" };
        drawOrcaAsk();
        return outboxChanged(sid);
      }
      if (r.orcaNoTab) return end("failed", r.message || T("Orca couldn't open a tab", "Orca 开不了标签页"));
      // Typed, perhaps: seen running, it went in.
      if (r.unsure) doubt = r.message || " ";
      delivered = r.delivered === true || Boolean(r.unsure);
      if (r.answerIn && !r.running) toast(ANSWER_THERE(r));
    } catch (e) { return end(e.lost ? "unsure" : "failed", String(e.message || e)); } finally { ui.resuming.delete(sid); }
    b.done = true;
  }
  for (const m of convsOf(sid)) if (!m.live) { m.starting = true; m.startedAt = Date.now(); redrawPeek(m); }
  delete ui.history[b.task];
  const until = Date.now() + OB_UP_MS, up = () => ui.sessions.some((x) => x.sessionId === sid);
  while (!up() && Date.now() < until) { await new Promise((ok) => setTimeout(ok, 1500)); if (!up()) await refresh(); }
  if (delivered && up()) { ui.obTurn[sid] = Date.now(); watchTold(sid, head); return end("sent"); }
  if (delivered) return end("unsure", doubt.trim() || T("it hasn't come up yet — check its terminal", "还没看到它起来——去终端看一眼"));
  if (!up()) { delete b.done; return end("failed", T("it didn't come back up", "session 没有恢复起来")); }
  // Up a moment ago: its input box needs one too.
  delete head.resume;
  head.state = "wait";
  outboxChanged(sid);
  ui.obTimer[sid] = setTimeout(() => pumpOutbox(sid), 2500);
}
// Claude Code went on with a message in a copy of the session: the messages, and whatever shows the
// conversation, go over to that one.
function obFollow(from, to) {
  (ui.obNew = ui.obNew || {})[to] = Date.now();
  ui.outbox[to] = [...obList(to), ...obList(from)];
  delete ui.outbox[from];
  // What you were writing to it meanwhile, too.
  if (ui.drafts["msg:" + from]) ui.drafts["msg:" + to] = ui.drafts["msg:" + from];
  delete ui.drafts["msg:" + from];
  for (const box of [ui.atts, ui.wakeDraft]) { if (box[from]) box[to] = box[from]; delete box[from]; }
  for (const [k, v] of ui.kcReply) if (v === from) ui.kcReply.set(k, to);
  if (ui.conv && ui.conv.sid === from) setConv(ui.conv.task, to, { title: ui.conv.title, starting: true, picked: true });
  if (ui.modal && ui.modal.type === "peek" && ui.modal.sid === from) openPeek(to, ui.modal.back, { title: ui.modal.title, starting: true });
  return to;
}
// "Try again" under a session an error stopped: one word is enough for it to go on.
function tryAgain(sid, task) {
  if (obList(sid).length) return;   // (one that failed has its own Send again)
  const text = T("Go on.", "继续");
  outboxAdd(sid, { text, atts: [], message: text, ...obTask(sid, task) });
}
// The message a Resume question held back: sent once the session is up, or (`err`) not sent.
function obHeld(sid, err) {
  const x = obList(sid).find((y) => y.hold);
  if (!x) return;
  delete x.hold;
  if (err) { x.state = "failed"; x.err = err; } else x.resume.done = true;
  outboxChanged(sid);
  if (!err) pumpOutbox(sid);
}
// The secretary answers one message at a time: what you send while it replies waits here and goes
// when it is done.
async function pumpSecretary(head) {
  const free = async () => { try { const st = await apiObj("secretary"); return !(st.running || st.waking); } catch (e) { return true; } };
  const later = () => { ui.obTimer[SEC] = setTimeout(() => pumpOutbox(SEC), 2000); };
  if (!(await free())) return later();
  // (Dropped or put back while it waited: not this one any more.)
  if (!obList(SEC).includes(head) || head.state !== "wait" || obList(SEC).some((x) => x.state === "sending")) return;
  head.state = "sending";
  ui.sending.add(SEC);
  outboxChanged(SEC, true);
  try {
    await api("secretary-send", { text: head.message });
    ui.outbox[SEC] = obList(SEC).filter((x) => x !== head);
    if (!ui.outbox[SEC].length) delete ui.outbox[SEC];
    if (ui.modal && ui.modal.secretary && ui.modal.sec) { ui.modal.sec.running = true; ui.modal.sentMsg = { text: head.message, at: Date.now() }; }
  } catch (e) {
    // A run that started in the meantime (the weekly report): wait for it instead.
    if (!(await free())) { head.state = "wait"; ui.sending.delete(SEC); outboxChanged(SEC); return later(); }
    head.state = "failed"; head.err = String(e.message || e);
    toast(T(`Not sent: ${head.err}`, `没发出去：${head.err}`), true);
  } finally {
    ui.sending.delete(SEC);
  }
  outboxChanged(SEC, true);
  if (ui.modal && ui.modal.secretary) refreshPeek();
  later();   // the next one, once this reply is done
}

// Its buttons: send again, put it back in the box to change it, drop it, or (unsure) say it did
// arrive.
function outboxAct(action, sid, id) {
  const list = obList(sid);
  const x = list.find((y) => String(y.id) === String(id));
  if (!x) return;
  const drop = () => { ui.outbox[sid] = obList(sid).filter((y) => y !== x); if (!ui.outbox[sid].length) delete ui.outbox[sid]; };
  // (Its session has ended since: sending again resumes it.)
  if (action === "ob-retry") { x.state = "wait"; x.err = ""; delete x.hold; delete x.resume; Object.assign(x, obTask(sid, x.task)); }
  else if (action === "ob-ok") drop();
  else if (action === "ob-edit") {
    // The ones waiting behind it come back too, after it: left here they would go out before it.
    const back = [x, ...list.slice(list.indexOf(x) + 1).filter((y) => y.state === "wait" && !y.handed)];
    ui.outbox[sid] = list.filter((y) => !back.includes(y));
    if (!ui.outbox[sid].length) delete ui.outbox[sid];
    const key = "msg:" + sid, cur = (ui.drafts[key] || "").trim();
    ui.drafts[key] = [...back.map((y) => y.text), cur].filter(Boolean).join("\n\n");
    const atts = back.flatMap((y) => y.atts || []);
    // (Another task's result has no link: its id stands for it.)
    const w = back.find((y) => y.watch), link = w && ((/^T-\d+ (T-\d+) /.exec(w.watch[0]) || [])[1] || (w.text.match(/https?:\/\/[^\s，。)）]+/) || [])[0]);
    if (link) ui.wakeDraft[sid] = { ids: w.watch, url: link };
    if (atts.length) ui.atts[sid] = [...atts, ...(ui.atts[sid] || [])];
    if (back.length > 1) toast(T(`Back in the box, with the ${back.length - 1} after it (in order)`, `已放回输入框，后面 ${back.length - 1} 条也一起放回（顺序不变）`));
    // To its conversation, where the box is.
    const here = convsOf(sid).length;
    if (!here) { outboxSave(); render(); pumpOutbox(sid); return sid === SEC ? openSecretary() : openPeek(sid); }
  } else if (action === "ob-drop") {
    const i = list.indexOf(x);
    drop();
    toast(T("Message dropped", "已删除这条消息"), false, x.handed ? undefined : () => {
      const l = ui.outbox[sid] = ui.outbox[sid] || [];
      l.splice(Math.min(i, l.length), 0, x);
      outboxChanged(sid);
    });
  }
  outboxChanged(sid);
  pumpOutbox(sid);
}

function outboxHtml(sid) {
  const list = obList(sid);
  if (!list.length) return "";
  let held = false;
  return `<div class="outbox">${list.map((x) => {
    const waitWord = held ? T("Waits for the one above", "等上一条处理完") : sid === SEC ? T("Sends when it is done replying", "它回完就发") : T("Waiting to send", "等待发送");
    if (x.state === "failed" || x.state === "unsure") held = true;
    const word = { wait: waitWord, sending: x.resume ? T("Resuming it…", "正在恢复…") : T("Sending…", "发送中…"), sent: x.queued ? T("Delivered — queued until its turn ends", "已送达，排队等这一轮结束") : T("Delivered", "已送达"),
                   failed: T("Not sent", "没发出去"), unsure: T("May not have gone in — check its terminal", "可能没提交——去终端看一眼") }[x.state];
    const b = (action, label, title) => `<button class="btn small ${action === "ob-retry" ? "" : "ghost"}" data-action="${action}" data-session="${esc(sid)}" data-id="${x.id}"${title ? ` title="${esc(title)}"` : ""}>${label}</button>`;
    const edit = x.handed ? "" : b("ob-edit", T("Edit", "放回输入框"), T("Put it back in the box to change it (with the ones waiting after it)", "放回输入框里改（后面等着的也一起放回）"));
    const btns = x.state === "failed" ? b("ob-retry", T("Send again", "重发")) + edit + b("ob-drop", T("Drop", "删除"))
      : x.state === "unsure" ? (sid === SEC ? "" : `<button class="btn small" data-action="jump" data-session="${esc(sid)}">${T("Jump", "跳转")}</button>`) + b("ob-ok", T("It arrived", "已收到"), T("It is there: take it off this list", "终端里有：从这里拿掉"))
        + b("ob-retry", T("Send again", "重发"), T("Only if it is not in the terminal — otherwise it gets it twice", "只在终端里没有时才重发——否则它会收到两遍")) + edit
      : x.state === "wait" ? edit + b("ob-drop", T("Drop", "删除"))
      : "";
    const imgs = x.atts && x.atts.length ? `<span class="ob-img">${T(`+${x.atts.length} image${x.atts.length === 1 ? "" : "s"}`, `+${x.atts.length} 张图片`)}</span>` : "";
    return `<div class="ob-item ${x.state}${held && x.state === "wait" ? " held" : ""}">
      <div class="ob-text">${esc(x.text)}${imgs}</div>
      <div class="ob-foot"><span class="ob-state">${x.state === "sending" ? '<span class="ob-spin"></span>' : ""}${word}</span>${x.err ? `<span class="ob-err" title="${esc(x.err)}">${esc(x.err)}</span>` : ""}${btns ? `<span class="ob-btns">${btns}</span>` : ""}</div>
    </div>`;
  }).join("")}</div>`;
}
// A box on a live session's row on its task, to reply without opening Peek: the same message box
// as the Sessions page's and Peek's (one draft, images, the outbox, a busy session's queue). Not
// while that session's asks are open above: the note under them (extraBox) goes with the answers.
// A red (not sent) or amber (maybe not sent) mark on the session's row, so it is seen after the
// window it was sent from has closed.
function outboxMark(sid) {
  const x = obTrouble(sid);
  if (!x) return "";
  return `<span class="ob-mark ${x.state}" title="${esc(x.state === "failed" ? T("A message you sent didn't go out", "你发的一条消息没发出去") : T("A message you sent may not have gone in", "你发的一条消息可能没提交"))}"></span>`;
}

function sendButton(sid, enabled) {
  return photoButton(sid) + `<button class="btn small primary" data-action="send" data-session="${esc(sid)}" title="${T("Send (⌘Enter)", "发送（⌘回车）")}" ${enabled ? "" : "disabled"}>${T("Send", "发送")}</button>`;
}

async function saveField(el) {
  const k = el.dataset.key;
  if (!(k in ui.drafts)) return;
  const t = taskById(el.dataset.task);
  if (t && (t[el.dataset.field] || "") === ui.drafts[k]) { delete ui.drafts[k]; return; }
  const v = ui.drafts[k];
  delete ui.drafts[k];
  await act("set", { task: el.dataset.task, fields: [`${el.dataset.field}=${v}`] }, T("Saved", "已保存"));
}

const NO_EXPAND = "input, textarea, select, label, a, .card, .askgroup, .bsess, .atts, .kc-reply, .approve, .menu";

// Record the answers to a task's asks (the ones shown: ids), then type them into their session as
// one message. An ask with no pick is a Yes: its words, or "as you suggested" when it has none.
// keepExtra: leave the task's shared note for later (All as recommended sends only some asks).
// opt.note ({text, atts}): said after the answers, taken from the asking session's message box —
// where it goes back if they don't get out. opt.push: into the session now, queued if it is busy.
const maybeSent = (s, r) => T(` · may not have gone in to ${s.title || s.project}, check its terminal: ${r.error || ""}`, ` · 可能没提交给 ${s.title || s.project}，去它的终端看一眼：${r.error || ""}`);
async function resolveAll(taskId, ids, keepExtra, opt = {}) {
  const t = taskById(taskId);
  const asks = t ? openAsks(t).filter((a) => ids.includes(a.id) && !ui.resolving.has(a.id)) : [];
  if (!asks.length) return;
  // The note under the asks (extraBox) goes to the one session they all came from, ticked or not.
  if (asks.some((a) => askVerdict(a.id) === "missing")) return;
  const shared = opt.noteTo || groupTarget(asks);
  const extraK = shared && !keepExtra ? extraKey(t) : "", extra = opt.note || (extraK ? takeExtra(extraK) : null);
  const answers = asks.map((a) => ({ a, res: askPick(a.id) || "do", note: answerNote(a.id), pickWas: ui.picks[a.id],
    draft: ui.drafts["note:" + a.id], imgs: ui.atts["ask:" + a.id],
    // Taken now: a refresh during the awaits below can drop the session from ui.sessions.
    target: pushTarget(a), push: Boolean(pushTarget(a)) && (opt.push || wantPush(a) || Boolean(extra)) }));
  for (const x of answers) ui.resolving.add(x.a.id);
  render();
  const done = [];
  try {
    for (const x of answers) {
      try {
        x.made = await answerAsk(x.a, x.res, x.note);
        done.push(x);
        delete ui.picks[x.a.id]; ui.moreRes.delete(x.a.id); delete ui.drafts["push:" + x.a.id];
        if (x.res !== "snooze") { delete ui.drafts["note:" + x.a.id]; delete ui.atts["ask:" + x.a.id]; x.optWas = takeOpt(x.a.id); }
      } catch (e) { toast(`${x.a.id}: ${e.message || e}`, true); }
    }
    if (!done.length) { opt.note ? parkExtra(extra, shared.sessionId) : restoreExtra(extra, extraK); return; }
    let msg = T(`${done.length} answer${done.length === 1 ? "" : "s"} recorded`, `已记下 ${done.length} 个回答`);
    // One message per session (normally the one that asked them all).
    const bySession = new Map();
    for (const x of done.filter((x) => x.push)) {
      const sid = x.target.sessionId;
      bySession.set(sid, (bySession.get(sid) || []).concat([x]));
    }
    const sent = [];
    let unsure = false;
    let noted = !extra;   // the note went out, or was put somewhere to send later
    for (const [sid, xs] of bySession) {
      const s = xs[0].target;
      const also = shared && sid === shared.sessionId ? extra : null;
      if (also) noted = true;
      try {
        for (const x of xs) if (x.res !== "snooze") await api("delivered", { id: x.a.id, session: sid });
        const r = await sendOnce(s, withExtra(pushMessageAll(xs), also), s.state === "busy");
        sent.push(...xs);
        if (r.unsure) { unsure = true; msg += maybeSent(s, r); }
        else msg += ` · ${s.state === "busy" ? T("queued for", "已排队给") : T("sent to", "已发给")} ${s.title || s.project}`;
      } catch (e) {
        for (const x of xs) { try { await api("delivered", { id: x.a.id, session: sid, undo: true }); } catch (e2) { /* best effort */ } }
        msg += T(` · couldn't reach the session (${e.message || e}); it gets the answers with your next message there`, ` · 联系不上 session（${e.message || e}）；你下次给它发消息时会一起带上这些回答`);
        if (also) { parkExtra(also, sid); msg += T(" · your note is in its message box", " · 补充的内容挪到了它的消息框里"); }
      }
    }
    if (!noted) { parkExtra(extra, shared.sessionId); msg += T(" · your note is in its message box", " · 补充的内容挪到了它的消息框里"); }
    toast(msg, unsure, async () => {
      // Reopen everything first, then put the notes back — a refresh in between would prune
      // drafts of asks that are still closed.
      for (const x of done) {
        try {
          if (x.made && x.made.snoozed) await api("snooze", { id: x.a.id, until: "" });
          else { await api("reopen", { id: x.a.id }); await dropMadeTodo(x.made); }
        } catch (e) { toast(String(e.message || e), true); }
      }
      for (const x of done) {
        ui.drafts["note:" + x.a.id] = x.draft || "";
        if (x.imgs) ui.atts["ask:" + x.a.id] = x.imgs;
        if (x.pickWas) ui.picks[x.a.id] = x.pickWas;
        putOpt(x.a.id, x.optWas);
      }
      toast(sent.length ? T("Reopened — the message already sent stays in the session", "已重新打开——已经发出的消息还留在 session 里") : T("Reopened", "已重新打开"));
      refresh();
    });
  } finally {
    try { await refresh(); } finally { for (const x of answers) ui.resolving.delete(x.a.id); render(); }
  }
}

// Which Jump button this was, for the pet's jump log (~/.claude/pet/jumps.jsonl, see `hq jumps`).
function jumpSource(el) {
  if (el.closest("#modal")) return ui.modal && ui.modal.type === "context" ? "board-context" : "board-peek";
  if (el.closest(".tw-acts")) return "board-peek";   // beside the open conversation
  if (el.closest(".bsess")) return "board-card";
  if (el.closest(".session")) return "board-sessions";
  return "board";
}

// Where a click started: one pressed in the drawer and let go outside it (slipping off a button,
// say) is still the drawer's, and a slash-command pick hides its list on mousedown. The ";" list
// and the quick-phrase bar float on the page, outside the drawer, over the box they fill in.
const DRAWER_KEEPERS = "#drawer, #modal, #confirm, #toast, #settings, #slash, #phrasebar, .launch, #reader, #reader-pill, #home-sheet, #unread-pop, .unread-chip, .chg-chip";
let pressedIn = false;
document.addEventListener("mousedown", (ev) => { pressedIn = Boolean(ev.target.closest && ev.target.closest(DRAWER_KEEPERS)); }, true);

// The list of new replies closes on a press anywhere outside it (its chip toggles it). A press,
// not a click: iOS sends no click for a tap on plain text or an empty part of the page.
document.addEventListener("pointerdown", (ev) => {
  // (Not for a button of a phone's top line: redrawn under the finger, it would get no click. They close it.)
  if (ui.unreadPop && !ev.target.closest("#unread-pop, .unread-chip, .chg-chip, #hh button")) { ui.unreadPop = false; render(); }
});
document.addEventListener("click", async (ev) => {
  // The "New session ▾" menu closes on any click outside it. (Not redrawn yet under a button of a
  // phone's sheet: what it does still reads where it is, and redraws or closes the sheet itself.)
  const shut = () => { if (!ev.target.closest(".tw-sheet [data-action]")) render(); };
  if (ui.launchMenu && !ev.target.closest(".launch")) { ui.launchMenu = null; shut(); }
  if (ui.resumeMenu && !ev.target.closest(".rsplit")) { ui.resumeMenu = null; shut(); }
  if (ui.dateMenu && !ev.target.closest(".dsplit")) { ui.dateMenu = ui.parkDay = null; shut(); }
  const el = ev.target.closest("[data-action]");
  // The task drawer closes on a click anywhere outside it — but not one in a dialog or toast over
  // it, one that ends a text selection, or one on a card or button that opens a drawer itself
  // (they switch or toggle it). A target already gone was redrawn under the click: leave it.
  if (ui.drawer && document.contains(ev.target) && !pressedIn
      && !ev.target.closest(DRAWER_KEEPERS)
      && !(el && ["open-task", "open-sessions", "goto", "ctx-goto", "ask-answer"].includes(el.dataset.action))
      && !String(window.getSelection() || "").trim()) {
    ui.drawer = null;
    render();
  }
  // The secretary's menus close on any click but their own button's, or the weekly report's
  // or the scan's switch (you see it flip).
  if (ui.modal && ui.modal.pop && !(el && ["sec-pop", "secretary-reports", "secretary-feed", "secretary-autoclose"].includes(el.dataset.action))) {
    ui.modal.pop = null;
    drawPeek(false);   // (an item clicked in it still acts: its dataset outlives the redraw)
  }
  if (!el || el.tagName === "SELECT") return;
  const d = el.dataset;
  if (ui.twSheet) sheetLeave(el);
  if (ui.homeSheet) homeLeave(el);
  // The reading area's own buttons (reader.js).
  if (d.action.startsWith("rd-") && (await readerAction(d.action, d, ev))) return;
  // Removing or unbinding asks twice: the first click turns the button into a red "Unbind?" for
  // 4 s, the second does it. (WKWebView has no confirm() dialog.)
  if (d.confirm) {
    const key = confirmKey(d);
    if (ui.armed !== key) {
      ui.armed = key;
      clearTimeout(ui.armTimer);
      ui.armTimer = setTimeout(() => { if (ui.armed === key) { ui.armed = null; render(); } }, 4000);
      return render();
    }
    ui.armed = null;
    clearTimeout(ui.armTimer);
  }
  if (SENDS.has(d.action) && ui.attBusy.size) {
    // Its own pictures: the box's session's, and those of the answers going out.
    const sid = d.action === "tw-send" ? (ui.conv || {}).sid : d.session;
    const own = [...ui.attBusy].filter(([k]) => k === sid || (d.action !== "send" && k.startsWith("ask:"))).map(([, p]) => p);
    if (own.length) {
      el.disabled = true;
      el.textContent = T("Adding the picture…", "正在放图片…");
      await Promise.all(own);
      if (d.action === "tw-send" && (ui.drawer !== d.task || (ui.conv || {}).sid !== sid)) return render();   // moved on meanwhile
    }
  }
  switch (d.action) {
    case "resolve": {
      // one answer per ask, even if the button is clicked again while it's being sent
      if (ui.resolving.has(d.id)) return;
      ui.resolving.add(d.id);
      const note = answerNote(d.id);
      const draftNote = ui.drafts["note:" + d.id], imgs = ui.atts["ask:" + d.id], pickWas = ui.picks[d.id];
      // Later leaves the ask open, so a half-written note and its images stay for tomorrow.
      const optWas = d.res !== "snooze" ? takeOpt(d.id) : null;
      if (d.res !== "snooze") { delete ui.drafts["note:" + d.id]; delete ui.atts["ask:" + d.id]; }
      const a = tasks().flatMap((t) => t.asks || []).find((x) => x.id === d.id);
      const target = a && pushTarget(a);
      // The note under a lone ask (extraBox): sent with the answer, ticked or not.
      const extra = d.extra && target ? takeExtra(d.extra) : null;
      if (extra) render();
      const push = Boolean(target) && (wantPush(a) || Boolean(extra));
      delete ui.drafts["push:" + d.id];
      try {
        const made = await answerAsk(a, d.res, note);
        delete ui.picks[d.id]; ui.moreRes.delete(d.id);
        let msg = T(`${d.id} → ${d.res === "todo" ? "@me todo" : d.res}`, `${d.id} → ${(RESOLUTIONS.concat(MORE_RESOLUTIONS).find((r) => r[0] === d.res) || [])[1] || d.res}`);
        let unsure = false;
        if (push) {
          // Mark first: the message starts a turn at once, and that turn's hook must not inject
          // the same answer again. Unmark if the message never got there.
          try {
            // (Later is not an answer: nothing to keep the hook from repeating.)
            if (d.res !== "snooze") await api("delivered", { id: d.id, session: target.sessionId });
            const r = await sendOnce(target, withExtra(pushMessage(a, d.res, note), extra), target.state === "busy");
            unsure = Boolean(r.unsure);
            msg += unsure ? maybeSent(target, r) : ` · ${target.state === "busy" ? T("queued for", "已排队给") : T("sent to", "已发给")} ${target.title || target.project}`;
          } catch (e) {
            try { await api("delivered", { id: d.id, session: target.sessionId, undo: true }); } catch (e2) { /* best effort */ }
            msg += T(` · couldn't reach the session (${e.message || e}); it gets the answer with your next message there`, ` · 联系不上 session（${e.message || e}）；你下次给它发消息时会一起带上这个回答`);
            if (extra) { parkExtra(extra, target.sessionId); msg += T(" · your note is in its message box", " · 补充的内容挪到了它的消息框里"); }
          }
        }
        // Undo reopens the ask; an answer already typed into a session cannot be taken back.
        // Reopen first: a refresh while the ask is still closed would prune the restored note.
        toast(msg, unsure, async () => {
          try {
            if (made && made.snoozed) await api("snooze", { id: d.id, until: "" });
            else { await api("reopen", { id: d.id }); await dropMadeTodo(made); }
            ui.drafts["note:" + d.id] = draftNote || "";
            if (imgs) ui.atts["ask:" + d.id] = imgs;
            if (pickWas) ui.picks[d.id] = pickWas;
            putOpt(d.id, optWas);
            toast(push ? T(`${d.id} reopened — the message already sent stays in the session`, `${d.id} 已重新打开——已经发出的消息还留在 session 里`) : T(`${d.id} reopened`, `${d.id} 已重新打开`));
          } catch (e) { toast(String(e.message || e), true); }
          await refresh();
        });
      } catch (e) {
        // Not answered: the note and images go back where they were.
        if (draftNote) ui.drafts["note:" + d.id] = draftNote;
        if (imgs) ui.atts["ask:" + d.id] = imgs;
        putOpt(d.id, optWas);
        restoreExtra(extra, d.extra);
        toast(String(e.message || e), true);
      }
      try { await refresh(); } finally { ui.resolving.delete(d.id); }
      return;
    }
    case "pick": {
      // ✕ or an answer from ⋯: picked, or back to a plain answer when picked again.
      if (askPick(d.id) === d.res) delete ui.picks[d.id]; else ui.picks[d.id] = d.res;
      if (d.res !== "drop") ui.moreRes.delete(d.id);
      saveDrafts();
      return render();
    }
    case "resolve-all": return resolveAll(d.task, String(d.ids || "").split(" ").filter(Boolean));
    case "opt-pick": {
      const a = askById(d.id), o = askOpts(a);
      if (!o || ui.resolving.has(d.id)) return;
      const i = Number(d.i);
      let p = optPicks(d.id);
      // Several: the first click starts from the recommended ticks, so it doesn't drop them.
      if (o.multi) { if (p === null) p = el.closest("#tw-foot") ? [] : optChosen(a).is.slice(); p = p.includes(i) ? p.filter((x) => x !== i) : p.concat([i]).sort((x, y) => x - y); }
      else p = p && p.includes(i) ? [] : [i];
      ui.drafts["opt:" + d.id] = p.length ? p.join(",") : o.multi ? "-" : "";
      // A pick is an answer to the options: it takes back ✎ None of these (and its words) and a ✕ No.
      if (p.length && optOwn(d.id)) { delete ui.drafts["optown:" + d.id]; delete ui.drafts["note:" + d.id]; }
      delete ui.picks[d.id];
      saveDrafts();
      return render();
    }
    case "card-pick": {
      // A task card's Yes / No: picked, or no pick when clicked again. Needs you shows the same.
      if (ui.picks[d.id] === d.res) delete ui.picks[d.id]; else ui.picks[d.id] = d.res;
      if (d.res !== "drop") ui.moreRes.delete(d.id);
      saveDrafts();
      return render();
    }
    case "card-send": {
      // Exactly the asks the card drew: one that came in while the button was held isn't seen.
      const t = taskById(d.task), ids = String(d.ids || "").split(" ").filter(Boolean);
      const asks = t ? openAsks(t).filter((a) => ids.includes(a.id)) : [];
      if (!asks.length || asks.length !== ids.length || !asks.every(cardReady)) return;
      // The task's shared note (Needs you's ＋ Add a note) isn't on the card: it stays there.
      return resolveAll(t.id, asks.map((a) => a.id), true);
    }
    case "opt-own": case "opt-note": {
      if (d.action === "opt-own") {
        // Closing the box drops what was written in it: what is not shown is not sent.
        if (optOwn(d.id)) { delete ui.drafts["optown:" + d.id]; delete ui.drafts["note:" + d.id]; }
        else { ui.drafts["optown:" + d.id] = "1"; delete ui.picks[d.id]; }
        saveDrafts();
      } else (ui.optNote || (ui.optNote = new Set())).add(d.id);
      const region = el.closest("#modal, #drawer");
      render();
      const box = [...document.querySelectorAll(`textarea[data-key="note:${CSS.escape(d.id)}"]`)].find((x) => x.closest("#modal, #drawer") === region);
      if (box && (d.action === "opt-note" || optOwn(d.id))) box.focus({ preventScroll: true });
      return;
    }
    case "ask-reply": toggleReplyFold(d.id); return render();
    case "tw-tab": return openTaskAt(ui.drawer, d.session);
    case "tw-view": ui.twView = d.v; if (d.v === "conv") ui.convSeen = null; render(); if (ui.conv) drawPeek(true, ui.conv); return;
    case "home-sheet": case "home-find": case "home-review": case "home-task": return homeAction(d);   // home.js
    case "note-send": return captureSubmit();
    case "tw-sheet":
      if (d.v && document.activeElement && document.activeElement.closest("#tw-foot")) document.activeElement.blur();   // its keyboard and quick phrases would cover the sheet
      ui.twSheet = d.v ? `${d.v}|${ui.drawer}` : ""; ui.launchMenu = ui.resumeMenu = ui.dateMenu = ui.parkDay = null; return render();
    case "tw-send":
      ui.footSending = (ui.footSending || 0) + 1;
      footHold();
      try { return await taskSend(d.task); } finally { ui.footSending--; footHold(); }
    case "try-again": return tryAgain(d.session, d.task);
    case "ask-fold": ui.askFold.has(d.task) ? ui.askFold.delete(d.task) : ui.askFold.add(d.task); return render();
    case "ask-rec": {
      const t = taskById(d.task);
      for (const a of t ? dockAsks(t) : []) if (!askGiven(a) && recIdx(a).length) {
        delete ui.drafts["optown:" + a.id];
        ui.drafts["opt:" + a.id] = recIdx(a).join(",");
      }
      saveDrafts();
      return render();
    }
    case "do-todo": return doTodo(d.task, d.text);
    case "tidy-todos": return tidyTodos(d.task);
    case "more-res": ui.moreRes.has(d.id) ? ui.moreRes.delete(d.id) : ui.moreRes.add(d.id); return render();
    case "show-later": ui.showLater.has(d.task) ? ui.showLater.delete(d.task) : ui.showLater.add(d.task); return render();
    case "forget-session": {
      const t = taskById(d.task);
      if (!t) return;
      const before = list(t.sessions);
      const after = before.filter((x) => !d.session.startsWith(String(x)));
      const set = (v) => api("set", { task: d.task, fields: [`sessions=${JSON.stringify(v)}`] });
      try {
        await set(after);
        toast(T("Removed from this task's sessions", "已从这个任务的 session 里移除"), false, async () => { await set(before); delete ui.history[d.task]; await refresh(); });
      } catch (e) { toast(String(e.message || e), true); }
      delete ui.history[d.task];
      if (ui.conv && ui.conv.sid === d.session) ui.conv = null;
      return refresh();
    }
    case "hist-all": ui.histAll.has(d.task) ? ui.histAll.delete(d.task) : ui.histAll.add(d.task); return render();
    case "resume-menu": ui.resumeMenu = ui.resumeMenu === d.key ? null : d.key; ui.launchMenu = null; return render();
    case "orca-ask-cancel": return closeOrcaAsk();
    case "trust-pick": return closeTrustAsk(d.pick);
    case "resume": {
      // Locked while its request is out (waking an Orca tab can take seconds), so a second click
      // can't resume the session twice.
      if (ui.resuming.has(d.session)) return;
      const t = taskById(d.task);
      // A terminal picked (▾, the Orca-failure toast, the sleeping-tab question), or the one the
      // button showed.
      const ok = (k) => k && PLACES[k] && k !== "bg";
      const place = ok(d.where) ? d.where : ok(d.place) ? d.place : resumePlace(historyRow(d.task, d.session) || { sessionId: d.session }).place;
      ui.resumeMenu = null;
      if (ui.orcaAsk) closeOrcaAsk(true);
      if (el.closest("#toast")) $("#toast").hidden = true;
      ui.resuming.add(d.session);
      render();
      let asked = false;
      try {
        const r = await startSession("resume", { task: d.task, session: d.session, dir: d.dir || (t && launchDir(t)) || "", where: place, skip: skipPerms(), name: d.name || "", focus: !stayOnBoard(), closeOrca: d.closeOrca === "1", trust: d.trust || "" });
        const data = `data-task="${esc(d.task)}" data-session="${esc(d.session)}" data-dir="${esc(d.dir || "")}" data-name="${esc(d.name || "")}" data-trust="${r.answerIn ? "terminal" : ""}"`;
        if (r.cancelled) {
          asked = true;
          obHeld(d.session, r.busy ? ASK_FIRST() : T("not resumed", "没有恢复"));
        } else if (r.orcaAsleep) {
          asked = true;
          // One question at a time: the finish question is up — this waits for it.
          if (ui.finishAsk || ui.closeAsk || ui.trustAsk || ui.wtAsk) toast(T("Answer the question on screen first, then Resume again", "先回答屏幕上的问题，再点 Resume"), true), obHeld(d.session, ASK_FIRST());
          else { ui.orcaAsk = { task: d.task, session: d.session, dir: d.dir || "", name: d.name || "", where: place, pick: d.pick === "1", trust: r.answerIn ? "terminal" : "" }; drawOrcaAsk(); }
        } else if (r.orcaNoTab) {
          obHeld(d.session, r.message || T("Orca couldn't open a tab", "Orca 开不了标签页"));
          // Orca made no tab, so nothing was typed anywhere: the same Resume in each other
          // terminal, one click away. (Only for this failure: after one that may have typed the
          // command into a tab, another terminal would run the session twice.)
          toastWith(r.message || T("Orca couldn't open a tab", "Orca 开不了标签页"), `<span class="row">${Object.entries(PLACES).filter(([k]) => k !== "orca" && k !== "bg").map(([k, v]) =>
            `<button class="btn small" data-action="resume" ${data} data-where="${k}" data-pick="1">${T(`Resume in ${esc(v)}`, `改在 ${esc(v)} 续上`)}</button>`).join("")}</span>`);
        } else {
          if (d.pick === "1") rememberResume(d.session, place);
          const tab = r.reused || r.woke ? T(`its old ${PLACES[place]} tab`, `原来的 ${PLACES[place]} 标签页`) : PLACES[place];
          toast(r.answerIn ? ANSWER_THERE(r) : stayOnBoard() ? T(`Resumed in ${tab} — bound to ${d.task}; carry on here`, `已在${tab}里续上——绑定到 ${d.task}；在这里接着干`) : T(`Resuming it in ${tab} — bound to ${d.task}`, `正在${tab}里续上——绑定到 ${d.task}`));
          stayWith(d.session, d.name, d.task);
          obHeld(d.session);
        }
      } catch (e) { toast(String(e.message || e), true); obHeld(d.session, String(e.message || e)); } finally { ui.resuming.delete(d.session); }
      // Nothing was done while a question is up: its row stays as it is behind it.
      if (!asked) delete ui.history[d.task];
      render();
      if (!asked) setTimeout(() => refresh(), 2500);
      return;
    }
    case "todo": return changeTodo(d.task, Number(d.i), d.state, d.from, d.text || "");
    case "date-menu": {
      ui.dateMenu = ui.dateMenu === d.key ? null : d.key; ui.parkDay = null;
      render();
      const m = document.querySelector(".dsplit .menu");
      return m && m.scrollIntoView({ block: "nearest" });
    }
    case "wt-open": case "wt-look": case "wt-fold": case "wt-back": case "wt-list": case "wt-sure": case "wt-go": case "wt-keep": case "wt-unkeep":
    case "wt-fine-ask": case "wt-fine": case "wt-restore": case "wt-ask-keep": case "wt-ask-go": return wtClick(d);
    case "date-pick": return pickDate(d);
    case "split-todo": return splitTodo(d);
    case "wait-todos": ui.waitTodos = !ui.waitTodos; return render();
    case "chose-ok": return choseSet(d.key, true);
    case "chose-edit": {
      ui.choseEdit = ui.choseEdit === d.key ? null : d.key;
      render();
      const box = document.querySelector(`[data-key="${CSS.escape("chose:" + d.key)}"]`);
      return box && box.focus();
    }
    case "chose-send": return choseSend(d.key);
    case "chose-all": ui.choseAll = !ui.choseAll; return render();
    case "later-todos": ui.laterTodos = !ui.laterTodos; return render();
    case "watch-add": return watchAdd(d.task);
    case "spin-off": return spinOff(d.task);
    case "watch-drop": return act("watch", { action: "drop", task: d.task, url: d.url }, T("Not watched any more", "不盯了"));
    case "watch-seen": return act("watch", { action: "seen", ids: [d.id] }, T("Still waiting: HQ goes on looking", "接着等，有新的再告诉你"));
    case "watch-wake": return watchWake(d.task, d.key);
    case "wrap-close": return setStatus(d.task, "done");
    case "close-left": return askClose(d.task, "");
    case "close-pick": return pickClose(d.k, d.key);
    case "close-all": return pickClose(d.k);
    case "close-cancel": return endCloseAsk();
    case "close-go": return doClose();
    case "undo-todo": return undoTodo(d.task, Number(d.i));
    case "undo-toast": {
      const fn = ui.undoFn;
      ui.undoFn = null;
      $("#toast").hidden = true;
      return fn && fn();
    }
    case "clear-waiting": {
      const prev = (taskById(d.task) || {}).waiting_on_me || "";
      try {
        await api("set", { task: d.task, fields: ["waiting_on_me="] });
        toast(T("Marked handled", "已标为处理好"), false, () => act("set", { task: d.task, fields: [`waiting_on_me=${prev}`] }, T("Undone", "已撤销")));
      } catch (e) { toast(String(e.message || e), true); }
      return refresh();
    }
    case "ask-answer": {
      // Open the task with its questions on top, at this one, its note box ready to type in —
      // unless the click ended a text selection (copying the question).
      if (el.tagName !== "BUTTON" && String(window.getSelection() || "").trim()) return;
      ui.askFold.delete(d.task);
      const a = d.id && askById(d.id), s = a && liveFor(d.task).find((x) => x.sessionId === a.session);
      if (s) openTaskAt(d.task, s.sessionId); else openDrawer(d.task);
      const box = d.id && (document.querySelector(`#tw-foot [data-key="${CSS.escape("note:" + d.id)}"]`) || document.querySelector(`#tw-foot [data-ask="${CSS.escape(d.id)}"]`));
      if (box) { box.scrollIntoView({ block: "center" }); if (box.tagName === "TEXTAREA") box.focus({ preventScroll: true }); }
      return;
    }
    case "open-task":
      // Only a click on the card itself opens it — not one in a box or on a label, or one that
      // ends a text selection. A second click on the open one closes the drawer.
      if (ev.target !== el && ev.target.closest(NO_EXPAND)) return;
      if (String(window.getSelection() || "").trim()) return;
      if (ui.drawer === d.task) { ui.drawer = null; return render(); }
      return openDrawer(d.task);
    case "drawer-close": ui.drawer = null; return render();
    case "unread-pop": ui.unreadPop = ui.unreadPop !== true; return render();
    case "chg-pop": ui.unreadPop = ui.unreadPop === "cards" ? false : "cards"; return render();
    case "chg-go": ui.unreadPop = false; return revealTask(d.task);
    case "unread-go": return unreadGo(d.session);
    case "open-sessions": ui.drawer = ui.drawer === "@sessions" ? null : "@sessions"; return render();
    case "drawer-status": {
      // The lit button is where the task is, not a status to save: in Needs you only because of an
      // ask or a waiting session, saving waiting-on-me would lose a Blocked for good (as a drag
      // within its own column changes nothing). Neither does the status it already has.
      const t = taskById(d.task);
      ui.statusMore = null;
      if (!t) return render();
      if (d.on || t.status === d.s) {
        const ln = lane(t), why = isOpen(t) && LANE_OF_STATUS[t.status] !== ln ? laneWhy(t, ln) : "";
        if (why) toast(T(`${t.id} stays in ${LANE_NAME[ln]}: ${why}`, `${t.id} 留在「${LANE_NAME[ln]}」：${why}`));
        return render();
      }
      return setStatus(d.task, d.s);
    }
    case "status-more": ui.statusMore = ui.statusMore === d.task ? null : d.task; return render();
    case "launch-menu": ui.launchMenu = ui.launchMenu === d.task ? null : d.task; ui.resumeMenu = null; return render();
    case "goto": return revealTask(d.task);
    case "sec-goto":
      // Checked before the window closes: a wrong id mustn't cost you the chat; its own card is this window.
      if (!taskById(d.task)) return toast(T(`${d.task} not found`, `找不到 ${d.task}`), true);
      if (d.task === secId()) return;
      closePeek(); return revealTask(d.task);   // the secretary's window would cover the drawer
    case "sec-side": toggleSide(d.sec); return drawPeek(false);
    case "sec-watch-full": {
      // By the line's text, not its place: polling may have rewritten the list since it was drawn.
      const l = d.line;
      if (!ui.modal || l === undefined || String(window.getSelection() || "").trim()) return;
      const f = ui.modal.watchFull || (ui.modal.watchFull = new Set());
      if (f.has(l)) f.delete(l); else f.add(l);
      return drawPeek(false);
    }
    case "note-move": return noteMove(d.id, JSON.parse(d.dest));
    case "note-to-task": {
      // What the picker shows, preselected or chosen.
      const sel = el.closest(".qnote-pick") && el.closest(".qnote-pick").querySelector("select");
      const task = (sel && sel.value) || ui.drafts["note-pick:" + d.id];
      if (task) { delete ui.drafts["note-pick:" + d.id]; return noteMove(d.id, { kind: d.kind, task }); }
      return;
    }
    case "note-change": ui.noteOpen.has(d.id) ? ui.noteOpen.delete(d.id) : ui.noteOpen.add(d.id); return render();
    case "note-skips": ui.showSkips = !ui.showSkips; return render();
    case "note-drop": return act("note-drop", { id: d.id }, T("Deleted — Restore brings it back", "已删掉——点恢复可以找回"));
    case "note-restore": return act("note-restore", { id: d.id }, T("Restored", "已恢复"));
    // On a phone the terminal is out of reach: its conversation, here, is the way in.
    case "jump": return REMOTE ? openPeek(d.session) : act("jump", { session: d.session, bg: bgOf(d.session), from: jumpSource(el), view: ui.mode });
    case "pair-paste": return pairFromLink(($("#pair-link") || {}).value);
    case "pick-photo": return pickPhotos(d.session);
    case "remote-pair":
      try { ui.remotePair = Object.assign(await apiObj("remote-pair", { via: d.via || "" }), { at: Date.now(), via: d.via || "" }); } catch (e) { toast(String(e.message || e), true); }
      loadRemote(true);
      return renderSettings();
    case "remote-pair-close": {
      // A code hidden unused is cancelled: nothing left waiting for someone to guess it.
      const id = ui.remotePair && ui.remotePair.id;
      ui.remotePair = null;
      if (id) { try { ui.remoteSt = await apiObj("remote-revoke", { id }); } catch (e) { /* lapses anyway */ } }
      return renderSettings();
    }
    case "remote-revoke":
      try { ui.remoteSt = await apiObj("remote-revoke", { id: d.id }); } catch (e) { toast(String(e.message || e), true); }
      return renderSettings();
    case "remote-forget":
      setRemoteToken("");
      ui.settings = false;
      render();
      return showPairing("");
    case "decide": {
      if (d.behavior === "allow" && !(ui.allowArmed && ui.allowArmed.ask === d.ask)) {
        clearTimeout(ui.allowArmed && ui.allowArmed.timer);
        // (Peek shows the box too: qaRedraw draws it there as well.)
        ui.allowArmed = { ask: d.ask, timer: setTimeout(() => { ui.allowArmed = null; qaRedraw(); }, 6000) };
        return qaRedraw();
      }
      clearTimeout(ui.allowArmed && ui.allowArmed.timer);
      ui.allowArmed = null;
      return act("decide", { session: d.session, ask: d.ask, behavior: d.behavior },
                 d.behavior === "allow" ? T("Allowed", "已允许") : T("Denied", "已拒绝"));
    }
    case "unbind":
      if (ui.conv && ui.conv.sid === d.session) ui.conv.picked = false;   // the window turns to another
      return act("unbind", { session: d.session }, T("Unbound", "已解绑"));
    // Markdown and text files open in the reading area (reader.js); its "Open in editor" edits them.
    case "open": return rdIsDoc(d.path) ? openDoc(d.path, "") : act("open", { path: d.path });
    case "send": {
      const had = (ui.drafts["msg:" + d.session] || "").trim() || (ui.atts[d.session] || []).length;
      send(d.session);   // takes the draft before its first await, unless it refused
      const took = had && !(ui.drafts["msg:" + d.session] || "").trim() && !(ui.atts[d.session] || []).length;
      if (took && el.closest(".kc-reply")) { kcReplyClose(d.session); render(); }
      return;
    }
    case "ob-retry": case "ob-edit": case "ob-drop": case "ob-ok": return outboxAct(d.action, d.session, d.id);
    case "peek":
      // A session line or its last words: selecting text there to copy it is not a click.
      if (el.tagName !== "BUTTON" && String(window.getSelection() || "").trim()) return;
      return openPeek(d.session);
    case "att-remove":
      (ui.atts[d.session] || []).splice(Number(d.i), 1);
      render();
      for (const m of convsOf(d.session)) drawPeek(false, m);
      return;
    case "ask-extra": {
      const k = "extra:" + d.task;
      if (extraShown({ id: d.task })) { takeExtra(k); return render(); }
      // Needs you and the drawer can both show the task's asks: focus the box where you clicked.
      const region = el.closest("#drawer, #modal");
      ui.extraOpen.add(d.task);
      render();
      const ta = [...document.querySelectorAll(`textarea[data-key="${CSS.escape(k)}"]`)].find((x) => x.closest("#drawer, #modal") === region);
      if (ta) ta.focus();
      return;
    }
    case "kc-reply": {
      const sid = d.session;
      // Closing it keeps what was written: the same draft is in the drawer's and Peek's box.
      if (kcReplyOn({ id: d.task })) { ui.kcReply.delete(d.task); return render(); }
      ui.kcReply.set(d.task, sid);
      render();
      const ta = document.querySelector(`.kc-reply textarea[data-key="msg:${CSS.escape(sid)}"]`);
      if (ta) ta.focus();
      return;
    }
    case "toggle-msg": {
      if (ui.msgOpen.has(d.session)) { ui.msgOpen.delete(d.session); delete ui.drafts["msg:" + d.session]; return render(); }
      ui.msgOpen.add(d.session);
      render();
      const ta = document.querySelector(`textarea[data-key="msg:${CSS.escape(d.session)}"]`);
      if (ta) ta.focus();
      return;
    }
    case "ctx": return openContext(d.kind, { task: d.task, id: d.id, i: Number(d.i) });
    case "ctx-peek": return openPeek(d.session, ui.modal);
    case "modal-back": {
      const back = ui.modal && ui.modal.back;
      if (!back) return closePeek();
      ui.modal = back;
      return back.type === "context" ? drawContext() : drawPeek(true);
    }
    case "ctx-goto": closePeek(); return revealTask(d.task);
    case "close-modal": return closePeek();
    case "open-secretary": return openSecretary();
    case "secretary-setup": return setupSecretary();
    case "secretary-reports":
      try { ui.secretary = await apiObj("secretary-reports", { on: d.on === "1" }); }
      catch (e) { return toast(String(e.message || e), true); }
      if (ui.modal && ui.modal.secretary) { ui.modal.sec = ui.secretary; drawPeek(false); }
      return toast(d.on === "1" ? T("Weekly report on", "周报已开启") : T("Weekly report off", "周报已关闭"));
    case "secretary-feed":
    case "secretary-feed-now":
      try { ui.secretary = await apiObj(d.action, { on: d.on === "1" }); }
      catch (e) { return toast(String(e.message || e), true); }
      if (ui.modal && ui.modal.secretary) { ui.modal.sec = ui.secretary; drawPeek(false); }
      return toast(d.action === "secretary-feed-now" ? T("Scanning…", "正在扫描…") : d.on === "1" ? T("Scan on", "扫描已开启") : T("Scan off", "扫描已关闭"));
    case "secretary-autoclose":
    case "secretary-autoclose-now":
      try { ui.secretary = await apiObj(d.action, { on: d.on === "1" }); }
      catch (e) { return toast(String(e.message || e), true); }
      if (ui.modal && ui.modal.secretary) { ui.modal.sec = ui.secretary; drawPeek(false); }
      return toast(d.action === "secretary-autoclose-now" ? T("Checking…", "正在检查…") : d.on === "1" ? T("Auto-tick on", "自动勾选已开启") : T("Auto-tick off", "自动勾选已关闭"));
    case "secretary-report-now":
      return sendSecretary(T("Write this week's report now (hq report weekly, then hq report keep).", "现在写本周的周报（hq report weekly，写完 hq report keep）。"));
    case "secretary-stop":
      try { await api("secretary-stop"); toast(T("Stopping…", "正在停止…")); } catch (e) { toast(String(e.message || e), true); }
      return refreshPeek();
    case "sec-pop":
      if (ui.modal) { ui.modal.pop = ui.modal.pop === d.pop ? null : d.pop; drawPeek(false); }
      return;
    case "sec-watch":
      if (ui.modal) { ui.modal.watchOpen = !ui.modal.watchOpen; drawPeek(false); }
      return;
    case "sec-quick":
      if (d.text) return sendSecretary(d.text);
      if (!(ui.drafts["msg:" + SEC] || "").trim()) { ui.drafts["msg:" + SEC] = d.fill || ""; saveDrafts(); }
      drawPeek(false);
      { const ta = document.querySelector(`#modal textarea[data-key="msg:${SEC}"]`); if (ta) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } }
      return;
    case "sec-copy": {
      const c = ui.modal && ui.modal.chat && ui.modal.chat[Number(d.i)];
      if (c) await copyText(c.text, T("Message copied", "已复制消息"));
      return;
    }
    case "copy-msg": {
      const c = convOf(el), m = c && c.msgs && c.msgs[Number(d.i)];
      if (m) await copyText(m.text, T("Message copied", "已复制消息"));
      return;
    }
    case "ptool": {
      const m = convOf(el);
      if (!m || String(window.getSelection() || "").trim()) return;   // ended a text selection
      if (m.openTools.has(d.id)) { m.openTools.delete(d.id); return drawPeek(false, m); }
      m.openTools.add(d.id);
      drawPeek(false, m);
      const had = m.details[d.id];   // fetched while it ran, or failed: fetch it again
      if (!had || had.err || had._st !== toolStatus(m, d.id)) loadToolDetail(m, d.id);
      return;
    }
    case "hqfold": {
      // Toggled in place: a redraw would rebuild the conversation (and lose a text selection).
      if (String(window.getSelection() || "").trim()) return;
      const open = !ui.hqOpen.has(d.key);
      open ? ui.hqOpen.add(d.key) : ui.hqOpen.delete(d.key);
      const box = el.closest(".hqblock");
      box.classList.toggle("open", open);
      el.querySelector(".pcaret").textContent = open ? "▾" : "▸";
      return;
    }
    case "pgroup": {
      const m = convOf(el);
      if (!m || String(window.getSelection() || "").trim()) return;
      m.openGroups.has(d.key) ? m.openGroups.delete(d.key) : m.openGroups.add(d.key);
      return drawPeek(false, m);
    }
    case "ptodo": {
      const m = convOf(el);
      if (m) { m.todoOpen = !m.todoOpen; drawPeek(false, m); }
      return;
    }
    case "tool-full": {
      const m = convOf(el);
      if (m) { m.fullTools.add(`${d.id}|${d.which}`); drawPeek(false, m); }
      return;
    }
    case "copy-tool": {
      const m = convOf(el), t = m && m.details[d.id];
      if (t) await copyText(d.which === "in" ? t.input : t.output, d.which === "in" ? T("Input copied", "已复制输入") : T("Output copied", "已复制输出"));
      return;
    }
    case "copy-all": {
      const m = convOf(el);
      if (m && m.secretary) {
        await copyText((m.chat || []).map((c) => `${c.who === "you" ? T("You", "你") : T("Secretary", "秘书")}:\n${c.text}`).join("\n\n"), T("Conversation copied", "已复制对话"));
        return;
      }
      if (m && m.msgs) await copyText(m.msgs.map((x) => `${x.role === "user" ? "You" : "Claude"}:\n${x.text}`).join("\n\n"), T("Conversation copied", "已复制对话"));
      return;
    }
    case "link":
      ev.preventDefault();
      if (d.url) return act2("openURL", { url: d.url });
      // A path in a document is relative to the document's folder; elsewhere, to the session's.
      const inReader = Boolean(el.closest("#reader")) && rdCur();
      const at = inReader ? { cwd: rdDir(rdCur().path) } : linkFrom(el);
      const path = d.path && !inReader ? await locateFile(d.path, at) : d.path;
      const cwd = at.cwd;
      // From a document: in place of it, unless ⌘ asks for a new tab.
      if (path && rdIsDoc(path)) return openDoc(path, cwd, { inPlace: Boolean(inReader) && !ev.metaKey });
      if (path) return act2("openPath", { path, cwd });
      return;
    case "diff-unfold": {
      // In place, like hqfold: the diff can be in any window (Peek, a plan, a job run, a document).
      ui.diffOpen.add(d.key);
      let r = el.nextElementSibling;
      while (r && r.dataset.folded) { r.hidden = false; delete r.dataset.folded; r = r.nextElementSibling; }
      el.remove();
      return;
    }
    case "open-all": {
      const at = linkFrom(el), names = JSON.parse(d.paths || "[]");
      return openAll(names, at);
    }
    case "copy-draft": return copyText(d.text || "", T("Draft copied", "已复制草稿"));
    case "toggle-add": {
      const key = `${d.task}:${d.what}`;
      ui.adding.has(key) ? ui.adding.delete(key) : ui.adding.add(key);
      render();
      const focus = { todo: "addtodo", log: "log", watch: "addwatch", spin: "spin" }[d.what];
      const el = focus && document.querySelector(`[data-key="${CSS.escape(focus + ":" + d.task)}"]`);
      if (el) el.focus();
      return;
    }
    case "save-field": {
      const key = `${d.field}:${d.task}`;
      const v = ui.drafts[key] ?? "";
      delete ui.drafts[key];
      ui.adding.delete(`${d.task}:${d.field}`);
      return act("set", { task: d.task, fields: [`${d.field}=${v}`] }, T("Saved", "已保存"));
    }
    case "cancel-field": delete ui.drafts[`${d.field}:${d.task}`]; ui.adding.delete(`${d.task}:${d.field}`); return render();
    case "add-todo": {
      const key = "addtodo:" + d.task;
      const text = (ui.drafts[key] || "").trim();
      if (!text) return;
      delete ui.drafts[key];
      return act("addtodo", { task: d.task, text }, T("Todo added", "待办已添加"));
    }
    case "bind-pick": {
      const sid = ui.drafts["bindpick:" + d.task];
      if (!sid) return toast(T("Choose a session first", "先选一个 session"), true);
      delete ui.drafts["bindpick:" + d.task];
      ui.adding.delete(`${d.task}:bind`);
      return act("bind", { task: d.task, session: sid }, T("Bound — the session learns the task on its next message", "已绑定——session 收到下一条消息时会知道这个任务"));
    }
    case "add-log": {
      const key = "log:" + d.task;
      const text = (ui.drafts[key] || "").trim().replace(/\s*\n+\s*/g, " ");
      if (!text) return;
      delete ui.drafts[key];
      ui.adding.delete(`${d.task}:log`);
      return act("log", { task: d.task, message: text }, T("Note saved", "备注已保存"));
    }
    case "claude-todos-toggle":
      ui.claudeOpen.has(d.task) ? ui.claudeOpen.delete(d.task) : ui.claudeOpen.add(d.task);
      savePref("hq-claude-todos-open", JSON.stringify([...ui.claudeOpen]));
      return render();
    case "ref-more": ui.refMore.has(d.group) ? ui.refMore.delete(d.group) : ui.refMore.add(d.group); return render();
    case "done-toggle": ui.doneOpen.has(d.task) ? ui.doneOpen.delete(d.task) : ui.doneOpen.add(d.task); return render();
    case "log-all": ui.logAll.has(d.task) ? ui.logAll.delete(d.task) : ui.logAll.add(d.task); return render();
    case "toggle-res": ui.resOpen.has(d.task) ? ui.resOpen.delete(d.task) : ui.resOpen.add(d.task); return render();
    case "add-ref": {
      const key = "addref:" + d.task;
      const text = (ui.drafts[key] || "").trim();
      if (!text) return;
      delete ui.drafts[key];
      // Added by hand: a key link, kept on the card even when it is a build or a comment.
      return act("ref", { action: "pin", task: d.task, ref: text }, T("Added", "已添加"));
    }
    case "ref-pin": return act("ref", { action: "pin", task: d.task, ref: d.ref }, T("Kept on the card", "已留在卡上"));
    case "continue": {
      try {
        const out = JSON.parse(await api("continue", { task: d.task }));
        ui.drawer = out.to;
        toast(T(`Continued in ${out.to}`, `已续到 ${out.to}`) + (out.asks && out.asks.length ? T(` — ${out.asks.length} open ask(s) moved with it`, `——${out.asks.length} 条未回应的问题一起搬过去了`) : ""));
      } catch (e) { toast(String(e.message || e), true); }
      return refresh();
    }
    case "workdir-add": {
      try {
        const t = taskById(d.task);
        const r = await apiObj("pick-folder", { path: (t && list(t.workdirs)[0]) || "", message: T(`A folder for ${d.task}`, `给 ${d.task} 选一个目录`) });
        if (r.path) await act("workdir", { action: "add", task: d.task, path: r.path }, T("Folder added", "已添加目录"));
      } catch (e) { toast(String(e.message || e), true); }
      return;
    }
    case "workdir-remove": {
      const path = d.path;
      try {
        // Undo puts it back where it was (New session starts in the first), even a folder since gone.
        const out = await api("workdir", { action: "remove", task: d.task, path });
        toast(T("Folder removed", "已移除目录"), false, () => act("workdir", { action: "restore", task: d.task, path: out }, T("Restored", "已恢复")));
      } catch (e) { toast(String(e.message || e), true); }
      return refresh();
    }
    case "ref-remove": {
      const ref = d.ref;
      try {
        // ✕ removes every entry with this link, on the card and in HISTORY.md; hq prints them
        // ({"removed": [{i, ref}, …], "history": [ref, …]}) and Undo puts them all back where they
        // were. An older hq prints nothing: re-add this one.
        const out = await api("ref", { action: "remove", task: d.task, ref });
        let gone = null;
        try { gone = JSON.parse(out); } catch (e) { /* older hq */ }
        const undo = gone && (list(gone.removed).length || list(gone.history).length)
          ? () => act("ref", { action: "restore", task: d.task, ref: JSON.stringify(gone) }, T("Restored", "已恢复"))
          : () => act("ref", { action: "add", task: d.task, ref }, T("Restored", "已恢复"));
        toast(T("Removed", "已移除"), false, undo);
      } catch (e) { toast(String(e.message || e), true); }
      return refresh();
    }
    case "sgroup-by": ui.sgroupBy = d.g; savePref("hq-sgroupby", d.g); return render();
    case "scollapse":
      ui.scollapsed.has(d.key) ? ui.scollapsed.delete(d.key) : ui.scollapsed.add(d.key);
      savePref("hq-scollapsed", JSON.stringify([...ui.scollapsed]));
      return render();
    case "project-panel": return goToProject(d.p);   // projects.js
    case "open-settings": ui.settings = true; return render();
    case "phrase-add": {
      const text = (ui.drafts["phrase-add"] || "").trim();
      if (!text) return;
      if (addPhrase(text)) { delete ui.drafts["phrase-add"]; saveDrafts(); render(); }
      return;
    }
    case "phrase-keep": return addPhrase(d.text);
    case "phrase-drop": {
      const at = (ui.phrases || []).findIndex((p) => phraseKey(p) === phraseKey(d.text));
      changePhrase("remove", d.text);
      return toast(T("Quick phrase removed", "短语已删除"), false, () => changePhrase("insert", d.text, at));
    }
    case "phrase-up": return changePhrase("up", d.text);
    case "close-settings": closeSettings(); return;
    case "copy-onboard": return copyText("/hq-onboard", T("Copied — paste it into any Claude Code session", "已复制——粘贴到任意 Claude Code session 里"));
    case "new-in-project": return openCreate("task", d.p);   // projects.js
    case "watch-past": ui.watchPast = ui.watchPast === d.task ? null : d.task; return render();
    case "stray-todos": ui.strayOpen = !ui.strayOpen; return render();
    case "clear-filter": ui.filter = $("#search").value = ""; return render();
    case "mode":
      // The Projects tab, clicked again on a project's page, goes back to the list.
      if (d.m === "projects" && ui.mode === "projects" && ui.proj) return goToProject("");
      ui.mode = d.m; savePref("hq-mode", d.m);
      if (isPhone()) { ui.finding = false; scrollTo(0, 0); }   // its tabs are in reach from anywhere down the page
      return ["jobs", "projects", "review"].includes(d.m) ? refresh(true) : render();
    case "focus-toggle": {
      const on = focusIds().includes(d.task);
      return on ? act("focus", { action: "remove", tasks: [d.task] }, T(`${d.task} off Focus`, `${d.task} 已移出「今天」`)) : focusAdd(d.task);
    }
    case "today-add": {
      const id = pickedTask();
      if (!id) return toast(T("Pick a task from the list (type its id or title)", "从列表里选一个任务（输入编号或标题）"), true);
      delete ui.drafts["todaypick"];
      return focusAdd(id);
    }
    case "launch": return launchTask(d.task, d.look === "1");
    case "attach": {
      const place = launchPlace() === "bg" ? "terminal" : launchPlace();
      try { await api("attach", { session: d.session, where: place }); toast(T(`Opening it in ${PLACES[place]}…`, `正在 ${PLACES[place]} 里打开…`)); }
      catch (e) { toast(String(e.message || e), true); }
      return;
    }
    case "open-prompt": return openPrompt(d.session);
    case "prompt-pick": {
      const m = ui.modal;
      if (!m || m.type !== "prompt") return;
      const q = m.questions[Number(d.q)] || {};
      const cur = m.picks[d.q] || new Set();
      qaSeed(m.ask, Number(d.q), q, cur);
      if (q.multiSelect) { cur.has(d.label) ? cur.delete(d.label) : cur.add(d.label); m.picks[d.q] = cur; }
      else {
        m.picks[d.q] = cur.has(d.label) ? new Set() : new Set([d.label]);
        // A pick replaces your own words for a single-choice question (and closes the bars' box).
        if (m.picks[d.q].size) {
          const key = promptOtherKey(m, Number(d.q));
          delete ui.drafts[key];
          if (ui.qaOwn) ui.qaOwn.delete(key);
          saveDrafts();
        }
      }
      render();   // the bars on the page show the same picks
      return drawPrompt();
    }
    case "qa-pick": {
      const qs = ui.promptPreview && ui.promptPreview.get(d.ask);
      const q = qs && qs[Number(d.q)];
      if (!q || (ui.qaBusy && ui.qaBusy.has(d.ask))) return;
      const cur = qaPicks(d.ask, qs.length)[d.q];
      qaSeed(d.ask, Number(d.q), q, cur);
      if (q.multiSelect) cur.has(d.label) ? cur.delete(d.label) : cur.add(d.label);
      else {
        const had = cur.has(d.label);
        cur.clear();
        // A pick replaces your own words for a one-choice question.
        if (!had) {
          cur.add(d.label);
          const key = promptOtherKey({ ask: d.ask }, Number(d.q));
          delete ui.drafts[key];
          if (ui.qaOwn) ui.qaOwn.delete(key);
          saveDrafts();
        }
      }
      return qaRedraw();
    }
    case "qa-own": {
      const key = promptOtherKey({ ask: d.ask }, Number(d.q));
      const own = ui.qaOwn || (ui.qaOwn = new Set());
      // Closing the box drops what was written in it: what is not shown is not sent.
      if (own.has(key) || draft(key)) { own.delete(key); delete ui.drafts[key]; saveDrafts(); }
      else own.add(key);
      const region = el.closest("#modal, #drawer");
      qaRedraw();
      if (own.has(key)) {
        const box = [...document.querySelectorAll(`textarea[data-key="${CSS.escape(key)}"]`)]
          .find((x) => x.closest("#modal, #drawer") === region);
        if (box) box.focus({ preventScroll: true });
      }
      return;
    }
    case "qa-send": {
      if (await qaSend(d.session, d.ask)) toast(T("Answered — it carries on", "已回答——它会接着干"));
      return refresh();
    }
    case "qa-note": {
      const key = promptNoteKey({ ask: d.ask }, Number(d.q));
      (ui.qaOwn || (ui.qaOwn = new Set())).add(key);
      const region = el.closest("#modal, #drawer");
      qaRedraw();
      const box = [...document.querySelectorAll(`textarea[data-key="${CSS.escape(key)}"]`)].find((x) => x.closest("#modal, #drawer") === region);
      if (box) box.focus({ preventScroll: true });
      return;
    }
    case "all-rec": return answerAllRecommended();
    case "prompt-send": {
      const answers = ui.modal && promptAnswers(ui.modal);
      if (!answers || (ui.qaBusy && ui.qaBusy.has(ui.modal.ask))) return;   // a bar is sending it
      return promptSubmit("answer-question", { answers }, T("Answered — it carries on", "已回答——它会接着干"));
    }
    case "plan-approve": return promptSubmit("plan-approve", {}, T("Approved — pressed Enter in its terminal", "已批准——在它的终端里按了回车"));
    case "plan-feedback": {
      const text = (draft(planFeedbackKey(ui.modal)) || "").trim();
      if (!text) return;
      return promptSubmit("plan-feedback", { text }, T("Sent back — it keeps planning", "已发回——它会继续规划"));
    }
    case "interrupt": {
      // One press: the button goes away until the pet has caught up (escHeld).
      if (escHeld(d.session)) return;
      ui.interrupted = { ...(ui.interrupted || {}), [d.session]: Date.now() };
      render();
      try { await api("interrupt", { session: d.session, bg: bgOf(d.session) }); toast(T("Pressed Esc — the turn stops in a moment", "已按 Esc——这一轮马上停下")); }
      catch (e) { delete ui.interrupted[d.session]; toast(String(e.message || e), true); }
      setTimeout(render, ESC_HOLD_MS + 100);
      return;
    }
    case "stop-session":
      if (ui.stopArmed !== d.session) {
        ui.stopArmed = d.session;
        render();
        toast(T("Click stop again to end this session — its conversation is kept; Resume picks it up, in the same tab if it is still open", "再点一下停止来结束这个 session——对话保留；之后可以 Resume 续上，标签页还开着就在原标签页里"));
        setTimeout(() => { if (ui.stopArmed === d.session) { ui.stopArmed = null; render(); } }, 4000);
        return;
      }
      ui.stopArmed = null;
      return act("stop-session", { session: d.session }, T("Stopped — its conversation is kept", "已停止——对话保留"));
    case "stop-task-sessions": return stopMany(liveFor(d.task), "task:" + d.task, T(`${d.task}'s sessions`, ` ${d.task} 的 session`));
    case "finish-stop": return answerFinishAsk(true);
    case "finish-keep": return answerFinishAsk(false);
    case "stop-strays": return stopMany(strays(), "strays", T("the sessions on finished tasks", "已结束任务上的 session"));
    case "stop":
      // WKWebView shows no confirm() dialog, so confirm with a second click instead.
      if (ui.stopArmed !== d.session) {
        ui.stopArmed = d.session;
        render();
        toast(T("Click stop again to stop it — its conversation is kept, Attach resumes it", "再点一下停止——对话保留，Attach 可以续上"));
        setTimeout(() => { if (ui.stopArmed === d.session) { ui.stopArmed = null; render(); } }, 4000);
        return;
      }
      ui.stopArmed = null;
      return act("stop", { session: d.session }, T("Stopped", "已停止"));
    case "proj-auto": return act("project", { action: "auto" }, T("Tasks assigned by directory", "已按目录归属任务"));
    // The Projects & duties page and the ＋ New window (projects.js).
    default:
      if (d.action.startsWith("mx-") && typeof messagesAction === "function") return messagesAction(d, el);
      if (d.action.startsWith("hp-")) return helpersAction(d);
      if (d.action.startsWith("hb-")) return habitsAction(d);
      if (d.action.startsWith("rv-")) return reviewAction(d);
      if (d.action.startsWith("td-")) return todayAction(d);
      if (d.action.startsWith("lk-")) return lookAction(d);
      if (d.action.startsWith("p-") && typeof projAction === "function") return projAction(d, el, ev);
      // Project icons: the Focus filter and the icon window (icons.js).
      if (d.action.startsWith("pi-") && typeof iconAction === "function") return iconAction(d, el, ev);
  }
});

document.addEventListener("change", (ev) => {
  const el = ev.target;
  const d = el.dataset;
  if (el.tagName === "SELECT" && d.action) el.blur();  // render() holds off while a select has focus
  if (d.action === "push-group") { for (const id of d.ids.split(" ")) ui.drafts["push:" + id] = el.checked; saveDrafts(); return; }
  if (el.type === "checkbox" && d.key) { ui.drafts[d.key] = el.checked; saveDrafts(); return; }
  if (d.action === "launch-place") { savePref("hq-launch", el.value); return render(); }
  if (d.action === "mx-pref") return messagesSwitch(el.checked);
  if (d.action === "mx-auto") return messagesAuto(d.task, el.checked);
  if (d.action === "wt-pref") { savePref("hq-worktrees", el.checked ? "1" : "0"); return render(); }
  if (d.action === "wt-sel") return wtPick(el);
  if (d.action === "skip-perms") { savePref("hq-skip-perms", el.checked ? "1" : "0"); return render(); }
  if (d.action === "remote-tailnet") {
    // A Tailscale code shown unused is cancelled with it, as Hide the code would.
    const id = ui.remotePair && ui.remotePair.via === "tailnet" ? ui.remotePair.id : "";
    if (id) ui.remotePair = null;
    (id ? apiObj("remote-revoke", { id }).catch(() => {}) : Promise.resolve())
      .then(() => apiObj("remote-tailnet", { on: el.checked })).then((st) => { ui.remoteSt = st; renderSettings(); })
      .catch((e) => toast(String(e.message || e), true));
    return;
  }
  if (d.action === "remote-enable") {
    ui.remotePair = null;
    apiObj("remote-enable", { on: el.checked }).then((st) => { ui.remoteSt = st; renderSettings(); })
      .catch((e) => toast(String(e.message || e), true));
    return;
  }
  if (d.action === "finish-stop-pref") { savePref("hq-finish-stop", el.value); return render(); }
  if (d.action === "stay-board") { savePref("hq-stay", el.checked ? "1" : "0"); return render(); }
  // Kept by the pet, which its menu shares; shows at once, the next refresh confirms it.
  if (d.action === "click-target") { ui.clickTarget = el.value; api("click-target", { value: el.value }).catch((e) => toast(String(e.message || e), true)); return render(); }
  // Closing with todos still open is asked about first: until then the task is what it was.
  if (d.action === "set-status" && closing(taskById(d.task), el.value)) { ui.pointerDown = false; return setStatus(d.task, el.value); }
  // A picked status / project / phase shows at once; the refresh after saving confirms it.
  if (["set-status", "set-project", "set-phase"].includes(d.action)) {
    ui.pointerDown = false;
    const t = taskById(d.task);
    if (t) { t[d.action.slice(4)] = el.value; render(); }
  }
  if (d.action === "set-project") return act("set", { task: d.task, fields: [`project=${el.value}`] }, T("Project saved", "项目已保存"));
  if (d.action === "set-phase") return act("set", { task: d.task, fields: [`phase=${el.value}`] }, T("Phase saved", "阶段已保存"));
  if (el.tagName === "SELECT" && d.key) { ui.drafts[d.key] = el.value; el.blur(); return render(); }
  if (d.action === "set-status") return setStatus(d.task, el.value);
  if (d.action === "bind" && el.value) return act("bind", { task: d.task, session: el.value }, T("Bound — the session learns the task on its next message", "已绑定——session 收到下一条消息时会知道这个任务"));
  if (d.action === "bind-session" && el.value) return act("bind", { task: el.value, session: d.session }, T("Bound — the session learns the task on its next message", "已绑定——session 收到下一条消息时会知道这个任务"));
  if (d.action === "show-done") { ui.showDone = el.checked; savePref("hq-show-done", el.checked ? "1" : "0"); render(); }
  if (d.action === "active-first") { ui.activeFirst = el.checked; savePref("hq-activefirst", el.checked ? "1" : "0"); render(); }
});

// Text that arrives in one go — a paste, a drop, or a dictation app such as Typeless inserting
// what it heard — can bring its line breaks as \r\n, \r or U+2028/2029, each of which the box
// counts as a line of its own, so a paragraph break turned into four or five empty lines. Make
// those plain \n, and keep at most one empty line in a row. Only the inserted text is touched,
// and it goes in through execCommand so Cmd-Z still undoes it; typing, IME commits and autocorrect
// are left alone.
//
// What the beforeinput event says it will insert is not always what lands: on a paste WebKit
// reports the text without its line breaks (or nothing at all), so the breaks slipped past a
// check made only there. So the range being replaced is remembered, and once the text is in, the
// part that arrived is tidied in place.
const BULK = new Set(["insertFromPaste", "insertFromDrop", "insertFromYank", "insertReplacementText", "insertText"]);
const tidyBreaks = (v) => v.replace(/\r\n?|[\u2028\u2029\u0085]/g, "\n").replace(/\n[ \t\u00a0\u3000]*(?=\n)/g, "\n").replace(/\n{3,}/g, "\n\n");
let bulkInsert = null;
document.addEventListener("beforeinput", (ev) => {
  const el = ev.target;
  bulkInsert = null;
  if (el.tagName !== "TEXTAREA" || !ev.cancelable || ev.isComposing || ui.composing || !BULK.has(ev.inputType)) return;
  const text = ev.data ?? (ev.dataTransfer ? ev.dataTransfer.getData("text/plain") : "");
  // A key typed is one character: nothing to tidy, and nothing to check afterwards.
  if (ev.inputType === "insertText" && text && !/[\n\r\u2028\u2029\u0085]/.test(text) && text.length < 3) return;
  const tidy = tidyBreaks(text);
  if (text && tidy !== text) {
    ev.preventDefault();
    document.execCommand("insertText", false, tidy);   // fires its own input event, which saves the draft
    return;
  }
  bulkInsert = { el, before: el.value };
}, true);
// After the insert: tidy just the stretch that arrived, selecting it and typing over it so the
// fix is one more undo step rather than a lost history. Where it arrived is found by comparing
// the text before and after, not taken from the caret: a drop or an autocorrect replacement
// lands somewhere other than the selection.
function tidyInserted(ev) {
  const b = bulkInsert;
  bulkInsert = null;
  const el = ev.target;
  if (!b || b.el !== el || ev.isComposing || ui.composing) return;
  const v = el.value, old = b.before;
  let start = 0;
  while (start < v.length && start < old.length && v[start] === old[start]) start++;
  let tail = 0;
  while (tail < v.length - start && tail < old.length - start && v[v.length - 1 - tail] === old[old.length - 1 - tail]) tail++;
  const end = v.length - tail;
  if (end <= start) return;
  // Reach across the seam only where the arrival itself ends in white space, so its breaks can't
  // stack on blank lines already there; text it merely sits next to is not the paste's to tidy.
  let from = start, to = end;
  if (/\s/.test(v[start])) while (from > 0 && /\s/.test(v[from - 1])) from--;
  if (/\s/.test(v[end - 1])) while (to < v.length && /\s/.test(v[to])) to++;
  const piece = v.slice(from, to);
  const tidy = tidyBreaks(piece);
  if (tidy === piece) return;
  // The caret goes back to the end of the arrival, not past the white space after it.
  const caret = Math.min(from + tidyBreaks(v.slice(from, end)).length, from + tidy.length);
  el.setSelectionRange(from, to);
  document.execCommand("insertText", false, tidy);
  el.setSelectionRange(caret, caret);
}
document.addEventListener("input", (ev) => {
  const el = ev.target;
  if (el.tagName === "TEXTAREA" && bulkInsert) tidyInserted(ev);
  if (el.id === "search") { ui.filter = el.value; if (isPhone()) ui.finding = true; return render(); }   // (emptied, a phone's box stays)
  if (el.dataset.key) { ui.drafts[el.dataset.key] = el.value; saveDrafts(); }
  if (ui.modal && ui.modal.type === "prompt" && el.closest("#modal")) syncPromptButtons(el);
  if (el.closest(".qform")) qaSync(el);
  const note = /^note:(.+)$/.exec(el.dataset.key || "");
  if (note) noteFlip(note[1]);
  if (el.closest("#tw-foot") && /^msg:/.test(el.dataset.key || "") && isPhone()) footSync();
  if (el.dataset.field) render();
  if (el.tagName === "TEXTAREA" && el.classList.contains("grow")) fitGrow(el);
  if (pickerBox(el)) slashUpdate(el);
});

// Input methods (Pinyin, Japanese…): hold every redraw while a word is being composed.
document.addEventListener("compositionstart", () => { ui.composing = true; }, true);
function compositionDone(ev) {
  if (!ui.composing) return;
  ui.composing = false;
  // The committed text arrives with an input event around compositionend; let it land first.
  setTimeout(() => {
    const el = ev.target;
    if (el && el.dataset && el.dataset.key && "value" in el) ui.drafts[el.dataset.key] = el.value;
    if (ui.renderPending) { ui.renderPending = false; render(); }
    if (ui.peekPending && convTop()) drawPeek(ui.peekPending.toBottom);
    ui.peekPending = null;
  }, 0);
}
document.addEventListener("compositionend", compositionDone, true);
document.addEventListener("focusout", compositionDone, true);   // in case a composition is cut off

// ---- slash commands in a session's message box: type "/" and pick, as in the terminal.
// What goes in the box is typed into the session's terminal, so a slash command runs there. The
// skills are the session's own, as Claude Code listed them in its transcript (`hq peek --commands`):
// that already accounts for its project, the user's skills and its plugins. Of Claude Code's
// built-in commands only those that do their work without the terminal are offered: one that
// opens a menu (/config, /resume…, or /model with no name) would leave the session sitting in
// it, out of the board's sight (/model is offered for `/model <name>`, which switches without
// one; the bridge refuses it bare), and one that only prints (/context, /cost) prints where the
// board can't see.
const SLASH_BUILTIN = () => [
  { name: "compact", desc: T("Compact the conversation now (add instructions after it if you like)", "现在压缩对话（后面可以接要保留什么的说明）"), builtin: true },
  { name: "clear", desc: T("Start over: a new, empty session in the same terminal", "清空重来：在同一个终端里开一个新的空 session"), builtin: true },
  { name: "model", desc: T("Switch model — follow it with a name: /model opus, /model sonnet, /model haiku", "换模型——后面要接模型名：/model opus、/model sonnet、/model haiku"), builtin: true },
];
const SLASH_MAX = 50;
const slashCache = {};   // sessionId → { at, skills, loading, failed }
// What the caret is after: a ";" (or "；") at the start or after a space picks a quick phrase, in any
// message or answer box; a "/" alone in a session's box (not the secretary's) picks a command.
function slashQuery(el) {
  if (el.disabled || el.selectionStart !== el.selectionEnd) return null;
  const before = el.value.slice(0, el.selectionStart);
  const p = /(^|\s)[;；]([^\s;；]*)$/.exec(before);
  if (p && (ui.phrases || []).length) return { kind: "phrase", q: p[2].toLowerCase(), from: before.length - p[2].length - 1 };
  if (!el.dataset.session || el.dataset.session === SEC) return null;
  const m = /^\/([^\s]*)$/.exec(el.value);
  return m && el.selectionStart === el.value.length ? { kind: "slash", q: m[1].toLowerCase() } : null;
}
// The boxes that offer quick phrases: a session's message box (the Sessions column, the
// conversation window, the secretary) and an ask's answer box.
const phraseBox = (el) => Boolean(el && el.tagName === "TEXTAREA" && !el.disabled && /^(?:msg|note):/.test(el.dataset.key || ""));
const pickerBox = (el) => el.tagName === "TEXTAREA" && (el.dataset.session || phraseBox(el));
function slashSkills(sid) {
  const c = slashCache[sid];
  if (c && (c.loading || Date.now() - c.at < 60_000)) return c.skills || [];
  slashCache[sid] = { at: Date.now(), skills: c ? c.skills : [], loading: true };
  apiJSON("commands", { session: sid }).then((d) => {
    slashCache[sid] = { at: Date.now(), skills: (d && d.skills) || [] };
  }, () => { slashCache[sid] = { at: Date.now(), skills: c ? c.skills : [], failed: true }; })
    // Into whichever box of this session has the cursor now: a refresh may have rebuilt it meanwhile.
    .then(() => {
      const a = document.activeElement;
      if (a && a.tagName === "TEXTAREA" && a.dataset.session === sid) slashUpdate(a);
    });
  return slashCache[sid].skills;
}
function slashUpdate(el) {
  const sq = slashQuery(el);
  if (sq === null) return slashClose();
  // Esc said no to this text: a refresh putting the cursor back doesn't ask again; typing does.
  if (ui.slashOff && ui.slashOff.key === el.dataset.key && ui.slashOff.value === el.value) return slashClose();
  ui.slashOff = null;
  const q = sq.q;
  if (sq.kind === "phrase") {
    // Phrases with what was typed anywhere in them, in your order.
    const items = (ui.phrases || []).filter((p) => p.toLowerCase().includes(q)).map((p) => ({ name: p, phrase: true }));
    const was = ui.slash && ui.slash.key === el.dataset.key && ui.slash.kind === "phrase" ? ui.slash.items[ui.slash.sel]?.name : null;
    const keep = was == null ? -1 : items.findIndex((x) => x.name === was);
    // A bare ";" chooses nothing for you: Return stays a new line until ↑↓ (as for "/").
    ui.slash = { key: el.dataset.key, kind: "phrase", q, items, sel: keep >= 0 ? keep : q && items.length ? 0 : -1 };
    return slashDraw();
  }
  const all = [...SLASH_BUILTIN(), ...slashSkills(el.dataset.session)];
  // Names that start with what was typed first, then names that contain it anywhere ("review"
  // finds code-review), then — from three letters, when it is a word, not a fragment of every
  // other one — the ones whose description mentions it.
  const rank = (x) => { const n = x.name.toLowerCase(); return n.startsWith(q) ? 0 : n.includes(q) ? 1 : q.length >= 3 && (x.desc || "").toLowerCase().includes(q) ? 2 : 3; };
  const ranked = all.map((x, i) => ({ x, r: rank(x), i })).filter((y) => y.r < 3)
    .sort((a, b) => a.r - b.r || a.i - b.i).slice(0, SLASH_MAX);
  const items = ranked.map((y) => y.x);
  const same = ui.slash && ui.slash.key === el.dataset.key && ui.slash.kind === "slash" && ui.slash.q === q;
  const keep = same ? items.findIndex((x) => x.name === ui.slash.items[ui.slash.sel]?.name) : -1;
  // Only a name match is chosen for you: text that merely turns up in a description ("/etc",
  // "/tmp") is more likely a path, and Return should stay a new line until you pick with ↑↓.
  ui.slash = { key: el.dataset.key, kind: "slash", q, items, sel: keep >= 0 ? keep : ranked.length && ranked[0].r < 2 ? 0 : -1 };
  slashDraw();
}
function slashClose() {
  if (!ui.slash) return;
  ui.slash = null;
  const p = $("#slash");
  if (p) p.hidden = true;
  phraseBarSync();   // the bar comes back where the list was
}
// The box it belongs to: the focused one with its key (the Sessions column and the conversation
// window share a key, so the focused one, not the first).
function slashBox() {
  const a = document.activeElement;
  return ui.slash && a && a.tagName === "TEXTAREA" && a.dataset.key === ui.slash.key ? a : null;
}
function slashDraw() {
  const el = slashBox();
  if (!el || !ui.slash.items.length) { const p = $("#slash"); if (p) p.hidden = true; return; }
  let p = $("#slash");
  if (!p) {
    p = document.createElement("div");
    p.id = "slash";
    p.setAttribute("role", "listbox");
    document.body.appendChild(p);
    // A press on a row picks it without taking the cursor out of the box.
    p.addEventListener("mousedown", (ev) => {
      ev.preventDefault();
      const row = ev.target.closest("[data-i]");
      if (row) slashPick(Number(row.dataset.i));
    });
  }
  const { items, sel } = ui.slash;
  p.innerHTML = items.map((x, i) => `<div class="srow ${i === sel ? "on" : ""}" role="option" data-i="${i}"${i === sel ? ` aria-selected="true"` : ""}>
      ${x.phrase ? `<span class="sphrase">${esc(x.name)}</span>` : `<span class="sname">/${esc(x.name)}</span>`}${x.builtin ? `<span class="chip">${T("built-in", "内置")}</span>` : ""}<span class="sdesc">${esc(x.desc || "")}</span></div>`).join("")
    + `<div class="shint">${ui.slash.kind === "phrase" ? T("Quick phrases · ↑↓ choose · Tab or Return puts it in · Esc closes", "快捷短语 · ↑↓ 选择 · Tab 或回车填入 · Esc 关闭")
      : slashCache[el.dataset.session]?.failed
      ? T("Couldn't read this session's skills — hq may need updating (hq/install.sh --yes)", "读不到这个 session 的 skill——hq 可能要更新（hq/install.sh --yes）")
      : T("↑↓ choose · Tab or Return fills it in · Esc closes", "↑↓ 选择 · Tab 或回车填入 · Esc 关闭")}</div>`;
  p.hidden = false;
  slashPlace();
  phraseBarSync();   // the list takes the bar's place
  const on = p.querySelector(".srow.on");
  if (on) on.scrollIntoView({ block: "nearest" });
}
// Above the box (the boxes sit low: the conversation window's is at its foot), or below it when
// there is more room there.
function slashPlace() {
  const p = $("#slash");
  if (!p || p.hidden) return;
  const el = slashBox();
  if (!el) return slashClose();
  const r = el.getBoundingClientRect();
  const w = Math.max(320, Math.min(560, r.width));
  p.style.width = `${w}px`;
  p.style.left = `${Math.max(8, Math.min(r.left, innerWidth - w - 8))}px`;
  const room = r.top - 8, below = innerHeight - r.bottom - 8;
  if (room >= Math.min(p.scrollHeight, 260) || room >= below) {
    p.style.maxHeight = `${Math.min(300, room)}px`; p.style.top = ""; p.style.bottom = `${innerHeight - r.top + 4}px`;
  } else {
    p.style.maxHeight = `${Math.min(300, below)}px`; p.style.bottom = ""; p.style.top = `${r.bottom + 4}px`;
  }
}
function slashPick(i) {
  const el = slashBox();
  const x = ui.slash && ui.slash.items[i];
  if (!el || !x) return;
  const sq = x.phrase ? slashQuery(el) : null;   // where the ";" is now: the caret may have moved
  slashClose();
  // As typing would: the box's draft, undo and input handlers all see it. A phrase takes the
  // place of the ";" and what followed it.
  if (x.phrase) {
    if (!sq || sq.kind !== "phrase") return;
    el.setSelectionRange(sq.from, el.selectionStart); document.execCommand("insertText", false, x.name);
    return;
  }
  el.setSelectionRange(0, el.value.length);
  document.execCommand("insertText", false, `/${x.name} `);
}
document.addEventListener("keydown", (ev) => {
  if (!ui.slash || ev.isComposing || ev.keyCode === 229 || !slashBox() || $("#slash")?.hidden !== false) return;
  // With a modifier these keys keep their own meaning (Shift-Tab back, Shift-↑ to select…).
  if (ev.metaKey || ev.ctrlKey || ev.altKey || (ev.shiftKey && ev.key !== "Escape")) return;
  const n = ui.slash.items.length, sel = ui.slash.sel;
  if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
    ui.slash.sel = sel < 0 ? (ev.key === "ArrowDown" ? 0 : n - 1) : (sel + (ev.key === "ArrowDown" ? 1 : n - 1)) % n;
  } else if ((ev.key === "Tab" || ev.key === "Enter") && sel >= 0) {
    slashPick(sel);
  } else if (ev.key === "Escape") {
    const el = slashBox();
    ui.slashOff = { key: el.dataset.key, value: el.value };
    slashClose();
  } else return;
  // Its own keys only: not a new line, not the next field, not closing the conversation window.
  ev.preventDefault();
  ev.stopImmediatePropagation();
  if (ui.slash) slashDraw();
}, true);
// Next tick: a refresh that rebuilds the box focuses its stand-in first and puts the caret back
// right after, and the caret decides whether the list shows.
document.addEventListener("focusin", (ev) => {
  const el = ev.target;
  if (pickerBox(el)) setTimeout(() => { if (document.activeElement === el) slashUpdate(el); }, 0);
});
// ---- the quick-phrase bar: one chip per phrase, just above the message or answer box you are
// in. Above, not below: on a phone the keyboard covers what is under the box. It floats, but over
// room of its own: the box you are in moves down by the bar's height (phraseRoom), so the bar never
// covers the line above it — an ask's question, a conversation's last message. A press puts the
// phrase in at the cursor (after a space when it follows a word) without taking the cursor out of
// the box; nothing is sent. While a ";" or "/" list is open it has the place.
var phraseFor = null;   // the box the bar is for (var: render() can run before this line has)
var phraseRoomAt = null;   // the box given room above it: { el, key }
var phraseBarH = 0;        // the bar's height, last seen showing
var phrasePress = false;   // a mouse button or finger is down
function phraseBarSync() {
  const a = document.activeElement;
  const focused = phraseBox(a) ? a : null;
  const box = focused && !(slashBox() === a && $("#slash")?.hidden === false) ? a : null;
  let bar = $("#phrasebar");
  phraseFor = box;
  // Left while pressing (a click on a button under the box): the room goes once the press is over,
  // or the button would move up out from under the pointer before the click lands.
  if (focused || !phrasePress) phraseRoom(focused);
  if (!box) { if (bar) bar.hidden = true; return; }
  if (!bar) {
    bar = document.createElement("div");
    bar.id = "phrasebar";
    bar.hidden = true;
    document.body.appendChild(bar);
  }
  const ps = ui.phrases || [];
  const sig = JSON.stringify(ps) + LANG;
  if (bar.dataset.sig !== sig) {
    bar.dataset.sig = sig;
    bar.innerHTML = ps.map((p, i) => `<span class="pchip" data-i="${i}" title="${esc(p)}">${esc(p.split("\n")[0])}</span>`).join("")
      + `<span class="pchip edit" data-edit="1" title="${T("Edit quick phrases (Settings)", "编辑快捷短语（设置）")}">${ps.length ? "✎" : T("＋ Quick phrases", "＋ 常用短语")}</span>`;
  }
  bar.hidden = false;
  if (bar.offsetHeight && bar.offsetHeight !== phraseBarH) {
    phraseBarH = bar.offsetHeight;
    if (phraseRoomAt && phraseRoomAt.el === box) { phraseRoom(null); phraseRoom(box); }   // re-measured
  }
  phrasePlace();
}
// Room for the bar above `box` (null: none anywhere). Made by what is above the box, not what is
// under it: the box's scroller scrolls by as much, so the box and everything under it stay where
// they were, and a conversation above a reply box that was at its newest message stays there.
function phraseRoom(box) {
  const was = phraseRoomAt;
  if (was && was.el === box) return;
  phraseRoomAt = null;
  // A refresh that rebuilt the box: the new one takes the room as it was, nothing moves.
  const rebuilt = was && box && !was.el.isConnected && was.key === box.dataset.key;
  const clear = () => { if (was && was.el.isConnected) { const [el, prop] = phraseRoomSide(was.el); el.style[prop] = ""; } };
  if (!box) { if (was && was.el.isConnected) phraseKeepPlace(was.el, clear); return; }
  const h = (phraseBarH || 30) + 6;
  const set = () => { const [el, prop] = phraseRoomSide(box); el.style[prop] = `calc(${getComputedStyle(el)[prop]} + ${h}px)`; };
  // From one box to another: both changes at once, held on the box you went to — held on the one
  // you left, a box higher up would move down under the pointer.
  if (rebuilt) set(); else phraseKeepPlace(box, () => { clear(); set(); });
  phraseRoomAt = { el: box, key: box.dataset.key };
}
// Where the room goes: a box in a row with its Send button (a reply box) makes the whole row
// taller from the top, so the button stays beside the box; a box on its own (an answer) moves down.
function phraseRoomSide(box) {
  const row = box.closest(".tp-box") ? box.closest(".send") : box.parentElement;   // (a phone's reply box has a frame in between)
  return row && row.matches(".send, .inrow") ? [row, "paddingTop"] : [box, "marginTop"];
}
function phraseKeepPlace(box, change) {
  let sc = box.parentElement;
  while (sc && !(/(auto|scroll)/.test(getComputedStyle(sc).overflowY) && sc.scrollHeight > sc.clientHeight)) sc = sc.parentElement;
  sc = sc || document.scrollingElement;
  const log = box.closest(".panel, .tw-left")?.querySelector(".peek-body");
  const pinned = log && !log.contains(box) && log.scrollHeight - log.scrollTop - log.clientHeight < 12;
  const top = box.getBoundingClientRect().top;
  change();
  if (sc) sc.scrollTop += box.getBoundingClientRect().top - top;
  if (pinned) log.scrollTop = log.scrollHeight;
}
function phrasePlace() {
  const bar = $("#phrasebar");
  if (!bar || bar.hidden) return;
  if (!phraseFor || !phraseFor.isConnected) { bar.hidden = true; return; }
  const r = phraseFor.getBoundingClientRect();
  if (!r.width) { bar.hidden = true; return; }
  const left = Math.max(8, r.left);
  bar.style.left = `${left}px`;
  bar.style.maxWidth = `${Math.max(160, Math.min(r.width, innerWidth - left - 8))}px`;
  // Above the box, or under it when it sits at the very top.
  if (r.top - 8 >= bar.offsetHeight + 4) { bar.style.top = ""; bar.style.bottom = `${innerHeight - r.top + 4}px`; }
  else { bar.style.bottom = ""; bar.style.top = `${r.bottom + 4}px`; }
}
function insertPhrase(el, p) {
  if (document.activeElement !== el) el.focus({ preventScroll: true });
  const at = el.selectionStart ?? el.value.length, end = el.selectionEnd ?? at;
  const before = el.value.slice(0, at);
  const text = (before && !/\s$/.test(before) ? " " : "") + p;
  el.setSelectionRange(at, end);
  // As typing would, so the draft, undo and the box's height follow.
  if (!document.execCommand("insertText", false, text)) {
    el.setRangeText(text, at, end, "end");
    el.dispatchEvent(new Event("input", { bubbles: true }));
  }
}
document.addEventListener("mousedown", (ev) => {
  const chip = ev.target.closest && ev.target.closest("#phrasebar .pchip");
  if (!chip) return;
  ev.preventDefault();   // the cursor stays in the box (and a phone's keyboard stays up)
  if (chip.dataset.edit) return openPhraseSettings();
  const p = (ui.phrases || [])[Number(chip.dataset.i)];
  if (phraseBox(phraseFor) && phraseFor.isConnected && p != null) insertPhrase(phraseFor, p);
}, true);
document.addEventListener("focusin", (ev) => { if (phraseBox(ev.target)) phraseBarSync(); });
document.addEventListener("focusout", () => setTimeout(phraseBarSync, 0), true);
document.addEventListener("pointerdown", () => { phrasePress = true; }, true);
// After the click that the press makes (dispatched right after the pointer comes up), not before.
const phrasePressEnd = () => { phrasePress = false; setTimeout(phraseBarSync, 0); };
document.addEventListener("pointerup", phrasePressEnd, true);
document.addEventListener("pointercancel", phrasePressEnd, true);
// Presses that can end with no pointerup: a right-click's menu, a dragged card, the window left.
for (const t of ["contextmenu", "dragend"]) document.addEventListener(t, phrasePressEnd, true);
addEventListener("blur", phrasePressEnd);
document.addEventListener("input", (ev) => { if (ev.target === phraseFor) phrasePlace(); });   // the box grows
addEventListener("resize", phrasePlace);
if (window.visualViewport) visualViewport.addEventListener("resize", phrasePlace);
// Leaving the box closes it — unless the box was only rebuilt by a refresh, which puts the cursor
// straight back into its stand-in.
document.addEventListener("focusout", () => setTimeout(() => { if (ui.slash && !slashBox()) slashClose(); }, 0), true);
document.addEventListener("selectionchange", () => {
  const el = slashBox();
  if (el && slashQuery(el) === null) slashClose();
  else if (el && ui.slash.kind === "phrase" && slashQuery(el).q !== ui.slash.q) slashUpdate(el);
});
// Follow the box when its column or the conversation scrolls.
document.addEventListener("scroll", (ev) => { if (ev.target.id !== "slash") slashPlace(); if (ev.target.id !== "phrasebar") phrasePlace(); }, true);

// The button ⌘Enter presses for a text box, or null when it has none.
function submitButtonOf(el) {
  const near = (wrap, action) => (el.closest(wrap) || { querySelector: () => null }).querySelector(`[data-action="${action}"]`);
  if (el.closest(".qform")) return near(".qform", "qa-send");   // your own words for a question: Send answers
  if (/^mx:/.test(el.dataset.key || "")) {   // a message to somebody: its own Send. An approval on GitHub takes a click
    const go = near(".mx", "mx-send");
    return go && go.dataset.verdict === "APPROVE" ? null : go;
  }
  if (/^mxn:/.test(el.dataset.key || "")) return near(".mx-go", "mx-hand");   // a word for Claude about one: hand it over
  if (el.closest("#tw-foot")) return near("#tw-foot", "tw-send");   // a task's window: one Send for all of it
  if (el.dataset.session) return el.parentElement.querySelector('[data-action="send"]');   // never a busy secretary's Stop
  if (el.closest(".prompt-foot")) return near(".prompt-foot", "plan-feedback");
  if (el.classList.contains("logbox")) return near(".addbox", "add-log");
  // An ask's box: the group's Send answers, else the ask's own Send.
  if (/^note:/.test(el.dataset.key || "")) {
    const g = el.closest(".askgroup");
    return g ? g.querySelector('[data-action="resolve-all"]') : near(".card.ask", "resolve");
  }
  // The note under the asks: what sends them.
  if (/^extra:/.test(el.dataset.key || "")) {
    const g = el.closest(".askgroup");
    return g ? g.querySelector('[data-action="resolve-all"]') : near(".askset", "resolve");
  }
  return null;
}
document.addEventListener("keydown", async (ev) => {
  const el = ev.target;
  // Esc that drops an IME's candidates (Pinyin) is the IME's: it closes nothing here. WebKit ends the
  // composition before the key arrives, which then has only its code (229) to tell.
  if (ev.key === "Escape" && (ev.isComposing || ui.composing || ev.keyCode === 229)) return;
  if (ev.key === "Escape" && ui.finishAsk) { ev.preventDefault(); return answerFinishAsk(null); }
  if (ev.key === "Escape" && ui.closeAsk) { ev.preventDefault(); return ui.closeAsk.busy ? undefined : endCloseAsk(); }
  if (ev.key === "Escape" && ui.dateMenu) { ev.preventDefault(); ui.dateMenu = ui.parkDay = null; return render(); }
  if (ev.key === "Escape" && ui.launchMenu) { ev.preventDefault(); ui.launchMenu = null; return render(); }
  if (ev.key === "Escape" && ui.orcaAsk) { ev.preventDefault(); return closeOrcaAsk(); }
  if (ev.key === "Escape" && ui.trustAsk) { ev.preventDefault(); return closeTrustAsk(); }
  if (ev.key === "Escape" && ui.wtAsk) { ev.preventDefault(); return answerWtAsk(false); }
  if (ev.key === "Escape" && ui.resumeMenu) { ev.preventDefault(); ui.resumeMenu = null; return render(); }
  if (ev.key === "Escape" && ui.unreadPop) { ev.preventDefault(); ui.unreadPop = false; return render(); }
  if (ev.key === "Escape" && ui.homeSheet) { ev.preventDefault(); return homeShut(); }
  if (ev.key === "Escape" && ui.twSheet) { ev.preventDefault(); ui.twSheet = ""; return render(); }
  // Reading a document (last clicked in the reading area): Esc leaves the window beside it open.
  if (ev.key === "Escape" && rdFocused()) return;
  if (ev.key === "Escape" && ui.modal && ui.modal.pop) { ev.preventDefault(); ui.modal.pop = null; return drawPeek(false); }
  if (ev.key === "Escape" && ui.modal) { ev.preventDefault(); return closePeek(); }
  if (ev.key === "Escape" && ui.settings) { ev.preventDefault(); return closeSettings(); }
  if (ev.key === "Escape" && ui.drawer && (el.closest("#tw-foot, #tw-conv") || !["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName))) { ev.preventDefault(); ui.drawer = null; return render(); }
  if (ev.key === "Escape" && el.tagName === "TEXTAREA" && el.dataset.session && !(ui.drafts[el.dataset.key] || "").trim()) {
    ui.msgOpen.delete(el.dataset.session); kcReplyClose(el.dataset.session); el.blur(); return render();
  }
  if ((ev.key === "Enter" || ev.key === " ") && el.classList && el.classList.contains("ss-h")) { ev.preventDefault(); return el.click(); }   // a fold in the secretary's side column
  if (el.id === "capture" && ev.key === "Escape") { el.blur(); return; }
  if (ev.key !== "Enter" || ev.isComposing) return;  // isComposing: IME (e.g. Pinyin) candidate selection
  if (el.id === "capture") { ev.preventDefault(); return captureSubmit(ev.metaKey || ev.ctrlKey); }   // focus stays: jot the next one
  // ⌘Enter (or Ctrl+Enter) presses the box's own button: Send under a message box (a session's,
  // Peek's, the secretary's), Keep planning under a plan, Save note under the log, Send (or Send
  // answers, with several) under an ask — where ⌥Enter does too. Enter alone stays a new line.
  const askBox = /^(note|extra):/.test(el.dataset.key || "");
  if ((ev.metaKey || ev.ctrlKey || (askBox && ev.altKey)) && !(ev.altKey && !askBox) && !ev.shiftKey && el.tagName === "TEXTAREA" && !ui.composing && ev.keyCode !== 229) {
    const btn = submitButtonOf(el);
    if (btn) { ev.preventDefault(); if (!btn.disabled) btn.click(); return; }
  }
  if (el.tagName === "TEXTAREA" && el.dataset.session) return;   // Enter is a new line; only Send (or ⌘Enter) sends
  if (el.dataset.field) { ev.preventDefault(); return; }   // fields save with their Save button
  if (el.dataset.enter) {
    ev.preventDefault();
    const text = (ui.drafts[el.dataset.key] || "").trim();
    if (!text) return;
    delete ui.drafts[el.dataset.key];
    if (el.dataset.enter === "log") return act("log", { task: el.dataset.task, message: text }, T("Logged", "已记入日志"));
    if (el.dataset.enter === "addwatch") { ui.drafts[el.dataset.key] = text; return watchAdd(el.dataset.task); }
    if (el.dataset.enter === "spin") { ui.drafts[el.dataset.key] = text; return spinOff(el.dataset.task); }
    if (el.dataset.enter === "review") { ui.drafts[el.dataset.key] = text; return addReview(text); }
    if (el.dataset.enter === "chose") { ui.drafts[el.dataset.key] = text; return choseSend(el.dataset.ckey); }
    if (el.dataset.enter === "addtodo") return act("addtodo", { task: el.dataset.task, text }, T("Todo added", "待办已添加"));
    if (el.dataset.enter === "addref") return act("ref", { action: "add", task: el.dataset.task, ref: text }, T("Added", "已添加"));
    if (el.dataset.enter === "look-say") return lookSay(text);
    if (el.dataset.enter === "phrase-add") { if (!addPhrase(text)) ui.drafts[el.dataset.key] = text; saveDrafts(); return render(); }
  }
});


// ---- reorder projects by dragging a card on Projects & duties.
// Forgiving on purpose: anywhere on the page counts — the nearest card decides the spot. A card
// moves among the cards of its own kind (projects among projects, duties among duties); left or
// right of the nearest card in the grid.
function dropZone(ev) { return ev.target.closest && ev.target.closest("#proj-view.list"); }
function clearDropMarks() { document.querySelectorAll(".drop-before,.drop-after").forEach((n) => n.classList.remove("drop-before", "drop-after")); }
function nearestTarget(zone, x, y) {
  let best = null, dist = Infinity;
  for (const el of zone.querySelectorAll("[data-drag-project]")) {
    if ((el.dataset.kind || "") !== (ui.dragKind || "")) continue;
    const r = el.getBoundingClientRect();
    if (!r.height) continue;
    const mx = r.left + r.width / 2, my = r.top + r.height / 2;
    const d = Math.hypot(x - mx, y - my);
    if (d < dist) { dist = d; best = { el, before: x < mx }; }
  }
  return best;
}
document.addEventListener("dragstart", (ev) => {
  const el = ev.target.closest && ev.target.closest("[data-drag-project]");
  if (!el || (ev.target.closest && ev.target.closest("input, textarea, select"))) return;
  ui.dragging = el.dataset.dragProject;
  ui.dragKind = el.dataset.kind || "";
  ui.dropAt = null;
  ev.dataTransfer.effectAllowed = "move";
  ev.dataTransfer.setData("text/plain", ui.dragging);
  // Marking it has to wait a tick: changing the source element during dragstart cancels the drag.
  setTimeout(() => { if (ui.dragging) el.classList.add("dragging"); }, 0);
});
document.addEventListener("dragover", (ev) => {
  if (!ui.dragging || ui.dragCard) return;
  const zone = dropZone(ev);
  if (!zone) return;
  ev.preventDefault();
  ev.dataTransfer.dropEffect = "move";
  const t = nearestTarget(zone, ev.clientX, ev.clientY);
  clearDropMarks();
  if (!t || t.el.dataset.dragProject === ui.dragging) { ui.dropAt = null; return; }
  t.el.classList.add(t.before ? "drop-before" : "drop-after");
  ui.dropAt = { name: t.el.dataset.dragProject, before: t.before };
});
document.addEventListener("drop", (ev) => {
  const moving = ui.dragging, at = ui.dropAt;
  if (!moving || ui.dragCard || !dropZone(ev)) return;
  ev.preventDefault();
  finishDrag();
  if (!at) return;
  const order = projectNames().filter((n) => n !== moving);
  const i = order.indexOf(at.name);
  if (i < 0) return;
  order.splice(at.before ? i : i + 1, 0, moving);
  // Show the new order right away: the render at dragend would otherwise draw the old one, and
  // steady() would hold it (the pointer is still over the cards) when the saved order comes back.
  const rank = new Map(order.map((n, k) => [n, k]));
  projects().sort((a, b) => (rank.has(a.name) ? rank.get(a.name) : order.length) - (rank.has(b.name) ? rank.get(b.name) : order.length));
  for (const k of Object.keys(ui.shown)) if (k.startsWith("plist:")) delete ui.shown[k];
  act("project", { action: "order", names: order },
    ui.activeFirst ? T("Order saved — projects with live sessions still come first (Active first)", "顺序已保存——有 session 在跑的项目仍然排最前（活跃的在前）") : T("Order saved", "顺序已保存"));
});
function finishDrag() {
  ui.dragging = null;
  ui.dragKind = null;
  ui.dragCard = null;
  ui.dragFrom = null;
  ui.dragRow = null;
  ui.dropAt = null;
  clearDropMarks();
  document.querySelectorAll("[data-lane].drop").forEach((n) => n.classList.remove("drop"));
  document.querySelectorAll(".dragging").forEach((n) => n.classList.remove("dragging"));
}
document.addEventListener("dragend", () => {
  // A drag ends without a mouseup, so the pointer would read as held and keep timed refreshes
  // waiting until the next click.
  ui.pointerDown = false;
  ui.pendingRender = false;
  finishDrag();
  render();
});

// ---- drag a card to another column: that column's status (see STATUS_OF). Running is the
// sessions' to decide, so nothing is dropped there. In Focus, dropping a card in its own column
// puts it in your order (focus.json, saved with `hq focus order`).
document.addEventListener("dragstart", (ev) => {
  const card = ev.target.closest && ev.target.closest("[data-drag-card]");
  if (!card) return;
  ui.dragging = "card:" + card.dataset.dragCard;      // holds rebuilds until the drop
  ui.dragCard = card.dataset.dragCard;
  // Where the card was drawn when the drag began: a refresh mid-drag can move the task to another
  // lane in the data while the screen (held until the drop) still shows the old one.
  const from = card.closest("[data-lane]");
  ui.dragFrom = from ? from.dataset.lane : null;
  ui.dragRow = card.closest(".swim-row");
  ui.dropAt = null;
  ev.dataTransfer.effectAllowed = "move";
  // Not text/plain: dropped on a message box, that would type the task id into it.
  ev.dataTransfer.setData("application/x-hq-task", ui.dragCard);
  setTimeout(() => card.classList.add("dragging"), 0);
});
document.addEventListener("dragover", (ev) => {
  if (!ui.dragCard) return;
  let zone = ev.target.closest && ev.target.closest("[data-lane]");
  // On a project's page split into phases a card stays in its phase's row: a drop changes status, never the phase.
  if (zone && ui.dragRow && zone.closest(".swim-row") !== ui.dragRow) zone = null;
  document.querySelectorAll("[data-lane].drop").forEach((n) => { if (n !== zone) n.classList.remove("drop"); });
  clearDropMarks();
  if (!zone) { ui.dropAt = null; return; }
  ev.preventDefault();
  ev.dataTransfer.dropEffect = "move";
  zone.classList.add("drop");
  const t = taskById(ui.dragCard);
  ui.dropAt = { lane: zone.dataset.lane };
  if (t && zone.dataset.lane === ui.dragFrom && zone.closest("#today-focus")) {
    let best = null, dist = Infinity;
    for (const el of zone.querySelectorAll("[data-drag-card]")) {
      const r = el.getBoundingClientRect(), mid = r.top + r.height / 2, d = Math.abs(ev.clientY - mid);
      if (d < dist) { dist = d; best = { el, before: ev.clientY < mid }; }
    }
    if (best && best.el.dataset.dragCard !== ui.dragCard) {
      best.el.classList.add(best.before ? "drop-before" : "drop-after");
      ui.dropAt = { lane: zone.dataset.lane, id: best.el.dataset.dragCard, before: best.before };
    }
  }
});
document.addEventListener("drop", async (ev) => {
  const id = ui.dragCard, at = ui.dropAt, from = ui.dragFrom;
  if (!id) return;
  ev.preventDefault();
  finishDrag();
  const t = taskById(id);
  if (!at || !t) return render();
  if (at.lane === from) {
    if (!at.id) return render();
    const order = focusIds().filter((x) => x !== id);
    const i = order.indexOf(at.id);
    if (i < 0) return render();
    order.splice(at.before ? i : i + 1, 0, id);
    const before = focusIds();
    ui.board.focus.ids = order;                    // shows at once; the save follows
    seenBack(id);                                  // one that came back, moved by you: no longer first by itself
    for (const l of LANES) delete ui.shown["focus:" + l];   // the pointer is still over the lane
    render();
    try { await api("focus", { action: "order", tasks: order }); }
    catch (e) {
      toast(String(e.message || e), true);
      ui.board.focus.ids = before;                 // not saved: back to the order hq has
      ui.lastSig = null;
      refresh();
    }
    return;
  }
  if (at.lane === "run") { render(); return toast(T("Running is up to its sessions — start or resume one from the card", "「在跑」由 session 决定——从卡片上新开或接上一个 session"), true); }
  const status = STATUS_OF[at.lane];
  const changed = t.status !== status;
  if (changed) { if (!(await setStatus(id, status))) return; }   // failed: its error toast stays
  else render();
  // Asks, your todos or a working session keep a card where it is, whatever its status says.
  const now = taskById(id) && lane(taskById(id));
  if (now && now !== at.lane && isOpen(taskById(id))) {
    const lead = changed ? T(`${id}: status saved, but`, `${id}：状态已改，但`)
      : T(`${id} is already ${STATUS_SHORT[status] || status}, but`, `${id} 本来就是「${STATUS_SHORT[status] || status}」，但`);
    toast(now === "you" ? T(`${lead} it stays in Needs you — it has an open ask or a todo you can do now, or a session stopped to wait on you`, `${lead}它还有没答的问题、你现在能做的待办，或有 session 停下来等你，所以留在「等你」`)
      : now === "run" ? T(`${lead} a session is working on it, so it stays in Running`, `${lead}有 session 在干活，所以留在「在跑」`)
      : T(`${lead} it is in ${LANE_NAME[now]}: ${laneWhy(taskById(id), now)}`, `${lead}它在「${LANE_NAME[now]}」：${laneWhy(taskById(id), now)}`));
  }
});

// ---- Pushes (BoardPush): the Mac says when the files the board reads from change — to its own
// window directly, to a phone over a stream the page holds open (/events). While told, the timer
// only backs that up, every PUSHED_POLL_MS: for what no file says (a session's process gone, a
// hold run out). Without it — the stream down, an older pet — it reads every 4 seconds as before.
// A Peek stays on 4 seconds: a conversation's newest lines are in its transcript, which isn't watched.
const PUSHED_POLL_MS = 30000;
// A stream that has said nothing this long (the Mac pings every 25 s) is dead: opened again.
const STREAM_QUIET_MS = 60000;
window.hqPushOn = () => { ui.pushOn = true; };
window.hqPush = () => { ui.pushOn = true; pushed(); };
function pushed() {
  if (document.hidden) { ui.pushMissed = true; return; }
  if (ui.reading) { ui.pushQueued = true; return; }
  refresh("timer");
}
async function openStream() {
  if (!REMOTE || ui.stream || document.hidden || !remoteToken()) return;
  const ctl = new AbortController();
  ui.stream = ctl;
  let opened = 0, quiet = null;
  const listen = () => { clearTimeout(quiet); quiet = setTimeout(() => ctl.abort(), STREAM_QUIET_MS); };
  try {
    listen();   // a Mac that never answers counts as quiet too
    const r = await fetch("/events", { method: "POST", cache: "no-store", headers: { "X-HQ-Token": remoteToken() }, body: "{}", signal: ctl.signal });
    if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
    opened = Date.now();
    ui.pushOn = true;
    pushed();   // what changed while it was closed
    const reader = r.body.getReader(), dec = new TextDecoder();
    let buf = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      listen();
      buf += dec.decode(value, { stream: true }).replace(/\r\n?/g, "\n");
      let i;
      while ((i = buf.indexOf("\n\n")) >= 0) {
        const ev = buf.slice(0, i);
        buf = buf.slice(i + 2);
        if (/^event: changed$/m.test(ev)) pushed();
      }
    }
  } catch (e) {
    /* closed, cut off, or the Mac out of reach: the timer reads meanwhile */
  } finally {
    clearTimeout(quiet);
    if (ui.stream === ctl) { ui.stream = null; ui.pushOn = false; }
    // Again soon after a stream that lasted; backing off from a Mac that keeps refusing, or one
    // that keeps closing it at once (more boards open than it holds streams for).
    const lasted = opened && Date.now() - opened > 10000;
    ui.streamFails = lasted ? 0 : (ui.streamFails || 0) + 1;
    setTimeout(openStream, lasted ? 1000 : Math.min(60000, 2000 * 2 ** Math.min(ui.streamFails, 5)));
  }
}
document.addEventListener("visibilitychange", () => {
  // A phone in the background loses its stream anyway: closed here, opened again on return.
  if (document.hidden) { if (ui.stream) ui.stream.abort(); return; }
  openStream();
  if (ui.pushMissed || Date.now() - (ui.readAt || 0) > 4000) { ui.pushMissed = false; pushed(); }
});

refresh();
// After a pairing code from the link has bought this phone its token.
Promise.resolve(pairingClaim).finally(openStream);
setInterval(() => {
  if (document.visibilityState !== "visible" || document.hidden || ui.reading) return;
  flushPending();   // a redraw held by a hold that has since run out (holdTimed)
  if (ui.pushOn && !convTop() && Date.now() - (ui.readAt || 0) < PUSHED_POLL_MS) return;
  refresh("timer");
}, 4000);
// Not on a dropdown: its menu takes the mouseup, so the button would never read as released.
document.addEventListener("mousedown", (ev) => {
  if (ev.target.tagName !== "SELECT") { ui.pointerDown = true; ui.pressAt = Date.now(); }
}, true);
// A move with no button down: the press is over, whether or not its mouseup reached the page.
document.addEventListener("mousemove", (ev) => {
  ui.movedAt = Date.now();
  if (ui.pointerDown && ev.buttons === 0) { ui.pointerDown = false; flushPending(); }
}, true);
document.addEventListener("mouseover", (ev) => {
  const over = Boolean(ev.target.closest && ev.target.closest('.approve, [data-action="mx-send"], [data-action="mx-hand"]'));
  if (over === Boolean(ui.overApprove)) return;
  ui.overApprove = over;
  if (!over) flushPending();
}, true);
// The pointer gone from the page, or the window from the front: nothing is aimed at or pressed.
const letGo = () => {
  if (!ui.pointerDown && !ui.overApprove) return;
  ui.pointerDown = false;
  ui.overApprove = false;
  flushPending();
};
document.documentElement.addEventListener("mouseleave", letGo);
addEventListener("blur", letGo);
// Which steady() lists the pointer is over (their data-okey, inner to outer). Leaving one whose
// reorder was held back redraws.
function setHover(keys) {
  const left = [...ui.hover].some((k) => !keys.has(k));
  ui.hover = keys;
  if (left && ui.heldBack) { ui.heldBack = false; setTimeout(render, 0); }
}
document.addEventListener("mouseover", (ev) => {
  const keys = new Set();
  for (let e = ev.target.closest && ev.target.closest("[data-okey]"); e; e = e.parentElement && e.parentElement.closest("[data-okey]")) keys.add(e.dataset.okey);
  if (keys.size !== ui.hover.size || [...keys].some((k) => !ui.hover.has(k))) setHover(keys);
}, true);
document.documentElement.addEventListener("mouseleave", () => setHover(new Set()));
document.addEventListener("mouseup", () => {
  ui.pointerDown = false;
  flushPending();
}, true);
// When a selection starts (for its one-minute hold), and the held redraw once it is cleared.
document.addEventListener("selectionchange", () => {
  if (!textSelected()) { ui.selectSince = 0; flushPending(); }
  else if (!ui.selectSince) ui.selectSince = Date.now();
});
