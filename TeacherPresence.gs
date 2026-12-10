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

function patBuild_(grade, list, days, today) {
  var rows = [], subjAll = {};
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
  var F = 'font-family:Calibri,Arial,sans-serif;font-size:11pt;color:#1f2937';
  var lvlCol = { 3: '#b91c1c', 2: '#c2410c', 1: '#1d4ed8' }, lvlTxt = { 3: 'Urgent', 2: 'Concern', 1: 'Watch' };
  var html = '<div style="' + F + '"><p>Hi ' + esc_(SIGN) + ',</p><p>Patterns found in Grade ' + esc_(grade) + ' from the monitoring cards and the Out of Class card over the last ' + days.length + ' school days (' + esc_(span) + '): absences and truancy by subject, late arrivals, and time out of class by subject, lesson and teacher.</p>';
  var body = 'Hi ' + SIGN + ',\n\nPatterns found in Grade ' + grade + ' over the last ' + days.length + ' school days (' + span + ').\n\n';
  rows.forEach(function (r) {
    html += '<div style="border-top:2px solid #8a1c2b;margin-top:14px;padding-top:6px"><p style="margin:4px 0"><b style="font-size:13pt">' + esc_(r.s.name) + '</b></p><ul style="margin:4px 0 0 18px;padding:0">' +
      r.H.map(function (h) { return '<li style="margin:3px 0"><span style="display:inline-block;font-size:9pt;font-weight:bold;color:#fff;background:' + lvlCol[h.lvl] + ';border-radius:8px;padding:0 6px;margin-right:6px">' + lvlTxt[h.lvl] + '</span>' + (h.nw ? '<b style="color:#15803d">NEW today · </b>' : '') + esc_(h.t) + '</li>'; }).join('') + '</ul></div>';
    body += r.s.name + '\n' + r.H.map(function (h) { return '  [' + lvlTxt[h.lvl] + ']' + (h.nw ? ' NEW today:' : '') + ' ' + h.t; }).join('\n') + '\n\n';
  });
  if (hot.length) {
    html += '<div style="border-top:2px solid #8a1c2b;margin-top:14px;padding-top:6px"><p style="margin:4px 0"><b style="font-size:13pt">Across the grade</b></p><ul style="margin:4px 0 0 18px;padding:0">' +
      hot.map(function (k) { var w = Object.keys(subjAll[k].who); return '<li style="margin:3px 0">' + esc_(k) + ': ' + subjAll[k].n + ' trips out of class by ' + w.length + ' students (' + esc_(w.join(', ')) + ').</li>'; }).join('') + '</ul></div>';
    body += 'Across the grade\n' + hot.map(function (k) { return '  ' + k + ': ' + subjAll[k].n + ' trips by ' + Object.keys(subjAll[k].who).length + ' students'; }).join('\n') + '\n\n';
  }
  html += '<p style="margin-top:16px">' + button_(HUB_PAGE, 'Open the Monitoring Hub') + '</p><p>Regards,<br>' + esc_(SIGN) + '</p></div>';
  body += HUB_PAGE + '\n\nRegards,\n' + SIGN;
  return { subject: subject, html: html, body: body, anyNew: nNew > 0, fri: fri };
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
      try { if (MailApp.getRemainingDailyQuota() < 1) return; try { signer_({ owner: x.id }); } catch (y) {}
        mail_(onlyTo || x.email, (onlyTo ? '[Test] ' : '') + m.subject, m.body, m.html); sent++; } catch (err) { console.log('Pattern email not sent: ' + err); }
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
