// Project icons (T-063): the Focus page's project filter, and the window that sets a project's
// icon — a picture cropped square, an emoji or a letter or two, or back to the one drawn from its
// name. The icons themselves are drawn by board.js (projIcon); hq keeps them (`hq project icon`).
"use strict";

// ---- Focus: a row of the projects its tasks are in. Clicking some dims every other project's
// cards (not hidden: where they are still shows); clicking again, or All, shows them all. Kept in
// this browser only: each window, each phone its own.
const FOCUS_PROJ_KEY = "hq-focus-proj";
const focusProj = (() => {
  try { return new Set(JSON.parse(localStorage.getItem(FOCUS_PROJ_KEY) || "[]")); } catch (e) { return new Set(); }
})();
function saveFocusProj() {
  try { localStorage.setItem(FOCUS_PROJ_KEY, JSON.stringify([...focusProj])); } catch (e) { /* private mode */ }
}
// "" is "no project". Those picked that no Focus task is in any more don't count.
function focusPicked(picked) {
  const here = new Set(picked.map((t) => t.project || ""));
  return new Set([...focusProj].filter((p) => here.has(p)));
}
// What kcard dims: a card of a project not picked, while some are.
function focusDim(picked) {
  const on = focusPicked(picked);
  return on.size ? (t) => !on.has(t.project || "") : null;
}
function focusProjBar(picked) {
  const count = new Map();
  for (const t of picked) count.set(t.project || "", (count.get(t.project || "") || 0) + 1);
  if (count.size < 2) return "";
  const known = projects().map((p) => p.name);
  const names = [...count.keys()].sort((a, b) => (a === "") - (b === "") || ((known.indexOf(a) + 1 || 1e6) - (known.indexOf(b) + 1 || 1e6)) || a.localeCompare(b));
  const on = focusPicked(picked);
  const chip = (n) => `<button class="pf ${on.has(n) ? "on" : ""}" data-action="pi-focus" data-p="${esc(n)}"
      title="${esc(n ? projTitle(n) : T("No project", "无项目"))} · ${T(`${count.get(n)} in Focus`, `Focus 里 ${count.get(n)} 个`)}">
      ${n ? projIcon(n, "md", false) : `<span class="picon none md">–</span>`}<span class="pf-n">${count.get(n)}</span></button>`;
  return `<div class="pfbar" role="toolbar" aria-label="${T("Projects in Focus", "Focus 里的项目")}">
    <button class="pf all ${on.size ? "" : "on"}" data-action="pi-focus-all" title="${T("Show every project's tasks", "显示所有项目的任务")}">${T("All", "全部")}</button>
    ${names.map(chip).join("")}
    ${on.size ? `<span class="meta pf-hint">${T("Others dimmed — click again to show all", "其他项目已调淡——再点一下恢复")}</span>` : ""}</div>`;
}

