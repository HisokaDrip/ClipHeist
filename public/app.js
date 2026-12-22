const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const clock = (t) => { t = Math.max(0, Math.round(t)); const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = String(t % 60).padStart(2, "0"); return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`; };
const fine = (t) => { const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60, s = (t % 60).toFixed(1).padStart(4, "0"); return h ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`; };
const secs = (v) => { const s = String(v).trim(); return /^\d+(:\d{1,2}){0,2}(\.\d+)?$/.test(s) ? s.split(":").reduce((t, x) => t * 60 + Number(x), 0) : NaN; };
const YT = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#e5e9e8"/><path d="M9.6 8.2v7.6l6.4-3.8z" fill="#c4281c"/></svg>`;
const IG = `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="#e5e9e8"/><rect x="6.6" y="6.6" width="10.8" height="10.8" rx="3.2" fill="none" stroke="#a3307a" stroke-width="1.7"/><circle cx="12" cy="12" r="2.6" fill="none" stroke="#a3307a" stroke-width="1.7"/></svg>`;
const icon = (a) => (a.avatar ? `<img src="${esc(a.avatar)}" alt="" referrerpolicy="no-referrer">` : a.platform === "youtube" ? YT : IG);
const siteName = { youtube: "YouTube", instagram: "Instagram" };

let S = null, first = true;
async function api(method, path, body) {
  let r;
  try { r = await fetch(`/api/${path}`, { method, headers: body ? { "content-type": "application/json" } : {}, body: body && JSON.stringify(body) }); }
  catch { throw new Error("ClipHeist isn't running. Open it again with Start Clipper."); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? "Something went wrong.");
  return j;
}
let toastT;
function toast(m) { const t = $("#toast"); t.textContent = m; t.className = "show"; clearTimeout(toastT); toastT = setTimeout(() => (t.className = ""), 4200); }
const attempt = (fn) => fn().catch((e) => toast(e.message));
function ask(title, text, yes) {
  const d = $("#ask");
  d.innerHTML = `<h2>${esc(title)}</h2><p>${esc(text)}</p><form method="dialog" class="foot"><button class="btn quiet" value="">Keep it</button><button class="btn danger" value="yes">${esc(yes)}</button></form>`;
  d.returnValue = ""; d.showModal();
  return new Promise((r) => d.addEventListener("close", () => r(d.returnValue === "yes"), { once: true }));
}

/* ---- live updates ---- */
let loading = false, again = false;
async function refresh() {
  if (loading) { again = true; return; }
  loading = true;
  try { S = await api("GET", "state"); draw(); } catch (e) { if (first) toast(e.message); }
  loading = false;
  if (again) { again = false; refresh(); }
}
const live = new EventSource("/api/events");
live.onmessage = refresh; live.onopen = refresh;

function draw() {
  if (first) { $("#count").value = String(S.prefs.count); if (!$("#count").value) $("#count").value = "5"; $("#length").value = S.prefs.length; first = false; }
  const acc = S.accounts.map((a) => `<button class="chip ${a.broken ? "bad" : ""}" data-do="settings" title="${a.broken ? "Signed out. Connect again in Settings" : siteName[a.platform]}">${icon(a)}<span>${esc(a.name)}</span></button>`);
  if (!S.accounts.some((a) => a.platform === "youtube")) acc.push(`<button class="chip" data-do="settings" data-to="youtube">${YT}<span>Connect YouTube</span></button>`);
  if (!S.accounts.some((a) => a.platform === "instagram")) acc.push(`<button class="chip" data-do="settings" data-to="instagram">${IG}<span>Connect Instagram</span></button>`);
  put($("#accounts"), acc.join(""));

  const root = $("#projects");
  if (!S.projects.length) { root.innerHTML = `<p class="empty">ClipHeist listens to the whole video, picks the moments people will watch to the end, and hands you vertical clips with captions. Your clips show up here.</p>`; return; }
  root.querySelector(".empty")?.remove();
  const keep = new Set(S.projects.map((p) => p.id));
  for (const el of [...root.children]) if (!keep.has(el.dataset.id)) el.remove();
  S.projects.forEach((p, i) => {
    let el = root.querySelector(`[data-id="${p.id}"]`);
    if (!el) { el = document.createElement("section"); el.className = "project"; el.dataset.id = p.id; el.innerHTML = `<div class="a"></div><div class="grid"></div>`; }
    if (root.children[i] !== el) root.insertBefore(el, root.children[i] ?? null);
    put($(".a", el), head(p));
    const grid = $(".grid", el);
    grid.hidden = !p.clips.length;
    const ids = new Set(p.clips.map((c) => c.id));
    for (const c of [...grid.children]) if (!ids.has(c.dataset.clip)) c.remove();
    p.clips.forEach((c, k) => {
      let card = grid.querySelector(`[data-clip="${c.id}"]`);
      if (!card) { card = document.createElement("article"); card.className = "card"; card.dataset.clip = c.id; }
      if (grid.children[k] !== card) grid.insertBefore(card, grid.children[k] ?? null);
      put(card, cardHtml(c));
    });
  });
  if ($("#clip").open) syncClip();
  if ($("#settings").open) put($("#acc-list"), accList());
}
const seen = new WeakMap();
function put(el, html) { if (el && seen.get(el) !== html) { seen.set(el, html); el.innerHTML = html; } }

