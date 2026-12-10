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

/* ======================================================================
 * One student, one record: a student can have more than one id (the G10
 * roster id n…, the class-list id c…, a monitoring-card id k…). Trips saved
 * under any of them now show everywhere: on the view-only (parent) link and
 * on the GLC and teacher views, where every trip is shown under the id the
 * card lists the student by. Today's lessons are also sent to the view-only link.
 * ====================================================================== */
var __oocTPGet__ = (typeof doGet === 'function') ? doGet : null;

doGet = function (e) {
  var p = (e && e.parameter) || {};
  if (!__oocTPGet__) return ContentService.createTextOutput(JSON.stringify({ ok: false, error: 'TeacherPresence.gs must be the last file, below Code.gs' })).setMimeType(ContentService.MimeType.JSON);
  var res = __oocTPGet__(e);
  if (p.action !== 'oocLoad') return res;
  var r; try { r = JSON.parse(res.getContent()); } catch (x) { return res; }
  if (!r || !r.ok) return res;
  try { tpUnify_(r, p); } catch (x) { console.log('OOC unify: ' + x); r.unifyErr = String(x && x.stack || x); }
  return ContentService.createTextOutput(JSON.stringify(r)).setMimeType(ContentService.MimeType.JSON);
};

function tpKey_(name) { name = String(name || ''); return (typeof clsKey_ === 'function') ? clsKey_(name) : name.toLowerCase().replace(/[^a-z]/g, ''); }
function tpNameOf_(sid) { try { return (typeof oocName_ === 'function') ? oocName_(sid) : ''; } catch (x) { return ''; } }

function tpUnify_(r, p) {
  var from = String(p.from || ''), to = String(p.to || ''), today = tpToday_();
  if (r.role !== 'glc' && (!to || to > today)) to = today;
  var cache = {}, keyOf = function (sid) { if (!(sid in cache)) cache[sid] = tpKey_(tpNameOf_(sid)); return cache[sid]; };

  if (r.role === 'parent') {
    var me = keyOf(p.s); r.unifyKey = me; if (!me) return;
    var have = {}; (r.entries || []).forEach(function (x) { have[x.id] = 1; });
    oocRows_().forEach(function (x) {
      if (have[x.id] || x.sid === p.s) return;
      if (from && x.d < from) return; if (to && x.d > to) return;
      if (keyOf(x.sid) !== me) return;
      var o = oocClean_(x); delete o.dev; delete o.uid; o.sid = p.s; r.entries.push(o);
    });
    /* today's lessons (subject, teacher, room) for the view-only link */
    try {
      if (typeof oocActiveToday_ === 'function' && typeof oocLesMap_ === 'function') {
        oocActiveToday_().forEach(function (a) { if (!r.student.les && tpKey_(a.name) === me) r.student.les = oocLesMap_(a, today); });
      }
    } catch (x) {}
    return;
  }

  /* GLC and teacher views: show each trip under the id the card lists the student by */
  var canon = {};
  (r.students || []).forEach(function (s) { var k = tpKey_(s.name); if (k && !canon[k]) canon[k] = s.id; });
  (r.entries || []).forEach(function (x) {
    var k = keyOf(x.sid), c = k && canon[k];
    if (c && c !== x.sid) { x.sid0 = x.sid; x.sid = c; if (r.extra) delete r.extra[x.sid0]; }
  });
}

/* ======================================================================
 * PATTERN HIGHLIGHTS EMAIL TO THE GLC
 * After school on every school day (PAT_TIME), each GLC gets one email for their
 * grade with the patterns found over the last PAT_DAYS school days, from both the
 * Progress Monitoring Cards and the Out of Class card:
 *   - absences in the same subject, and absences overall
 *   - truanting (absence outcome "Truanting"), with subject and lesson
 *   - late arrivals in the same subject
 *   - time out of class (toilet, water, clinic, other) by subject, by lesson, by teacher,
 *     long trips and total minutes; clinic visits
 *   - subjects where several students leave class (grade-wide)
 * The email is sent only when there is at least one pattern, and items with
 * something new today are marked NEW. On Fridays it is sent as the weekly summary.
 * Run patternDigestTest() from the editor to email yourself today's highlights now.
 * ====================================================================== */
