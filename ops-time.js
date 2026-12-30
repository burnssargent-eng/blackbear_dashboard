/*
 * The time clock's sums and its time rollers (ops-time.html draws the page; the database rows are
 * `time_entries`, db/schema.sql). No network here: tests/ops_time_test.js runs these as shipped.
 *
 * A shift is { client_id, user_id, start_at, stop_at, note, removed_at }: ISO times, and
 * stop_at null while on the clock. Punches are kept to the minute, so the hours always add up to
 * the times shown.
 */

const TIME_EARLY_MIN = 60;          // a time set by hand may be this far ahead of now, no more
const TIME_FORGOT_MIN = 16 * 60;    // on the clock longer than this: a punch out was forgotten

/** A date with its seconds dropped. */
function timeFloor(d) {
  return new Date(Math.floor(+new Date(d) / 60000) * 60000);   // not setSeconds: it moved the second 1am hour of November's clock change
}

function timeDay(d) {
  const x = new Date(d);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
}

/** `days` after a "YYYY-MM-DD" day. */
function timeAddDays(day, days) {
  const [y, m, d] = day.split("-").map(Number);
  return timeDay(new Date(y, m - 1, d + days));
}

/** The Monday that starts a day's week (Sarge, 2026-12-29). */
function timeWeekOf(day) {
  const [y, m, d] = day.split("-").map(Number);
  return timeAddDays(day, -((new Date(y, m - 1, d).getDay() + 6) % 7));
}

/** The first day of the week or month (`unit`) a day is in, or of the one `by` later. */
function timePeriodOf(unit, day, by = 0) {
  if (unit === "week") return timeAddDays(timeWeekOf(day), 7 * by);
  const [y, m] = day.split("-").map(Number);
  return timeDay(new Date(y, m - 1 + by, 1));
}

/** "Mon 12/28 – Sun 1/3" or "December 2026" */
function timePeriodText(unit, start) {
  if (unit === "week") return `${timeDayText(start)} – ${timeDayText(timeAddDays(start, 6))}`;
  const [y, m] = start.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

/** A clock time { h: 0-23, m } on a day, as a Date. */
function timeOn(day, t) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d, t.h, t.m);
}

function timeOf(d) {
  const x = new Date(d);
  return { h: x.getHours(), m: x.getMinutes() };
}

/** "7:42 AM" */
function timeText(t) {
  const c = t instanceof Date || typeof t === "string" ? timeOf(t) : t;
  return `${c.h % 12 || 12}:${String(c.m).padStart(2, "0")} ${c.h < 12 ? "AM" : "PM"}`;
}

/** "Mon 12/28" */
function timeDayText(day) {
  const [y, m, d] = day.split("-").map(Number);
  return `${["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][new Date(y, m - 1, d).getDay()]} ${m}/${d}`;
}

/** "7 h 43 min" */
function timeSpan(min) {
  const h = Math.floor(min / 60), m = min % 60;
  return h ? `${h} h${m ? ` ${m} min` : ""}` : `${m} min`;
}

/** Hours for a pay sheet: "7.72". */
function timeHours(min) {
  return (min / 60).toFixed(2);
}

/** True when a time is further ahead of now than an early punch allows. */
function timeTooLate(d, now) {
  return d - now > TIME_EARLY_MIN * 60000;
}

/**
 * The punch-in time picked on the rollers, which carry no date: today; or yesterday evening when
 * picked just after midnight. Null when it is neither (4:30 PM picked at noon).
 */
function timeStartFor(t, now) {
  const today = timeOn(timeDay(now), t);
  if (!timeTooLate(today, now)) return today;
  const before = timeOn(timeAddDays(timeDay(now), -1), t);
  return now - before <= 12 * 3600000 ? before : null;
}

/** The stop time picked on the rollers: the first such time at or after the start (a night shift ends the next day). */
function timeStopFor(start, t) {
  const s = new Date(start), same = timeOn(timeDay(s), t);
  return same >= timeFloor(s) ? same : timeOn(timeAddDays(timeDay(s), 1), t);
}

/** Minutes worked: start to stop (or now). No breaks: the whole run counts (Sarge, 2026-12-29). */
function timeWorked(e, now) {
  return Math.max(0, Math.round((new Date(e.stop_at || timeFloor(now)) - new Date(e.start_at)) / 60000));
}

/** Why a shift cannot be saved, or "" when it can. */
function timeProblem(start, stop, now) {
  if (!start) return "That start time hasn't come yet.";
  if (timeTooLate(start, now)) return `${timeText(start)} hasn't come yet.`;
  if (!stop) return "";
  if (timeTooLate(stop, now)) return `${timeText(stop)} hasn't come yet.`;
  if (stop < start) return "The stop is before the start.";
  return "";
}

/** One person's shifts in the week or month starting `start`, oldest first. A shift belongs to the day it started. */
function timePeriodRows(rows, userId, unit, start) {
  const end = timePeriodOf(unit, start, 1);
  return rows.filter(e => !e.removed_at && e.user_id === userId && timeDay(e.start_at) >= start && timeDay(e.start_at) < end)
    .sort((a, b) => new Date(a.start_at) - new Date(b.start_at));
}