function head(p) {
  const ready = p.clips.filter((c) => c.status === "ready").length;
  const left = p.clips.filter((c) => ["waiting", "making"].includes(c.status)).length;
  const sub = [p.channel, p.duration ? clock(p.duration) : "", p.status === "done" ? (left ? `${ready} of ${p.clips.length} clips ready` : `${p.clips.length} ${p.clips.length === 1 ? "clip" : "clips"}`) : ""].filter(Boolean).join(", ");
  return `<div class="p-head"><div><h2>${p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noreferrer" style="text-decoration:none">${esc(p.title || p.url)}</a>` : esc(p.title)}</h2><p>${esc(sub)}</p></div>
    <div class="acts">${p.status === "done" ? `<button class="btn quiet small" data-do="add" data-p="${p.id}">Add a clip</button><button class="btn quiet small" data-do="repick" data-p="${p.id}">Pick again</button>` : ""}<button class="btn quiet small" data-do="remove" data-p="${p.id}">${p.status === "working" ? "Cancel" : "Remove"}</button></div></div>
    ${p.strip && p.status !== "failed" ? strip(p) : ""}
    ${p.notice && p.status === "done" ? `<p class="warn">${esc(p.notice)}</p>` : ""}
    ${p.status === "working" ? `<div class="work" role="status"><div><span>${esc(p.step)}</span><span>${p.pct}%</span></div><div class="bar"><i style="width:${p.pct}%"></i></div></div>` : ""}
    ${p.status === "failed" ? `<div class="work"><p class="error" style="margin-bottom:12px">${esc(p.error)}</p><button class="btn" data-do="retry" data-p="${p.id}">Try again</button></div>` : ""}`;
}
function strip(p) {
  const n = p.strip.length, at = (t) => (t / p.duration) * 100;
  const bars = p.strip.map((v, i) => { const t = ((i + .5) / n) * p.duration, h = 4 + v * 40; return `<rect x="${i * 5}" y="${(44 - h).toFixed(1)}" width="3.4" height="${h.toFixed(1)}" rx="1.4"${p.clips.some((c) => t >= c.start - p.duration / n / 2 && t <= c.end + p.duration / n / 2) ? ' class="on"' : ""}/>`; }).join("");
  return `<div class="strip"><svg viewBox="0 0 ${n * 5} 44" preserveAspectRatio="none" role="img" aria-label="How lively each part of the video is, with your clips highlighted">${bars}</svg>${p.clips.map((c) => `<button class="hit" data-do="open" data-c="${c.id}" style="left:${at(c.start)}%;width:${at(c.end - c.start)}%" aria-label="${esc(`${c.title}, at ${clock(c.start)}`)}" title="${esc(`${clock(c.start)}  ${c.title}`)}"></button>`).join("")}<div class="ends"><span>0:00</span><span>${clock(p.duration)}</span></div></div>`;
}
function cardHtml(c) {
  const has = c.version > 0, ready = c.status === "ready";
  const over = ready ? `<span class="len">${clock(c.duration ?? c.end - c.start)}</span>`
    : c.status === "failed" ? `<span class="wait"><b>Didn't work</b><span class="error">${esc(c.error)}</span></span>`
    : `<span class="wait"><b>${esc(c.step || "In line")}</b>${c.step === "Making the clip" ? `<span class="bar" style="width:100%"><i style="width:${c.pct}%"></i></span>` : ""}</span>`;
  return `<button class="shot" data-do="open" data-c="${c.id}" aria-label="Open ${esc(c.title)}">${has ? `<img src="/media/clips/${c.id}/jpg?v=${c.version}" alt="">` : ""}${over}</button>
    <h3>${esc(c.title)}</h3><p>${c.score ? `Score ${c.score}. ` : ""}${esc(c.why)}</p>${posts(c)}
    ${ready ? `<div class="row"><button class="btn small" data-do="open" data-tab="post" data-c="${c.id}">Post</button><a class="btn small" href="/media/clips/${c.id}/mp4?download&v=${c.version}" download>Download</a></div>` : c.status === "failed" ? `<div class="row"><button class="btn small" data-do="again" data-c="${c.id}">Try again</button></div>` : ""}`;
}
function posts(c) {
  if (!c.posts?.length) return "";
  return `<div class="posts">${c.posts.slice(-4).map((x) => x.status === "posted" ? `<span><a href="${esc(x.url)}" target="_blank" rel="noreferrer">On ${siteName[x.platform]}, ${esc(x.name)}</a>${x.note ? ` ${esc(x.note)}` : ""}</span>` : x.status === "failed" ? `<span class="error">${esc(x.name)}: ${esc(x.error)}</span>` : `<span>Posting to ${esc(x.name)}, ${x.pct}%</span>`).join("")}</div>`;
}
const clipOf = (id) => { for (const p of S.projects) { const c = p.clips.find((x) => x.id === id); if (c) return { p, c }; } return null; };

