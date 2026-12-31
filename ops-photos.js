/*
 * Customer photos and videos on the shadow pages: the barrel, its spot, the lock, a theft.
 * Loaded after ops-db.js. Files live in the private Storage bucket `photos`,
 * one row each in the `photos` table (db/schema.sql); both are members-only,
 * so nothing shows when signed out.
 *
 * The phone shrinks each picture before upload (the free plan has 1 GB and no
 * server-side resizing): a 1600 px JPEG for the full view and a 400 px
 * thumbnail for the strips, `<customer>/<uuid>.jpg` and `<customer>/<uuid>_t.jpg`.
 * Images load through signed links that lapse after an hour, so a copied link
 * stops working. Remove only hides a photo (`removed_at`): a theft photo is
 * evidence, and Undo puts it back.
 *
 * Videos (Jim, 2026-12-30: a theft on a customer's camera) sit beside the photos in the same bucket
 * and table, `<customer>/<uuid>.mp4` or `.mov` with the same `_t.jpg` thumbnail. A phone cannot
 * shrink a video, so it goes up as it is, 50 MB at most (the free plan's limit), and it is read only
 * when someone opens it. A photo or video added from a theft has that theft's client_id in its path,
 * `<customer>/theft-<client_id>/<uuid>...`: deleting the theft and Undo, or editing it, keeps the link
 * (a `collection_id` would be cleared by the delete).
 *
 * Photos and videos need signal: they are not part of the offline save queue.
 */

const PHOTO_FULL_PX = 1600;
const PHOTO_THUMB_PX = 400;
const PHOTO_LINK_SECONDS = 3600;
const PHOTO_MAX_BYTES = 1900000;          // 1 GB in all: a photo stays under 2 MB
const VIDEO_MAX_BYTES = 50000000;         // under the bucket's 50 MB limit (db/schema.sql)
const UPLOAD_QUIET_MS = 90000;            // a video that sends nothing for this long has lost its signal
const UPLOAD_ANSWER_MS = 20000;           // the small requests around it
const VIDEO_TYPES = { mp4: "video/mp4", m4v: "video/mp4", mov: "video/quicktime" };
const PHOTO_RESIGN_MS = 45 * 60 * 1000;   // re-sign thumbnails before their links lapse

const opsPhotos = { byCustomer: new Map(), urls: new Map(), people: new Map(), signedAt: 0, ids: [], loaded: new Set() };

/** Signed in as a team member, with the storage library loaded. */
function opsPhotosOn() {
  return typeof opsDb !== "undefined" && !!opsDb && !!opsDb.person && !!opsDb.client && !!opsDb.client.storage;
}

const opsThumbPath = path => path.replace(/\.(jpg|mp4|mov)$/, "_t.jpg");
const opsIsVideo = r => /\.(mp4|mov)$/.test(r.storage_path);

