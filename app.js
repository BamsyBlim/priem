'use strict';
const STATUSES = { planned: 'Запланирован', done: 'Состоялся', cancelled: 'Отменён', noShow: 'Неявка' };
const $ = (id) => document.getElementById(id);

let state = { clients: [], appointments: [] };
let currentId = null; // какая запись открыта
let backupFile = null;

const clientOf = (a) => state.clients.find((c) => c.id === a.clientId) ?? { name: 'Без имени', phone: '' };
const fmtDay = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const fmtTime = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' });
const endOf = (a) => a.start + a.duration * 60000;
const timeRange = (a) => `${fmtTime.format(a.start)}–${fmtTime.format(endOf(a))}`;
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

// Дата для поля datetime-local нужна в местном времени, а не в UTC
function toInput(ms) {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 16);
}

// textContent вместо innerHTML: имя пациента никогда не выполнится как код
function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function refresh() {
  state = await readAll();
  render();
}

function render() {
  const today = new Date().setHours(0, 0, 0, 0);
  const rows = state.appointments
    .filter((a) => $('showPast').checked || a.start >= today)
    .sort((a, b) => a.start - b.start);

  const list = $('list');
  list.replaceChildren();
  if (!rows.length) list.append(el('p', 'Записей нет. Нажми «+ Запись».', 'empty'));

  let day = '';
  for (const a of rows) {
    const label = fmtDay.format(a.start);
    if (label !== day) list.append(el('h3', (day = label)));
    const item = el('button', undefined, `item ${a.status}`);
    item.type = 'button';
    item.append(el('b', timeRange(a)), el('span', clientOf(a).name), el('small', STATUSES[a.status]));
    item.onclick = () => openView(a.id);
    list.append(item);
  }
}

function openView(id) {
  currentId = id;
  const a = state.appointments.find((x) => x.id === id);
  const c = clientOf(a);
  $('viewName').textContent = c.name;
  const fields = [['Дата', fmtDay.format(a.start)], ['Время', timeRange(a)],
    ['Телефон', c.phone || 'не указан'], ['Статус', STATUSES[a.status]], ['Пометка', a.note || 'нет']];
  $('viewFields').replaceChildren(...fields.flatMap(([k, v]) => [el('dt', k), el('dd', v)]));
  $('cancelAppt').hidden = a.status === 'cancelled';
  $('viewDlg').showModal();
}

function openForm(a) {
  currentId = a?.id ?? null;
  $('formTitle').textContent = a ? 'Изменить запись' : 'Новая запись';

  const select = $('clientId');
  select.replaceChildren(new Option('Новый пациент', ''));
  for (const c of [...state.clients].sort((x, y) => x.name.localeCompare(y.name, 'ru'))) {
    select.add(new Option(c.phone ? `${c.name}, ${c.phone}` : c.name, c.id));
  }
  select.value = a?.clientId ?? '';
  fillClient();

  const nextHour = new Date();
  nextHour.setHours(nextHour.getHours() + 1, 0, 0, 0);
  $('start').value = toInput(a?.start ?? nextHour.getTime());
  $('duration').value = a?.duration ?? 50;
  $('status').value = a?.status ?? 'planned';
  $('note').value = a?.note ?? '';
  $('formDlg').showModal();
}

function fillClient() {
  const c = state.clients.find((x) => x.id === $('clientId').value);
  $('name').value = c?.name ?? '';
  $('phone').value = c?.phone ?? '';
}

// Два интервала пересекаются, если каждый начинается раньше, чем кончается другой
function findOverlap(a) {
  if (a.status === 'cancelled') return undefined;
  return state.appointments.find((b) =>
    b.id !== a.id && b.status !== 'cancelled' && a.start < endOf(b) && b.start < endOf(a));
}