/* ---- new video ---- */
const form = $("#new"), err = (m) => ($("#new-error").textContent = m);
const options = () => ({ count: $("#count").value, length: $("#length").value, from: $("#from").value, to: $("#to").value, allowed: $("#allowed").checked });
form.addEventListener("submit", async (e) => {
  e.preventDefault(); err("");
  const url = $("#url").value.trim();
  if (!url) { err("Paste a link first."); return $("#url").focus(); }
  if (!$("#allowed").checked) { err("Tick the box to confirm you're allowed to clip this video."); return $("#allowed").focus(); }
  $("#go").disabled = true;
  try { await api("POST", "projects", { url, ...options() }); $("#url").value = $("#from").value = $("#to").value = ""; $("#allowed").checked = false; await refresh(); $(".project")?.scrollIntoView({ behavior: "smooth", block: "start" }); }
  catch (x) { err(x.message); }
  $("#go").disabled = false;
});
function upload(file) {
  err("");
  if (!file) return;
  if (!$("#allowed").checked) { err("Tick the box to confirm you're allowed to clip this video, then add the file again."); return; }
  const o = options(), x = new XMLHttpRequest(), bar = $("#upbar");
  x.open("POST", `/api/upload?${new URLSearchParams({ name: file.name, count: o.count, length: o.length, allowed: "true" })}`);
  x.upload.onprogress = (e) => ($("i", bar).style.width = `${(e.loaded / e.total) * 100}%`);
  x.onloadend = () => { bar.hidden = true; $("#file").value = ""; if (x.status === 200) { $("#allowed").checked = false; refresh(); } else { let m = "The file couldn't be read."; try { m = JSON.parse(x.responseText).error; } catch {} err(m); } };
  bar.hidden = false; x.send(file);
}
$("#choose").onclick = () => $("#file").click();
$("#file").onchange = (e) => upload(e.target.files[0]);
let depth = 0;
const hasFile = (e) => [...(e.dataTransfer?.types ?? [])].includes("Files");
addEventListener("dragenter", (e) => { if (hasFile(e)) { depth++; $("#drop").hidden = false; } });
addEventListener("dragleave", (e) => { if (hasFile(e) && --depth <= 0) { depth = 0; $("#drop").hidden = true; } });
addEventListener("dragover", (e) => { if (hasFile(e)) e.preventDefault(); });
addEventListener("drop", (e) => { if (!hasFile(e)) return; e.preventDefault(); depth = 0; $("#drop").hidden = true; upload(e.dataTransfer.files[0]); });

