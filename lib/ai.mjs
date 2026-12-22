import fs from "node:fs";
import { settings } from "./store.mjs";

const MODELS = (process.env.CLAUDE_MODEL ? [process.env.CLAUDE_MODEL] : []).concat(["claude-sonnet-5-6", "claude-sonnet-5-5", "claude-sonnet-4-6"]);
const API = process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com";
const DG = process.env.DEEPGRAM_BASE_URL || "https://api.deepgram.com";
let modelAt = 0;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const hasClaude = () => !!settings.anthropicKey;
export const hasDeepgram = () => !!settings.deepgramKey;

/** Ask Claude for JSON that matches a schema. */
export async function askClaude({ system, content, schema, maxTokens = 16000, signal }) {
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
    if (res.status === 401) { console.error(`Claude 401: ${msg}`); throw Object.assign(new Error("Claude says your key isn't valid any more. Make a new one at platform.claude.com, then paste it in Settings."), { account: true }); };
    if (/credit balance/i.test(msg)) throw Object.assign(new Error("Your Claude account is out of credit."), { account: true });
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
  const r = await askClaude({
    maxTokens: 6000, signal,
    system: "You look at frames from a gaming video so it can be cropped to a vertical short. All positions are fractions of the full frame, 0 to 1, measured from the top-left.",
    schema: obj({ facecam: { type: "boolean" }, x: { type: "number" }, y: { type: "number" }, w: { type: "number" }, h: { type: "number" }, focusX: { type: "number" } }),
    content: [...frames.map((f) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: fs.readFileSync(f).toString("base64") } })),
      { type: "text", text: "Is a small webcam picture of a real person overlaid on the footage, in the same place in most of these frames? If so set facecam true and give its rectangle tightly (x, y, w, h), leaving out borders, chat and name bars. If the person fills most of the frame, or it's a game character, facecam is false and x, y, w, h are 0. focusX is the horizontal center of the main action or main person, across the frames (0.5 when unsure)." }],
  });
  const c = (v, a = 0, b = 1) => Math.min(b, Math.max(a, Number(v) || 0));
  const cam = r.facecam && r.w > 0.06 && r.h > 0.06 && r.w < 0.6 && r.h < 0.8 ? { x: c(r.x), y: c(r.y), w: c(r.w, 0, 1 - c(r.x)), h: c(r.h, 0, 1 - c(r.y)) } : null;
  return { cam, focusX: c(r.focusX || 0.5) };
}

/** Hindi (or other non-Latin) speech written the way people type it: "kya kar raha hai". */
export async function toLatin(words, signal) {
  const r = await askClaude({
    signal, system: "You write captions for Indian audiences. Convert each word to casual Latin-letter spelling, the way people type it in chat (Hinglish for Hindi). Do not translate. Keep words that are already in Latin letters, and punctuation, unchanged. Return exactly one output per input, in the same order.",
    schema: obj({ words: { type: "array", items: { type: "string" } } }),
    content: JSON.stringify(words),
  });
  return r.words.length === words.length ? r.words : null;
}

export const pickSchema = obj({ moments: { type: "array", items: obj({ start: { type: "number" }, end: { type: "number" }, score: { type: "integer" }, hook: { type: "string" }, title: { type: "string" }, description: { type: "string" }, hashtags: { type: "array", items: { type: "string" } }, why: { type: "string" } }) } });