async function saveForm(event) {
  event.preventDefault();
  const name = $('name').value.trim();
  if (!name) return alert('Укажи имя пациента.');

  const selected = $('clientId').value;
  const same = state.clients.some((c) => c.name.toLowerCase() === name.toLowerCase());
  if (!selected && same && !confirm('Пациент с таким именем уже есть. Создать ещё одного?')) return;

  const client = { id: selected || newId(), name, phone: $('phone').value.trim() };
  const appt = {
    id: currentId ?? newId(),
    clientId: client.id,
    start: new Date($('start').value).getTime(),
    duration: Number($('duration').value),
    status: $('status').value,
    note: $('note').value.trim(),
  };
  const busy = findOverlap(appt);
  if (busy && !confirm(`Пересечение с записью ${timeRange(busy)}. Всё равно сохранить?`)) return;

  try {
    await write((clients, appointments) => { clients.put(client); appointments.put(appt); });
  } catch (e) {
    return alert(`Не удалось сохранить: ${e?.message ?? e}`);
  }
  $('formDlg').close();
  if (appt.start < new Date().setHours(0, 0, 0, 0)) $('showPast').checked = true;
  await refresh();
}

async function cancelAppointment() {
  if (!confirm('Отменить этот приём?')) return;
  const a = state.appointments.find((x) => x.id === currentId);
  try {
    await write((_, appointments) => appointments.put({ ...a, status: 'cancelled' }));
  } catch (e) {
    return alert(`Не удалось отменить: ${e?.message ?? e}`);
  }
  $('viewDlg').close();
  await refresh();
}

async function makeBackup() {
  const password = $('password').value;
  if (password.length < 10) return alert('Пароль должен быть не короче 10 символов.');
  if (password !== $('password2').value) return alert('Пароли не совпадают.');
  try {
    const text = await encryptBackup(await readAll(), password);
    const date = toInput(Date.now()).slice(0, 10);
    backupFile = new File([text], `priem-${date}.json`, { type: 'application/json' });
    $('saveFileBtn').hidden = false;
  } catch (e) {
    alert(`Не удалось создать копию: ${e.message}`);
  }
}

// Отдельная кнопка: iOS открывает меню «Поделиться» только сразу после нажатия
async function saveBackupFile() {
  if (navigator.canShare?.({ files: [backupFile] })) {
    try {
      await navigator.share({ files: [backupFile] });
    } catch (e) {
      if (e.name !== 'AbortError') alert(`Не удалось сохранить: ${e.message}`);
    }
    return;
  }
  const link = el('a');
  link.href = URL.createObjectURL(backupFile);
  link.download = backupFile.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

async function restoreBackup() {
  const file = $('importFile').files[0];
  if (!file) return alert('Сначала выбери файл копии.');
  try {
    // Сначала расшифровываем и проверяем, и только потом трогаем базу
    const data = await decryptBackup(await file.text(), $('password').value);
    if (!confirm(`Заменить все текущие записи данными из копии (записей: ${data.appointments.length})?`)) return;
    await write((clients, appointments) => {
      clients.clear();
      appointments.clear();
      data.clients.forEach((c) => clients.put(c));
      data.appointments.forEach((a) => appointments.put(a));
    });
    $('backupDlg').close();
    await refresh();
    alert('Данные восстановлены.');
  } catch (e) {
    alert(`Не удалось восстановить: ${e?.message ?? e}`);
  }
}

for (const [value, label] of Object.entries(STATUSES)) $('status').add(new Option(label, value));
document.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => b.closest('dialog').close(); });
$('addBtn').onclick = () => openForm();
$('editBtn').onclick = () => {
  const a = state.appointments.find((x) => x.id === currentId);
  $('viewDlg').close();
  openForm(a);
};
$('cancelAppt').onclick = cancelAppointment;
$('clientId').onchange = fillClient;
$('form').onsubmit = saveForm;
$('showPast').onchange = render;
$('backupBtn').onclick = () => {
  $('password').value = $('password2').value = $('importFile').value = '';
  backupFile = null;
  $('saveFileBtn').hidden = true;
  $('backupDlg').showModal();
};
$('exportBtn').onclick = makeBackup;
$('saveFileBtn').onclick = saveBackupFile;
$('importBtn').onclick = restoreBackup;

navigator.storage?.persist?.(); // просим систему не удалять данные при нехватке места
navigator.serviceWorker?.register('sw.js');
refresh().catch((e) => alert(`Не удалось открыть базу: ${e?.message ?? e}`));
