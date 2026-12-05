/**
 * GLC presence for the SISD Monitoring Hub.
 *
 * Add this as a NEW file in the hub's Apps Script project (next to Code.gs),
 * keep it BELOW Code.gs in the file list, then Deploy > Manage deployments >
 * edit (pencil) > Version: New version > Deploy. The web app link stays the same.
 *
 * It does not change anything in Code.gs: every other request is passed straight
 * to the hub's own doPost. It adds one action, hubPresence, which records whether
 * a signed-in GLC is live or away (kept for a few minutes in the script cache,
 * nothing is written to the sheet) and gives the super admin the current list.
 */
var __hubDoPost__ = (typeof doPost === 'function') ? doPost : null;

doPost = function (e) {
  var body = null;
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (x) {}
  if (body && body.action === 'hubPresence') {
    var out;
    try { out = presHandle_(body); } catch (err) { out = { ok: false, error: String(err) }; }
    return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
  }
  if (!__hubDoPost__) {
    return ContentService.createTextOutput(JSON.stringify({ ok: false, error: 'Presence.gs must sit below Code.gs' }))
      .setMimeType(ContentService.MimeType.JSON);
  }
  return __hubDoPost__(e);
};

var PRES_FRESH_MS = 150000; // no check-in for 2.5 minutes = not on the platform

function presHandle_(b) {
  var c = CacheService.getScriptCache();
  var me = presWho_(String(b.k || ''), c);
  if (!me) return { ok: false, error: 'Not signed in' };
  var key = 'pr_' + me.id;
  if (b.s === 'off') { c.remove(key); return { ok: true }; }
  c.put(key, JSON.stringify({ s: b.s === 'away' ? 'away' : 'live', t: Date.now() }), 600);
  var out = { ok: true };
  if (me.role === 'super' && b.ids && b.ids.length) {
    var ids = b.ids.slice(0, 300).map(String), got = c.getAll(ids.map(function (i) { return 'pr_' + i; })), now = Date.now();
    out.list = {};
    ids.forEach(function (i) {
      var v = got['pr_' + i]; if (!v) return;
      try { var o = JSON.parse(v); if (now - o.t < PRES_FRESH_MS) out.list[i] = o.s; } catch (x) {}
    });
  }
  return out;
}

/* Checks the password with the hub's own sign-in (hubLogin), remembered for 10 minutes. */
function presWho_(k, c) {
  if (!k || !__hubDoPost__) return null;
  var h = 'au_' + Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, k, Utilities.Charset.UTF_8));
  var hit = c.get(h);
  if (hit === 'x') return null;
  if (hit) { try { return JSON.parse(hit); } catch (x) {} }
  var r = null;
  try {
    var res = __hubDoPost__({ postData: { contents: JSON.stringify({ action: 'hubLogin', k: k }), type: 'text/plain' }, parameter: {}, parameters: {} });
    r = JSON.parse(res.getContent());
  } catch (x) { r = null; }
  var id = (r && r.id != null) ? r.id : (r && r.role === 'super' ? 'super' : null);
  if (!r || !r.ok || id == null) { c.put(h, 'x', 120); return null; }
  var me = { id: String(id), role: r.role || '', name: r.name || '' };
  c.put(h, JSON.stringify(me), 600);
  return me;
}
