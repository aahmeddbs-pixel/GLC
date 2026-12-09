/**
 * Teacher presence for the Out of Class Monitoring Card.
 *
 * HOW TO ADD IT (once):
 *  1. Open the hub's Apps Script project (the same one as Code.gs).
 *  2. Click + next to Files > Script, name it TeacherPresence, and paste this whole file in.
 *     It must be the LAST file in the list (below Code.gs).
 *  3. Deploy > Manage deployments > pencil (edit) > Version: New version > Deploy.
 *     The web app link stays the same, so nothing else changes.
 *
 * It does not change anything in Code.gs: every other request goes straight through.
 * It adds two actions:
 *   oocTPing     : the Out of Class card (teacher link) reports that a teacher has it open,
 *                  their name, grade and lesson, and whether they are live or away.
 *   oocTPresence : the GLC view reads who opened the card today (or on a given day),
 *                  for which lessons, and who is live right now.
 * Live status is kept in the script cache for a few minutes; the day's log
 * (who opened it, first and last time, per lesson) is kept for 14 days in Script Properties.
 */
var __oocTPPost__ = (typeof doPost === 'function') ? doPost : null;

doPost = function (e) {
  var b = null;
  try { b = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (x) {}
  if (b && (b.action === 'oocTPing' || b.action === 'oocTPresence')) {
    var out;
    try { out = tpHandle_(b); } catch (err) { out = { ok: false, error: String(err) }; }
    return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
  }
  if (!__oocTPPost__) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: 'TeacherPresence.gs must be the last file, below Code.gs' }))
      .setMimeType(ContentService.MimeType.JSON);
  }
  return __oocTPPost__(e);
};

var TP_FRESH_MS = 150000;   // no check-in for 2.5 minutes = no longer on the card
var TP_KEEP_DAYS = 14;

function tpToday_() { return Utilities.formatDate(new Date(), 'Asia/Dubai', 'yyyy-MM-dd'); }
function tpNowHM_() { return Utilities.formatDate(new Date(), 'Asia/Dubai', 'HH:mm'); }
function tpHash_(s) { return Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(s), Utilities.Charset.UTF_8)).slice(0, 22); }

/* Who is this link? Uses the card's own sign-in (oocLoad), remembered for 10 minutes. Returns 'teacher', 'glc' or null. */
function tpRole_(k, c) {
  if (!k || (typeof doGet !== 'function' && typeof oocRole_ !== 'function')) return null;
  var h = 'tpa_' + tpHash_(k), hit = c.get(h);
  if (hit === 'x') return null;
  if (hit) return hit;
  var r = null, d = tpToday_();
  if (typeof oocRole_ === 'function') { try { var ro = oocRole_({ k: k }); r = { ok: !!ro, role: ro }; } catch (x) { r = null; } }
  if (!r) try {
    var res = doGet({ parameter: { action: 'oocLoad', k: k, from: d, to: d }, parameters: {} });
    r = JSON.parse(res.getContent());
  } catch (x) { r = null; }
  var role = r && r.ok ? String(r.role || '') : '';
  if (role !== 'teacher' && role !== 'glc') { c.put(h, 'x', 120); return null; }
  c.put(h, role, 600);
  return role;
}

function tpHandle_(b) {
  var c = CacheService.getScriptCache();
  var role = tpRole_(String(b.k || ''), c);
  if (!role) return { ok: false, error: 'Link not valid' };
  var props = PropertiesService.getScriptProperties();

  if (b.action === 'oocTPing') {
    var name = String(b.n || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!name) return { ok: true };
    var id = tpHash_(name.toLowerCase()), st = b.s === 'away' ? 'away' : b.s === 'off' ? 'off' : 'live';
    var g = String(b.g || '').slice(0, 6), p = (b.p === null || b.p === undefined || b.p === '') ? '' : String(+b.p);
    if (st === 'off') c.remove('tpl_' + id);
    else c.put('tpl_' + id, JSON.stringify({ s: st, t: Date.now(), g: g, p: p }), 600);
    var lock = LockService.getScriptLock();
    try { lock.waitLock(5000); } catch (x) { return { ok: true }; }
    try {
      var day = tpToday_(), key = 'tp_' + day, log = {};
      try { log = JSON.parse(props.getProperty(key) || '{}'); } catch (x) { log = {}; }
      var hm = tpNowHM_(), o = log[id] || { n: name, f: hm, ps: {} };
      o.n = name; o.l = hm; if (g) o.g = g;
      if (p !== '' && !o.ps[p]) o.ps[p] = hm;
      log[id] = o;
      props.setProperty(key, JSON.stringify(log));
      if (Math.random() < 0.02) tpClean_(props);
    } finally { lock.releaseLock(); }
    return { ok: true };
  }

  /* oocTPresence: GLC only */
  if (role !== 'glc') return { ok: false, error: 'GLC only' };
  var d = /^\d{4}-\d{2}-\d{2}$/.test(String(b.d || '')) ? String(b.d) : tpToday_();
  var log2 = {};
  try { log2 = JSON.parse(props.getProperty('tp_' + d) || '{}'); } catch (x) { log2 = {}; }
  var ids = Object.keys(log2), live = d === tpToday_() && ids.length ? c.getAll(ids.map(function (i) { return 'tpl_' + i; })) : {}, now = Date.now();
  var list = ids.map(function (i) {
    var o = log2[i], v = live['tpl_' + i], s = 'off';
    if (v) { try { var x = JSON.parse(v); if (now - x.t < TP_FRESH_MS) s = x.s; } catch (y) {} }
    return { n: o.n, g: o.g || '', f: o.f, l: o.l, ps: o.ps || {}, s: s };
  });
  return { ok: true, d: d, list: list };
}

function tpClean_(props) {
  var cut = Utilities.formatDate(new Date(Date.now() - TP_KEEP_DAYS * 864e5), 'Asia/Dubai', 'yyyy-MM-dd');
  props.getKeys().forEach(function (k) { if (/^tp_\d{4}-\d{2}-\d{2}$/.test(k) && k.slice(3) < cut) props.deleteProperty(k); });
}