// ---- The icon window: opened from a project page's icon.
const ICON_OUT = 128;      // the saved picture's side, in pixels
const CROP_SIDE = 240;     // the crop box's side on screen
function openIconWindow(name) {
  ui.modal = { type: "picon", name, img: null, zoom: 1, x: 0, y: 0, busy: false };
  drawIconWindow();
}
function drawIconWindow() {
  const m = ui.modal;
  if (!m || m.type !== "picon") return;
  const box = $("#modal");
  const pr = projectByName(m.name);
  const ic = (pr && pr.icon) || null;
  const now = ic && ic.image ? T("a picture", "图片") : ic && ic.text ? T(`the text “${ic.text}”`, `文字“${ic.text}”`) : T("drawn from its name", "按名字自动生成");
  box.innerHTML = `<div class="panel picon-win" role="dialog" aria-label="${T("Project icon", "项目图标")}">
    <div class="phead">
      <div><div class="meta">${T("Project icon", "项目图标")}</div><div class="stitle">${esc(projTitle(m.name))}</div></div>
      <span style="flex:1"></span>
      <button class="btn small ghost" data-action="close-modal" title="${T("Close (Esc)", "关闭 (Esc)")}">✕</button>
    </div>
    <div class="peek-body">
      <section class="ctx-sec pi-now">${projIcon(m.name, "lg", false)}${projIcon(m.name, "md", false)}${projIcon(m.name, "", false)}
        <span class="meta">${T(`Now: ${now}. It shows by the id on each of its tasks' cards, in the project's color.`, `现在：${now}。显示在这个项目每张任务卡片的编号旁边，颜色是项目的颜色。`)}</span></section>
      <section class="ctx-sec">
        <h4>${T("A picture", "图片")}</h4>
        ${m.img ? `<div class="pi-crop-wrap"><canvas class="pi-crop" width="${CROP_SIDE}" height="${CROP_SIDE}"></canvas>
            <div class="pi-crop-side"><label class="meta">${T("Zoom", "缩放")}<input type="range" class="pi-zoom" min="1" max="4" step="0.01" value="${m.zoom}"></label>
            <div class="meta">${T("Drag the picture to place it; the square is the icon.", "拖动图片调整位置，方框里就是图标。")}</div>
            <div class="row"><button class="btn small primary" data-action="pi-save-image" ${m.busy ? "disabled" : ""}>${T("Use this picture", "用这张图")}</button>
            <button class="btn small ghost" data-action="pi-pick">${T("Another…", "换一张…")}</button></div></div></div>`
          : `<div class="pi-drop" data-action="pi-pick">${T("Choose a picture…, paste one (Ctrl/⌘V) or drop it here", "选择图片…、粘贴（Ctrl/⌘V）或拖到这里")}</div>`}
        <input type="file" class="pi-file" accept="image/png,image/jpeg,image/gif,image/webp" hidden>
      </section>
      <section class="ctx-sec">
        <h4>${T("An emoji or a letter or two", "emoji 或一两个字")}</h4>
        <div class="row"><input class="note pi-text" maxlength="8" placeholder="${T("🐉 or AB", "🐉 或 AB")}" value="${esc(ic && ic.text ? ic.text : "")}">
          <button class="btn small" data-action="pi-save-text" ${m.busy ? "disabled" : ""}>${T("Use it", "用这个")}</button></div>
      </section>
      <section class="ctx-sec">
        <button class="btn small ghost" data-action="pi-reset" ${m.busy || !ic ? "disabled" : ""}>${T("Back to the one drawn from its name", "恢复按名字自动生成")}
          <span class="picon mono" style="--ph:${projHue(m.name)}">${esc(projMono(m.name))}</span></button>
      </section>
    </div></div>`;
  box.hidden = false;
  if (m.img) drawCrop();
}

// The picture as the crop box shows it: covering the square at zoom 1, moved by (x, y).
function cropPlace(m, side) {
  const w = m.img.naturalWidth, h = m.img.naturalHeight;
  const s = Math.max(side / w, side / h) * m.zoom;
  const k = side / CROP_SIDE;
  // Never a gap: the picture always covers the square.
  m.x = Math.max(-(w * s / k - CROP_SIDE) / 2, Math.min((w * s / k - CROP_SIDE) / 2, m.x));
  m.y = Math.max(-(h * s / k - CROP_SIDE) / 2, Math.min((h * s / k - CROP_SIDE) / 2, m.y));
  return { s, dx: side / 2 - (w * s) / 2 + m.x * k, dy: side / 2 - (h * s) / 2 + m.y * k, w, h };
}
function drawCrop() {
  const m = ui.modal, c = document.querySelector("#modal .pi-crop");
  if (!c || !m || !m.img) return;
  const ctx = c.getContext("2d");
  const p = cropPlace(m, CROP_SIDE);
  ctx.clearRect(0, 0, CROP_SIDE, CROP_SIDE);
  ctx.drawImage(m.img, p.dx, p.dy, p.w * p.s, p.h * p.s);
}
function cropOut() {
  const m = ui.modal;
  const c = document.createElement("canvas");
  c.width = c.height = ICON_OUT;
  const p = cropPlace(m, ICON_OUT);
  const ctx = c.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(m.img, p.dx, p.dy, p.w * p.s, p.h * p.s);
  const png = c.toDataURL("image/png");
  return png.length < 300000 ? png : c.toDataURL("image/jpeg", 0.9);
}
async function loadIconPicture(file) {
  const m = ui.modal;
  if (!m || m.type !== "picon" || !file) return;
  if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) return toast(T("Only PNG, JPEG, GIF or WebP images", "只支持 PNG、JPEG、GIF 或 WebP 图片"), true);
  if (file.size > 20 * 1024 * 1024) return toast(T("That image is larger than 20 MB", "这张图片超过 20 MB"), true);
  const url = await readAsDataURL(file);
  const img = new Image();
  img.onload = () => {
    if (ui.modal !== m) return;
    Object.assign(m, { img, zoom: 1, x: 0, y: 0 });
    drawIconWindow();
  };
  img.onerror = () => toast(T("Couldn't read that picture", "读不了这张图片"), true);
  img.src = url;
}
async function setIcon(source, done) {
  const m = ui.modal;
  m.busy = true;
  drawIconWindow();
  try {
    await api("project", { action: "icon", names: [m.name, source] });
    toast(done);
    closePeek();
    await refresh();
  } catch (e) {
    toast(String(e.message || e), true);
    if (ui.modal === m) { m.busy = false; drawIconWindow(); }
  }
}

