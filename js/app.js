/* RAJ GROUP SCAN PRODUCT - application controller */
(function () {
  'use strict';
  var C = window.RGCore, DB = window.RGDB, X = window.RGExport, Det = window.RGDetector, Train = window.RGTrain, OCR = window.RGOCR, Cam = window.RGCamera;
  var $ = function (id) { return document.getElementById(id); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };

  /* ---------- i18n (English now; add 'hi' / 'gu' tables to translate) ---------- */
  var LANG = { en: {
    ready: 'Camera Ready', steady: 'Hold Camera Steady', capturing: 'Capturing Image', detecting: 'Detecting Product Boxes', counting: 'Counting Products',
    reading: 'Reading Part Numbers & MRP Stickers', matching: 'Matching Raj Group Product Codes', preparing: 'Preparing Results', verify: 'Verification Required', done: 'Scan Completed',
    noBoxes: 'Unable to count all products confidently. Please capture a clearer photo.',
    closer: 'Product quantity detected. Please capture a closer image to read part numbers and MRP stickers.',
    obstructed: 'Some boxes may be obstructed. Reposition the camera for a complete count.'
  } };
  function t(k) { return (LANG[S.settings.lang] || LANG.en)[k] || LANG.en[k] || k; }

  var S = { mode: 'mrp', settings: { mode: 'auto', conf: 0.6, ocr: true, auto: false, train: true, lang: 'en' }, master: {}, sessions: [], curId: null, scan: null, view: 'home' };

  /* ---------- helpers ---------- */
  var toastT; function toast(m) { var e = $('toast'); e.textContent = m; e.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(function () { e.classList.remove('on'); }, 2600); }
  function fmtMrp(v, part) { if (part === C.COUNT_ONLY) return '—'; return v == null ? '<span class="badge b-warn">MRP NOT DETECTED</span>' : '₹' + Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 }); }
  function fmtTime(ts) { return new Date(ts).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }); }
  function lookupCode(p) { var r = S.master[C.partKey(p)]; return r ? r.code : null; }
  function curSession() { return S.sessions.find(function (s) { return s.id === S.curId; }) || null; }
  function saveSession(s) { return DB.put('sessions', s); }
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }

  function ask(title, fields, ok) {
    return new Promise(function (res) {
      var d = $('dlg'); $('dlgTitle').textContent = title;
      $('dlgBody').innerHTML = fields.map(function (f) {
        if (f.html) return f.html;
        if (f.type === 'select') return '<label>' + esc(f.label) + '</label><select id="f_' + f.id + '">' + f.options.map(function (o) { return '<option value="' + esc(o[0]) + '">' + esc(o[1]) + '</option>'; }).join('') + '</select>';
        return '<label>' + esc(f.label) + '</label><input id="f_' + f.id + '" type="' + (f.type || 'text') + '" value="' + esc(f.value == null ? '' : f.value) + '" placeholder="' + esc(f.placeholder || '') + '" autocomplete="off"' + (f.step ? ' step="' + f.step + '"' : '') + '>';
      }).join('');
      $('dlgOk').textContent = ok || 'OK'; $('dlgCancel').classList.toggle('hidden', ok === false);
      d.onclose = function () {
        if (d.returnValue !== 'ok') return res(null);
        var o = {}; fields.forEach(function (f) { if (f.id) o[f.id] = $('f_' + f.id).value; }); res(o);
      };
      d.returnValue = ''; d.showModal();
    });
  }
  async function confirmBox(title, msg, ok) { return !!(await ask(title, [{ html: '<p>' + esc(msg) + '</p>' }], ok || 'Yes')); }

  /* ---------- navigation ---------- */
  function show(v) {
    S.view = v;
    document.querySelectorAll('.view').forEach(function (e) { e.classList.toggle('on', e.id === 'v-' + v); });
    $('btnBack').classList.toggle('hidden', v === 'home');
    window.scrollTo(0, 0);
    if (v === 'home') refreshHome(); if (v === 'session') renderSession(); if (v === 'history') renderHistory(); if (v === 'master') renderMaster(); if (v === 'settings') renderSettings();
    if (v === 'result') renderResult();
  }

  function refreshHome() {
    var s = curSession(), q = 0;
    if (s) q = C.totalQty(C.mergeRows(s.scans.map(function (x) { return x.groups; })));
    $('homeSessQty').textContent = q; $('homeSessSub').textContent = s ? s.name + ' · ' + s.scans.length + ' scan(s)' : 'No open session';
    $('homeMasterCount').textContent = Object.keys(S.master).length;
    var w = $('homeWarn');
    if (!Object.keys(S.master).length) { w.classList.remove('hidden'); w.textContent = 'Product Master is empty: internal product codes cannot be mapped yet. Import your Excel/CSV in Product Master.'; }
    else w.classList.add('hidden');
  }

  /* ---------- camera screen ---------- */
  var camState = { auto: false, torch: false, busy: false, token: 0 };
  async function openCamera() {
    // over plain http (office computer) the browser blocks the live camera: use the phone's own camera through the file picker
    if (!window.isSecureContext) { $('fileUpload').click(); return; }
    if (S.scan && !S.scan.saved && S.scan.boxes.length && S.view !== 'home' && !(await confirmBox('Discard current scan?', 'The current scan has not been added to a session. Retake and discard it?', 'Discard'))) return;
    $('camera').classList.add('on'); $('camMsg').textContent = 'Requesting camera…';
    $('camHint').textContent = S.mode === 'count' ? 'Saare boxes frame ke andar rakhein, phir peela button dabayein' : 'Har box ka MRP wala side camera ki taraf rakhein, phir peela button dabayein'; camState.auto = S.settings.auto; syncCamButtons();
    try {
      var caps = await Cam.open($('video'));
      $('camMsg').textContent = t('ready') + (S.mode === 'count' ? ' — all boxes inside the frame' : ' — boxes close enough that MRP stickers are readable');
      $('cTorch').classList.toggle('hidden', !caps.torch);
      var z = caps.zoom; $('zoomRow').classList.toggle('hidden', !z);
      if (z) { var zs = $('zoomWrap'); zs.min = z.min; zs.max = z.max; zs.step = z.step; zs.value = z.value; }
      Cam.monitor(function (m) {
        var g = $('guide'); g.classList.toggle('steady', m.steady);
        if (m.sharp < 25 && !m.steady) $('camMsg').textContent = 'Image looks blurred / moving — hold the phone still';
        else if (m.steady) $('camMsg').textContent = camState.auto ? t('steady') + ' (' + Math.min(100, Math.round(m.held / m.need * 100)) + '%)' : 'Steady — tap the yellow button to start LIVE SCAN';
        else $('camMsg').textContent = t('ready') + ' — hold steady';
      }, function () { if (camState.auto) shoot(); }, 1500);
    } catch (e) {
      closeCamera(); toast('Camera unavailable: ' + (e.name === 'NotAllowedError' ? 'permission denied' : e.message));
      var go = await confirmBox('Camera not available', (e.message || e.name) + ' — choose a photo from your device instead?', 'Upload Photo'); if (go) $('fileUpload').click();
    }
  }
  function closeCamera() { camState.token++; camState.busy = false; $('cShot').disabled = false; Cam.close(); $('camera').classList.remove('on'); camState.torch = false; if (document.fullscreenElement) document.exitFullscreen().catch(function () {}); }
  function syncCamButtons() { $('cAuto').classList.toggle('on', camState.auto); $('cTorch').classList.toggle('on', camState.torch); }
  /** Live scan: watch the camera for about 6 seconds, keep the 3 sharpest frames and count all of them. */
  async function shoot() {
    if (camState.busy) return; camState.busy = true; var token = camState.token, best = [], N = 8;
    Cam.stopMonitor(); $('cShot').disabled = true;
    try {
      for (var i = 0; i < N; i++) {
        $('camMsg').textContent = 'LIVE SCAN ' + Math.round((i + 1) / N * 100) + '% — phone ko hilayein nahi';
        await new Promise(function (r) { setTimeout(r, 700); });
        if (token !== camState.token) return; // camera was closed
        var c = Cam.grab(3600); if (!c) continue;
        best.push({ c: c, s: Cam.quality(c).sharpness }); best.sort(function (a, b) { return b.s - a.s; }); best.length = Math.min(best.length, 3);
      }
      if (!best.length) throw new Error('no frames from camera');
      closeCamera(); runScan(best[0].c, best.slice(1).map(function (f) { return f.c; }));
    } catch (e) { toast('Scan failed: ' + e.message); closeCamera(); }
  }
  async function fromFile(file) { if (!file) return; try { closeCamera(); runScan(await Cam.fromFile(file, 3600)); } catch (e) { toast('Cannot read this image: ' + e.message); } }

  /* ---------- scan pipeline ---------- */
  function setStage(k, pct) { $('stage').textContent = t(k); if (pct != null) $('prog').style.width = pct + '%'; }
  function warn(msg, cls) { var d = document.createElement('div'); d.className = 'warn ' + (cls || ''); d.textContent = msg; $('warns').appendChild(d); }

  /** Count every frame and keep the one with the middle count, so one bad frame cannot decide the result. */
  async function detectBest(frames) {
    var res = [];
    for (var i = 0; i < frames.length; i++) {
      if (frames.length > 1) $('stage').textContent = t('detecting') + ' — frame ' + (i + 1) + '/' + frames.length;
      res.push({ det: await Det.detect(frames[i], { mode: S.settings.mode }), canvas: frames[i] });
    }
    var counts = res.map(function (r) { return r.det.boxes.length; }), mid = median(counts), pick = res.find(function (r) { return r.det.boxes.length === mid; });
    pick.counts = counts; return pick;
  }

  /** The app is "office" when it was opened from the office computer's server. */
  async function officeOn() {
    try { var r = await fetch('detect/status', { cache: 'no-store' }); return r.ok && (await r.json()).engine === 'office'; } catch (e) { return false; }
  }
  async function officeDetect(canvas) {
    var k = Math.min(1, 1600 / Math.max(canvas.width, canvas.height)), c = document.createElement('canvas');
    c.width = Math.round(canvas.width * k); c.height = Math.round(canvas.height * k); c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
    var blob = await new Promise(function (res) { c.toBlob(res, 'image/jpeg', 0.9); });
    var r, j;
    for (;;) {
      r = await fetch('detect', { method: 'POST', headers: { 'Content-Type': 'image/jpeg', 'X-Pin': S.settings.officePin || '' }, body: blob, signal: AbortSignal.timeout ? AbortSignal.timeout(120000) : undefined });
      j = await r.json(); if (r.status !== 401) break;
      var v = await ask(S.settings.officePin ? 'PIN galat hai, dobara daalein' : 'Scan PIN daalein', [{ id: 'p', label: 'PIN', type: 'password' }], 'OK');
      if (!v || !v.p.trim()) throw new Error('PIN nahi daala');
      S.settings.officePin = v.p.trim(); saveSettings();
    }
    if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
    return j.boxes.map(function (b) { return { x: b.x * canvas.width, y: b.y * canvas.height, w: b.w * canvas.width, h: b.h * canvas.height, conf: b.conf }; });
  }

  async function runScan(canvas, extra) {
    var sc = S.scan = { mode: S.mode, canvas: canvas, boxes: [], adjustments: [], time: Date.now(), zoom: 1, selected: null, draw: false, stop: false, saved: false, ocrBusy: false, hash: Cam.hash(canvas) };
    show('review'); $('warns').innerHTML = ''; $('sheet').classList.add('hidden'); $('btnStopOcr').classList.add('hidden'); $('btnBatch').classList.toggle('hidden', S.mode === 'count'); $('prog').style.width = '5%';
    setStage('capturing', 8); fitView(); drawAll();
    sc.quality = Cam.quality(canvas);
    if (sc.quality.issues.indexOf('blur') >= 0) warn('The photo looks blurred (sharpness ' + sc.quality.sharpness + '). Retake a steadier photo for reliable counting and OCR.', 'bad');
    if (sc.quality.issues.indexOf('dark') >= 0) warn('The photo is dark. Add light or use the flashlight.');
    if (sc.quality.issues.indexOf('bright') >= 0) warn('The photo is overexposed / glare. Change the angle or lighting.');
    if (sc.quality.issues.indexOf('lowres') >= 0) warn('Low resolution photo (' + canvas.width + '×' + canvas.height + '). Labels may be unreadable.');
    var sc0 = sc;
    setStage('detecting', 15);
    try {
      if (await officeOn()) {
        try {
          $('stage').textContent = 'Office computer box gin raha hai (10–30 second)…'; $('prog').style.width = '40%';
          var found = Det.readingOrder(await officeDetect(canvas));
          if (S.scan !== sc0) return;
          sc.engine = 'office'; sc.experimental = false; $('engineTag').textContent = 'Office computer AI';
          sc.boxes = found.map(function (d, i) { return { id: i + 1, n: i + 1, x: d.x, y: d.y, w: d.w, h: d.h, conf: d.conf, source: 'ai', part: { value: '', src: 'ai' }, mrp: { value: null, src: 'ai' } }; });
          drawAll(); updateLive();
          warn(found.length + ' box mile. Nishaan jaanch lein: galat ho to us par tap karke “Remove box”, chhoot gaya ho to “+ Box mark karein”.', found.length ? 'ok' : 'bad');
          if (sc.mode !== 'count' && S.settings.ocr && found.length) await readAllLabels(sc); else finishScan(sc);
          return;
        } catch (e) { if (S.scan !== sc0) return; warn('Office computer se jawab nahi aaya (' + e.message + '). Haath se mark karein.', 'bad'); }
      }
      // No detector available: do not guess. The user marks each box.
      if ((await Det.status()).engine !== 'onnx') {
        if (S.scan !== sc0) return;
        sc.engine = 'manual'; sc.experimental = false; $('engineTag').textContent = 'Aap gin rahe hain'; setStage('verify', 100); $('stage').textContent = 'Har box mark karein'; updateLive(); drawMode(sc, true);
        warn('Har box par ungli kheench kar chaukor banayein (training ke liye sabse achha), ya sirf tap karein. Galat nishaan par dobara tap karke hatayein. Saare ho jayein to neeche “Continue” dabayein.', 'ok');
        return;
      }
      var pick = await detectBest([canvas].concat(extra || []));
      var det = pick.det; canvas = sc.canvas = pick.canvas; sc.hash = Cam.hash(canvas); sizeCanvas();
      if (pick.counts.length > 1) {
        if (pick.counts.every(function (n) { return n === pick.counts[0]; })) warn('Live scan: all ' + pick.counts.length + ' frames counted ' + pick.counts[0] + '. Still check the numbered boxes.', 'ok');
        else warn('Live scan frames did not agree (' + pick.counts.join(', ') + '). Check every box, or scan again.', 'bad');
      }
      if (S.scan !== sc0) return;
      sc.engine = det.engine; sc.experimental = det.experimental;
      sc.boxes = det.boxes.map(function (d, i) { return { id: i + 1, n: i + 1, x: d.x, y: d.y, w: d.w, h: d.h, conf: d.conf, source: 'ai', split: d.split, part: { value: '', src: 'ai' }, mrp: { value: null, src: 'ai' } }; });
    } catch (e) { warn('Detection failed: ' + e.message, 'bad'); setStage('verify', 100); return; }
    flagOutliers(sc);
    $('engineTag').textContent = det.experimental ? 'Experimental detector' : 'Model: ' + det.engine.replace('onnx:', '');
    setStage('counting', 30); drawAll(); updateLive();
    if (det.experimental) warn('No trained RAJ GROUP box model is installed, so the built-in EXPERIMENTAL detector was used. It is not validated: check every numbered box, and add or remove boxes before confirming.');
    if (!sc.boxes.length) { warn(t('noBoxes'), 'bad'); setStage('verify', 100); return; }
    if (sc.boxes.some(function (b) { return b.split; })) warn('Some touching boxes were split automatically. Verify those boxes (orange).');
    if (sc.mode === 'count') { finishScan(sc); return; }
    if (S.settings.ocr) await readAllLabels(sc); else finishScan(sc);
  }

  function median(a) { a = a.slice().sort(function (x, y) { return x - y; }); return a.length ? a[Math.floor(a.length / 2)] : 0; }
  /** boxes whose size is very different from the typical box are probably not product boxes (calculator, sticker...) */
  function flagOutliers(sc) {
    var act = sc.boxes.filter(function (b) { return !b.removed; }); if (act.length < 3) return;
    var m = median(act.map(function (b) { return b.w * b.h; }));
    act.forEach(function (b) { var r = b.w * b.h / m; b.outlier = r < 0.35 || r > 3; if (b.outlier) b.note = 'Very different size from the other boxes - maybe not a product box'; });
    var n = act.filter(function (b) { return b.outlier; }).length; if (n) warn(n + ' item(s) have a very different size from the rest (orange). Use “Remove odd-sized items” if they are not product boxes.');
  }
  function keepLike(sc, ref) {
    var ra = ref.w * ref.h, rr = ref.w / ref.h, gone = 0;
    sc.boxes.forEach(function (b) { if (b.removed || b === ref) return; var a = b.w * b.h / ra, q = (b.w / b.h) / rr; if (a < 0.5 || a > 2 || q < 0.65 || q > 1.55) { b.removed = true; b.edited = true; gone++; } });
    return gone;
  }
  function drawMode(sc, on) {
    sc.draw = !!on; $('viewBox').classList.toggle('draw', sc.draw);
    $('btnAddBox').textContent = on ? '✔ Marking band karein' : '+ Box mark karein';
  }
  function boxAt(sc, p) {
    var hit = null;
    sc.boxes.forEach(function (b) { if (p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h && (!hit || b.w * b.h < hit.w * hit.h)) hit = b; });
    return hit;
  }
  function addMark(sc, r, rough) {
    var n = sc.boxes.reduce(function (m, b) { return Math.max(m, b.n); }, 0) + 1;
    sc.boxes.push({ id: n, n: n, x: r.x, y: r.y, w: r.w, h: r.h, conf: 1, source: 'manual', rough: !!rough, part: { value: '', src: 'ai' }, mrp: { value: null, src: 'ai' } });
  }
  /** A tap counts one box (size copied from drawn boxes); a tap on a hand-made mark removes it. */
  function tapMark(sc, p) {
    var hit = boxAt(sc, p);
    if (hit && hit.source !== 'manual') { hit.removed = !hit.removed; hit.edited = true; return; }
    if (hit) { sc.boxes.splice(sc.boxes.indexOf(hit), 1); sc.boxes.forEach(function (b, i) { b.id = b.n = i + 1; }); return; }
    var drawn = sc.boxes.filter(function (b) { return !b.removed && !b.rough; }), side = Math.min(sc.canvas.width, sc.canvas.height) * 0.08;
    var w = drawn.length ? median(drawn.map(function (b) { return b.w; })) : side, h = drawn.length ? median(drawn.map(function (b) { return b.h; })) : side;
    addMark(sc, { x: p.x - w / 2, y: p.y - h / 2, w: w, h: h }, true);
  }
  async function readAllLabels(sc) {
    sc.ocrBusy = true; sc.stop = false; $('btnStopOcr').classList.remove('hidden');
    var list = sc.boxes.filter(function (b) { return !b.removed && !b.ocrDone; }), i = 0;
    try {
      setStage('reading', 32); $('stage').textContent = 'Loading OCR engine…'; await OCR.init();
      for (; i < list.length; i++) {
        if (sc.stop || S.scan !== sc) break;
        $('stage').textContent = t('reading') + ' (' + (i + 1) + '/' + list.length + ')'; $('prog').style.width = (35 + 55 * i / list.length) + '%';
        await readOne(sc, list[i]); drawAll(); updateLive();
      }
    } catch (e) { warn('OCR could not run: ' + e.message + '. Counting is still available; enter part numbers manually.', 'bad'); }
    sc.ocrBusy = false; $('btnStopOcr').classList.add('hidden');
    if (S.scan === sc) finishScan(sc, sc.stop);
  }
  async function readOne(sc, b) {
    var r = await OCR.readBox(sc.canvas, b, S.master);
    b.ocrDone = true; b.tooSmall = r.tooSmall; b.rawText = r.text;
    if (b.part.src !== 'manual') b.part = r.part;
    if (b.mrp.src !== 'manual') b.mrp = r.mrp;
    if (b.part.status === 'suggest' && b.part.suggestion) b.note = 'OCR "' + b.part.raw + '" resembles master part ' + b.part.suggestion;
  }
  function finishScan(sc, stopped) {
    setStage('matching', 92); setStage('preparing', 96);
    var act = sc.boxes.filter(function (b) { return !b.removed; }), small = act.filter(function (b) { return b.tooSmall; }).length, low = act.filter(function (b) { return statusOf(b) !== 'ok'; }).length;
    if (stopped) warn('Label reading was stopped. Unread boxes are counted under "PART NOT READ".');
    if (act.length && small / act.length > 0.3) warn(t('closer'));
    if (act.some(function (b) { return b.x < 3 || b.y < 3 || b.x + b.w > sc.canvas.width - 3 || b.y + b.h > sc.canvas.height - 3; })) warn(t('obstructed'));
    if (act.length && low / act.length > 0.35) warn(t('noBoxes'), 'bad');
    setStage(low ? 'verify' : 'done', 100);
  }

  /* ---------- box status ---------- */
  function statusOf(b) {
    if (b.removed) return 'removed';
    if (b.verified) return 'ok';
    var thr = S.scan && S.scan.engine === 'office' && b.source === 'ai' ? 0.35 : S.settings.conf; // office AI scores run much lower
    if (b.outlier) return 'low';
    if (S.scan && S.scan.mode === 'count') return b.conf >= thr && !b.split ? 'ok' : 'low';
    if (!b.ocrDone && b.part.src !== 'manual') return b.conf >= thr && !b.split ? 'ok' : 'low';
    if (b.part.src === 'manual' && b.part.value) return b.conf >= thr || b.source === 'manual' ? 'ok' : 'low';
    if (b.ocrDone && !b.part.value && b.mrp.value == null) return 'bad';
    if (b.conf < thr) return 'low';
    var p = b.part;
    if (p.status === 'ok') return (b.mrp.value != null && b.mrp.conf < 0.5) ? 'low' : 'ok';
    if (p.status === 'unmapped' && !Object.keys(S.master).length && p.conf >= 0.8) return 'ok';
    return 'low';
  }
  var COL = { ok: '#1fb85a', low: '#f0900a', bad: '#d92d2d', removed: '#8a94a6' };

  /* ---------- review canvas ---------- */
  function fitView() { sizeCanvas(); }
  function sizeCanvas() {
    var sc = S.scan, box = $('viewBox'), cv = $('cv'); if (!sc) return;
    var cssW = Math.max(240, box.clientWidth * sc.zoom), dpr = Math.min(window.devicePixelRatio || 1, 2), k = cssW / sc.canvas.width;
    cv.style.width = cssW + 'px'; cv.style.height = (sc.canvas.height * k) + 'px';
    cv.width = Math.min(4000, Math.round(cssW * dpr)); cv.height = Math.round(cv.width * sc.canvas.height / sc.canvas.width); sc.k = cv.width / sc.canvas.width;
  }
  function drawAll() {
    var sc = S.scan; if (!sc) return; var cv = $('cv'), g = cv.getContext('2d'); if (!sc.k) sizeCanvas();
    g.clearRect(0, 0, cv.width, cv.height); g.drawImage(sc.canvas, 0, 0, cv.width, cv.height);
    var k = sc.k, fs = Math.max(12, Math.min(26, cv.width / 50));
    sc.boxes.forEach(function (b) {
      var st = statusOf(b), col = COL[st]; g.lineWidth = (b === sc.selected ? 5 : 3) * Math.max(1, cv.width / 1000); g.strokeStyle = col; g.setLineDash(st === 'removed' ? [8, 6] : []);
      g.strokeRect(b.x * k, b.y * k, b.w * k, b.h * k); g.setLineDash([]);
      var label = String(b.n).padStart(2, '0'); g.font = 'bold ' + fs + 'px sans-serif'; var tw = g.measureText(label).width + 8;
      g.fillStyle = col; g.fillRect(b.x * k, b.y * k, tw, fs + 6); g.fillStyle = '#fff'; g.fillText(label, b.x * k + 4, b.y * k + fs);
    });
    if (sc.rubber) { g.strokeStyle = '#f5b800'; g.lineWidth = 3; g.setLineDash([6, 4]); g.strokeRect(sc.rubber.x * k, sc.rubber.y * k, sc.rubber.w * k, sc.rubber.h * k); g.setLineDash([]); }
  }
  function updateLive() {
    var sc = S.scan; if (!sc) return; var act = sc.boxes.filter(function (b) { return !b.removed; });
    $('liveCount').textContent = act.length; $('liveLow').textContent = act.filter(function (b) { return statusOf(b) !== 'ok'; }).length;
  }
  function imgPoint(ev) { var r = $('cv').getBoundingClientRect(), sc = S.scan; return { x: (ev.clientX - r.left) / r.width * sc.canvas.width, y: (ev.clientY - r.top) / r.height * sc.canvas.height }; }
  function setupCanvas() {
    var cv = $('cv'), start = null;
    cv.addEventListener('click', function (ev) {
      var sc = S.scan; if (!sc || sc.draw) return;
      sc.selected = boxAt(sc, imgPoint(ev)); drawAll(); renderSheet();
    });
    cv.addEventListener('pointerdown', function (ev) { if (!S.scan || !S.scan.draw) return; cv.setPointerCapture(ev.pointerId); start = imgPoint(ev); S.scan.rubber = { x: start.x, y: start.y, w: 0, h: 0 }; });
    cv.addEventListener('pointermove', function (ev) { if (!start) return; var p = imgPoint(ev); S.scan.rubber = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) }; drawAll(); });
    cv.addEventListener('pointerup', function () {
      if (!start) return; var sc = S.scan, r = sc.rubber, p = start; start = null; sc.rubber = null;
      if (sc.saved || sc.ocrBusy) { drawAll(); return toast(sc.saved ? 'Scan pehle hi save ho chuka hai' : 'Label reading chal rahi hai'); }
      var small = Math.max(12, sc.canvas.width * 0.025);
      if (!r || r.w < small || r.h < small) tapMark(sc, p); else addMark(sc, r, false);
      sc.selected = null; drawAll(); updateLive(); renderSheet();
    });
    cv.addEventListener('pointercancel', function () { start = null; if (S.scan) { S.scan.rubber = null; drawAll(); } });
  }

  function renderSheet() {
    var sc = S.scan, b = sc && sc.selected, sh = $('sheet'); if (!b) { sh.classList.add('hidden'); return; }
    sh.classList.remove('hidden'); var st = statusOf(b);
    var chips = '';
    if (b.part.suggestion) chips += '<button class="btn sm ghost" data-use="' + esc(b.part.suggestion) + '">Use master part ' + esc(b.part.suggestion) + '</button> ';
    (b.part.options || []).forEach(function (o) { chips += '<button class="btn sm ghost" data-use="' + esc(o) + '">' + esc(o) + '</button> '; });
    (b.part.alternatives || []).forEach(function (o) { chips += '<button class="btn sm ghost" data-use="' + esc(o) + '">' + esc(o) + '</button> '; });
    var cnt = sc.mode === 'count';
    sh.innerHTML = '<div class="row sp"><b>Box ' + String(b.n).padStart(2, '0') + ' <span class="badge ' + (st === 'ok' ? 'b-ok' : st === 'bad' ? 'b-bad' : 'b-warn') + '">' + (b.removed ? 'REMOVED' : st === 'ok' ? 'OK' : st === 'bad' ? 'UNREADABLE' : 'VERIFY') + '</span>' + (b.source === 'manual' ? ' <span class="badge b-info">manual</span>' : '') + '</b><button class="btn sm ghost" id="shClose">✕</button></div>' +
      '<div class="muted">Detection ' + Math.round(b.conf * 100) + '%' + (b.part.conf != null && b.part.value ? ' · part OCR ' + Math.round(b.part.conf * 100) + '%' : '') + (b.tooSmall ? ' · label too small — take a closer photo' : '') + (b.note ? '<br>' + esc(b.note) : '') + '</div>' +
      (cnt ? '' : '<div class="row"><div style="flex:2;min-width:140px"><label>Company Part Number</label><input id="shPart" value="' + esc(b.part.value) + '"></div><div style="flex:1;min-width:100px"><label>MRP ₹</label><input id="shMrp" inputmode="decimal" value="' + (b.mrp.value == null ? '' : b.mrp.value) + '"></div></div>') +
      (chips && !cnt ? '<div style="margin-top:6px">' + chips + '</div>' : '') +
      '<div class="row" style="margin-top:8px"><button class="btn sm gold" id="shLike">Keep only boxes like this</button><button class="btn sm" id="shApply">Save &amp; mark verified</button><button class="btn sm ghost" id="shReread">Re-read label</button><button class="btn sm ' + (b.removed ? 'ghost' : 'red') + '" id="shRemove">' + (b.removed ? 'Restore box' : 'Remove box') + '</button></div>';
    $('shClose').onclick = function () { sc.selected = null; drawAll(); renderSheet(); };
    sh.querySelectorAll('[data-use]').forEach(function (e) { e.onclick = function () { $('shPart').value = e.dataset.use; }; });
    $('shLike').onclick = async function () { var n = sc.boxes.filter(function (x) { if (x.removed || x === b) return false; var a = x.w * x.h / (b.w * b.h), q = (x.w / x.h) / (b.w / b.h); return a < 0.5 || a > 2 || q < 0.65 || q > 1.55; }).length; if (!n) return toast('All other boxes already look like this one'); if (!(await confirmBox('Keep only boxes like this', n + ' item(s) with a different size/shape will be removed (you can restore them by tapping them). Continue?', 'Remove ' + n))) return; keepLike(sc, b); drawAll(); updateLive(); renderSheet(); };
    if (cnt) { $('shApply').remove(); $('shReread').remove(); }
    else $('shApply').onclick = function () {
      var pv = C.normPart($('shPart').value), mv = $('shMrp').value.trim(), mn = mv === '' ? null : C.toNumber(mv);
      if (mv !== '' && (mn == null || mn <= 0)) { toast('Enter MRP as a number'); return; }
      if (pv !== (b.part.value || '')) b.part = { value: pv, conf: 1, src: 'manual', status: 'manual' }; else if (pv) b.part.src = b.part.src === 'ai' ? 'manual' : b.part.src;
      if (mn !== b.mrp.value) b.mrp = { value: mn, conf: 1, src: 'manual' };
      b.verified = true; b.edited = true; drawAll(); updateLive(); renderSheet(); toast('Box ' + b.n + ' saved');
    };
    $('shRemove').onclick = function () { b.removed = !b.removed; b.edited = true; drawAll(); updateLive(); renderSheet(); };
    if (!cnt) $('shReread').onclick = async function () {
      $('shReread').disabled = true; $('shReread').textContent = 'Reading…';
      try { await OCR.init(); b.part = { value: '', src: 'ai' }; b.mrp = { value: null, src: 'ai' }; b.verified = false; await readOne(sc, b); } catch (e) { toast('OCR failed: ' + e.message); }
      drawAll(); updateLive(); renderSheet();
    };
  }

  /* ---------- result ---------- */
  /** Boxes hidden behind cannot be seen by a camera: the user enters how many deep the stack is. */
  function allAdjustments(sc) {
    var d = sc.depth || 1; if (d < 2) return sc.adjustments;
    return sc.adjustments.concat(C.groupBoxes(sc.boxes, [], lookupCode, sc.mode === 'count').map(function (r) { return { part: r.part, mrp: r.mrp, delta: r.qty * (d - 1), reason: d + ' deep (entered by user, back boxes not seen)' }; }));
  }
  function currentRows() { var sc = S.scan; return C.groupBoxes(sc.boxes, allAdjustments(sc), lookupCode, sc.mode === 'count'); }
  function pendingCount(sc) { return sc.boxes.filter(function (b) { var s = statusOf(b); return s === 'low' || s === 'bad'; }).length; }
  function renderResult() {
    var sc = S.scan; if (!sc) return show('home');
    var rows = currentRows(), total = C.totalQty(rows), act = sc.boxes.filter(function (b) { return !b.removed; });
    var parts = {}; rows.forEach(function (r) { if (r.part !== C.NO_PART) parts[r.part] = 1; });
    var unread = act.filter(function (b) { return !b.part.value; }).length, pend = pendingCount(sc), edits = sc.boxes.some(function (b) { return b.edited || b.removed; }) || sc.adjustments.length;
    $('rTotal').textContent = total; $('rParts').textContent = Object.keys(parts).length; $('rGroups').textContent = rows.length; $('rUnread').textContent = unread; $('rVerify').textContent = pend;
    if (sc.mode === 'count') { $('rParts').textContent = '—'; $('rGroups').textContent = '—'; $('rUnread').textContent = '—'; }
    $('rTime').textContent = fmtTime(sc.time);
    $('rDepth').value = sc.depth || 1; $('rDepth').disabled = sc.saved;
    $('rFront').textContent = act.length + ' front × ' + (sc.depth || 1) + ' deep';
    $('rStatus').textContent = sc.saved ? 'Confirmed & added to session' : pend ? 'Verification required' : edits ? 'Ready to confirm (includes manual corrections)' : 'Ready to confirm (AI result, no flags)';
    var w = $('rWarns'); w.innerHTML = '';
    function rw(m, c) { w.insertAdjacentHTML('beforeend', '<div class="warn ' + (c || '') + '">' + esc(m) + '</div>'); }
    if (pend) rw(pend + ' box(es) still need verification. Open Edit Result and check orange/red boxes.');
    if (sc.experimental) rw('Counted with the experimental detector — not a validated count.', 'bad');
    if (unread && sc.mode !== 'count') rw(unread + ' box(es) have no readable part number.');
    if (sc.adjustments.length) rw('Manual quantity adjustments applied: ' + sc.adjustments.map(function (a) { return (a.delta > 0 ? '+' : '') + a.delta + ' (' + a.part + ': ' + a.reason + ')'; }).join('; '));
    $('rBody').innerHTML = rows.map(function (r, i) {
      return '<tr><td><b>' + esc(r.part) + '</b>' + (r.manualEdits ? '<span class="badge b-info">edited</span>' : '') + (r.adjusted ? '<span class="badge b-warn">adj ' + (r.adjusted > 0 ? '+' : '') + r.adjusted + '</span>' : '') + '</td>' +
        '<td>' + ((r.part === C.NO_PART || r.part === C.COUNT_ONLY) ? '—' : r.code ? esc(r.code) : '<span class="badge b-warn">PRODUCT CODE NOT MAPPED</span> <button class="btn sm ghost" data-map="' + i + '">Map</button>') + '</td>' +
        '<td class="q">' + r.qty + ' <button class="btn sm ghost" data-adj="' + i + '" title="Adjust quantity">±</button></td><td class="n">' + fmtMrp(r.mrp, r.part) + '</td></tr>';
    }).join('') + '<tr class="tot"><td>TOTAL</td><td></td><td class="q">' + total + '</td><td></td></tr>';
    document.querySelectorAll('[data-map]').forEach(function (e) { e.onclick = function () { mapProduct(rows[+e.dataset.map].part); }; });
    document.querySelectorAll('[data-adj]').forEach(function (e) { e.onclick = function () { adjust(rows[+e.dataset.adj]); }; });
    $('btnConfirm').disabled = sc.saved || !rows.length; $('btnConfirm').textContent = sc.saved ? 'Added to session ✓' : 'Confirm Scan';
    $('btnAddSess').disabled = sc.saved || !rows.length;
  }
  async function adjust(row) {
    var v = await ask('Adjust quantity: ' + row.part + (row.mrp != null ? ' @ ₹' + row.mrp : ''), [{ id: 'd', label: 'Change (+ or −)', type: 'number', value: '1', step: '1' }, { id: 'r', label: 'Reason (required, recorded)', placeholder: 'e.g. 2 boxes hidden behind stack' }], 'Apply');
    if (!v) return; var d = parseInt(v.d, 10); if (!d || !v.r.trim()) { toast('Enter a non-zero change and a reason'); return; }
    S.scan.adjustments.push({ part: row.part, mrp: row.mrp, delta: d, reason: v.r.trim().slice(0, 200) }); renderResult();
  }
  async function mapProduct(part) {
    var v = await ask('Map ' + part + ' to a Raj Group product code', [{ id: 'c', label: 'Raj Group Product Code (text)' }, { id: 'n', label: 'Product name (optional)' }], 'Save mapping');
    if (!v || !v.c.trim()) return; await upsertMaster({ part: C.normPart(part), code: v.c.trim(), name: v.n.trim(), refMrp: null }); toast('Mapped'); renderResult();
  }

  /* ---------- confirm / sessions ---------- */
  function auditNotes(sc) { var n = []; allAdjustments(sc).forEach(function (a) { n.push('Adj ' + a.delta + ' (' + a.part + '): ' + a.reason); }); return n; }
  async function confirmScan() {
    var sc = S.scan; if (!sc || sc.saved) return;
    var rows = currentRows(); if (!rows.length) return toast('Nothing to confirm');
    var pend = pendingCount(sc);
    if (pend && !(await confirmBox('Unverified boxes', pend + ' box(es) are still orange/red. Confirm the scan anyway? They will be recorded as unverified.', 'Confirm anyway'))) return;
    var s = curSession();
    if (s) { var dup = s.scans.find(function (x) { return C.hammingHex(x.hash, sc.hash) <= 3; });
      if (dup && !(await confirmBox('Possible duplicate scan', 'This photo looks almost identical to scan #' + (s.scans.indexOf(dup) + 1) + ' (' + fmtTime(dup.time) + '). Identical photos are not always duplicate stock — add it anyway?', 'Add anyway'))) return; }
    if (!s) { s = { id: uid(), name: 'Session ' + X.stamp().replace('_', ' '), created: Date.now(), closed: false, scans: [] }; S.sessions.unshift(s); S.curId = s.id; await DB.put('kv', s.id, 'curId'); }
    var th = document.createElement('canvas'), k = 360 / sc.canvas.width; th.width = 360; th.height = Math.round(sc.canvas.height * k); th.getContext('2d').drawImage(sc.canvas, 0, 0, th.width, th.height);
    s.scans.push({ id: uid(), time: sc.time, groups: rows, total: C.totalQty(rows), hash: sc.hash, thumb: th.toDataURL('image/jpeg', 0.6), engine: sc.engine, experimental: !!sc.experimental, pending: pend, adjustments: allAdjustments(sc).slice(), notes: auditNotes(sc),
      boxes: sc.boxes.map(function (b) { return { n: b.n, part: b.part.value || '', mrp: b.mrp.value, removed: !!b.removed, source: b.source, edited: !!b.edited, verified: !!b.verified, status: statusOf(b), conf: Math.round(b.conf * 100) / 100, rect: [Math.round(b.x), Math.round(b.y), Math.round(b.w), Math.round(b.h)] }; }) });
    await saveSession(s); sc.saved = true; drawMode(sc, false);
    try { await saveTraining(sc); } catch (e) { toast('Training photo save nahi hua: ' + e.message); } toast('Scan added to “' + s.name + '”'); renderResult();
  }
  /** Keep a scan for training only when every counted box was drawn by hand (taps are too rough). */
  async function saveTraining(sc) {
    var act = sc.boxes.filter(function (b) { return !b.removed; });
    if (!S.settings.train || (sc.engine !== 'manual' && sc.engine !== 'office') || !act.length || sc.adjustments.length || act.some(function (b) { return b.rough; })) return;
    var k = Math.min(1, 1280 / Math.max(sc.canvas.width, sc.canvas.height)), c = document.createElement('canvas');
    c.width = Math.round(sc.canvas.width * k); c.height = Math.round(sc.canvas.height * k); c.getContext('2d').drawImage(sc.canvas, 0, 0, c.width, c.height);
    await DB.put('train', { id: uid(), jpeg: c.toDataURL('image/jpeg', 0.85), label: Train.labels(act, sc.canvas.width, sc.canvas.height) });
  }
  async function renderTrain() { $('trainCount').textContent = (await DB.all('train')).length; $('setTrain').checked = S.settings.train; }
  function sessionRows(s) { return C.mergeRows(s.scans.map(function (x) { return x.groups; })); }
  function sessionMeta(s) {
    var rows = sessionRows(s), audit = [];
    s.scans.forEach(function (sc, i) { sc.groups.forEach(function (g) { audit.push({ n: i + 1, time: fmtTime(sc.time), part: g.part, mrp: g.mrp, qty: g.qty, edits: g.manualEdits || 0, adjusted: g.adjusted || 0, notes: (sc.experimental ? 'Experimental detector. ' : '') + (sc.pending ? sc.pending + ' unverified box(es). ' : '') + (sc.notes || []).join('; ') }); }); });
    return { rows: rows, meta: { audit: audit, lines: [['Session', s.name], ['Started', fmtTime(s.created)], ['Scans', s.scans.length], ['Total quantity', C.totalQty(rows)], ['Part numbers', new Set(rows.map(function (r) { return r.part; })).size], ['Unmapped products', rows.filter(function (r) { return !r.code; }).length], ['Rows with MRP not detected', rows.filter(function (r) { return r.mrp == null; }).length], ['Notes', 'Counts are AI-assisted; scans with unverified boxes or manual adjustments are listed on the Audit sheet.'], ['Exported', fmtTime(Date.now())]] } };
  }
  function renderSession() {
    var s = curSession(); $('sessEmpty').classList.toggle('hidden', !!s); $('sessBox').classList.toggle('hidden', !s); if (!s) return;
    var rows = sessionRows(s); $('sName').textContent = s.name; $('sSub').textContent = 'Started ' + fmtTime(s.created) + ' · ' + s.scans.length + ' scan(s)'; $('sTotal').textContent = C.totalQty(rows);
    $('sBody').innerHTML = rows.map(function (r) { return '<tr><td><b>' + esc(r.part) + '</b></td><td>' + (r.code ? esc(r.code) : (r.part === C.NO_PART || r.part === C.COUNT_ONLY) ? '—' : '<span class="badge b-warn">PRODUCT CODE NOT MAPPED</span>') + '</td><td class="q">' + r.qty + '</td><td class="n">' + fmtMrp(r.mrp, r.part) + '</td></tr>'; }).join('') + '<tr class="tot"><td>TOTAL</td><td></td><td class="q">' + C.totalQty(rows) + '</td><td></td></tr>';
    $('sScans').innerHTML = s.scans.length ? s.scans.map(function (sc, i) { return '<div class="scanitem"><img src="' + esc(sc.thumb) + '" width="64" height="48" style="object-fit:cover;border-radius:6px" alt=""><div class="grow"><b>Scan ' + (i + 1) + ' · ' + sc.total + ' pcs</b>' + (sc.pending ? ' <span class="badge b-warn">' + sc.pending + ' unverified</span>' : '') + (sc.experimental ? ' <span class="badge b-warn">experimental</span>' : '') + '<div class="muted">' + fmtTime(sc.time) + ' · ' + esc(sc.groups.map(function (g) { return g.part + '×' + g.qty; }).join(', ')).slice(0, 90) + '</div></div><button class="btn sm ghost" data-del="' + i + '">Delete</button></div>'; }).join('') : '<span class="muted">No scans yet.</span>';
    document.querySelectorAll('[data-del]').forEach(function (e) { e.onclick = async function () { if (await confirmBox('Delete scan', 'Delete scan ' + (+e.dataset.del + 1) + ' from this session?', 'Delete')) { s.scans.splice(+e.dataset.del, 1); await saveSession(s); renderSession(); } }; });
  }
  async function newSession() {
    var s = { id: uid(), name: 'Session ' + X.stamp().replace('_', ' '), created: Date.now(), closed: false, scans: [] }; S.sessions.unshift(s); S.curId = s.id; await saveSession(s); await DB.put('kv', s.id, 'curId'); renderSession(); refreshHome(); toast('New session started');
  }
  function renderHistory() {
    $('histList').innerHTML = S.sessions.length ? S.sessions.map(function (s) { var rows = sessionRows(s); return '<div class="card"><div class="row sp"><div><b>' + esc(s.name) + '</b> ' + (s.id === S.curId ? '<span class="badge b-ok">open</span>' : '<span class="badge b-info">closed</span>') + '<div class="muted">' + fmtTime(s.created) + ' · ' + s.scans.length + ' scan(s) · ' + C.totalQty(rows) + ' pcs</div></div><div class="row"><button class="btn sm" data-cont="' + s.id + '">' + (s.id === S.curId ? 'View' : 'Continue') + '</button><button class="btn sm alt" data-exp="' + s.id + '">Excel</button><button class="btn sm ghost" data-rm="' + s.id + '">Delete</button></div></div></div>'; }).join('') : '<div class="card muted">No sessions yet. Confirm a scan to start one.</div>';
    function byId(id) { return S.sessions.find(function (s) { return s.id === id; }); }
    document.querySelectorAll('[data-cont]').forEach(function (e) { e.onclick = async function () { S.curId = e.dataset.cont; await DB.put('kv', S.curId, 'curId'); show('session'); }; });
    document.querySelectorAll('[data-exp]').forEach(function (e) { e.onclick = function () { var m = sessionMeta(byId(e.dataset.exp)); X.xlsx(m.rows, m.meta); }; });
    document.querySelectorAll('[data-rm]').forEach(function (e) { e.onclick = async function () { if (await confirmBox('Delete session', 'Permanently delete this session and its scans from this device?', 'Delete')) { await DB.del('sessions', e.dataset.rm); S.sessions = S.sessions.filter(function (s) { return s.id !== e.dataset.rm; }); if (S.curId === e.dataset.rm) { S.curId = null; await DB.del('kv', 'curId'); } renderHistory(); } }; });
  }

  /* ---------- product master ---------- */
  async function upsertMaster(r) { var rec = { key: C.partKey(r.part), part: C.normPart(r.part), code: String(r.code).trim(), name: r.name || '', refMrp: r.refMrp == null ? null : r.refMrp }; await DB.put('master', rec); S.master[rec.key] = rec; }
  function renderMaster() {
    var q = $('mSearch').value.trim().toLowerCase(), all = Object.keys(S.master).map(function (k) { return S.master[k]; }).sort(function (a, b) { return a.part < b.part ? -1 : 1; });
    $('mCount').textContent = '(' + all.length + ' mapped)';
    var list = all.filter(function (r) { return !q || (r.part + ' ' + r.code + ' ' + r.name).toLowerCase().indexOf(q) >= 0; }).slice(0, 300);
    $('mBody').innerHTML = list.map(function (r) { return '<tr><td><b>' + esc(r.part) + '</b></td><td>' + esc(r.code) + '</td><td>' + esc(r.name) + '</td><td class="n">' + (r.refMrp == null ? '' : r.refMrp) + '</td><td style="white-space:nowrap"><button class="btn sm ghost" data-e="' + esc(r.key) + '">Edit</button> <button class="btn sm ghost" data-d="' + esc(r.key) + '">✕</button></td></tr>'; }).join('') || '<tr><td colspan="5" class="muted">No products' + (q ? ' match' : ' yet — import your Excel / CSV') + '.</td></tr>';
    var byCode = {}; all.forEach(function (r) { (byCode[r.code] = byCode[r.code] || []).push(r.part); });
    var shared = Object.keys(byCode).filter(function (c) { return byCode[c].length > 1; });
    if (shared.length && !$('mReport').dataset.keep) $('mReport').innerHTML = '<div class="warn">Possible conflicts — the same Raj Group code is used for several part numbers: ' + shared.slice(0, 5).map(function (c) { return esc(c) + ' ← ' + esc(byCode[c].join(', ')); }).join('; ') + (shared.length > 5 ? ' …' : '') + '</div>';
    document.querySelectorAll('[data-e]').forEach(function (e) { e.onclick = function () { editMaster(S.master[e.dataset.e]); }; });
    document.querySelectorAll('[data-d]').forEach(function (e) { e.onclick = async function () { if (await confirmBox('Delete product', 'Remove ' + S.master[e.dataset.d].part + ' from the Product Master?', 'Delete')) { await DB.del('master', e.dataset.d); delete S.master[e.dataset.d]; renderMaster(); } }; });
  }
  async function editMaster(r) {
    var v = await ask(r ? 'Edit product' : 'Add product', [{ id: 'p', label: 'Company Part Number', value: r ? r.part : '' }, { id: 'c', label: 'Raj Group Product Code', value: r ? r.code : '' }, { id: 'n', label: 'Product Name', value: r ? r.name : '' }, { id: 'm', label: 'Reference MRP (optional)', value: r && r.refMrp != null ? r.refMrp : '', type: 'number', step: '0.01' }], 'Save');
    if (!v) return; var part = C.normPart(v.p), code = v.c.trim(); if (!part || !code) return toast('Part number and code are required');
    var key = C.partKey(part); if ((!r || r.key !== key) && S.master[key]) return toast('That part number already exists');
    if (r && r.key !== key) { await DB.del('master', r.key); delete S.master[r.key]; }
    await upsertMaster({ part: part, code: code, name: v.n.trim(), refMrp: v.m === '' ? null : Number(v.m) }); renderMaster();
  }
  async function importMaster(file) {
    if (!file) return; var rep = $('mReport'); rep.dataset.keep = '1';
    try {
      if (file.size > 20e6) throw new Error('File too large (max 20 MB).');
      var rows = /\.xlsx$/i.test(file.name) ? await X.readXlsxRows(file) : C.parseCSV(await file.text());
      var v = C.validateMasterRows(rows), html = '';
      if (v.errors.length && !v.records.length) { rep.innerHTML = '<div class="warn bad">' + v.errors.slice(0, 8).map(esc).join('<br>') + '</div>'; return; }
      var changed = v.records.filter(function (r) { var o = S.master[r.key]; return o && o.code !== r.code; }).length;
      var ok = await confirmBox('Import Product Master', v.records.length + ' valid product(s) found. ' + (changed ? changed + ' existing mapping(s) will get a NEW code. ' : '') + (v.conflicts.length ? v.conflicts.length + ' conflicting row(s) in the file will be skipped. ' : '') + 'Existing products with the same part number are updated; others are kept.', 'Import');
      if (!ok) return;
      await DB.putMany('master', v.records); v.records.forEach(function (r) { S.master[r.key] = r; });
      html += '<div class="warn ok">Imported ' + v.records.length + ' product(s).' + (v.duplicates ? ' ' + v.duplicates + ' exact duplicate row(s) ignored.' : '') + '</div>';
      if (v.conflicts.length) html += '<div class="warn bad"><b>Conflicting mappings (skipped — same part, different codes):</b><br>' + v.conflicts.slice(0, 12).map(function (c) { return esc(c.part) + ' → ' + c.codes.map(esc).join(' ≠ ') + ' (row ' + c.row + ')'; }).join('<br>') + '</div>';
      if (v.errors.length) html += '<div class="warn"><b>Rows skipped:</b><br>' + v.errors.slice(0, 12).map(esc).join('<br>') + '</div>';
      rep.innerHTML = html; renderMaster(); refreshHome();
    } catch (e) { rep.innerHTML = '<div class="warn bad">Import failed: ' + esc(e.message) + '</div>'; }
  }
  function masterRows() { return [['Company Part Number', 'Raj Group Product Code', 'Product Name', 'Reference MRP']].concat(Object.keys(S.master).sort().map(function (k) { var r = S.master[k]; return [r.part, r.code, r.name, r.refMrp == null ? '' : r.refMrp]; })); }

  /* ---------- settings / backup ---------- */
  async function renderSettings() {
    renderTrain();
    $('setMode').value = S.settings.mode; $('setConf').value = S.settings.conf; $('setConfV').textContent = S.settings.conf; $('setOcr').checked = S.settings.ocr; $('setAuto').checked = S.settings.auto; $('setLang').value = S.settings.lang;
    var st = await Det.status();
    $('setEngine').textContent = st.engine === 'onnx' ? 'Trained model loaded: ' + st.name + ' ' + st.version : 'No trained model installed (models/box-detector.onnx not found) → experimental built-in detector. See training/README.md.' + (st.error ? ' Model error: ' + st.error : '');
  }
  function saveSettings() { DB.put('kv', S.settings, 'settings'); }
  async function backup() {
    var data = { app: 'rg-scan', version: 1, exported: new Date().toISOString(), master: Object.keys(S.master).map(function (k) { return S.master[k]; }), sessions: S.sessions, curId: S.curId };
    X.download(new Blob([JSON.stringify(data)], { type: 'application/json' }), 'RAJ_GROUP_SCAN_BACKUP_' + X.stamp() + '.json');
  }
  async function restore(file) {
    if (!file) return;
    try {
      var d = JSON.parse(await file.text());
      if (d.app !== 'rg-scan' || !Array.isArray(d.master) || !Array.isArray(d.sessions)) throw new Error('Not a RAJ GROUP SCAN backup file.');
      d.master.forEach(function (r) { if (typeof r.key !== 'string' || typeof r.part !== 'string' || typeof r.code !== 'string') throw new Error('Corrupt Product Master entry.'); });
      d.sessions.forEach(function (s) { if (!s.id || !Array.isArray(s.scans)) throw new Error('Corrupt session entry.'); });
      if (!(await confirmBox('Restore backup', 'Replace ALL data on this device with the backup (' + d.master.length + ' products, ' + d.sessions.length + ' sessions)?', 'Restore'))) return;
      await DB.clear('master'); await DB.clear('sessions'); await DB.putMany('master', d.master); await DB.putMany('sessions', d.sessions);
      S.master = {}; d.master.forEach(function (r) { S.master[r.key] = r; }); S.sessions = d.sessions; S.curId = d.curId || null; if (S.curId) await DB.put('kv', S.curId, 'curId'); toast('Backup restored'); refreshHome();
    } catch (e) { toast('Restore failed: ' + e.message); }
  }
  async function prepareOffline() {
    var m = $('offlineMsg'); m.textContent = 'Downloading OCR engine…';
    try { await OCR.init(); m.textContent = 'OCR ready. Checking detection model…'; var st = await Det.status(); m.textContent = 'Offline resources cached (' + (st.engine === 'onnx' ? 'OCR + trained model' : 'OCR; no trained model installed') + '). Works offline after the page has been loaded once with a service worker.'; }
    catch (e) { m.textContent = 'Failed: ' + e.message; }
  }

  /* ---------- share / export current scan ---------- */
  function scanMeta() { var sc = S.scan, rows = currentRows(); return { rows: rows, meta: { lines: [['Scan time', fmtTime(sc.time)], ['Total quantity', C.totalQty(rows)], ['Detection engine', sc.engine || ''], ['Unverified boxes', pendingCount(sc)], ['Manual adjustments', allAdjustments(sc).map(function (a) { return a.delta + ' (' + a.part + '): ' + a.reason; }).join('; ') || 'none'], ['Note', sc.experimental ? 'Counted with the experimental detector (not validated).' : 'AI-assisted count.']], audit: sc.boxes.map(function (b) { return { n: b.n, time: fmtTime(sc.time), part: b.part.value || C.NO_PART, mrp: b.mrp.value, qty: b.removed ? 0 : 1, edits: b.edited ? 1 : 0, adjusted: 0, notes: (b.removed ? 'removed; ' : '') + 'status ' + statusOf(b) + '; det ' + Math.round(b.conf * 100) + '%' }; }) } }; }
  async function shareResult() {
    var m = scanMeta(), text = 'RAJ GROUP SCAN — ' + fmtTime(S.scan.time) + '\n' + m.rows.map(function (r) { return r.part + ' | ' + (r.code || 'NOT MAPPED') + ' | ' + r.qty + ' | ' + (r.mrp == null ? 'MRP not detected' : '₹' + r.mrp); }).join('\n') + '\nTOTAL: ' + C.totalQty(m.rows);
    if (navigator.share) { try { await navigator.share({ title: 'RAJ GROUP stock scan', text: text }); return; } catch (e) { if (e.name === 'AbortError') return; } }
    try { await navigator.clipboard.writeText(text); toast('Result copied to clipboard'); } catch (e) { toast('Sharing not supported on this browser'); }
  }

  /* ---------- wiring ---------- */
  function wire() {
    document.querySelectorAll('[data-go]').forEach(function (e) { e.onclick = function () { show(e.dataset.go); }; });
    $('btnBack').onclick = function () { closeCamera(); show('home'); };
    $('btnScanCount').onclick = function () { S.mode = 'count'; openCamera(); }; $('btnScanMrp').onclick = function () { S.mode = 'mrp'; openCamera(); };
    $('btnUploadCount').onclick = function () { S.mode = 'count'; $('fileUpload').click(); }; $('btnUploadMrp').onclick = function () { S.mode = 'mrp'; $('fileUpload').click(); };
    $('btnRotate').onclick = function () { var sc = S.scan; if (!sc || sc.ocrBusy) return toast('Wait for label reading to finish or stop it first'); var c = sc.canvas, o = document.createElement('canvas'); o.width = c.height; o.height = c.width; var g = o.getContext('2d'); g.translate(o.width / 2, o.height / 2); g.rotate(Math.PI / 2); g.drawImage(c, -c.width / 2, -c.height / 2); runScan(o); };
    $('fileUpload').onchange = function (e) { fromFile(e.target.files[0]); e.target.value = ''; };
    $('cClose').onclick = closeCamera; $('cShot').onclick = shoot; $('cUpload').onclick = function () { $('fileUpload').click(); };
    $('cAuto').onclick = function () { camState.auto = !camState.auto; syncCamButtons(); };
    $('cTorch').onclick = async function () { try { camState.torch = !camState.torch; await Cam.setTorch(camState.torch); } catch (e) { camState.torch = false; toast('Flashlight not supported'); } syncCamButtons(); };
    $('cFull').onclick = function () { if (document.fullscreenElement) document.exitFullscreen(); else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(function () {}); else toast('Full screen not supported'); };
    $('zoomWrap').oninput = function (e) { Cam.setZoom(+e.target.value).catch(function () {}); };
    document.addEventListener('visibilitychange', function () { if (document.hidden && $('camera').classList.contains('on')) closeCamera(); });
    window.addEventListener('pagehide', closeCamera);
    setupCanvas();
    $('zIn').onclick = function () { S.scan.zoom = Math.min(6, S.scan.zoom * 1.5); sizeCanvas(); drawAll(); };
    $('zOut').onclick = function () { S.scan.zoom = Math.max(1, S.scan.zoom / 1.5); sizeCanvas(); drawAll(); };
    $('zFit').onclick = function () { S.scan.zoom = 1; sizeCanvas(); drawAll(); };
    window.addEventListener('resize', function () { if (S.view === 'review') { sizeCanvas(); drawAll(); } });
    $('btnAddBox').onclick = function () { var sc = S.scan; drawMode(sc, !sc.draw); };
    $('btnOdd').onclick = async function () { var sc = S.scan, odd = sc.boxes.filter(function (b) { return b.outlier && !b.removed; }); if (!odd.length) return toast('No odd-sized items found'); odd.forEach(function (b) { b.removed = true; b.edited = true; }); drawAll(); updateLive(); toast(odd.length + ' item(s) removed - tap one to restore'); };
    $('btnStopOcr').onclick = function () { S.scan.stop = true; };
    $('btnAcceptAll').onclick = async function () { var sc = S.scan; if (!(await confirmBox('Mark all verified', 'Confirm that you have visually checked every numbered box against the photo?', 'Yes, verified'))) return; sc.boxes.forEach(function (b) { if (!b.removed) b.verified = true; }); drawAll(); updateLive(); };
    $('btnBatch').onclick = async function () {
      var sc = S.scan; var v = await ask('Same product for all boxes', [{ html: '<p class="muted">Use only when you are sure all selected boxes are the same product. This is recorded as a manual assignment.</p>' }, { id: 'p', label: 'Company Part Number' }, { id: 'm', label: 'MRP ₹ (optional)', type: 'number', step: '0.01' }, { id: 'w', label: 'Apply to', type: 'select', options: [['empty', 'Only boxes where nothing was read'], ['all', 'ALL boxes (overwrite OCR)']] }], 'Apply');
      if (!v) return; var p = C.normPart(v.p); if (!p) return toast('Part number required'); var mn = v.m === '' ? null : Number(v.m);
      sc.boxes.forEach(function (b) { if (b.removed) return; if (v.w === 'all' || !b.part.value) b.part = { value: p, conf: 1, src: 'manual', status: 'manual' }; if (mn != null && (v.w === 'all' || b.mrp.value == null)) b.mrp = { value: mn, conf: 1, src: 'manual' }; b.edited = true; b.verified = true; });
      drawAll(); updateLive(); renderSheet();
    };
    $('btnToResult').onclick = async function () {
      var sc = S.scan; if (sc.ocrBusy) return toast('Label reading in progress — tap “Stop reading labels” first');
      drawMode(sc, false);
      if (sc.mode !== 'count' && S.settings.ocr && sc.boxes.some(function (b) { return !b.removed && !b.ocrDone && b.part.src !== 'manual'; })) await readAllLabels(sc);
      if (S.scan === sc && S.view === 'review') show('result');
    };
    $('btnRetake').onclick = openCamera; $('btnRetake2').onclick = openCamera;
    $('btnEdit').onclick = function () { show('review'); drawAll(); };
    $('rDepth').onchange = function (e) { S.scan.depth = Math.max(1, Math.min(50, parseInt(e.target.value, 10) || 1)); renderResult(); };
    $('btnConfirm').onclick = confirmScan; $('btnAddSess').onclick = confirmScan;
    $('btnNext').onclick = async function () { if (!S.scan.saved && !(await confirmBox('Scan not saved', 'This scan has not been added to a session. Discard it and scan the next product?', 'Discard'))) return; S.scan = null; openCamera(); };
    $('btnXlsx').onclick = function () { var m = scanMeta(); X.xlsx(m.rows, m.meta); }; $('btnCsv').onclick = function () { X.csv(scanMeta().rows); }; $('btnShare').onclick = shareResult;
    $('btnHomeExport').onclick = function () { var s = curSession(); if (!s || !s.scans.length) return toast('No scans in the current session yet'); var m = sessionMeta(s); X.xlsx(m.rows, m.meta); };
    $('btnNewSess').onclick = newSession; $('sNew').onclick = async function () { if (await confirmBox('Start new session', 'Start a new session? The current one stays in Scan History.', 'Start new')) newSession(); };
    $('sXlsx').onclick = function () { var m = sessionMeta(curSession()); X.xlsx(m.rows, m.meta); }; $('sCsv').onclick = function () { X.csv(sessionRows(curSession())); };
    $('sUndo').onclick = async function () { var s = curSession(); if (!s || !s.scans.length) return; if (await confirmBox('Undo last scan', 'Remove the most recent scan (' + s.scans[s.scans.length - 1].total + ' pcs)?', 'Undo')) { s.scans.pop(); await saveSession(s); renderSession(); } };
    $('sClose').onclick = async function () { if (await confirmBox('Close session', 'Close this session? You can still export or continue it from Scan History.', 'Close')) { S.curId = null; await DB.del('kv', 'curId'); show('history'); } };
    $('mImport').onclick = function () { $('mFile').click(); }; $('mFile').onchange = function (e) { importMaster(e.target.files[0]); e.target.value = ''; };
    $('mAdd').onclick = function () { editMaster(null); }; $('mSearch').oninput = renderMaster;
    $('mTemplate').onclick = function () { X.download(new Blob(['﻿' + C.toCSV([['Company Part Number', 'Raj Group Product Code', 'Product Name', 'Reference MRP'], ['M-555', 'RG-00555', 'Sample Product A', '2530'], ['M-556', 'RG-00556', 'Sample Product B', '1500']])], { type: 'text/csv' }), 'product-master-template.csv'); };
    $('mExportCsv').onclick = function () { X.download(new Blob(['﻿' + C.toCSV(masterRows())], { type: 'text/csv' }), 'RAJ_GROUP_PRODUCT_MASTER_' + X.stamp() + '.csv'); };
    $('mExport').onclick = async function () { var wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('Product Master'); ws.columns = [{ width: 26 }, { width: 28 }, { width: 36 }, { width: 14 }]; masterRows().forEach(function (r, i) { var row = ws.addRow(r.map(function (v, j) { return i && j < 3 ? C.safeText(v) : v === '' ? null : (i && j === 3 ? Number(v) : v); })); if (i) { row.getCell(1).numFmt = '@'; row.getCell(2).numFmt = '@'; } }); ws.getRow(1).font = { bold: true }; X.download(new Blob([await wb.xlsx.writeBuffer()], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'RAJ_GROUP_PRODUCT_MASTER_' + X.stamp() + '.xlsx'); };
    $('setMode').onchange = function (e) { S.settings.mode = e.target.value; saveSettings(); };
    $('setConf').oninput = function (e) { S.settings.conf = +e.target.value; $('setConfV').textContent = e.target.value; saveSettings(); };
    $('setTrain').onchange = function (e) { S.settings.train = e.target.checked; saveSettings(); };
    $('btnTrainZip').onclick = async function () { var items = await DB.all('train'); if (!items.length) return toast('Abhi koi training photo nahi hai'); X.download(new Blob(Train.dataset(items), { type: 'application/zip' }), 'RAJ_GROUP_TRAINING_' + X.stamp() + '.zip'); };
    $('btnTrainClear').onclick = async function () { if (await confirmBox('Delete training photos', 'Is phone se saare training photos hamesha ke liye mit jayenge. Pehle ZIP download kar lein.', 'Delete')) { await DB.clear('train'); renderTrain(); } };
    $('setOcr').onchange = function (e) { S.settings.ocr = e.target.checked; saveSettings(); }; $('setAuto').onchange = function (e) { S.settings.auto = e.target.checked; saveSettings(); }; $('setLang').onchange = function (e) { S.settings.lang = e.target.value; saveSettings(); };
    $('btnOffline').onclick = prepareOffline; $('btnBackup').onclick = backup; $('btnRestore').onclick = function () { $('fileRestore').click(); }; $('fileRestore').onchange = function (e) { restore(e.target.files[0]); e.target.value = ''; };
    $('btnWipe').onclick = async function () { if (await confirmBox('Erase all local data', 'This permanently deletes the Product Master, all sessions and settings on this device. Download a backup first. Continue?', 'Erase everything')) { await DB.clear('master'); await DB.clear('sessions'); await DB.clear('kv'); await DB.clear('train'); S.master = {}; S.sessions = []; S.curId = null; toast('All local data erased'); show('home'); } };
  }

  async function init() {
    wire();
    try {
      var st = await DB.get('kv', 'settings'); if (st) { Object.assign(S.settings, st); if ('gemKey' in S.settings) { delete S.settings.gem; delete S.settings.gemKey; delete S.settings.gemModel; delete S.settings.gemHint; saveSettings(); } }
      (await DB.all('master')).forEach(function (r) { S.master[r.key] = r; });
      S.sessions = (await DB.all('sessions')).sort(function (a, b) { return b.created - a.created; });
      var cid = await DB.get('kv', 'curId'); if (cid && S.sessions.some(function (s) { return s.id === cid; })) S.curId = cid;
    } catch (e) { toast('Local storage unavailable: ' + e.message); }
    refreshHome();
    if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) navigator.serviceWorker.register('service-worker.js').catch(function () {});
  }
  window.RGApp = { S: S, runScan: runScan, statusOf: statusOf }; // exposed for tests
  init();
})();
