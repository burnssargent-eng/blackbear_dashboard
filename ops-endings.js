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
 * Needs ops-common.js (todayIso) and ops-db.js (opsDb, opsDirectWrite).
 * One picker is open at a time; its state is a plain object the page keeps.
 */

const OPS_ENDINGS = [
  { key: "closed", label: "Closed", help: "Shut, or stopped frying" },
  { key: "lost", label: "Lost", help: "Still open, uses someone else", detail: "competitor" },
  { key: "dropped", label: "Dropped", help: "We ended it", detail: "why" },
  { key: "changed_hands", label: "Changed hands", help: "New owner at the site", next: "required" },
  { key: "moved", label: "Moved", help: "The business moved", next: "optional" },
  { key: "idle", label: "Idle", help: "Still ours, too little oil" },
  { key: "continued", label: "Same as another account", help: "Duplicate or shared barrel", next: "required" },
  { key: "non_recurring", label: "One-off", help: "An event or a single pickup" },
  { key: "", label: "Don't know", help: "Stays on Needs a reason" },
];
const OPS_ENDING_BY_KEY = Object.fromEntries(OPS_ENDINGS.map(e => [e.key, e]));
const OPS_COMPETITORS = ["Baker", "Buffalo Biodiesel", "LifeCycle", "Amenico", "Renewable Technologies",
  "Western Mass Rendering", "Other"];
const OPS_DROP_REASONS = ["Theft", "Too little oil", "Slow pay", "Access", "Owner trouble", "Animals", "Other"];

// customer id -> {end_reason, end_detail, end_next, end_note, end_set_on}; null until loaded,
// and stays null before db/schema.sql adds the columns (the pickers then stay hidden).
let opsEndings = null;

/** Read every ending from the database (members only). Resolves to the map, or null. */
async function opsLoadEndings() {
  const c = typeof opsDb !== "undefined" && opsDb && opsDb.client;
  if (!c) return null;
  try {
    const { data, error } = await c.from("customers")
      .select("id,end_reason,end_detail,end_next,end_note,end_set_on").not("end_reason", "is", null);
    if (error) throw error;
    opsEndings = new Map((data || []).map(r => [r.id, r]));
  } catch (err) {
    opsEndings = null;
  }
  return opsEndings;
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
    reason: saved ? saved.end_reason : null,     // null = nothing picked yet; "" = Don't know
    detail: (saved && saved.end_detail) || "",
    next: (saved && saved.end_next) || null,
    nextText: saved && saved.end_next && nameOf ? opsEndingChoiceText(saved.end_next, nameOf(saved.end_next)) : "",
    note: (saved && saved.end_note) || "",
  };
}

function opsEndingChoiceText(id, name) {
  return `${name} #${id}`;
}

/** Every database customer as [id, name] for the successor search, the given id left out. */
function opsEndingAccounts(exceptId) {
  const rows = (typeof opsDb !== "undefined" && opsDb && opsDb.rows && opsDb.rows.customers) || [];
  return rows.filter(r => r.id !== exceptId).map(r => [r.id, r.site_name || r.name || `#${r.id}`])
    .sort((a, b) => a[1].localeCompare(b[1]));
}

/** What still has to be picked before Save, or "". */
function opsEndingProblem(st) {
  if (st.reason === null) return "Pick why it is inactive.";
  const def = OPS_ENDING_BY_KEY[st.reason];
  if (def && def.next === "required" && !st.next) {
    return st.reason === "changed_hands" ? "Pick the new owner's account." : "Pick the other account.";
  }
  return "";
}

/** The picker: the reasons, then what the picked one asks for, then a private note. */
function opsEndingPickerHtml(st, customerId) {
  const def = OPS_ENDING_BY_KEY[st.reason];
  const accounts = def && def.next ? opsEndingAccounts(customerId) : [];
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
        ? `<label class="ops-cp-field" for="end-next">${st.reason === "changed_hands" ? "New owner's account" : st.reason === "moved" ? "New location's account (if ours)" : "The other account"}
            <input class="form-control" id="end-next" data-end-next list="end-accounts" autocomplete="off"
              placeholder="Search name or #" value="${escapeHtml(st.nextText)}">
            <datalist id="end-accounts">${accounts.map(([id, name]) =>
              `<option value="${escapeHtml(opsEndingChoiceText(id, name))}"></option>`).join("")}</datalist></label>
          ${st.reason === "changed_hands" ? `<div class="ops-muted small">New owner not here yet? Add them first
            (Add customer, then "Taking over from"): that records the change by itself.</div>` : ""}`
        : "";
  return `<div class="ops-end-pick" data-end-pick>
    <div class="ops-end-q">Why is it inactive?</div>
    <div class="ops-cp-choices">${OPS_ENDINGS.map(e => `<button type="button"
      class="btn ops-cp-choice ops-end-choice${st.reason === e.key ? " ops-cp-picked" : ""}" data-end-reason="${e.key}"
      aria-pressed="${st.reason === e.key}">${escapeHtml(e.label)}<span class="ops-end-help">${escapeHtml(e.help)}</span></button>`).join("")}</div>
    ${ask}
    ${st.reason === null ? "" : `<label class="ops-cp-field" for="end-note">Note <span class="ops-muted">(only the team sees it)</span>
      <input class="form-control" id="end-note" data-end-note autocomplete="off" value="${escapeHtml(st.note)}"></label>`}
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
    if (st.reason !== was) { st.detail = ""; st.next = null; st.nextText = ""; }
    return true;
  }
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
    st.nextText = target.value;
    const m = /#\s*(\d+)\s*$/.exec(target.value) || /^\s*(\d+)\s*$/.exec(target.value);
    st.next = m ? Number(m[1]) : null;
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
    }
  });
}
