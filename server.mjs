import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { spawn } from "node:child_process";
import { bus, changed, DATA, findClip, newId, projectDir, projectFile, projects, ROOT, saveSettings, settings } from "./lib/store.mjs";
import { addClip, createFromFile, createFromLink, dropClip, dropProject, editClip, repick, resume, retry } from "./lib/pipeline.mjs";
import { disconnect, instagramFinish, instagramStart, postClip, youtubeFinish, youtubeStart } from "./lib/social.mjs";
import { checkKey } from "./lib/ai.mjs";
import { getTools } from "./lib/setup.mjs";
import { isExe } from "./lib/paths.mjs";
import { killAll } from "./lib/run.mjs";
import { STYLES } from "./lib/render.mjs";
import { LENGTHS } from "./lib/moments.mjs";

// keep a copy of what the window shows, for when something goes wrong
const LOG = path.join(DATA, "log.txt");
try { if (fs.statSync(LOG).size > 2e6) fs.renameSync(LOG, `${LOG}.old`); } catch {}
for (const k of ["log", "error"]) {
  const show = console[k].bind(console);
  console[k] = (...a) => { show(...a); try { fs.appendFileSync(LOG, `${new Date().toLocaleTimeString("en-GB")} ${a.map((x) => (x instanceof Error ? x.stack : String(x))).join(" ")}\n`); } catch {} };
}
const PORT = Number(process.env.PORT) || 4700;
const ORIGIN = `http://localhost:${PORT}`;
const PUBLIC = path.join(ROOT, "public");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".woff2": "font/woff2", ".svg": "image/svg+xml", ".txt": "text/plain; charset=utf-8", ".mp4": "video/mp4", ".jpg": "image/jpeg" };
const KEYS = ["geminiKey", "anthropicKey", "deepgramKey", "youtubeClientId", "youtubeClientSecret", "metaAppId", "metaAppSecret"];