/* ---- clip window ---- */
const D = $("#clip");
let cur = null;
function openClip(id, tab = "post") {
  const h = clipOf(id);
  if (!h) return;
  cur = { id, tab, version: -1, posts: null };
  D.innerHTML = `<video controls playsinline loop></video><div class="side"><div class="side-top" role="tablist"><button class="tab" role="tab" data-tab="post">Post</button><button class="tab" role="tab" data-tab="edit">Edit</button><button class="x" data-do="close" aria-label="Close">×</button></div><div class="body"></div></div>`;
  showTab(tab); syncClip(); D.showModal();
}
function showTab(tab) {
  cur.tab = tab;
  D.querySelectorAll(".tab").forEach((b) => b.setAttribute("aria-selected", b.dataset.tab === tab));
  const { p, c } = clipOf(cur.id), body = $(".body", D);
  if (tab === "post") {
    const usable = S.accounts.filter((a) => !a.broken);
    body.innerHTML = `
      <label class="field"><span>Title</span><input name="title" maxlength="100" value="${esc(c.title)}"></label>
      <label class="field"><span>Description</span><textarea name="description" rows="3">${esc(c.description)}</textarea></label>
      <label class="field"><span>Hashtags</span><input name="hashtags" value="${esc(c.hashtags.join(" "))}"></label>
      ${usable.length ? `<div class="who" role="group" aria-label="Post to">${usable.map((a) => `<label><input type="checkbox" name="acc" value="${a.id}" ${c.posts.some((x) => x.accountId === a.id && x.status === "posted") ? "" : "checked"}>${icon(a)}<span>${esc(a.name)}</span></label>`).join("")}</div>
      ${usable.some((a) => a.platform === "youtube") ? `<label class="field"><span>Who can see it on YouTube</span><select name="privacy"><option value="public">Everyone</option><option value="unlisted">Anyone with the link</option><option value="private">Only you</option></select></label>` : ""}`
      : `<p class="hint">Connect YouTube or Instagram to post from here. Until then, download the clip and upload it yourself.</p>`}
      <div class="state"></div><p class="error" role="alert"></p>
      <div class="foot">${usable.length ? `<button class="btn primary" data-do="post">Post</button>` : `<button class="btn primary" data-do="settings" data-to="youtube">Connect an account</button>`}<a class="btn" data-dl download>Download</a></div>`;
  } else {
    const opt = (list, v) => list.map(([k, t]) => `<option value="${k}" ${k === v ? "selected" : ""}>${t}</option>`).join("");
    const nudge = (n, t) => `<div class="field"><span>${n === "start" ? "Starts at" : "Ends at"}</span><div class="nudge"><button class="btn" type="button" data-nudge="${n}" data-by="-0.5" aria-label="${n} half a second earlier">−</button><input name="${n}" value="${fine(t)}" aria-label="${n === "start" ? "Starts at" : "Ends at"}"><button class="btn" type="button" data-nudge="${n}" data-by="0.5" aria-label="${n} half a second later">+</button></div></div>`;
    body.innerHTML = `
      <div class="two">${nudge("start", c.start)}${nudge("end", c.end)}</div>
      <p class="hint" style="margin:-6px 0 16px">Times are from the full video.${p.url ? ` <a href="${esc(watchAt(p.url, c.start))}" target="_blank" rel="noreferrer">Watch this part</a>` : ""}</p>
      <label class="field"><span>Text at the start</span><input name="hook" maxlength="80" value="${esc(c.hook)}" placeholder="No text"></label>
      <label class="field"><span>Framing</span><select name="layout">${opt([["auto", "Pick for me"], ["split", "Facecam on top, game below"], ["fill", "Fill the screen"], ["fit", "Whole picture, blurred edges"]], c.layout)}</select>${c.layout === "split" && !c.facecam ? "<small>No facecam found in this clip, so it fills the screen instead.</small>" : ""}</label>
      <label class="field"><span>Captions</span><select name="caps">${opt([["bold", "Bold"], ["tall", "Tall"], ["comic", "Comic"], ["off", "Off"]], c.captions ? c.captionStyle : "off")}</select></label>
      <div class="state"></div><p class="error" role="alert"></p>
      <div class="foot"><button class="btn primary" data-do="save">Remake the clip</button><button class="btn danger" data-do="drop">Delete clip</button></div>`;
  }
  cur.version = -1; syncClip();
}
function watchAt(url, t) { try { const u = new URL(url); if (/youtu/.test(u.hostname)) u.searchParams.set("t", `${Math.floor(t)}s`); else if (/twitch/.test(u.hostname)) u.searchParams.set("t", `${Math.floor(t / 3600)}h${Math.floor(t / 60) % 60}m${Math.floor(t % 60)}s`); return u.href; } catch { return url; } }
function syncClip() {
  const h = cur && clipOf(cur.id);
  if (!h) { if (D.open) D.close(); return; }
  const { c } = h, v = $("video", D);
  if (c.version !== cur.version) {
    if (cur.shown !== c.version && c.version > 0) { v.poster = `/media/clips/${c.id}/jpg?v=${c.version}`; v.src = `/media/clips/${c.id}/mp4?v=${c.version}`; cur.shown = c.version; }
    cur.version = c.version;
    const a = $("[data-dl]", D);
    if (a) a.href = `/media/clips/${c.id}/mp4?download&v=${c.version}`;
  }
  const busy = c.status !== "ready";
  put($(".state", D), (c.status === "failed" ? `<p class="error">${esc(c.error)}</p>` : busy ? `<p class="hint">${esc(c.step || "In line")}${c.step === "Making the clip" ? `, ${c.pct}%` : ""}</p>` : "") + (cur.tab === "post" ? posts(c) : ""));
  const b = $("[data-do=post]", D); if (b && !cur.sending) b.disabled = busy;
}
D.addEventListener("close", () => { $("video", D)?.pause(); D.innerHTML = ""; cur = null; });

