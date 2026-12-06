/* Box detection. Engines:
   1) "onnx"      - custom-trained YOLO model at models/box-detector.onnx (+ models/model-config.json). Primary / accurate engine.
   2) "classical" - built-in edge/region segmentation (pure JS). EXPERIMENTAL, no training needed; every box is flagged for verification. */
window.RGDetector = (function () {
  var C = window.RGCore;
  var state = { session: null, cfg: null, checked: false, error: null };

  function loadScript(src) {
    return new Promise(function (res, rej) { var s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = function () { rej(new Error('Cannot load ' + src)); }; document.head.appendChild(s); });
  }

  async function ensureModel() {
    if (state.checked) return !!state.session;
    state.checked = true;
    try {
      var r = await fetch('models/model-config.json', { cache: 'no-cache' });
      if (!r.ok) return false;
      var cfg = await r.json();
      var m = await fetch('models/' + (cfg.file || 'box-detector.onnx'), { method: 'HEAD' });
      if (!m.ok) return false;
      if (!window.ort) await loadScript('vendor/ort/ort.min.js');
      ort.env.wasm.wasmPaths = new URL('vendor/ort/', location.href).href;
      ort.env.wasm.numThreads = 1; // GitHub Pages cannot send COOP/COEP headers => no SharedArrayBuffer threads
      state.session = await ort.InferenceSession.create('models/' + (cfg.file || 'box-detector.onnx'), { executionProviders: ['wasm'] });
      state.cfg = cfg;
    } catch (e) { state.error = e.message; state.session = null; }
    return !!state.session;
  }
  async function status() {
    var ok = await ensureModel();
    return ok ? { engine: 'onnx', name: state.cfg.name || 'custom model', version: state.cfg.version || '' } : { engine: 'classical', error: state.error };
  }

  /* ---------- ONNX path ---------- */
  async function detectONNX(canvas) {
    var cfg = state.cfg, S = cfg.input || 640, W = canvas.width, H = canvas.height;
    var sc = Math.min(S / W, S / H), nw = Math.round(W * sc), nh = Math.round(H * sc), px = Math.floor((S - nw) / 2), py = Math.floor((S - nh) / 2);
    var t = document.createElement('canvas'); t.width = t.height = S;
    var g = t.getContext('2d'); g.fillStyle = 'rgb(114,114,114)'; g.fillRect(0, 0, S, S); g.drawImage(canvas, px, py, nw, nh);
    var d = g.getImageData(0, 0, S, S).data, f = new Float32Array(3 * S * S), n = S * S;
    for (var i = 0; i < n; i++) { f[i] = d[i * 4] / 255; f[n + i] = d[i * 4 + 1] / 255; f[2 * n + i] = d[i * 4 + 2] / 255; }
    var out = await state.session.run((function (o) { o[state.session.inputNames[0]] = new ort.Tensor('float32', f, [1, 3, S, S]); return o; })({}));
    var o = out[state.session.outputNames[0]], dims = o.dims, data = o.data, dets = [], thr = cfg.conf || 0.4;
    function push(x, y, w, h, conf) {
      x = (x - px) / sc; y = (y - py) / sc; w /= sc; h /= sc;
      x = Math.max(0, x); y = Math.max(0, y); w = Math.min(w, W - x); h = Math.min(h, H - y);
      if (w > 4 && h > 4) dets.push({ x: x, y: y, w: w, h: h, conf: conf });
    }
    if (dims.length === 3 && dims[2] === 6) { // end-to-end [1,N,6]: x1,y1,x2,y2,conf,cls
      for (var k = 0; k < dims[1]; k++) { var b = k * 6; if (data[b + 4] >= thr) push(data[b], data[b + 1], data[b + 2] - data[b], data[b + 3] - data[b + 1], data[b + 4]); }
    } else { // YOLOv8 style [1, 4+nc, N]
      var nc = dims[1] - 4, N = dims[2];
      for (var a = 0; a < N; a++) {
        var best = 0; for (var c = 0; c < nc; c++) best = Math.max(best, data[(4 + c) * N + a]);
        if (best >= thr) { var cx = data[a], cy = data[N + a], w = data[2 * N + a], h = data[3 * N + a]; push(cx - w / 2, cy - h / 2, w, h, best); }
      }
    }
    return C.nms(dets, cfg.iou || 0.5);
  }

  /* ---------- classical path ---------- */
  function otsu(hist, total) {
    var sum = 0, i; for (i = 0; i < 256; i++) sum += i * hist[i];
    var sB = 0, wB = 0, max = 0, th = 0;
    for (i = 0; i < 256; i++) { wB += hist[i]; if (!wB) continue; var wF = total - wB; if (!wF) break; sB += i * hist[i]; var mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) * (mB - mF); if (v > max) { max = v; th = i; } }
    return th;
  }
  function detectClassical(canvas) {
    var MAX = 800, sc = Math.min(1, MAX / Math.max(canvas.width, canvas.height));
    var w = Math.round(canvas.width * sc), h = Math.round(canvas.height * sc);
    var t = document.createElement('canvas'); t.width = w; t.height = h; var g = t.getContext('2d'); g.drawImage(canvas, 0, 0, w, h);
    var d = g.getImageData(0, 0, w, h).data, gray = new Float32Array(w * h), i, x, y;
    for (i = 0; i < w * h; i++) gray[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    // 3x3 box blur
    var bl = new Float32Array(w * h);
    for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) { var s = 0; for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) s += gray[(y + dy) * w + x + dx]; bl[y * w + x] = s / 9; }
    for (x = 0; x < w; x++) { bl[x] = bl[w + x]; bl[(h - 1) * w + x] = bl[(h - 2) * w + x]; } for (y = 0; y < h; y++) { bl[y * w] = bl[y * w + 1]; bl[y * w + w - 1] = bl[y * w + w - 2]; } // replicate border (a zero border would create a fake edge ring)
    // sobel magnitude
    var mag = new Float32Array(w * h), mx = 0;
    for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) {
      var p = y * w + x, gx = -bl[p - w - 1] - 2 * bl[p - 1] - bl[p + w - 1] + bl[p - w + 1] + 2 * bl[p + 1] + bl[p + w + 1];
      var gy = -bl[p - w - 1] - 2 * bl[p - w] - bl[p - w + 1] + bl[p + w - 1] + 2 * bl[p + w] + bl[p + w + 1];
      var m = Math.sqrt(gx * gx + gy * gy); mag[p] = m; if (m > mx) mx = m;
    }
    var hist = new Uint32Array(256), q = 255 / (mx || 1);
    for (i = 0; i < w * h; i++) hist[Math.min(255, (mag[i] * q) | 0)]++;
    var thr = Math.max(otsu(hist, w * h) / q * 0.75, 18);
    var edge = new Uint8Array(w * h); for (i = 0; i < w * h; i++) edge[i] = mag[i] > thr ? 1 : 0;
    // dilate once (3x3) so outlines are closed
    var R = 1, e2 = new Uint8Array(edge);
    for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) { var pp = y * w + x; if (edge[pp - 1] || edge[pp + 1] || edge[pp - w] || edge[pp + w] || edge[pp - w - 1] || edge[pp + w + 1] || edge[pp - w + 1] || edge[pp + w - 1]) e2[pp] = 1; }
    edge = e2;
    // background = non-edge area connected to the image border (table, floor, wall). Everything else = objects (boxes incl. their printed details).
    var bg = new Uint8Array(w * h), stack = new Int32Array(w * h), sp = 0;
    function seed(p0) { if (!edge[p0] && !bg[p0]) { bg[p0] = 1; stack[sp++] = p0; } }
    for (x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); } for (y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
    while (sp) {
      var c0 = stack[--sp], cx0 = c0 % w;
      if (cx0 > 0) seed(c0 - 1); if (cx0 < w - 1) seed(c0 + 1); if (c0 >= w) seed(c0 - w); if (c0 < w * (h - 1)) seed(c0 + w);
    }
    var fg = new Uint8Array(w * h); for (i = 0; i < w * h; i++) fg[i] = bg[i] ? 0 : 1;
    // erode once to detach boxes joined by thin bridges
    var fe = new Uint8Array(w * h);
    for (y = 1; y < h - 1; y++) for (x = 1; x < w - 1; x++) { var q0 = y * w + x; fe[q0] = (fg[q0] && fg[q0 - 1] && fg[q0 + 1] && fg[q0 - w] && fg[q0 + w]) ? 1 : 0; }
    var lab = new Int32Array(w * h), comps = [], n = 0;
    for (i = 0; i < w * h; i++) {
      if (!fe[i] || lab[i]) continue;
      n++; sp = 0; var area = 0, x0 = w, y0 = h, x1 = 0, y1 = 0; stack[sp++] = i; lab[i] = n;
      while (sp) {
        var c = stack[--sp], cx = c % w, cy = (c / w) | 0; area++;
        if (cx < x0) x0 = cx; if (cx > x1) x1 = cx; if (cy < y0) y0 = cy; if (cy > y1) y1 = cy;
        var nb = [c - 1, c + 1, c - w, c + w];
        for (var k = 0; k < 4; k++) { var q2 = nb[k]; if (q2 >= 0 && q2 < w * h && fe[q2] && !lab[q2]) { lab[q2] = n; stack[sp++] = q2; } }
      }
      comps.push({ x: x0 - 1, y: y0 - 1, w: x1 - x0 + 3, h: y1 - y0 + 3, area: area, fill: area / ((x1 - x0 + 1) * (y1 - y0 + 1)) });
    }
    var total = w * h;
    var cand = comps.filter(function (c) {
      var fr = (c.w * c.h) / total, ar = Math.max(c.w / c.h, c.h / c.w);
      return fr > 0.004 && fr < 0.9 && c.fill > 0.6 && ar < 5 && !(c.w > 0.92 * w && c.h > 0.92 * h);
    });
    if (!cand.length) return [];
    var areas = cand.filter(function (c) { return c.fill > 0.75; }).map(function (c) { return c.w * c.h; }).sort(function (a, b) { return a - b; });
    if (!areas.length) areas = cand.map(function (c) { return c.w * c.h; }).sort(function (a, b) { return a - b; });
    var ref = areas[Math.floor(areas.length / 2)], dets = [];
    cand.forEach(function (c) {
      var a = c.w * c.h, r = a / ref;
      if (r < 0.4) return;
      if (r <= 1.8) dets.push({ x: c.x, y: c.y, w: c.w, h: c.h, conf: Math.min(0.55, 0.3 + 0.25 * c.fill), engine: 'classical' });
      else if (r <= 12) { // merged blob: split along its long side into round(r) cells (low confidence)
        var k = Math.round(r), horiz = c.w >= c.h;
        // choose a grid close to the reference cell aspect
        var cols = horiz ? k : 1, rows = horiz ? 1 : k;
        if (k >= 4) { cols = Math.max(1, Math.round(Math.sqrt(k * c.w / c.h))); rows = Math.max(1, Math.round(k / cols)); }
        for (var ry = 0; ry < rows; ry++) for (var rx = 0; rx < cols; rx++)
          dets.push({ x: c.x + rx * c.w / cols, y: c.y + ry * c.h / rows, w: c.w / cols, h: c.h / rows, conf: 0.3, engine: 'classical', split: true });
      }
    });
    var kept = C.nms(dets, 0.4);
    return kept.map(function (b) { return { x: b.x / sc, y: b.y / sc, w: b.w / sc, h: b.h / sc, conf: b.conf, engine: b.engine, split: b.split }; });
  }

  /** @returns {boxes, engine, experimental} boxes sorted in reading order (rows top->bottom, left->right) */
  async function detect(canvas, opts) {
    opts = opts || {};
    var useModel = opts.mode !== 'classical' && await ensureModel();
    var boxes, engine;
    if (useModel) { boxes = await detectONNX(canvas); engine = 'onnx:' + (state.cfg.name || 'model'); }
    else { await new Promise(function (r) { setTimeout(r, 30); }); boxes = detectClassical(canvas); engine = 'classical'; }
    boxes = readingOrder(boxes);
    return { boxes: boxes, engine: engine, experimental: !useModel };
  }
  function readingOrder(b) {
    if (!b.length) return b;
    var mh = b.map(function (x) { return x.h; }).sort(function (p, q) { return p - q; })[Math.floor(b.length / 2)];
    return b.slice().sort(function (p, q) {
      var rp = Math.round((p.y + p.h / 2) / (mh * 0.7)), rq = Math.round((q.y + q.h / 2) / (mh * 0.7));
      return rp !== rq ? rp - rq : p.x - q.x;
    });
  }
  return { detect: detect, status: status, detectClassical: detectClassical, readingOrder: readingOrder };
})();