function state() {
  return {
    projects: [...projects.values()].sort((a, b) => b.createdAt - a.createdAt).map(({ file, ...p }) => ({ ...p, local: !!file, clips: p.clips.map(({ look, section, ...c }) => ({ ...c, facecam: !!look?.cam })) })),
    accounts: settings.accounts.map(({ id, platform, name, avatar, broken }) => ({ id, platform, name, avatar, broken: !!broken })),
    prefs: settings.prefs, keys: Object.fromEntries(KEYS.map((k) => [k, !!settings[k]])),
    redirects: { youtube: `${ORIGIN}/oauth/youtube`, instagram: `${ORIGIN}/oauth/instagram` },
  };
}
const send = (res, code, body, type = "application/json; charset=utf-8") => { res.writeHead(code, { "content-type": type, "cache-control": "no-store" }); res.end(typeof body === "string" ? body : JSON.stringify(body)); };
async function readBody(req) {
  let s = "";
  for await (const d of req) { s += d; if (s.length > 1e6) throw new Error("Too much data."); }
  try { return s ? JSON.parse(s) : {}; } catch { throw new Error("Bad request."); }
}
function sendFile(req, res, file, { download } = {}) {
  let st;
  try { st = fs.statSync(file); if (!st.isFile()) throw 0; } catch { return send(res, 404, { error: "Not found" }); }
  const head = { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream", "accept-ranges": "bytes", "cache-control": "no-cache", "x-content-type-options": "nosniff" };
  if (download) head["content-disposition"] = `attachment; filename="${download.replace(/[^\x20-\x7e]|["\\]/g, "")}"; filename*=UTF-8''${encodeURIComponent(download).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`)}`;
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  let a = 0, b = st.size - 1, code = 200;
  if (m && (m[1] || m[2])) {
    if (m[1]) { a = +m[1]; if (m[2]) b = Math.min(b, +m[2]); } else a = Math.max(0, st.size - +m[2]);
    if (a > b) { res.writeHead(416, { "content-range": `bytes */${st.size}` }); return res.end(); }
    code = 206; head["content-range"] = `bytes ${a}-${b}/${st.size}`;
  }
  head["content-length"] = st.size ? b - a + 1 : 0;
  res.writeHead(code, head);
  if (req.method === "HEAD" || !st.size) return res.end();
  pipeline(fs.createReadStream(file, { start: a, end: b }), res).catch(() => {});
}
const page = (title, text, ok) => `<!doctype html><meta charset="utf-8"><title>${title}</title><link rel="stylesheet" href="/style.css"><main class="notice"><h1>${title}</h1><p>${String(text).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)}</p><a class="btn ${ok ? "primary" : ""}" href="/">Back to ClipHeist</a></main>`;
const safeName = (s) => String(s || "clip").replace(/[<>:"/\\|?*\x00-\x1f]/g, "").replace(/\s+/g, " ").trim().slice(0, 80) || "clip";

async function route(req, res) {
  // Only this PC's own page may talk to the app: blocks other websites and DNS tricks.
  if (!new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]).has(req.headers.host)) return send(res, 403, { error: "Open ClipHeist at " + ORIGIN });
  const url = new URL(req.url, ORIGIN), parts = url.pathname.split("/").filter(Boolean), M = req.method;
  if (M !== "GET" && M !== "HEAD" && ![ORIGIN, `http://127.0.0.1:${PORT}`].includes(req.headers.origin)) return send(res, 403, { error: "Blocked" });
  const [a, b, c, d] = parts;

  if (a === "oauth" && M === "GET") {
    const yt = b === "youtube";
    if (!yt && b !== "instagram") return send(res, 404, { error: "Not found" });
    const back = `${ORIGIN}/oauth/${b}`;
    try {
      if (c === "start") { res.writeHead(302, { location: (yt ? youtubeStart : instagramStart)(back) }); return res.end(); }
      const name = await (yt ? youtubeFinish : instagramFinish)(url.searchParams, back);
      return send(res, 200, page("Connected", `${name} is connected. You can post clips there now.`, true), TYPES[".html"]);
    } catch (e) { return send(res, 400, page("Couldn't connect", e.message), TYPES[".html"]); }
  }
  if (a === "media") {
    const hit = findClip(c);
    if (!hit || !["mp4", "jpg", "src"].includes(d)) return send(res, 404, { error: "Not found" });
    if (d === "src" && hit.p.file) return sendFile(req, res, hit.p.file);
    return sendFile(req, res, projectFile(hit.p.id, `${hit.c.id}.${d === "src" ? "src.mp4" : d}`), { download: url.searchParams.has("download") ? `${safeName(hit.c.title)}.mp4` : null });
  }
  if (a !== "api") {
    if (M !== "GET" && M !== "HEAD") return send(res, 405, { error: "Not allowed" });
    const f = path.normalize(path.join(PUBLIC, url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname)));
    if (!f.startsWith(PUBLIC + path.sep)) return send(res, 404, { error: "Not found" });
    return sendFile(req, res, f);
  }
  if (b === "state" && M === "GET") return send(res, 200, state());
  if (b === "events" && M === "GET") {
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
    const tell = () => res.write("data: change\n\n");
    const beat = setInterval(() => res.write(": hi\n\n"), 20_000);
    res.write(": hi\n\n"); bus.on("change", tell);
    req.on("close", () => { clearInterval(beat); bus.off("change", tell); });
    return;
  }
  if (b === "projects") {
    if (M === "POST" && !c) return send(res, 200, { id: createFromLink(await readBody(req)).id });
    if (M === "DELETE" && c) { dropProject(c); return send(res, 200, {}); }
    if (M === "POST" && d === "retry") { retry(c); return send(res, 200, {}); }
    if (M === "POST" && d === "repick") { repick(c); return send(res, 200, {}); }
    if (M === "POST" && d === "clips") return send(res, 200, { id: addClip(c, await readBody(req)).id });
  }
  if (b === "upload" && M === "POST") {
    const q = Object.fromEntries(url.searchParams);
    if (q.allowed !== "true") throw new Error("Tick the box to confirm you're allowed to clip this video.");
    const id = newId(), ext = /\.(mp4|mov|mkv|webm|m4v|avi|flv|ts)$/i.exec(q.name ?? "")?.[0].toLowerCase();
    if (!ext) throw new Error("Drop a video file, like an MP4, MOV or MKV.");
    fs.mkdirSync(projectDir(id), { recursive: true });
    const f = projectFile(id, `original${ext}`);
    try { await pipeline(req, fs.createWriteStream(f)); }
    catch (e) { fs.rmSync(projectDir(id), { recursive: true, force: true }); throw e; }
    createFromFile(id, f, String(q.name), q);
    return send(res, 200, { id });
  }
  if (b === "clips" && c) {
    if (M === "PATCH") { editClip(c, await readBody(req)); return send(res, 200, {}); }
    if (M === "DELETE") { dropClip(c); return send(res, 200, {}); }
    if (M === "POST" && d === "post") {
      const hit = findClip(c);
      if (!hit) throw new Error("That clip is gone.");
      return send(res, 200, { id: postClip(hit.p, hit.c, projectFile(hit.p.id, `${c}.mp4`), await readBody(req)).id });
    }
  }
  if (b === "accounts" && c && M === "DELETE") { disconnect(c); return send(res, 200, {}); }
  if (b === "settings" && M === "POST") {
    const body = await readBody(req);
    for (const k of ["geminiKey", "anthropicKey"]) if (typeof body[k] === "string" && body[k].trim()) { const bad = await checkKey(k, body[k].trim()); if (bad) throw new Error(bad); }
    for (const k of KEYS) if (typeof body[k] === "string" && body[k].trim()) settings[k] = body[k].trim().slice(0, 500);
    for (const k of Array.isArray(body.clear) ? body.clear : []) if (KEYS.includes(k)) settings[k] = "";
    const pr = body.prefs ?? {}, P = settings.prefs;
    if (Number(pr.count) >= 1) P.count = Math.min(20, Math.round(Number(pr.count)));
    if (LENGTHS[pr.length]) P.length = pr.length;
    if (STYLES[pr.captionStyle]) P.captionStyle = pr.captionStyle;
    if (["auto", "split", "fill", "fit"].includes(pr.layout)) P.layout = pr.layout;
    for (const k of ["captions", "hook", "romanize", "credit"]) if (typeof pr[k] === "boolean") P[k] = pr[k];
    saveSettings();
    return send(res, 200, {});
  }
  send(res, 404, { error: "Not found" });
}

