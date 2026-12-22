import fs from "node:fs";
import path from "node:path";
import { FFMPEG, probe, run, videoEncoder } from "./run.mjs";
import { ROOT } from "./store.mjs";

const W = 1080, H = 1920, CAM_H = 640;
export const STYLES = {
  bold: { font: "Montserrat Black", size: 92, on: "FFD84A", upper: true, outline: 8 },
  tall: { font: "Anton", size: 112, on: "FF7352", upper: true, outline: 7 },
  comic: { font: "Bangers", size: 116, on: "5FE3B0", upper: true, outline: 8 },
};
const bgr = (hex) => `&H00${hex.slice(4, 6)}${hex.slice(2, 4)}${hex.slice(0, 2)}&`;
const at = (t) => { const c = Math.max(0, Math.round(t * 100)); return `${Math.floor(c / 360000)}:${String(Math.floor(c / 6000) % 60).padStart(2, "0")}:${String(Math.floor(c / 100) % 60).padStart(2, "0")}.${String(c % 100).padStart(2, "0")}`; };
const esc = (s) => String(s).replace(/\\/g, "⧵").replace(/[{}]/g, "").replace(/\s+/g, " ").trim();

/** Two or three words at a time, broken at pauses and sentence ends. */
export function groupWords(words, maxChars = 16) {
  const out = [];
  let cur = [];
  for (const w of words) {
    const prev = cur.at(-1);
    if (prev && (cur.length >= 3 || w.s - prev.e > 0.5 || /[.?!।,]$/.test(prev.w) || cur.reduce((n, x) => n + x.w.length + 1, 0) + w.w.length > maxChars)) { out.push(cur); cur = []; }
    cur.push(w);
  }
  if (cur.length) out.push(cur);
  return out;
}
export function wrapHook(text, max = 20) {
  const words = esc(text).split(" ");
  const total = words.join(" ").length;
  const target = total <= max ? total : Math.max(max * 0.7, Math.ceil(total / Math.ceil(total / max)) + 2);
  const lines = [""];
  for (const w of words) { const l = lines.at(-1); if (l && l.length + 1 + w.length > target) lines.push(w); else lines[lines.length - 1] = l ? `${l} ${w}` : w; }
  return lines;
}

