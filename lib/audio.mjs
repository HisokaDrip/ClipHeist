import { FFMPEG, run } from "./run.mjs";

const RATE = 8000;
/** Loudness in dB, one value per `step` seconds. */
export async function loudness(file, { step = 0.5, start = 0, duration, signal } = {}) {
  const size = Math.round(RATE * step);
  const out = [];
  let sum = 0, n = 0, odd = null;
  await run(FFMPEG, ["-v", "error", ...(start ? ["-ss", String(start)] : []), ...(duration ? ["-t", String(duration)] : []), "-i", file, "-vn", "-ac", "1", "-ar", String(RATE), "-f", "s16le", "-"], {
    signal,
    onData: (d) => {
      if (odd) { d = Buffer.concat([odd, d]); odd = null; }
      if (d.length % 2) { odd = Buffer.from(d.subarray(d.length - 1)); d = d.subarray(0, d.length - 1); }
      for (let i = 0; i < d.length; i += 2) {
        const v = d.readInt16LE(i) / 32768;
        sum += v * v;
        if (++n === size) { out.push(+(10 * Math.log10(sum / n + 1e-7)).toFixed(1)); sum = 0; n = 0; }
      }
    },
  });
  return out;
}

/** How far each moment stands above what's normal around it (dB over the 90 s median). */
export function excitement(db, step = 0.5) {
  const half = Math.round(45 / step), hop = Math.round(10 / step);
  const med = [];
  for (let c = 0; c < db.length + hop; c += hop) {
    const w = db.slice(Math.max(0, c - half), c + half).filter((v) => v > -55).sort((a, b) => a - b);
    med.push(w.length ? w[w.length >> 1] : -40);
  }
  return db.map((v, i) => Math.max(0, v - med[Math.round(i / hop)]));
}

/** Seconds by which `b` lags `a` (both dB envelopes at the same step); null when they don't match. */
export function findLag(a, b, step, maxSec) {
  const max = Math.round(maxSec / step);
  let best = null;
  for (let lag = -max; lag <= max; lag++) {
    let n = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
    for (let i = Math.max(0, lag); i < b.length && i - lag < a.length; i++) {
      const x = a[i - lag], y = b[i];
      n++; sa += x; sb += y; saa += x * x; sbb += y * y; sab += x * y;
    }
    if (n < 3 / step) continue;
    const den = Math.sqrt((saa - (sa * sa) / n) * (sbb - (sb * sb) / n));
    const r = den > 0 ? (sab - (sa * sb) / n) / den : 0;
    if (!best || r > best.r) best = { r, lag: lag * step };
  }
  return best && best.r > 0.7 ? best.lag : null;
}
