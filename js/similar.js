/* "Find all boxes like this one": normalised cross-correlation template matching, fully on-device, no training.
   Works for boxes of the same product seen from the same side at about the same size. Rotated or partly hidden boxes can be missed. */
(function (root) {
  /** Scores every position of tpl inside img (both {d: Float32Array, w, h}); returns hits above thr. */
  function match(img, tpl, thr) {
    var W = img.w, H = img.h, w = tpl.w, h = tpl.h, n = w * h, out = [], x, y, i, j;
    if (w > W || h > H) return out;
    var mean = 0; for (i = 0; i < n; i++) mean += tpl.d[i]; mean /= n;
    var t = new Float32Array(n), tn = 0; for (i = 0; i < n; i++) { t[i] = tpl.d[i] - mean; tn += t[i] * t[i]; }
    if (tn < n * 4) return out; // the selected area is plain: nothing to match
    var S = new Float64Array((W + 1) * (H + 1)), Q = new Float64Array((W + 1) * (H + 1)), R = W + 1;
    for (y = 0; y < H; y++) { var rs = 0, rq = 0; for (x = 0; x < W; x++) { var v = img.d[y * W + x]; rs += v; rq += v * v; S[(y + 1) * R + x + 1] = S[y * R + x + 1] + rs; Q[(y + 1) * R + x + 1] = Q[y * R + x + 1] + rq; } }
    for (y = 0; y <= H - h; y++) for (x = 0; x <= W - w; x++) {
      var a = y * R + x, b = a + w, c = a + h * R, e = c + w;
      var sum = S[e] - S[b] - S[c] + S[a], vr = Q[e] - Q[b] - Q[c] + Q[a] - sum * sum / n;
      if (vr < n * 4) continue;
      var dot = 0; for (j = 0; j < h; j++) { var p = (y + j) * W + x, q = j * w; for (i = 0; i < w; i++) dot += img.d[p + i] * t[q + i]; }
      var score = dot / Math.sqrt(vr * tn);
      if (score >= thr) out.push({ x: x, y: y, w: w, h: h, score: score });
    }
    return out;
  }
  /** Best score first; drop hits that overlap a better one by more than 30% of the smaller box. */
  function dedupe(hits) {
    var kept = [];
    hits.slice().sort(function (a, b) { return b.score - a.score; }).forEach(function (h) {
      if (!kept.some(function (k) { return overlap(h, k) > 0.3; })) kept.push(h);
    });
    return kept;
  }
  function overlap(a, b) {
    var w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
    return w > 0 && h > 0 ? w * h / Math.min(a.w * a.h, b.w * b.h) : 0;
  }
  function gray(canvas, sx, sy, sw, sh, w, h) {
    var c = document.createElement('canvas'); c.width = w; c.height = h; var g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingQuality = 'high'; g.drawImage(canvas, sx, sy, sw, sh, 0, 0, w, h);
    var d = g.getImageData(0, 0, w, h).data, f = new Float32Array(w * h);
    for (var i = 0; i < f.length; i++) f[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    return { d: f, w: w, h: h };
  }
  /** @returns [{x,y,w,h,score}] in canvas pixels, including the selected box itself. */
  async function find(canvas, box, onProgress) {
    var k = Math.min(1, 24 / Math.min(box.w, box.h), 900 / Math.max(canvas.width, canvas.height));
    var img = gray(canvas, 0, 0, canvas.width, canvas.height, Math.round(canvas.width * k), Math.round(canvas.height * k));
    var scales = [1, 0.92, 1.08, 0.85, 1.16], hits = [];
    for (var i = 0; i < scales.length; i++) {
      var tw = Math.max(8, Math.round(box.w * k * scales[i])), th = Math.max(8, Math.round(box.h * k * scales[i]));
      var tpl = gray(canvas, box.x, box.y, box.w, box.h, tw, th);
      match(img, tpl, 0.55).forEach(function (h) { hits.push({ x: h.x / k, y: h.y / k, w: h.w / k, h: h.h / k, score: h.score }); });
      if (onProgress) onProgress((i + 1) / scales.length);
      await new Promise(function (r) { setTimeout(r, 0); });
    }
    var self = { x: box.x, y: box.y, w: box.w, h: box.h, score: 2 };
    return dedupe([self].concat(hits));
  }
  var api = { match: match, dedupe: dedupe, find: find };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.RGSimilar = api;
})(typeof window !== 'undefined' ? window : this);
