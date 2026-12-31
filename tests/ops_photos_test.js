// Customer photos (ops-photos.js, db/schema.sql): members only, add/view/caption,
// Remove only hides (a theft photo is evidence), and pages that load the script
// in the right order and keep working without it.

process.chdir(require("path").join(__dirname, ".."));

const fs = require("fs");

let fails = 0;
const ok = (cond, msg) => {
  if (!cond) { fails++; console.log("  FAIL " + msg); } else console.log("  ok   " + msg);
};

const code = ["dashboard-utils.js", "ops-photos.js"].map(f => fs.readFileSync(f, "utf8")).join("\n");
const make = db => new Function("opsDb", "document", code + `
  return { opsPhotosOn, opsPhotoStripHtml, opsPhotosFor, opsThumbPath, opsPhotoByline, opsPhotos };`)(db, {});

// ── Signed out: nothing shows ──
const out = make(null);
ok(!out.opsPhotosOn(), "signed out, photos are off");
ok(out.opsPhotoStripHtml(5) === "", "signed out, My Route's strip is empty");

// ── Signed in: thumbnails, the Add tile, captions escaped ──
const on = make({ person: { name: "Sarge" }, user: { id: "u1" }, client: { storage: {} } });
ok(on.opsPhotosOn(), "signed in as a member, photos are on");
ok(on.opsThumbPath("12/abc.jpg") === "12/abc_t.jpg", "the thumbnail sits beside the full photo as _t.jpg");
ok(on.opsPhotoStripHtml(12) === "", "no photos: My Route shows no strip");
ok(/data-photo-add/.test(on.opsPhotoStripHtml(12, { add: true })), "no photos: the customer page still offers Add photo");
on.opsPhotos.byCustomer.set(12, [
  { id: 7, customer_id: 12, storage_path: "12/abc.jpg", caption: "Lock <b>on</b> lid", uploaded_by: "u1", uploaded_at: "2026-10-20T15:00:00Z" }]);
on.opsPhotos.urls.set("12/abc_t.jpg", "https://example.test/t?token=1");
on.opsPhotos.people.set("u1", "Jim");
const strip = on.opsPhotoStripHtml(12, { add: true });
ok(/data-photo="7"/.test(strip) && strip.includes("https://example.test/t?token=1"), "a photo shows as its signed thumbnail");
ok(!strip.includes("<b>") && strip.includes("&lt;b&gt;"), "captions are escaped");
ok(!/ops-photo-cap/.test(on.opsPhotoStripHtml(12)), "My Route's strip leaves captions to the full view");
ok(on.opsPhotoByline(on.opsPhotosFor(12)[0]) === "Added by Jim · Oct 20, 2026", "the full view says who added it and when");

// ── Before they load: the photos this device last read keep their place, as grey boxes (2026-12-30) ──
{
  const row = { id: 9, customer_id: 30, storage_path: "30/z.jpg", caption: null, uploaded_at: "2026-12-01T00:00:00Z" };
  const kept = new Function("opsDb", "document", "opsLateKept", code + "\nreturn { opsPhotoStripHtml, opsPhotos };")(
    { person: {}, user: { id: "u1" }, client: { storage: {} } }, {}, part => (part === "photos" ? [[30, [row]]] : null));
  ok(/data-photo="9"/.test(kept.opsPhotoStripHtml(30)) && !/<img/.test(kept.opsPhotoStripHtml(30)), "a kept photo shows its box, no picture yet");
  kept.opsPhotos.loaded = new Set([30]);
  ok(kept.opsPhotoStripHtml(30) === "", "once loaded, a photo removed elsewhere is gone");
}