var PAT_TIME = '15:40';      // after the last lesson
var PAT_DAYS = 10;           // look back over the last 10 school days (two weeks)
var PAT_START = '2026-12-10';

if (typeof sendReminders === 'function') {
  var __oocTPRem__ = sendReminders;
  sendReminders = function () {
    __oocTPRem__();
    try { patternDigest_(); } catch (px) { console.log('Pattern email: ' + px); }
  };
}

function patDays_(today) {
  var out = [], d = today, guard = 0;
  while (out.length < PAT_DAYS && guard++ < 40) {
    var ok = true; try { ok = (typeof oocSchoolDay_ === 'function') ? oocSchoolDay_(d) : true; } catch (x) {}
    var dow = new Date(d + 'T12:00:00Z').getUTCDay();
    if (ok && dow >= 1 && dow <= 5) out.push(d);
    d = Utilities.formatDate(new Date(new Date(d + 'T12:00:00Z').getTime() - 864e5), 'UTC', 'yyyy-MM-dd');
  }
  return out;
}
function patD_(v) { return v instanceof Date ? Utilities.formatDate(v, TZ, 'yyyy-MM-dd') : String(v || '').slice(0, 10); }
function patLes_(p) { p = +p; return p === 0 ? 'Homeroom' : 'Period ' + p; }
function patDayName_(d) { return Utilities.formatDate(new Date(d + 'T12:00:00Z'), 'UTC', 'EEE d MMM'); }

/* gather every record for every student over the window, keyed by student name */
function patCollect_(days) {
  var inWin = {}; days.forEach(function (d) { inWin[d] = 1; });
  var S = {}, stu = function (name, grade) {
    var k = tpKey_(name); if (!k) return null;
    var s = S[k] || (S[k] = { name: name, grade: '', abs: [], truant: [], late: [], trips: [] });
    if (grade && !s.grade) s.grade = String(grade);
    return s;
  };
  /* 1. Progress Monitoring Cards: the Lessons sheet */
  var cardGrade = {};
  try {
    var cv = cards_().getDataRange().getValues();
    for (var c = 1; c < cv.length; c++) { try { cardGrade[String(cv[c][0])] = cardGrade_(JSON.parse(cv[c][8] || '{}')); } catch (x) {} }
  } catch (x) {}
  try {
    var lv = lessons_().getDataRange().getValues();
    for (var r = 1; r < lv.length; r++) {
      var row = lv[r], d = patD_(row[3]); if (!inWin[d]) continue;
      var cell = {}; try { cell = JSON.parse(row[20] || '{}'); } catch (x) {}
      var s = stu(String(row[1] || ''), cardGrade[String(row[0])]); if (!s) continue;
      var lk = String(row[5] || ''), p = lk === 'Homeroom' ? 0 : +(lk.replace(/\D/g, '') || 0);
      var rec = { d: d, p: p, subj: String(row[6] || ''), teacher: String(row[7] || '') };
      if (cell.absent || row[21] === 'Absent') {
        s.abs.push(rec);
        if (cell.absOut === 'truant' || /truant/i.test(String(row[25] || ''))) s.truant.push(rec);
      } else {
        if (/late/i.test(String(cell.arr || row[8] || ''))) s.late.push(rec);
        if (cell.toilet) s.trips.push(Object.assign({ reason: 'Toilet', mins: tpMins_(cell.out, cell.back) }, rec));
        if (cell.water) s.trips.push(Object.assign({ reason: 'Water', mins: tpMins_(cell.wout, cell.wback) }, rec));
        if (cell.clinic) s.trips.push(Object.assign({ reason: 'Clinic', mins: '' }, rec));
      }
    }
  } catch (x) { console.log('Pattern cards: ' + x); }
  /* 2. Out of Class card (trips recorded on the card itself; ones mirrored from a monitoring card are counted above) */
  try {
    var mon = {}; try { oocMonRows_().forEach(function (e) { var k = tpKey_(e.name); if (k && !mon[k]) mon[k] = e; }); } catch (x) {}
    var TD = {}; try { TD = tdirGet_(); } catch (x) {}
    oocRows_().forEach(function (e) {
      if (e.src === 'card' || /^m/.test(String(e.id)) || !inWin[e.d]) return;
      var name = tpNameOf_(e.sid); if (!name) return;
      var g = ''; try { g = oocSidGrade_(e.sid); } catch (x) {}
      var s = stu(name, g); if (!s) return;
      var L = null; try { L = oocLesMap_(mon[tpKey_(name)], e.d); } catch (x) {}
      var l = (L && L[e.p]) || {};
      s.trips.push({ d: e.d, p: +e.p, subj: l.s || '', teacher: l.t || String(e.teacher || ''), reason: e.reason || 'Other', mins: tpMins_(e.out, e.back) });
    });
  } catch (x) { console.log('Pattern OOC: ' + x); }
  return S;
}
function tpMins_(a, b) { try { var x = toMin_(a), y = toMin_(b); return (x === null || y === null || y < x) ? '' : y - x; } catch (e) { return ''; } }

