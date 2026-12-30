/*
 * How an inactive business ended (Sarge, 2026-12-10): the "Why?" picker shown
 * when a customer is marked inactive (customer page, Edit info), on an
 * inactive customer's band, and on the Inactive page's Needs a reason list.
 *
 * Saved on the customer's database row (db/schema.sql end_reason, end_detail,
 * end_next, end_note, end_set_on). The nightly exports all but the note to
 * customer_endings.csv, and customer_eras.py counts it wherever
 * customer_eras.csv gives no reason. The note is private: it never leaves the
 * database. A real pickup after end_set_on voids the ending.
 *
 * Needs ops-common.js (todayIso), ops-db.js (opsDb, opsDirectWrite) and
 * ops-search.js (opsMatchTier, opsSearchMark: the account search matches and
 * looks like the site's search). One picker is open at a time; its state is a
 * plain object the page keeps. Only a reason is required (Sarge, 2026-12-10).
 */

const OPS_ENDINGS = [
  { key: "closed", label: "Closed", help: "Shut, or stopped frying" },
  { key: "lost", label: "Lost", help: "Still open, uses someone else", detail: "competitor" },
  { key: "dropped", label: "Dropped", help: "We ended it", detail: "why" },
  { key: "changed_hands", label: "Changed hands", help: "New owner at the site", next: true },
  { key: "moved", label: "Moved", help: "The business moved", next: true },
  { key: "idle", label: "Idle", help: "Still ours, too little oil" },
  { key: "continued", label: "Same as another account", help: "Duplicate or shared barrel", next: true },
  { key: "non_recurring", label: "One-off", help: "An event or a single pickup" },
  { key: "other", label: "Other", help: "Say what happened in the note" },
];
const OPS_ENDING_BY_KEY = Object.fromEntries(OPS_ENDINGS.map(e => [e.key, e]));
const OPS_COMPETITORS = ["Baker", "Buffalo Biodiesel", "LifeCycle", "Amenico", "Renewable Technologies",
  "Western Mass Rendering", "Other"];
const OPS_DROP_REASONS = ["Theft", "Too little oil", "Access", "Owner trouble", "Animals", "Other"];
// The pickable accounts, set by the page: () => [{ id, name, town, active, last }] (opsSearchCustomers' shape).
let opsEndingCandidates = () => [];

// customer id -> {end_reason, end_detail, end_next, end_note, end_set_on}; null until loaded,
// and stays null before db/schema.sql adds the columns (the pickers then stay hidden).
let opsEndings = null;

/** Read every ending from the database (members only). Resolves to the map, or null. */
async function opsLoadEndings() {
  const c = typeof opsDb !== "undefined" && opsDb && opsDb.client;
  if (!c) return null;
  // As last read on this device, at once (called before a page's first draw), so nothing moves when the
  // answer lands; offline they stand.
  const kept = opsEndings === null && typeof opsLateKept === "function" ? opsLateKept("endings") : null;
  if (kept) opsEndings = new Map(kept.map(r => [r.id, r]));
  try {
    const { data, error } = await c.from("customers")
      .select("id,end_reason,end_detail,end_next,end_note,end_set_on").not("end_reason", "is", null);
    if (error) throw error;
    opsEndings = new Map((data || []).map(r => [r.id, r]));
    opsEndingsKeep();
  } catch (err) { /* the kept ones, or null */ }
  return opsEndings;
}

function opsEndingsKeep() {
  if (typeof opsLateKeep === "function") opsLateKeep("endings", [...opsEndings.values()]);
}

/** This customer's ending, or null: none given, or a real pickup since (`lastPickup`, ISO). */
function opsEndingOf(id, lastPickup = "") {
  const e = opsEndings && opsEndings.get(id);
  if (!e || !e.end_reason) return null;
  if (lastPickup && e.end_set_on && lastPickup > e.end_set_on) return null;
  return e;
}

/** "Lost to Baker", "Dropped: Theft", "Changed hands → New Name", for a band or a list. */
function opsEndingText(e, nameOf) {
  if (!e) return "";
  const def = OPS_ENDING_BY_KEY[e.end_reason];
  const label = def ? def.label : e.end_reason;
  if (e.end_reason === "lost" && e.end_detail) return `Lost to ${e.end_detail}`;
  if (e.end_detail) return `${label}: ${e.end_detail}`;
  if (e.end_next && nameOf) return `${label} → ${nameOf(e.end_next)}`;
  return label;
}

