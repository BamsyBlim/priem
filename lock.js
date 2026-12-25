'use strict';
const MIN_PASSWORD = 8;
const AWAY_LIMIT = 60 * 1000;     // свернули дольше минуты: снова пароль
const IDLE_LIMIT = 5 * 60 * 1000; // 5 минут без касаний: блокировка

let lockRecord; // соль и контрольный блок; самого пароля нигде нет
let changing = false;

// Блокировка = перезагрузка страницы: ключ и расшифрованные данные исчезают из памяти
const lockNow = () => location.reload();

function showLock() {
  const setup = changing || !lockRecord;
  $('app').hidden = true;
  $('lock').hidden = false;
  $('lockTitle').textContent = changing ? 'Новый пароль' : setup ? 'Придумай пароль' : 'Введите пароль';
  $('lockHint').textContent = setup
    ? `Не короче ${MIN_PASSWORD} символов. Без пароля записи не восстановить, только из резервной копии.` : '';
  $('repeatLabel').hidden = !setup;
  $('lockPassword2').required = setup;
  $('forgotBtn').hidden = setup;
  $('lockCancel').hidden = !changing;
  $('lockPassword').value = $('lockPassword2').value = '';
}

async function unlocked() {
  await refresh();
  $('lock').hidden = true;
  $('app').hidden = false;
  showBackupAge();
  idle();
}

async function submitLock(event) {
  event.preventDefault();
  const password = $('lockPassword').value;
  $('lockSubmit').disabled = true;
  try {
    if (changing || !lockRecord) {
      if (password.length < MIN_PASSWORD) return alert(`Пароль должен быть не короче ${MIN_PASSWORD} символов.`);
      if (password !== $('lockPassword2').value) return alert('Пароли не совпадают.');
      const salt = crypto.getRandomValues(new Uint8Array(16));
      const key = await deriveKey(password, salt);
      const data = await readAll(); // до смены пароля читаем старым ключом
      const record = { id: 'lock', salt, check: await seal({ id: 'check' }, key) };
      // Все записи и новый пароль сохраняются одной транзакцией
      await write((clients, appointments) => {
        data.clients.forEach((c) => clients.put(c));
        data.appointments.forEach((a) => appointments.put(a));
      }, key, record);
      lockRecord = record;
      dataKey = key;
      changing = false;
    } else {
      const key = await deriveKey(password, lockRecord.salt);
      try {
        await unseal(lockRecord.check, key);
      } catch {
        return alert('Неверный пароль.');
      }
      dataKey = key;
    }
    await unlocked();
  } catch (e) {
    alert(`Ошибка: ${e?.message ?? e}`);
  } finally {
    $('lockSubmit').disabled = false;
  }
}

async function forgot() {
  if (prompt('Все записи на этом телефоне будут удалены. Вернуть их можно только из резервной копии. Для подтверждения напиши СТЕРЕТЬ') !== 'СТЕРЕТЬ') return;
  try {
    await wipeAll();
    lockNow();
  } catch (e) {
    alert(`Не удалось стереть: ${e?.message ?? e}`);
  }
}

function showBackupAge() {
  const last = Number(localStorage.getItem('lastBackup'));
  const days = Math.floor((Date.now() - last) / 86400000);
  $('backupAge').textContent = !last ? 'Резервной копии ещё нет. Нажми «Копия».'
    : days >= 1 ? `Последняя копия: ${days} дн. назад.` : 'Последняя копия: меньше суток назад.';
}

let idleTimer;
let hiddenAt = 0;
function idle() {
  clearTimeout(idleTimer);
  if (dataKey) idleTimer = setTimeout(lockNow, IDLE_LIMIT);
}
['pointerdown', 'keydown', 'input'].forEach((t) => document.addEventListener(t, idle, true));

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    hiddenAt = Date.now();
    document.body.classList.add('covered'); // в переключателе приложений имён не видно
  } else if (dataKey && Date.now() - hiddenAt > AWAY_LIMIT) {
    lockNow();
  } else {
    document.body.classList.remove('covered');
  }
});

$('lockForm').onsubmit = submitLock;
$('forgotBtn').onclick = forgot;
$('lockBtn').onclick = lockNow;
$('passwordBtn').onclick = () => { changing = true; showLock(); };
$('lockCancel').onclick = () => { changing = false; $('lock').hidden = true; $('app').hidden = false; };

readLock()
  .then((record) => { lockRecord = record; showLock(); })
  .catch((e) => alert(`Не удалось открыть базу: ${e?.message ?? e}`));
