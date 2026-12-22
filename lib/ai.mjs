import fs from "node:fs";
import { settings } from "./store.mjs";

const MODELS = (process.env.CLAUDE_MODEL ? [process.env.CLAUDE_MODEL] : []).concat(["claude-sonnet-5-6", "claude-sonnet-5-5", "claude-sonnet-4-6"]);
const API = process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com";
const DG = process.env.DEEPGRAM_BASE_URL || "https://api.deepgram.com";
let modelAt = 0;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const hasClaude = () => !!settings.anthropicKey;
export const hasDeepgram = () => !!settings.deepgramKey;

const account = (m) => Object.assign(new Error(m), { account: true });
export const hasGemini = () => !!settings.geminiKey;
export const hasAI = () => hasGemini() || hasClaude();

/**
 * Ask for JSON that matches a schema. Gemini's free tier goes first when there's a key for it, then
 * Claude. `light` marks small jobs, which use a lighter free model so the best one is kept for
 * picking moments.
 */
export async function ask(args) {
  const tries = [hasGemini() && askGemini, hasClaude() && askClaude].filter(Boolean);
  let first;
  for (const t of tries) {
    try { return await t(args); }
    catch (e) { if (args.signal?.aborted) throw e; console.error(e.message); first ??= e; if (!e.account) first = e; }
  }
  throw first ?? account("Add a Gemini or Claude key in Settings.");
}

/* ---------- Gemini ---------- */
const GEMINI = process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com";
const BEST = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite"];
const LIGHT = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.6-flash", "gemini-3.8-flash"];
const PER_MINUTE = Number(process.env.GEMINI_RPM) || 5; // the free tier's limit on its best models
const used = new Map(), resting = new Map(); // model → recent request times, model → rest until
let newFormat = true, line = Promise.resolve();

/** One request at a time, and never more than the free tier allows in a minute. */
function turn(model) {
  const mine = line.then(async () => {
    const recent = (used.get(model) ?? []).filter((t) => Date.now() - t < 61_000);
    if (recent.length >= PER_MINUTE) await wait(61_000 - (Date.now() - recent[0]));
    used.set(model, [...recent, Date.now()].slice(-PER_MINUTE));
  });
  line = mine.catch(() => {});
  return mine;
}
export function geminiBody({ system, content, schema, maxTokens = 16000 }, modern = true) {
  const parts = (typeof content === "string" ? [{ type: "text", text: content }] : content).map((c) => (c.type === "image" ? { inline_data: { mime_type: c.source.media_type, data: c.source.data } } : { text: c.text }));
  return { system_instruction: { parts: [{ text: system }] }, contents: [{ role: "user", parts }], generationConfig: { maxOutputTokens: Math.max(32000, maxTokens), ...(modern ? { responseFormat: { text: { mimeType: "APPLICATION_JSON", schema } } } : { responseMimeType: "application/json", responseJsonSchema: schema }) } };
}
async function askGemini(args) {
  const { light, signal } = args;
  let last = null, limited = false;
  for (const model of light ? LIGHT : BEST) {
    if ((resting.get(model) ?? 0) > Date.now()) { limited = true; continue; }
    for (let attempt = 0; attempt < 4; attempt++) {
      let res, body;
      try {
        await turn(model);
        if (signal?.aborted) throw new Error("canceled");
        res = await fetch(`${GEMINI}/v1beta/models/${model}:generateContent`, { method: "POST", signal: AbortSignal.any([AbortSignal.timeout(300_000), ...(signal ? [signal] : [])]), headers: { "content-type": "application/json", "x-goog-api-key": settings.geminiKey }, body: JSON.stringify(geminiBody(args, newFormat)) });
        body = await res.json().catch(() => ({}));
      } catch {
        if (signal?.aborted) throw new Error("canceled");
        last = new Error("Couldn't reach Gemini. Check your internet.");
        await wait(2000 * 2 ** attempt); continue;
      }
      if (res.ok) {
        const c = body.candidates?.[0], text = (c?.content?.parts ?? []).filter((x) => !x.thought && x.text).map((x) => x.text).join("");
        if (!text || c.finishReason === "MAX_TOKENS") { last = new Error(body.promptFeedback?.blockReason || /SAFETY|PROHIBITED|BLOCK/.test(c?.finishReason ?? "") ? "Gemini declined to read this video." : "Gemini's answer was cut off."); break; }
        try { return JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, "")); } catch { last = new Error("Gemini's answer didn't make sense."); continue; }
      }
      const msg = body.error?.message ?? `HTTP ${res.status}`, info = JSON.stringify(body.error?.details ?? "");
      console.error(`${model} ${res.status}: ${msg.slice(0, 200)}`);
      if (/API key not valid|API_KEY_INVALID|API key expired|reported as leaked/i.test(msg + info) || res.status === 401 || res.status === 403) throw account("Gemini says your key isn't valid. Make a new one at aistudio.google.com, then paste it in Settings.");
      if (res.status === 400 && newFormat && /responseFormat|response_format|unknown name/i.test(msg)) { newFormat = false; continue; }
      if (res.status === 429) {
        limited = true;
        const s = Number(/"retryDelay":"([\d.]+)s"/.exec(info)?.[1] ?? /retry in ([\d.]+)s/i.exec(msg)?.[1] ?? NaN);
        if (!/PerDay/i.test(info) && attempt === 0 && s <= 65) { await wait(s * 1000 + 500); continue; }
        resting.set(model, Date.now() + (/PerDay/i.test(info) ? 60 : 10) * 60_000);
        break;
      }
      last = new Error(`Gemini: ${msg}`.slice(0, 300));
      if (res.status >= 500) { await wait(3000 * 2 ** attempt); continue; }
      break; // this model can't do it; try the next
    }
  }
  if (limited && !last) throw account("You've used up Gemini's free limit for now. The daily limit resets at midnight Pacific time (about 1:30 pm in India).");
  throw last ?? account("Gemini isn't available right now.");
}