/** A fresh picker state, from a saved ending if there is one. */
function opsEndingState(saved, nameOf) {
  return {
    reason: saved ? saved.end_reason : null,     // null = nothing picked yet
    detail: (saved && saved.end_detail) || "",
    next: (saved && saved.end_next) || null,
    nextName: saved && saved.end_next && nameOf ? nameOf(saved.end_next) : "",
    nextText: "",
    note: (saved && saved.end_note) || "",
  };
}

/** What still has to be picked before Save, or "": only a reason. */
function opsEndingProblem(st) {
  return st.reason === null ? "Pick why it is inactive." : "";
}

/**
 * Up to 6 accounts matching the search box, ranked as the site's search ranks
 * customers (opsMatchTier: name, then town; one typo only when nothing matches),
 * the account itself left out.
 */
function opsEndingHits(text, exceptId) {
  const q = String(text || "").trim();
  if (!q) return [];
  const all = opsEndingCandidates().filter(c => c.id !== exceptId);
  const run = typos => all.map(c => ({ c, t: opsMatchTier(q, [c.name], [c.town], { typos }) }))
    .filter(x => x.t !== null)
    .sort((a, b) => a.t - b.t || (b.c.active - a.c.active) || a.c.name.localeCompare(b.c.name))
    .slice(0, 6).map(x => x.c);
  const exact = run(false);
  return exact.length || opsNorm(q).length < 4 ? exact : run(true);
}

/** The matches, drawn like the site's search rows. */
function opsEndingHitsHtml(st, exceptId) {
  if (!st.nextText.trim()) return "";
  const hits = opsEndingHits(st.nextText, exceptId);
  if (!hits.length) return `<div class="ops-s-note">No match.</div>`;
  return hits.map(c => `<button type="button" class="ops-s-row ops-end-hit${c.active ? "" : " ops-s-off"}" data-end-hit="${c.id}">
    <span class="ops-s-text"><span class="ops-s-name">${opsSearchMark(c.name, st.nextText)}</span>
      <span class="ops-s-sub">${c.active ? "" : `<span class="ops-s-chip">Inactive</span> `}${c.town ? escapeHtml(c.town) : ""}${
        c.last ? `${c.town ? " · " : ""}last pickup ${escapeHtml(opsShortDate(c.last))}` : ""}</span></span></button>`).join("");
}

/** The picker: the reasons, then what the picked one asks for, then a private note. */
function opsEndingPickerHtml(st, customerId) {
  st.forId = customerId;
  const def = OPS_ENDING_BY_KEY[st.reason];
  const ask = !def ? "" : def.detail === "competitor"
    ? `<label class="ops-cp-field" for="end-detail">Lost to
        <select class="form-select" id="end-detail" data-end-detail>
          <option value=""${st.detail ? "" : " selected"}>Don't know</option>
          ${OPS_COMPETITORS.map(c => `<option${c === st.detail ? " selected" : ""}>${escapeHtml(c)}</option>`).join("")}
        </select></label>`
    : def.detail === "why"
      ? `<div class="ops-cp-field">Why we ended it
          <div class="ops-end-chips">${OPS_DROP_REASONS.map(r => `<button type="button" class="btn ops-end-chip${r === st.detail ? " ops-cp-picked" : ""}"
            data-end-chip="${escapeHtml(r)}" aria-pressed="${r === st.detail}">${escapeHtml(r)}</button>`).join("")}</div></div>`
      : def.next
        ? (() => {
            const label = st.reason === "changed_hands" ? "New owner's account" : st.reason === "moved" ? "New location's account" : "The other account";
            return st.next
              ? `<div class="ops-cp-field">${label}<div class="ops-shared-pick"><strong>${escapeHtml(st.nextName || "")}</strong>
                  <button type="button" class="btn ops-plain-btn ops-card-x" data-end-unpick aria-label="Pick another account">✕</button></div></div>`
              : `<div class="ops-cp-field"><label for="end-next">${label} <span class="ops-muted">(optional)</span></label>
                  <input type="search" class="form-control" id="end-next" data-end-next autocomplete="off" autocorrect="off"
                    placeholder="Search customers" value="${escapeHtml(st.nextText)}">
                  <div class="ops-end-hits" id="end-hits">${opsEndingHitsHtml(st, customerId)}</div></div>
                ${st.reason === "changed_hands" ? `<div class="ops-muted small">New owner not a customer yet? Add them with
                  Add customer's "Taking over from": that records the change by itself.</div>` : ""}`;
          })()
        : "";
  return `<div class="ops-end-pick" data-end-pick>
    <div class="ops-end-q">Why is it inactive?</div>
    <div class="ops-cp-choices">${OPS_ENDINGS.map(e => `<button type="button"
      class="btn ops-cp-choice ops-end-choice${st.reason === e.key ? " ops-cp-picked" : ""}" data-end-reason="${e.key}"
      aria-pressed="${st.reason === e.key}">${escapeHtml(e.label)}<span class="ops-end-help">${escapeHtml(e.help)}</span></button>`).join("")}</div>
    ${ask}
    ${st.reason === null ? "" : `<label class="ops-cp-field" for="end-note">Note
      <input class="form-control" id="end-note" data-end-note autocomplete="off"
        placeholder="${st.reason === "other" ? "What happened?" : "Optional"}" value="${escapeHtml(st.note)}"></label>`}
  </div>`;
}

