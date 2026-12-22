// Gets the free programs ClipHeist needs (yt-dlp, FFmpeg, and Deno for YouTube) and keeps yt-dlp
// current. Everything is checked against the checksum its makers publish, and stays in data/bin.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { BIN } from "./paths.mjs";

const GH = "https://github.com";
const works = (cmd, args) => { const r = spawnSync(cmd, args, { windowsHide: true, stdio: "ignore", timeout: 60_000 }); return !r.error && r.status === 0; };
export const findHash = (text, file) => {
  const line = text.split(/\r?\n/).find((l) => l.trim().endsWith(file) && /^[a-f0-9]{64}\b/i.test(l.trim()));
  return (line?.trim().slice(0, 64) ?? /Hash\s*:\s*([A-F0-9]{64})/i.exec(text)?.[1] ?? "").toLowerCase();
};

async function download(url, sums, out, label) {
  for (let attempt = 1; ; attempt++) {
    try {
      const want = findHash(await (await get(sums)).text(), path.basename(new URL(url).pathname));
      if (!want) throw new Error("no checksum was published");
      const res = await get(url), total = Number(res.headers.get("content-length")) || 0, hash = createHash("sha256");
      let got = 0, shown = 0;
      const meter = new Transform({ transform(d, _e, cb) {
        hash.update(d); got += d.length;
        if (process.stdout.isTTY && Date.now() - shown > 300) { shown = Date.now(); process.stdout.write(`\r  ${label}: ${Math.round(got / 1e6)} of ${Math.round(total / 1e6)} MB   `); }
        cb(null, d);
      } });
      fs.mkdirSync(path.dirname(out), { recursive: true });
      await pipeline(Readable.fromWeb(res.body), meter, fs.createWriteStream(`${out}.part`));
      if (process.stdout.isTTY) process.stdout.write("\r");
      if (hash.digest("hex") !== want) throw new Error("the file didn't match its checksum");
      fs.renameSync(`${out}.part`, out);
      console.log(`  ${label}: done                      `);
      return;
    } catch (e) {
      fs.rmSync(`${out}.part`, { force: true });
      if (attempt >= 3) throw new Error(`Couldn't get ${label}: ${e.message}. Check your internet, then open ClipHeist again.`);
    }
  }
}
async function get(url) { const r = await fetch(url, { signal: AbortSignal.timeout(60 * 60_000) }); if (!r.ok) throw new Error(`the download site answered ${r.status}`); return r; }
/** Windows 10 and 11 ship a tar that opens zip files. */
function unzip(zip, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const r = spawnSync(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe"), ["-xf", zip, "-C", dir], { windowsHide: true });
  if (r.status !== 0) throw new Error(`Couldn't unpack ${path.basename(zip)}.`);
  fs.rmSync(zip, { force: true });
}

export async function getTools() {
  const ff = path.join(BIN, "ffmpeg");
  process.env.PATH = [BIN, ff, process.env.PATH].filter(Boolean).join(path.delimiter);
  if (process.platform !== "win32") {
    for (const [c, a] of [["yt-dlp", "--version"], ["ffmpeg", "-version"], ["ffprobe", "-version"]]) if (!works(c, [a])) throw new Error(`${c} is missing. Install it with your package manager, then start again.`);
    return;
  }
  const need = { ytdlp: !fs.existsSync(path.join(BIN, "yt-dlp.exe")), ffmpeg: !(works("ffmpeg", ["-version"]) && works("ffprobe", ["-version"])), js: !works("node", ["--version"]) && !works("deno", ["--version"]) };
  if (need.ytdlp || need.ffmpeg || need.js) console.log("\n  Getting what ClipHeist needs. This happens once.\n");
  if (need.ytdlp) await download(`${GH}/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe`, `${GH}/yt-dlp/yt-dlp/releases/latest/download/SHA2-256SUMS`, path.join(BIN, "yt-dlp.exe"), "yt-dlp, reads video sites");
  if (need.ffmpeg) {
    const base = `${GH}/yt-dlp/FFmpeg-Builds/releases/latest/download/`, name = "ffmpeg-master-latest-win64-gpl-shared.zip", zip = path.join(BIN, name), tmp = path.join(BIN, "unpack");
    await download(base + name, `${base}checksums.sha256`, zip, "FFmpeg, makes the clips");
    fs.rmSync(tmp, { recursive: true, force: true });
    unzip(zip, tmp);
    fs.rmSync(ff, { recursive: true, force: true });
    fs.cpSync(path.join(tmp, fs.readdirSync(tmp)[0], "bin"), ff, { recursive: true });
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    if (!works("ffmpeg", ["-version"])) throw new Error("FFmpeg didn't start. Your antivirus may have blocked it.");
  }
  if (need.js) {
    const u = `${GH}/denoland/deno/releases/latest/download/deno-x86_64-pc-windows-msvc.zip`, zip = path.join(BIN, "deno-x86_64-pc-windows-msvc.zip");
    await download(u, `${u}.sha256sum`, zip, "Deno, needed for YouTube");
    unzip(zip, BIN);
  }
  // YouTube changes often, so look for a newer yt-dlp once a day
  const stamp = path.join(BIN, "yt-dlp-checked.txt");
  if (!need.ytdlp && (!fs.existsSync(stamp) || Date.now() - fs.statSync(stamp).mtimeMs > 24 * 3600_000)) {
    console.log("  Checking for a newer yt-dlp...");
    spawnSync(path.join(BIN, "yt-dlp.exe"), ["-U"], { windowsHide: true, stdio: "ignore", timeout: 180_000 });
  }
  if (need.ytdlp || !fs.existsSync(stamp) || Date.now() - fs.statSync(stamp).mtimeMs > 24 * 3600_000) fs.writeFileSync(stamp, new Date().toISOString());
}
