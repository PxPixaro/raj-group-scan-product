/* IndexedDB storage: master (product master), sessions, kv (settings/current session id) */
window.RGDB = (function () {
  var DB = 'rajgroup-scan', VER = 2, dbp;
  function open() {
    if (dbp) return dbp;
    dbp = new Promise(function (res, rej) {
      var r = indexedDB.open(DB, VER);
      r.onupgradeneeded = function () {
        var d = r.result;
        var have = d.objectStoreNames;
        if (!have.contains('master')) d.createObjectStore('master', { keyPath: 'key' });
        if (!have.contains('sessions')) d.createObjectStore('sessions', { keyPath: 'id' });
        if (!have.contains('kv')) d.createObjectStore('kv');
        if (!have.contains('train')) d.createObjectStore('train', { keyPath: 'id' });
      };
      r.onsuccess = function () { r.result.onversionchange = function () { r.result.close(); }; res(r.result); };
      r.onblocked = function () { rej(new Error('Close other tabs of this app and reload')); };
      r.onerror = function () { rej(r.error); };
    });
    return dbp;
  }
  function tx(store, mode, fn) {
    return open().then(function (d) {
      return new Promise(function (res, rej) {
        var t = d.transaction(store, mode), s = t.objectStore(store), out = fn(s);
        t.oncomplete = function () { res(out && out.result !== undefined ? out.result : out); };
        t.onerror = t.onabort = function () { rej(t.error); };
      });
    });
  }
  return {
    all: function (s) { return tx(s, 'readonly', function (st) { return st.getAll(); }); },
    get: function (s, k) { return tx(s, 'readonly', function (st) { return st.get(k); }); },
    put: function (s, v, k) { return tx(s, 'readwrite', function (st) { return k === undefined ? st.put(v) : st.put(v, k); }); },
    putMany: function (s, arr) { return tx(s, 'readwrite', function (st) { arr.forEach(function (v) { st.put(v); }); }); },
    del: function (s, k) { return tx(s, 'readwrite', function (st) { return st.delete(k); }); },
    clear: function (s) { return tx(s, 'readwrite', function (st) { return st.clear(); }); }
  };
})();
