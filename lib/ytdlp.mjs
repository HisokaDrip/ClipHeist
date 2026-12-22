import fs from "node:fs";
import path from "node:path";
import { run, YTDLP } from "./run.mjs";

export const isYouTube = (url) => { try { return /(^|\.)(youtube\.com|youtu\.be|youtube-nocookie\.com)$/i.test(new URL(url).hostname); } catch { return false; } };

export function cleanUrl(raw) {
  let s = String(raw ?? "").trim();
  if (s && !/^[a-z]+:\/\//i.test(s)) s = `https://${s}`;
  let u;
  try { u = new URL(s); } catch { throw new Error("That doesn't look like a link."); }
  if (!/^https?:$/.test(u.protocol) || !u.hostname.includes(".")) throw new Error("Paste a normal web link to a video.");
  // never let a pasted link reach this PC or the home network
  if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|0\.)|^\[|\.local$/i.test(u.hostname) && !process.env.CLIPPER_ALLOW_LOCAL) throw new Error("Paste a normal web link to a video.");
  if (isYouTube(u.href)) { u.searchParams.delete("list"); u.searchParams.delete("index"); u.searchParams.delete("si"); u.searchParams.delete("pp"); }
  return u.href;
}

// YouTube gives different apps different streams; some stall or refuse. Try the default, then others.
const CLIENTS = [null, "web_safari", "android_vr", "tv_simply,mweb"];

const base = (url, client) => {
  const a = ["--no-playlist", "--newline", "--no-colors", "--no-mtime", "--socket-timeout", "20", "--retries", "4", "--fragment-retries", "6"];
  if (isYouTube(url)) { a.push("--js-runtimes", "node"); if (client) a.push("--extractor-args", `youtube:player_client=${client}`); }
  return a;
};

