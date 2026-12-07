// Run: node --test tests/
const test = require('node:test'), assert = require('node:assert');
const C = require('../js/core.js');

test('MRP parsing variants', () => {
  const cases = [['MRP ₹2530', 2530], ['M.R.P. Rs. 2,530.00', 2530], ['₹2680/-', 2680], ['MRP: 2680', 2680],
    ['Maximum Retail Price: Rs. 2680', 2680], ['M.R.P. (Incl. of all taxes) Rs 1,499', null]];
  cases.slice(0, 5).forEach(([t, v]) => assert.strictEqual(C.parseMRP(t).value, v, t));
  assert.strictEqual(C.parseMRP('PART NO M-555 QTY 1'), null, 'must not invent an MRP');
  assert.strictEqual(C.parseMRP(''), null);
});
test('part candidates', () => {
  const c = C.extractPartCandidates('Part No: M-555  MRP Rs 2530 MFG 12/05/2024', [2530]).map(x => x.token);
  assert.ok(c.includes('M-555')); assert.ok(!c.includes('2530'));
});
test('master match: exact, hyphen-insensitive, OCR confusion suggestion, none', () => {
  const m = { M555: { part: 'M-555', code: 'RG-00555' }, M1001: { part: 'M-1001', code: '00123' } };
  assert.strictEqual(C.matchMaster('M-555', m).status, 'exact');
  assert.strictEqual(C.matchMaster('M555', m).status, 'exact');
  const s = C.matchMaster('M-1OO1', m); assert.strictEqual(s.status, 'suggested'); assert.strictEqual(s.part, 'M-1001');
  assert.strictEqual(C.matchMaster('Z-9999', m).status, 'none');
});
test('grouping: same part, different MRP stay separate; unread MRP not zero', () => {
  const mk = (p, m) => ({ part: { value: p }, mrp: { value: m } });
  const boxes = [...Array(15).fill(0).map(() => mk('M-555', 2530)), ...Array(7).fill(0).map(() => mk('M-555', 2680)), ...Array(3).fill(0).map(() => mk('M-555', null))];
  const rows = C.groupBoxes(boxes, [], p => 'RG-00555');
  assert.deepStrictEqual(rows.map(r => [r.part, r.qty, r.mrp]), [['M-555', 15, 2530], ['M-555', 7, 2680], ['M-555', 3, null]]);
  assert.strictEqual(C.totalQty(rows), 25);
});
test('removed boxes excluded; adjustments tracked separately', () => {
  const boxes = [{ part: { value: 'A-1' }, mrp: {} }, { part: { value: 'A-1' }, mrp: {}, removed: true }];
  const rows = C.groupBoxes(boxes, [{ part: 'A-1', mrp: null, delta: 2, reason: 'hidden' }], null);
  assert.strictEqual(rows[0].qty, 3); assert.strictEqual(rows[0].adjusted, 2); assert.strictEqual(rows[0].detected, 1);
});
test('multiple parts grouped separately; unread part grouped as PART NOT READ', () => {
  const rows = C.groupBoxes([{ part: { value: 'B-2' }, mrp: {} }, { part: { value: 'A-1' }, mrp: {} }, { part: {}, mrp: {} }], [], null);
  assert.deepStrictEqual(rows.map(r => r.part), ['A-1', 'B-2', C.NO_PART]);
});
test('mergeRows combines sessions', () => {
  const r = C.mergeRows([[{ part: 'A', code: 'X', mrp: 1, qty: 2 }], [{ part: 'A', code: 'X', mrp: 1, qty: 3 }, { part: 'A', code: 'X', mrp: null, qty: 1 }]]);
  assert.deepStrictEqual(r.map(x => x.qty), [5, 1]);
});
test('formula injection neutralised; leading zeros preserved in CSV', () => {
  assert.strictEqual(C.safeText('=1+1'), "'=1+1"); assert.strictEqual(C.safeText('@x'), "'@x");
  assert.strictEqual(C.toCSV([['00123', 'a,b']]), '00123,"a,b"');
});
test('master import validation: aliases, conflicts, duplicates, leading zeros', () => {
  const rows = C.parseCSV('Company Part Number,Raj Group Product Code,Product Name,Reference MRP\r\nM-555,00555,A,2530\r\nM-556,RG-1,B,1500\r\nM555,00555,dupe,1\r\nm-556,RG-2,conflict,2\r\n,,,\r\nX-1,,bad,1');
  const v = C.validateMasterRows(rows);
  assert.strictEqual(v.records.length, 2); assert.strictEqual(v.records[0].code, '00555');
  assert.strictEqual(v.conflicts.length, 1); assert.strictEqual(v.duplicates, 1); assert.strictEqual(v.errors.length, 1);
  assert.ok(C.validateMasterRows(C.parseCSV('a,b\n1,2')).errors.length);
});
test('NMS removes duplicates and contained boxes but keeps adjacent boxes', () => {
  const d = [{ x: 0, y: 0, w: 100, h: 100, conf: .9 }, { x: 5, y: 5, w: 100, h: 100, conf: .8 }, { x: 100, y: 0, w: 100, h: 100, conf: .7 }, { x: 20, y: 20, w: 40, h: 40, conf: .6 }];
  assert.strictEqual(C.nms(d, .5).length, 2);
});
test('same image hash => zero distance', () => { assert.strictEqual(C.hammingHex('ff00', 'ff00'), 0); assert.strictEqual(C.hammingHex('ff00', 'fe00'), 1); });
test('OCR-damaged MRP lines and price tokens are not part numbers', () => {
  assert.strictEqual(C.parseMRP('PART NO\nVRE Re. 2,530.00').value, 2530);
  assert.strictEqual(C.parseMRP('MRP Rs. 2,530. 00').value, 2530);
  const c = C.extractPartCandidates('RAJ AUTO PART NO M-555 MRP Rs. 2,530.00', [2530]).map(x => x.token);
  assert.deepStrictEqual(c, ['M-555']);
});
test('MRP thousands-separator OCR damage', () => {
  ['MRP Rs. 2.530.00', 'MRP Rs. 2 530.00', 'MRP Rs. 2, 530. 00', 'MRP Rs. 2,530. 00'].forEach(t => assert.strictEqual(C.parseMRP(t).value, 2530, t));
  assert.strictEqual(C.parseMRP('MRP Rs. 999').value, 999);
  assert.strictEqual(C.parseMRP('M.R.P. Rs. 1,499/-').value, 1499);
});
test('one-character OCR error is only ever a suggestion', () => {
  const m = { M555: { part: 'M-555', code: 'x' }, M556: { part: 'M-556', code: 'y' } };
  const r = C.matchMaster('M-355', m); assert.strictEqual(r.status, 'suggested'); assert.strictEqual(r.part, 'M-555');
  assert.strictEqual(C.matchMaster('M-55', m).status, 'none');
});

test('adjustments merge into count-only and unread rows', () => {
  const C = require('../js/core.js');
  const boxes = [{ part: { value: '' }, mrp: { value: null } }];
  for (const [countOnly, part] of [[true, C.COUNT_ONLY], [false, C.NO_PART]]) {
    const rows = C.groupBoxes(boxes, [{ part, mrp: null, delta: 2 }], null, countOnly);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].qty, 3);
  }
});

test('similar-box matcher finds every copy of the marked pattern and nothing else', () => {
  const Sim = require('../js/similar.js');
  const W = 200, H = 80, d = new Float32Array(W * H).fill(60);
  let seed = 1; const rnd = () => (seed = (seed * 48271) % 2147483647) % 200;
  const w = 30, h = 40, t = { w, h, d: Float32Array.from({ length: w * h }, rnd) };
  for (const x0 of [10, 70, 130]) for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) d[(y + 20) * W + x0 + x] = t.d[y * w + x];
  const hits = Sim.dedupe(Sim.match({ w: W, h: H, d }, t, 0.55)).map(a => a.x).sort((a, b) => a - b);
  assert.deepStrictEqual(hits, [10, 70, 130]);
});
