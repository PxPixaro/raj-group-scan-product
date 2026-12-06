/* Excel (.xlsx via ExcelJS) + CSV export, file helpers */
window.RGExport = (function () {
  var C = window.RGCore;
  function stamp() {
    var d = new Date(), p = function (n) { return String(n).padStart(2, '0'); };
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '_' + p(d.getHours()) + '-' + p(d.getMinutes());
  }
  function download(blob, name) {
    var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  }
  function sheetRows(rows) { return rows.map(function (r) { return [r.part, r.code || 'PRODUCT CODE NOT MAPPED', r.qty, r.mrp == null ? 'Not Detected' : r.mrp]; }); }

  function csv(rows, name) {
    var data = [['Company Part Number', 'Raj Group Product Code', 'Quantity', 'MRP']].concat(sheetRows(rows));
    data.push(['TOTAL', '', C.totalQty(rows), '']);
    download(new Blob(['﻿' + C.toCSV(data)], { type: 'text/csv;charset=utf-8' }), name || ('RAJ_GROUP_STOCK_SCAN_' + stamp() + '.csv'));
  }

  async function xlsx(rows, meta, name) {
    var wb = new ExcelJS.Workbook(); wb.creator = 'RAJ GROUP SCAN PRODUCT'; wb.created = new Date();
    var ws = wb.addWorksheet('Stock Scan');
    ws.columns = [{ header: 'Company Part Number', width: 26 }, { header: 'Raj Group Product Code', width: 28 }, { header: 'Quantity', width: 12 }, { header: 'MRP', width: 14 }];
    var hr = ws.getRow(1);
    hr.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    hr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0A4FA8' } };
    hr.alignment = { vertical: 'middle' }; hr.height = 22;
    rows.forEach(function (r) {
      var row = ws.addRow([C.safeText(r.part), r.code ? C.safeText(r.code) : 'PRODUCT CODE NOT MAPPED', r.qty, r.mrp == null ? 'Not Detected' : r.mrp]);
      row.getCell(1).numFmt = '@'; row.getCell(2).numFmt = '@';
      row.getCell(3).numFmt = '0'; if (r.mrp != null) row.getCell(4).numFmt = '#,##0.00';
      row.getCell(4).alignment = { horizontal: 'right' };
      if (!r.code) row.getCell(2).font = { color: { argb: 'FFB45309' } };
    });
    var tot = ws.addRow(['TOTAL', '', { formula: 'SUM(C2:C' + (rows.length + 1) + ')', result: C.totalQty(rows) }, '']);
    tot.font = { bold: true }; tot.getCell(3).numFmt = '0';
    tot.eachCell(function (c) { c.border = { top: { style: 'medium', color: { argb: 'FFF2B705' } } }; });
    ws.views = [{ state: 'frozen', ySplit: 1 }];

    var sm = wb.addWorksheet('Scan Summary');
    sm.columns = [{ width: 34 }, { width: 60 }];
    (meta.lines || []).forEach(function (l) { sm.addRow([l[0], C.safeText(l[1])]); });
    sm.getColumn(1).font = { bold: true };
    if (meta.audit && meta.audit.length) {
      var au = wb.addWorksheet('Audit');
      au.columns = [{ header: 'Scan #', width: 8 }, { header: 'Time', width: 22 }, { header: 'Company Part Number', width: 24 }, { header: 'MRP', width: 12 }, { header: 'Quantity', width: 10 }, { header: 'Manual edits', width: 14 }, { header: 'Qty adjustment', width: 16 }, { header: 'Notes', width: 50 }];
      au.getRow(1).font = { bold: true };
      meta.audit.forEach(function (a) { au.addRow([a.n, a.time, C.safeText(a.part), a.mrp == null ? 'Not Detected' : a.mrp, a.qty, a.edits, a.adjusted, C.safeText(a.notes)]); });
    }
    var buf = await wb.xlsx.writeBuffer();
    var blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    download(blob, name || ('RAJ_GROUP_STOCK_SCAN_' + stamp() + '.xlsx'));
    return blob;
  }

  async function readXlsxRows(file) {
    var wb = new ExcelJS.Workbook(); await wb.xlsx.load(await file.arrayBuffer());
    var ws = wb.worksheets[0]; if (!ws) return [];
    var rows = [];
    ws.eachRow({ includeEmpty: false }, function (row) {
      var arr = []; for (var i = 1; i <= Math.max(row.cellCount, 4); i++) { var c = row.getCell(i); arr.push(c.text != null ? String(c.text) : ''); }
      rows.push(arr);
    });
    return rows;
  }
  return { stamp: stamp, download: download, csv: csv, xlsx: xlsx, readXlsxRows: readXlsxRows };
})();
