/* OPTIONAL cloud engine: Google Gemini (free API key). Used ONLY when the user turns it on in Settings and accepts the privacy notice.
   Photos / label crops are sent to Google when it is on. The API key is the user's own and is stored only in this browser (IndexedDB). */
window.RGGemini = (function () {
  var C = window.RGCore;
  var API = 'https://generativelanguage.googleapis.com/v1beta/models/';

  function toJpeg(canvas, maxSide, q) {
    var k = Math.min(1, maxSide / Math.max(canvas.width, canvas.height)), c = document.createElement('canvas');
    c.width = Math.round(canvas.width * k); c.height = Math.round(canvas.height * k); c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', q || 0.88).split(',')[1];
  }
  function cropCanvas(src, r, maxSide) {
    var px = r.w * 0.06, py = r.h * 0.06, sx = Math.max(0, r.x - px), sy = Math.max(0, r.y - py), sw = Math.min(src.width - sx, r.w + 2 * px), sh = Math.min(src.height - sy, r.h + 2 * py);
    var k = Math.min(1.5, maxSide / Math.max(sw, sh)), c = document.createElement('canvas'); c.width = Math.max(16, Math.round(sw * k)); c.height = Math.max(16, Math.round(sh * k));
    c.getContext('2d').drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height); return c;
  }
  /** Ask Google which models this key can use and pick the best "flash" one (model names change over time). */
  async function resolveModel(cfg) {
    var res = await fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { headers: { 'x-goog-api-key': cfg.key } });
    if (!res.ok) throw new Error('Cannot list models (HTTP ' + res.status + ')');
    var list = (await res.json()).models || [], c = list.filter(function (m) {
      return (m.supportedGenerationMethods || []).indexOf('generateContent') >= 0 && /gemini-[\d.]+-flash/.test(m.name) && !/image|tts|live|audio|embed|thinking|exp|robotics|computer/.test(m.name);
    }).map(function (m) { var n = m.name.replace('models/', ''), v = parseFloat((n.match(/gemini-([\d.]+)/) || [0, 0])[1]); return { n: n, v: v, lite: /lite/.test(n), preview: /preview/.test(n) }; });
    if (!c.length) throw new Error('No Gemini flash model available for this key.');
    c.sort(function (x, y) { return (x.preview - y.preview) || (x.lite - y.lite) || (y.v - x.v); });
    return c[0].n;
  }
  async function call(cfg, parts, schema, retried) {
    var body = { contents: [{ parts: parts }], generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: schema } };
    var res = await fetch(API + encodeURIComponent(cfg.model) + ':generateContent', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': cfg.key }, body: JSON.stringify(body) });
    if (res.status === 404 && !retried) { // model retired: auto-pick a current one and remember it
      cfg.model = await resolveModel(cfg); if (cfg.onModel) cfg.onModel(cfg.model); return call(cfg, parts, schema, true);
    }
    if (!res.ok) {
      var msg = ''; try { msg = (await res.json()).error.message; } catch (e) { /* ignore */ }
      throw new Error('Gemini ' + res.status + (res.status === 429 ? ' (free limit reached, wait a minute)' : '') + (msg ? ': ' + msg.slice(0, 160) : ''));
    }
    var j = await res.json(), t = j.candidates && j.candidates[0] && j.candidates[0].content && j.candidates[0].content.parts;
    if (!t) throw new Error('Gemini returned no answer (blocked or empty).');
    return JSON.parse(t.map(function (p) { return p.text || ''; }).join(''));
  }

  /** Stage 1: individual product boxes -> [{x,y,w,h}] in canvas pixels. hint = user's description of their product boxes. */
  async function detectBoxes(cfg, canvas, hint) {
    var schema = { type: 'ARRAY', items: { type: 'OBJECT', properties: { box_2d: { type: 'ARRAY', items: { type: 'INTEGER' } }, what: { type: 'STRING' }, is_product_box: { type: 'BOOLEAN' } }, required: ['box_2d', 'what', 'is_product_box'] } };
    var prompt = 'This is a warehouse photo. The items to count are PRODUCT BOXES: boxed retail packs / cartons of the same kind of goods' + (hint ? ' (' + hint + ')' : '') + '. ' +
      'List EVERY individual product box that is at least partly visible, one entry per physical box (boxes that touch or are stacked are separate entries). ' +
      'Also list other prominent objects you see that are NOT product boxes (calculator, keyboard, monitor, phone, tape, paper, stickers, labels, barcodes, shelf, hands, tools, bags) with is_product_box=false so they can be excluded. ' +
      'Never return a sticker, label, barcode, logo or hang-tab as a product box. Do not invent hidden boxes. what = 2-4 word description. ' +
      'box_2d = [ymin, xmin, ymax, xmax] normalised to 0-1000 around the whole object.';
    var arr = await call(cfg, [{ text: prompt }, { inline_data: { mime_type: 'image/jpeg', data: toJpeg(canvas, 2000, 0.9) } }], schema), out = [], skipped = [];
    (arr || []).forEach(function (o) {
      var b = o.box_2d; if (!b || b.length !== 4) return;
      var y0 = b[0] / 1000 * canvas.height, x0 = b[1] / 1000 * canvas.width, y1 = b[2] / 1000 * canvas.height, x1 = b[3] / 1000 * canvas.width;
      if (x1 - x0 <= 8 || y1 - y0 <= 8) return;
      if (!o.is_product_box) { skipped.push(o.what || 'object'); return; }
      out.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0, conf: 0.65, engine: 'gemini', what: o.what });
    });
    var kept = C.nms(out, 0.6); kept.skipped = skipped; return kept;
  }

  /** Stage 2: read part number + MRP from box crops (batches). Returns [{part, mrp, readable}] aligned with boxes. */
  async function readLabels(cfg, canvas, boxes, onProgress) {
    var schema = { type: 'ARRAY', items: { type: 'OBJECT', properties: { n: { type: 'INTEGER' }, part_number: { type: 'STRING', nullable: true }, mrp: { type: 'NUMBER', nullable: true }, readable: { type: 'BOOLEAN' } }, required: ['n', 'readable'] } };
    var results = new Array(boxes.length), B = 6;
    for (var s = 0; s < boxes.length; s += B) {
      var chunk = boxes.slice(s, s + B), parts = [{ text: 'Each image below is ONE product box (image number n = 1..' + chunk.length + ' in order). For each, read the printed company PART NUMBER (e.g. M-555, ABC-1234) and the printed MRP price in rupees ' +
        '(label like "MRP", "M.R.P.", "Rs", or the rupee sign; ignore barcodes, batch numbers and dates). Copy exactly what is printed, keep hyphens and leading zeros. ' +
        'If a value is not clearly legible return null for it - NEVER guess. readable=false if the label text cannot be read at all. Return one object per image with its n.' }];
      chunk.forEach(function (b, i) { parts.push({ text: 'Image n=' + (i + 1) }); parts.push({ inline_data: { mime_type: 'image/jpeg', data: toJpeg(cropCanvas(canvas, b, 1100), 1100, 0.9) } }); });
      var arr = await call(cfg, parts, schema);
      (arr || []).forEach(function (o) { var idx = s + (o.n - 1); if (idx >= s && idx < s + chunk.length) results[idx] = { part: o.part_number ? C.normPart(o.part_number) : '', mrp: typeof o.mrp === 'number' && o.mrp > 0 ? o.mrp : null, readable: !!o.readable }; });
      if (onProgress) onProgress(Math.min(boxes.length, s + B), boxes.length);
    }
    return results;
  }

  async function testKey(cfg) {
    var res = await fetch(API + encodeURIComponent(cfg.model), { headers: { 'x-goog-api-key': cfg.key } });
    if (res.status === 404) { var m = await resolveModel(cfg); cfg.model = m; if (cfg.onModel) cfg.onModel(m); return 'Old model name replaced by ' + m; }
    if (!res.ok) throw new Error('HTTP ' + res.status + (res.status === 400 || res.status === 403 ? ' (key not accepted)' : ''));
    return 'Key and model OK';
  }
  return { detectBoxes: detectBoxes, readLabels: readLabels, testKey: testKey };
})();