/* ---- settings ---- */
function accList() {
  return S.accounts.length ? S.accounts.map((a) => `<div class="acc">${icon(a)}<div><div>${esc(a.name)}</div><small class="${a.broken ? "error" : "hint"}">${a.broken ? "Signed out. Connect it again below." : siteName[a.platform]}</small></div><button class="btn small" data-do="disconnect" data-a="${a.id}">Disconnect</button></div>`).join("") : `<p class="hint">Nothing connected yet.</p>`;
}
const key = (k, label) => `<label class="field"><span>${label}</span><input type="password" name="${k}" autocomplete="off" placeholder="${S.keys[k] ? "Saved. Type a new one to replace it" : "Paste it here"}"></label>`;
function openSettings(to) {
  const s = $("#settings"), P = S.prefs, sel = (v, list) => list.map(([k, t]) => `<option value="${k}" ${String(v) === k ? "selected" : ""}>${t}</option>`).join("");
  const setup = (site, ready, steps, keys) => `<section id="set-${site}"><h3>${siteName[site]}</h3>${ready ? `<p class="hint">Your keys are saved. Connect as many ${site === "youtube" ? "channels" : "accounts"} as you like.</p><div class="foot" style="margin-top:12px"><a class="btn primary" href="/oauth/${site}/start">Connect ${site === "youtube" ? "a channel" : "Instagram"}</a></div>` : `<p class="hint">One-time setup, about ${site === "youtube" ? "5" : "10"} minutes. After that, connecting is one click.</p>`}<details ${ready ? "" : "open"}><summary>${ready ? "Setup steps and keys" : "How to set it up"}</summary><ol>${steps}</ol>${keys}</details></section>`;
  s.innerHTML = `<form class="in"><div class="side-top" style="margin:0"><h2>Settings</h2><button type="button" class="x" data-do="close" aria-label="Close">×</button></div>
    <section><h3>Connected accounts</h3><div id="acc-list">${accList()}</div></section>
    ${setup("youtube", S.keys.youtubeClientId && S.keys.youtubeClientSecret, `
      <li>Open <a href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">Google Cloud</a> and create a project.</li>
      <li>Open <a href="https://console.cloud.google.com/apis/library/youtube.googleapis.com" target="_blank" rel="noreferrer">YouTube Data API v3</a> and press <b>Enable</b>.</li>
      <li>Open <a href="https://console.cloud.google.com/auth/overview" target="_blank" rel="noreferrer">Google Auth Platform</a>, press <b>Get started</b>, and choose <b>External</b>.</li>
      <li>Under <b>Audience</b>, add the Gmail of every channel you'll post to as a <b>test user</b>.</li>
      <li>Under <b>Clients</b>, create a client of type <b>Desktop app</b>. Copy its ID and secret here.</li>
      <li>When you connect, Google says it hasn't verified the app. It's your own app, so press <b>Continue</b>. While it's in testing, Google asks you to connect again every 7 days.</li>`, key("youtubeClientId", "Client ID") + key("youtubeClientSecret", "Client secret"))}
    ${setup("instagram", S.keys.metaAppId && S.keys.metaAppSecret, `
      <li>In the Instagram app, switch to a free <b>Creator</b> or <b>Business</b> account and link it to a Facebook Page.</li>
      <li>Open <a href="https://developers.facebook.com/apps/" target="_blank" rel="noreferrer">Meta for Developers</a>, create an app, and add the use case for <b>managing messaging and content on Instagram</b>. Choose the <b>Facebook login</b> setup.</li>
      <li>In that use case's permissions, add <b>instagram_basic</b>, <b>instagram_content_publish</b>, <b>pages_show_list</b>, <b>pages_read_engagement</b> and <b>business_management</b>.</li>
      <li>Leave the app in <b>Development</b> mode. If it asks for a redirect address, use <code>${esc(S.redirects.instagram)}</code></li>
      <li>Under <b>App settings, Basic</b>, copy the App ID and App secret here.</li>`, key("metaAppId", "App ID") + key("metaAppSecret", "App secret"))}
    <section id="set-ai"><h3>AI keys</h3><p class="hint">One of Gemini or Claude picks the moments and writes the titles. Gemini is used first when both are saved.</p>${key("geminiKey", "Gemini (free)")}<small class="hint">Get a free key at <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">Google AI Studio</a>, no card needed. On the free plan Google may use what's sent to improve its products.</small>${key("anthropicKey", "Claude (paid)")}${key("deepgramKey", "Deepgram, for captions")}<small class="hint">Without Deepgram, YouTube's own captions are used.</small></section>
    <section><h3>New clips</h3>
      <div class="two"><label class="field"><span>Captions</span><select name="caps">${sel(P.captions ? P.captionStyle : "off", [["bold", "Bold"], ["tall", "Tall"], ["comic", "Comic"], ["off", "Off"]])}</select></label>
      <label class="field"><span>Framing</span><select name="layout">${sel(P.layout, [["auto", "Pick for me"], ["split", "Facecam on top"], ["fill", "Fill the screen"], ["fit", "Whole picture"]])}</select></label></div>
      <label class="check"><input type="checkbox" name="hook" ${P.hook ? "checked" : ""}> Put a line of text over the first seconds</label>
      <label class="check"><input type="checkbox" name="credit" ${P.credit ? "checked" : ""}> Credit the original channel in the description</label>
      <label class="check"><input type="checkbox" name="romanize" ${P.romanize ? "checked" : ""}> Write Hindi captions in English letters</label></section>
    <p class="error" role="alert"></p><div class="foot"><button class="btn primary">Save</button></div></form>`;
  s.showModal();
  if (to) $(`#set-${to}`, s)?.scrollIntoView({ block: "start" });
  $("form", s).onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target, body = { prefs: { captions: f.caps.value !== "off", captionStyle: f.caps.value === "off" ? P.captionStyle : f.caps.value, layout: f.layout.value, hook: f.hook.checked, credit: f.credit.checked, romanize: f.romanize.checked } };
    let added = null;
    for (const k of Object.keys(S.keys)) if (f[k]?.value.trim()) { body[k] = f[k].value.trim(); if (/^youtube/.test(k)) added = "youtube"; if (/^meta/.test(k)) added = "instagram"; }
    try { await api("POST", "settings", body); S = await api("GET", "state"); draw(); s.close(); toast("Saved"); if (added) openSettings(added); } catch (x) { $(".in > .error", s).textContent = x.message; }
  };
}