/* turn one student's records into highlight lines */
function patFind_(s, today) {
  var H = [], isNew = function (list) { return list.some(function (x) { return x.d === today; }); };
  var group = function (list, key) { var m = {}; list.forEach(function (x) { var k = x[key]; if (k === '' || k === undefined || k === null) return; (m[k] = m[k] || []).push(x); }); return m; };
  var when = function (list) { return list.slice().sort(function (a, b) { return a.d < b.d ? -1 : a.d > b.d ? 1 : a.p - b.p; }).map(function (x) { return patDayName_(x.d) + ' ' + patLes_(x.p); }).join(', '); };
  /* truancy */
  if (s.truant.length) H.push({ lvl: 3, nw: isNew(s.truant), t: 'Truanting ' + s.truant.length + ' time' + (s.truant.length > 1 ? 's' : '') + ': ' + s.truant.map(function (x) { return (x.subj || patLes_(x.p)) + ' (' + patDayName_(x.d) + ' ' + patLes_(x.p) + (x.teacher ? ', ' + x.teacher : '') + ')'; }).join('; ') + '.' });
  /* absences */
  var ab = group(s.abs, 'subj');
  Object.keys(ab).forEach(function (sub) { if (ab[sub].length >= 2) H.push({ lvl: 2, nw: isNew(ab[sub]), t: 'Absent from ' + sub + ' ' + ab[sub].length + ' times (' + when(ab[sub]) + ').' }); });
  if (s.abs.length >= 3) { var subs = Object.keys(ab).length; H.push({ lvl: 2, nw: isNew(s.abs), t: s.abs.length + ' lessons missed in total across ' + subs + ' subject' + (subs === 1 ? '' : 's') + '.' }); }
  /* lateness */
  var la = group(s.late, 'subj');
  Object.keys(la).forEach(function (sub) { if (la[sub].length >= 2) H.push({ lvl: 1, nw: isNew(la[sub]), t: 'Late to ' + sub + ' ' + la[sub].length + ' times (' + when(la[sub]) + ').' }); });
  /* out of class */
  var T = s.trips;
  if (T.length) {
    var bySub = group(T, 'subj'), total = T.length, mins = T.reduce(function (a, x) { return a + (+x.mins || 0); }, 0);
    Object.keys(bySub).forEach(function (sub) {
      var n = bySub[sub].length;
      if (n >= 3 || (n >= 2 && total >= 3 && n / total >= 0.5)) {
        var rs = group(bySub[sub], 'reason'), rtxt = Object.keys(rs).map(function (k) { return rs[k].length + ' ' + k.toLowerCase(); }).join(', ');
        var tch = Object.keys(group(bySub[sub], 'teacher'));
        H.push({ lvl: 2, nw: isNew(bySub[sub]), t: 'Out of class in ' + sub + ' ' + n + ' times' + (total > n ? ' (' + Math.round(100 * n / total) + '% of all trips)' : '') + ': ' + rtxt + (tch.length === 1 ? ', always with ' + tch[0] : '') + ' (' + when(bySub[sub]) + ').' });
      }
    });
    var byP = group(T, 'p');
    Object.keys(byP).forEach(function (p) { if (byP[p].length >= 3) { var sb = Object.keys(group(byP[p], 'subj')); H.push({ lvl: 1, nw: isNew(byP[p]), t: 'Leaves class in ' + patLes_(p) + ' ' + byP[p].length + ' times' + (sb.length ? ' (' + sb.join(', ') + ')' : '') + '.' }); } });
    var longT = T.filter(function (x) { return +x.mins >= 10; });
    if (longT.length >= 2) H.push({ lvl: 2, nw: isNew(longT), t: longT.length + ' trips of 10 minutes or more: ' + longT.map(function (x) { return (x.subj || patLes_(x.p)) + ' ' + x.mins + ' min'; }).join(', ') + '.' });
    var cl = T.filter(function (x) { return x.reason === 'Clinic'; });
    if (cl.length >= 2) H.push({ lvl: 2, nw: isNew(cl), t: 'Clinic ' + cl.length + ' times (' + when(cl) + ').' });
    if (total >= 5) H.push({ lvl: 1, nw: isNew(T), t: total + ' times out of class in total' + (mins ? ', ' + mins + ' minutes of learning' : '') + '.' });
  }
  return H.sort(function (a, b) { return b.lvl - a.lvl; });
}

