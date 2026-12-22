// Connecting and posting to YouTube and Instagram, with the user's own Google and Meta app keys.
import fs from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { newId, saveProject, saveSettings, settings } from "./store.mjs";

const GOOGLE_AUTH = "https://accounts.google.com/o/oauth2/v2/auth";
const GTOKEN = process.env.GOOGLE_TOKEN_URL || "https://oauth2.googleapis.com/token";
const GAPI = process.env.GOOGLE_API_URL || "https://www.googleapis.com";
const V = "v25.0";
const FB = process.env.FB_GRAPH_URL || "https://graph.facebook.com";
const FBUP = process.env.FB_UPLOAD_URL || "https://rupload.facebook.com";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const states = new Map(); // one-time codes so only a sign-in started here is accepted

function begin(platform) {
  for (const [k, v] of states) if (Date.now() - v.at > 15 * 60_000) states.delete(k);
  const state = randomBytes(18).toString("base64url"), verifier = randomBytes(48).toString("base64url");
  states.set(state, { platform, verifier, at: Date.now() });
  return { state, verifier };
}
function finish(platform, state) {
  const s = states.get(state);
  states.delete(state);
  if (!s || s.platform !== platform || Date.now() - s.at > 15 * 60_000) throw new Error("That sign-in took too long or didn't start here. Try connecting again.");
  return s;
}
async function json(res, who) {
  const b = await res.json().catch(() => ({}));
  if (!res.ok || b.error) {
    const e = new Error(`${who}: ${b.error?.error_user_msg ?? b.error?.message ?? b.error_description ?? (typeof b.error === "string" ? b.error : `HTTP ${res.status}`)}`.slice(0, 300));
    e.code = b.error?.errors?.[0]?.reason ?? (typeof b.error === "string" ? b.error : b.error?.code); e.status = res.status;
    throw e;
  }
  return b;
}
function upsert(acc) {
  const i = settings.accounts.findIndex((a) => a.platform === acc.platform && a.externalId === acc.externalId);
  if (i >= 0) settings.accounts[i] = { ...settings.accounts[i], ...acc, id: settings.accounts[i].id, broken: false };
  else settings.accounts.push({ id: newId(), ...acc });
  saveSettings();
}
export function disconnect(id) { settings.accounts = settings.accounts.filter((a) => a.id !== id); saveSettings(); }

