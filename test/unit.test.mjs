import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os"; import path from "node:path";
process.env.CLIPPER_DATA = path.join(os.tmpdir(), `clipper-unit-${process.pid}`);
const { parseTime, strip } = await import("../lib/pipeline.mjs");
const { cleanUrl, parseJson3, friendly } = await import("../lib/ytdlp.mjs");
const { snap, pickBest, fromSignals, toLines, LENGTHS } = await import("../lib/moments.mjs");
const { buildAss, groupWords, wrapHook, layoutFilter, pickLayout } = await import("../lib/render.mjs");
const { excitement, findLag } = await import("../lib/audio.mjs");
const { geminiBody, readLook } = await import("../lib/ai.mjs");
const W = (s, e, w = "hey") => ({ s, e, w });

test("times", () => { assert.equal(parseTime("1:20:05"), 4805); assert.equal(parseTime("90:00"), 5400); assert.equal(parseTime(""), null); assert.throws(() => parseTime("abc")); });
test("links", () => {
  assert.equal(cleanUrl(" https://www.youtube.com/watch?v=abc&list=PL1&index=3 "), "https://www.youtube.com/watch?v=abc");
  for (const bad of ["", "hello", "file:///etc/passwd", "http://localhost:80/x", "http://192.168.1.1/x", "http://127.0.0.1/", "javascript:alert(1)"]) assert.throws(() => cleanUrl(bad), undefined, bad);
});
test("errors read well", () => { assert.match(friendly("ERROR: [youtube] x: Private video. Sign in"), /private/); assert.match(friendly("stalled"), /stopped sending/); });
test("youtube captions get word times", () => {
  const w = parseJson3({ events: [{ tStartMs: 1000, dDurationMs: 3000, segs: [{ utf8: "hello" }, { utf8: " there", tOffsetMs: 500 }] }, { tStartMs: 1100, segs: [{ utf8: "\n" }] }, { tStartMs: 5000, dDurationMs: 900, segs: [{ utf8: "[Music]" }] }] });
  assert.deepEqual(w.map((x) => x.w), ["hello", "there"]); assert.equal(w[1].s, 1.5);
});
test("clips start and end on whole words", () => {
  const words = [W(10, 10.4), W(10.5, 11), W(38, 38.9), W(39.5, 40.4), W(45, 46)];
  const m = snap({ start: 10.2, end: 39.9 }, words, LENGTHS.medium, 0, 100);
  assert.equal(m.start, 9.8); assert.equal(m.end, 40.8);
  const cap = snap({ start: 0, end: 500 }, [], LENGTHS.short, 0, 600); assert.ok(cap.end - cap.start <= 30.5);
});
test("overlapping picks are dropped", () => { const r = pickBest([{ start: 0, end: 30, score: 90 }, { start: 5, end: 35, score: 80 }, { start: 60, end: 90, score: 70 }], 5); assert.deepEqual(r.map((x) => x.start), [0, 60]); });
test("signals find the loud part", () => {
  const db = Array.from({ length: 1200 }, (_, i) => (i > 600 && i < 660 ? -10 : -35)), ex = excitement(db);
  const [m] = fromSignals({ ex, step: 0.5, heatmap: null, words: [], title: "x", lo: 0, hi: 600, len: LENGTHS.medium, count: 1 });
  assert.ok(m.start < 330 && m.end > 300, JSON.stringify(m)); assert.equal(strip(ex, null, 600).length, 240);
});
test("lag between two soundtracks", () => {
  const a = Array.from({ length: 800 }, (_, i) => -30 + 12 * Math.sin(i * 0.31) + 9 * Math.sin(i * 0.077)), b = [...Array(20).fill(-60), ...a];
  assert.ok(Math.abs(findLag(a, b, 0.04, 4) - 0.8) < 0.05); assert.ok(Math.abs(findLag(a, a, 0.04, 4)) < 0.01);
});
test("lines split at pauses", () => assert.equal(toLines([W(0, 1), W(1.1, 2), W(5, 6)]).length, 2));
test("captions", () => {
  assert.equal(groupWords([W(0, 1), W(1, 2), W(2, 3), W(3, 4)]).length, 2);
  const ass = buildAss({ words: [W(0, 0.5, "{\\an8}hi,"), W(0.5, 1, "bro")], hook: "He really did that", duration: 5, style: "bold" });
  assert.ok(!/\{\\an8\}/i.test(ass)); assert.match(ass, /BRO/); assert.match(ass, /He really did that/);
  assert.ok(wrapHook("He stole a cop car in front of everyone").every((l) => l.length <= 24));
});
test("framing", () => {
  assert.equal(pickLayout("auto", { cam: { x: 0 } }), "split"); assert.equal(pickLayout("split", { cam: null }), "fill"); assert.equal(pickLayout("auto", null), "fill");
  assert.match(layoutFilter("split", { cam: { x: 0, y: 0.7, w: 0.2, h: 0.3 } }, 1920, 1080), /vstack/); assert.match(layoutFilter("fill", { focusX: 1 }, 1920, 1080), /crop=608:1080:1312:0/);
});
test("silent credits lose to speech", () => {
  const db = Array.from({ length: 1200 }, (_, i) => (i > 1000 ? -10 : -30)), words = Array.from({ length: 500 }, (_, i) => W(100 + i * 0.4, 100.3 + i * 0.4));
  const [m] = fromSignals({ ex: excitement(db), step: 0.5, heatmap: null, words, title: "x", lo: 0, hi: 600, len: LENGTHS.short, count: 1 });
  assert.ok(m.start >= 80 && m.end <= 320, JSON.stringify(m));
});
test("gemini request and facecam box", () => {
  const b = geminiBody({ system: "s", content: [{ type: "image", source: { media_type: "image/jpeg", data: "QQ" } }, { type: "text", text: "t" }], schema: { type: "object" } });
  assert.equal(b.contents[0].parts[0].inline_data.mime_type, "image/jpeg"); assert.equal(b.generationConfig.responseFormat.text.mimeType, "APPLICATION_JSON");
  const l = readLook({ facecam: true, xmin: 20, ymin: 660, xmax: 260, ymax: 980, focusX: 400 }); assert.ok(Math.abs(l.cam.w - 0.24) < 1e-9); assert.equal(l.focusX, 0.4);
  assert.equal(readLook({ facecam: true, xmin: 0, ymin: 0, xmax: 1000, ymax: 1000 }).cam, null);
});
test("published checksums are read", async () => {
  const { findHash } = await import("../lib/setup.mjs"); const h = "a".repeat(64), k = "b".repeat(64);
  assert.equal(findHash(`${h}  yt-dlp\n${k}  yt-dlp.exe\n`, "yt-dlp.exe"), k); assert.equal(findHash(`Algorithm : SHA256\nHash      : ${h.toUpperCase()}\n`, "deno.zip"), h); assert.equal(findHash("nope", "x"), "");
});
