/* Box-level OCR (Tesseract.js, runs fully in the browser; engine + English data are vendored under /vendor/tesseract). */
window.RGOCR = (function () {
  var C = window.RGCore, worker = null, initP = null, busy = Promise.resolve();
  function abs(p) { return new URL(p, location.href).href; }

  function init(onStatus) {
    if (initP) return initP;
    initP = (async function () {
      if (!window.Tesseract) await new Promise(function (res, rej) { var s = document.createElement('script'); s.src = 'vendor/tesseract/tesseract.min.js'; s.onload = res; s.onerror = function () { rej(new Error('OCR engine missing')); }; document.head.appendChild(s); });
      worker = await Tesseract.createWorker('eng', 1, {
        workerPath: abs('vendor/tesseract/worker.min.js'), corePath: abs('vendor/tesseract/core/'), langPath: abs('vendor/tesseract/lang/'),
        gzip: true, workerBlobURL: false, cacheMethod: 'none',
        logger: function (m) { if (onStatus && m.status) onStatus(m); }
      });
      await worker.setParameters({ tessedit_pageseg_mode: '11', preserve_interword_spaces: '1', user_defined_dpi: '300' });
      return true;
    })().catch(function (e) { initP = null; throw e; });
    return initP;
  }

  /* ---------- image preprocessing ---------- */
  function crop(src, r, minW, maxW) {
    var padX = r.w * 0.03, padY = r.h * 0.03;
    var sx = Math.max(0, r.x - padX), sy = Math.max(0, r.y - padY), sw = Math.min(src.width - sx, r.w + 2 * padX), sh = Math.min(src.height - sy, r.h + 2 * padY);
    var scale = Math.min(maxW / sw, Math.max(1, minW / sw));
    var c = document.createElement('canvas'); c.width = Math.max(8, Math.round(sw * scale)); c.height = Math.max(8, Math.round(sh * scale));
    var g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(src, sx, sy, sw, sh, 0, 0, c.width, c.height);
    return c;
  }
  function enhance(c) { // grayscale + percentile contrast stretch (sharpening was tested and HURT recognition)
    var g = c.getContext('2d'), im = g.getImageData(0, 0, c.width, c.height), d = im.data, n = c.width * c.height, gray = new Uint8ClampedArray(n), hist = new Uint32Array(256), i;
    for (i = 0; i < n; i++) { var v = (0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]) | 0; gray[i] = v; hist[v]++; }
    var lo = 0, hi = 255, acc = 0; for (i = 0; i < 256; i++) { acc += hist[i]; if (acc > n * 0.02) { lo = i; break; } }
    acc = 0; for (i = 255; i >= 0; i--) { acc += hist[i]; if (acc > n * 0.02) { hi = i; break; } }
    var span = Math.max(30, hi - lo), w = c.width, h = c.height, out = new Uint8ClampedArray(n);
    for (i = 0; i < n; i++) out[i] = Math.max(0, Math.min(255, (gray[i] - lo) * 255 / span));
    for (i = 0; i < n; i++) { var s2 = out[i]; d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = s2; d[i * 4 + 3] = 255; }
    g.putImageData(im, 0, 0); return c;
  }
  function binarize(c) { // adaptive (mean of local window) threshold via integral image
    var g = c.getContext('2d'), im = g.getImageData(0, 0, c.width, c.height), d = im.data, w = c.width, h = c.height, I = new Float64Array((w + 1) * (h + 1)), x, y;
    for (y = 0; y < h; y++) { var row = 0; for (x = 0; x < w; x++) { row += d[(y * w + x) * 4]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row; } }
    var r = Math.max(8, (w / 14) | 0);
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) {
      var x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
      var s = I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0], m = s / ((x1 - x0) * (y1 - y0)), v = d[(y * w + x) * 4] < m * 0.88 ? 0 : 255, p = (y * w + x) * 4;
      d[p] = d[p + 1] = d[p + 2] = v;
    }
    g.putImageData(im, 0, 0); return c;
  }
  function rotate90(c) { var o = document.createElement('canvas'); o.width = c.height; o.height = c.width; var g = o.getContext('2d'); g.translate(o.width / 2, o.height / 2); g.rotate(Math.PI / 2); g.drawImage(c, -c.width / 2, -c.height / 2); return o; }
  function clone(c) { var o = document.createElement('canvas'); o.width = c.width; o.height = c.height; o.getContext('2d').drawImage(c, 0, 0); return o; }

  function flattenWords(data) {
    if (data.words && data.words.length) return data.words;
    var out = [];
    (data.blocks || []).forEach(function (b) { (b.paragraphs || []).forEach(function (p) { (p.lines || []).forEach(function (l) { (l.words || []).forEach(function (w) { out.push(w); }); }); }); });
    return out;
  }
  async function recognize(canvas) {
    var res = await worker.recognize(canvas, {}, { blocks: true, text: true });
    return { text: res.data.text || '', words: flattenWords(res.data) };
  }

  /* ---------- parse OCR result into part + MRP ---------- */
  function interpret(passes, master) {
    var text = passes.map(function (p) { return p.text; }).join('\n');
    var mrp = null, mrpConf = 0;
    for (var i = 0; i < passes.length && !mrp; i++) mrp = C.parseMRP(passes[i].text);
    if (mrp) {
      mrpConf = mrp.confidence === 'high' ? 0.85 : 0.6;
      // lower confidence if the digits were recognised with low word confidence
      passes.forEach(function (p) { p.words.forEach(function (w) { if (String(w.text).replace(/[^0-9]/g, '') === String(Math.round(mrp.value)) && w.confidence < 60) mrpConf = Math.min(mrpConf, 0.45); }); });
    }
    var cands = []; var seen = {};
    passes.forEach(function (p) {
      var wordConf = {}; p.words.forEach(function (w) { wordConf[String(w.text).replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '').toUpperCase()] = w.confidence; });
      C.extractPartCandidates(p.text, mrp ? [mrp.value] : []).forEach(function (c) {
        if (seen[c.token]) return; seen[c.token] = 1;
        var m = C.matchMaster(c.token, master || {});
        cands.push({ token: c.token, score: c.score + (m.status === 'exact' ? 10 : m.status === 'suggested' ? 6 : 0), match: m, conf: (wordConf[c.token] != null ? wordConf[c.token] : 50) / 100 });
      });
    });
    cands.sort(function (a, b) { return b.score - a.score; });
    var part = { value: '', conf: 0, status: 'none', src: 'ai' };
    if (cands.length) {
      var b = cands[0];
      part = { value: b.match.status === 'exact' ? b.match.part : b.token, conf: b.conf, src: 'ai', raw: b.token };
      if (b.match.status === 'exact') part.status = b.conf >= 0.7 ? 'ok' : 'check';
      else if (b.match.status === 'suggested') { part.status = 'suggest'; part.suggestion = b.match.part; }
      else if (b.match.status === 'ambiguous') { part.status = 'check'; part.options = b.match.options; }
      else part.status = 'unmapped';
      part.alternatives = cands.slice(1, 4).map(function (c) { return c.token; });
    }
    return { part: part, mrp: mrp ? { value: mrp.value, conf: mrpConf, src: 'ai', raw: mrp.raw } : { value: null, conf: 0, src: 'ai' }, text: text.trim().slice(0, 400) };
  }

  /** OCR one box rectangle (in source canvas pixels). Serialised so only one recognise runs at a time. */
  function readBox(src, rect, master) {
    var job = busy.then(async function () {
      await init();
      var tooSmall = Math.min(rect.w, rect.h) < 110 || rect.w < 150;
      var base = crop(src, rect, 1000, 1800);
      // pass order matters: the untouched crop was measured to read best; heavier preprocessing only as fallback
      var passes = [await recognize(clone(base))];
      var r = interpret(passes, master);
      if (!r.part.value || r.mrp.value == null) { passes.push(await recognize(enhance(clone(base)))); r = interpret(passes, master); }
      if (!r.part.value || r.mrp.value == null) { passes.push(await recognize(binarize(enhance(clone(base))))); r = interpret(passes, master); }
      if (!r.part.value && r.mrp.value == null && rect.h > rect.w * 1.15) { // maybe rotated label
        passes.push(await recognize(rotate90(clone(base)))); r = interpret(passes, master);
      }
      r.tooSmall = tooSmall;
      return r;
    });
    busy = job.catch(function () {});
    return job;
  }
  return { init: init, readBox: readBox, interpret: interpret, _t: { crop: crop, enhance: enhance, binarize: binarize, recognize: recognize, clone: clone, worker: function () { return worker; } } };
})();
