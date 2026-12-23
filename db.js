'use strict';
// IndexedDB: встроенная база браузера. «Хранилище» здесь похоже на таблицу в SQL.
const DB_NAME = 'priem';
const DB_VERSION = 1; // увеличивай только вместе с миграцией в onupgradeneeded

let dbPromise;
function openDb() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('clients', { keyPath: 'id' });
      req.result.createObjectStore('appointments', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

// Одна транзакция: либо записалось всё, либо ничего (как BEGIN ... COMMIT)
async function write(work) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['clients', 'appointments'], 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = tx.onerror = () => reject(tx.error);
    work(tx.objectStore('clients'), tx.objectStore('appointments'));
  });
}

async function readAll() {
  const db = await openDb();
  const tx = db.transaction(['clients', 'appointments']);
  const all = (name) => new Promise((resolve, reject) => {
    const req = tx.objectStore(name).getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const [clients, appointments] = await Promise.all([all('clients'), all('appointments')]);
  return { clients, appointments };
}