/** "mp4" or "mov" for a picked video this site takes, "" for any other video, null when it is not a video. */
function opsVideoExt(file) {
  const type = file.type || "", ext = (String(file.name || "").match(/\.(\w+)$/) || [, ""])[1].toLowerCase();
  if (type === "video/quicktime") return "mov";
  if (type === "video/mp4" || type === "video/x-m4v") return "mp4";
  if (/^video\//.test(type)) return "";
  if (/^image\//.test(type)) return null;
  // No type, or a general one ("application/octet-stream"): the name decides.
  if (VIDEO_TYPES[ext]) return ext === "mov" ? "mov" : "mp4";
  return /^(mkv|avi|webm|wmv|flv|3gp|mpg|mpeg|mts|m2ts|hevc|dav)$/.test(ext) ? "" : null;
}

/** Accounts a customer took over from (ops-db.js), whose photos it shows too: same barrel, same spot. */
const opsPhotoPredecessors = id => (typeof opsPredecessors === "function" ? opsPredecessors(id) : []);

/**
 * One account's photos: as loaded, else as this device last read them (grey boxes until their links
 * are signed), so a strip has its place from the first draw and pushes no stop down (Sarge, 2026-12-30).
 */
function opsPhotosOf(id) {
  const rows = opsPhotos.byCustomer.get(id);
  if (rows || opsPhotos.loaded.has(id) || typeof opsLateKept !== "function") return rows || [];
  if (!opsPhotos.kept) opsPhotos.kept = new Map(opsLateKept("photos") || []);
  return opsPhotos.kept.get(id) || [];
}

/** This customer's photos, and those of any account it took over from, newest first (empty until opsPhotosLoad has run). */
function opsPhotosFor(customerId) {
  const ids = [customerId, ...opsPhotoPredecessors(customerId)];
  if (ids.length === 1) return opsPhotosOf(customerId);
  return ids.flatMap(opsPhotosOf)
    .sort((a, b) => String(b.uploaded_at).localeCompare(String(a.uploaded_at)));
}

/** The photos and videos added to one theft (its client_id), newest first. */
function opsPhotosOfTheft(customerId, clientId) {
  return clientId ? opsPhotosFor(customerId).filter(r => opsTheftOf(r) === clientId) : [];
}

/** The client_id of the theft a photo was added to, or null. */
const opsTheftOf = r => (r.storage_path.match(/\/theft-([\w-]+)\//) || [, null])[1];
const opsNewPath = (customerId, theft, ext) => `${customerId}/${theft ? `theft-${theft}/` : ""}${opsRandomId()}.${ext}`;

/**
 * Load the photos of these customers and sign their thumbnails. Resolves to
 * false when signed out or offline (the strips then stay empty).
 */
async function opsPhotosLoad(customerIds) {
  if (!opsPhotosOn() || !customerIds.length) return false;
  customerIds = [...new Set(customerIds.flatMap(id => [id, ...opsPhotoPredecessors(id)]))];
  opsPhotos.ids = customerIds.slice();
  const c = opsDb.client;
  try {
    const [rowsRes, peopleRes] = await Promise.all([
      c.from("photos").select("id,customer_id,storage_path,caption,taken_at,uploaded_by,uploaded_at")
        .in("customer_id", customerIds).is("removed_at", null).order("uploaded_at", { ascending: false }),
      opsPhotos.people.size ? Promise.resolve({ data: null }) : c.from("people").select("user_id,name"),
    ]);
    if (rowsRes.error) throw rowsRes.error;
    (peopleRes.data || []).forEach(p => opsPhotos.people.set(p.user_id, p.name));
    opsPhotos.byCustomer = new Map();
    rowsRes.data.forEach(r => {
      if (!opsPhotos.byCustomer.has(r.customer_id)) opsPhotos.byCustomer.set(r.customer_id, []);
      opsPhotos.byCustomer.get(r.customer_id).push(r);
    });
    opsPhotos.loaded = new Set(customerIds);
    if (typeof opsLateKeepFor === "function") {
      opsLateKeepFor("photos", customerIds.map(id => [id, opsPhotos.byCustomer.get(id) || []]));
      opsPhotos.kept = null;
    }
    const thumbs = rowsRes.data.map(r => opsThumbPath(r.storage_path));
    opsPhotos.urls = new Map();
    if (thumbs.length) {
      const { data, error } = await c.storage.from("photos").createSignedUrls(thumbs, PHOTO_LINK_SECONDS);
      if (error) throw error;
      data.forEach(d => { if (d.signedUrl) opsPhotos.urls.set(d.path, d.signedUrl); });
    }
    opsPhotos.signedAt = Date.now();
    return true;
  } catch (err) {
    console.warn("[ops-photos] could not load", err);
    if (typeof opsLog === "function") opsLog("photos load FAILED", err && err.message);
    return false;
  }
}

/** Reload (and re-sign) when the page comes back after the links may have lapsed. */
function opsPhotosWatch(onReload) {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || !opsPhotos.ids.length) return;
    if (Date.now() - opsPhotos.signedAt < PHOTO_RESIGN_MS) return;
    opsPhotosLoad(opsPhotos.ids).then(ok => { if (ok) onReload(); });
  });
}

/**
 * A row of thumbnails. `add` puts the Add photo tile at the end (customer page);
 * My Route shows the strip only when there are photos. `rows`: only these (a theft's own).
 */
function opsPhotoStripHtml(customerId, { add = false, rows = opsPhotosFor(customerId) } = {}) {
  if (!rows.length && !add) return "";
  const thumbs = rows.map(r => {
    const url = opsPhotos.urls.get(opsThumbPath(r.storage_path));
    const kind = opsIsVideo(r) ? "Video" : "Photo";
    const label = r.caption ? `${kind}: ${r.caption}` : kind;
    return `<div class="ops-photo">
      <button type="button" class="ops-photo-thumb" data-photo="${r.id}" aria-label="${escapeHtml(label)}">
        ${url ? `<img src="${escapeHtml(url)}" alt="" loading="lazy">` : ""}${opsIsVideo(r) ? `<span class="ops-photo-play" aria-hidden="true"></span>` : ""}</button>
      ${add && r.caption ? `<div class="ops-photo-cap">${escapeHtml(r.caption)}</div>` : ""}
    </div>`;
  }).join("");
  const tile = add ? `<button type="button" class="ops-photo-add" data-photo-add>
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
        <path d="M3 8h4l2-3h6l2 3h4v11H3z"></path><circle cx="12" cy="13" r="4"></circle></svg>
      Add photo or video</button>` : "";
  return `<div class="ops-photo-strip${add ? "" : " ops-photo-strip-sm"}">${thumbs}${tile}</div>`;
}

/**
 * The phone's photo picker. One file input for the page, outside everything
 * the page redraws: iPhone Safari hands the picked file to the input that
 * opened the picker, so an input redrawn while the picker was open lost the
 * photo (Sarge's first phone test, 2026-10-24). Call it from the Add photo
 * tap itself, so the browser counts it as the user's own action.
 */
let opsPickerInput = null, opsPickerCallback = null;
function opsPhotoPick(onPick) {
  if (!opsPickerInput) {
    opsPickerInput = document.createElement("input");
    opsPickerInput.type = "file";
    opsPickerInput.accept = "image/*,video/*";
    opsPickerInput.setAttribute("aria-hidden", "true");
    opsPickerInput.tabIndex = -1;
    opsPickerInput.style.cssText = "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;";
    document.body.appendChild(opsPickerInput);
    const picked = ev => {
      const file = opsPickerInput.files && opsPickerInput.files[0];
      if (typeof opsLog === "function") opsLog("photo picker", ev.type, file ? `${file.type || "?"} ${file.size} bytes` : "no file");
      if (!file || !opsPickerCallback) return;
      const done = opsPickerCallback;
      opsPickerCallback = null;
      done(file);
    };
    // Some iPhone versions send only one of the two.
    opsPickerInput.addEventListener("change", picked);
    opsPickerInput.addEventListener("input", picked);
  }
  opsPickerInput.value = "";   // the same photo twice in a row still counts as a pick
  opsPickerCallback = onPick;
  if (typeof opsLog === "function") opsLog("photo picker opened");
  opsPickerInput.click();
}

/** Redraw a picture at most `px` on its long side, as a JPEG Blob. */
async function opsPhotoShrink(file, px, quality) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, bad) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => bad(new Error("That file is not a picture this browser can open."));
      i.src = url;
    });
    const scale = Math.min(1, px / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise((ok, bad) => canvas.toBlob(
      b => (b ? ok(b) : bad(new Error("Could not shrink the photo."))), "image/jpeg", quality));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** What is wrong with a picked video, in words for the person, or "" (a photo is never refused here). */
function opsPickProblem(file) {
  const ext = opsVideoExt(file);
  if (ext === null) return "";
  if (!ext) return "That kind of video can't be added. It has to be an MP4 or MOV.";
  if (file.size > VIDEO_MAX_BYTES) {
    return `That video is ${Math.ceil(file.size / 1e6)} MB and the limit is 50 MB. Trim it first, then add it again.`;
  }
  return "";
}

/** A still from about a second into a video, as a small JPEG Blob, or null when this browser can't read it. */
async function opsVideoThumb(file) {
  const url = URL.createObjectURL(file);
  const v = document.createElement("video");
  const when = name => new Promise((ok, bad) => {
    v.addEventListener(name, ok, { once: true });
    v.addEventListener("error", () => bad(new Error("not readable")), { once: true });
    setTimeout(() => bad(new Error("too slow")), 8000);
  });
  try {
    v.muted = true;
    v.playsInline = true;
    v.preload = "auto";
    const loaded = when("loadeddata");
    v.src = url;
    v.load();
    await loaded;
    const seeked = when("seeked");
    v.currentTime = Math.min(1, (v.duration || 0) / 2);
    await seeked;
    const scale = Math.min(1, PHOTO_THUMB_PX / Math.max(v.videoWidth, v.videoHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(v.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(v.videoHeight * scale));
    canvas.getContext("2d").drawImage(v, 0, 0, canvas.width, canvas.height);
    return await new Promise(ok => canvas.toBlob(ok, "image/jpeg", 0.75));
  } catch (err) {
    if (typeof opsLog === "function") opsLog("video thumbnail", err.message);
    return null;
  } finally {
    v.removeAttribute("src");
    v.load();
    URL.revokeObjectURL(url);
  }
}

const NO_SIGNAL = "Upload stopped: no signal. Try again.";

/** A request that must answer: in a dead zone one can hang for good without an error. */
function opsAnswerIn(ms, request) {
  let timer = null;
  return Promise.race([Promise.resolve(request), new Promise((ok, bad) => { timer = setTimeout(() => bad(new Error(NO_SIGNAL)), ms); })])
    .finally(() => clearTimeout(timer));
}

/** Throws once Cancel was confirmed (`u`: the upload's entry in opsUploads). */
function opsUploadCheck(u) {
  if (u.cancelled) throw Object.assign(new Error("Upload stopped."), { cancelled: true });
}

/** Send one large file, telling `onProgress` the percent sent (the library's own upload can't). */
async function opsSendLarge(bucket, path, file, type, onProgress, u) {
  const { data, error } = await opsAnswerIn(UPLOAD_ANSWER_MS, bucket.createSignedUploadUrl(path));
  if (error) throw new Error(`Upload failed (${error.message}).`);
  opsUploadCheck(u);
  await new Promise((ok, bad) => {
    const x = new XMLHttpRequest();
    x.open("PUT", data.signedUrl);
    x.setRequestHeader("Content-Type", type);
    // Nothing sent for UPLOAD_QUIET_MS ends it. A late tick means the phone slept or a dialog was up,
    // not that the signal went: the wait starts over.
    let moved = Date.now(), tick = moved;
    const watch = setInterval(() => {
      const now = Date.now();
      if (now - tick > 15000) moved = now;
      tick = now;
      if (now - moved > UPLOAD_QUIET_MS) x.abort();
    }, 5000);
    x.upload.onprogress = e => { moved = Date.now(); if (e.lengthComputable) onProgress(Math.floor((e.loaded / e.total) * 100)); };
    x.onload = () => (x.status >= 200 && x.status < 300 ? ok() : bad(new Error(`Upload failed (${x.status}).`)));
    x.onerror = x.onabort = () => bad(new Error(NO_SIGNAL));   // Cancel's own words come from opsUploadCheck
    x.onloadend = () => clearInterval(watch);
    u.stop = () => x.abort();
    x.send(file);
  }).catch(err => { opsUploadCheck(u); throw err; });
  opsUploadCheck(u);
}

/*
 * A video takes minutes on a weak signal, and leaving the page ends it. While one is going up a line
 * at the foot of the page says so, whatever is open above it, with Cancel; a tap on a link away asks
 * first. One that fails leaves its line until it is closed: the person may be at another stop by then.
 */
const opsUploads = new Map();       // a number per upload -> { pct, name, key, stop, cancelled, saving, failed }; `pct` null for a photo (seconds, no line)
const opsUploadedPaths = new Map(); // a video already sent whose record failed: its key -> its path
let opsUploadSeq = 0;
let opsLeavingAt = 0;               // when they said "leave anyway": good for that one move only
const opsUploadsRunning = () => [...opsUploads.values()].some(u => !u.failed);
const opsUploadText = u => (u.failed ? "Not saved" : u.saving ? "Saving" : `Uploading ${u.pct}%`) + (u.name ? ` · ${u.name}` : "");

function opsUploadLines() {
  const shown = [...opsUploads].filter(([, u]) => u.failed || u.pct !== null);
  let box = document.getElementById("ops-uploading");
  if (!shown.length) {
    if (box) box.remove();
    document.documentElement.classList.remove("ops-uploading-on");
    return;
  }
  if (!box) {
    box = document.createElement("div");
    box.id = "ops-uploading";
    box.setAttribute("role", "status");
    // A box being typed in keeps its focus: losing it brings the tab bar back, which moved this line
    // out from under the tap.
    box.addEventListener("mousedown", e => e.preventDefault());
    box.addEventListener("click", e => {
      const b = e.target.closest("button"), n = b && Number(b.dataset.upload), u = n && opsUploads.get(n);
      if (!u) return;
      if (u.failed) { opsUploads.delete(n); opsUploadLines(); }
      else if (window.confirm("Stop this upload? The video will not be saved.") && !u.saving && !u.failed) {
        u.cancelled = true;   // whatever step it is at (opsUploadCheck)
        if (u.stop) u.stop();
      }
    });
    document.body.appendChild(box);
  }
  const key = shown.map(([n, u]) => `${n}${u.failed ? "f" : u.saving ? "s" : ""}`).join();
  if (box.dataset.key !== key) {   // else only the words change: a button never moves under a finger
    box.dataset.key = key;
    box.innerHTML = shown.map(([n, u]) => `<div><span data-upload-text="${n}"></span>
      ${u.saving && !u.failed ? "" : `<button type="button" data-upload="${n}">${u.failed ? "Close" : "Cancel"}</button>`}
      <small>${u.failed ? escapeHtml(u.failed) : "Keep this page open"}</small></div>`).join("");
    // Room at the foot of the page, so its last lines can be scrolled clear of this.
    document.documentElement.style.setProperty("--ops-up", `${box.offsetHeight + 12}px`);
    document.documentElement.classList.add("ops-uploading-on");
  }
  shown.forEach(([n, u]) => { box.querySelector(`[data-upload-text="${n}"]`).textContent = opsUploadText(u); });
}

/** Before a move to another page: true to go. Asks only while something is still uploading. */
function opsUploadsLeaveOk() {
  if (!opsUploadsRunning() || Date.now() - opsLeavingAt < 3000) return true;
  const go = window.confirm("Still uploading. If you leave this page now, it will not be saved. Leave anyway?");
  opsLeavingAt = go ? Date.now() : 0;
  return go;
}

if (typeof window !== "undefined" && window.addEventListener) {
  window.addEventListener("beforeunload", e => { if (opsUploadsRunning() && Date.now() - opsLeavingAt >= 3000) e.preventDefault(); });
  document.addEventListener("click", e => {
    const a = opsUploadsRunning() && e.target.closest && e.target.closest("a[href]");
    // data-act: a link the page handles itself, without leaving ("All routes").
    if (!a || a.dataset.act || a.target === "_blank" || a.hasAttribute("download") || /^(#|tel:|sms:|mailto:)/.test(a.getAttribute("href"))) return;
    if (new URL(a.href, window.location.href).origin !== window.location.origin) return;   // maps, a download
    if (opsUploadsLeaveOk()) return;
    e.preventDefault();
    e.stopPropagation();
    if (typeof opsPressClear === "function") opsPressClear();
  }, true);
}

/**
 * Upload a photo (shrunk, two sizes) or a video (as it is, with a still) and record it.
 * `theft`: the client_id of the theft it belongs to; `name`: the customer's, for the line. Throws with a readable message.
 */
async function opsPhotoUpload(customerId, file, caption, { theft = null, name = "", onProgress = () => {} } = {}) {
  const n = ++opsUploadSeq;
  const key = [customerId, theft, file.name, file.size].join("|");   // the same video picked again is a new File
  const u = { pct: opsVideoExt(file) && !opsPickProblem(file) ? 0 : null, name, key, stop: null, cancelled: false, saving: false, failed: "" };
  opsUploads.forEach((old, k) => { if (old.failed && old.key === key) opsUploads.delete(k); });   // trying it again
  opsUploads.set(n, u);
  opsUploadLines();
  try {
    await opsPhotoSend(customerId, file, caption, theft, pct => { u.pct = pct; opsUploadLines(); onProgress(pct); }, u);
    opsUploads.delete(n);
  } catch (err) {
    if (err.cancelled || u.pct === null) opsUploads.delete(n);   // a photo's error shows where it was added, as before
    else u.failed = err.message;
    throw err;
  } finally {
    opsUploadLines();
  }
}

async function opsPhotoSend(customerId, file, caption, theft, onProgress, u) {
  if (!opsPhotosOn()) throw new Error("Sign in to add photos.");
  const log = (...a) => { if (typeof opsLog === "function") opsLog("photo upload", ...a); };
  const problem = opsPickProblem(file);
  if (problem) throw new Error(problem);
  const ext = opsVideoExt(file);
  if (ext) {
    let path = opsUploadedPaths.get(u.key);   // tried again after its record failed: the file is there already
    if (!path) {
      path = opsNewPath(customerId, theft, ext);
      const bucket = opsDb.client.storage.from("photos");
      log("video", file.type || "?", file.size);
      const still = await opsVideoThumb(file);
      opsUploadCheck(u);
      await opsSendLarge(bucket, path, file, VIDEO_TYPES[ext], onProgress, u);
      opsUploadedPaths.set(u.key, path);
      // Without its still a video shows as a grey box with the play mark, and still opens.
      if (still) {
        await opsAnswerIn(UPLOAD_ANSWER_MS, bucket.upload(opsThumbPath(path), still, { contentType: "image/jpeg", upsert: false })).catch(() => {});
      }
      opsUploadCheck(u);
    }
    u.saving = true;   // past Cancel: its line loses the button
    opsUploadLines();
    await opsPhotoRecord(customerId, path, file, caption);
    opsUploadedPaths.delete(u.key);
    return;
  }
  log("shrinking", file.type || "?", file.size);
  // One after the other, the thumbnail from the small copy: decoding a 12-48 MP
  // original twice at once can run an older phone out of memory.
  let full = await opsPhotoShrink(file, PHOTO_FULL_PX, 0.8);
  // The bucket refuses files over 2 MB; a very busy picture gets a second, lighter pass.
  if (full.size > PHOTO_MAX_BYTES) full = await opsPhotoShrink(full, PHOTO_FULL_PX, 0.6);
  if (full.size > PHOTO_MAX_BYTES) throw new Error("That photo is too large even after shrinking.");
  const thumb = await opsPhotoShrink(full, PHOTO_THUMB_PX, 0.75);
  log("shrunk to", full.size, "+", thumb.size, "bytes");
  const path = opsNewPath(customerId, theft, "jpg");
  const bucket = opsDb.client.storage.from("photos");
  for (const [p, blob] of [[path, full], [opsThumbPath(path), thumb]]) {
    const { error } = await bucket.upload(p, blob, { contentType: "image/jpeg", upsert: false });
    if (error) throw new Error(`Upload failed (${error.message}).`);
  }
  log("files stored");
  await opsPhotoRecord(customerId, path, file, caption);
}

/** The photo's row. Tried three times: the file is up already, and a dropped signal often comes back. */
async function opsPhotoRecord(customerId, path, file, caption) {
  const taken = file.lastModified ? new Date(file.lastModified).toISOString() : null;
  for (let k = 1; ; k++) {
    const { error } = await opsAnswerIn(UPLOAD_ANSWER_MS, opsDb.client.from("photos")
      .insert({ customer_id: customerId, storage_path: path, caption: caption || null, taken_at: taken }))
      .catch(err => ({ error: err }));
    if (!error || error.code === "23505") return;   // 23505: an earlier try got there, its answer did not
    if (k === 3) throw new Error(`Not saved (${error.message}). Try again.`);
    await new Promise(done => setTimeout(done, 1500 * k));
  }
}

async function opsPhotoCaption(photoId, caption) {
  const { error } = await opsDb.client.from("photos").update({ caption: caption || null }).eq("id", photoId);
  if (error) throw new Error(`Caption not saved (${error.message}).`);
}

/** Remove (hide) a photo, or with `removed` false put it back. */
async function opsPhotoRemove(photoId, removed = true) {
  const { error } = await opsDb.client.from("photos")
    .update(removed ? { removed_at: new Date().toISOString(), removed_by: opsDb.user.id }
      : { removed_at: null, removed_by: null }).eq("id", photoId);
  if (error) throw new Error(`Not changed (${error.message}).`);
}

/** A signed link that saves the video under a readable name: "video-1334-2026-12-30.mov". */
function opsVideoDownload(url, r) {
  const name = `video-${r.customer_id}-${new Date(r.uploaded_at).toLocaleDateString("en-CA")}${r.storage_path.match(/\.\w+$/)[0]}`;
  return `${url}&download=${encodeURIComponent(name)}`;
}

/** "Added by Jim · Oct 20, 2026" */
function opsPhotoByline(r) {
  const who = opsPhotos.people.get(r.uploaded_by);
  const day = new Date(r.uploaded_at).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  return `Added ${who ? `by ${who} ` : ""}· ${day}`;
}

/**
 * The full view over the page: one photo with its caption and who added it,
 * ‹ › (or a swipe) for the others. `editable` adds Edit caption and Remove
 * (customer page); `onChange(kind, row)` runs after a caption is saved or a
 * photo removed, and the page redraws and offers Undo.
 */
function opsPhotoViewer(customerId, photoId, { editable = false, onChange = () => {}, rows = opsPhotosFor(customerId) } = {}) {
  rows = rows.slice();
  if (!rows.length) return;
  let k = Math.max(0, rows.findIndex(r => r.id === photoId));
  let editing = false, message = "";
  const box = document.createElement("div");
  box.className = "ops-viewer";
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  document.body.appendChild(box);
  document.body.classList.add("ops-viewer-open");
  const close = () => { box.remove(); document.body.classList.remove("ops-viewer-open"); };

  const fullUrls = new Map(), asked = new Set(), noLink = new Set();   // links read, asked for, not answered
  const draw = () => {
    const r = rows[k];
    const video = opsIsVideo(r), full = fullUrls.get(r.storage_path), still = opsPhotos.urls.get(opsThumbPath(r.storage_path));
    const url = full || still;
    box.innerHTML = `
      <div class="ops-viewer-top">
        <span>${rows.length > 1 ? `${k + 1} of ${rows.length}` : ""}</span>
        <button type="button" class="ops-viewer-close" data-v="close" aria-label="Close">×</button>
      </div>
      <div class="ops-viewer-img">
        ${video && full ? `<video src="${escapeHtml(full)}" controls playsinline preload="metadata"
            ${still ? `poster="${escapeHtml(still)}"` : ""} aria-label="${escapeHtml(r.caption || "Video")}"></video>`
        : url ? `<img src="${escapeHtml(url)}" alt="${escapeHtml(r.caption || "Photo")}">` : ""}
        ${rows.length > 1 ? `<button type="button" class="ops-viewer-nav ops-viewer-prev" data-v="prev" aria-label="Previous photo">‹</button>
          <button type="button" class="ops-viewer-nav ops-viewer-next" data-v="next" aria-label="Next photo">›</button>` : ""}
      </div>
      <div class="ops-viewer-foot">
        ${editing ? `<form class="ops-viewer-edit" data-v="caption-form">
            <input type="text" class="form-control" maxlength="200" name="caption" value="${escapeHtml(r.caption || "")}"
              placeholder="Caption" aria-label="Caption">
            <button class="btn btn-primary">Save</button>
            <button type="button" class="btn ops-viewer-btn" data-v="caption-cancel">Cancel</button>
          </form>`
        : `<div class="ops-viewer-cap">${escapeHtml(r.caption || "")}</div>`}
        <div class="ops-viewer-by">${escapeHtml(opsPhotoByline(r))}</div>
        ${video && !full ? `<div class="ops-viewer-msg">${noLink.has(r.storage_path)
          ? `Could not load the video. <button type="button" class="btn ops-viewer-btn" data-v="reload">Try again</button>` : "Loading…"}</div>` : ""}
        ${message ? `<div class="ops-viewer-msg">${escapeHtml(message)}</div>` : ""}
        ${(editable || (video && full)) && !editing ? `<div class="ops-viewer-acts">
            ${editable ? `<button type="button" class="btn ops-viewer-btn" data-v="caption">Edit caption</button>` : ""}
            ${video && full ? `<a class="btn ops-viewer-btn" href="${escapeHtml(opsVideoDownload(full, r))}">Download</a>` : ""}
            ${editable ? `<button type="button" class="btn ops-viewer-btn ms-auto" data-v="remove">Remove</button>` : ""}
          </div>` : ""}
      </div>`;
    if (editing) opsFocus(box.querySelector("input"));
    const player = box.querySelector("video");
    if (player) player.addEventListener("error", () => {
      if (rows[k] !== r || message) return;
      message = "This browser can't play this video. Download it to watch it.";
      if (!editing) draw();   // a caption being typed stays
    }, { once: true });
    if (!fullUrls.has(r.storage_path) && !asked.has(r.storage_path)) {
      asked.add(r.storage_path);
      opsAnswerIn(UPLOAD_ANSWER_MS, opsDb.client.storage.from("photos").createSignedUrl(r.storage_path, PHOTO_LINK_SECONDS))
        .catch(() => ({})).then(({ data }) => {
          if (data && data.signedUrl) fullUrls.set(r.storage_path, data.signedUrl);
          else noLink.add(r.storage_path);   // a photo keeps its small copy; a video says so, with Try again
          if (rows[k] === r && !editing) draw();
        });
    }
  };
  const step = d => { if (rows.length > 1) { k = (k + d + rows.length) % rows.length; editing = false; message = ""; draw(); } };

  box.addEventListener("click", async e => {
    const b = e.target.closest("[data-v]");
    if (!b) return;
    const r = rows[k];
    switch (b.dataset.v) {
      case "close": close(); break;
      case "prev": step(-1); break;
      case "next": step(1); break;
      case "reload": asked.delete(r.storage_path); noLink.delete(r.storage_path); draw(); break;
      case "caption": editing = true; message = ""; draw(); break;
      case "caption-cancel": editing = false; draw(); break;
      case "remove":
        b.disabled = true;
        try { await opsPhotoRemove(r.id); close(); onChange("removed", r); }
        catch (err) { message = err.message; draw(); }
        break;
    }
  });
  box.addEventListener("submit", async e => {
    e.preventDefault();
    const r = rows[k];
    const caption = String(new FormData(e.target).get("caption") || "").trim();
    try { await opsPhotoCaption(r.id, caption); r.caption = caption || null; editing = false; message = ""; onChange("caption", r); }
    catch (err) { message = err.message; }
    draw();
  });
  let x0 = null;
  // A finger on a video is on its own controls (the scrubber), never a swipe to the next.
  box.addEventListener("touchstart", e => { x0 = e.touches.length === 1 && !e.target.closest("video") ? e.touches[0].clientX : null; }, { passive: true });
  box.addEventListener("touchend", e => {
    if (x0 === null || editing) return;
    const dx = e.changedTouches[0].clientX - x0;
    if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1);
    x0 = null;
  });
  draw();
}