/* ---- clicks ---- */
$("#open-settings").onclick = () => S && openSettings();
document.addEventListener("click", (e) => {
  const tab = e.target.closest(".tab"); if (tab) return showTab(tab.dataset.tab);
  const nd = e.target.closest("[data-nudge]");
  if (nd) { const i = $(`[name=${nd.dataset.nudge}]`, D), t = secs(i.value); if (!Number.isNaN(t)) i.value = fine(Math.max(0, t + Number(nd.dataset.by))); return; }
  const b = e.target.closest("[data-do]");
  if (!b) return;
  const d = b.dataset;
  if (d.do === "close") b.closest("dialog").close();
  if (d.do === "settings") { if (D.open) D.close(); openSettings(d.to); }
  if (d.do === "open") openClip(d.c, d.tab);
  if (d.do === "retry") attempt(() => api("POST", `projects/${d.p}/retry`));
  if (d.do === "again") attempt(() => api("PATCH", `clips/${d.c}`, { again: true }));
  if (d.do === "remove") ask("Remove this video?", "Its clips are deleted from this PC. Anything you already posted stays up.", "Remove").then((y) => y && attempt(() => api("DELETE", `projects/${d.p}`)));
  if (d.do === "repick") ask("Pick the moments again?", "The current clips from this video are deleted and new ones are made. Anything you already posted stays up.", "Pick again").then((y) => y && attempt(() => api("POST", `projects/${d.p}/repick`)));
  if (d.do === "disconnect") attempt(() => api("DELETE", `accounts/${d.a}`));
  if (d.do === "drop") { const id = cur.id; ask("Delete this clip?", "It's deleted from this PC. Anything you already posted stays up.", "Delete").then((y) => y && attempt(async () => { await api("DELETE", `clips/${id}`); D.close(); })); }
  if (d.do === "add") addClip(d.p);
  if (d.do === "save") save(b);
  if (d.do === "post") post(b);
});
async function save(b) {
  const f = (n) => $(`[name=${n}]`, D), er = $(".body > .error", D), start = secs(f("start").value), end = secs(f("end").value);
  er.textContent = "";
  if (Number.isNaN(start) || Number.isNaN(end)) { er.textContent = "Write times like 12:30.5"; return; }
  const c = clipOf(cur.id).c, near = (a, x) => (Math.abs(a - x) < 0.06 ? x : a); // the box shows tenths; don't nudge a clip that wasn't touched
  b.disabled = true;
  try { await api("PATCH", `clips/${cur.id}`, { start: near(start, c.start), end: near(end, c.end), hook: f("hook").value, layout: f("layout").value, captions: f("caps").value !== "off", ...(f("caps").value === "off" ? {} : { captionStyle: f("caps").value }) }); toast("Remaking the clip"); }
  catch (x) { er.textContent = x.message; }
  b.disabled = false;
}
async function post(b) {
  const f = (n) => $(`[name=${n}]`, D), er = $(".body > .error", D), ids = [...D.querySelectorAll("[name=acc]:checked")].map((x) => x.value);
  er.textContent = "";
  if (!ids.length) { er.textContent = "Choose where to post it."; return; }
  const data = { title: f("title").value, caption: f("description").value, hashtags: f("hashtags").value.split(/[\s,]+/).filter(Boolean), privacy: f("privacy")?.value };
  cur.sending = true; b.disabled = true;
  try {
    await api("PATCH", `clips/${cur.id}`, { title: data.title, description: data.caption });
    for (const accountId of ids) await api("POST", `clips/${cur.id}/post`, { ...data, accountId });
    D.querySelectorAll("[name=acc]").forEach((x) => (x.checked = false));
  } catch (x) { er.textContent = x.message; }
  if (cur) { cur.sending = false; b.disabled = false; }
}
function addClip(pid) {
  const d = $("#ask"), p = S.projects.find((x) => x.id === pid);
  d.innerHTML = `<h2>Add a clip</h2><p>Choose any part of the video, up to 3 minutes. It's ${clock(p.duration)} long.</p><form><div class="two" style="margin-top:16px"><label class="field"><span>Starts at</span><input name="start" placeholder="12:30" required></label><label class="field"><span>Ends at</span><input name="end" placeholder="13:05" required></label></div><p class="error" role="alert"></p><div class="foot"><button type="button" class="btn quiet" data-do="close">Cancel</button><button class="btn primary">Make clip</button></div></form>`;
  d.showModal();
  $("form", d).onsubmit = async (e) => { e.preventDefault(); try { await api("POST", `projects/${pid}/clips`, { start: e.target.start.value, end: e.target.end.value }); d.close(); } catch (x) { $(".error", d).textContent = x.message; } };
}
