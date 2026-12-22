import fs from "node:fs";
import path from "node:path";
import { addProject, findClip, newId, projectDir, projectFile, projects, readData, removeProject, saveProject, settings, writeData } from "./store.mjs";
import { FFMPEG, probe, run } from "./run.mjs";
import { cleanUrl, fetchAudio, fetchAutoCaptions, fetchInfo, fetchSection, friendly, isYouTube } from "./ytdlp.mjs";
import { excitement, findLag, loudness } from "./audio.mjs";
import { hasClaude, hasDeepgram, lookAt, toLatin, transcribe } from "./ai.mjs";
import { findMoments, heatAt, LENGTHS } from "./moments.mjs";
import { grabFrames, renderClip, STYLES } from "./render.mjs";

const STEP = 0.5, PAD = 4;
const stops = new Map(); // project id → AbortController
const stopper = (id) => { if (!stops.has(id) || stops.get(id).signal.aborted) stops.set(id, new AbortController()); return stops.get(id); };
const logger = (p) => (m) => console.log(`[${p.id}] ${m}`);

/** "1:20:05", "90:00" or "75" → seconds */
export function parseTime(v) {
  const s = String(v ?? "").trim();
  if (!s) return null;
  if (!/^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(s)) throw new Error(`"${s}" isn't a time. Write it like 1:20:00.`);
  return s.split(":").reduce((t, x) => t * 60 + Number(x), 0);
}
const pick = (v, allowed, d) => (allowed.includes(v) ? v : d);
function cleanPrefs(b) {
  const d = settings.prefs;
  return { count: Math.max(1, Math.min(20, Math.round(Number(b.count)) || d.count)), length: pick(b.length, Object.keys(LENGTHS), d.length), captions: d.captions, captionStyle: d.captionStyle, hook: d.hook, layout: d.layout, romanize: d.romanize, credit: d.credit };
}

export function createFromLink(b) {
  const url = cleanUrl(b.url);
  if (b.allowed !== true) throw new Error("Tick the box to confirm you're allowed to clip this video.");
  const from = parseTime(b.from), to = parseTime(b.to);
  if (from !== null && to !== null && to - from < 5) throw new Error("The end time has to be after the start time.");
  const p = { id: newId(), url, from, to, prefs: cleanPrefs(b), title: "", createdAt: Date.now(), status: "working", step: "Waiting its turn", pct: 0, clips: [] };
  addProject(p); enqueue(p.id);
  return p;
}
export function createFromFile(id, file, name, b) {
  const p = { id, url: null, file, from: null, to: null, prefs: cleanPrefs(b), title: name.replace(/\.[^.]+$/, ""), createdAt: Date.now(), status: "working", step: "Waiting its turn", pct: 0, clips: [] };
  addProject(p); enqueue(p.id);
  return p;
}
export function dropProject(id) { stops.get(id)?.abort(); removeProject(id); }

const queue = [];
let busy = false;
export function enqueue(id) { if (!queue.includes(id)) queue.push(id); void drain(); }
async function drain() {
  if (busy) return;
  busy = true;
  while (queue.length) {
    const p = projects.get(queue.shift());
    if (!p) continue;
    const signal = stopper(p.id).signal;
    try { await analyse(p, signal); }
    catch (e) {
      if (signal.aborted || !projects.has(p.id)) continue;
      console.error(`[${p.id}]`, e.stderr ?? e);
      Object.assign(p, { status: "failed", error: friendly(e.message), step: "" });
      saveProject(p);
    }
  }
  busy = false;
}
export function retry(id) {
  const p = projects.get(id);
  if (!p || p.status !== "failed") return;
  Object.assign(p, { status: "working", error: null, step: "Waiting its turn", pct: 0 });
  saveProject(p); enqueue(id);
}
/** Throw away the clips and choose again, reusing the sound and transcript we already have. */
export function repick(id) {
  const p = projects.get(id);
  if (!p || p.status !== "done") return;
  for (const c of [...p.clips]) dropClip(c.id);
  Object.assign(p, { status: "working", step: "Waiting its turn", pct: 0, picked: false, notice: null });
  saveProject(p); enqueue(id);
}
/** After a restart, pick up whatever was unfinished. */
export function resume() {
  for (const p of [...projects.values()].sort((a, b) => a.createdAt - b.createdAt)) {
    if (p.status === "working") enqueue(p.id);
    for (const c of p.clips) {
      if (c.status === "making" || c.status === "waiting") { c.status = "waiting"; makeClip(p.id, c.id); }
      for (const post of c.posts ?? []) if (post.status === "sending") { post.status = "failed"; post.error = "ClipHeist closed while this was posting. Check the account before posting again."; }
    }
    saveProject(p);
  }
}

