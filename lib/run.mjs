import { spawn, spawnSync } from "node:child_process";

export const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
export const FFPROBE = process.env.FFPROBE_PATH || "ffprobe";
export const YTDLP = process.env.YTDLP_PATH || "yt-dlp";

const live = new Set();
/** Stop a program and everything it started (yt-dlp runs ffmpeg as a child). */
export function killTree(child) {
  if (!child.pid || child.exitCode !== null) return;
  if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
  else { try { process.kill(-child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); } }
}
export function killAll() { for (const c of live) killTree(c); }

/**
 * Run a program. stalled(): optional function returning a number that grows while work happens;
 * if it stays the same for stallMs the program is stopped.
 */
export function run(bin, args, { cwd, signal, onLine, onData, stallMs = 0, progressOf, timeoutMs = 3 * 3600_000 } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("canceled"));
    const child = spawn(bin, args, { cwd, windowsHide: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    live.add(child);
    let err = "", out = "", why = "", buf = "";
    const stop = (reason) => { why ||= reason; killTree(child); };
    const abort = () => stop("canceled");
    signal?.addEventListener("abort", abort, { once: true });
    const hard = setTimeout(() => stop("timed out"), timeoutMs);
    let last = -1, lastAt = Date.now();
    const dog = stallMs ? setInterval(() => {
      let v = last;
      try { v = progressOf(); } catch {}
      if (v !== last) { last = v; lastAt = Date.now(); } else if (Date.now() - lastAt > stallMs) stop("stalled");
    }, 2000) : null;
    const lines = (chunk) => {
      if (!onLine) return;
      buf += chunk.toString("utf8");
      const parts = buf.split(/\r?\n|\r/);
      buf = parts.pop() ?? "";
      parts.forEach((l) => l.trim() && onLine(l.trim()));
    };
    child.stdout.on("data", (d) => { if (onData) onData(d); else { out += d.toString("utf8"); lines(d); } });
    child.stderr.on("data", (d) => { err = (err + d.toString("utf8")).slice(-6000); lines(d); });
    const done = () => { live.delete(child); clearTimeout(hard); if (dog) clearInterval(dog); signal?.removeEventListener("abort", abort); };
    child.on("error", (e) => { done(); reject(new Error(e.code === "ENOENT" ? `${bin} isn't installed` : e.message)); });
    child.on("close", (code) => {
      done();
      if (why) return reject(new Error(why));
      if (code === 0) return resolve({ out, err });
      const e = new Error(err.split(/\r?\n/).filter((l) => l.trim()).slice(-3).join(" ").slice(-500) || `${bin} stopped (${code})`);
      e.stderr = err;
      reject(e);
    });
  });
}

export async function probe(file) {
  const { out } = await run(FFPROBE, ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height,avg_frame_rate:stream_side_data=rotation", "-of", "json", file], { timeoutMs: 60_000 });
  const j = JSON.parse(out);
  const v = j.streams?.find((s) => s.codec_type === "video");
  const [a, b] = (v?.avg_frame_rate ?? "30/1").split("/").map(Number);
  const rot = Math.abs(Number(v?.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? 0)) % 180 === 90;
  return { duration: Number(j.format?.duration ?? 0), width: rot ? v?.height : v?.width, height: rot ? v?.width : v?.height, fps: b ? a / b : 30, hasVideo: !!v, hasAudio: !!j.streams?.some((s) => s.codec_type === "audio") };
}

let encoder;
/** NVIDIA's encoder when this PC has one that works, else x264. */
export async function videoEncoder() {
  if (encoder) return encoder;
  try {
    await run(FFMPEG, ["-v", "error", "-f", "lavfi", "-i", "color=black:s=1080x1920:r=30:d=0.2", "-c:v", "h264_nvenc", "-preset", "p5", "-f", "null", "-"], { timeoutMs: 20_000 });
    encoder = ["-c:v", "h264_nvenc", "-preset", "p5", "-rc", "vbr", "-cq", "21", "-b:v", "0", "-maxrate", "16M", "-bufsize", "24M"];
  } catch { encoder = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-maxrate", "16M", "-bufsize", "24M"]; }
  return encoder;
}
