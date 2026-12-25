'use strict';
const STATUSES = { planned: 'Запланирован', done: 'Состоялся', cancelled: 'Отменён', noShow: 'Неявка' };
const $ = (id) => document.getElementById(id);

const BLOCKED = '-'; // значение в списке пациентов: время занято без пациента
const SLOT_MINUTES = 50;
const DAY_NAMES = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const WORKDAY = ['09:00', '10:15', '11:30', '12:45', '15:00', '17:00', '19:00', '21:00'];
// Индекс 0 = понедельник
const DEFAULT_SCHEDULE = [WORKDAY, WORKDAY, WORKDAY, WORKDAY, WORKDAY, ['12:00'], []];

function loadSchedule() {
  try {
    const saved = JSON.parse(localStorage.getItem('schedule'));
    if (Array.isArray(saved) && saved.length === 7) return saved;
  } catch { /* повреждённое значение: берём стандартное */ }
  return DEFAULT_SCHEDULE;
}
let schedule = loadSchedule();

// lowSlots: окна шаблона со сниженной ценой; overrides: цена окна на конкретную дату
const DEFAULT_PRICES = { base: 16000, low: 12000, lowSlots: [[], [], [], [], [], [], []], overrides: {} };
function loadPrices() {
  try {
    const saved = JSON.parse(localStorage.getItem('prices'));
    if (saved?.lowSlots?.length === 7) return saved;
  } catch { /* повреждённое значение: берём стандартное */ }
  return structuredClone(DEFAULT_PRICES);
}
let prices = loadPrices();
let priceTouched = false; // доктор вписал цену руками, не перетираем её

const money = (n) => `${n.toLocaleString('ru-RU')} руб.`;
const weekday = (ms) => (new Date(ms).getDay() + 6) % 7;
const overlapsSlot = (a, start) => start < endOf(a) && a.start < start + SLOT_MINUTES * 60000;

// Цена окна: правка на дату, затем шаблон, иначе обычная
function slotPrice(start) {
  const day = new Date(start).setHours(0, 0, 0, 0);
  const times = schedule[weekday(start)];
  const time = toInput(start).slice(11);
  // Сдвинутый приём берёт цену окна, которое он задевает
  const slot = times.includes(time) ? time
    : times.find((t) => overlapsSlot({ start, duration: SLOT_MINUTES }, atTime(day, t)));
  const at = slot ? atTime(day, slot) : start;
  return prices.overrides[toInput(at)]
    ?? (slot && prices.lowSlots[weekday(start)].includes(slot) ? prices.low : prices.base);
}
const priceOf = (a) => a.price ?? slotPrice(a.start);

// Сдвиг по календарю, а не на 24 часа: так не ломается при переводе часов
const addDays = (ms, n) => new Date(ms).setDate(new Date(ms).getDate() + n);
const mondayOf = (ms) => {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return addDays(d.getTime(), -((d.getDay() + 6) % 7));
};
const atTime = (day, time) => new Date(day).setHours(...time.split(':').map(Number), 0, 0);
let weekStart = mondayOf(Date.now());

let state = { clients: [], appointments: [] };
let currentId = null; // какая запись открыта
let backupFile = null;

const clientOf = (a) => a.clientId === null
  ? { name: 'Занято', phone: '' }
  : state.clients.find((c) => c.id === a.clientId) ?? { name: 'Без имени', phone: '' };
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
  renderGrid();
  renderList();
}

function renderGrid() {
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const inWeek = state.appointments.filter((a) =>
    a.status !== 'cancelled' && a.start >= weekStart && a.start < addDays(weekStart, 7));
  // Воскресенье показываем, только если в нём что-то есть
  const count = schedule[6].length || inWeek.some((a) => a.start >= days[6]) ? 7 : 6;
  // Своя строка нужна только записи, которая не задевает ни одного типового окна
  const extra = inWeek.filter((a) => {
    const day = new Date(a.start).setHours(0, 0, 0, 0);
    return !schedule[weekday(day)].some((t) => overlapsSlot(a, atTime(day, t)));
  });
  const times = [...new Set([...schedule.flat(), ...extra.map((a) => toInput(a.start).slice(11))])].sort();

  const head = el('tr');
  head.append(el('th'));
  days.slice(0, count).forEach((d, i) => head.append(el('th', `${DAY_NAMES[i]} ${new Date(d).getDate()}`)));

  const rows = times.map((time) => {
    const tr = el('tr');
    tr.append(el('th', time));
    days.slice(0, count).forEach((day, i) => {
      const td = el('td');
      const start = atTime(day, time);
      // В типовом окне показываем всё, что с ним пересекается, вне шаблона только внеплановые
      const busy = schedule[i].includes(time)
        ? inWeek.find((a) => overlapsSlot(a, start))
        : extra.find((a) => a.start === start);
      if (busy) {
        const b = el('button', toInput(busy.start).slice(11), 'busy');
        b.type = 'button';
        b.setAttribute('aria-label', `Занято ${fmtDay.format(busy.start)} ${timeRange(busy)}`);
        b.onclick = () => openView(busy.id);
        td.append(b);
      } else if (schedule[i].includes(time)) {
        const price = slotPrice(start);
        const b = el('button', '+', `free${price < prices.base ? ' low' : ''}${start < Date.now() ? ' past' : ''}`);
        b.type = 'button';
        b.setAttribute('aria-label', `Свободно ${fmtDay.format(start)} ${time}, ${money(price)}`);
        b.onclick = () => openForm(undefined, start);
        td.append(b);
      }
      tr.append(td);
    });
    return tr;
  });
  $('grid').replaceChildren(head, ...rows);
  $('legend').textContent = `Красное занято. Свободное: белое ${money(prices.base)}, зелёное дешевле (${money(prices.low)}).`;
  const short = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'short' });
  $('weekTitle').textContent = `${short.format(weekStart)} – ${short.format(days[6])}`;
}