/** The shift a person is on the clock for, or null; the latest when there are two. */
function timeOpen(rows, userId) {
  return rows.filter(e => !e.removed_at && !e.stop_at && e.user_id === userId)
    .sort((a, b) => new Date(b.start_at) - new Date(a.start_at))[0] || null;
}

/** Ids of one person's shifts that overlap another: the same hours counted twice. */
function timeOverlaps(rows, now) {
  const out = new Set();
  const end = e => new Date(e.stop_at || now);
  rows.forEach((a, i) => rows.slice(i + 1).forEach(b => {
    if (new Date(a.start_at) < end(b) && new Date(b.start_at) < end(a)) { out.add(a.client_id); out.add(b.client_id); }
  }));
  return out;
}

/** Shifts as a spreadsheet file for pay: each person's total, then every shift. A shift still open has no hours. */
function timeCsv(rows, nameOf, now) {
  // A note starting with = + - @ would run as a formula in Excel.
  const cell = v => {
    const s = String(v ?? "").replace(/^(?=[=+\-@\t\r])/, "'");
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = rows.map(e => [nameOf(e.user_id), timeDay(e.start_at), timeText(e.start_at), e.stop_at ? timeText(e.stop_at) : "",
    e.stop_at ? timeHours(timeWorked(e, now)) : "", e.note || ""]);
  const totals = [...new Set(rows.map(e => e.user_id))].map(id => [nameOf(id),
    timeHours(rows.filter(e => e.user_id === id && e.stop_at).reduce((n, e) => n + timeWorked(e, now), 0))]);
  return [["Name", "Total hours"], ...totals, [], ["Name", "Date", "Start", "Stop", "Hours", "Note"], ...lines]
    .map(l => l.map(cell).join(",")).join("\r\n") + "\r\n";
}

/** How far down to scroll so a form `top` px down the page sits mid-screen; one too tall lines up its top. */
function timeCentre(top, height, room) {
  return Math.max(0, Math.round(top - Math.max(8, (room - height) / 2)));
}

/* ── Time rollers: hour, minute, AM/PM, each a list that snaps to a line ── */

const TIME_ROLL_PX = 40;   // one line's height (.ops-roll-item in ops.css)
const TIME_ROLL_COLS = {
  h: ["Hour", Array.from({ length: 12 }, (_, i) => String(i + 1))],
  m: ["Minute", Array.from({ length: 60 }, (_, i) => String(i).padStart(2, "0"))],
  p: ["AM or PM", ["AM", "PM"]],
};

/** Line numbers on the three rollers for a time, and back. */
function timeToRoll(t) { return { h: (t.h + 11) % 12, m: t.m, p: t.h < 12 ? 0 : 1 }; }
function timeFromRoll(r) { return { h: (r.h + 1) % 12 + (r.p ? 12 : 0), m: r.m }; }

function timeRollerHtml(t, label) {
  const at = timeToRoll(t);
  return `<div class="ops-roll" role="group" aria-label="${label}">${Object.entries(TIME_ROLL_COLS).map(([k, [name, items]]) =>
    `<div class="ops-roll-col" data-col="${k}" tabindex="0" role="spinbutton" aria-label="${name}" aria-valuemin="0"
      aria-valuemax="${items.length - 1}" aria-valuenow="${at[k]}" aria-valuetext="${items[at[k]]}">${items.map((x, i) =>
      `<div class="ops-roll-item" data-line="${i}">${x}</div>`).join("")}</div>`).join("")}</div>`;
}

/** The time the rollers show now, read from where they are, so one still settling counts. */
function timeRollerRead(roll) {
  const r = {};
  roll.querySelectorAll(".ops-roll-col").forEach(col => {
    const last = TIME_ROLL_COLS[col.dataset.col][1].length - 1;
    r[col.dataset.col] = Math.min(last, Math.max(0, Math.round(col.scrollTop / TIME_ROLL_PX)));
  });
  return timeFromRoll(r);
}

/** Put the rollers at a time and call `onChange(time)` as they turn. */
function timeRollerWire(roll, t, onChange) {
  const at = timeToRoll(t);
  roll.querySelectorAll(".ops-roll-col").forEach(col => {
    const items = TIME_ROLL_COLS[col.dataset.col][1];
    let line = at[col.dataset.col];
    col.scrollTop = line * TIME_ROLL_PX;
    const go = i => col.scrollTo({ top: Math.min(items.length - 1, Math.max(0, i)) * TIME_ROLL_PX, behavior: "smooth" });
    col.addEventListener("scroll", () => {
      const now = Math.min(items.length - 1, Math.max(0, Math.round(col.scrollTop / TIME_ROLL_PX)));
      if (now === line) return;
      line = now;
      col.setAttribute("aria-valuenow", line);
      col.setAttribute("aria-valuetext", items[line]);
      onChange(timeRollerRead(roll));
    }, { passive: true });
    col.addEventListener("click", e => {
      const item = e.target.closest("[data-line]");
      if (item) go(Number(item.dataset.line));
    });
    col.addEventListener("keydown", e => {
      const step = { ArrowUp: -1, ArrowDown: 1, PageUp: -5, PageDown: 5 }[e.key];
      if (!step) return;
      e.preventDefault();
      go(line + step);
    });
  });
}