/* ---------- charts: PNG images from the Charts service (shown in the email and in the PDF), with plain HTML bars as a fallback ---------- */
var PAT_COL = { Toilet: '#2563eb', Water: '#0891b2', Clinic: '#dc2626', Other: '#9ca3af', Absent: '#c2410c', Late: '#7c3aed', Trips: '#2563eb' };
function patChart_(kind, title, head, rows, colors, name, w, h) {
  try {
    if (!rows.length) return null;
    var b = Charts.newDataTable().addColumn(Charts.ColumnType.STRING, head[0]);
    for (var c = 1; c < head.length; c++) b.addColumn(Charts.ColumnType.NUMBER, head[c]);
    rows.forEach(function (r) { b.addRow(r); });
    var ch = kind === 'line' ? Charts.newLineChart() : kind === 'col' ? Charts.newColumnChart() : Charts.newBarChart();
    ch = ch.setDataTable(b.build()).setTitle(title).setDimensions(w || 640, h || Math.max(220, 60 + rows.length * 34)).setColors(colors)
      .setLegendPosition(head.length > 2 ? Charts.Position.BOTTOM : Charts.Position.NONE);
    if (kind !== 'line' && head.length > 2) ch = ch.setStacked();
    return ch.build().getAs('image/png').setName(name + '.png');
  } catch (x) { console.log('Chart ' + name + ': ' + x); return null; }
}
/* fallback when a chart image cannot be made: coloured bars drawn with table cells (shows in every mail app) */
function patBarsHtml_(title, rows, color) {
  var max = Math.max.apply(null, rows.map(function (r) { return r[1]; }).concat([1]));
  return '<p style="margin:12px 0 4px;font-weight:bold">' + esc_(title) + '</p><table cellpadding="3" cellspacing="0" style="border-collapse:collapse;font-size:10pt">' +
    rows.map(function (r) { var w = Math.max(4, Math.round(260 * r[1] / max)); return '<tr><td style="padding-right:8px;white-space:nowrap">' + esc_(r[0]) + '</td><td><table cellpadding="0" cellspacing="0"><tr><td width="' + w + '" height="14" bgcolor="' + color + '" style="background:' + color + '">&nbsp;</td><td style="padding-left:6px">' + r[1] + '</td></tr></table></td></tr>'; }).join('') + '</table>';
}
function patImg_(blob, cid, title, rowsForBars, color, H, B) {
  if (blob) { B.inline[cid] = blob; B.pdf.push('<p style="margin:14px 0 4px"><img src="data:image/png;base64,' + Utilities.base64Encode(blob.getBytes()) + '" width="640"></p>'); return '<p style="margin:12px 0 4px"><img src="cid:' + cid + '" width="640" alt="' + esc_(title) + '" style="max-width:100%;border:1px solid #e5e7eb"></p>'; }
  var hb = patBarsHtml_(title, rowsForBars, color); B.pdf.push(hb); return hb;
}

