'use strict';
// IndexedDB: встроенная база браузера. «Хранилище» здесь похоже на таблицу в SQL.
const DB_NAME = 'priem';
const DB_VERSION = 2; // увеличивай только вместе с миграцией в onupgradeneeded

let dbPromise;
function openDb() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      // Только добавляем недостающее: имеющиеся записи не трогаются
      for (const name of ['clients', 'appointments', 'meta']) {
        if (!req.result.objectStoreNames.contains(name)) req.result.createObjectStore(name, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

let dataKey = null; // ключ живёт только в памяти, на диск не попадает

async function seal(record, key) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(record)));
  return { id: record.id, iv, data };
}

async function unseal(row, key) {
  if (!row.data) return row; // запись из старой версии, ещё не зашифрована
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: row.iv }, key, row.data);
  return JSON.parse(new TextDecoder().decode(plain));
}

// Одна транзакция: либо записалось всё, либо ничего (как BEGIN ... COMMIT).
// Шифруем ДО транзакции: пока ждём шифрование, IndexedDB успела бы её закрыть.
async function write(work, key = dataKey, lockRecord = null) {
  if (!key) throw new Error('Приложение заблокировано.');
  const ops = [];
  const recorder = (store) => ({
    put: (record) => ops.push({ store, record }),
    clear: () => ops.push({ store }),
  });
  work(recorder('clients'), recorder('appointments'));
  for (const op of ops) if (op.record) op.row = await seal(op.record, key);

  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['clients', 'appointments', 'meta'], 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error);
    for (const { store, row } of ops) {
      if (row) tx.objectStore(store).put(row);
      else tx.objectStore(store).clear();
    }
    if (lockRecord) tx.objectStore('meta').put(lockRecord);
  });
}

const request = (req) => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

async function readAll(key = dataKey) {
  const db = await openDb();
  const tx = db.transaction(['clients', 'appointments']);
  const rows = await Promise.all(['clients', 'appointments'].map((n) => request(tx.objectStore(n).getAll())));
  const [clients, appointments] = await Promise.all(rows.map((list) => Promise.all(list.map((r) => unseal(r, key)))));
  return { clients, appointments };
}

async function readLock() {
  const db = await openDb();
  return request(db.transaction('meta').objectStore('meta').get('lock'));
}

async function wipeAll() {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['clients', 'appointments', 'meta'], 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error);
    for (const name of ['clients', 'appointments', 'meta']) tx.objectStore(name).clear();
  });
}
