// ------------------------------------------------------------------ reading area
// Markdown, text, HTML files and pictures open on the board itself, in a reading area docked on
// the right: one tab per file, kept until you close it (✕ or a middle click), across reloads. The
// board moves over to make room — the task window, the conversation windows and dialogs sit to its
// left — so a document reads beside the chat that named it. Narrow it by dragging its left edge;
// ⟩ tucks it into a tab at the window's edge without closing anything.
//
// Side by side shows two tabs at once: a tab or file you click goes to the side you last clicked.
// Files lists what a session made, newest first, and the folders it and its task work in.
//
// Every local link to one of these files comes here: in conversations, on cards, the task card,
// PROJECT.md, the secretary's memory and reports. A link inside a document opens in the same tab
// (← → go back and forth); ⌘-click opens a new tab. Other files and web links open as before. The
// file is read again when its tab is shown and every few seconds while it is, so an edit made
// elsewhere shows up; "Open in editor" hands the file to its app for editing.
//
// Markdown is rendered by markdown-it (vendor/markdown-it.min.js, MIT). Raw HTML in a Markdown file
// is never put on the page: the html_block / html_inline renderers below escape it (an HTML comment
// shows as a quiet note). An HTML file runs in a frame of its own (rdPage): sandboxed without
// allow-same-origin, so its scripts reach neither the board's page nor, through it, this machine.

const RD_KEY = "hq-reader";
const RD_POLL_MS = 3000;
const RD_MIN_W = 360;
// The width starts at a bit under half the window; dragging the edge sets it for good.
const rd = { tabs: [], active: -1, collapsed: false, width: Math.round(Math.min(640, window.innerWidth * 0.45)),
  // Side by side: the tab on the other side (a tab object), and which side (0 left, 1 right) the active one is on.
  // `wide`: the width then, once dragged (0: two thirds of the window).
  split: false, mate: null, side: 0, wide: 0,
  // The file list: the session and task it is about, which of its two lists, what is typed in its box.
  files: { on: false, view: "made", session: "", task: "", title: "", q: "", got: null, dirs: {}, open: new Set(), hits: null, err: "" } };
// A tab: { path, back: [], fwd: [], doc: {text | url, mtime, size} | null, err, scroll }.