function patBuild_(grade, list, days, today) {
  var rows = [], subjAll = {}, R = ['Toilet', 'Water', 'Clinic', 'Other'];
  var rk = function (r) { return R.indexOf(r) >= 0 ? r : 'Other'; };
  list.forEach(function (s) {
    var H = patFind_(s, today); if (H.length) rows.push({ s: s, H: H });
    s.trips.forEach(function (x) { if (!x.subj) return; var o = subjAll[x.subj] = subjAll[x.subj] || { n: 0, who: {} }; o.n++; o.who[s.name] = 1; });
  });
  var hot = Object.keys(subjAll).filter(function (k) { return Object.keys(subjAll[k].who).length >= 2 && subjAll[k].n >= 3; })
    .sort(function (a, b) { return subjAll[b].n - subjAll[a].n; }).slice(0, 4);
  if (!rows.length && !hot.length) return null;
  rows.sort(function (a, b) { return (b.H[0].lvl - a.H[0].lvl) || (b.H.length - a.H.length); });
  var fri = new Date(today + 'T12:00:00Z').getUTCDay() === 5, nNew = rows.filter(function (r) { return r.H.some(function (h) { return h.nw; }); }).length;
  var span = patDayName_(days[days.length - 1]) + ' to ' + patDayName_(days[0]);
  var subject = (fri ? 'Weekly monitoring patterns' : 'Monitoring patterns') + ', Grade ' + grade + ': ' + rows.length + ' student' + (rows.length === 1 ? '' : 's') + (nNew ? ' (' + nNew + ' with something new today)' : '');

  /* ---- numbers for the tiles and charts (all students on monitoring in the grade) ---- */
  var all = { trips: [], abs: [], truant: [], late: [] };
  list.forEach(function (s) { all.trips = all.trips.concat(s.trips); all.abs = all.abs.concat(s.abs); all.truant = all.truant.concat(s.truant); all.late = all.late.concat(s.late); });
  var mins = all.trips.reduce(function (a, x) { return a + (+x.mins || 0); }, 0);
  var B = { inline: {}, pdf: [] }, tag = grade.replace(/\W/g, '');

  /* chart 1: out of class by subject, split by reason */
  var bySubj = {}; all.trips.forEach(function (x) { var k = x.subj || 'Subject not known'; var o = bySubj[k] = bySubj[k] || { Toilet: 0, Water: 0, Clinic: 0, Other: 0, n: 0 }; o[rk(x.reason)]++; o.n++; });
  var sk = Object.keys(bySubj).sort(function (a, b) { return bySubj[b].n - bySubj[a].n; }).slice(0, 10);
  var c1 = patChart_('bar', 'Time out of class by subject', ['Subject'].concat(R), sk.map(function (k) { return [k].concat(R.map(function (r) { return bySubj[k][r]; })); }), R.map(function (r) { return PAT_COL[r]; }), 'subjects' + tag);
  /* chart 2: day by day: trips out of class and lessons missed */
  var dsc = days.slice().reverse(), dayRows = dsc.map(function (d) { return [patDayName_(d), all.trips.filter(function (x) { return x.d === d; }).length, all.abs.filter(function (x) { return x.d === d; }).length]; });
  var c2 = patChart_('col', 'Day by day over the last ' + days.length + ' school days', ['Day', 'Out of class', 'Lessons missed'], dayRows, [PAT_COL.Trips, PAT_COL.Absent], 'days' + tag, 640, 260);
  /* chart 3: which lesson of the day */
  var slots = []; for (var p = 0; p <= 7; p++) slots.push([patLes_(p).replace('Period ', 'P'), all.trips.filter(function (x) { return +x.p === p; }).length, all.abs.filter(function (x) { return +x.p === p; }).length]);
  var c3 = patChart_('col', 'Which lesson of the day', ['Lesson', 'Out of class', 'Lessons missed'], slots, [PAT_COL.Trips, PAT_COL.Absent], 'slots' + tag, 640, 240);
  /* chart 4: lessons missed by subject */
  var absS = {}; all.abs.forEach(function (x) { var k = x.subj || 'Subject not known'; absS[k] = (absS[k] || 0) + 1; });
  var ak = Object.keys(absS).sort(function (a, b) { return absS[b] - absS[a]; }).slice(0, 10);
  var c4 = ak.length ? patChart_('bar', 'Lessons missed by subject', ['Subject', 'Lessons missed'], ak.map(function (k) { return [k, absS[k]]; }), [PAT_COL.Absent], 'absences' + tag) : null;

  var F = 'font-family:Calibri,Arial,sans-serif;font-size:11pt;color:#1f2937';
  var lvlCol = { 3: '#b91c1c', 2: '#c2410c', 1: '#1d4ed8' }, lvlTxt = { 3: 'URGENT', 2: 'CONCERN', 1: 'WATCH' };
  var tile = function (n, label, col) { return '<td align="center" style="border:1px solid #e5e7eb;border-top:4px solid ' + col + ';padding:8px 10px;width:110px"><div style="font-size:20pt;font-weight:bold;color:' + col + '">' + n + '</div><div style="font-size:9pt;color:#4b5563">' + label + '</div></td><td width="8"></td>'; };
  var tiles = '<table cellpadding="0" cellspacing="0" style="margin:10px 0"><tr>' + tile(rows.length, 'students with patterns', '#8a1c2b') + tile(all.trips.length, 'times out of class', PAT_COL.Trips) + tile(mins, 'minutes of learning lost', '#0f766e') + tile(all.abs.length, 'lessons missed', PAT_COL.Absent) + tile(all.truant.length, 'truanting', '#b91c1c') + '</tr></table>';
  var intro = 'Patterns in Grade ' + esc_(grade) + ' from the monitoring cards and the Out of Class card over the last ' + days.length + ' school days (' + esc_(span) + '). The charts give the quick picture; each student’s details follow. The same report is attached as a PDF.';
  var html = '<div style="' + F + '"><p>Hi ' + esc_(SIGN) + ',</p><p>' + intro + '</p>' + tiles;
  B.pdf.push('<h1 style="color:#8a1c2b;font-size:18pt;margin:0">Monitoring patterns: Grade ' + esc_(grade) + '</h1><p>' + esc_(span) + '</p>' + tiles);
  html += '<h2 style="color:#8a1c2b;font-size:14pt;margin:18px 0 4px">At a glance</h2>';
  B.pdf.push('<h2 style="color:#8a1c2b">At a glance</h2>');
  if (sk.length) html += patImg_(c1, 'subjects' + tag, 'Time out of class by subject', sk.map(function (k) { return [k, bySubj[k].n]; }), PAT_COL.Trips, html, B);
  if (all.trips.length || all.abs.length) html += patImg_(c2, 'days' + tag, 'Day by day', dayRows.map(function (r) { return [r[0], r[1] + r[2]]; }), PAT_COL.Trips, html, B);
  if (all.trips.length || all.abs.length) html += patImg_(c3, 'slots' + tag, 'Which lesson of the day', slots.map(function (r) { return [r[0], r[1] + r[2]]; }), PAT_COL.Trips, html, B);
  if (ak.length) html += patImg_(c4, 'absences' + tag, 'Lessons missed by subject', ak.map(function (k) { return [k, absS[k]]; }), PAT_COL.Absent, html, B);

  var body = 'Hi ' + SIGN + ',\n\nPatterns found in Grade ' + grade + ' over the last ' + days.length + ' school days (' + span + '). The charts are in the email and in the attached PDF.\n\n';
  var sh = '<h2 style="color:#8a1c2b;font-size:14pt;margin:22px 0 4px">Student by student</h2>';
  html += sh; B.pdf.push(sh);
  rows.forEach(function (r, ri) {
    var sx = '<div style="border-top:2px solid #8a1c2b;margin-top:12px;padding-top:6px"><p style="margin:4px 0"><b style="font-size:13pt">' + esc_(r.s.name) + '</b> <span style="color:#6b7280;font-size:10pt">' + r.s.trips.length + ' out of class · ' + r.s.abs.length + ' missed · ' + r.s.late.length + ' late</span></p>' +
      '<table cellpadding="4" cellspacing="0" style="border-collapse:collapse;font-size:11pt">' + r.H.map(function (h) {
        return '<tr><td valign="top" style="padding:4px 10px 4px 0;white-space:nowrap"><span style="background:' + lvlCol[h.lvl] + ';color:#ffffff;font-size:8.5pt;font-weight:bold;padding:2px 8px;border-radius:9px">' + lvlTxt[h.lvl] + '</span></td><td valign="top" style="padding:4px 0">' + (h.nw ? '<b style="color:#15803d">NEW today: </b>' : '') + esc_(h.t) + '</td></tr>'; }).join('') + '</table>';
    html += sx; B.pdf.push(sx);
    /* the student's own chart: out of class by subject */
    var ms = {}; r.s.trips.forEach(function (x) { var k = x.subj || 'Subject not known'; var o = ms[k] = ms[k] || { Toilet: 0, Water: 0, Clinic: 0, Other: 0, n: 0 }; o[rk(x.reason)]++; o.n++; });
    var mk = Object.keys(ms).sort(function (a, b) { return ms[b].n - ms[a].n; });
    if (r.s.trips.length >= 3 && mk.length && ri < 8) {
      var cs = patChart_('bar', r.s.name + ': out of class by subject', ['Subject'].concat(R), mk.map(function (k) { return [k].concat(R.map(function (q) { return ms[k][q]; })); }), R.map(function (q) { return PAT_COL[q]; }), 'stu' + tag + ri, 560);
      html += patImg_(cs, 'stu' + tag + ri, r.s.name + ': out of class by subject', mk.map(function (k) { return [k, ms[k].n]; }), PAT_COL.Trips, html, B);
    }
    html += '</div>'; B.pdf.push('</div>');
    body += r.s.name + '\n' + r.H.map(function (h) { return '  [' + lvlTxt[h.lvl] + ']' + (h.nw ? ' NEW today:' : '') + ' ' + h.t; }).join('\n') + '\n\n';
  });
  if (hot.length) {
    var gx = '<h2 style="color:#8a1c2b;font-size:14pt;margin:22px 0 4px">Across the grade</h2><ul style="margin:4px 0 0 18px;padding:0">' +
      hot.map(function (k) { var w = Object.keys(subjAll[k].who); return '<li style="margin:3px 0">' + esc_(k) + ': ' + subjAll[k].n + ' trips out of class by ' + w.length + ' students (' + esc_(w.join(', ')) + ').</li>'; }).join('') + '</ul>';
    html += gx; B.pdf.push(gx);
    body += 'Across the grade\n' + hot.map(function (k) { return '  ' + k + ': ' + subjAll[k].n + ' trips by ' + Object.keys(subjAll[k].who).length + ' students'; }).join('\n') + '\n\n';
  }
  html += '<table cellpadding="0" cellspacing="0" style="margin:20px 0 8px"><tr><td bgcolor="#8a1c2b" style="background:#8a1c2b;border-radius:6px;padding:10px 18px"><a href="' + HUB_PAGE + '" style="color:#ffffff;text-decoration:none;font-weight:bold;font-family:Calibri,Arial,sans-serif">Open the Monitoring Hub</a></td></tr></table><p>Regards,<br>' + esc_(SIGN) + '</p></div>';
  body += HUB_PAGE + '\n\nRegards,\n' + SIGN;
  var pdf = null;
  try {
    var ph = '<html><head><meta charset="utf-8"></head><body style="font-family:Arial,sans-serif;font-size:10.5pt;color:#1f2937">' + B.pdf.join('') + '<p style="margin-top:18px;color:#6b7280;font-size:9pt">Made ' + Utilities.formatDate(new Date(), TZ, 'd MMM yyyy, HH:mm') + ' from the monitoring cards and the Out of Class card.</p></body></html>';
    pdf = Utilities.newBlob(ph, 'text/html', 'report.html').getAs('application/pdf').setName('Monitoring patterns Grade ' + grade + ' ' + Utilities.formatDate(new Date(), TZ, 'd MMM yyyy') + '.pdf');
  } catch (x) { console.log('Pattern PDF: ' + x); }
  return { subject: subject, html: html, body: body, anyNew: nNew > 0, fri: fri, inline: B.inline, pdf: pdf };
}

