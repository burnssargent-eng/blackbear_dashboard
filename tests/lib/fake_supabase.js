// A stand-in Supabase client for ops-db.js with controllable timing (tests only; in tests/lib so
// run_all.js does not run it as a suite).
//
// Reads take their snapshot when the request is made and answer `readMs` later, as a real
// read does: what it returns is the database as it stood when the read began. Writes change
// the tables `writeMs` after they are sent, answer then, and tell every realtime subscriber
// `echoMs` after that. Times are real milliseconds (small ones), so a test sets up the order
// of events it wants by choosing them.
//
//   const db = fakeSupabase({ routes: [...], route_stops: [...], ... }, { readMs: 300, writeMs: 40 });
//   db.client          what ops-db.js uses as opsDb.client
//   db.tables          the current rows
//   db.log             ["read routes @0", "write upsert collections @25", ...]

const wait = ms => new Promise(done => setTimeout(done, ms));

function fakeSupabase(tables, timing = {}) {
  const t = { readMs: 0, writeMs: 0, echoMs: 0, ...timing };
  const start = Date.now();
  const log = [];
  const listeners = [];
  const now = () => Date.now() - start;
  const all = name => (tables[name] = tables[name] || []);

  const keyOf = (name, row, onConflict) => {
    const cols = onConflict ? onConflict.split(",") : (name === "routes" || name === "customers" ? ["id"] : ["client_id"]);
    return cols.map(c => row[c]).join("|");
  };

  function readQuery(name) {
    const q = {};
    // A paged read (.range) ignores its filters, as the page loads did before these were added;
    // a plain awaited read (a send asking which rows are there) applies eq and in.
    const filters = [];
    ["select", "gte", "is", "or", "order", "not", "abortSignal"].forEach(m => { q[m] = () => q; });
    q.eq = (col, v) => { filters.push(r => r[col] === v); return q; };
    q.in = (col, list) => { filters.push(r => list.includes(r[col])); return q; };
    q.then = (ok, bad) => {
      const rows = JSON.parse(JSON.stringify(all(name).filter(r => filters.every(f => f(r)))));
      log.push(`read ${name} @${now()}`);
      return wait(t.readMs).then(() => ({ data: rows, error: null, status: 200 })).then(ok, bad);
    };
    q.range = (from, to) => {
      // The snapshot is taken now, when the request goes out.
      const rows = JSON.parse(JSON.stringify(all(name).slice(from, to + 1)));
      log.push(`read ${name} @${now()}`);
      return { then: (ok, bad) => wait(t.readMs).then(() => ({ data: rows, error: null })).then(ok, bad) };
    };
    return q;
  }

  function writeQuery(name, kind, payload, opts = {}) {
    const filters = [];
    let returning = false;
    const q = {
      select: () => { returning = true; return q; },
      eq: (col, v) => { filters.push(r => r[col] === v); return q; },
      gte: (col, v) => { filters.push(r => r[col] >= v); return q; },
      in: (col, list) => { filters.push(r => list.includes(r[col])); return q; },
      not: (col, op, text) => {
        const list = String(text).replace(/[()]/g, "").split(",").map(Number);
        filters.push(r => !list.includes(r[col]));
        return q;
      },
      abortSignal: () => q,
      then: (ok, bad) => wait(t.writeMs).then(() => {
        let changed = [];
        const rows = all(name);
        const match = r => filters.every(f => f(r));
        if (kind === "upsert") {
          [].concat(payload).forEach(row => {
            const k = keyOf(name, row, opts.onConflict);
            const at = rows.findIndex(r => keyOf(name, r, opts.onConflict) === k);
            if (at < 0) rows.push({ id: rows.length + 1000, ...row });
            else if (!opts.ignoreDuplicates) rows[at] = { ...rows[at], ...row };
          });
        } else if (kind === "insert") {
          [].concat(payload).forEach(row => rows.push({ id: rows.length + 1000, ...row }));
        } else if (kind === "update") {
          rows.forEach((r, i) => { if (match(r)) rows[i] = { ...r, ...payload }; });
          if (returning) changed = rows.filter(match);
        } else if (kind === "delete") {
          tables[name] = rows.filter(r => !match(r));
        }
        log.push(`write ${kind} ${name} @${now()}`);
        if (listeners.length) setTimeout(() => listeners.forEach(cb => cb({ table: name })), t.echoMs);
        return { data: returning ? changed : null, error: null, status: returning ? 200 : 201 };
      }).then(ok, bad),
    };
    return q;
  }

  const client = {
    from: name => ({
      select: (...a) => readQuery(name).select(...a),
      upsert: (payload, opts) => writeQuery(name, "upsert", payload, opts),
      insert: payload => writeQuery(name, "insert", payload),
      update: payload => writeQuery(name, "update", payload),
      delete: () => writeQuery(name, "delete"),
    }),
    channel: () => {
      const ch = { on: (_type, _filter, cb) => { listeners.push(cb); return ch; }, subscribe: () => ch };
      return ch;
    },
  };
  return { client, tables, log, timing: t, now };
}

module.exports = { fakeSupabase, wait };