function renderList() {
  const rows = state.appointments
    .filter((a) => a.start >= weekStart && a.start < addDays(weekStart, 7))
    .sort((a, b) => a.start - b.start);

  const list = $('list');
  list.replaceChildren();
  if (!rows.length) list.append(el('p', 'На этой неделе записей нет.', 'empty'));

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

function openSchedule() {
  const field = (title, className, times) => {
    const input = el('input', undefined, className);
    input.value = times.join(', ');
    const label = el('label', title);
    label.append(input);
    return label;
  };
  $('basePrice').value = prices.base;
  $('lowPrice').value = prices.low;
  $('scheduleFields').replaceChildren(...DAY_NAMES.flatMap((name, i) => [
    field(`${name}: время приёма`, 'times', schedule[i]),
    field(`${name}: из них по сниженной цене`, 'lowTimes', prices.lowSlots[i]),
  ]));
  $('scheduleDlg').showModal();
}

// "9:00, 10.15" -> ['09:00', '10:15']; при опечатке возвращает null
function parseTimes(text) {
  const result = [];
  for (const part of text.split(/[,;\s]+/).filter(Boolean)) {
    const m = part.match(/^([01]?\d|2[0-3])[:.]([0-5]\d)$/);
    if (!m) return null;
    result.push(`${m[1].padStart(2, '0')}:${m[2]}`);
  }
  return [...new Set(result)].sort();
}

function saveSchedule(event) {
  event.preventDefault();
  const read = (selector) => [...$('scheduleFields').querySelectorAll(selector)].map((i) => parseTimes(i.value));
  const next = read('.times');
  const lowSlots = read('.lowTimes');
  const bad = next.findIndex((t, i) => !t || !lowSlots[i] || lowSlots[i].some((x) => !t.includes(x)));
  if (bad >= 0) return alert(`Проверь «${DAY_NAMES[bad]}»: пример 9:00, 10:15. Время со сниженной ценой должно быть и в расписании.`);
  const nextPrices = { ...prices, base: Number($('basePrice').value), low: Number($('lowPrice').value), lowSlots };
  try {
    localStorage.setItem('schedule', JSON.stringify(next));
    localStorage.setItem('prices', JSON.stringify(nextPrices));
    prices = nextPrices;
  } catch (e) {
    return alert(`Не удалось сохранить: ${e.message}`);
  }
  schedule = next;
  $('scheduleDlg').close();
  render();
}

function openView(id) {
  currentId = id;
  const a = state.appointments.find((x) => x.id === id);
  const c = clientOf(a);
  $('viewName').textContent = c.name;
  const fields = [['Дата', fmtDay.format(a.start)], ['Время', timeRange(a)],
    ['Телефон', c.phone || 'не указан'], ['Стоимость', a.clientId === null ? 'нет' : money(priceOf(a))], ['Статус', STATUSES[a.status]], ['Пометка', a.note || 'нет']];
  $('viewFields').replaceChildren(...fields.flatMap(([k, v]) => [el('dt', k), el('dd', v)]));
  $('cancelAppt').hidden = a.status === 'cancelled';
  $('viewDlg').showModal();
}

function openForm(a, slot) {
  currentId = a?.id ?? null;
  $('formTitle').textContent = a ? 'Изменить запись' : 'Новая запись';

  const select = $('clientId');
  select.replaceChildren(new Option('Новый пациент', ''), new Option('Занято без пациента', BLOCKED));
  for (const c of [...state.clients].sort((x, y) => x.name.localeCompare(y.name, 'ru'))) {
    select.add(new Option(c.phone ? `${c.name}, ${c.phone}` : c.name, c.id));
  }
  select.value = a?.clientId === null ? BLOCKED : a?.clientId ?? '';
  fillClient();

  const nextHour = new Date();
  nextHour.setHours(nextHour.getHours() + 1, 0, 0, 0);
  $('start').value = toInput(a?.start ?? slot ?? nextHour.getTime());
  $('duration').value = a?.duration ?? 50;
  $('status').value = a?.status ?? 'planned';
  $('note').value = a?.note ?? '';
  priceTouched = Boolean(a); // у готовой записи цена уже оговорена
  $('price').value = a ? (a.clientId === null ? '' : priceOf(a)) : slotPrice(new Date($('start').value).getTime());
  $('slotPriceBtn').hidden = !(slot && !a);
  $('formDlg').showModal();
}

function fillClient() {
  const c = state.clients.find((x) => x.id === $('clientId').value);
  $('name').value = c?.name ?? '';
  $('phone').value = c?.phone ?? '';
  const blocked = $('clientId').value === BLOCKED;
  $('patientFields').hidden = blocked;
  $('name').required = !blocked;
  $('priceLabel').hidden = blocked;
  $('price').required = !blocked;
  if (!blocked && !$('price').value && $('start').value) $('price').value = slotPrice(new Date($('start').value).getTime());
}

// Два интервала пересекаются, если каждый начинается раньше, чем кончается другой
function findOverlap(a) {
  if (a.status === 'cancelled') return undefined;
  return state.appointments.find((b) =>
    b.id !== a.id && b.status !== 'cancelled' && a.start < endOf(b) && b.start < endOf(a));
}

async function saveForm(event) {
  event.preventDefault();
  const selected = $('clientId').value;
  const blocked = selected === BLOCKED;
  const name = $('name').value.trim();
  if (!blocked && !name) return alert('Укажи имя пациента.');

  const same = state.clients.some((c) => c.name.toLowerCase() === name.toLowerCase());
  if (!selected && same && !confirm('Пациент с таким именем уже есть. Создать ещё одного?')) return;

  const client = blocked ? null : { id: selected || newId(), name, phone: $('phone').value.trim() };
  const appt = {
    id: currentId ?? newId(),
    clientId: client?.id ?? null,
    start: new Date($('start').value).getTime(),
    duration: Number($('duration').value),
    status: $('status').value,
    note: $('note').value.trim(),
    price: blocked ? null : Number($('price').value),
  };
  const busy = findOverlap(appt);
  if (busy && !confirm(`Пересечение с записью ${timeRange(busy)}. Всё равно сохранить?`)) return;

  try {
    await write((clients, appointments) => { if (client) clients.put(client); appointments.put(appt); });
  } catch (e) {
    return alert(`Не удалось сохранить: ${e?.message ?? e}`);
  }
  $('formDlg').close();
  weekStart = mondayOf(appt.start); // показываем неделю сохранённой записи
  await refresh();
}

function saveSlotPrice() {
  const start = $('start').value;
  if (!start || !$('price').value || !$('price').checkValidity()) return alert('Укажи время и цену.');
  const next = { ...prices, overrides: { ...prices.overrides, [start]: Number($('price').value) } };
  try {
    localStorage.setItem('prices', JSON.stringify(next));
  } catch (e) {
    return alert(`Не удалось сохранить: ${e.message}`);
  }
  prices = next;
  $('formDlg').close();
  render();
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
    const text = await encryptBackup({ ...await readAll(), schedule, prices }, password);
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
      backupDone();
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
  backupDone();
}

function backupDone() {
  localStorage.setItem('lastBackup', Date.now());
  showBackupAge();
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
    if (Array.isArray(data.schedule) && data.schedule.length === 7) {
      localStorage.setItem('schedule', JSON.stringify(data.schedule));
      schedule = data.schedule;
    }
    if (data.prices?.lowSlots?.length === 7) {
      localStorage.setItem('prices', JSON.stringify(data.prices));
      prices = data.prices;
    }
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
$('price').oninput = () => { priceTouched = true; };
$('start').onchange = () => {
  if (!priceTouched && $('start').value) $('price').value = slotPrice(new Date($('start').value).getTime());
};
$('slotPriceBtn').onclick = saveSlotPrice;
$('form').onsubmit = saveForm;
$('prevWeek').onclick = () => { weekStart = addDays(weekStart, -7); render(); };
$('nextWeek').onclick = () => { weekStart = addDays(weekStart, 7); render(); };
$('weekTitle').onclick = () => { weekStart = mondayOf(Date.now()); render(); };
$('scheduleBtn').onclick = openSchedule;
$('scheduleForm').onsubmit = saveSchedule;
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