function patternDigest_(onlyTo) {
  var props = PropertiesService.getScriptProperties(), today = tpToday_();
  if (!onlyTo) {
    if (today < PAT_START) return 0;
    var ok = true; try { ok = oocSchoolDay_(today); } catch (x) {}
    if (!ok || props.getProperty('PAT_DAY') === today) return 0;
    if (Utilities.formatDate(new Date(), TZ, 'HH:mm') < PAT_TIME) return 0;
    props.setProperty('PAT_DAY', today);
  }
  var days = patDays_(today), S = patCollect_(days), by = {}, sent = 0;
  Object.keys(S).forEach(function (k) { var s = S[k], g = s.grade || '?'; (by[g] = by[g] || []).push(s); });
  Object.keys(by).forEach(function (g) {
    var m = patBuild_(g, by[g], days, today); if (!m) return;
    if (!onlyTo && !m.anyNew && !m.fri) return;           // nothing new today: wait for Friday's weekly summary
    var to = []; try { to = oocGlcFor_(g); } catch (x) {}
    if (!to.length) to = [{ id: '', email: ALERT_TO }];
    if (onlyTo) to = [to[0]];                               // a test goes to you once per grade
    to.forEach(function (x) {
      try {
        if (MailApp.getRemainingDailyQuota() < 1) return; try { signer_({ owner: x.id }); } catch (y) {}
        var o = { to: onlyTo || x.email, subject: (onlyTo ? '[Test] ' : '') + m.subject, body: m.body, htmlBody: m.html, name: SENDER_NAME, replyTo: REPLY_TO };
        if (Object.keys(m.inline).length) o.inlineImages = m.inline;
        if (m.pdf) o.attachments = [m.pdf];
        MailApp.sendEmail(o); sent++;
      } catch (err) { console.log('Pattern email not sent: ' + err); }
    });
  });
  return sent;
}
/* run from the editor: email yourself the highlights now (one email per grade that has patterns) */
function patternDigestTest() { Logger.log(patternDigest_(ALERT_TO) + ' sent'); }
/* run from the editor: see the highlights in the log without sending anything */
function patternPreview() {
  var today = tpToday_(), days = patDays_(today), S = patCollect_(days), by = {};
  Object.keys(S).forEach(function (k) { var s = S[k]; (by[s.grade || '?'] = by[s.grade || '?'] || []).push(s); });
  Object.keys(by).forEach(function (g) { var m = patBuild_(g, by[g], days, today); Logger.log('Grade ' + g + ': ' + (m ? m.subject + '\n' + m.body : 'no patterns')); });
}