export function buildAss({ words, hook, style = "bold", split, duration }) {
  const st = STYLES[style] ?? STYLES.bold;
  const capY = split ? CAM_H + 10 : 1290, hookY = split ? 1330 : 330;
  const head = `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Cap,${st.font},${st.size},&H00FFFFFF,&H00FFFFFF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,${st.outline},3,5,60,60,0,1
Style: Hook,Montserrat Black,64,&H00141414,&H00141414,&H00FFFFFF,&H00FFFFFF,0,0,0,0,100,100,0,0,3,18,0,5,60,60,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  const ev = [];
  if (hook) {
    const lines = wrapHook(hook), end = Math.min(duration, 5);
    lines.forEach((l, i) => ev.push(`Dialogue: 2,${at(0)},${at(end)},Hook,,0,0,0,,{\\an5\\pos(${W / 2},${Math.round(hookY + (i - (lines.length - 1) / 2) * 100)})\\fad(0,200)}${l}`));
  }
  const groups = groupWords(words);
  groups.forEach((g, gi) => {
    const nextStart = groups[gi + 1]?.[0].s ?? duration;
    const gEnd = Math.min(duration, nextStart - g.at(-1).e < 0.4 ? nextStart : g.at(-1).e + 0.25);
    const texts = g.map((w) => { const t = esc(w.w).replace(/[.,।]+$/, ""); return st.upper ? t.toUpperCase() : t; });
    const chars = texts.join(" ").length;
    const fit = Math.min(1, 940 / (chars * st.size * (st.font === "Montserrat Black" ? 0.74 : 0.5)));
    const fs_ = Math.round(st.size * fit);
    g.forEach((w, i) => {
      const s = i === 0 ? w.s : g[i].s, e = i + 1 < g.length ? g[i + 1].s : gEnd;
      if (e - s < 0.01) return;
      const body = texts.map((t, k) => (k === i ? `{\\1c${bgr(st.on)}}${t}{\\1c&H00FFFFFF&}` : t)).join(" ");
      const pop = i === 0 ? `\\fscx88\\fscy88\\t(0,90,\\fscx100\\fscy100)` : "";
      ev.push(`Dialogue: 1,${at(s)},${at(e)},Cap,,0,0,0,,{\\an5\\pos(${W / 2},${capY})\\fs${fs_}${pop}}${body}`);
    });
  });
  return head + ev.join("\n") + "\n";
}

const even = (n) => Math.max(2, Math.round(n / 2) * 2);
/** The filter that turns the wide picture into 1080x1920. */
export function layoutFilter(layout, look, w, h) {
  const cover = (ow, oh) => `scale=${ow}:${oh}:force_original_aspect_ratio=increase:flags=bicubic,crop=${ow}:${oh}`;
  if (layout === "split" && look?.cam) {
    // grow the webcam box to the panel's shape so the face isn't cut tighter than it needs to be
    const c = look.cam, ar = W / CAM_H;
    let cw = c.w * w, ch = c.h * h;
    const cx = c.x * w + cw / 2, cy = c.y * h + ch / 2;
    if (cw / ch > ar) cw = ch * ar; else ch = cw / ar;
    cw = even(Math.min(cw, w)); ch = even(Math.min(ch, h));
    const x = Math.round(Math.min(w - cw, Math.max(0, cx - cw / 2))), y = Math.round(Math.min(h - ch, Math.max(0, cy - ch / 2)));
    return `[0:v]split[a][b];[a]crop=${cw}:${ch}:${x}:${y},${cover(W, CAM_H)}[cam];[b]${cover(W, H - CAM_H)}[game];[cam][game]vstack`;
  }
  if (layout === "fit" || (w / h < 0.7 && layout !== "fill")) {
    return `[0:v]split[a][b];[a]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,boxblur=12:2,eq=brightness=-0.12,scale=${W}:${H}[bg];[b]scale=${W}:${H}:force_original_aspect_ratio=decrease:flags=bicubic[fg];[bg][fg]overlay=(W-w)/2:(H-h)/2`;
  }
  const cw = even(Math.min(w, (h * W) / H)), ch = even(Math.min(h, (w * H) / W));
  const x = Math.round(Math.min(w - cw, Math.max(0, (look?.focusX ?? 0.5) * w - cw / 2))), y = Math.round((h - ch) / 2);
  return `[0:v]crop=${cw}:${ch}:${x}:${y},scale=${W}:${H}:flags=bicubic`;
}
export const pickLayout = (want, look) => (want === "split" && !look?.cam ? "fill" : want === "auto" || !want ? (look?.cam ? "split" : "fill") : want);

/** section file + offset → finished vertical clip and its cover picture. */
export async function renderClip({ src, offset, duration, words, hook, style, captions, layout, look, out, cover, signal, onProgress }) {
  const info = await probe(src);
  if (!info.hasVideo) throw new Error("There's no picture in this part of the video.");
  const dur = Math.min(duration, info.duration - offset);
  if (dur < 1) throw new Error("This part of the video came back too short.");
  const lay = pickLayout(layout, look);
  const dir = path.dirname(out), name = path.basename(out, ".mp4");
  const ass = `${name}.ass`, tmp = `${name}.rendering.mp4`;
  fs.writeFileSync(path.join(dir, ass), buildAss({ words: captions ? words : [], hook, style, split: lay === "split", duration: dur }));
  const fonts = path.relative(dir, path.join(ROOT, "fonts")).split(path.sep).join("/");
  const fps = info.fps > 31 ? 60 : 30;
  const graph = `${layoutFilter(lay, look, info.width, info.height)},setsar=1,fps=${fps},ass=${ass}:fontsdir='${fonts}',format=yuv420p[v]`;
  const args = (enc) => ["-hide_banner", "-y", "-ss", offset.toFixed(3), "-t", dur.toFixed(3), "-i", path.resolve(src), "-filter_complex", graph, "-map", "[v]", ...(info.hasAudio ? ["-map", "0:a:0", "-af", "loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000", "-c:a", "aac", "-b:a", "192k"] : []), ...enc, "-pix_fmt", "yuv420p", "-g", String(fps * 2), "-movflags", "+faststart", "-progress", "pipe:1", "-nostats", tmp];
  const opts = { cwd: dir, signal, stallMs: 90_000, progressOf: () => fs.statSync(path.join(dir, tmp)).size, onLine: (l) => { const m = /^out_time_us=(\d+)/.exec(l); if (m) onProgress?.(Math.min(1, m[1] / 1e6 / dur)); } };
  const enc = await videoEncoder();
  try { await run(FFMPEG, args(enc), opts); }
  catch (e) {
    if (signal?.aborted || !enc.includes("h264_nvenc")) throw e;
    await run(FFMPEG, args(["-c:v", "libx264", "-preset", "veryfast", "-crf", "20"]), opts); // GPU busy
  }
  const swap = (from, to) => { for (let i = 0; ; i++) { try { fs.renameSync(from, to); return; } catch (e) { if (i > 20) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100); } } };
  swap(path.join(dir, tmp), out);
  await run(FFMPEG, ["-v", "error", "-y", "-ss", String(Math.min(1.2, dur / 3)), "-i", out, "-frames:v", "1", "-vf", "scale=540:-2", "-q:v", "4", cover], { timeoutMs: 60_000 });
  return { layout: lay, duration: +dur.toFixed(2) };
}

export async function grabFrames(src, times, dir, name) {
  const files = [];
  for (const [i, t] of times.entries()) {
    const f = path.join(dir, `${name}-f${i}.jpg`);
    await run(FFMPEG, ["-v", "error", "-y", "-ss", t.toFixed(2), "-i", src, "-frames:v", "1", "-vf", "scale=960:-2", "-q:v", "5", f], { timeoutMs: 60_000 });
    if (fs.existsSync(f)) files.push(f);
  }
  return files;
}