export function friendly(msg) {
  const m = String(msg);
  if (/isn't installed/.test(m)) return "yt-dlp isn't installed. Close ClipHeist and open it again.";
  if (/confirm you.re not a bot/i.test(m)) return "YouTube is asking this PC to prove it isn't a bot. Wait a while and try again, or download the video yourself and drop the file here.";
  if (/private video|members-only|join this channel|Premium members/i.test(m)) return "This video is private or members-only, so it can't be downloaded.";
  if (/age.restricted|confirm your age/i.test(m)) return "This video is age-restricted, so YouTube won't hand it over without a login.";
  if (/video unavailable|has been removed|does not exist|HTTP Error 404/i.test(m)) return "That video isn't available any more, or the link is wrong.";
  if (/not available in your country|geo.?restrict/i.test(m)) return "This video is blocked in your country.";
  if (/Unsupported URL/i.test(m)) return "That page has no video I can read. Paste the link to the video itself.";
  if (/getaddrinfo|resolve host|Temporary failure in name|WinError 100(60|61|54)|timed out/i.test(m)) return "Couldn't reach the site. Check your internet, then try again.";
  if (/stalled|403/.test(m)) return "The site stopped sending the video. Try again in a few minutes.";
  return m.replace(/^ERROR:\s*/i, "").slice(0, 300);
}
const hopeless = (m) => /isn't installed|canceled|private video|members-only|video unavailable|has been removed|not available in your country|Unsupported URL|age.restricted|confirm your age/i.test(m);

async function eachClient(url, log, fn) {
  let last;
  for (const client of isYouTube(url) ? CLIENTS : [null]) {
    try { return await fn(client); }
    catch (e) {
      last = e;
      if (hopeless(e.message)) break;
      log(`${client ?? "default"} failed: ${e.message.slice(0, 200)}`);
    }
  }
  throw last;
}

export function fetchInfo(url, { signal, log }) {
  return eachClient(url, log, async (client) => {
    const { out } = await run(YTDLP, [...base(url, client), "-J", "--", url], { signal, timeoutMs: 120_000 });
    const j = JSON.parse(out);
    const v = j._type === "playlist" ? j.entries?.find(Boolean) : j;
    if (!v) throw new Error("Unsupported URL");
    return {
      title: v.title ?? "Untitled video", duration: v.duration ?? 0, live: v.is_live === true || v.live_status === "is_live" || v.live_status === "is_upcoming",
      channel: v.channel ?? v.uploader ?? v.creator ?? "", handle: /^@/.test(v.uploader_id ?? "") ? v.uploader_id : "",
      thumbnail: v.thumbnail ?? "", site: v.extractor_key ?? "", description: String(v.description ?? "").slice(0, 600),
      heatmap: Array.isArray(v.heatmap) ? v.heatmap.map((h) => [h.start_time, h.end_time, h.value]) : null,
    };
  });
}

const sizeOf = (dir, prefix) => fs.readdirSync(dir).filter((f) => f.startsWith(prefix)).reduce((n, f) => { try { return n + fs.statSync(path.join(dir, f)).size; } catch { return n; } }, 0);
const clear = (dir, prefix) => { for (const f of fs.readdirSync(dir)) if (f.startsWith(prefix)) fs.rmSync(path.join(dir, f), { force: true, maxRetries: 5, retryDelay: 200 }); };
const found = (dir, prefix) => fs.readdirSync(dir).filter((f) => f.startsWith(prefix) && !/\.(part|ytdl|temp|tmp|json)$|\.part-|\.temp\./.test(f)).map((f) => path.join(dir, f)).sort((a, b) => fs.statSync(b).size - fs.statSync(a).size)[0];

/** The sound only: small, quick, and all we need to find the moments. */
export function fetchAudio(url, dir, { signal, log, onProgress }) {
  const prefix = "audio-dl.";
  return eachClient(url, log, async (client) => {
    clear(dir, prefix);
    const fmt = "ba[abr>=40][abr<=90]/ba[abr<=140]/ba/b[height<=360]/w";
    await run(YTDLP, [...base(url, client), "--concurrent-fragments", "8", "--http-chunk-size", "10M", "-f", fmt,
      "--progress-template", "download:[p] %(progress.downloaded_bytes)s %(progress.total_bytes,progress.total_bytes_estimate)s %(progress.fragment_index)s %(progress.fragment_count)s",
      "-o", path.join(dir, `${prefix}%(ext)s`), "--", url],
      { signal, stallMs: 45_000, progressOf: () => sizeOf(dir, prefix), onLine: (l) => {
        const m = /^\[p\] (\S+) (\S+) (\S+) (\S+)/.exec(l);
        if (!m) return;
        const [d, t, fi, fc] = m.slice(1).map(Number);
        const f = fc > 0 ? fi / fc : t > 0 ? d / t : NaN;
        if (Number.isFinite(f)) onProgress?.(Math.min(1, f));
      } });
    const f = found(dir, prefix);
    if (!f) throw new Error("The download finished without a file.");
    return f;
  });
}

/** Just [start, end] of the video in up to 1080p, cut on the exact frame. */
export function fetchSection(url, start, end, out, { signal, log, maxHeight = 1080 }) {
  const dir = path.dirname(out), prefix = `${path.basename(out, ".mp4")}-dl.`;
  const h = `[height<=${maxHeight}]`;
  const fmt = [`bv*${h}[vcodec^=avc1][protocol^=m3u8]+ba`, `b${h}[vcodec^=avc1][protocol^=m3u8]`, `bv*${h}[vcodec^=avc1]+ba`, `bv*${h}+ba`, `b${h}`, "b"].join("/");
  return eachClient(url, log, async (client) => {
    clear(dir, prefix);
    await run(YTDLP, [...base(url, client), "-f", fmt, "--download-sections", `*${start.toFixed(2)}-${end.toFixed(2)}`, "--force-keyframes-at-cuts",
      "--downloader-args", "ffmpeg_o:-c:v libx264 -preset veryfast -crf 18 -c:a aac -b:a 192k", "--merge-output-format", "mp4",
      "-o", path.join(dir, `${prefix}%(ext)s`), "--", url],
      { signal, stallMs: 75_000, progressOf: () => sizeOf(dir, prefix), timeoutMs: 30 * 60_000 });
    const f = found(dir, prefix);
    if (!f) throw new Error("The download finished without a file.");
    fs.rmSync(out, { force: true });
    fs.renameSync(f, out);
    clear(dir, prefix);
    return out;
  });
}

/** YouTube's own captions with word timings: the free stand-in when there's no Deepgram key. */
export async function fetchAutoCaptions(url, dir, { signal }) {
  // the spoken language first; one refused language mustn't lose the others
  let last;
  for (const langs of [".*-orig", "en", "hi"]) {
    clear(dir, "subs.");
    try { await run(YTDLP, [...base(url, null), "--skip-download", "--write-auto-subs", "--write-subs", "--sub-format", "json3", "--sub-langs", langs, "-o", path.join(dir, "subs.%(ext)s"), "--", url], { signal, timeoutMs: 120_000 }); }
    catch (e) { if (signal?.aborted) throw e; last = e; }
    const f = fs.readdirSync(dir).find((x) => x.startsWith("subs.") && x.endsWith(".json3"));
    if (f) return parseJson3(JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
  }
  if (last) throw last;
  return [];
}
export function parseJson3(j) {
  const words = [];
  for (const ev of j.events ?? []) {
    const segs = (ev.segs ?? []).filter((s) => s.utf8?.trim());
    segs.forEach((s, i) => {
      const t0 = (ev.tStartMs + (s.tOffsetMs ?? 0)) / 1000;
      const end = (ev.tStartMs + (segs[i + 1]?.tOffsetMs ?? ev.dDurationMs ?? 1000)) / 1000;
      const parts = s.utf8.trim().split(/\s+/);
      const span = Math.max(0.05, Math.min(end - t0, parts.length * 0.6)) / parts.length;
      parts.forEach((w, k) => { if (!/^[[(].*[\])]$/.test(w)) words.push({ w, s: +(t0 + k * span).toFixed(2), e: +(t0 + (k + 1) * span).toFixed(2) }); });
    });
  }
  words.sort((a, b) => a.s - b.s);
  for (let i = 0; i + 1 < words.length; i++) if (words[i].e > words[i + 1].s) words[i].e = Math.max(words[i].s + 0.03, words[i + 1].s);
  return words;
}
