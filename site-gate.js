/*
 * The sign-in card in front of the whole site: email and password, checked
 * against the shared database's login and its team list (`people`). One
 * sign-in per device covers every page, until Sign out.
 *
 * Analytics pages load this with `data-protect`: the page is hidden until a
 * team member is signed in. The ops pages load it without, for the card and
 * the project address; ops-db.js does their check, since it keeps the shared
 * store as well.
 *
 * A screen, not a lock: the pages' data files are still public in the repo
 * until it goes private (ROADMAP, shared database, step 6).
 */

const GATE_DB_URL = "https://gaxpuvcfgtebklvwfpik.supabase.co";
// The publishable key: public by design. Every table refuses it without a login.
const GATE_DB_KEY = "sb_publishable_xPXWLsADDA0KdhPUX1l0PQ_LOVccktL";
// The signed-in user last confirmed on the team list, so a page opens at once
// and is re-checked in the background.
const GATE_MEMBER_KEY = "bbb-gate-member";

function gateEsc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function gateRemember(userId) {
  try {
    if (userId) window.localStorage.setItem(GATE_MEMBER_KEY, userId);
    else {
      window.localStorage.removeItem(GATE_MEMBER_KEY);
      window.localStorage.removeItem(GATE_ROLE_KEY);
    }
  } catch (err) { /* private mode: every page just checks */ }
}

// The signed-in person's `people.role` ('admin' | 'office' | 'manager' | 'driver' | 'driver_basic'), kept on this
// device so the Ops header draws the right view at once, with no flash of the full menu
// (Sarge, 2026-12-07).
const GATE_ROLE_KEY = "bbb-gate-role";
function gateRememberRole(role) {
  try {
    if (role) window.localStorage.setItem(GATE_ROLE_KEY, role);
    else window.localStorage.removeItem(GATE_ROLE_KEY);
  } catch (err) { /* private mode: the header learns it on each load */ }
  gateKeepToAllowedPages();
}

// The only pages Patrick ('driver') and Greg ('driver_basic') may open (Jim, 2026-12-22): the same
// lists as OPS_VIEWS' pages in ops-common.js (tests/ops_test.js checks they match). Any other page
// sends them, or someone previewing their view ("View as", bbb-view-as), to My Route. A screen, not a lock.
const GATE_VIEW_AS_KEY = "bbb-view-as";
const GATE_PREVIEWS = ["manager", "driver", "driver_basic"];
const GATE_PAGES = {
  driver: ["ops-myroute.html", "ops-outgoing.html", "ops-time.html", "ops-customer.html", "search-frame.html", "index.html", "region.html", "year.html", "town.html"],
  driver_basic: ["ops-myroute.html", "ops-outgoing.html", "ops-time.html", "ops-customer.html", "search-frame.html", "index.html", "region.html", "year.html", "town.html"],
};
/** Whether this device's view may open a page (a file name); the dashboard pages leave a link to any other as text. */
function gatePageAllowed(file) {
  const pages = GATE_PAGES[gateViewRole()];
  return !pages || pages.includes(file);
}
// The dashboard pages' top links for a driver: the driver's own tabs, no others.
const GATE_DRIVER_NAV = [["myroute", "My Route", "ops-myroute.html"], ["outgoing", "Outgoing", "ops-outgoing.html"],
  ["time", "Time Clock", "ops-time.html"], ["dashboard", "Dashboard", "index.html"]];
const GATE_NAV = { driver: GATE_DRIVER_NAV, driver_basic: GATE_DRIVER_NAV };
/** Those links as the dashboard nav's HTML, or "" for a view with the full nav. */
function gateNavHtml(current) {
  const links = GATE_NAV[gateViewRole()];
  return links ? links.map(([key, label, href]) =>
    `<a href="${href}"${key === current ? ' class="active"' : ""}>${label}</a>`).join("") : "";
}