/**
 * Apply a click inside a picker to its state. True when it was the picker's (redraw then).
 * A second tap on the picked reason or chip un-picks it.
 */
function opsEndingClick(st, target) {
  const r = target.closest("[data-end-reason]");
  if (r) {
    const key = r.dataset.endReason;
    const was = st.reason;
    st.reason = was === key ? null : key;
    if (st.reason !== was) { st.detail = ""; st.next = null; st.nextName = ""; st.nextText = ""; }
    return true;
  }
  const hit = target.closest("[data-end-hit]");
  if (hit) {
    const c = opsEndingCandidates().find(x => x.id === Number(hit.dataset.endHit));
    st.next = Number(hit.dataset.endHit); st.nextName = c ? c.name : `#${st.next}`; st.nextText = "";
    return true;
  }
  if (target.closest("[data-end-unpick]")) { st.next = null; st.nextName = ""; return true; }
  const chip = target.closest("[data-end-chip]");
  if (chip) { st.detail = st.detail === chip.dataset.endChip ? "" : chip.dataset.endChip; return true; }
  return false;
}

/** Keep typed or picked values in the state (no redraw: the box keeps its keyboard). */
function opsEndingInput(st, target) {
  if (!target.dataset) return false;
  if (target.dataset.endDetail !== undefined) { st.detail = target.value; return true; }
  if (target.dataset.endNote !== undefined) { st.note = target.value; return true; }
  if (target.dataset.endNext !== undefined) {
    // Only the matches redraw: the box keeps its keyboard.
    st.nextText = target.value;
    const box = typeof document !== "undefined" && document.getElementById("end-hits");
    if (box) box.innerHTML = opsEndingHitsHtml(st, st.forId);
    return true;
  }
  return false;
}

/** Save (or with reason "" / null, clear) a customer's ending. Throws when not saved. */
async function opsSaveEnding(id, st) {
  return opsDirectWrite(async () => {
    const c = opsDb && opsDb.client;
    if (!c) throw new Error("sign in to change this");
    const def = OPS_ENDING_BY_KEY[st.reason];
    const up = st.reason
      ? { end_reason: st.reason, end_detail: (def && def.detail && st.detail) || null,
          end_next: (def && def.next && st.next) || null, end_note: (st.note || "").trim() || null,
          end_set_on: todayIso() }
      : { end_reason: null, end_detail: null, end_next: null, end_note: (st.note || "").trim() || null, end_set_on: null };
    const { error } = await c.from("customers").update(up).eq("id", id);
    if (error) throw new Error(error.message);
    if (opsEndings) {
      if (up.end_reason) opsEndings.set(id, { id, ...up });
      else opsEndings.delete(id);
      opsEndingsKeep();
    }
  });
}
