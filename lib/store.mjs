// Everything lives in ./data as plain files: settings.json, projects/<id>/project.json
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DATA = process.env.CLIPPER_DATA ? path.resolve(process.env.CLIPPER_DATA) : path.join(ROOT, "data");
export const PROJECTS = path.join(DATA, "projects");
fs.mkdirSync(PROJECTS, { recursive: true });

export const bus = new EventEmitter();
bus.setMaxListeners(100);
let pending = null;
/** Tell open pages something changed (at most ~4 times a second). */
export function changed() {
  if (pending) return;
  pending = setTimeout(() => { pending = null; bus.emit("change"); }, 250);
}

export const newId = () => randomBytes(6).toString("hex");

function writeJson(file, value) {
  const tmp = `${file}.${newId()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 1), { mode: 0o600 });
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, file); return; }
    catch (e) {
      // Windows: antivirus or indexing can hold the file for a moment
      if (i >= 20) throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    }
  }
}
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };

const SETTINGS = path.join(DATA, "settings.json");
export const DEFAULT_PREFS = { count: 5, length: "medium", captions: true, captionStyle: "bold", hook: true, layout: "auto", romanize: true, credit: true };
export const settings = Object.assign({ geminiKey: "", anthropicKey: "", deepgramKey: "", youtubeClientId: "", youtubeClientSecret: "", metaAppId: "", metaAppSecret: "", accounts: [] }, readJson(SETTINGS) ?? {});
settings.prefs = { ...DEFAULT_PREFS, ...(settings.prefs ?? {}) };
export function saveSettings() { writeJson(SETTINGS, settings); changed(); }

/** First run: carry the API keys over from the earlier ClipHeist folder next door. */
export function importOldKeys(envFile = path.join(ROOT, "..", "clipheist", ".env")) {
  if (settings.importedKeys || !fs.existsSync(envFile)) return false;
  const env = {};
  for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  settings.anthropicKey ||= env.ANTHROPIC_API_KEY ?? "";
  settings.geminiKey ||= env.GEMINI_API_KEY ?? "";
  settings.deepgramKey ||= env.DEEPGRAM_API_KEY ?? "";
  settings.youtubeClientId ||= env.YOUTUBE_CLIENT_ID ?? "";
  settings.youtubeClientSecret ||= env.YOUTUBE_CLIENT_SECRET ?? "";
  settings.metaAppId ||= env.META_APP_ID ?? "";
  settings.metaAppSecret ||= env.META_APP_SECRET ?? "";
  settings.importedKeys = true;
  saveSettings();
  return true;
}

export const projects = new Map();
for (const id of fs.readdirSync(PROJECTS)) {
  const p = readJson(path.join(PROJECTS, id, "project.json"));
  if (p?.id === id) projects.set(id, p);
}
export const projectDir = (id) => path.join(PROJECTS, id);
export const projectFile = (id, name) => path.join(PROJECTS, id, name);
export function saveProject(p) {
  if (!projects.has(p.id)) return; // removed while a job was still finishing
  fs.mkdirSync(projectDir(p.id), { recursive: true });
  writeJson(projectFile(p.id, "project.json"), p);
  changed();
}
export function addProject(p) { projects.set(p.id, p); saveProject(p); return p; }
export function removeProject(id) {
  projects.delete(id);
  fs.rm(projectDir(id), { recursive: true, force: true, maxRetries: 8, retryDelay: 400 }, () => {});
  changed();
}
export function findClip(clipId) {
  for (const p of projects.values()) { const c = p.clips?.find((x) => x.id === clipId); if (c) return { p, c }; }
  return null;
}
export const readData = (id, name) => readJson(projectFile(id, name));
export const writeData = (id, name, v) => writeJson(projectFile(id, name), v);