/** The role whose view this device shows: a preview (admin or office only), else the person's own. */
function gateViewRole() {
  try {
    const real = window.localStorage.getItem(GATE_ROLE_KEY);
    const as = window.localStorage.getItem(GATE_VIEW_AS_KEY);
    if ((real === "admin" || real === "office") && GATE_PREVIEWS.includes(as)) return as;
    return real;
  } catch (err) { return null; }
}

function gateKeepToAllowedPages() {
  const pages = typeof window !== "undefined" && window.location ? GATE_PAGES[gateViewRole()] : null;
  if (!pages) return;
  const file = window.location.pathname.split("/").pop() || "index.html";
  if (!pages.includes(file)) window.location.replace("ops-myroute.html");
}
gateKeepToAllowedPages();

function gateRemembered() {
  try { return window.localStorage.getItem(GATE_MEMBER_KEY); } catch (err) { return null; }
}

/** The card: sign-in form, or "not on the team list" for a signed-in outsider. */
function gateCardHtml(session, message = "") {
  if (session && session.user && !session.person) {
    return `<div class="ops-gate"><div class="ops-gate-card">
      <h1>Black Bear ops</h1>
      <p class="ops-gate-msg">${gateEsc(session.user.email || "")} is not on the team list.</p>
      <button type="button" class="ops-gate-btn ops-gate-btn-light" data-gate-signout>Sign out</button>
    </div></div>`;
  }
  return `<div class="ops-gate"><form class="ops-gate-card" data-gate-form>
    <h1>Black Bear ops</h1>
    <input type="email" name="email" placeholder="Email" required autocomplete="username"
      inputmode="email" autocapitalize="off">
    <input type="password" name="password" placeholder="Password" required autocomplete="current-password">
    <button class="ops-gate-btn">Sign in</button>
    <p class="ops-gate-msg">${message ? gateEsc(message) : "Team members only. This device stays signed in until you sign out."}</p>
  </form></div>`;
}

const GATE_CSS = `
html.gate-locked body > :not(.ops-gate) { visibility: hidden; }
.ops-gate { position: fixed; inset: 0; z-index: 10000; overflow: auto; background: #f8f9fa;
  display: flex; align-items: flex-start; justify-content: center; padding: 15vh 16px 0;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #212529; }
.ops-gate-card { box-sizing: border-box; width: 100%; max-width: 340px; background: #fff;
  border: 1px solid #dee2e6; border-radius: 8px; padding: 20px; }
.ops-gate-card h1 { font-size: 20px; font-weight: 500; margin: 0 0 14px; }
.ops-gate-card input { box-sizing: border-box; display: block; width: 100%; margin: 0 0 8px; padding: 6px 12px;
  font-size: 16px; border: 1px solid #ced4da; border-radius: 6px; }
.ops-gate-btn { box-sizing: border-box; display: block; width: 100%; padding: 7px 12px; font-size: 16px;
  border: 1px solid #212529; border-radius: 6px; background: #212529; color: #fff; cursor: pointer; }
.ops-gate-btn:disabled { opacity: 0.6; }
.ops-gate-btn-light { background: #fff; color: #212529; }
.ops-gate-msg { font-size: 13px; color: #666; margin: 10px 0 0; }
`;

function gateStyles() {
  if (document.getElementById("gate-css")) return;
  const style = document.createElement("style");
  style.id = "gate-css";
  style.textContent = GATE_CSS;
  document.head.appendChild(style);
}