async function analyse(p, signal) {
  const dir = projectDir(p.id), log = logger(p);
  let saved = 0;
  const say = (step, pct, force = true) => { if (!force && Date.now() - saved < 700) return; saved = Date.now(); p.step = step; p.pct = Math.round(pct); saveProject(p); };

  if (!p.title || !p.duration) {
    say("Opening the link", 2);
    if (p.url) {
      const info = await fetchInfo(p.url, { signal, log });
      if (info.live) throw new Error("This stream is still live. Paste it again once it has ended.");
      writeData(p.id, "info.json", info);
      Object.assign(p, { title: info.title, channel: info.channel, handle: info.handle, duration: info.duration, thumbnail: info.thumbnail });
    } else {
      const m = await probe(p.file);
      if (!m.hasVideo) throw new Error("That file has no video in it.");
      Object.assign(p, { duration: m.duration });
    }
  }
  const info = readData(p.id, "info.json") ?? { title: p.title, channel: "", heatmap: null, description: "" };
  const sound = projectFile(p.id, "sound.ogg");
  if (!fs.existsSync(sound)) {
    let from = p.file;
    if (p.url) { say("Getting the sound", 5); from = await fetchAudio(p.url, dir, { signal, log, onProgress: (f) => say("Getting the sound", 5 + f * 30, false) }); }
    else if (!(await probe(p.file)).hasAudio) from = null;
    say("Listening for loud moments", 36);
    if (from) {
      await run(FFMPEG, ["-v", "error", "-y", "-i", from, "-vn", "-ac", "1", "-c:a", "libopus", "-b:a", "32k", "-f", "ogg", `${sound}.tmp`], { signal });
      fs.renameSync(`${sound}.tmp`, sound);
      if (p.url) fs.rmSync(from, { force: true });
    }
  }
  const silent = !fs.existsSync(sound);
  // plain file links don't say how long they are until we have the sound
  if (!p.duration && !silent) p.duration = (await probe(sound)).duration;
  if (!(p.duration >= 5)) throw new Error(p.duration ? "This video is too short to clip." : "Couldn't tell how long this video is. Download it and drop the file here instead.");
  const lo = Math.min(p.from ?? 0, p.duration), hi = Math.min(p.to ?? p.duration, p.duration);
  if (hi - lo < 5) throw new Error(`The part you chose is outside the video, which is ${Math.floor(p.duration / 60)} minutes long.`);

  let db = readData(p.id, "loudness.json");
  if (!db) { db = silent ? [] : await loudness(sound, { step: STEP, signal }); writeData(p.id, "loudness.json", db); }
  const ex = excitement(db, STEP);
  if (!p.strip) p.strip = strip(ex, info.heatmap, p.duration);

  let words = readData(p.id, "words.json");
  if (!words) {
    say("Writing down what's said", 42);
    words = [];
    if (!silent && hasDeepgram()) {
      let file = sound, shift = 0;
      if (hi - lo < p.duration - 1) { // only pay for the part that was asked for
        file = projectFile(p.id, "part.ogg"); shift = lo;
        await run(FFMPEG, ["-v", "error", "-y", "-ss", String(lo), "-t", String(hi - lo), "-i", sound, "-c:a", "libopus", "-b:a", "32k", file], { signal });
      }
      words = (await transcribe(file, { gta: /\bgta\b|grand theft|vice city/i.test(p.title), signal })).map((w) => ({ w: w.w, s: +(w.s + shift).toFixed(2), e: +(w.e + shift).toFixed(2) }));
    } else if (p.url && isYouTube(p.url)) {
      words = await fetchAutoCaptions(p.url, dir, { signal }).catch((e) => { log(`captions: ${e.message}`); return []; });
    }
    writeData(p.id, "words.json", words);
  }

  if (!p.picked) {
    say("Finding the best moments", 62);
    const moments = await findMoments({ words, ex, step: STEP, info, lo, hi, prefs: p.prefs, signal, onProgress: (f) => say("Finding the best moments", 62 + f * 33), onNotice: (m) => { p.notice = `${m} These clips were picked by the loudest and most replayed parts. Once that's fixed, press Pick again.`; } });
    if (!moments.length) throw new Error("Nothing in this part stood out enough to clip. Try another part of the video.");
    p.clips.push(...moments.map((m) => newClip(p, m)));
    p.picked = true;
  }
  Object.assign(p, { status: "done", step: "", pct: 100 });
  saveProject(p);
  for (const c of p.clips) if (c.status === "waiting") makeClip(p.id, c.id);
}