const server = http.createServer((req, res) => { route(req, res).catch((e) => { if (!res.headersSent) send(res, 400, { error: e.message || "Something went wrong." }); else res.end(); }); });
server.requestTimeout = 0;
const open = () => { if (!process.argv.includes("--no-open") && process.platform === "win32") spawn("cmd", ["/c", "start", "", ORIGIN], { detached: true, windowsHide: true, stdio: "ignore" }).unref(); };
const alreadyOpen = () => fetch(`${ORIGIN}/api/state`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json()).then((j) => !!j.prefs).catch(() => false);
/** Keep the window up so the message can be read. */
function giveUp(message) {
  console.error(`\n  ${message}`);
  if (!isExe || !process.stdin.isTTY) process.exit(1);
  console.log("\n  Press Enter to close.");
  process.stdin.resume().once("data", () => process.exit(1));
}
server.on("error", (e) => giveUp(e.code === "EADDRINUSE" ? `Something else is using port ${PORT}. Close it, then open ClipHeist again.` : e.message));
async function start() {
  process.title = "ClipHeist";
  if (await alreadyOpen()) { console.log("ClipHeist is already running. Opening it."); open(); setTimeout(() => process.exit(0), 500); return; }
  await getTools();
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`\n  ClipHeist is running at ${ORIGIN}\n  Keep this window open while you use it. Close it to quit.\n`);
    resume(); open(); changed();
  });
}
start().catch((e) => giveUp(e.message));
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => { killAll(); process.exit(0); });
process.on("unhandledRejection", (e) => console.error("unexpected:", e));
