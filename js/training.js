/* Training data from the user's own markings: YOLO-format dataset in a ZIP. Stays on the device until the user downloads it. */
(function (root) {
  var T = [];
  for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; T[n] = c >>> 0; }
  function crc32(d) { var c = 0xffffffff; for (var i = 0; i < d.length; i++) c = T[(c ^ d[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
  /** One label line per box: class cx cy w h, all as fractions of the image. */
  function labels(boxes, W, H) {
    return boxes.map(function (b) {
      var x0 = Math.max(0, b.x), y0 = Math.max(0, b.y), x1 = Math.min(W, b.x + b.w), y1 = Math.min(H, b.y + b.h);
      return [0, (x0 + x1) / 2 / W, (y0 + y1) / 2 / H, (x1 - x0) / W, (y1 - y0) / H].map(function (v, i) { return i ? v.toFixed(6) : v; }).join(' ');
    }).join('\n') + '\n';
  }
  /** Uncompressed ZIP (photos are already JPEG). files: [{name, data: Uint8Array}] -> array of Uint8Array parts. */
  function zip(files) {
    var parts = [], dir = [], off = 0, enc = new TextEncoder();
    function rec(len) { var u = new Uint8Array(len); return { u: u, v: new DataView(u.buffer) }; }
    files.forEach(function (f) {
      var name = enc.encode(f.name), crc = crc32(f.data), len = f.data.length;
      var h = rec(30 + name.length); h.v.setUint32(0, 0x04034b50, true); h.v.setUint16(4, 20, true); h.v.setUint32(14, crc, true); h.v.setUint32(18, len, true); h.v.setUint32(22, len, true); h.v.setUint16(26, name.length, true); h.u.set(name, 30);
      var c = rec(46 + name.length); c.v.setUint32(0, 0x02014b50, true); c.v.setUint16(4, 20, true); c.v.setUint16(6, 20, true); c.v.setUint32(16, crc, true); c.v.setUint32(20, len, true); c.v.setUint32(24, len, true); c.v.setUint16(28, name.length, true); c.v.setUint32(42, off, true); c.u.set(name, 46);
      parts.push(h.u, f.data); dir.push(c.u); off += h.u.length + len;
    });
    var size = dir.reduce(function (s, d) { return s + d.length; }, 0), e = rec(22);
    e.v.setUint32(0, 0x06054b50, true); e.v.setUint16(8, files.length, true); e.v.setUint16(10, files.length, true); e.v.setUint32(12, size, true); e.v.setUint32(16, off, true);
    return parts.concat(dir, [e.u]);
  }
  /** items: [{id, jpeg: dataURL, label}] */
  function dataset(items) {
    var enc = new TextEncoder(), files = [{ name: 'data.yaml', data: enc.encode('path: .\ntrain: images\nval: images\nnames:\n  0: box\n') }];
    items.forEach(function (it) {
      var bin = atob(it.jpeg.split(',')[1]), d = new Uint8Array(bin.length); for (var i = 0; i < bin.length; i++) d[i] = bin.charCodeAt(i);
      files.push({ name: 'images/' + it.id + '.jpg', data: d }, { name: 'labels/' + it.id + '.txt', data: enc.encode(it.label) });
    });
    return zip(files);
  }
  var api = { labels: labels, zip: zip, dataset: dataset };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.RGTrain = api;
})(typeof window !== 'undefined' ? window : this);
