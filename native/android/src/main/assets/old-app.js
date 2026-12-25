/**
 * Хранилище прежнего приложения (android/, обёртка над сайтом). Работает в невидимом WebView нового
 * приложения с адресом сайта (OldQuazar.kt): так видны те же localStorage и IndexedDB. Ничего, кроме чтения
 * и стирания, здесь нет. Форматы — web/src/crypto/webcrypto.ts и web/src/auth/sessionBackup.ts;
 * расхождение с ними ловит web/src/platform/__tests__/oldApp.test.ts.
 * Синтаксис простой намеренно: на Android 8 WebView бывает очень старый.
 */
function oldAppRead() {
  /** Все записи хранилища; нет такой базы или хранилища — пусто, и базу не создаём. */
  function all(name, store) {
    return new Promise(function (resolve, reject) {
      var missing = false;
      var open = indexedDB.open(name);
      open.onupgradeneeded = function () { missing = true; open.transaction.abort(); };
      open.onerror = function (event) {
        if (!missing) { reject(open.error); return; }
        event.preventDefault();
        resolve({});
      };
      open.onsuccess = function () {
        var db = open.result, found = {};
        if (!db.objectStoreNames.contains(store)) { db.close(); resolve(found); return; }
        var tx = db.transaction(store, "readonly");
        var cursor = tx.objectStore(store).openCursor();
        cursor.onsuccess = function () {
          var at = cursor.result;
          if (at) { found[at.key] = at.value; at.continue(); }
        };
        tx.oncomplete = function () { db.close(); resolve(found); };
        tx.onerror = tx.onabort = function () { db.close(); reject(tx.error); };
      };
    });
  }
  function json(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; }
  }
  function base64(buffer) {
    return btoa(String.fromCharCode.apply(null, new Uint8Array(buffer)));
  }

  return Promise.all([all("quazar-crypto", "keys"), all("quazar-session", "kv")]).then(function (stores) {
    var identity = stores[0].identity, legacy = stores[0].legacy, copy = stores[1].auth;
    var keys = [], locked = 0;
    function add(key, current) {
      if (!key.seed) { locked++; return; }
      keys.push({ seed: base64(key.seed), publicKey: key.publicKeyB64, account: key.accountId || null, current: current });
    }
    if (identity) add(identity, true);
    ((legacy && legacy.keys) || []).forEach(function (key) { add(key, false); });

    var auth = (json("quazar-auth") || {}).state || {};
    return {
      token: auth.token || (copy && copy.token) || null,
      user: auth.user || null,
      keys: keys,
      locked: locked,
      trusted: json("quazar_trusted_keys"),
      pushAddress: localStorage.getItem("quazar-fcm-token"),
      theme: (json("quazar-theme-prefs") || {}).theme_mode || null,
    };
  });
}

/** Стереть вход и ключи: второй копии на телефоне быть не должно, иначе её не достанет «Катапультирование». */
function oldAppForget() {
  localStorage.clear();
  return Promise.all(["quazar-crypto", "quazar-session", "quazar-offline", "quazar-drafts"].map(function (name) {
    return new Promise(function (resolve, reject) {
      // Нет такой базы — создастся пустая, вреда от неё нет.
      var open = indexedDB.open(name);
      open.onerror = function () { reject(open.error); };
      open.onsuccess = function () {
        var db = open.result, stores = Array.from(db.objectStoreNames);
        if (!stores.length) { db.close(); resolve(); return; }
        var tx = db.transaction(stores, "readwrite");
        stores.forEach(function (store) { tx.objectStore(store).clear(); });
        tx.oncomplete = function () { db.close(); resolve(); };
        tx.onerror = tx.onabort = function () { db.close(); reject(tx.error); };
      };
    });
  }));
}
