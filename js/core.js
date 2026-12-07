/* RAJ GROUP SCAN PRODUCT - core pure logic (no DOM). Works in browser (window.RGCore) and Node (module.exports). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RGCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /* ---------- text normalisation ---------- */
  function normPart(s) {
    return String(s == null ? '' : s)
      .replace(/[‐-―−]/g, '-')
      .replace(/\s+/g, '')
      .toUpperCase();
  }
  // key used for master lookup: ignores hyphens/slashes/dots so "M555" == "M-555"
  function partKey(s) { return normPart(s).replace(/[-\/.]/g, ''); }

  /* ---------- MRP parsing ---------- */
  var NUM = '([0-9][0-9,]{0,9}(?:\\.[0-9]{1,2})?)';
  function toNumber(str) {
    var n = parseFloat(String(str).replace(/,/g, ''));
    return isFinite(n) ? n : null;
  }
  /** Returns {value, confidence:'high'|'medium', raw} or null. Never guesses when nothing matches. */
  function parseMRP(text) {
    if (!text) return null;
    var t = String(text).replace(/₹/g, ' Rs ').replace(/[|]/g, ' ').replace(/(\d{1,3})[,.\s]\s?(\d{3})(?!\d)/g, '$1$2').replace(/(\d)\s*\.\s*(\d\d)(?!\d)/g, '$1.$2');
    var res = [
      // keyword based (strongest)
      [new RegExp('(?:M\\s*\\.?\\s*R\\s*\\.?\\s*P\\.?|MAXIMUM\\s+RETAIL\\s+PRICE)[^0-9\\n]{0,28}(?:RS\\.?|INR)?[^0-9\\n]{0,6}' + NUM, 'i'), 'high'],
      // OCR-damaged keyword (VRP, MRF, NRP ...) followed by a price
      [new RegExp('\\b[MNVWH]\\s*\\.?\\s*[RP]\\s*\\.?\\s*[PEFB]\\b\\.?[^0-9\\n]{0,28}' + NUM, 'i'), 'medium'],
      // currency symbol / Rs prefix (Re = common OCR error for Rs)
      [new RegExp('(?:\\bR[SE5]\\.?|\\bINR\\b)\\s*[:\\-]?\\s*' + NUM, 'i'), 'medium'],
      // number with trailing /-
      [new RegExp(NUM + '\\s*\\/\\s*-', 'i'), 'medium']
    ];
    for (var i = 0; i < res.length; i++) {
      var m = t.match(res[i][0]);
      if (m) {
        var v = toNumber(m[1]);
        if (v !== null && v >= 1 && v <= 9999999) {
          return { value: Math.round(v * 100) / 100, confidence: res[i][1], raw: m[0].trim() };
        }
      }
    }
    return null;
  }

  /* ---------- part number extraction ---------- */
  var STOP = /^(MRP|M\.R\.P|RS|INR|QTY|PCS|NOS|MFG|EXP|BATCH|DATE|PRICE|MADE|INDIA|WWW|HTTP)/;
  /** Candidate part-number tokens from OCR text. Must contain a digit and be 3..20 chars. */
  function extractPartCandidates(text, excludeNumbers) {
    var ex = (excludeNumbers || []).map(String);
    var out = [], seen = {};
    var toks = String(text || '').replace(/(\d),(?=\d{3}(?!\d))/g, '$1').replace(/(\d)\s*\.\s*(\d\d)(?!\d)/g, '$1.$2').replace(/[‐-―−]/g, '-').split(/[\s,;:()\[\]{}"'|=]+/);
    toks.forEach(function (tok) {
      tok = tok.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, '').toUpperCase();
      if (tok.length < 3 || tok.length > 20) return;
      if (!/[0-9]/.test(tok) || !/^[A-Z0-9][A-Z0-9\-\/.]*$/.test(tok)) return;
      if (STOP.test(tok)) return;
      if (/^\d{1,2}[\/.]\d{1,2}[\/.]\d{2,4}$/.test(tok)) return; // dates
      if (/^\d{8,}$/.test(tok)) return;                           // barcode digits
      if (/^[0-9.,]+$/.test(tok) && /[.,]/.test(tok)) return;      // price-like (2530.00, 2.530.00)
      var digitsOnly = tok.replace(/[^0-9.]/g, '');
      if (/^[0-9.,\/\-]+$/.test(tok) && ex.indexOf(digitsOnly.replace(/\.0+$/, '')) >= 0) return; // MRP number
      var score = 0;
      if (/-/.test(tok)) score += 2;
      if (/[A-Z]/.test(tok) && /[0-9]/.test(tok)) score += 2;
      if (/^[A-Z]{1,4}-?\d{2,6}$/.test(tok)) score += 2;
      if (/^\d{3,}$/.test(tok)) score -= 1;
      if (!seen[tok]) { seen[tok] = 1; out.push({ token: tok, score: score }); }
    });
    out.sort(function (a, b) { return b.score - a.score; });
    return out;
  }

  /* ---------- OCR confusion handling + master lookup ---------- */
  var CONF = { 'O': '0', '0': 'O', 'I': '1', '1': 'I', 'S': '5', '5': 'S', 'B': '8', '8': 'B', 'Z': '2', '2': 'Z' };
  function confusionVariants(token, max) {
    max = max || 64;
    var chars = token.split(''), idx = [];
    chars.forEach(function (c, i) { if (CONF[c]) idx.push(i); });
    idx = idx.slice(0, 6);
    var variants = [];
    for (var mask = 1; mask < (1 << idx.length) && variants.length < max; mask++) {
      var c2 = chars.slice();
      for (var b = 0; b < idx.length; b++) if (mask & (1 << b)) c2[idx[b]] = CONF[chars[idx[b]]];
      variants.push(c2.join(''));
    }
    return variants;
  }
  /** master: object keyed by partKey -> record {part, code, name, refMrp}. */
  function matchMaster(token, master) {
    if (!token) return { status: 'none' };
    var k = partKey(token);
    if (master[k]) return { status: 'exact', part: master[k].part, record: master[k] };
    var hits = [];
    confusionVariants(k).forEach(function (v) { if (master[v] && hits.indexOf(v) < 0) hits.push(v); });
    if (hits.length === 1) return { status: 'suggested', part: master[hits[0]].part, record: master[hits[0]], from: token };
    if (hits.length === 0) { // single-character difference to exactly one master entry -> suggestion only
      var near = [];
      for (var mk in master) { if (mk.length !== k.length) continue; var diff = 0; for (var q = 0; q < k.length && diff < 2; q++) if (mk[q] !== k[q]) diff++; if (diff === 1) { near.push(mk); if (near.length > 1) break; } }
      if (near.length === 1 && k.length >= 4) return { status: 'suggested', part: master[near[0]].part, record: master[near[0]], from: token };
    }
    if (hits.length > 1) return { status: 'ambiguous', options: hits.map(function (h) { return master[h].part; }) };
    return { status: 'none' };
  }

  /* ---------- grouping ---------- */
  var NO_PART = 'PART NOT READ', COUNT_ONLY = 'BOX COUNT ONLY';
  /**
   * boxes: [{removed, part:{value}, mrp:{value}}]; adjustments: [{part, mrp, delta, reason}]
   * lookupCode(part) -> code|null.   Returns rows sorted by part then MRP (Not Detected last).
   */
  function groupBoxes(boxes, adjustments, lookupCode, countOnly) {
    var map = {}, order = [];
    function row(part, mrp) {
      var key = part + '||' + (mrp == null ? 'ND' : mrp);
      if (!map[key]) {
        map[key] = { part: part, code: (part === NO_PART || part === COUNT_ONLY) ? null : (lookupCode ? lookupCode(part) : null), mrp: mrp == null ? null : mrp, qty: 0, detected: 0, adjusted: 0, manualEdits: 0 };
        order.push(key);
      }
      return map[key];
    }
    (boxes || []).forEach(function (b) {
      if (b.removed) return;
      var part = countOnly ? COUNT_ONLY : (b.part && b.part.value ? normPart(b.part.value) : NO_PART);
      var mrp = !countOnly && b.mrp && b.mrp.value != null && b.mrp.value !== '' ? Number(b.mrp.value) : null;
      var r = row(part, mrp);
      r.qty++; r.detected++;
      if ((b.part && b.part.src === 'manual') || (b.mrp && b.mrp.src === 'manual') || b.source === 'manual') r.manualEdits++;
    });
    (adjustments || []).forEach(function (a) {
      var r = row(a.part === NO_PART || a.part === COUNT_ONLY ? a.part : normPart(a.part) || NO_PART, a.mrp == null ? null : Number(a.mrp));
      r.qty += a.delta; r.adjusted += a.delta;
    });
    var rows = order.map(function (k) { return map[k]; }).filter(function (r) { return r.qty !== 0 || r.adjusted !== 0; });
    rows.sort(function (a, b) {
      if (a.part !== b.part) return a.part === NO_PART ? 1 : b.part === NO_PART ? -1 : a.part < b.part ? -1 : 1;
      if (a.mrp == null) return 1; if (b.mrp == null) return -1;
      return a.mrp - b.mrp;
    });
    return rows;
  }
  function totalQty(rows) { return rows.reduce(function (s, r) { return s + r.qty; }, 0); }
  /** merge rows from several confirmed scans (same part+code+mrp are combined) */
  function mergeRows(rowLists) {
    var map = {}, order = [];
    rowLists.forEach(function (rows) {
      rows.forEach(function (r) {
        var key = r.part + '||' + (r.mrp == null ? 'ND' : r.mrp);
        if (!map[key]) { map[key] = { part: r.part, code: r.code, mrp: r.mrp, qty: 0, adjusted: 0, manualEdits: 0 }; order.push(key); }
        var m = map[key]; m.qty += r.qty; m.adjusted += r.adjusted || 0; m.manualEdits += r.manualEdits || 0;
        if (!m.code && r.code) m.code = r.code;
      });
    });
    var out = order.map(function (k) { return map[k]; });
    out.sort(function (a, b) {
      if (a.part !== b.part) return a.part === NO_PART ? 1 : b.part === NO_PART ? -1 : a.part < b.part ? -1 : 1;
      if (a.mrp == null) return 1; if (b.mrp == null) return -1;
      return a.mrp - b.mrp;
    });
    return out;
  }

  /* ---------- spreadsheet safety ---------- */
  function safeText(v) {
    if (v == null) return '';
    var s = String(v);
    return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
  }

  /* ---------- CSV ---------- */
  function parseCSV(text) {
    text = String(text).replace(/^﻿/, '');
    var rows = [], row = [], cur = '', q = false;
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (q) {
        if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(cur); cur = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cur); cur = ''; if (row.some(function (x) { return x !== ''; })) rows.push(row); row = [];
      } else cur += c;
    }
    row.push(cur); if (row.some(function (x) { return x !== ''; })) rows.push(row);
    return rows;
  }
  function csvCell(v) {
    var s = safeText(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function toCSV(rows) { return rows.map(function (r) { return r.map(csvCell).join(','); }).join('\r\n'); }

  /* ---------- master import normalisation ---------- */
  var ALIASES = {
    part: ['company part number', 'part number', 'part no', 'part', 'company part no', 'partnumber', 'part_number'],
    code: ['raj group product code', 'product code', 'internal code', 'raj code', 'rg code', 'code'],
    name: ['product name', 'name', 'description', 'item name'],
    refMrp: ['reference mrp', 'mrp', 'ref mrp', 'price']
  };
  function mapHeader(headerRow) {
    var map = {};
    headerRow.forEach(function (h, i) {
      var n = String(h || '').trim().toLowerCase().replace(/\s+/g, ' ');
      Object.keys(ALIASES).forEach(function (k) { if (map[k] == null && ALIASES[k].indexOf(n) >= 0) map[k] = i; });
    });
    return map;
  }
  /** rows: array of arrays (first row = header). Returns {records, errors, conflicts, duplicates}. */
  function validateMasterRows(rows) {
    var res = { records: [], errors: [], conflicts: [], duplicates: 0 };
    if (!rows.length) { res.errors.push('File is empty.'); return res; }
    var map = mapHeader(rows[0]);
    if (map.part == null || map.code == null) {
      res.errors.push('Header must contain "Company Part Number" and "Raj Group Product Code" columns.');
      return res;
    }
    var seen = {};
    for (var i = 1; i < rows.length; i++) {
      var r = rows[i], part = normPart(r[map.part]), code = String(r[map.code] == null ? '' : r[map.code]).trim();
      if (!part && !code) continue;
      if (!part || !code) { res.errors.push('Row ' + (i + 1) + ': part number or product code is empty.'); continue; }
      if (part.length > 40 || code.length > 60) { res.errors.push('Row ' + (i + 1) + ': value too long.'); continue; }
      var refMrp = map.refMrp != null ? toNumber(r[map.refMrp]) : null;
      var rec = { key: partKey(part), part: part, code: code, name: map.name != null ? String(r[map.name] || '').trim().slice(0, 200) : '', refMrp: refMrp };
      if (seen[rec.key]) {
        if (seen[rec.key].code !== code) res.conflicts.push({ part: part, codes: [seen[rec.key].code, code], row: i + 1 });
        else res.duplicates++;
        continue;
      }
      seen[rec.key] = rec; res.records.push(rec);
    }
    return res;
  }

  /* ---------- geometry (detection helpers) ---------- */
  function iou(a, b) {
    var x1 = Math.max(a.x, b.x), y1 = Math.max(a.y, b.y), x2 = Math.min(a.x + a.w, b.x + b.w), y2 = Math.min(a.y + a.h, b.y + b.h);
    var inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
    var u = a.w * a.h + b.w * b.h - inter;
    return u > 0 ? inter / u : 0;
  }
  function nms(dets, iouThr) {
    var s = dets.slice().sort(function (a, b) { return b.conf - a.conf; }), keep = [];
    s.forEach(function (d) {
      for (var i = 0; i < keep.length; i++) {
        var k = keep[i];
        // suppress heavy overlap, or a box almost fully contained in a kept one
        var x1 = Math.max(d.x, k.x), y1 = Math.max(d.y, k.y), x2 = Math.min(d.x + d.w, k.x + k.w), y2 = Math.min(d.y + d.h, k.y + k.h);
        var inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
        if (iou(d, k) > iouThr || inter / (d.w * d.h) > 0.85) return;
      }
      keep.push(d);
    });
    return keep;
  }

  /* ---------- perceptual hash for duplicate-scan warnings ---------- */
  function hammingHex(a, b) {
    if (!a || !b || a.length !== b.length) return 99;
    var d = 0;
    for (var i = 0; i < a.length; i++) { var x = parseInt(a[i], 16) ^ parseInt(b[i], 16); while (x) { d += x & 1; x >>= 1; } }
    return d;
  }
  function bitsToHex(bits) {
    var s = '';
    for (var i = 0; i < bits.length; i += 4) s += ((bits[i] << 3) | (bits[i + 1] << 2) | (bits[i + 2] << 1) | bits[i + 3]).toString(16);
    return s;
  }

  return {
    NO_PART: NO_PART, COUNT_ONLY: COUNT_ONLY, normPart: normPart, partKey: partKey, parseMRP: parseMRP, extractPartCandidates: extractPartCandidates,
    confusionVariants: confusionVariants, matchMaster: matchMaster, groupBoxes: groupBoxes, totalQty: totalQty, mergeRows: mergeRows,
    safeText: safeText, parseCSV: parseCSV, toCSV: toCSV, validateMasterRows: validateMasterRows, iou: iou, nms: nms,
    hammingHex: hammingHex, bitsToHex: bitsToHex, toNumber: toNumber
  };
});