const newClip = (p, m) => ({ id: newId(), start: m.start, end: m.end, score: m.score ?? null, hook: p.prefs.hook ? m.hook ?? "" : "", title: m.title || p.title, description: [m.description, p.prefs.credit && (p.handle || p.channel) ? `🎥 ${p.handle || p.channel}` : ""].filter(Boolean).join("\n\n"), hashtags: m.hashtags ?? [], why: m.why ?? "", captions: p.prefs.captions, captionStyle: p.prefs.captionStyle, layout: p.prefs.layout, status: "waiting", pct: 0, version: 0, posts: [] });

export function addClip(pid, b) {
  const p = projects.get(pid);
  if (!p || p.status !== "done") throw new Error("Wait until the video is ready.");
  const start = parseTime(b.start), end = parseTime(b.end);
  if (start === null || end === null) throw new Error("Give a start and an end time.");
  const c = newClip(p, { ...checkRange(p, start, end), hook: "", why: "You picked this one" });
  p.clips.push(c); saveProject(p); makeClip(pid, c.id);
  return c;
}
function checkRange(p, start, end) {
  start = +Math.max(0, start).toFixed(2); end = +Math.min(p.duration, end).toFixed(2);
  if (!(end - start >= 3)) throw new Error("A clip has to be at least 3 seconds long.");
  if (end - start > 180) throw new Error("A clip can be 3 minutes at most.");
  return { start, end };
}
export function editClip(id, b) {
  const hit = findClip(id);
  if (!hit) throw new Error("That clip is gone.");
  const { p, c } = hit;
  const next = { hook: String(b.hook ?? c.hook).replace(/\s+/g, " ").trim().slice(0, 80), captions: b.captions === undefined ? c.captions : !!b.captions, captionStyle: pick(b.captionStyle, Object.keys(STYLES), c.captionStyle), layout: pick(b.layout, ["auto", "split", "fill", "fit"], c.layout), ...checkRange(p, Number(b.start ?? c.start), Number(b.end ?? c.end)) };
  const remake = Object.keys(next).some((k) => next[k] !== c[k]);
  Object.assign(c, next);
  if (b.title !== undefined) c.title = String(b.title).trim().slice(0, 100) || c.title;
  if (b.description !== undefined) c.description = String(b.description).slice(0, 2000);
  if (remake || b.again) { Object.assign(c, { status: "waiting", error: null, pct: 0, edit: (c.edit ?? 0) + 1 }); makeClip(p.id, c.id, true); }
  saveProject(p);
  return c;
}
export function dropClip(id) {
  const hit = findClip(id);
  if (!hit) return;
  hit.p.clips = hit.p.clips.filter((c) => c !== hit.c);
  saveProject(hit.p);
  for (const f of fs.readdirSync(projectDir(hit.p.id))) if (f.startsWith(id)) fs.rm(path.join(projectDir(hit.p.id), f), { force: true, maxRetries: 5, retryDelay: 300 }, () => {});
}

const clipQueue = [];
const making = new Set();
export function makeClip(pid, cid, first = false) {
  const i = clipQueue.findIndex((x) => x.cid === cid);
  if (i >= 0) clipQueue.splice(i, 1);
  if (first) clipQueue.unshift({ pid, cid }); else clipQueue.push({ pid, cid });
  void pump();
}
async function pump() {
  if (making.size >= 2) return;
  const i = clipQueue.findIndex((x) => !making.has(x.cid));
  if (i < 0) return;
  const { pid, cid } = clipQueue.splice(i, 1)[0];
  const p = projects.get(pid), c = p?.clips.find((x) => x.id === cid);
  if (!c) return void pump();
  making.add(cid);
  void pump();
  const signal = stopper(pid).signal, edit = c.edit ?? 0;
  try {
    await build(p, c, signal);
    if ((c.edit ?? 0) === edit) c.status = "ready";
  } catch (e) {
    if (!signal.aborted && (c.edit ?? 0) === edit) {
      console.error(`[${pid}/${cid}]`, e.stderr ?? e);
      Object.assign(c, { status: "failed", error: friendly(e.message) });
    }
  }
  making.delete(cid);
  saveProject(p);
  void pump();
}