/* ======================================================================
 * TEST: Period 8 (15:30–16:30) for the staff demonstration on DEMO_P8.date,
 * for the demonstration student only. On every other day P8 cannot be filled in by teachers.
 * To remove it later, delete this block (trips recorded in it stay in the log).
 * ====================================================================== */
var DEMO_P8 = { date: '2026-12-10', from: '15:30', to: '16:30', who: ''   /* the student's name lives only in the school sheet's script, never on GitHub */, s: 'Demonstration lesson (test)', t: 'Mr Ahmed', r: '311' };
if (typeof OOC_TIMES === 'object' && OOC_TIMES && !OOC_TIMES['8']) OOC_TIMES['8'] = [DEMO_P8.from, DEMO_P8.to];
if (typeof oocOpen_ === 'function') {
  var __oocOpenP8__ = oocOpen_;
  oocOpen_ = function (date, p) { if (+p === 8 && date !== DEMO_P8.date) return false; return __oocOpenP8__(date, p); };
}
if (typeof oocDayEnd_ === 'function') {
  var __oocEndP8__ = oocDayEnd_;
  oocDayEnd_ = function (date, p) { if (+p === 8) return toMin_(DEMO_P8.to); return __oocEndP8__(date, p); };
}
/* add the test lesson to the demonstration student's lessons today, on every view */
function tpDemoLes_(les) { les = les || {}; les[8] = { s: DEMO_P8.s, t: DEMO_P8.t, r: DEMO_P8.r }; return les; }
if (typeof tpUnify_ === 'function') {
  var __tpUnifyP8__ = tpUnify_;
  tpUnify_ = function (r, p) {
    __tpUnifyP8__(r, p);
    if (tpToday_() !== DEMO_P8.date) return;
    var who = tpKey_(DEMO_P8.who);
    if (r.role === 'parent') { if (r.student && tpKey_(r.student.name) === who) r.student.les = tpDemoLes_(r.student.les); return; }
    (r.students || []).forEach(function (s) { if (tpKey_(s.name) === who) s.les = tpDemoLes_(s.les); });
  };
}