/** Cover the page with the card. Signing in reloads the page. */
function gateShow(client, session, message = "") {
  gateStyles();
  document.documentElement.classList.add("gate-locked");
  document.title = "Sign in — Black Bear ops";
  document.querySelectorAll(".ops-gate").forEach(el => el.remove());
  document.body.insertAdjacentHTML("afterbegin", gateCardHtml(session, message));
  const gate = document.body.querySelector(".ops-gate");
  gate.addEventListener("submit", async e => {
    e.preventDefault();
    const form = e.target;
    const data = new FormData(form);
    form.querySelector("button").disabled = true;
    const { error } = await client.auth.signInWithPassword({
      email: String(data.get("email")).trim(), password: String(data.get("password")) });
    if (!error) {
      // The role first, so the page that reloads draws the right header straight away.
      const member = await gateMember(client).catch(() => null);
      if (member && member.person) gateRememberRole(member.person.role);
      window.location.reload();
      return;
    }
    form.querySelector(".ops-gate-msg").textContent =
      /invalid login/i.test(error.message) ? "Wrong email or password." : `Could not sign in: ${error.message}`;
    form.querySelector("button").disabled = false;
  });
  gate.addEventListener("click", async e => {
    if (!e.target.closest("[data-gate-signout]")) return;
    await client.auth.signOut();
    gateRemember(null);
    // The Ops pages' copies on this device (routes, customers with addresses and notes): gone with the sign-in.
    try {
      Object.keys(window.localStorage).filter(k => k.startsWith("bbb-ops-shared-cache") || k.startsWith("bbb-ops-rows"))
        .forEach(k => window.localStorage.removeItem(k));
    } catch (err) { /* storage blocked */ }
    window.location.reload();
  });
  const first = gate.querySelector("input");
  if (first) first.focus({ preventScroll: true });   // the card is fixed: no scroll (Rendering rules)
}

/** The user id in the login supabase-js keeps on this device, or null: no network. */
function gateKeptUser() {
  try {
    const key = Object.keys(window.localStorage).find(k => /^sb-.+-auth-token$/.test(k));
    const saved = key && JSON.parse(window.localStorage.getItem(key));
    return (saved && saved.user && saved.user.id) || null;
  } catch (err) { return null; }
}

/**
 * The signed-in user and their team-list row: { user, person } (person null
 * when not on the list), or null when not signed in. Offline, `error` is set.
 */
async function gateMember(client) {
  const { data, error: authError } = await client.auth.getSession();
  const user = data && data.session && data.session.user;
  if (!user) {
    // A lapsed login with no signal to renew it stays on the device (a refused one is deleted): offline, not signed out.
    const kept = authError && gateKeptUser();
    return kept ? { user: { id: kept }, person: null, error: authError } : null;
  }
  const { data: people, error } = await client.from("people").select("name,role").eq("user_id", user.id);
  if (error) return { user, person: null, error };
  return { user, person: people.length ? people[0] : null };
}

/* Analytics pages: hidden until a team member is signed in. */
if (typeof document !== "undefined" && document.currentScript && document.currentScript.hasAttribute("data-protect")) {
  document.documentElement.classList.add("gate-locked");
  gateStyles();
  const unlock = () => document.documentElement.classList.remove("gate-locked");
  const client = window.supabase
    ? window.supabase.createClient(GATE_DB_URL, GATE_DB_KEY, { auth: { persistSession: true } })
    : null;
  window.gateClient = client;   // region.html reads the marks through it (marks.js)
  if (!client) unlock();   // the library did not load: the page stays as it always was
  else {
    (async () => {
      // Confirmed before: open now, re-check below. Not after getSession, which retries for 25 s with no signal.
      const kept = gateKeptUser();
      if (kept && gateRemembered() === kept) unlock();
      const member = await gateMember(client);
      const show = (who, msg = "") => (document.body ? gateShow(client, who, msg)
        : document.addEventListener("DOMContentLoaded", () => gateShow(client, who, msg)));
      if (!member) { gateRemember(null); show(null); return; }
      if (member.error) {   // offline: trust a device that was confirmed before
        if (gateRemembered() === member.user.id) unlock();
        else show(null, "Could not reach the sign-in service. Check the connection and reload.");
        return;
      }
      if (!member.person) { gateRemember(null); show(member); return; }
      gateRemember(member.user.id);
      gateRememberRole(member.person.role);
      unlock();
    })();
  }
}
