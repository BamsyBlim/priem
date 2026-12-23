'use strict';
// Шифрование копии: пароль -> ключ (PBKDF2) -> AES-GCM. Всё встроено в браузер.
const ITERATIONS = 600000; // намеренно медленно, чтобы пароль было дорого перебирать

const toB64 = (bytes) => {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s);
};
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(password, salt) {
  const raw = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' },
    raw, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

async function encryptBackup(data, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt);
  const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(data)));
  return JSON.stringify({ app: 'priem', version: 1, salt: toB64(salt), iv: toB64(iv), data: toB64(cipher) });
}

async function decryptBackup(text, password) {
  const box = JSON.parse(text);
  if (box.app !== 'priem' || box.version !== 1) throw new Error('Это не копия этого приложения.');
  const key = await deriveKey(password, fromB64(box.salt));
  let plain;
  try {
    plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(box.iv) }, key, fromB64(box.data));
  } catch {
    throw new Error('Неверный пароль или файл повреждён.');
  }
  const data = JSON.parse(new TextDecoder().decode(plain));
  if (!Array.isArray(data.clients) || !Array.isArray(data.appointments)) throw new Error('В копии нет данных.');
  return data;
}
