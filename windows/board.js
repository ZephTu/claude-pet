// The HQ task board on Windows: what BoardWindow.swift's BoardBridge does on the Mac.
//
// The page (Resources/pet/board, unchanged) posts {op, ...} to window.webkit.messageHandlers.hq
// (board-preload.js plays it) and gets back hq's answer or an error. Nearly every op only runs
// the hq CLI, with the arguments BoardWindow.perform gives it; what the Mac app keeps beside hq
// (shared prefs, read cards, quick phrases) and the reading area are `pet-emit --board`
// (PetBoard.swift, over the same ClaudePetCore code), and so are the answers to prompts a
// pet-emit holds open, and typing into a session's terminal (a message, Esc, the Enter that
// approves a plan, Ctrl+C to stop it). Sessions start and resume in a Windows Terminal or Orca
// tab. Scheduled jobs and the secretary answer "not on Windows yet" for now (windows/CLAUDE.md).
"use strict";

const { clipboard, dialog, shell } = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const crypto = require("crypto");
const { execFile } = require("child_process");

// PET_HQ_HOME (tests, renders): the home hq runs in, as PET_HOME is the pet's data.
const HOME = process.env.PET_HQ_HOME || os.homedir();
const HQ_DIR = path.join(HOME, ".claude", "hq");
// Not Claude Code's own variables (the pet may have been started from a session): hq would take
// the board's calls for that session's (BoardWindow.run strips the same).
const HQ_ENV = Object.fromEntries(Object.entries(process.env)
  .filter(([k]) => k !== "CLAUDECODE" && k !== "CLAUDE_PID" && !k.startsWith("CLAUDE_CODE_")));
if (process.env.PET_HQ_HOME) HQ_ENV.USERPROFILE = HOME;
HQ_ENV.HQ_WATCH_HOST = String(process.pid);     // two pets on one HQ: a result is told by one (WatchController.start)
// What claude and the terminals it starts in get: without the variables that say "inside the
// session (or the Orca tab) that started the pet" - a new session would think it is nested in it
// (CLAUDE_CODE_CHILD_SESSION turns its transcript off), or be recorded as that Orca tab - but with
// the user's own CLAUDE_CODE_* settings (a provider, a model), which HQ_ENV drops. Settings a
// session hands its children but a user may also set (an effort, plugin folders) go only when the
// pet was in fact started from a session.
const SESSION_VARS = /^(CLAUDECODE|CLAUDE_PID|CLAUDE_CODE_(ENTRYPOINT|SSE_PORT|CHILD_SESSION|EXECPATH|SESSION_.*|MESSAGING_.*)|ORCA_.*|TERM_PROGRAM(_VERSION)?)$/i;
const INHERITED_VARS = /^(CLAUDE_EFFORT|CLAUDE_CODE_(PLUGIN_DIRS|FORCE_TERMINAL_IMAGES))$/i;
const FROM_SESSION = Boolean(process.env.CLAUDECODE || process.env.ORCA_TERMINAL_HANDLE);
const CLAUDE_ENV = Object.fromEntries(Object.entries(process.env)
  .filter(([k]) => !SESSION_VARS.test(k) && !(FROM_SESSION && INHERITED_VARS.test(k))));
const READ_TIMEOUT = 15000;
const RUN_TIMEOUT = 120000;
// `hq inbox sort` gives its model 120 s: more here, or the board kills python and orphans claude.
const SORT_TIMEOUT = 180000;
// SharedReads.ttl and SharedReads.readOnly (ClaudePetCore): a read every open board polls is
// shared for a moment; anything else drops what is kept, before it runs and after.
const TTL = { board: 2000, sessions: 2000, status: 2000 };
const READ_ONLY = new Set(["board", "sessions", "status", "agents", "pet", "peek", "seen", "card-seen", "commands",
  "peek-tool", "history", "prompt", "read-doc", "find-file", "files", "read-asset", "remote", "phrase-suggest", "jobs", "job-detail", "job-preview",
  "secretary", "intake-job", "worktrees", "house"]);
// Not starting with "-": an id is passed as an argument, and must not read as an option.
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// `claude agents` changes only when a background session starts or ends (SharedReads.ttl).
const AGENTS_TTL = 20000;
// The board's choice: sessions it starts or resumes skip Claude Code's permission prompts.
const SKIP_FLAG = "--dangerously-skip-permissions";
const ORCA_CLI = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"),
  "Programs", "orca", "resources", "bin", "orca.exe");

let L = (en, zh) => en;
let petEmit = "";
let petEnv = () => process.env;
let petState = () => ({});
let onSeen = () => {};
let onClickTarget = () => {};
// A write from any board (or a card read): main.js tells every open board (BoardEvents.nudge).
let onChanged = () => {};
// Phone access (remote.js), set by main.js: the board's `remote*` settings ops.
let remote = null;
let typing = () => false;   // whether you are at the keyboard, outside the board (main.js)
// Sessions a Resume is under way for: a double click must not open the session twice. And those
// whose woken Orca tab is still watched after Resume answered (resumeInOrca).
const resuming = new Set();
const watching = new Set();
// Plans Enter was pressed for (BoardWindow.approvedPlans).
const approvedPlans = new Set();
let lastAgents = null;
const kept = new Map();

/** The Python and the entry hq/install.sh put in: bin/hq is a sh script naming its Python
 * (`exec "/c/Users/.../python.exe" -X utf8 ".../hq.py"`). */
function hqCommand() {
  const entry = path.join(HQ_DIR, "bin", "hq.py");
  if (!fs.existsSync(entry)) return null;
  let py = "";
  try {
    const m = fs.readFileSync(path.join(HQ_DIR, "bin", "hq"), "utf8").match(/exec "([^"]+)"/);
    if (m) py = m[1].replace(/^\/([a-zA-Z])\//, (_, d) => d.toUpperCase() + ":\\").replace(/\//g, "\\");
  } catch (_) {}
  if (py && fs.existsSync(py)) return { file: py, args: ["-X", "utf8", entry] };
  // bin/hq names no Python this process can run (moved, or an MSYS path): the launcher's.
  return { file: "py", args: ["-3", "-X", "utf8", entry], fallback: py || "(none named in bin/hq)" };
}

function exec(file, args, { timeout = RUN_TIMEOUT, input, env, cwd } = {}) {
  return new Promise((resolve) => {
    const child = execFile(file, args, { windowsHide: true, timeout, maxBuffer: 64 << 20, env: env || process.env, encoding: "utf8", cwd },
      (err, out, errOut) => resolve({ status: err ? (typeof err.code === "number" ? err.code : -1) : 0,
        out: String(out || ""), err: String(errOut || ""), timedOut: !!(err && err.killed),
        missing: !!(err && err.code === "ENOENT") }));
    // Closed even with nothing to say (a command reading stdin must not wait for the timeout), and
    // a child gone before reading it must not throw in the main process.
    child.stdin.on("error", () => {});
    child.stdin.end(input === undefined ? "" : input);
  });
}

/** hq's stdout as text (the page parses JSON itself), or an error: BoardWindow.hqText. */
async function hq(args, timeout = RUN_TIMEOUT) {
  const cmd = hqCommand();
  if (!cmd) return { error: L("HQ is not installed — run hq/install.sh --root <dir> in Git Bash", "没有安装 HQ — 在 Git Bash 里运行 hq/install.sh --root <dir>") };
  const r = await exec(cmd.file, cmd.args.concat(args), { timeout, env: HQ_ENV });
  if (r.missing) {
    return { error: L(`can't find the Python hq runs with (${cmd.fallback || cmd.file}) — re-run hq/install.sh in Git Bash`,
      `找不到 hq 用的 Python（${cmd.fallback || cmd.file}）— 在 Git Bash 里重新运行 hq/install.sh`) };
  }
  if (r.timedOut) {
    return { error: L(`hq ${args[0] || ""} took over ${Math.round(timeout / 1000)}s — gave up; trying again shortly`,
      `hq ${args[0] || ""} 超过 ${Math.round(timeout / 1000)} 秒没有返回——已放弃，稍后重试`) };
  }
  if (r.status !== 0) return { error: r.err.trim() || L(`hq exited ${r.status}`, `hq 退出码 ${r.status}`) };
  return { result: r.out };
}