/* ---------- YouTube ---------- */
export function youtubeStart(redirect) {
  if (!settings.youtubeClientId || !settings.youtubeClientSecret) throw new Error("Add your Google keys in Settings first.");
  const { state, verifier } = begin("youtube");
  return `${GOOGLE_AUTH}?${new URLSearchParams({ client_id: settings.youtubeClientId, redirect_uri: redirect, response_type: "code", access_type: "offline", prompt: "consent select_account", state, scope: "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly", code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" })}`;
}
export async function youtubeFinish(q, redirect) {
  const { verifier } = finish("youtube", q.get("state"));
  if (q.get("error")) throw new Error(q.get("error") === "access_denied" ? "Google sign-in was canceled, or this Google account isn't on your app's test user list." : `Google: ${q.get("error")}`);
  const t = await json(await fetch(GTOKEN, { method: "POST", body: new URLSearchParams({ client_id: settings.youtubeClientId, client_secret: settings.youtubeClientSecret, code: q.get("code") ?? "", code_verifier: verifier, grant_type: "authorization_code", redirect_uri: redirect }) }), "Google");
  if (!/youtube\.upload/.test(t.scope ?? "youtube.upload")) throw new Error("Tick both YouTube boxes on Google's screen, so ClipHeist can upload. Connect again.");
  if (!t.refresh_token) throw new Error("Google didn't return a lasting sign-in. Try connecting again.");
  const ch = (await json(await fetch(`${GAPI}/youtube/v3/channels?part=snippet&mine=true`, { headers: { authorization: `Bearer ${t.access_token}` } }), "YouTube")).items?.[0];
  if (!ch) throw new Error("That Google account has no YouTube channel yet. Create one on YouTube, then connect again.");
  upsert({ platform: "youtube", externalId: ch.id, name: ch.snippet.title, avatar: ch.snippet.thumbnails?.default?.url ?? "", refreshToken: t.refresh_token });
  return ch.snippet.title;
}
async function youtubeToken(acc) {
  try { return (await json(await fetch(GTOKEN, { method: "POST", body: new URLSearchParams({ client_id: settings.youtubeClientId, client_secret: settings.youtubeClientSecret, refresh_token: acc.refreshToken, grant_type: "refresh_token" }) }), "Google")).access_token; }
  catch (e) {
    if (e.code !== "invalid_grant") throw e;
    acc.broken = true; saveSettings();
    throw new Error("Google signed this channel out. Connect it again in Settings, then post. (Google does this every 7 days while your Google app is in testing.)");
  }
}
async function youtubePost(acc, file, post, on) {
  const token = await youtubeToken(acc);
  const size = fs.statSync(file).size;
  const tags = post.hashtags.map((h) => h.replace(/^#/, "")).slice(0, 15);
  const description = [post.caption, post.hashtags.join(" ")].filter(Boolean).join("\n\n").replace(/[<>]/g, "").slice(0, 4900);
  const init = await fetch(`${GAPI}/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status`, {
    method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json", "x-upload-content-type": "video/mp4", "x-upload-content-length": String(size) },
    body: JSON.stringify({ snippet: { title: post.title.replace(/[<>]/g, "").slice(0, 100), description, tags, categoryId: "20" }, status: { privacyStatus: post.privacy, selfDeclaredMadeForKids: false } }),
  });
  if (!init.ok) {
    const e = await json(init, "YouTube").catch((x) => x);
    if (e.code === "quotaExceeded" || e.code === "rateLimitExceeded") throw new Error("You've used up today's YouTube uploads for your Google app. It resets at midnight Pacific time.");
    if (e.code === "uploadLimitExceeded") throw new Error("YouTube says this channel has posted too many videos today. Try tomorrow.");
    throw e;
  }
  const url = init.headers.get("location");
  if (!url) throw new Error("YouTube didn't start the upload. Try again.");
  const fd = await fs.promises.open(file, "r"), CHUNK = 4 * 1024 * 1024;
  try {
    let at = 0, tries = 0;
    for (;;) {
      const n = Math.min(CHUNK, size - at), buf = Buffer.alloc(n);
      await fd.read(buf, 0, n, at);
      let res;
      try { res = await fetch(url, { method: "PUT", headers: { "content-length": String(n), "content-range": `bytes ${at}-${at + n - 1}/${size}`, "content-type": "video/mp4" }, body: buf, redirect: "manual" }); }
      catch { res = null; }
      if (res && (res.status === 200 || res.status === 201)) { const v = await res.json(); return { url: `https://www.youtube.com/shorts/${v.id}`, note: v.status?.privacyStatus && v.status.privacyStatus !== post.privacy ? `YouTube set it to ${v.status.privacyStatus}.` : "" }; }
      if (res && res.status === 308) { const m = /(\d+)$/.exec(res.headers.get("range") ?? ""); at = m ? Number(m[1]) + 1 : 0; tries = 0; on(at / size); continue; }
      if (res && res.status < 500) await json(res, "YouTube");
      if (++tries > 5) throw new Error("The upload to YouTube kept dropping. Check your internet and try again.");
      await wait(1500 * 2 ** tries);
      // ask how much arrived before sending more
      const q = await fetch(url, { method: "PUT", headers: { "content-length": "0", "content-range": `bytes */${size}` }, redirect: "manual" }).catch(() => null);
      if (q?.status === 308) { const m = /(\d+)$/.exec(q.headers.get("range") ?? ""); at = m ? Number(m[1]) + 1 : 0; }
      else if (q?.ok) { const v = await q.json(); return { url: `https://www.youtube.com/shorts/${v.id}`, note: "" }; }
    }
  } finally { await fd.close(); }
}

/* ---------- Instagram (through Facebook Login) ---------- */
export function instagramStart(redirect) {
  if (!settings.metaAppId || !settings.metaAppSecret) throw new Error("Add your Meta keys in Settings first.");
  const { state } = begin("instagram");
  return `https://www.facebook.com/${V}/dialog/oauth?${new URLSearchParams({ client_id: settings.metaAppId, redirect_uri: redirect, state, response_type: "code", auth_type: "rerequest", scope: "instagram_basic,instagram_content_publish,pages_show_list,pages_read_engagement,business_management" })}`;
}
const graph = (p, params) => `${FB}/${V}/${p}?${new URLSearchParams(params)}`;
export async function instagramFinish(q, redirect) {
  finish("instagram", q.get("state"));
  if (q.get("error")) throw new Error(q.get("error_reason") === "user_denied" ? "Facebook sign-in was canceled." : `Facebook: ${q.get("error_description") ?? q.get("error")}`);
  const app = { client_id: settings.metaAppId, client_secret: settings.metaAppSecret };
  const short = await json(await fetch(graph("oauth/access_token", { ...app, redirect_uri: redirect, code: q.get("code") ?? "" })), "Facebook");
  const long = await json(await fetch(graph("oauth/access_token", { ...app, grant_type: "fb_exchange_token", fb_exchange_token: short.access_token })), "Facebook");
  const names = [];
  let next = graph("me/accounts", { fields: "name,access_token,instagram_business_account{id,username,profile_picture_url}", limit: "100", access_token: long.access_token });
  for (let i = 0; next && i < 10; i++) {
    const page = await json(await fetch(next), "Facebook");
    for (const pg of page.data ?? []) {
      const ig = pg.instagram_business_account;
      if (!ig) continue;
      upsert({ platform: "instagram", externalId: ig.id, name: `@${ig.username}`, avatar: ig.profile_picture_url ?? "", token: pg.access_token });
      names.push(`@${ig.username}`);
    }
    next = page.paging?.next;
  }
  if (!names.length) throw new Error("No Instagram account came through. It has to be a Business or Creator account linked to a Facebook Page, and you need to tick that Page on Facebook's screen.");
  return names.join(", ");
}
async function instagramPost(acc, file, post, on) {
  const caption = [post.title, post.caption, post.hashtags.join(" ")].filter(Boolean).join("\n\n").slice(0, 2200);
  const auth = { authorization: `Bearer ${acc.token}` };
  const call = async (...a) => {
    try { return await json(await fetch(...a), "Instagram"); }
    catch (e) { if (e.code === 190) { acc.broken = true; saveSettings(); throw new Error("Instagram signed this account out. Connect it again in Settings, then post."); } throw e; }
  };
  const box = await call(`${FB}/${V}/${acc.externalId}/media`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ media_type: "REELS", upload_type: "resumable", caption, share_to_feed: true }) });
  on(0.1);
  const up = await fetch(`${FBUP}/ig-api-upload/${V}/${box.id}`, { method: "POST", headers: { authorization: `OAuth ${acc.token}`, offset: "0", file_size: String(fs.statSync(file).size) }, body: await fs.openAsBlob(file) });
  const ub = await up.json().catch(() => ({}));
  if (!up.ok || ub.success === false) throw new Error(`Instagram refused the video: ${ub.debug_info?.message ?? ub.error?.message ?? `HTTP ${up.status}`}`.slice(0, 300));
  on(0.7);
  const pollMs = Number(process.env.IG_POLL_MS) || 4000;
  for (let i = 0; ; i++) {
    const s = await call(`${FB}/${V}/${box.id}?fields=status_code,status`, { headers: auth });
    if (s.status_code === "FINISHED") break;
    if (s.status_code === "ERROR" || s.status_code === "EXPIRED") throw new Error(`Instagram couldn't process the video. ${s.status ?? ""}`.trim().slice(0, 300));
    if (i > 90) throw new Error("Instagram is taking too long to process the video. Try again later.");
    await wait(pollMs);
  }
  on(0.9);
  const media = await call(`${FB}/${V}/${acc.externalId}/media_publish`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ creation_id: box.id }) });
  const link = await call(`${FB}/${V}/${media.id}?fields=permalink`, { headers: auth }).catch(() => ({}));
  return { url: link.permalink ?? `https://www.instagram.com/${acc.name.slice(1)}/reels/`, note: "" };
}