// ── Videos (Jim, 2026-12-30): beside the photos, never shrunk, tied to a theft when added from one ──
{
  const v = new Function("opsDb", "document", code + `
  return { opsPhotoStripHtml, opsPhotosOfTheft, opsThumbPath, opsVideoExt, opsPickProblem, opsVideoDownload, opsPhotos };`)(
    { person: {}, user: { id: "u1" }, client: { storage: {} } }, {});
  ok(v.opsThumbPath("12/abc.mov") === "12/abc_t.jpg" && v.opsThumbPath("12/abc.mp4") === "12/abc_t.jpg", "a video's still sits beside it as _t.jpg");
  ok(v.opsVideoExt({ name: "IMG_1.MOV", type: "video/quicktime" }) === "mov" && v.opsVideoExt({ name: "a.mp4", type: "video/mp4" }) === "mp4"
    && v.opsVideoExt({ name: "IMG_1.MOV", type: "" }) === "mov", "MOV and MP4 are taken, by type or by name");
  ok(v.opsVideoExt({ name: "IMG_1.MOV", type: "application/octet-stream" }) === "mov" && v.opsVideoExt({ name: "clip.mkv", type: "" }) === "",
    "a general type goes by the name; an MKV with no type is a video, not a photo");
  ok(v.opsVideoExt({ name: "a.jpg", type: "image/jpeg" }) === null && v.opsPickProblem({ name: "a.jpg", type: "image/jpeg", size: 9e7 }) === "",
    "a photo is not a video, and is shrunk whatever its size");
  ok(/MP4 or MOV/.test(v.opsPickProblem({ name: "a.webm", type: "video/webm", size: 5 })), "another kind of video is refused in words");
  ok(/84 MB.*50 MB/.test(v.opsPickProblem({ name: "a.mov", type: "video/quicktime", size: 84e6 })), "a video over 50 MB is refused, with both sizes");
  ok(v.opsPickProblem({ name: "IMG_3350.MOV", type: "video/quicktime", size: 11170289 }) === "", "an 11 MB camera clip is fine");
  const row = (id, path) => ({ id, customer_id: 5, storage_path: path, caption: null, uploaded_at: "2026-12-30T12:00:00Z", });
  v.opsPhotos.byCustomer.set(5, [row(1, "5/theft-t1/a.mov"), row(2, "5/b.jpg"), row(3, "5/theft-t2/c.jpg")]);
  ok(v.opsPhotosOfTheft(5, "t1").map(r => r.id).join() === "1" && v.opsPhotosOfTheft(5, null).length === 0, "a theft lists only its own");
  const all = v.opsPhotoStripHtml(5);
  ok((all.match(/ops-photo-play/g) || []).length === 1 && /aria-label="Video"/.test(all), "only the video has the play mark, even with no still");
  ok(!/<video/.test(all), "a strip never loads a video itself");
  ok(/^https:\/\/x\.test\/s\?token=1&download=video-5-2026-12-30\.mov$/.test(v.opsVideoDownload("https://x.test/s?token=1", row(1, "5/a.mov"))),
    "Download saves it under a readable name");
}

// ── Report Theft stays once today's theft is in, and opens it filled in (Sarge, 2026-12-31) ──
{
  const page = fs.readFileSync("ops-customer.html", "utf8"), form = page.match(/function theftFormHtml\(\) \{[\s\S]*?\n\}\n/)[0];
  const draw = entry => new Function("todaysTheft", "store", "customer", "escapeHtml", `${form}; return theftFormHtml();`)(
    () => entry, {}, { customer_id: 5 }, t => t.replace(/</g, "&lt;"));
  const filled = draw({ gallons: 0, theft: { note: "Van <1" } });
  ok(/value="0"/.test(filled) && />Van &lt;1<\/textarea>/.test(filled), "with a theft entered today the form holds its gallons and note");
  ok(/value=""/.test(draw(null)), "with none it is blank");
  ok(/\n +<button type="button" class="btn btn-danger" data-theft-open>/.test(page)
    && /\n +<button type="button" class="btn btn-danger" data-s-theft-open>/.test(fs.readFileSync("ops-search.js", "utf8")),
    "the button is never hidden, on the customer page or in search");
}

// ── The database: Remove hides, nothing deletes, the bucket takes small JPEGs only ──
const schema = fs.readFileSync("db/schema.sql", "utf8");
const revoke = schema.indexOf("revoke update, delete on public.photos from authenticated");
const grant = schema.indexOf("grant update (caption, removed_at, removed_by) on public.photos to authenticated");
ok(revoke > 0 && grant > revoke, "the caption/Remove grant comes after the revoke that would cancel it");
ok(!/grant[^;]*delete[^;]*public\.photos/i.test(schema) && !/on storage\.objects\s+for delete/i.test(schema),
  "no one can delete a photo or its file through the site");
ok(/file_size_limit = 52428800, allowed_mime_types = array\['image\/jpeg', 'video\/mp4', 'video\/quicktime'\]/.test(schema),
  "the bucket takes JPEGs, MP4s and MOVs up to 50 MB");
ok(/is\("removed_at", null\)/.test(fs.readFileSync("ops-photos.js", "utf8")), "removed photos are never loaded");

// ── Pages: loaded after ops-db.js, and guarded for a page paired with an older script set ──
["ops-customer.html", "ops-myroute.html"].forEach(f => {
  const html = fs.readFileSync(f, "utf8");
  const db = html.search(/<script src="ops-db\.js(\?v=[0-9a-f]+)?">/), ph = html.search(/<script src="ops-photos\.js(\?v=[0-9a-f]+)?">/);
  ok(db > 0 && ph > db, `${f} loads ops-photos.js after ops-db.js`);
  ok(/const photosReady = typeof opsPhoto(StripHtml|Pick) === "function"/.test(html), `${f} keeps working without ops-photos.js`);
});

