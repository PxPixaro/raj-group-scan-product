/* Camera: rear camera, high-res still capture, stability + blur monitoring, torch/zoom, upload */
window.RGCamera = (function () {
  var stream = null, track = null, video = null, timer = null, prev = null, steadySince = 0, cb = {};
  var small = document.createElement('canvas'); small.width = 96; small.height = 72;
  var sctx = small.getContext('2d', { willReadFrequently: true });

  async function open(videoEl) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('Camera API not available. Open the app over HTTPS in a supported browser, or use Upload Photo.');
    video = videoEl;
    var tries = [
      { video: { facingMode: { ideal: 'environment' }, width: { ideal: 4096 }, height: { ideal: 2160 } }, audio: false },
      { video: { facingMode: { ideal: 'environment' } }, audio: false }, { video: true, audio: false }];
    var err;
    for (var i = 0; i < tries.length && !stream; i++) { try { stream = await navigator.mediaDevices.getUserMedia(tries[i]); } catch (e) { err = e; if (e.name === 'NotAllowedError') break; } }
    if (!stream) throw err || new Error('Camera unavailable');
    track = stream.getVideoTracks()[0]; video.srcObject = stream; video.setAttribute('playsinline', ''); video.muted = true;
    await video.play();
    return capabilities();
  }
  function capabilities() {
    var c = track.getCapabilities ? track.getCapabilities() : {}, s = track.getSettings ? track.getSettings() : {};
    return { torch: !!c.torch, zoom: c.zoom ? { min: c.zoom.min, max: c.zoom.max, step: c.zoom.step || 0.1, value: s.zoom || c.zoom.min } : null, width: s.width, height: s.height };
  }
  async function setTorch(on) { await track.applyConstraints({ advanced: [{ torch: !!on }] }); }
  async function setZoom(z) { await track.applyConstraints({ advanced: [{ zoom: z }] }); }

  /** Highest practical still: ImageCapture.takePhoto when supported, else full video frame. Returns canvas (long side capped). */
  async function capture(maxSide) {
    maxSide = maxSide || 3600; var bmp = null;
    if (window.ImageCapture && track) {
      try { var ic = new ImageCapture(track), caps = await ic.getPhotoCapabilities(); var set = {};
        if (caps.imageWidth) { set.imageWidth = caps.imageWidth.max; set.imageHeight = caps.imageHeight.max; }
        var blob = await ic.takePhoto(set); bmp = await createImageBitmap(blob); } catch (e) { bmp = null; }
    }
    var w = bmp ? bmp.width : video.videoWidth, h = bmp ? bmp.height : video.videoHeight, k = Math.min(1, maxSide / Math.max(w, h));
    var c = document.createElement('canvas'); c.width = Math.round(w * k); c.height = Math.round(h * k);
    c.getContext('2d').drawImage(bmp || video, 0, 0, c.width, c.height); if (bmp && bmp.close) bmp.close();
    return c;
  }

  /** Current live video frame (fast, used by the live scan). */
  function grab(maxSide) {
    if (!video || !video.videoWidth) return null;
    var k = Math.min(1, (maxSide || 3600) / Math.max(video.videoWidth, video.videoHeight)), c = document.createElement('canvas');
    c.width = Math.round(video.videoWidth * k); c.height = Math.round(video.videoHeight * k); c.getContext('2d').drawImage(video, 0, 0, c.width, c.height); return c;
  }

  /** Quality metrics from a canvas (works for camera frames and uploads). */
  function quality(canvas) {
    var k = 800 / Math.max(canvas.width, canvas.height); k = Math.min(1, k);
    var w = Math.round(canvas.width * k), h = Math.round(canvas.height * k), t = document.createElement('canvas'); t.width = w; t.height = h;
    var g = t.getContext('2d', { willReadFrequently: true }); g.drawImage(canvas, 0, 0, w, h);
    var d = g.getImageData(0, 0, w, h).data, gray = new Float32Array(w * h), sum = 0, i;
    for (i = 0; i < w * h; i++) { gray[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]; sum += gray[i]; }
    var lv = 0, ln = 0, mean = sum / (w * h);
    for (var y = 1; y < h - 1; y++) for (var x = 1; x < w - 1; x++) { var p = y * w + x, l = 4 * gray[p] - gray[p - 1] - gray[p + 1] - gray[p - w] - gray[p + w]; lv += l * l; ln++; }
    var sharp = lv / ln, issues = [];
    if (sharp < 60) issues.push('blur');
    if (mean < 55) issues.push('dark'); if (mean > 225) issues.push('bright');
    if (Math.max(canvas.width, canvas.height) < 1200) issues.push('lowres');
    return { sharpness: Math.round(sharp), brightness: Math.round(mean), width: canvas.width, height: canvas.height, issues: issues };
  }
  function frameStats() {
    sctx.drawImage(video, 0, 0, small.width, small.height);
    var d = sctx.getImageData(0, 0, small.width, small.height).data, g = new Float32Array(small.width * small.height), diff = 0, lv = 0, i;
    for (i = 0; i < g.length; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    if (prev) for (i = 0; i < g.length; i++) diff += Math.abs(g[i] - prev[i]);
    diff = prev ? diff / g.length : 99; prev = g;
    var w = small.width; for (i = w + 1; i < g.length - w - 1; i++) { var l = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - w] - g[i + w]; lv += l * l; }
    return { motion: diff, sharp: lv / g.length };
  }
  /** monitor(onTick({steady, motion, sharp, seconds}), onSteady()) */
  function monitor(onTick, onSteady, holdMs) {
    stopMonitor(); holdMs = holdMs || 1500; steadySince = 0; prev = null;
    timer = setInterval(function () {
      if (!video || video.readyState < 2) return;
      var s = frameStats(), steady = s.motion < 2.2 && s.sharp > 25, now = performance.now();
      if (steady) { if (!steadySince) steadySince = now; } else steadySince = 0;
      var held = steadySince ? now - steadySince : 0;
      onTick({ steady: steady, motion: s.motion, sharp: s.sharp, held: held, need: holdMs });
      if (held >= holdMs) { steadySince = 0; onSteady(); }
    }, 150);
  }
  function stopMonitor() { if (timer) clearInterval(timer); timer = null; }
  function close() { stopMonitor(); if (stream) stream.getTracks().forEach(function (t) { t.stop(); }); stream = track = null; if (video) video.srcObject = null; }

  async function fromFile(file, maxSide) {
    maxSide = maxSide || 3600;
    var bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }), k = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
    var c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height); if (bmp.close) bmp.close(); return c;
  }
  function hash(canvas) { // 8x8 average hash
    var t = document.createElement('canvas'); t.width = 8; t.height = 8; var g = t.getContext('2d', { willReadFrequently: true }); g.drawImage(canvas, 0, 0, 8, 8);
    var d = g.getImageData(0, 0, 8, 8).data, v = [], s = 0, i; for (i = 0; i < 64; i++) { v.push(0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2]); s += v[i]; }
    return RGCore.bitsToHex(v.map(function (x) { return x > s / 64 ? 1 : 0; }));
  }
  return { open: open, close: close, grab: grab, capture: capture, quality: quality, monitor: monitor, stopMonitor: stopMonitor, setTorch: setTorch, setZoom: setZoom, fromFile: fromFile, hash: hash };
})();