/** Checks a key the moment it's saved. Costs nothing. Returns what's wrong, or null. */
export async function checkKey(name, value) {
  const t = { geminiKey: [`${GEMINI}/v1beta/models?pageSize=1`, { "x-goog-api-key": value }, "Gemini", "aistudio.google.com"], anthropicKey: [`${API}/v1/models?limit=1`, { "x-api-key": value, "anthropic-version": "2023-06-01" }, "Claude", "platform.claude.com"] }[name];
  if (!t) return null;
  try {
    const r = await fetch(t[0], { headers: t[1], signal: AbortSignal.timeout(15_000) });
    return [400, 401, 403].includes(r.status) ? `${t[2]} says that key isn't valid. Copy the whole key again from ${t[3]}.` : null;
  } catch { return null; } // offline: save it anyway
}

/* ---------- Claude ---------- */
async function askClaude({ system, content, schema, maxTokens = 16000, signal }) {
  for (let attempt = 0; ; attempt++) {
    let res, body;
    try {
      res = await fetch(`${API}/v1/messages`, {
        method: "POST", signal: AbortSignal.any([AbortSignal.timeout(300_000), ...(signal ? [signal] : [])]),
        headers: { "content-type": "application/json", "x-api-key": settings.anthropicKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model: MODELS[modelAt], max_tokens: maxTokens, system, messages: [{ role: "user", content }], output_config: { format: { type: "json_schema", schema } } }),
      });
      body = await res.json().catch(() => ({}));
    } catch (e) {
      if (signal?.aborted) throw new Error("canceled");
      if (attempt < 3) { await wait(2000 * 2 ** attempt); continue; }
      throw new Error("Couldn't reach Claude. Check your internet.");
    }
    if (res.ok) {
      if (body.stop_reason === "refusal") throw new Error("Claude declined to read this video.");
      if (body.stop_reason === "max_tokens") throw new Error("Claude's answer was cut off.");
      const text = body.content?.filter((b) => b.type === "text").map((b) => b.text).join("") ?? "";
      return JSON.parse(text);
    }
    const msg = body?.error?.message ?? `HTTP ${res.status}`;
    if ((res.status === 404 || (res.status === 400 && /model/i.test(msg))) && modelAt < MODELS.length - 1) { modelAt++; attempt--; continue; }
    if (res.status === 401) { console.error(`Claude 401: ${msg}`); throw account("Claude says your key isn't valid any more. Make a new one at platform.claude.com, or use a free Gemini key, in Settings."); };
    if (/credit balance/i.test(msg)) throw account("Your Claude account is out of credit.");
    if ((res.status === 429 || res.status >= 500) && attempt < 4) { await wait(Math.min(30_000, Number(res.headers.get("retry-after")) * 1000 || 2500 * 2 ** attempt)); continue; }
    throw new Error(`Claude: ${msg}`.slice(0, 300));
  }
}