// ── A video on a weak signal: time runs 100 times faster here, on a stand-in request ──
(async () => {
  const FAST = 100, t0 = Date.now(), clock = { now: () => t0 + (Date.now() - t0) * FAST };
  const video = { name: "a.mov", type: "video/quicktime", size: 1000, lastModified: 1 };
  /** One upload. `x`: what the stand-in request does; `during(u)`: Cancel at a step. */
  const rig = ({ request = x => x.done(), still = async () => null, sign = async () => ({ data: { signedUrl: "u" } }), insert = async () => ({ error: null }) } = {}) => {
    const seen = { sent: 0, paths: [], rows: 0 };
    class X {
      constructor() { this.upload = {}; this.status = 200; }
      open() {} setRequestHeader() {}
      end(f) { if (this.over) return; this.over = true; f(); this.onloadend(); }
      done() { this.end(() => this.onload()); }
      abort() { this.end(() => this.onabort()); }
      send() { seen.sent++; request(this); }
    }
    const db = { person: {}, user: { id: "u1" }, client: {
      storage: { from: () => ({ createSignedUploadUrl: p => { seen.paths.push(p); return sign(); }, upload: () => new Promise(() => {}) }) },
      from: () => ({ insert: row => { seen.rows++; seen.path = row.storage_path; return insert(seen.rows); } }) } };
    const m = new Function("opsDb", "document", "setTimeout", "setInterval", "Date", "XMLHttpRequest", "opsRandomId", "STILL", code + `
      function opsVideoThumb() { return STILL(); }
      function opsUploadLines() {}
      return { opsPhotoUpload, opsUploads };`)(db, {}, (f, ms) => setTimeout(f, ms / FAST), (f, ms) => setInterval(f, ms / FAST),
      Object.assign(function (...a) { return new Date(...a); }, clock), X, () => `id${seen.paths.length + 1}`, still);
    const go = () => m.opsPhotoUpload(5, { ...video }, "", { theft: "t1", name: "Diner" }).then(() => "saved", e => e.message);
    return { seen, go, uploads: m.opsUploads, cancel: () => { const u = [...m.opsUploads.values()][0]; u.cancelled = true; if (u.stop) u.stop(); } };
  };
  const wait = ms => new Promise(done => setTimeout(done, ms / FAST));

  const jobs = [
    (async () => {
      const r = rig({ still: () => wait(3000).then(() => null) }), p = r.go();
      r.cancel();
      ok(await p === "Upload stopped." && r.seen.sent === 0 && r.seen.rows === 0 && !r.uploads.size, "Cancel before the video starts sending stops it");
    })(),
    (async () => {
      const r = rig({ request: () => {} }), p = r.go();
      await wait(2000); r.cancel();
      ok(await p === "Upload stopped." && r.seen.rows === 0 && !r.uploads.size, "Cancel while it is sending stops it");
    })(),
    (async () => {
      const r = rig({ still: async () => ({}) }), p = r.go();   // the still's own request never answers
      await wait(2000); r.cancel();
      ok(await p === "Upload stopped." && r.seen.rows === 0, "Cancel at 100%, before it is recorded, still stops it");
    })(),
    (async () => {
      const r = rig({ still: async () => ({}) });
      ok(await r.go() === "saved" && r.seen.rows === 1, "a still that hangs does not lose the video");
    })(),
    (async () => {
      const r = rig({ request: () => {} });
      ok(/no signal/.test(await r.go()) && [...r.uploads.values()][0].failed, "a request that sends nothing for 90 s ends, and its line stays");
    })(),
    (async () => {
      const r = rig({ sign: () => new Promise(() => {}) });
      ok(/no signal/.test(await r.go()), "no answer before it starts ends it too");
    })(),
    (async () => {
      const r = rig({ insert: n => (n <= 3 ? new Promise(() => {}) : Promise.resolve({ error: null })) });
      ok(/no signal/.test(await r.go()), "a record that never answers is given up after three tries");
      const first = r.seen.path;
      ok(await r.go() === "saved" && r.seen.sent === 1 && r.seen.path === first && !r.uploads.size,
        "the same video picked again is not sent again, and its Not saved line goes");
      ok(await r.go() === "saved" && r.seen.sent === 2, "once saved, adding it again is a new upload");
    })(),
  ];
  await Promise.all(jobs);
  // Asleep for minutes, alone: nothing else may run while the clock jumps.
  {
    const r = rig({ request: x => setTimeout(() => x.done(), 1100) }), p = r.go();
    await wait(6000);
    const until = Date.now() + 1000; while (Date.now() < until);   // 100 s asleep, the timer overdue
    ok(await p === "saved", "a phone that slept through the wait does not end a good upload");
  }
  finish();
})().catch(err => { console.log(`FAIL ${err.stack}`); process.exit(1); });

function finish() {
console.log(fails ? `\n${fails} FAILURE(S)` : "\nALL CHECKS PASSED");
process.exit(fails ? 1 : 0);
}