/** Post one clip to one account; progress is kept on the clip. */
export function postClip(p, c, file, b) {
  const acc = settings.accounts.find((a) => a.id === b.accountId);
  if (!acc) throw new Error("That account isn't connected any more.");
  if (c.status !== "ready") throw new Error("Wait until the clip is ready.");
  if (c.posts.some((x) => x.accountId === acc.id && x.status === "sending")) throw new Error("This clip is already being posted there.");
  const title = String(b.title ?? c.title).trim();
  if (!title) throw new Error("Give the clip a title.");
  const hashtags = (Array.isArray(b.hashtags) ? b.hashtags : c.hashtags).map((h) => `#${String(h).replace(/[^\p{L}\p{N}\p{M}_]/gu, "")}`).filter((h) => h.length > 1).slice(0, 15);
  const post = { id: newId(), accountId: acc.id, platform: acc.platform, name: acc.name, status: "sending", pct: 0, at: Date.now() };
  // send a private copy, so editing the clip meanwhile can't change what's being uploaded
  const copy = `${file}.${post.id}.post`;
  fs.copyFileSync(file, copy);
  c.posts.push(post); saveProject(p);
  let last = 0;
  const on = (f) => { post.pct = Math.round(f * 100); if (Date.now() - last > 700) { last = Date.now(); saveProject(p); } };
  const job = { title, caption: String(b.caption ?? c.description).trim(), hashtags, privacy: ["public", "unlisted", "private"].includes(b.privacy) ? b.privacy : "public" };
  (acc.platform === "youtube" ? youtubePost : instagramPost)(acc, copy, job, on)
    .then((r) => Object.assign(post, { status: "posted", pct: 100, ...r }))
    .catch((e) => { console.error(`post ${post.id}:`, e.message); Object.assign(post, { status: "failed", error: /fetch failed/.test(e.message) ? "Couldn't reach the site. Check your internet." : e.message }); })
    .finally(() => { fs.rm(copy, { force: true }, () => {}); saveProject(p); });
  return post;
}
