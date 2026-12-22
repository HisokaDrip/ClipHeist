// Where things live. The .exe carries the page and fonts inside itself and unpacks them into the
// data folder; from source they're used where they are.
import fs from "node:fs";
import path from "node:path";
import sea from "node:sea";
import { fileURLToPath } from "node:url";

export const isExe = sea.isSea();
const here = isExe ? path.dirname(process.execPath) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function dataDir() {
  if (process.env.CLIPPER_DATA) return path.resolve(process.env.CLIPPER_DATA);
  const beside = path.join(here, "data"); // a data folder next to the .exe wins, so it can live on a USB stick
  if (!isExe || fs.existsSync(path.join(beside, "settings.json"))) return beside;
  return path.join(process.env.LOCALAPPDATA || here, "ClipHeist");
}
export const DATA = dataDir();
export const BIN = path.join(DATA, "bin");
fs.mkdirSync(DATA, { recursive: true });

function unpack() {
  const list = JSON.parse(sea.getAsset("files.json", "utf8")), to = path.join(DATA, "app");
  for (const f of list) {
    const out = path.join(to, f), body = Buffer.from(sea.getRawAsset(f));
    try { if (fs.readFileSync(out).equals(body)) continue; } catch {}
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, body);
  }
  return to;
}
export const ROOT = isExe ? unpack() : here;