/** A read every open board polls, shared for `ttl` ms (SharedReads). */
function shared(key, ttl, fetch) {
  const e = kept.get(key);
  if (e && (e.done === null || Date.now() - e.done < ttl)) return e.promise;
  const entry = { done: null, promise: null };
  entry.promise = fetch().then((a) => {
    if (!a.error) entry.done = Date.now();
    else if (kept.get(key) === entry) kept.delete(key);
    return a;
  });
  kept.set(key, entry);
  return entry.promise;
}

async function board(body, timeout = READ_TIMEOUT) {
  const r = await exec(petEmit, ["--board"], { timeout, input: JSON.stringify(body), env: petEnv() });
  if (r.timedOut) return { error: L("no answer in time — look in its terminal", "没有及时回应 — 去它的终端看看"), timedOut: true };
  try { return JSON.parse(r.out); } catch (_) { return { error: (r.err || "pet-emit --board failed").trim() }; }
}

/** The claude CLI as an .exe: on PATH, else where its Windows installer puts it (hq's
 * find_claude). Never npm's claude.cmd: Windows runs a .cmd through cmd.exe, which parses the
 * command line again (a task title's `&` or `%VAR%` would run or expand), and Node refuses to
 * start one with execFile. Kept a minute: the board asks on every `agents` poll. */
let claudeFound = { at: 0, path: "" };
async function findClaude() {
  if (claudeFound.path && Date.now() - claudeFound.at < 60000) return claudeFound.path;
  const r = await exec("where.exe", ["claude"], { timeout: 5000 });
  const hits = r.status === 0 ? r.out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
  let found = hits.find((s) => /\.exe$/i.test(s)) || "";
  // npm's shim: the package's own native binary beside it, when it ships one.
  for (const shim of hits.filter((s) => /\.cmd$/i.test(s))) {
    if (found) break;
    const exe = path.join(path.dirname(shim), "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe");
    if (fs.existsSync(exe)) found = exe;
  }
  if (!found) {
    const local = path.join(HOME, ".local", "bin", "claude.exe");
    if (fs.existsSync(local)) found = local;
  }
  claudeFound = { at: Date.now(), path: found };
  return found;
}

function str(body, key) { return typeof body[key] === "string" ? body[key] : ""; }

// ------------------------------------------------------------------ starting sessions
// BoardWindow.launch / resume / openInTerminal. A tab runs PowerShell with the session's command
// as -EncodedCommand (base64): nothing in it — a task title, a prompt with quotes, `;` or line
// breaks — passes through wt.exe's or a shell's parsing. PowerShell starts claude with the exact
// command line (ProcessStartInfo.Arguments: PowerShell 5.1 mangles quotes in a native call's
// arguments) in the same console, waits, and exits with it, so the tab closes when the session ends.

