// The board's pages on a phone: one line on top (the page's name, what is new, filter, ＋ and ⋯), the
// pages in a bar along the bottom, and everything else that was up there in two sheets: ＋ (jot a note,
// a new task, what this page can add) and ⋯ (how the sessions stand, settings, the guide).
// On the Mac none of this shows. Loaded after board.js, reviews.js and today.js, and uses their helpers.
const HOME_ICON = {
  plus: '<svg viewBox="0 0 16 16"><path d="M8 3v10M3 8h10"/></svg>',
  find: '<svg viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/></svg>',
  shut: '<svg viewBox="0 0 16 16"><path d="m4 4 8 8M12 4l-8 8"/></svg>',
  gear: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="2.2"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"/></svg>',
  help: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.5"/><path d="M6.2 6.2a1.9 1.9 0 1 1 2.6 1.8c-.5.2-.8.6-.8 1.1M8 11.5v.1"/></svg>',
  today: ICON.star, review: ICON.peek, projects: ICON.files, messages: ICON.message,
  needs: '<svg viewBox="0 0 16 16"><path d="M4 11V7a4 4 0 0 1 8 0v4l1 1.5H3zM6.8 14.3h2.4"/></svg>',
  jobs: '<svg viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5"/></svg>',
};
const homeName = (m) => ({ today: T("Focus", "今天"), review: T("To review", "待审"), projects: T("Projects", "项目"), needs: T("Needs you", "等你"), messages: T("Messages", "消息"), jobs: T("Helpers", "帮手") })[m];
// Redrawn only when it changed: a refresh every few seconds must not take a button from under a finger.
function homeHtml(el, html) { if (el.homeWas !== html) { el.homeWas = html; el.innerHTML = html; } }