/** Word-timed transcript from Deepgram. Handles English, Hindi and mixed speech. */
export async function transcribe(file, { gta, signal }) {
  const q = new URLSearchParams({ model: "nova-3", language: "multi", smart_format: "true", punctuate: "true" });
  if (gta) for (const t of ["GTA 6", "Vice City", "Leonida", "Lucia", "Rockstar"]) q.append("keyterm", t);
  for (let attempt = 0; ; attempt++) {
    let res, body;
    try {
      res = await fetch(`${DG}/v1/listen?${q}`, { method: "POST", signal: AbortSignal.any([AbortSignal.timeout(30 * 60_000), ...(signal ? [signal] : [])]), headers: { authorization: `Token ${settings.deepgramKey}`, "content-type": "audio/ogg" }, body: await fs.openAsBlob(file) });
      body = await res.json().catch(() => ({}));
    } catch (e) {
      if (signal?.aborted) throw new Error("canceled");
      if (attempt < 2) { await wait(3000); continue; }
      throw new Error("Couldn't reach Deepgram. Check your internet.");
    }
    if (res.ok) {
      const words = body.results?.channels?.[0]?.alternatives?.[0]?.words ?? [];
      return words.map((w) => ({ w: w.punctuated_word ?? w.word, s: +w.start.toFixed(2), e: +w.end.toFixed(2) }));
    }
    if (res.status === 401 || res.status === 403) throw new Error("Your Deepgram key isn't working. Check it in Settings.");
    if (res.status === 402) throw new Error("Your Deepgram account is out of credit.");
    if ((res.status === 429 || res.status >= 500) && attempt < 3) { await wait(3000 * 2 ** attempt); continue; }
    throw new Error(`Deepgram: ${body.err_msg ?? body.message ?? `HTTP ${res.status}`}`.slice(0, 300));
  }
}

const obj = (properties) => ({ type: "object", properties, required: Object.keys(properties), additionalProperties: false });

/** Where the facecam is, and what the picture is about, from a few frames of the clip. */
export async function lookAt(frames, signal) {
  const r = await ask({
    maxTokens: 6000, signal, light: true,
    system: "You look at frames from a gaming video so it can be cropped to a vertical short. Every position is a whole number from 0 to 1000: x from the left edge to the right edge, y from the top edge to the bottom edge.",
    schema: obj({ facecam: { type: "boolean" }, ymin: { type: "integer" }, xmin: { type: "integer" }, ymax: { type: "integer" }, xmax: { type: "integer" }, focusX: { type: "integer" } }),
    content: [...frames.map((f) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: fs.readFileSync(f).toString("base64") } })),
      { type: "text", text: "Is a small webcam picture of a real person overlaid on the footage, in the same place in most of these frames? If so set facecam true and give its rectangle tightly as ymin, xmin, ymax, xmax, leaving out borders, chat and name bars. If the person fills most of the frame, or it's a game character, facecam is false and the rectangle is all 0. focusX is the horizontal center of the main action or main person, across the frames (500 when unsure)." }],
  });
  return readLook(r);
}
export function readLook(r) {
  const c = (v) => Math.min(1, Math.max(0, (Number(v) || 0) / 1000));
  const x = c(r.xmin), y = c(r.ymin), w = c(r.xmax) - x, h = c(r.ymax) - y;
  return { cam: r.facecam && w > 0.06 && h > 0.06 && w < 0.6 && h < 0.8 ? { x, y, w, h } : null, focusX: c(r.focusX || 500) };
}

/** Hindi (or other non-Latin) speech written the way people type it: "kya kar raha hai". */
export async function toLatin(words, signal) {
  const r = await ask({
    signal, light: true, system: "You write captions for Indian audiences. Convert each word to casual Latin-letter spelling, the way people type it in chat (Hinglish for Hindi). Do not translate. Keep words that are already in Latin letters, and punctuation, unchanged. Return exactly one output per input, in the same order.",
    schema: obj({ words: { type: "array", items: { type: "string" } } }),
    content: JSON.stringify(words),
  });
  return r.words.length === words.length ? r.words : null;
}

export const pickSchema = obj({ moments: { type: "array", items: obj({ start: { type: "number" }, end: { type: "number" }, score: { type: "integer" }, hook: { type: "string" }, title: { type: "string" }, description: { type: "string" }, hashtags: { type: "array", items: { type: "string" } }, why: { type: "string" } }) } });