/** One argument as CommandLineToArgvW reads it back. */
function winArg(a) {
  if (a && !/[\s"]/.test(a)) return a;
  return '"' + a.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1") + '"';
}

/** A PowerShell literal ('…'; the curly quotes PowerShell also reads as quotes are doubled too). */
const psQuote = (s) => "'" + s.replace(/['‘’‚‛]/g, "$&$&") + "'";

// Past this, the script goes in a file the encoded stub reads (and deletes): base64 of UTF-16 is
// ~2.7 characters per character, and a command line stops at 32767.
const INLINE_MAX = 8000;

/** The command line a tab runs: `command` (an .exe, then its arguments) started in `dir`.
 * { line, file }: `file` is the script's temp file, if it needed one (deleted by the tab, or by
 * the caller when the tab did not open). In an Orca tab, `ORCA_*` and `TERM_PROGRAM` are that
 * tab's own (Orca sets them for each terminal it creates): they stay, or the hook records the
 * session with no terminal and the board can neither type into it nor jump to it. */
function tabCommand(dir, command, place) {
  const [file, ...args] = command.map((a) => String(a).replace(/\0/g, ""));
  const ownTab = place === "orca" ? " -and $k -notmatch '^(ORCA_.*|TERM_PROGRAM(_VERSION)?)$'" : "";
  const script = [
    "$i = New-Object System.Diagnostics.ProcessStartInfo",
    `$i.FileName = ${psQuote(file)}`,
    `$i.Arguments = ${psQuote(args.map(winArg).join(" "))}`,
    `$i.WorkingDirectory = ${psQuote(dir)}`,
    "$i.UseShellExecute = $false",
    // Not the variables of a session the terminal itself may have been started from.
    `foreach ($k in @($i.EnvironmentVariables.Keys)) { if ($k -match ${psQuote(SESSION_VARS.source)}${ownTab}) { $i.EnvironmentVariables.Remove($k) } }`,
    // A board started with HQ_ROOT (tests, a second root) passes it on to the new session.
    ...(process.env.HQ_ROOT ? [`$i.EnvironmentVariables['HQ_ROOT'] = ${psQuote(process.env.HQ_ROOT)}`] : []),
    "$p = [System.Diagnostics.Process]::Start($i)",
    "$p.WaitForExit()",
    "exit $p.ExitCode",
  ].join("\n");
  const encode = (s) => Buffer.from(s, "utf16le").toString("base64");
  const ps = (s) => ["powershell.exe", "-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encode(s)];
  if (encode(script).length <= INLINE_MAX) return { line: ps(script), file: "" };
  const tmp = path.join(os.tmpdir(), `claude-pet-tab-${crypto.randomBytes(6).toString("hex")}.ps1`);
  fs.writeFileSync(tmp, script, "utf8");
  return {
    line: ps(`$f = ${psQuote(tmp)}; $s = [IO.File]::ReadAllText($f, [Text.Encoding]::UTF8); `
      + "try { [IO.File]::Delete($f) } catch {}; Invoke-Expression $s"),
    file: tmp,
  };
}

/** A tab's title: one line, no `;` (wt.exe splits its command line there), not starting with "-"
 * (it would read as an option). */
const tabTitle = (t) => String(t).replace(/[\u0000-\u001f\u007f;]/g, " ").trim().replace(/^-+\s*/, "").slice(0, 60) || "claude";

/** Runs `command` in `dir` in a new tab: Windows Terminal ("terminal") or Orca. `focus: false`
 * leaves the board in front (Orca opens the tab without switching; Windows Terminal always comes
 * forward, so the board is brought back after it). */
async function openInTerminal(place, dir, command, title, focus, win) {
  if (place === "iterm2") return { error: L("iTerm2 is a Mac app — pick Windows Terminal or Orca", "iTerm2 是 Mac 上的应用——选 Windows Terminal 或 Orca") };
  if (place !== "terminal" && place !== "orca") return { error: L(`unknown place to open: ${place}`, `不知道要在哪里打开：${place}`) };
  if (place === "orca" && !fs.existsSync(ORCA_CLI)) return { error: L("Orca is not installed", "没有安装 Orca") };
  const { line, file } = tabCommand(dir, command, place);
  const opened = await (place === "terminal" ? openInWT(line, title, focus, win) : openInOrca(line, dir, title, focus));
  if (opened.error && file) fs.rm(file, { force: true }, () => {});
  return opened;
}

async function openInWT(line, title, focus, win) {
  // -w 0: the most recent window (a new one when none is open); `--` ends wt's own options.
  const r = await exec("wt.exe", ["-w", "0", "new-tab", "--title", tabTitle(title), "--"].concat(line), { timeout: 15000, env: CLAUDE_ENV });
  if (r.missing) return { error: L("Windows Terminal is not installed", "没有安装 Windows Terminal") };
  if (r.status !== 0) return { error: "wt: " + (r.err || r.out).trim().slice(0, 300), timedOut: r.timedOut === true };
  if (!focus && win) for (const ms of [700, 1500]) setTimeout(() => { if (!win.isDestroyed()) win.focus(); }, ms);
  return { result: { ok: true } };
}

async function openInOrca(line, dir, title, focus) {
  // Typed into a PowerShell terminal; `exit` closes the tab once the session ends, as on the Mac.
  const typed = line.join(" ") + "; exit";
  const rest = ["--shell", "powershell.exe", "--title", tabTitle(title), "--command", typed].concat(focus ? ["--focus"] : [], ["--json"]);
  // In the Orca workspace for that folder when there is one, else in the current one.
  let r = await exec(ORCA_CLI, ["terminal", "create", "--worktree", "path:" + dir.replace(/\\/g, "/")].concat(rest), { timeout: 30000, env: CLAUDE_ENV });
  if (r.status !== 0 && !r.timedOut) r = await exec(ORCA_CLI, ["terminal", "create"].concat(rest), { timeout: 30000, env: CLAUDE_ENV });
  if (r.status !== 0) {
    // Orca's own words, out of its JSON when it answered with one (BoardWindow.openInTerminal).
    let said = (r.err || r.out).trim().slice(0, 300);
    try { const j = JSON.parse(r.out); if (j && j.ok !== true && j.error && j.error.message) said = String(j.error.message).replace(/\s+/g, " ").slice(0, 200); } catch (e) { /* not JSON */ }
    return { error: L(`Orca couldn't open a tab for it — ${said}. Open its folder as a workspace in Orca, or resume it in another terminal`,
      `Orca 开不了标签页——${said}。在 Orca 里把它的目录开成工作区，或者改在别的终端续上`), timedOut: r.timedOut === true };
  }
  // --focus only switches the tab inside Orca; the Mac activates Orca too.
  if (focus) await exec(petEmit, ["--raise-orca"], { timeout: 5000, env: petEnv() });
  return { result: { ok: true } };
}

/** A folder to start in: `~` expanded, and there. */
function startDir(raw) {
  const dir = String(raw || "").trim().replace(/^~(?=$|[\\/])/, HOME);
  try { if (path.isAbsolute(dir) && localPath(dir) && fs.statSync(dir).isDirectory()) return path.normalize(dir); } catch (_) {}
  return null;
}

const noClaude = () => ({ error: L("can't find the claude command", "找不到 claude 命令") });

/** BoardWindow.untrusted: nothing starts in a folder Claude Code doesn't trust yet until the user has
 * said so on the board, which then sends `trust` ("yes": recorded by `hq trust --accept`; "terminal":
 * started anyway, to be answered there). Null: go ahead, also when hq can't tell. */
async function untrusted(dir, body) {
  const trust = str(body, "trust"), shown = str(body, "folder");
  if (trust === "terminal") return null;
  if (trust === "yes") {
    const done = await hq(["trust", "--accept"].concat(shown ? [`--shown=${shown}`] : [], ["--", dir]), 15000);
    return done.error ? { error: L(`Couldn't record the trust: ${done.error}`, `没能记下信任：${done.error}`) } : null;
  }
  const asked = await hq(["trust", "--", dir], 10000);
  let said = null;
  try { said = JSON.parse(asked.result); } catch (_) {}
  if (!said || said.trusted !== false) return null;
  return { result: { ok: false, untrusted: true, folder: said.folder || dir, repo: said.repo === true, home: said.home === true } };
}

/** BoardWindow.launch: binds a fresh session id to the task first (so the session starts with
 * the task's rules), then runs `claude --session-id … --name … <prompt>` in the task's folder. */
async function launch(body, win) {
  const dir = startDir(str(body, "dir"));
  if (!dir) return { error: L(`no such directory: ${str(body, "dir")}`, `没有这个目录：${str(body, "dir")}`) };
  const claude = await findClaude();
  if (!claude) return noClaude();
  const held = await untrusted(dir, body);
  if (held) return held;
  const task = str(body, "task");
  const name = `${task} ${str(body, "title")}`.slice(0, 60);
  const skip = body.skip === true ? [SKIP_FLAG] : [];
  if (str(body, "where") === "bg") return launchBackground(claude, task, name, dir, str(body, "prompt"), skip);
  const sid = crypto.randomUUID();
  const bound = await hq(["bind", task, `--session=${sid}`]);
  if (bound.error) return bound;
  const opened = await openInTerminal(str(body, "where"), dir, [claude, "--session-id", sid, "--name", name].concat(skip, [str(body, "prompt")]),
    name, body.focus !== false, win);
  // Timed out: the tab may be there and the session in it, so it stays on the task.
  if (opened.error) { if (!opened.timedOut) await hq(["unbind", "--unstarted", `--session=${sid}`]); return opened; }
  return { result: { ok: true, session: sid, where: str(body, "where") } };
}

/** BoardWindow.launchBackground: `claude --bg` picks its own session id, so the session is told to
 * bind itself first, and the board binds it too once `claude agents` names it. */
async function launchBackground(claude, task, name, dir, prompt, skip) {
  const first = `Start by running \`~/.claude/hq/bin/hq bind ${task}\` — it binds this background session to the task and prints its rules. Then: `;
  const r = await exec(claude, ["--bg", "--name", name].concat(skip, [first + prompt]), { cwd: dir, env: CLAUDE_ENV, timeout: 60000 });
  const said = r.out + r.err;
  // An untrusted folder can't show its trust prompt in the background; claude says so.
  if (r.status !== 0 || /not trusted/i.test(said)) return { error: "claude --bg: " + (r.err || r.out).trim().slice(0, 300) };
  const short = (said.match(/\b[0-9a-f]{8}\b/) || [])[0];
  if (!short) return { result: { ok: true, where: "bg" } };
  kept.delete("agents");
  const sid = await backgroundSession(claude, short);
  if (!sid) return { result: { ok: true, where: "bg", id: short } };
  const who = await hq(["whoami", `--session=${sid}`]);
  if (!String(who.result || "").includes(task)) await hq(["bind", task, `--session=${sid}`]);
  return { result: { ok: true, session: sid, where: "bg", id: short } };
}

/** BoardWindow.resume: `claude --resume <id>` in the folder it ran in (Claude Code keeps a
 * conversation under that folder), bound to the task again. It goes back to the tab Orca has the
 * session in, or a tab it ended in (resumeInOrca, resumeInWT); otherwise it opens a new tab. A background place opens a terminal instead: there is nothing to attach to.
 * In Windows Terminal it first refuses a session running already, answers `orcaAsleep` when Orca
 * still keeps the session in a sleeping tab, and with `closeOrca` closes those tabs (PetResume's
 * orca-asleep / orca-close); `orcaNoTab` when Orca couldn't open a tab.
 * `text`: a message for it, given to `claude --resume` as its prompt; `delivered` in the answer
 * says the command carried it. In an Orca tab it never does (the tab may be woken or running
 * already): the board sends it once the session is up. */
async function resume(body, win) {
  const sid = str(body, "session");
  if (!UUID.test(sid)) return { error: L("not a session id", "不是有效的 session id") };
  const dir = startDir(str(body, "dir"));
  if (!dir) return { error: L(`no such directory: ${str(body, "dir")}`, `没有这个目录：${str(body, "dir")}`) };
  if (resuming.has(sid) || watching.has(sid)) return { error: L("Already resuming this session — give it a moment", "正在续上这个 session，稍等一下") };
  resuming.add(sid);
  try {
    const claude = await findClaude();
    if (!claude) return noClaude();
    const task = str(body, "task");
    const into = str(body, "where") === "bg" ? "terminal" : str(body, "where");
    const held = await untrusted(dir, body);
    if (held) return held;
    // Running already (recorded live, or in an Orca tab woken while the board asked) — or kept by
    // Orca in a sleeping tab, where it would resume a second time once its workspace opens: the
    // board asks first, then sends closeOrca. Before the bind: a cancelled question binds nothing.
    if (into !== "orca") {
      const a = await board({ op: "orca-asleep", session: sid }, 25000);
      if (!a.error && a.result && a.result.running && str(body, "text")) return { result: { ok: true, session: sid, running: true } };
      if (!a.error && a.result && a.result.running) return { error: L("This session is running already — Jump to it instead of resuming it again", "这个 session 已经在跑了——用 Jump 过去，不要再续上一份") };
      if (!a.error && a.result && a.result.asleep > 0) {
        if (body.closeOrca !== true) return { result: { ok: false, session: sid, orcaAsleep: true } };
        const c = await board({ op: "orca-close", session: sid }, 90000);
        if (c.error) return c;
      }
    }
    const bound = await hq(["bind", task, `--session=${sid}`]);
    if (bound.error) return bound;
    // The tab keeps the session's own name, as the pet and the board show it.
    const title = str(body, "name") ? str(body, "name").slice(0, 60) : `${task} ${sid.slice(0, 8)}`;
    const command = [claude, "--resume", sid].concat(body.skip === true ? [SKIP_FLAG] : []);
    const text = promptArg(str(body, "text"));
    const said = text ? command.concat([text]) : command;
    // Ended at its timeout, the command may be in: the board says "maybe", not "not sent".
    const mark = (r) => { if (text && r.timedOut) return { result: { ok: false, session: sid, unsure: true, message: r.error } }; if (text && r.result && r.result.ok) r.result.delivered = true; return r; };
    if (into === "orca") {
      const back = await resumeInOrca(sid, title, dir, command, body.focus !== false);
      if (back) return back;
    } else if (into === "terminal") {
      const back = await resumeInWT(sid, dir, said, body.focus !== false);
      if (back) return mark(back);
    }
    const opened = await openInTerminal(into, dir, said, title, body.focus !== false, win);
    // Orca couldn't make a tab: nothing typed anywhere, so the board offers the other terminal.
    if (opened.error && into === "orca") return { result: { ok: false, session: sid, orcaNoTab: true, message: opened.error } };
    return opened.error ? mark(opened) : mark({ result: { ok: true, session: sid, where: into } });
  } finally {
    // Held a little past the answer: the tab is still starting, and a second click would open another.
    setTimeout(() => resuming.delete(sid), 3000);
  }
}

/** BoardWindow.resumeInOrcaPlace and the Orca half of resumeInIdleTab, as `pet-emit --board` ops
 * (PetResume.swift): the tab Orca has the session in — brought forward when it runs the session,
 * woken when it sleeps after a restart (Orca resumes the session there itself), given the command
 * at a shell prompt — or else the tab the session ended in, at a prompt under its `claude --resume`
 * line, or a tab with the session's title at a prompt. null when there is no
 * such tab: the caller opens a new one. The command typed is the new tab's without its `; exit`:
 * the tab's shell may be cmd, where `;` is no separator, and a tab of your own stays open. */
async function resumeInOrca(sid, title, dir, command, focus) {
  if (!fs.existsSync(ORCA_CLI)) return null;
  const { line, file } = tabCommand(dir, command, "orca");
  laterRemove(file);
  const typed = line.join(" ");
  const r = await board({ op: "resume-orca", session: sid, title: tabTitle(title), line: typed, focus }, 45000);
  if (r.error) return r;
  const res = r.result || {};
  const done = (extra) => ({ result: Object.assign({ ok: true, session: sid, where: "orca" }, extra) });
  if (res.reused) return done({ reused: res.reused });
  if (!res.woke || !res.watch) return null;
  // Woken: watched for up to 10 s, brought forward once live, and typed into if it stays at a
  // bare prompt (its session had ended before the restart). Staying on the board answers now.
  const watch = () => board(Object.assign({ op: "resume-orca-watch", session: sid, line: typed, focus }, res.watch), 120000);
  if (!focus) {
    watching.add(sid);
    watch().finally(() => watching.delete(sid));
    return done({ woke: true });
  }
  const w = await watch();
  if (w.error) return w;
  return done(Object.assign({ woke: true }, w.result && w.result.reused ? { reused: w.result.reused } : {}));
}

/** A long command's script file (tabCommand), for a line typed into a tab that may never run it
 * (nothing typed, or a tab only brought forward): the line deletes it when it runs, and this
 * once the longest watch is long over. */
function laterRemove(file) {
  if (file) setTimeout(() => fs.rm(file, { force: true }, () => {}), 300000).unref();
}

/** The Windows Terminal tab the session ended in, still at its prompt (PetResume's resume-wt):
 * the command typed there, as in Orca without `; exit`. null when there is none. */
async function resumeInWT(sid, dir, command, focus) {
  const { line, file } = tabCommand(dir, command, "terminal");
  laterRemove(file);
  const r = await board({ op: "resume-wt", session: sid, line: line.join(" "), focus }, 30000);
  if (r.error) return r;
  if (!(r.result && r.result.reused)) return null;
  return { result: { ok: true, session: sid, where: "terminal", reused: r.result.reused } };
}

/** Background sessions: `claude agents --json`, shared like the board's reads. A failed read
 * keeps the last list: an empty one would put a background session back in the terminal its
 * record inherited. */
async function agents() {
  const claude = await findClaude();
  if (!claude) return { result: "[]" };
  const a = await shared("agents", AGENTS_TTL, async () => {
    const r = await exec(claude, ["agents", "--json"], { env: CLAUDE_ENV, timeout: READ_TIMEOUT });
    return r.status === 0 ? { result: r.out } : { error: "claude agents failed" };
  });
  if (!a.error) lastAgents = a.result;
  // Each with its session's task: one at rest is in no record of the pet's, which has the task.
  const text = a.error ? (lastAgents || "[]") : a.result, tasks = taskBySession();
  try { return { result: JSON.stringify(JSON.parse(text).map((x) => (x && tasks[x.sessionId] ? { ...x, task: tasks[x.sessionId] } : x))) }; }
  catch (_) { return { result: text }; }
}

/** BoardWindow.promptArgument: a message as claude's prompt argument. A leading "-" would read as
 * an option, a word like "update" as a subcommand; a space before it keeps it the prompt. */
const promptArg = (text) => (/^[-A-Za-z]/.test(text) ? " " + text : text);

/** BoardWindow.sendBackground: a background session has no terminal to type into. One between
 * turns takes the message the way `claude --bg --resume` allows: stopped (its conversation is
 * kept) and continued in the background under the same id and with the options it was started with,
 * the message as its prompt. Any flag given here makes Claude Code start a copy instead. */
async function sendBackground(body) {
  const sid = str(body, "session"), bgId = str(body, "bg");
  const text = str(body, "text").trim();
  if (!text) return { error: L("empty message", "消息是空的") };
  if (text.toLowerCase() === "/model") {
    return { error: L("give it a model: /model opus, /model sonnet, … — alone it opens a menu in the terminal",
      "要带上模型名：/model opus、/model sonnet……——不带参数会在终端里打开一个菜单") };
  }
  if (!UUID.test(sid) || !/^[0-9a-f]{8}$/.test(bgId)) return { error: L("not a session id", "不是有效的 session id") };
  if (body.queue === true) return { error: L("it is busy — try again when its turn ends", "它正忙 — 等这一轮结束再试") };
  const claude = await findClaude();
  if (!claude) return noClaude();
  kept.delete("agents");
  // SessionControl.listing: null = unknown, false = not running, else its status (maybe "": a
  // row with none is running all the same). Resuming a session that still runs starts a second
  // copy of it, so "can't tell" is never read as "not running".
  let pid = 0;
  const listing = async () => {
    const r = await exec(claude, ["agents", "--json"], { env: CLAUDE_ENV, timeout: READ_TIMEOUT });
    let rows;
    try { rows = JSON.parse(r.out); } catch (_) { return null; }
    if (r.status !== 0 || !Array.isArray(rows)) return null;
    const row = rows.find((x) => x && x.sessionId === sid);
    if (row && row.pid > 1) pid = pid || row.pid;
    return row ? agentStatus(row) : false;
  };
  const st = await listing();
  if (st === null) {
    return { error: L("couldn't check whether it is running (claude agents failed) — try again", "没法确认它是否在运行（claude agents 失败）— 请再试一次") };
  }
  if (st !== false) {
    if (st !== "idle") {
      return { error: st === "waiting" ? L("it is waiting on a prompt in its turn — Attach to answer it", "它在等一个确认或回答，这一轮还没结束 — 用 Attach 去回答")
        : L("it is busy — try again when its turn ends", "它正忙 — 等这一轮结束再试") };
    }
    await exec(claude, ["stop", bgId], { env: CLAUDE_ENV, timeout: 30000 });
    let stopped = false;
    for (let i = 0; i < 25 && !stopped; i++) {
      if (await listing() === false) stopped = true;
      else await new Promise((res) => setTimeout(res, 200));
    }
    if (!stopped) return { error: L("it did not stop to take the message — Attach to talk to it", "它没有停下来接收消息 — 用 Attach 和它对话") };
    // Off the list at once, but its process takes a moment more: until then a resume makes a copy.
    const runs = () => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
    for (let i = 0; i < 50 && pid && runs(); i++) await new Promise((res) => setTimeout(res, 200));
  }
  // The folder it ran in: the pet's record, else `claude agents --all` (one the pet never saw).
  let dir = "";
  try {
    const home = petEnv().PET_HOME || path.join(os.homedir(), ".claude", "pet");
    const cwd = JSON.parse(fs.readFileSync(path.join(home, "sessions", sid + ".json"), "utf8")).cwd;
    if (typeof cwd === "string" && startDir(cwd)) dir = startDir(cwd);
  } catch (_) {}
  if (!dir) {
    const all = await exec(claude, ["agents", "--json", "--all"], { env: CLAUDE_ENV, timeout: READ_TIMEOUT });
    try {
      const row = JSON.parse(all.out).find((x) => x && x.sessionId === sid);
      if (row && typeof row.cwd === "string" && startDir(row.cwd)) dir = startDir(row.cwd);
    } catch (_) {}
  }
  if (!dir) return { error: L("can't tell which folder that session ran in", "不知道那个 session 是在哪个文件夹运行的") };
  // A message starting with "-" would be read as an option; a leading space keeps it the prompt.
  const prompt = text.startsWith("-") ? " " + text : text;
  const r = await exec(claude, ["--bg", "--resume", sid, prompt],
    { cwd: dir, env: CLAUDE_ENV, timeout: 60000 });
  kept.delete("agents");
  if (r.status !== 0) return { error: "claude --bg --resume: " + (r.err || r.out).trim().slice(0, 300) };
  // A copy after all: that one works on the task now, and the board goes over to it.
  const short = copiedAs(r.out + "\n" + r.err, bgId), copy = short && await backgroundSession(claude, short);
  if (!short) return { result: { ok: true, resumed: true } };
  if (!copy) return { result: { ok: true, unsure: true, error: L(`it went on in a copy, ${short}, which isn't listed yet`, `它在副本 ${short} 里接着跑，但还没列出来`) } };
  const task = (String((await hq(["whoami", `--session=${sid}`])).result || "").match(/T-\d+/) || [])[0];
  if (task) await hq(["bind", task, `--session=${copy}`]);
  return { result: { ok: true, resumed: true, session: copy } };
}
/** SessionControl.status(of:): a row whose process is at rest between turns has a `state` and no process. */
function agentStatus(row) {
  const state = String(row.state || "").toLowerCase();
  return row.status ? String(row.status).toLowerCase() : !(row.pid > 1) && ["blocked", "done", "stopped", "failed"].includes(state) ? "idle" : state;
}
/** SessionControl.copied: the short id of the copy `claude --bg --resume` made of session `bgId`, or "". */
function copiedAs(said, bgId) {
  const m = said.match(/backgrounded\s*\S\s*([0-9a-f]{8})\b/) || said.match(/started a copy as ([0-9a-f]{8})\b/);
  return m && m[1] !== bgId ? m[1] : "";
}
/** The session behind the short id `claude --bg` printed, once `claude agents` lists it. */
async function backgroundSession(claude, short) {
  for (let i = 0; i < 10; i++) {
    const list = await exec(claude, ["agents", "--json", "--all"], { env: CLAUDE_ENV, timeout: READ_TIMEOUT });
    let rows = [];
    try { rows = JSON.parse(list.out); } catch (_) {}
    const row = Array.isArray(rows) && rows.find((x) => x && x.id === short);
    if (row && typeof row.sessionId === "string" && SESSION_ID.test(row.sessionId)) return row.sessionId;
    await new Promise((res) => setTimeout(res, 300));
  }
  return "";
}

/** sessionId → its task's id, from hq's bindings (TaskIndex.taskBySession). Read again after 8 s. */
let tasksRead = { at: 0, map: {} };
function taskBySession() {
  if (Date.now() - tasksRead.at < 8000) return tasksRead.map;
  const map = {};
  try {
    const state = JSON.parse(fs.readFileSync(path.join(HQ_DIR, "state", "sessions.json"), "utf8"));
    for (const [sid, entry] of Object.entries(state || {})) {
      if (entry && typeof entry.task === "string" && /^T-\d+$/.test(entry.task)) map[sid] = entry.task;
    }
  } catch (_) {}
  tasksRead = { at: Date.now(), map };
  return map;
}

/** BoardWindow.saveImage: an image pasted into a message box, as a file its path can name. */
function saveImage(dataURL) {
  const m = /^data:(image\/(png|jpeg|gif|webp));base64,(.*)$/s.exec(dataURL || "");
  if (!m) return { error: L("not an image", "不是图片") };
  const data = Buffer.from(m[3], "base64");
  if (data.length > 20 * 1024 * 1024) return { error: L("image is larger than 20 MB", "图片超过 20 MB") };
  const ext = { png: "png", jpeg: "jpg", gif: "gif", webp: "webp" }[m[2]];
  const dir = path.join(HQ_DIR, "attachments");
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
  const file = path.join(dir, `${stamp}-${crypto.randomBytes(3).toString("hex")}.${ext}`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, data);
  } catch (e) { return { error: L(`could not save the image: ${e.message}`, `图片没能保存：${e.message}`) }; }
  return { result: { path: file } };
}

// What a click opens in its default app: documents and media. Anything else (a program, a script,
// a link file, source code — .js runs in Windows Script Host) is shown in Explorer instead, as
// BoardWindow.openPath reveals what could run on the Mac.
const DOCUMENTS = new Set(["md", "markdown", "txt", "text", "log", "csv", "tsv", "json", "yaml", "yml", "toml", "xml",
  "pdf", "png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "ico", "mp4", "mov", "webm", "mp3", "wav", "m4a",
  "doc", "docx", "xls", "xlsx", "ppt", "pptx", "rtf", "odt", "ods", "odp"]);

/** A path this machine holds: not on another host (opening \\host\share sends the user's
 * credentials there), not \\?\ or \\.\, no alternate stream (a:b.exe::$DATA). */
function localPath(p) {
  return !/^[\\/]{2}/.test(p) && !p.slice(2).includes(":");
}

function hqRoot() {
  try { return JSON.parse(fs.readFileSync(path.join(HQ_DIR, "config.json"), "utf8")).root || ""; } catch (_) { return ""; }
}

/** BoardWindow.openPath: a path mentioned in a conversation, with its default app. */
async function openPath(raw, cwd) {
  let p = (raw || "").trim().replace(/:\d+(:\d+)?$/, "");
  if (p === "~" || p.startsWith("~/") || p.startsWith("~\\")) p = path.join(HOME, p.slice(1));
  if (!path.isAbsolute(p)) {
    if (!cwd) return { error: L("relative path and no working directory", "是相对路径，但没有工作目录") };
    p = path.join(cwd, p);
  }
  p = path.normalize(p);
  if (!localPath(p)) return { error: L(`not a path on this computer: ${p}`, `不是这台电脑上的路径：${p}`) };
  let st;
  try { st = fs.statSync(p); } catch (_) { return { error: L(`not found: ${p}`, `找不到：${p}`) }; }
  if (!st.isDirectory() && !DOCUMENTS.has(path.extname(p).slice(1).toLowerCase())) {
    shell.showItemInFolder(p);
    return { result: { ok: true, revealed: true } };
  }
  const err = await shell.openPath(p);
  return err ? { error: err } : { result: { ok: true } };
}

const notOnWindows = () => ({ error: L("not on Windows yet", "Windows 版暂不支持") });

async function perform(body, win) {
  const op = str(body, "op");
  switch (op) {
    case "board": case "sessions": case "status": {
      const args = { board: ["board", "--json"], sessions: ["sessions", "--json"], status: ["status", "--focus", "--json"] }[op];
      return shared(op, TTL[op], () => hq(args, READ_TIMEOUT));
    }
    case "peek": {
      // An open conversation shows the newest reply: that is reading it (BoardWindow's onSeen).
      const r = await hq(["peek", str(body, "session"), "-n", "30", "--json", "--meta"], READ_TIMEOUT);
      if (!r.error && SESSION_ID.test(str(body, "session"))) onSeen(str(body, "session"));
      return r;
    }
    case "commands": return hq(["peek", str(body, "session"), "--commands", "--json"]);
    case "files": return hq(["files", "--json", `--session=${str(body, "session")}`, `--task=${str(body, "task")}`,
      `--dir=${str(body, "dir")}`, `--find=${str(body, "find")}`]);
    case "find-file": return hq(["find-file", "--json", `--session=${str(body, "session")}`, `--task=${str(body, "task")}`,
      `--cwd=${str(body, "cwd")}`, "--", str(body, "path")]);
    case "peek-tool": return hq(["peek", str(body, "session"), "--tool", str(body, "id"), "--json"]);
    case "seen":
      // A task's drawer showed these sessions' last replies.
      for (const sid of Array.isArray(body.sessions) ? body.sessions : []) if (SESSION_ID.test(String(sid))) onSeen(String(sid));
      return { result: { ok: true } };
    case "pet": {
      // BoardWindow's "pet": the pet's unread finishes and held prompts, the quota for the status
      // bar, and what PetBoard keeps.
      const store = await board({ op: "store" });
      const s = petState();
      return { result: JSON.stringify(Object.assign({ unread: s.unread || {}, dots: s.dots || {}, skin: "cat",
        clickTarget: s.clickTarget || "terminal" }, s.usage ? { usage: s.usage } : {}, store.result || {})) };
    }
    // Prompts a pet-emit holds open (PetBoard checks the prompt is still the one up).
    case "prompt": case "decide": return board(body);
    case "answer-question": case "plan-feedback": {
      const r = await board(body);
      if (!r.error) onSeen(str(body, "session"));   // answering means you read it
      return r;
    }
    // Typing into a session's terminal (PetControl.swift): Orca's CLI, or keys written into the
    // console of a Windows Terminal tab or a console window.
    case "send": {
      let r = body.bg ? await sendBackground(body) : await board(body);
      // Ended at its timeout: the message may be in (BoardWindow's `unsure`, for the outbox).
      if (r.timedOut && body.outbox === true) r = { result: { ok: false, unsure: true, error: r.error } };
      if (!r.error && !(r.result && r.result.unsure)) onSeen(str(body, "session"));   // replying means you read it
      return r;
    }
    case "interrupt": return board(body);
    case "plan-approve": {
      // Approving is Enter in its terminal (Claude Code ignores a hook's allow for a plan). One
      // Enter per plan: until the next hook clears the prompt, a second Approve would press Enter
      // in whatever the session shows next.
      // Marked before the press: a second click arrives while pet-emit is still starting.
      const ask = str(body, "ask");
      if (approvedPlans.has(ask)) {
        return { error: L("already approved — Enter was pressed in its terminal", "已经批准过了——终端里按过回车") };
      }
      approvedPlans.add(ask);
      const r = await board(body);
      if (r.error && !r.timedOut) approvedPlans.delete(ask);
      else if (!r.error) onSeen(str(body, "session"));
      return r;
    }
    case "stop-session": return board(body);
    case "launch": return launch(body, win);
    case "resume": return resume(body, win);
    case "attach": {
      // A background session, in a terminal tab.
      const sid = str(body, "session");
      if (!SESSION_ID.test(sid)) return { error: L("not a session id", "不是有效的 session id") };
      const claude = await findClaude();
      if (!claude) return noClaude();
      const into = str(body, "where") === "bg" ? "terminal" : str(body, "where");
      return openInTerminal(into, HOME, [claude, "attach", sid], "attach " + sid.slice(0, 8), true, win);
    }
    case "stop": {
      // A background session (`claude stop` takes the short id `claude agents` prints).
      const id = str(body, "session");
      if (!SESSION_ID.test(id)) return { error: L("not a session id", "不是有效的 session id") };
      const claude = await findClaude();
      if (!claude) return noClaude();
      kept.delete("agents");
      const r = await exec(claude, ["stop", id], { env: CLAUDE_ENV, timeout: 30000 });
      return r.status === 0 ? { result: { ok: true } } : { error: (r.err || r.out).trim() || "claude stop failed" };
    }
    case "board-prefs": case "card-seen": case "phrases": case "phrase-suggest": case "read-doc": case "read-asset":
      return board(body);
    case "agents": return agents();
    case "resolve":
      return hq(["ask", "resolve", str(body, "id"), str(body, "resolution"), "--via", "board", `--note=${str(body, "note")}`]);
    case "reopen": return hq(["ask", "reopen", str(body, "id"), "--via=board"]);
    case "snooze":
      return hq(["ask", "snooze", str(body, "id"), "--via=board"].concat(typeof body.until === "string" ? [`--until=${body.until}`] : []));
    case "delivered":
      return hq(["ask", "delivered", str(body, "id"), `--session=${str(body, "session")}`].concat(body.undo === true ? ["--undo"] : []));
    case "todo": {
      const index = Number.isInteger(body.index) ? String(body.index) : str(body, "index");
      return hq(["todo", str(body, "task"), index, str(body, "state"), "--via=board"].concat(str(body, "text") ? [`--text=${str(body, "text")}`] : []));
    }
    case "todo-date": {
      const index = body.index === undefined ? "" : String(body.index);
      return hq(["todo", str(body, "task"), index, "date", `--text=${str(body, "text")}`]
        .concat(["due", "later"].filter((k) => str(body, k)).map((k) => `--${k}=${str(body, k)}`)));
    }
    case "split": return hq(["split", str(body, "task"), String(body.index === undefined ? "" : body.index), "--json", `--text=${str(body, "text")}`]);
    case "finish": {
      const args = ["finish", "--json", "--via=board"];
      for (const k of ["status", "title"]) if (str(body, k)) args.push(`--${k}=${str(body, k)}`);
      for (const k of ["move", "drop", "done"]) for (const t of Array.isArray(body[k]) ? body[k] : []) args.push(`--${k}=${t}`);
      return hq(args.concat(["--", str(body, "task")]));
    }
    case "look-do": {
      const act = str(body, "action"), what = str(body, act === "say" ? "text" : "id"), why = str(body, "reason");
      if (!["take", "refuse", "undo", "say", "unsay", "allow"].includes(act) || !what) return { error: "unknown look action" };
      return hq(["look", "--json"].concat(["handled", "minor", "never"].includes(why) ? [`--reason=${why}`] : [], ["--", act, what]));
    }
    case "review-do": {
      // The review queue (as BoardWindow.swift): none of these posts on GitHub.
      const act = str(body, "action"), key = str(body, "key");
      if (act === "scan") return hq(["intake"], 300000);
      if (!["start", "check", "uncheck", "leave", "unleave", "nudge", "set", "remember", "decline", "forget", "add", "card"].includes(act) || !key) return { error: "unknown review action" };
      const args = ["intake", `--lang=${str(body, "lang") === "zh" ? "zh" : "en"}`];
      if (str(body, "trust") === "yes" && str(body, "folder")) args.push(`--trust=${str(body, "folder")}`);
      return hq(args.concat(["--", act, key], act === "set" || act === "forget" ? [str(body, "set")] : []), 120000);
    }
    // The PRs the user's todos ask them to merge, and what they want from now on (as BoardWindow.swift).
    case "merges": return hq(["merge", "--json"], 60000);
    case "merge": {
      const r = await hq(["merge", "--json", `--head=${str(body, "head")}`, `--base=${str(body, "base")}`, "--", "do", str(body, "url")], 120000);
      if (!r.error) { lookAt = 0; checkWatch(1000); }
      return r;
    }
    case "prefs-do": {
      const act = str(body, "action"), text = str(body, "text");
      if (!["keep", "project", "once", "undo"].includes(act) || !str(body, "id")) return { error: "unknown prefs action" };
      return hq(["prefs", "--json", "--", act, str(body, "id")].concat(text && (act === "keep" || act === "project") ? [text] : []));
    }
    case "worktrees": return hq(["worktrees", "--json", "--", "list"]);
    case "house": return hq(["house", "--json"]);
    case "house-do":
      if (!["undo", "dismiss"].includes(str(body, "action")) || !str(body, "id")) return { error: "unknown house action" };
      return hq(["house", "--", str(body, "action"), str(body, "id")]);
    case "worktrees-do": {
      // Cleaning up after finished work (as BoardWindow.swift): hq looks at a folder again first.
      const act = str(body, "action"), where = str(body, "path"), task = str(body, "task");
      if (act === "scan") return hq(["worktrees", "--json"].concat(task ? [`--task=${task}`] : [], ["--", "scan"]), 300000);
      if (!["remove", "restore", "keep", "unkeep", "fine", "unfine"].includes(act) || !where) return { error: "unknown worktrees action" };
      const files = act === "fine" && Array.isArray(body.files) ? body.files : [];
      if (act === "fine" && !files.length) return { error: "no files given" };
      return hq(["worktrees", "--json"].concat(act === "remove" ? [`--sig=${str(body, "sig")}`] : files.map((f) => `--file=${f}`), ["--", act, where]), 660000);
    }
    case "watch": {
      switch (str(body, "action")) {
        case "add": {
          const r = await hq(["watch", "--", "add", str(body, "task"), str(body, "text")]);
          if (!r.error) { lookAt = 0; checkWatch(1000); }
          return r;
        }
        case "drop": return hq(["watch", "--", "drop", str(body, "task"), str(body, "url")]);
        case "sent": return hq(["watch", `--session=${str(body, "session")}`, "--", "sent"].concat(Array.isArray(body.ids) ? body.ids : []));
        case "seen": return hq(["watch", "--", "seen"].concat(Array.isArray(body.ids) ? body.ids : []));
        default: return { error: "unknown watch action" };
      }
    }
    case "set": {
      const fields = Array.isArray(body.fields) ? body.fields.filter((f) => typeof f === "string") : [];
      if (!fields.length) return { error: L("no fields", "没有要改的字段") };
      return hq(["set", str(body, "task")].concat(fields));
    }
    case "log": return hq(["log", str(body, "task"), "--", str(body, "message")]);
    case "focus":
      return hq(["focus", "--json"].concat(["how", "until"].filter((k) => str(body, k)).map((k) => `--${k}=${str(body, k)}`), ["--", str(body, "action")], Array.isArray(body.tasks) ? body.tasks.map(String) : []));
    case "project": {
      const action = str(body, "action");
      const opts = [];
      if (action === "add") {
        for (const p of Array.isArray(body.paths) ? body.paths : []) opts.push(`--path=${p}`);
        for (const k of ["kind", "title", "due", "parent"]) if (str(body, k)) opts.push(`--${k}=${str(body, k)}`);
      }
      if (typeof body.to === "string") opts.push(`--to=${body.to}`);
      return hq(["project"].concat(opts, [action, "--"], Array.isArray(body.names) ? body.names.map(String) : []));
    }
    case "ref": return hq(["ref", str(body, "action"), str(body, "task"), "--", str(body, "ref")]);
    case "workdir": return hq(["workdir", str(body, "action"), str(body, "task"), "--", str(body, "path")]);
    case "continue": return hq(["continue", str(body, "task"), "--json"]);
    case "addtodo": return hq(["addtodo", str(body, "task"), "--", str(body, "text")]);
    case "bind": return hq(["bind", str(body, "task"), `--session=${str(body, "session")}`]);
    case "unbind": return hq(["unbind", `--session=${str(body, "session")}`]);
    case "history": return hq(["history", str(body, "task"), "--json"]);
    case "new": {
      const args = ["new"];
      if (str(body, "workdir")) args.push(`--workdir=${str(body, "workdir")}`);
      if (str(body, "project")) args.push(`--project=${str(body, "project")}`);
      for (const k of ["goal", "template", "phase", "from"]) if (str(body, k)) args.push(`--${k}=${str(body, k)}`);
      if (body.focus === false) args.push("--no-focus");
      return hq(args.concat(["--", str(body, "title")]));
    }
    case "note-add": {
      const text = str(body, "text").trim();
      const images = Array.isArray(body.images) ? body.images.filter((i) => typeof i === "string") : [];
      if (!text && !images.length) return { error: L("empty note", "内容是空的") };
      // The quick-note box (main.js) files as "hotkey", as the Mac's does.
      const via = body.via === "hotkey" ? "hotkey" : "board";
      return hq(["inbox", "--json", `--via=${via}`].concat(images.map((i) => `--image=${i}`), ["--", "add", text]));
    }
    case "note-sort": {
      const claude = await findClaude();
      return hq(["inbox", "--json"].concat(claude ? [`--claude=${claude}`] : [], ["--", "sort", str(body, "id")]), SORT_TIMEOUT);
    }
    case "note-move": {
      const fields = ["task", "owner", "text", "title", "project", "workdir", "next", "state", "status"]
        .filter((k) => str(body, k)).map((k) => `--${k}=${str(body, k)}`)
        .concat((Array.isArray(body.done) ? body.done : []).map((d) => `--done=${d}`));
      return hq(["inbox", "--json"].concat(fields, ["--", "move", str(body, "id"), str(body, "kind")]));
    }
    case "note-drop": return hq(["inbox", "--json", "--", "drop", str(body, "id")]);
    case "note-restore": return hq(["inbox", "--json", "--", "restore", str(body, "id")]);
    case "saveImage": return saveImage(str(body, "data"));
    case "copy":
      clipboard.writeText(str(body, "text"));
      return { result: { ok: true } };
    case "openURL": {
      let url;
      try { url = new URL(str(body, "url")); } catch (_) { url = null; }
      if (!url || !["http:", "https:", "mailto:"].includes(url.protocol)) return { error: L("only web links can be opened", "只能打开网页链接") };
      await shell.openExternal(url.href);
      return { result: { ok: true } };
    }
    case "openPath": return openPath(str(body, "path"), str(body, "cwd"));
    case "open": {
      // A task card or a project's PROJECT.md, in its default app.
      // Only under the task root (the Mac also opens the secretary's files, which Windows lacks).
      const p = path.normalize(str(body, "path"));
      const root = hqRoot() && path.normalize(hqRoot()).toLowerCase() + path.sep;
      if (!/[\\/](TASK|PROJECT)\.md$/.test(p) || !localPath(p) || !root || !p.toLowerCase().startsWith(root) || !fs.existsSync(p)) {
        return { error: L("not a task card or project file", "不是任务卡或项目文件") };
      }
      const err = await shell.openPath(p);
      return err ? { error: err } : { result: { ok: true } };
    }
    case "pick-folder": {
      const r = await dialog.showOpenDialog(win, { properties: ["openDirectory"], message: str(body, "message") || undefined,
        defaultPath: str(body, "path") ? str(body, "path").replace(/^~(?=$|[\\/])/, HOME) : undefined });
      return { result: { path: r.canceled || !r.filePaths.length ? "" : r.filePaths[0] } };
    }
    case "jump": {
      // The session's terminal, as the pet's row click does (pet-emit --jump, WindowsJump).
      const sid = str(body, "session");
      if (!SESSION_ID.test(sid)) return { error: L("no terminal recorded for this session", "没有记录这个 session 的终端") };
      if (str(body, "bg")) return { error: L("it runs in the background, in no terminal", "它在后台运行，不在任何终端里") };
      const r = await exec(petEmit, ["--jump", sid], { timeout: 15000, env: petEnv() });
      return r.status === 0 ? { result: { ok: true } } : { error: r.err.trim() || L("no terminal recorded for this session", "没有记录这个 session 的终端") };
    }
    case "click-target":
      onClickTarget(str(body, "value"));
      return { result: "ok" };
    case "jobs": return { result: JSON.stringify({ jobs: [], runner: false }) };
    case "remote": case "remote-enable": case "remote-tailnet": case "remote-pair": case "remote-revoke":
      return remote ? remote.op(op, body) : notOnWindows();
    default:
      // The secretary and scheduled jobs: Mac only for now.
      return notOnWindows();
  }
}

/** One request from the board window; the shared reads are dropped around anything that
 * may change what hq says (SharedReads.changes). */
async function handle(body, win) {
  if (!body || typeof body !== "object") return { error: L("bad request", "请求有误") };
  const op = str(body, "op");
  if (READ_ONLY.has(op)) {
    const r = await perform(body, win);
    // Leaves hq's answers as they were, but which cards were read is shown on every board.
    if (op === "card-seen") onChanged();
    return r;
  }
  kept.clear();
  try { return await perform(body, win); } finally {
    kept.clear();
    // Every other open board hears of it too: what changed may be in no watched file (a setting,
    // a quick phrase).
    onChanged();
  }
}

function configure(opts) {
  if (opts.L) L = opts.L;
  if (opts.petEmit) petEmit = opts.petEmit;
  if (opts.petEnv) petEnv = opts.petEnv;
  if (opts.petState) petState = opts.petState;
  if (opts.onSeen) onSeen = opts.onSeen;
  if (opts.onClickTarget) onClickTarget = opts.onClickTarget;
  if (opts.remote) remote = opts.remote;
  if (opts.typing) typing = opts.typing;
  if (opts.onChanged) onChanged = opts.onChanged;
}

/** The folders whose changes can change what the board reads (BoardEvents.roots): the HQ root,
 * as hq reads it (HQ_ROOT first), and hq's own folder. */
function watchRoots() {
  const root = hqRootDir();
  return (root ? [root] : []).concat([HQ_DIR]);
}

/** The HQ root as hq reads it (HQ_ROOT first), or "" when none is set up. */
function hqRootDir() {
  return (process.env.HQ_ROOT || hqRoot()).replace(/^~(?=$|[\\/])/, HOME);
}

/** A change on disk: the reads it can make stale are dropped (BoardPush.staleReads). `claude
 * agents` is kept: it starts a whole Claude Code, and changes only when a background session
 * starts or ends. */
// ---- hq watch: every few minutes hq looks up the builds and PRs tasks watch and names whom to
// tell what; a live session is told as a typed message would be (WatchController.swift). An ended one
// is left alone: its card shows the result and a button to resume it.
const WATCH_EVERY = 300000, WATCH_SOON = 60000;
// What `hq watch` can leave out, and the switch of each (WatchController.parts).
const WATCH_PARTS = [["watch", "hq-watch"], ["waits", "hq-waits"], ["wake", "hq-wake"], ["stale", "hq-stale"], ["tidy", "hq-tidy"]];
// The pet's own line on what a task waits for; `sayRoom`: how many lines it has room for (0
// while it naps or its list is open: hq says it later).
let saysWaits = null, sayRoom = () => 0;
let watchTimer = null, watchRunning = false, watchAgain = false;
// When links are looked up next (until then only what is still to tell is asked for), and what was
// told but not written down (hq failed): only that is tried again, never the telling.
let lookAt = 0;
const unmarked = new Map();
async function markTold(sid, ids) {
  const r = await hq(["watch", `--session=${sid}`, "--", "sent"].concat(ids));
  if (r.error) unmarked.set(sid, [...new Set((unmarked.get(sid) || []).concat(ids))]);
  else unmarked.delete(sid);
}
function checkWatch(delay) {
  if (watchRunning) { watchAgain = watchAgain || delay < WATCH_SOON; return; }
  clearTimeout(watchTimer);
  watchTimer = setTimeout(watchOnce, delay);
  if (watchTimer.unref) watchTimer.unref();
}
async function watchOnce() {
  watchRunning = true;
  const look = Date.now() >= lookAt;
  if (look) lookAt = Date.now() + WATCH_EVERY;
  let retry = false;
  try {
    const store = await board({ op: "store" });
    const prefs = (store.result || {}).prefs || {};
    const off = WATCH_PARTS.filter(([, k]) => prefs[k] === "0").map(([part]) => part);
    if (off.length < WATCH_PARTS.length) {
      for (const [sid, ids] of [...unmarked]) await markTold(sid, ids);
      HQ_ENV.HQ_WATCH_SAY = String(saysWaits ? sayRoom() : 0);
      const r = await hq(["watch", "--json", `--lang=${L("en", "zh")}`, ...(off.length ? [`--skip=${off.join(",")}`] : []), "--", look ? "run" : "pending"], 120000);
      const doc = r.error ? {} : JSON.parse(r.result);
      let news = Boolean(doc.asked);
      for (const n of doc.busy ? [] : doc.say || []) { if (saysWaits) saysWaits(n.text, n.task || ""); news = true; }
      for (const t of doc.busy ? [] : doc.tell || []) {
        if (!t.live || !t.session || !(t.ids || []).length) continue;
        if (t.ids.some((i) => (unmarked.get(t.session) || []).includes(i))) continue;
        const told = await tellSession(t.session, t.text);
        if (told) { await markTold(t.session, t.ids); news = true; }
        else if (told === false) retry = true;
      }
      if (news) { dropReads(); onChanged(); }
    }
  } catch (_) { /* hq missing or unreadable: the next look says so again */ }
  watchRunning = false;
  const left = Math.max(1000, lookAt - Date.now());
  const next = watchAgain ? 1000 : retry || unmarked.size ? Math.min(WATCH_SOON, left) : left;
  watchAgain = false;
  checkWatch(next);
}
// true: sent; false: not now, try again soon; null: it is in nothing the pet can type into.
async function tellSession(sid, text) {
  let state = "", kind = "";
  try {
    const home = petEnv().PET_HOME || path.join(os.homedir(), ".claude", "pet");
    const d = JSON.parse(fs.readFileSync(path.join(home, "sessions", sid + ".json"), "utf8"));
    state = d.state || ""; kind = (d.terminal || {}).kind || "";
  } catch (_) { return null; }
  if (state === "waiting") return false;
  const body = { op: "send", session: sid, text, queue: state === "busy", outbox: true };
  let r;
  if (["orca", "wt", "console"].includes(kind)) {
    // A key went down just now, not on the board: the words could land in the middle of yours.
    if (typing()) return false;
    r = await board(body);
  } else {
    if (state === "busy") return false;
    const a = await agents();
    let rows = [];
    try { rows = JSON.parse(a.result); } catch (_) {}
    const row = rows.find((x) => x && x.sessionId === sid && x.kind === "background");
    if (!row) return null;
    r = await sendBackground(Object.assign(body, { bg: row.id }));
  }
  // Ended at its timeout: the words may be in — sending again could double them.
  return !r.error || r.timedOut === true;
}
// ---- Sessions asked for from a session (`task!:`): hq keeps the requests in a file, looked at whenever
// hq's files change (StartsController.swift). Each is handed out once; one that can't start is said
// on its card and by the pet.
let starting = false;
const startsFile = () => path.join(hqRootDir(), "secretary", "starts.json");
/** Where the board opens sessions (board.js, launchPlace): as set, else Orca when some run there. */
function launchPlace(prefs) {
  if (["orca", "terminal", "bg"].includes(prefs["hq-launch"])) return prefs["hq-launch"];
  const dir = path.join(HOME, ".claude", "pet", "sessions");
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")); } catch (_) { /* none */ }
  return files.some((f) => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")).terminal.kind === "orca"; } catch (_) { return false; } }) ? "orca" : "terminal";
}
async function startAsked(say) {
  if (starting || !fs.existsSync(startsFile())) return;
  starting = true;
  let any = false;
  try {
    while (fs.existsSync(startsFile())) {
      const prefs = ((await board({ op: "store" })).result || {}).prefs || {}, where = launchPlace(prefs);
      // A new tab takes the keys: not in the middle of your typing. Taken only when it can be started
      // at once: hq checks then that nobody has started it by hand.
      for (let i = 0; i < 20 && where !== "bg" && typing(); i++) await new Promise((res) => setTimeout(res, 3000));
      const r = await hq(["starts", "--json", "--", "take"]);
      const x = r.error ? null : JSON.parse(r.result)[0];
      if (!x) break;
      any = true;
      if (x.refused) {                      // said on its card by hq (starts.py, REFUSED)
        const no = { closed: L("the task is closed", "任务已经关了"), "has-one": L("it has a session already", "它已经有 session 了"),
          old: L("it was asked for while the pet wasn't running", "要开的时候小猫没在运行"), "no-folder": L("the task has no folder to start in", "任务没有工作目录") }[x.refused] || x.refused;
        if (say) say(L(`No session on ${x.task}: ${no}`, `${x.task} 没开成 session：${no}`), x.task);
        continue;
      }
      const s = await launch({ task: x.task, title: x.title, dir: x.dir, prompt: x.prompt, skip: prefs["hq-skip-perms"] === "1", where, focus: false }, null);
      if (s.timedOut) {
        if (say) say(L(`A session may have started on ${x.task}: look before starting another`, `${x.task} 的 session 可能已经开了：先看一眼，别急着再开`), x.task);
        continue;
      }
      const why = s.error || ((s.result || {}).untrusted ? L("Claude Code hasn't been told to trust its folder: start it from the board", "Claude Code 还没信任它的目录：请从看板上开") : "");
      if (why) await hq(["starts", "--", "failed", x.task, why]);
      if (say) say(why ? L(`No session on ${x.task}: ${why}`, `${x.task} 没开成 session：${why}`) : L(`Started a session on ${x.task} ${x.title}`, `已在 ${x.task} ${x.title} 上开了 session`), x.task);
    }
  } catch (_) { /* hq missing, or one without it */ }
  finally { starting = false; }
  if (any) { dropReads(); onChanged(); }
}
// ---- hq worktrees: hq looks once a day, and soon after a task is closed, for worktrees finished work
// left behind (WorktreesController.swift). Only looks: removing is the user's click on the board.
async function lookWorktrees() {
  try {
    const store = await board({ op: "store" });
    if (((store.result || {}).prefs || {})["hq-worktrees"] !== "0") {
      const r = await hq(["worktrees", "--json", "--older=24", "--", "scan"], 300000);
      if (!r.error && JSON.parse(r.result).looked) { dropReads(); onChanged(); }
    }
  } catch (_) { /* hq missing, or one without it */ }
  startWorktrees(900000);
}
function startWorktrees(delay) {
  const t = setTimeout(lookWorktrees, delay);
  if (t.unref) t.unref();
}
const dropReads = () => { for (const k of ["board", "sessions", "status"]) kept.delete(k); };

module.exports = { configure, handle, hqCommand, taskBySession, tabCommand, openInTerminal, watchRoots, hqRootDir, dropReads, startAsked, startWatch: (say, room) => { saysWaits = say || null; sayRoom = room || (() => 1); checkWatch(20000); startWorktrees(120000); },
  HQ_CONFIG: path.join(HQ_DIR, "config.json") };
