// Everything lives in ./data as plain files: settings.json, projects/<id>/project.json
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { EventEmitter } from "node:events";
import { DATA, ROOT } from "./paths.mjs";

export { DATA, ROOT };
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