async function iconAction(d) {
  const m = ui.modal && ui.modal.type === "picon" ? ui.modal : null;
  switch (d.action) {
    case "pi-focus":
      if (focusProj.has(d.p)) focusProj.delete(d.p); else focusProj.add(d.p);
      saveFocusProj();
      return render();
    case "pi-focus-all":
      focusProj.clear();
      saveFocusProj();
      return render();
    case "pi-open": return openIconWindow(d.p);
    case "pi-pick": { const f = document.querySelector("#modal .pi-file"); if (f) f.click(); return; }
    case "pi-save-image": {
      if (!m || !m.img || m.busy) return;
      try {
        const saved = await api("saveImage", { data: cropOut() });
        return setIcon(saved.path, T("Icon set", "图标已更新"));
      } catch (e) { return toast(String(e.message || e), true); }
    }
    case "pi-save-text": {
      const text = (document.querySelector("#modal .pi-text") || {}).value || "";
      if (!m || m.busy || !text.trim()) return;
      return setIcon(text.trim(), T("Icon set", "图标已更新"));
    }
    case "pi-reset":
      if (!m || m.busy) return;
      return setIcon("none", T("Back to the drawn icon", "已恢复自动生成的图标"));
  }
}

// The window's own inputs: a file picked, the zoom, dragging the picture, a paste, a drop.
document.addEventListener("change", (ev) => {
  if (ev.target.classList && ev.target.classList.contains("pi-file")) loadIconPicture(ev.target.files && ev.target.files[0]);
});
document.addEventListener("input", (ev) => {
  if (!ev.target.classList || !ev.target.classList.contains("pi-zoom") || !ui.modal || ui.modal.type !== "picon") return;
  ui.modal.zoom = Number(ev.target.value) || 1;
  drawCrop();
});
document.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" && !ev.isComposing && ev.target.classList && ev.target.classList.contains("pi-text")) {
    ev.preventDefault();
    iconAction({ action: "pi-save-text" });
  }
});
let piDrag = null;
document.addEventListener("pointerdown", (ev) => {
  if (!ev.target.classList || !ev.target.classList.contains("pi-crop") || !ui.modal || ui.modal.type !== "picon") return;
  piDrag = { x: ev.clientX, y: ev.clientY, ox: ui.modal.x, oy: ui.modal.y };
  ev.target.setPointerCapture(ev.pointerId);
  ev.preventDefault();
});
document.addEventListener("pointermove", (ev) => {
  if (!piDrag || !ui.modal || ui.modal.type !== "picon") return;
  const c = document.querySelector("#modal .pi-crop");
  const k = c ? CROP_SIDE / c.getBoundingClientRect().width : 1;   // on screen, the box may be drawn smaller
  ui.modal.x = piDrag.ox + (ev.clientX - piDrag.x) * k;
  ui.modal.y = piDrag.oy + (ev.clientY - piDrag.y) * k;
  drawCrop();
});
for (const t of ["pointerup", "pointercancel"]) document.addEventListener(t, () => { piDrag = null; });
document.addEventListener("wheel", (ev) => {
  if (!ev.target.classList || !ev.target.classList.contains("pi-crop") || !ui.modal || ui.modal.type !== "picon") return;
  ev.preventDefault();
  ui.modal.zoom = Math.max(1, Math.min(4, ui.modal.zoom * (ev.deltaY < 0 ? 1.08 : 1 / 1.08)));
  const z = document.querySelector("#modal .pi-zoom");
  if (z) z.value = ui.modal.zoom;
  drawCrop();
}, { passive: false });
document.addEventListener("paste", (ev) => {
  if (!ui.modal || ui.modal.type !== "picon" || (ev.target.classList && ev.target.classList.contains("pi-text"))) return;
  const f = [...((ev.clipboardData && ev.clipboardData.files) || [])].find((x) => x.type.startsWith("image/"));
  if (!f) return;
  ev.preventDefault();
  ev.stopPropagation();
  loadIconPicture(f);
}, true);
for (const t of ["dragover", "drop"]) {
  document.addEventListener(t, (ev) => {
    if (!ui.modal || ui.modal.type !== "picon" || !ev.target.closest || !ev.target.closest(".picon-win")) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (t === "drop") loadIconPicture(ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files[0]);
  }, true);
}