async function build(p, c, signal) {
  const dir = projectDir(p.id), log = logger(p);
  let saved = 0;
  const say = (step, pct = 0) => { if (step === c.step && Date.now() - saved < 700) return; saved = Date.now(); Object.assign(c, { status: "making", step, pct: Math.round(pct) }); saveProject(p); };
  const { start, end } = c;

  // 1. the picture
  let src = p.file, base = 0;
  if (p.url) {
    src = path.join(dir, `${c.id}.src.mp4`);
    if (!c.section || start < c.section.start || end > c.section.end + 0.05 || !fs.existsSync(src)) {
      say("Getting this part in HD");
      const s = +Math.max(0, start - PAD).toFixed(2), e = +Math.min(p.duration, end + PAD).toFixed(2);
      const tmp = path.join(dir, `${c.id}.new.mp4`);
      await fetchSection(p.url, s, e, tmp, { signal, log });
      const got = await probe(tmp);
      if (got.duration < end - s - 1) throw new Error("This part of the video came back too short.");
      fs.renameSync(tmp, src);
      // check the cut against the full soundtrack so captions stay in sync
      let shift = 0;
      if (got.hasAudio && fs.existsSync(projectFile(p.id, "sound.ogg"))) {
        const a = await loudness(projectFile(p.id, "sound.ogg"), { step: 0.04, start: s, duration: e - s, signal });
        const b = await loudness(src, { step: 0.04, signal });
        const lag = findLag(a, b, 0.04, 8);
        if (lag !== null && Math.abs(lag) > 0.1) { shift = lag; log(`section was off by ${lag.toFixed(2)}s, corrected`); }
      }
      c.section = { start: s, end: e, shift };
      c.look = null;
    }
    base = c.section.start - c.section.shift;
  }
  const offset = Math.max(0, start - base);

  // 2. where to crop
  if (!c.look && hasClaude()) {
    say("Framing the shot");
    const d = end - start;
    const frames = await grabFrames(src, [0.15, 0.5, 0.85].map((f) => offset + d * f), dir, c.id);
    try { if (frames.length) c.look = await lookAt(frames, signal); } catch (e) { if (signal.aborted) throw e; log(`framing: ${e.message}`); }
    frames.forEach((f) => fs.rmSync(f, { force: true }));
  }

  // 3. the words
  let words = (readData(p.id, "words.json") ?? []).filter((w) => w.e > start + 0.05 && w.s < end - 0.05).map((w) => ({ w: w.w, s: +Math.max(0, w.s - start).toFixed(2), e: +Math.min(end - start, w.e - start).toFixed(2) }));
  if (c.captions && p.prefs.romanize && hasClaude() && words.some((w) => /[^\p{Script=Latin}\p{N}\p{P}\p{S}\s]/u.test(w.w))) {
    say("Writing the captions");
    const latin = await toLatin(words.map((w) => w.w), signal).catch((e) => { if (signal.aborted) throw e; log(`captions: ${e.message}`); return null; });
    if (latin) words = words.map((w, i) => ({ ...w, w: latin[i] || w.w }));
  }

  // 4. the clip
  say("Making the clip", 1);
  const r = await renderClip({ src, offset, duration: end - start, words, hook: c.hook, style: c.captionStyle, captions: c.captions, layout: c.layout, look: c.look, out: path.join(dir, `${c.id}.mp4`), cover: path.join(dir, `${c.id}.jpg`), signal, onProgress: (f) => say("Making the clip", f * 100) });
  Object.assign(c, { step: "", pct: 100, version: c.version + 1, usedLayout: r.layout, duration: r.duration });
}

/** 240 bars, 0 to 1, for the strip under each video: how lively, and how replayed, each part is. */
export function strip(ex, heatmap, duration, bars = 240) {
  const per = duration / bars, out = [];
  for (let i = 0; i < bars; i++) {
    const w = ex.slice(Math.floor((i * per) / STEP), Math.max(Math.floor((i * per) / STEP) + 1, Math.floor(((i + 1) * per) / STEP)));
    const loud = Math.min(1, (w.length ? Math.max(...w) : 0) / 20);
    out.push(+(heatmap ? loud * 0.45 + heatAt(heatmap, i * per, (i + 1) * per) * 0.55 : loud).toFixed(2));
  }
  return out;
}