const RD_KINDS = /^(md|markdown|mdown|mkd|txt|text|html?|png|jpe?g|gif|webp|svg|bmp)$/;
// (A name can hold a # itself, "p#1.png": what follows it is a heading only when the name doesn't end in a type.)
const rdExt = (p) => {
  const ext = (q) => (/\.([a-z0-9]+)$/i.exec(q.replace(/(:\d+){1,2}$/, "")) || ["", ""])[1].toLowerCase(), whole = ext(String(p || ""));
  return RD_KINDS.test(whole) ? whole : ext(String(p || "").replace(/[#?].*$/, ""));
};
const rdIsMd = (p) => /^(md|markdown|mdown|mkd)$/.test(rdExt(p));
const rdIsPage = (p) => /^html?$/.test(rdExt(p));
const rdIsPic = (p) => /^(png|jpe?g|gif|webp|svg|bmp)$/.test(rdExt(p));
const rdIsDoc = (p) => rdIsMd(p) || rdIsPage(p) || rdIsPic(p) || /^(txt|text)$/.test(rdExt(p));
const rdName = (p) => String(p).split("/").pop() || p;
const rdDir = (p) => String(p).replace(/\/[^/]*$/, "") || "/";
const rdCur = () => rd.tabs[rd.active] || null;
// (The Mac reads /private/tmp back as /tmp.)
const rdSame = (a, b) => [a, b].map((p) => p.replace(/^\/private(?=\/(tmp|var)\/)/, "")).reduce((x, y) => x === y);
const rdPhone = () => matchMedia("(max-width: 640px)").matches;
const rdOpen = () => (rd.tabs.length > 0 || rd.files.on) && !rd.collapsed;
// What each side shows, left first.
const rdTwo = () => rd.split && !rdPhone() && rd.tabs.length > 1;
function rdSlots() {
  if (!rdTwo()) return [rdCur()];
  if (!rd.tabs.includes(rd.mate) || rd.mate === rdCur()) rd.mate = rd.tabs.find((t) => t !== rdCur()) || null;
  return rd.side ? [rd.mate, rdCur()] : [rdCur(), rd.mate];
}
// The other side becomes the one a click opens into.
function rdFocusSide(i) {
  if (!rdTwo() || i === rd.side || !rd.mate) return;
  const was = rdCur();
  rd.active = rd.tabs.indexOf(rd.mate); rd.mate = was; rd.side = i;
  rdSave(); rdDrawTabs();
}

function rdSave() {
  savePref(RD_KEY, JSON.stringify({
    tabs: rd.tabs.map((t) => ({ path: t.path, back: t.back.slice(-20), fwd: t.fwd.slice(0, 20) })),
    active: rd.active, collapsed: rd.collapsed, width: rd.width, wide: rd.wide,
    split: rd.split, side: rd.side, mate: rd.tabs.indexOf(rd.mate),
  }));
}
function rdLoad() {
  try {
    const s = JSON.parse(pref(RD_KEY, "{}"));
    rd.tabs = (s.tabs || []).filter((t) => t && t.path).map((t) => ({ path: t.path, back: t.back || [], fwd: t.fwd || [], doc: null, err: "", scroll: 0 }));
    rd.active = Math.min(Math.max(0, s.active | 0), rd.tabs.length - 1);
    rd.collapsed = Boolean(s.collapsed);
    if (s.width) rd.width = s.width;
    rd.wide = Number(s.wide) || 0;
    rd.split = Boolean(s.split); rd.side = s.side ? 1 : 0; rd.mate = rd.tabs[s.mate] || null;
  } catch (e) { /* nothing kept */ }
}

// ---- markdown-it, made safe and wired to the board's links
let rdMd = null;
function rdMarkdown() {
  if (rdMd || !window.markdownit) return rdMd;
  const md = window.markdownit({ html: true, linkify: true, breaks: false, typographer: false });
  // html: true only so a comment or tag is a token of its own: it is escaped here, never kept.
  md.renderer.rules.html_block = (tokens, i) => {
    const c = tokens[i].content;
    const m = /^\s*<!--([\s\S]*?)-->\s*$/.exec(c);
    // A comment's lines lose the indent they had in the source.
    const note = m ? m[1].split("\n").map((l) => l.trim()).join("\n").trim() : "";
    return m ? (note ? `<div class="rd-cmt">${esc(note)}</div>` : "") : `<p class="rd-raw">${esc(c)}</p>`;
  };
  md.renderer.rules.html_inline = (tokens, i) => {
    const c = tokens[i].content;
    return /^<!--/.test(c) ? `<span class="rd-cmt">${esc(c.replace(/^<!--|-->$/g, "").trim())}</span>` : esc(c);
  };
  md.renderer.rules.link_open = (tokens, i, opts, env) => {
    const href = tokens[i].attrGet("href") || "";
    if (/^(https?:|mailto:)/i.test(href)) return `<a href="${webHref(href)}" data-action="link" data-url="${esc(href)}" title="${esc(href)}">`;
    if (href.startsWith("#")) {
      let id = href.slice(1);
      try { id = decodeURIComponent(id); } catch (e) { /* a broken escape: as written */ }
      return `<a href="#" data-action="rd-anchor" data-id="${esc(rdSlug(id))}">`;
    }
    // Another scheme (not "notes.md:12", a file and its line): nothing to open.
    if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(href)) return `<a class="rd-dead" title="${esc(href)}">`;
    return `<a href="#" class="path" data-action="link" data-path="${esc(rdJoin(env.dir, href))}" title="${esc(href)}">`;
  };
  md.renderer.rules.image = (tokens, i, opts, env) => {
    const t = tokens[i], src = t.attrGet("src") || "", alt = t.content || rdName(src);
    return /^https?:/i.test(src)
      ? `<a href="${webHref(src)}" class="rd-img" data-action="link" data-url="${esc(src)}">🖼 ${esc(alt)}</a>`
      : `<a href="#" class="rd-img path" data-action="link" data-path="${esc(rdJoin(env.dir, src))}">🖼 ${esc(alt)}</a>`;
  };
  // Code blocks through the board's own renderer: templates (```diff, ```draft) and clickable URLs.
  md.renderer.rules.fence = (tokens, i, opts, env) => {
    const t = tokens[i], info = (t.info || "").trim().split(/\s+/)[0];
    if (/^```/m.test(t.content)) return `<pre><code>${linkifyCode(t.content.replace(/\n$/, ""))}</code></pre>`;
    return markdown("```" + info + "\n" + t.content + "```", `rd|${env.path}`);
  };
  md.renderer.rules.code_block = (tokens, i) => `<pre><code>${linkifyCode(tokens[i].content.replace(/\n$/, ""))}</code></pre>`;
  md.renderer.rules.heading_open = (tokens, i) => {
    const inl = tokens[i + 1];
    return `<${tokens[i].tag} id="rd-h-${esc(rdSlug(inl ? inl.content : ""))}">`;
  };
  rdMd = md;
  return md;
}
const rdSlug = (s) => String(s).toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s+/g, "-");
// A link in a document, made a path: relative to the document's folder, `#…` and `?…` dropped.
function rdJoin(dir, href) {
  let h = String(href).replace(/[#?].*$/, "");
  try { h = decodeURIComponent(h); } catch (e) { /* keep it as written */ }
  if (!h) return "";
  if (h.startsWith("/") || h.startsWith("~") || /^[a-z]:[\\/]/i.test(h)) return h;
  const out = (dir || "").split("/");
  for (const part of h.split("/")) {
    if (part === "..") { if (out.length > 1) out.pop(); } else if (part && part !== ".") out.push(part);
  }
  return out.join("/") || "/";
}

// Front matter (a task card's YAML head) as a small table above the document.
function rdFront(text) {
  const m = /^---\n([\s\S]*?)\n---\n?/.exec(text);
  if (!m) return { meta: "", body: text };
  const rows = m[1].split("\n").map((l) => /^([\w-]+):\s*(.*)$/.exec(l)).filter(Boolean)
    .map(([, k, v]) => `<tr><th>${esc(k)}</th><td>${inline(v.replace(/\s+#\s.*$/, "").replace(/^"(.*)"$/, "$1"))}</td></tr>`);
  return { meta: rows.length ? `<table class="rd-front">${rows.join("")}</table>` : "", body: text.slice(m[0].length) };
}

function rdRender(tab) {
  const d = tab.doc;
  if (!d) return tab.err ? `<div class="rd-err">${esc(tab.err)}</div>` : `<div class="empty">${T("Loading…", "加载中…")}</div>`;
  const stale = tab.err ? `<div class="rd-stale">${T("Can't read it right now — showing the last version read.", "现在读不到——显示的是上次读到的内容。")} <span>${esc(tab.err)}</span></div>` : "";
  return stale + rdRenderDoc(tab, d);
}
function rdRenderDoc(tab, d) {
  if (rdIsPic(tab.path)) return `<div class="rd-pic"><img src="${esc(d.url)}" alt="${esc(rdName(tab.path))}"></div>`;
  if (!rdIsMd(tab.path)) return `<pre class="rd-txt">${linkifyCode(d.text)}</pre>`;
  const md = rdMarkdown();
  if (!md) return `<div class="md">${markdown(d.text, `rd|${tab.path}`)}</div>`;
  const { meta, body } = rdFront(d.text);
  let html;
  try { html = md.render(body, { dir: rdDir(tab.path), path: tab.path }); }
  // Whatever a document holds, it still shows: as plain text if it can't be rendered.
  catch (e) { return `<pre class="rd-txt">${linkifyCode(d.text)}</pre>`; }
  // Task-list items, as GitHub draws them.
  return meta + html.replace(/<li>(<p>)?\[([ xX])\]\s/g, (_, p, x) => `<li class="task-li">${p || ""}<span class="tick">${x === " " ? "☐" : "☑"}</span> `);
}

// ---- an HTML file, in a frame of its own
// The frame has no address, so what the page loads from beside it (pictures, styles, scripts by a
// relative path) is read and put in the page first; what it names on the web loads as in a browser.
const RD_PAGE_FILES = 80;
async function rdPage(path, text) {
  const doc = new DOMParser().parseFromString(text, "text/html"), got = new Map();
  // <base>: on the web, relative addresses are the web's; a folder here, they start from it.
  const baseEl = doc.querySelector("base[href]"), base = baseEl ? baseEl.getAttribute("href").trim() : "";
  const webBase = /^(https?:)?\/\//i.test(base);
  const from = webBase || (/^[a-z][a-z0-9+.-]*:/i.test(base) && !/^file:\/\/\//i.test(base)) ? ""
    : base.replace(/^file:\/\/(\/[a-z]:)?/i, (_, d) => (d ? d.slice(1) : "")).replace(/[#?].*$/, "").replace(/(^|\/)(\.\.?)$/, "$1$2/").replace(/[^/]*$/, "");
  const dir = from ? rdJoin(rdDir(path), from) : rdDir(path);
  if (base && !webBase) baseEl.removeAttribute("href");
  const local = (u) => !webBase && u && !/^([a-z][a-z0-9+.-]*:|\/\/|#)/i.test(u.trim());
  const load = (p) => {
    if (!got.has(p)) got.set(p, got.size >= RD_PAGE_FILES ? Promise.resolve("") : apiObj("read-asset", { path: p, page: path }).then((r) => r.url || "", () => ""));
    return got.get(p);
  };
  const text64 = (u) => new TextDecoder().decode(Uint8Array.from(atob(u.split(",")[1] || ""), (c) => c.charCodeAt(0)));
  const css = async (t, d) => {
    const names = [...new Set([...t.matchAll(/url\(\s*(["']?)([^"')]+)\1\s*\)/g)].map((m) => m[2]).filter(local))];
    const urls = new Map(await Promise.all(names.map(async (n) => [n, await load(rdJoin(d, n))])));
    return t.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, (all, q, n) => (urls.get(n) ? `url("${urls.get(n)}")` : all));
  };
  const jobs = [];
  for (const el of doc.querySelectorAll("img[src], source[src], script[src], input[type=image][src]")) {
    const u = el.getAttribute("src");
    if (local(u)) jobs.push(load(rdJoin(dir, u)).then((x) => { if (x) el.setAttribute("src", x); }));
  }
  for (const el of doc.querySelectorAll("img[srcset], source[srcset]")) {
    const sets = [...el.getAttribute("srcset").matchAll(/\s*(\S*[^\s,])(?:\s+([^,]*))?\s*(?:,|$)/g)].map((m) => [m[1], (m[2] || "").trim()]);
    if (!sets.some(([u]) => local(u))) continue;
    jobs.push(Promise.all(sets.map(async ([u, size]) => [local(u) ? await load(rdJoin(dir, u)) : u, size])).then((xs) => {
      const have = xs.filter(([u]) => u).map((x) => x.join(" ").trim()).join(", ");
      have ? el.setAttribute("srcset", have) : el.removeAttribute("srcset");
    }));
  }
  for (const el of doc.querySelectorAll("[style*='url(' i]")) jobs.push(css(el.getAttribute("style"), dir).then((t) => el.setAttribute("style", t)));
  for (const el of doc.querySelectorAll("link[href]")) {
    const u = el.getAttribute("href");
    if (!local(u) || !/\b(stylesheet|icon)\b/i.test(el.rel) || /\balternate\b/i.test(el.rel)) continue;
    const p = rdJoin(dir, u);
    jobs.push(load(p).then(async (x) => {
      if (!x || !/\bstylesheet\b/i.test(el.rel)) return;
      const st = doc.createElement("style");
      if (el.media) st.media = el.media;
      st.textContent = await css(text64(x), rdDir(p));
      el.replaceWith(st);
    }));
  }
  for (const el of doc.querySelectorAll("style")) jobs.push(css(el.textContent, dir).then((t) => { if (t !== el.textContent) el.textContent = t; }));
  await Promise.all(jobs);
  // Links leave the frame through the board: a web page to the browser, a file to a tab here.
  const hand = doc.createElement("script");
  const js = (x) => JSON.stringify(x).replace(/</g, "\\u003c");
  hand.textContent = `document.addEventListener("click",function(e){var a=e.target.closest&&e.target.closest("a[href]");if(!a||e.defaultPrevented)return;` +
    `var h=a.getAttribute("href").trim(),i=h.indexOf("#"),n=i<0?"":h.slice(0,i),d=function(x){try{return decodeURIComponent(x)}catch(_){return x}};` +
    `if(i>=0&&(!n||d(n).replace(/^\\.\\//,"")===${js(rdName(path))})){e.preventDefault();var k=h.slice(i+1);try{location.hash=k}catch(_){}` +
    `var t=k&&(document.getElementById(d(k))||document.getElementsByName(d(k))[0]);t?t.scrollIntoView():(!k||k==="top")&&scrollTo(0,0);return}` +
    `if(/^javascript:/i.test(h))return;e.preventDefault();if(${webBase})h=a.href;else if(!/^([a-z][a-z0-9+.-]*:|\\/)/i.test(h))h=${js(from)}+h;` +
    `parent.postMessage({hqLink:h,tab:e.metaKey||e.ctrlKey},"*")});`;
  (doc.body || doc.documentElement).appendChild(hand);
  return "<!doctype html>\n" + doc.documentElement.outerHTML;
}
// Only from a frame of ours that you are in (a page can't open things on its own from behind).
window.addEventListener("message", (ev) => {
  const h = ev.data && typeof ev.data === "object" ? ev.data.hqLink : null;
  const f = typeof h === "string" && [...document.querySelectorAll("#reader iframe.rd-page")].find((x) => x.contentWindow === ev.source);
  if (!f || document.activeElement !== f || performance.now() - (rd.linkAt || -400) < 400) return;
  rd.linkAt = performance.now();
  if (/^(https?:|mailto:)/i.test(h)) return act2("openURL", { url: h });
  if (/^([a-z][a-z0-9+.-]*:|\/\/)/i.test(h)) return;
  const pane = f.closest(".rd-pane");
  rdFocusSide(Number(pane.dataset.side));
  const p = rdJoin(rdDir(rdCur().path), h);
  if (rdIsDoc(p)) return openDoc(p, "", { inPlace: !ev.data.tab, page: true });
  toast(T(`Not opened from the page: ${p}`, `网页里的这个链接没有打开：${p}`));
});

// ---- opening, reading, closing
// Reads the tab's file again. The tab may have moved to another file by the time the answer
// comes (a link followed, ← →): then the answer is dropped. A failed read keeps what is shown
// (an editor's save can remove the file for a moment) and marks it; with nothing shown yet, the
// error is what shows.
// One file from disk: its text, or its data for a picture. An HTML file that isn't UTF-8 comes back
// with replacement marks: read again as bytes, in the character set it names.
async function rdRead(path, cwd, since) {
  const args = { path, cwd: cwd || "" };
  if (since) args.since = since;
  const r = await apiObj(rdIsPic(path) ? "read-asset" : "read-doc", args);
  if (!rdIsPage(path) || !r.text || !r.text.includes("\ufffd")) return r;
  const wide = r.text.startsWith("\ufffd\ufffd");   // (UTF-16 begins with a mark of its own)
  let set = (/<meta[^>]+charset\s*=\s*["']?\s*([\w-]+)/i.exec(r.text.slice(0, 4096)) || [])[1];
  if (!wide && (!set || /^utf-?8$/i.test(set))) return r;
  try {
    const a = await apiObj("read-asset", { path: r.path });
    const bytes = Uint8Array.from(atob(a.url.split(",")[1]), (c) => c.charCodeAt(0));
    if (bytes[0] === 0xff && bytes[1] === 0xfe) set = "utf-16le";
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) set = "utf-16be";
    if (set) r.text = new TextDecoder(set).decode(bytes);
  } catch (e) { /* a set the browser doesn't know: as it came */ }
  return r;
}
async function rdFetch(tab, force) {
  const path = tab.path;
  try {
    const r = await rdRead(path, "", !force && tab.doc ? tab.doc.mtime : 0);
    if (tab.path !== path) return false;
    if (r.tooBig) throw new Error(T("It has grown too big to show here", "文件变得太大，这里不显示了"));
    const was = tab.err;
    tab.err = "";
    if (r.unchanged) return Boolean(was);
    tab.doc = rdGot(r);
    return true;
  } catch (e) {
    if (tab.path !== path) return false;
    const err = String(e.message || e), changed = err !== tab.err;
    tab.err = err;
    return changed;
  }
}

const rdGot = (r) => ({ text: r.text || "", url: r.url || "", mtime: r.mtime, size: r.size });
// Open `raw` (as written; relative to `cwd`) in the reading area: its tab if it has one, else a
// new tab — or, from inside the reading area without ⌘, in place of the document showing.
async function openDoc(raw, cwd, opt = {}) {
  let r;
  try { r = await rdRead(raw, cwd); }
  catch (e) { if (!opt.quiet) toast(String(e.message || e), true); return false; }
  const path = r.path;
  if (r.tooBig) {   // too big to show here: in its own app (not when a page asks: its script could)
    if (opt.page) toast(T(`Too big to show here: ${path}`, `太大了，这里不显示：${path}`), true);
    else act2("openPath", { path });
    return "app";
  }
  const doc = rdGot(r);
  const cur = rdCur();
  const have = rd.tabs.findIndex((t) => t.path === path);
  if (have >= 0) {
    if (rdTwo() && rd.tabs[have] === rd.mate) rdFocusSide(1 - rd.side);   // it is on the other side already
    rd.active = have;
    rd.tabs[have].doc = doc;
    rd.tabs[have].err = "";
  } else if (opt.inPlace && cur) {
    cur.back.push(cur.path);
    cur.fwd = [];
    Object.assign(cur, { path, doc, err: "", scroll: 0 });
  } else {
    if (rd.split && rd.tabs.length === 1) { rd.mate = cur; rd.side = 1; }   // into the side left empty
    rd.tabs.splice(rd.active + 1, 0, { path, back: [], fwd: [], doc, err: "", scroll: 0 });
    rd.active += 1;
  }
  rd.collapsed = false;
  if (rdPhone()) rd.files.on = false;   // the list covers the document there
  rdSave();
  drawReader();
  return true;
}
// Every file a reply names, a tab each; the first one shows.
async function openAll(paths, at) {
  let first = null, missed = [];
  for (const raw of paths) {
    const p = await locateFile(raw, at, true);
    const got = p && (await openDoc(p, at.cwd, { quiet: true }));   // true: in a tab, "app": in its own app
    if (got === true) first = first || rdCur().path;
    else if (!got) missed.push(rdName(raw));
  }
  const i = rd.tabs.findIndex((t) => t.path === first);
  if (i >= 0) rdShow(i);
  if (missed.length) toast(T(`Not found: ${missed.join(", ")}`, `找不到：${missed.join("、")}`), true);
}

async function rdShow(i) {
  if (rdTwo() && rd.tabs[i] === rd.mate) rdFocusSide(1 - rd.side);
  rd.active = i;
  if (rdPhone()) rd.files.on = false;
  rdSave();
  drawReader();
  const t = rdCur();
  if (t && (await rdFetch(t))) drawReader();
}

function rdClose(i) {
  const cur = rdCur(), gone = rd.tabs[i];
  rd.tabs.splice(i, 1);
  if (gone === rd.mate) rd.mate = null;
  // The tab beside it takes its place — not the one the other side shows, if there is another.
  if (gone === cur) {
    const near = rd.tabs[Math.min(i, rd.tabs.length - 1)];
    const next = rdTwo() && near === rd.mate ? rd.tabs.find((t) => t !== rd.mate) || near : near;
    rd.active = next ? rd.tabs.indexOf(next) : -1;
  } else rd.active = rd.tabs.indexOf(cur);
  if (rd.tabs.length < 2) { rd.side = 0; rd.mate = null; }
  rdSave();
  drawReader();
  const t = rdCur();
  if (t && !t.doc) rdFetch(t).then((changed) => changed && drawReader());
}

async function rdGo(dir) {
  const t = rdCur();
  if (!t) return;
  const from = dir < 0 ? t.back : t.fwd, to = dir < 0 ? t.fwd : t.back;
  if (!from.length) return;
  const path = dir < 0 ? from.pop() : from.shift();
  dir < 0 ? to.unshift(t.path) : to.push(t.path);
  Object.assign(t, { path, doc: null, err: "", scroll: 0 });
  rdSave();
  drawReader();
  await rdFetch(t, true);
  drawReader();
}

// ---- drawing
function readerWidth() {
  const list = rd.files.on ? 230 : 0, w = rdTwo() ? rd.wide || window.innerWidth * 0.66 : rd.width + list;
  return Math.round(Math.max(rdTwo() ? RD_MIN_W * 1.5 : RD_MIN_W, Math.min(w, window.innerWidth * 0.72)));
}
const RD_ICO = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;

// The frame stays while it is open; each side is redrawn only when what it shows has changed, so a
// page in it keeps running and a document keeps its place.
function drawReader() {
  const el = $("#reader"), pill = $("#reader-pill");
  if (!el || !pill) return;
  const showing = rdOpen();
  document.body.classList.toggle("reading", showing);
  document.body.style.setProperty("--reader-w", `${readerWidth()}px`);
  pill.hidden = !(rd.tabs.length && rd.collapsed);
  pill.innerHTML = rd.tabs.length ? `<span class="rp-ico">📄</span><span class="rp-n">${rd.tabs.length}</span>` : "";
  pill.title = T(`Reading area: ${rd.tabs.length} open — click to show`, `阅读区：开着 ${rd.tabs.length} 个文档——点开`);
  // (Tucked away it stays as it is: a page in it keeps running.)
  if (!showing) { el.hidden = true; if (!rd.tabs.length) el.innerHTML = ""; return; }
  const back = el.hidden;
  if (!el.querySelector(".rd-main")) {
    el.innerHTML = `<div class="rd-grip" title="${T("Drag to resize", "拖动调整宽度")}"></div><aside class="rd-files" hidden></aside>
      <div class="rd-main"><div class="rd-tabs" role="tablist"></div><div class="rd-panes"></div></div>`;
  }
  el.hidden = false;
  rdDrawTabs();
  rdDrawFiles();
  const box = el.querySelector(".rd-panes"), slots = rdSlots();
  // A document stays in the pane it has, whichever side it is on now: moving a page's frame in the
  // document would load it again, so the panes' order is the style's.
  const free = [...box.children], mine = slots.map((t) => {
    const k = free.findIndex((p) => t && p.rdTab === t);
    return k < 0 ? null : free.splice(k, 1)[0];
  });
  slots.forEach((t, i) => {
    const p = mine[i] || free.shift() || box.appendChild(Object.assign(document.createElement("section"), { className: "rd-pane", innerHTML: `<div class="rd-bar"></div><div class="rd-body"></div>` }));
    p.rdTab = t;
    p.style.order = i;
    p.classList.toggle("rd-right", i > 0);
    rdDrawPane(p, t, i);
    if (back && t) rdScrollTo(p.querySelector(".rd-body"), t.scroll || 0);
  });
  free.forEach((p) => p.remove());
}
// Scrolls a document to `top`, now or once its pictures have made it long enough (the scroll
// listener below leaves the tab's place alone until you scroll it yourself).
function rdScrollTo(body, top) {
  body.scrollTop = top;
  body.rdWant = body.scrollTop < top - 1 ? { top, at: body.scrollTop } : null;
}
function rdDrawTabs() {
  const box = $("#reader .rd-tabs");
  if (!box) return;
  const two = rdTwo(), shown = rdSlots(), left = box.querySelector(".rd-tl") ? box.querySelector(".rd-tl").scrollLeft : 0;
  box.innerHTML = `<div class="rd-tl">${rd.tabs.map((x, i) => `<div class="rd-tab ${shown.includes(x) ? "on" : ""} ${two && i === rd.active ? "rd-act" : ""}" role="tab" aria-selected="${i === rd.active}" data-action="rd-tab" data-i="${i}" title="${esc(tildePath(x.path))}">
      <span class="rd-tn">${esc(rdName(x.path))}</span><button class="rd-x" data-action="rd-close" data-i="${i}" title="${T("Close", "关闭")}" aria-label="${T("Close", "关闭")}">✕</button></div>`).join("")}</div>
      <button class="btn small ghost ${rd.files.on ? "on" : ""}" data-action="rd-files" aria-pressed="${rd.files.on}" title="${T("Files: what the session made, and its folders", "文件：session 写过的文件和它的目录")}">${T("Files", "文件")}</button>
      <button class="btn small ghost rd-two ${two ? "on" : ""}" data-action="rd-split" aria-pressed="${two}" ${rd.tabs.length > 1 ? "" : "disabled"} title="${T("Two documents side by side", "左右并排看两个文档")}">${T("Side by side", "并排")}</button>
      <button class="ibtn rd-hide" data-action="rd-collapse" title="${T("Tuck the reading area away (documents stay open)", "收起阅读区（文档不关）")}" aria-label="${T("Hide", "收起")}">${RD_ICO('<path d="M9 6l6 6-6 6"/>')}</button>`;
  box.querySelector(".rd-tl").scrollLeft = left;
  const on = box.querySelectorAll(".rd-tab")[rd.active];
  if (on) on.scrollIntoView({ block: "nearest", inline: "nearest" });
  document.querySelectorAll("#reader .rd-pane").forEach((p) => p.classList.toggle("rd-act", two && Number(p.dataset.side) === rd.side));
}
function rdDrawPane(el, t, side) {
  el.dataset.side = side;
  el.classList.toggle("rd-act", rdTwo() && side === rd.side);
  const body = el.querySelector(".rd-body");
  if (!t) {
    el.dataset.key = "";
    el.querySelector(".rd-bar").innerHTML = "";
    body.className = "rd-body";
    body.innerHTML = `<div class="empty">${T("Pick a file from the list.", "从列表里点一个文件。")}</div>`;
    return;
  }
  const bar = `<button class="ibtn" data-action="rd-back" ${t.back.length ? "" : "disabled"} title="${T("Back", "后退")}" aria-label="${T("Back", "后退")}">${RD_ICO('<path d="M15 6l-6 6 6 6"/>')}</button>
      <button class="ibtn" data-action="rd-fwd" ${t.fwd.length ? "" : "disabled"} title="${T("Forward", "前进")}" aria-label="${T("Forward", "前进")}">${RD_ICO('<path d="M9 6l6 6-6 6"/>')}</button>
      <span class="rd-path" title="${esc(t.path)}">\u200e${esc(tildePath(t.path))}\u200e</span>
      <button class="btn small ghost rd-cp" data-action="rd-copy-path" title="${T("Copy the path", "复制路径")}">${T("Copy path", "复制路径")}</button>
      ${rdIsPic(t.path) ? "" : `<button class="btn small ghost rd-cp" data-action="rd-copy-md" ${t.doc ? "" : "disabled"} title="${T("Copy the file's source text (Markdown as written, links and all)", "复制文件的原文，Markdown 的链接原样保留")}">${T("Copy source", "复制原文")}</button>`}
      <button class="btn small" data-action="rd-edit" title="${rdIsPage(t.path) || rdIsPic(t.path) ? T("Open it with its own app", "用默认程序打开") : T("Open in its editor to change it — the reading area shows your edits", "用编辑器打开来修改——改完这里会跟着更新")}">${rdIsPage(t.path) ? T("In browser", "用浏览器打开") : rdIsPic(t.path) ? T("Open", "用默认程序打开") : T("Open in editor", "用编辑器打开")}</button>`;
  if (el.dataset.bar !== bar) { el.dataset.bar = bar; el.querySelector(".rd-bar").innerHTML = bar; }
  const same = el.dataset.path === t.path, page = rdIsPage(t.path) && t.doc;
  // (A failed read of a page is noted above it, below: the page itself keeps running.)
  const key = [t.path, t.doc ? t.doc.mtime + ":" + t.doc.size : "", page ? "" : t.err, LANG].join("|");
  if (page) {
    const note = el.dataset.key === key && body.querySelector(".rd-stale");
    if (note) note.remove();
    if (el.dataset.key === key && t.err) body.insertAdjacentHTML("afterbegin", `<div class="rd-stale">${esc(t.err)}</div>`);
  }
  if (el.dataset.key === key) return;
  el.dataset.key = key; el.dataset.path = t.path;
  body.className = "rd-body" + (page ? " page" : "");
  if (page) {
    body.innerHTML = (t.err ? `<div class="rd-stale">${esc(t.err)}</div>` : "") + `<iframe class="rd-page" sandbox="allow-scripts allow-forms" title="${esc(rdName(t.path))}"></iframe>`;
    const f = body.querySelector("iframe");
    rdPage(t.path, t.doc.text).then((html) => { if (f.isConnected && el.dataset.key === key) f.srcdoc = html; });
    return;
  }
  const keep = same && !body.rdWant ? body.scrollTop : t.scroll || 0;
  body.innerHTML = `<article class="rd-doc md">${rdRender(t)}</article>`;
  t.scroll = keep;
  rdScrollTo(body, keep);
  // Pictures a document shows from beside it, in place of their links.
  body.querySelectorAll("a.rd-img.path").forEach((a) => {
    if (rdIsPic(a.dataset.path)) apiObj("read-asset", { path: a.dataset.path }).then((r) => {
      if (!a.isConnected || !r.url) return;
      const img = new Image();
      img.alt = a.textContent.replace(/^🖼 /, ""); img.src = r.url;
      img.onload = () => { if (body.rdWant && img.isConnected) rdScrollTo(body, body.rdWant.top); };
      a.replaceChildren(img);
    }, () => {});
  });
}
document.addEventListener("scroll", (ev) => {
  const p = ev.target.classList && ev.target.classList.contains("rd-body") && ev.target.closest(".rd-pane");
  const t = p && p.rdTab, want = ev.target.rdWant;
  if (!t || p.dataset.path !== t.path || !ev.target.clientHeight) return;
  if (want && Math.abs(ev.target.scrollTop - want.at) < 2) return;
  ev.target.rdWant = null;
  t.scroll = ev.target.scrollTop;
}, true);

// ---- the file list
async function rdFiles(at) {
  const f = rd.files;
  if (at && (at.session !== f.session || at.task !== f.task)) Object.assign(f, { session: at.session, task: at.task, title: at.title || "", got: null, dirs: {}, open: new Set(), hits: null, q: "", err: "" });
  f.on = true; rd.collapsed = false;
  drawReader();
  const { session, task } = f;
  if (!session && !task) return;
  const mine = () => f.session === session && f.task === task;
  try {
    const got = await apiObj("files", { session, task });
    if (!mine()) return;
    f.got = got; f.err = "";
    if (!list(got.files).length) f.view = "dirs";   // it made none: its folders, then
    if (list(got.roots).length === 1) { f.open.add(got.roots[0]); rdDir1(got.roots[0]); }
  } catch (e) { if (mine()) f.err = String(e.message || e); }
  rdDrawFiles();
}
async function rdDir1(dir) {
  const f = rd.files, { session, task } = f;
  try { const r = await apiObj("files", { session, task, dir }); if (f.session === session && f.task === task) f.dirs[dir] = r; }
  catch (e) { if (f.session === session && f.task === task) f.dirs[dir] = { err: String(e.message || e) }; }
  rdDrawFiles();
}
let rdFindTimer = 0;
function rdFind(q) {
  const f = rd.files, { session, task } = f;
  f.q = q; f.hits = null;
  clearTimeout(rdFindTimer);
  rdDrawList();
  if (f.view !== "dirs" || !q.trim()) return;
  rdFindTimer = setTimeout(async () => {
    let r;
    try { r = await apiObj("files", { session, task, find: q.trim() }); } catch (e) { r = { files: [], err: String(e.message || e) }; }
    if (f.q === q && f.session === session && f.task === task) { f.hits = r; rdDrawList(); }
  }, 250);
}
function rdRow(x, where) {
  const kind = rdIsPic(x.path) ? T("pic", "图") : rdIsPage(x.path) ? "HTML" : rdIsMd(x.path) ? "MD" : "TXT";
  return `<button class="rd-f ${rdSlots().some((t) => t && rdSame(t.path, x.path)) ? "on" : ""}" data-action="rd-file" data-path="${esc(x.path)}" title="${esc(tildePath(x.path))}"><span class="k">${kind}</span>
    <span class="n">${esc(rdName(x.path))}${where ? `<small>${esc(rdName(rdDir(x.path)))}/</small>` : ""}</span><time>${ago(new Date(x.mtime * 1000).toISOString())}</time></button>`;
}
function rdTree(dir) {
  const f = rd.files, on = f.open.has(dir), d = f.dirs[dir];
  const kids = !on ? "" : !d ? `<div class="rd-note">${T("Loading…", "加载中…")}</div>` : d.err ? `<div class="rd-note">${esc(d.err)}</div>`
    : list(d.dirs).map(rdTree).join("") + list(d.files).map((x) => rdRow(x)).join("")
      + (d.other ? `<div class="rd-note">${T(`${d.other} other file${d.other === 1 ? "" : "s"} it can't show`, `另有 ${d.other} 个不能预览的文件`)}</div>` : "")
      + (!list(d.dirs).length && !list(d.files).length && !d.other ? `<div class="rd-note">${T("Empty", "空的")}</div>` : "");
  return `<button class="rd-d" data-action="rd-dir" data-path="${esc(dir)}" aria-expanded="${on}" title="${esc(tildePath(dir))}"><span class="tw">${on ? "▾" : "▸"}</span>${esc(list(f.got && f.got.roots).includes(dir) ? tildePath(dir) : rdName(dir) + "/")}</button>
    ${on ? `<div class="rd-kids">${kids}</div>` : ""}`;
}
function rdListHTML() {
  const f = rd.files, q = f.q.trim().toLowerCase();
  if (!f.session && !f.task) return `<div class="rd-note">${T("Open Files from a task's window or a session's conversation: it lists that session's.", "从任务窗口或 session 的对话里点「文件」，这里就列出那个 session 的文件。")}</div>`;
  if (f.err) return `<div class="rd-note">${esc(f.err)}</div>`;
  if (!f.got) return `<div class="rd-note">${T("Loading…", "加载中…")}</div>`;
  if (f.view === "dirs") {
    if (!q) return list(f.got.roots).map(rdTree).join("") || `<div class="rd-note">${T("No folder is known for it.", "不知道它在哪个目录工作。")}</div>`;
    if (!f.hits) return `<div class="rd-note">${T("Searching…", "正在找…")}</div>`;
    if (f.hits.err) return `<div class="rd-note">${esc(f.hits.err)}</div>`;
    return (list(f.hits.files).map((x) => rdRow(x, true)).join("") || `<div class="rd-note">${T("No file by that name.", "没有这个名字的文件。")}</div>`)
      + (f.hits.partial ? `<div class="rd-note">${T("There are too many files to search them all: the deepest folders were left out.", "文件太多，没有全部搜完：最里层的目录没搜到。")}</div>` : "")
      + (f.hits.more ? `<div class="rd-note">${T("There are more: type more of the name.", "还有更多，名字再打长一点。")}</div>` : "");
  }
  const xs = list(f.got.files).filter((x) => !q || rdName(x.path).toLowerCase().includes(q));
  return xs.map((x) => rdRow(x, true)).join("") || `<div class="rd-note">${q ? T("No file by that name.", "没有这个名字的文件。") : T("This session has made no document or picture yet.", "这个 session 还没写过文档或图片。")}</div>`;
}
function rdDrawList() {
  const box = $("#reader .rd-ls");
  if (!box) return;
  const top = box.scrollTop;
  box.innerHTML = rdListHTML();
  box.scrollTop = top;
}
function rdDrawFiles() {
  const el = $("#reader .rd-files"), f = rd.files;
  if (!el) return;
  $("#reader").classList.toggle("listing", f.on);
  el.hidden = !f.on;
  if (!f.on) { el.innerHTML = ""; return; }
  if (!el.querySelector("input")) {
    el.innerHTML = `<div class="rd-fh"></div><input type="search" class="rd-q" placeholder="${T("Find by name", "按文件名找")}" aria-label="${T("Find by name", "按文件名找")}" autocomplete="off"><div class="rd-ls"></div>`;
  }
  const box = el.querySelector(".rd-q");
  if (box.value !== f.q) box.value = f.q;
  el.querySelector(".rd-fh").innerHTML = `${f.title ? `<div class="rd-ft" title="${esc(f.title)}">${esc(f.title)}</div>` : ""}<div class="seg">${[["made", T("This session", "本 session")], ["dirs", T("Folders", "目录")]].map(([v, w]) => `<button class="${f.view === v ? "on" : ""}" data-action="rd-view" data-v="${v}">${w}</button>`).join("")}</div>`;
  rdDrawList();
}
document.addEventListener("input", (ev) => { if (ev.target.classList && ev.target.classList.contains("rd-q")) rdFind(ev.target.value); });

// ---- events
async function readerAction(action, d, ev) {
  switch (action) {
    case "rd-tab":
      if (ev.target.closest(".rd-x")) return true;
      return rdShow(Number(d.i)), true;
    case "rd-close": return rdClose(Number(d.i)), true;
    case "rd-split":
      rd.split = !rdTwo();
      if (rd.split) { rd.side = 0; rd.mate = null; rdSlots(); }
      else rd.side = 0;
      rdSave(); drawReader();
      if (rdTwo() && !rd.mate.doc) rdFetch(rd.mate).then(() => drawReader());
      return true;
    case "rd-files":
      if (!d.session && !d.task && rd.files.on) { rd.files.on = false; drawReader(); return true; }
      return rdFiles(d.session || d.task ? { session: d.session || "", task: d.task || "", title: d.title || "" } : null), true;
    case "rd-view": rd.files.view = d.v; rdDrawFiles(); if (rd.files.q) rdFind(rd.files.q); return true;
    case "rd-file": openDoc(d.path, "").then(() => rdDrawList()); return true;
    case "rd-dir": {
      const f = rd.files;
      if (f.open.has(d.path)) f.open.delete(d.path);
      else { f.open.add(d.path); rdDir1(d.path); }
      rdDrawList();
      return true;
    }
    case "rd-collapse": rd.collapsed = true; rdSave(); return drawReader(), true;
    case "rd-expand": {
      rd.collapsed = false; rdSave();
      const t = rdCur();
      drawReader();
      if (t && (await rdFetch(t))) drawReader();
      return true;
    }
    case "rd-back": return rdGo(-1), true;
    case "rd-fwd": return rdGo(1), true;
    case "rd-edit": { const t = rdCur(); if (t) act2("openPath", { path: t.path }); return true; }
    case "rd-copy-path": { const t = rdCur(); if (t) copyText(t.path, T("Path copied", "已复制路径")); return true; }
    case "rd-copy-md": { const t = rdCur(); if (t && t.doc) copyText(t.doc.text, T("Source copied", "已复制原文")); return true; }
    case "rd-anchor": {
      const h = ev.target.closest(".rd-body").querySelector("#" + CSS.escape(`rd-h-${d.id}`));   // (the other side can have it too)
      if (h) h.scrollIntoView({ block: "start", behavior: "smooth" });
      return true;
    }
  }
  return false;
}

// Whether the last click was in the reading area: Esc then doesn't close the window beside it.
let rdPressed = false;
document.addEventListener("mousedown", (ev) => {
  rdPressed = Boolean(ev.target.closest && ev.target.closest("#reader"));
  const pane = rdPressed && ev.target.closest(".rd-pane");
  if (pane) rdFocusSide(Number(pane.dataset.side));
}, true);
// A click in a page's frame reaches only the frame; the board sees the focus go there.
window.addEventListener("blur", () => {
  const f = document.activeElement, pane = f && f.classList && f.classList.contains("rd-page") && f.closest(".rd-pane");
  if (pane) { rdPressed = true; rdFocusSide(Number(pane.dataset.side)); }
});
const rdFocused = () => rdPressed && rdOpen();

// A middle click closes a tab, as in a browser.
document.addEventListener("auxclick", (ev) => {
  const tab = ev.button === 1 && ev.target.closest && ev.target.closest("#reader .rd-tab");
  if (tab) { ev.preventDefault(); rdClose(Number(tab.dataset.i)); }
});
// Dragging the left edge sets the width (kept for next time).
document.addEventListener("mousedown", (ev) => {
  if (!ev.target.closest || !ev.target.closest("#reader .rd-grip") || ev.button !== 0) return;
  ev.preventDefault();
  document.body.classList.add("rd-resizing");
  const move = (e) => {
    const w = Math.min(window.innerWidth - e.clientX, window.innerWidth * 0.72);
    if (rdTwo()) rd.wide = Math.max(RD_MIN_W * 1.5, w);
    else rd.width = Math.max(RD_MIN_W, w - (rd.files.on ? 230 : 0));
    document.body.style.setProperty("--reader-w", `${readerWidth()}px`);
  };
  const up = () => {
    document.removeEventListener("mousemove", move);
    document.removeEventListener("mouseup", up);
    document.body.classList.remove("rd-resizing");
    rdSave();
  };
  document.addEventListener("mousemove", move);
  document.addEventListener("mouseup", up);
});
window.addEventListener("resize", () => { if (rdOpen()) drawReader(); });

// The document showing is read again every few seconds (only when it changed is it redrawn), and
// when the board comes back to the front.
async function rdPoll() {
  if (!rdCur() || rd.collapsed || document.hidden) return;
  // Not while text in it is selected: a redraw would drop the selection.
  const sel = window.getSelection();
  if (sel && String(sel).trim() && sel.anchorNode && $("#reader") && $("#reader").contains(sel.anchorNode)) return;
  const changed = await Promise.all(rdSlots().filter(Boolean).map((t) => rdFetch(t)));
  if (changed.some(Boolean)) drawReader();
}
setInterval(rdPoll, RD_POLL_MS);
window.addEventListener("focus", rdPoll);

rdLoad();
drawReader();
if (rdCur() && !rd.collapsed) rdSlots().filter(Boolean).forEach((t) => rdFetch(t, true).then(() => drawReader()));