// The bar of pages. Needs you's number is lit; the others' show only where something is yours to do
// (To review, Messages, Helpers), not how many tasks there are.
function homeNav(modes, n) {
  return modes.map((m) => `<button class="tab ${ui.mode === m ? "on" : ""}" data-action="mode" data-m="${m}"${ui.mode === m ? ` aria-current="page"` : ""}>${HOME_ICON[m]}<span>${homeName(m)}</span>${n[m] && m !== "today" && m !== "projects" ? `<span class="n ${m === "needs" ? "hot" : ""}">${n[m]}</span>` : ""}</button>`).join("");
}
const homeFinding = () => Boolean(ui.finding || ui.filter);
function homeSync() {
  const on = isPhone(), top = $("#top"), sheet = $("#home-sheet");
  homeCapture(on);
  if (!on) ui.homeSheet = ui.finding = "";
  $("#hh").hidden = !on;
  top.classList.toggle("finding", on && homeFinding());
  sheet.hidden = !ui.homeSheet;
  if (!on) return;
  const fresh = unreadSessions().length, chg = changedCards().length;
  const chip = (cls, action, n, word, open) => n ? `<button class="hh-c ${cls} ${open ? "on" : ""}" data-action="${action}" aria-label="${n} ${word}"><span class="udot"></span>${n}${fresh && chg ? "" : ` <span class="w">${word}</span>`}</button>` : "";
  homeHtml($("#hh"), `<h1>${homeName(ui.mode)}</h1>
    ${chip("unread-chip", "unread-pop", fresh, T(fresh === 1 ? "new reply" : "new replies", "条新回复"), ui.unreadPop === true)}${chip("chg-chip", "chg-pop", chg, T("updated", "张更新"), ui.unreadPop === "cards")}
    <span class="spacer"></span>
    <button class="icon" data-action="home-find" aria-pressed="${homeFinding()}" aria-label="${homeFinding() ? T("Stop filtering", "取消筛选") : T("Filter tasks", "筛选任务")}">${homeFinding() ? HOME_ICON.shut : HOME_ICON.find}</button>
    <button class="hh-add" data-action="home-sheet" data-v="add" aria-label="${T("Jot a note, or something new", "记一笔或新建")}">${HOME_ICON.plus}</button>
    <button class="icon" data-action="home-sheet" data-v="more" aria-label="${T("More", "更多")}">${ICON.more}</button>`);
  $("#hs-note").hidden = ui.homeSheet !== "add";
  homeHtml($("#hs-body"), ui.homeSheet === "add" ? homeAdd() : ui.homeSheet === "more" ? homeMore() : "");
}
const homeRow = (icon, word, attrs) => `<button class="hs-r" ${attrs}>${icon}<span>${word}</span></button>`;
function homeAdd() {
  const page = ui.mode === "today" ? `<h3>${T("A task you have, into Focus", "把已有任务加进「今天」")}</h3><div class="hs-pick">${focusPicker()}</div>`
    : ui.mode === "review" ? homeRow(HOME_ICON.review, T("Something to review", "加一个待审"), `data-action="home-review"`)
    : ui.mode === "projects" ? homeRow(`<i class="ki goal">◆</i>`, T("New project", "新项目"), `data-action="p-create" data-k="goal"`) + homeRow(`<i class="ki duty">↻</i>`, T("New duty", "新职责"), `data-action="p-create" data-k="duty"`) : "";
  return `<div class="hs-go"><button class="btn" data-action="home-task"${ui.noteWait ? " disabled" : ""}>${T("New task…", "新建任务…")}</button><button class="btn primary" data-action="note-send"${ui.noteWait ? " disabled" : ""}>${ui.noteWait ? T("Adding the picture…", "正在放图片…") : T("Jot it down", "记一笔")}</button></div>${page}`;
}
function homeMore() {
  const quota = usageChips();
  return `<div class="hs-st">${countsHtml()}</div>${quota ? `<div class="hs-q">${quota}</div>` : ""}
    ${ui.mode === "today" ? `<div class="hs-r">${HOME_ICON.today}${showDoneToggle()}</div>` : ""}
    ${homeRow(HOME_ICON.gear, T("Settings", "设置"), `data-action="open-settings"`)}<a class="hs-r" href="guide.html">${HOME_ICON.help}<span>${T("Guide", "使用说明")}</span></a>`;
}
// The note box is one and the same element, in the top bar on the Mac and in the ＋ sheet on a phone,
// so what is half written stays; there it is a few lines high.
function homeCapture(on) {
  const label = $(".capture"), box = $("#capture"), want = on ? "TEXTAREA" : "INPUT";
  if (box.tagName === want) return;
  const el = document.createElement(want);
  for (const a of box.attributes) if (a.name !== "type") el.setAttribute(a.name, a.value);
  if (on) label.dataset.mac = box.placeholder;
  el.placeholder = on ? T("A line, a link, a screenshot…", "一句话、链接或截图…") : label.dataset.mac;
  el.value = on ? box.value : noteText(box);
  box.replaceWith(el);
  label.querySelector(".pick-photo")?.remove();
  if (on) { $("#hs-note").append(label); el.enterKeyHint = "send"; label.insertAdjacentHTML("beforeend", photoButton("capture")); }
  else $("#top > .spacer").before(label);
}
// A button in a sheet that leads somewhere closes it; what is set on the sheet itself doesn't.
const HOME_STAYS = new Set(["home-sheet", "att-remove", "pick-photo", "show-done", "note-send"]);
function homeLeave(el) {
  const d = el.dataset;
  if (!el.closest("#home-sheet") || HOME_STAYS.has(d.action) || (d.action === "today-add" && !pickedTask())) return;
  homeShut();
}
function homeShut() {
  const sheet = $("#home-sheet");
  if (sheet.contains(document.activeElement)) document.activeElement.blur();
  ui.homeSheet = "";
  sheet.hidden = true;
}
function homeAction(d) {
  switch (d.action) {
    case "home-sheet":
      ui.unreadPop = false;
      if (!d.v) return homeShut();
      ui.homeSheet = d.v;
      render();
      if (d.v === "add") $("#capture").focus();
      return;
    case "home-find":
      ui.unreadPop = false;
      if (homeFinding()) { ui.finding = false; ui.filter = $("#search").value = ""; return render(); }
      ui.finding = true;
      render();
      return $("#search").focus();
    case "home-review":
      rq.adding = true;
      render();
      scrollTo(0, 0);
      return $('#review [data-key="rvadd"]')?.focus();
    case "home-task": {
      // What is in the note box becomes the title, unless a new task is half written already.
      const box = $("#capture"), text = noteText(box);
      if (text && !draft("nt:title").trim()) { ui.drafts["nt:title"] = text; box.value = ""; saveDrafts(); }
      if ((ui.atts.capture || []).length) toast(T("The picture stays in the note: a new task can't take one", "照片留在笔记里：新建任务带不了图片"));
      return openCreate("task");
    }
  }
}
// The keyboard covers the bottom of the page, and a sheet stands there: it is lifted over it.
if (window.visualViewport) {
  const lift = () => $("#home-sheet").style.setProperty("--kb", `${Math.max(0, Math.round(innerHeight - visualViewport.height - visualViewport.offsetTop))}px`);
  visualViewport.addEventListener("resize", lift);
  visualViewport.addEventListener("scroll", lift);
}
