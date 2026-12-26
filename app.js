'use strict';
const STATUSES = { planned: 'Запланирован', done: 'Состоялся', cancelled: 'Отменён', noShow: 'Неявка' };
const $ = (id) => document.getElementById(id);

const BLOCKED = '-'; // значение в списке пациентов: время занято без пациента
const SLOT_MINUTES = 60;
const DAY_NAMES = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];
const WORKDAY = ['09:00', '10:15', '11:30', '12:45', '15:00', '17:00', '19:00', '21:00'];
// Индекс 0 = понедельник
const DEFAULT_SCHEDULE = [WORKDAY, WORKDAY, WORKDAY, WORKDAY, WORKDAY, [], []];

// Разовая правка сохранённого графика: субботнее окно 12:00 убрано
function dropSaturdaySlot() {
  if (localStorage.getItem('noSaturdayNoon')) return;
  for (const [key, pick] of [['schedule', (v) => v], ['prices', (v) => v?.lowSlots]]) {
    try {
      const value = JSON.parse(localStorage.getItem(key));
      const week = pick(value);
      if (week?.[5]) {
        week[5] = week[5].filter((t) => t !== '12:00');
        localStorage.setItem(key, JSON.stringify(value));
      }
    } catch { /* повреждённое значение заменится стандартным при чтении */ }
  }
  localStorage.setItem('noSaturdayNoon', '1');
}
dropSaturdaySlot();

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

const PX_PER_MIN = 0.6; // масштаб: час = 36 px
const minuteOf = (ms) => new Date(ms).getHours() * 60 + new Date(ms).getMinutes();
const toMinutes = (time) => time.split(':').reduce((h, m) => h * 60 + Number(m), 0);

function renderGrid() {
  const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
  const weekEnd = addDays(weekStart, 7);
  const active = state.appointments
    .filter((a) => a.status !== 'cancelled' && a.start >= weekStart && a.start < weekEnd)
    .sort((a, b) => a.start - b.start);
  // Воскресенье показываем, только если в нём что-то есть
  const count = schedule[6].length || active.some((a) => a.start >= days[6]) ? 7 : 6;

  // Границы шкалы: от самого раннего начала до самого позднего конца, по целым часам
  const starts = [...schedule.flat().map(toMinutes), ...active.map((a) => minuteOf(a.start))];
  const ends = [...schedule.flat().map((t) => toMinutes(t) + SLOT_MINUTES), ...active.map((a) => minuteOf(a.start) + a.duration)];
  const from = starts.length ? Math.floor(Math.min(...starts) / 60) * 60 : 9 * 60;
  const to = ends.length ? Math.min(24 * 60, Math.ceil(Math.max(...ends) / 60) * 60) : 18 * 60;

  const place = (node, minute, duration) => {
    node.style.top = `${(minute - from) * PX_PER_MIN}px`;
    if (duration) node.style.height = `${Math.min(duration, to - minute) * PX_PER_MIN}px`;
    return node;
  };
  const column = (className) => {
    const col = el('div', undefined, className);
    col.style.height = `${(to - from) * PX_PER_MIN}px`;
    return col;
  };

  const head = el('div', undefined, 'cal-row');
  head.append(el('span', '', 'axis'));
  const body = el('div', undefined, 'cal-row');
  const axis = column('axis');
  for (let m = from; m < to; m += 60) axis.append(place(el('span', `${m / 60}:00`), m));
  body.append(axis);

  days.slice(0, count).forEach((day, i) => {
    head.append(el('b', `${DAY_NAMES[i]} ${new Date(day).getDate()}`));
    const col = column('day');
    const appts = active.filter((a) => a.start >= day && a.start < addDays(day, 1));

    for (const time of schedule[i]) {
      const start = atTime(day, time);
      if (appts.some((a) => overlapsSlot(a, start))) continue; // окно занято, его закроет красный блок
      const price = slotPrice(start);
      const b = el('button', time, `free${price < prices.base ? ' low' : ''}${start < Date.now() ? ' past' : ''}`);
      b.type = 'button';
      b.setAttribute('aria-label', `Свободно ${fmtDay.format(start)} ${time}, ${money(price)}`);
      b.onclick = () => openForm(undefined, start);
      col.append(place(b, toMinutes(time), SLOT_MINUTES));
    }

    // Записи, поставленные внахлёст, разводим по соседним дорожкам, чтобы не прятали друг друга
    const lanes = [];
    const blocks = appts.map((a) => {
      let lane = lanes.findIndex((busyUntil) => busyUntil <= a.start);
      if (lane < 0) lane = lanes.length;
      lanes[lane] = endOf(a);
      return { a, lane };
    });
    for (const { a, lane } of blocks) {
      const b = el('button', undefined, 'busy');
      b.type = 'button';
      b.append(el('span', fmtTime.format(a.start)));
      if (a.duration >= 45) b.append(el('span', fmtTime.format(endOf(a)))); // в низком блоке место только для начала
      b.setAttribute('aria-label', `Занято ${fmtDay.format(a.start)} ${timeRange(a)}`);
      b.onclick = () => openView(a.id);
      place(b, minuteOf(a.start), a.duration);
      b.style.left = `${(lane / lanes.length) * 100}%`;
      b.style.width = `${100 / lanes.length}%`;
      col.append(b);
    }
    body.append(col);
  });

  $('grid').replaceChildren(head, body);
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
    item.append(el('b', timeRange(a)), el('span', `${a.seriesId ? '↻ ' : ''}${clientOf(a).name}`), el('small', STATUSES[a.status]));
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
    ['Повтор', a.seriesId ? 'постоянный приём' : 'разовый'], ['Телефон', c.phone || 'не указан'], ['Стоимость', a.clientId === null ? 'нет' : money(priceOf(a))], ['Статус', STATUSES[a.status]], ['Пометка', a.note || 'нет']];
  $('viewFields').replaceChildren(...fields.flatMap(([k, v]) => [el('dt', k), el('dd', v)]));
  $('cancelAppt').hidden = a.status === 'cancelled';
  $('cancelSeries').hidden = a.status === 'cancelled' || !a.seriesId;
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
  $('duration').value = a?.duration ?? SLOT_MINUTES;
  $('status').value = a?.status ?? 'planned';
  $('note').value = a?.note ?? '';
  priceTouched = Boolean(a); // у готовой записи цена уже оговорена
  $('price').value = a ? (a.clientId === null ? '' : priceOf(a)) : slotPrice(new Date($('start').value).getTime());
  $('slotPriceBtn').hidden = !(slot && !a);

  // Повтор настраивается у новой или разовой записи; у серии выбираем, что менять
  const inSeries = Boolean(a?.seriesId);
  const first = new Date($('start').value);
  $('repeatKind').value = '';
  $('repeatKindLabel').hidden = inSeries;
  $('scopeLabel').hidden = !inSeries;
  $('scope').value = 'one';
  $('period').value = 'week';
  $('times').value = 1;
  repeatTouched = false;
  repeatDefaults();
  showRepeat();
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

let repeatTouched = false; // доктор сам менял дни или дату окончания

// День недели и срок берём из даты первого приёма, пока их не поменяли руками
function repeatDefaults() {
  if (repeatTouched || !$('start').value) return;
  const first = new Date($('start').value);
  for (const box of $('weekdays').querySelectorAll('input')) box.checked = Number(box.value) === weekday(first.getTime());
  if ($('period').value !== 'month') $('times').value = 1;
  const until = new Date(first);
  until.setMonth(until.getMonth() + 3);
  $('until').value = toInput(until.getTime()).slice(0, 10);
}

function showRepeat() {
  const on = !$('repeatKindLabel').hidden && $('repeatKind').value === 'series';
  $('repeatBox').hidden = !on;
  $('times').required = $('until').required = on;
}

const checkedDays = () => [...$('weekdays').querySelectorAll('input:checked')].map((b) => Number(b.value));

// Даты постоянного приёма. Возвращает { starts } или { error }
function seriesStarts(first) {
  const days = checkedDays();
  const count = Number($('times').value);
  const monthly = $('period').value === 'month';
  const every = { week2: 2, week3: 3 }[$('period').value] ?? 1; // берём каждую N-ю неделю
  if (!days.length) return { error: 'Отметь дни недели.' };
  if (!monthly && count !== days.length) return { error: `Приёмов за период: ${count}. Отметь столько же дней (сейчас ${days.length}).` };
  const perDay = count / days.length;
  if (monthly && (!Number.isInteger(perDay) || perDay > 4)) {
    return { error: 'В месяц: число приёмов должно делиться на число дней, не больше 4 на каждый день.' };
  }
  const last = new Date(`${$('until').value}T23:59`).getTime();
  const limit = new Date(first);
  limit.setFullYear(limit.getFullYear() + 1);
  if (!(last >= first) || last > limit.getTime() + 86400000) return { error: 'Дата окончания: не раньше первого приёма и не дальше года.' };

  // Для «в месяц»: какие по счёту такие дни недели в месяце брать (0 = первый)
  const nth = (ms) => Math.floor((new Date(ms).getDate() - 1) / 7);
  const chosen = new Set(Array.from({ length: perDay }, (_, k) => (Math.min(nth(first), 3) + Math.round((k * 4) / perDay)) % 4));

  // Номер недели от недели первого приёма: 0, 1, 2...
  const weekNo = (ms) => Math.round((mondayOf(ms) - mondayOf(first)) / (7 * 86400000));

  const starts = [];
  for (let n = 0, t = first; t <= last; t = addDays(first, ++n)) {
    if (days.includes(weekday(t)) && (monthly ? chosen.has(nth(t)) : weekNo(t) % every === 0)) starts.push(t);
  }
  return starts.length ? { starts } : { error: 'До этой даты нет ни одного подходящего дня.' };
}

// Следующие запланированные приёмы той же серии
const nextInSeries = (a) => state.appointments.filter((b) =>
  b.seriesId === a.seriesId && b.id !== a.id && b.start > a.start && b.status === 'planned');

// Переносим на остальные только то, что доктор действительно изменил
function applyChanges(before, after, target) {
  const result = { ...target };
  for (const key of ['clientId', 'duration', 'note']) {
    if (after[key] !== before[key]) result[key] = after[key];
  }
  if (priceTouched && after.price !== priceOf(before)) result.price = after.price;
  if (after.start !== before.start) {
    const midnight = (ms) => new Date(ms).setHours(0, 0, 0, 0);
    const dayShift = Math.round((midnight(after.start) - midnight(before.start)) / 86400000);
    result.start = atTime(addDays(target.start, dayShift), toInput(after.start).slice(11));
  }
  return result;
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
  const before = state.appointments.find((x) => x.id === currentId);
  const appt = {
    id: currentId ?? newId(),
    clientId: client?.id ?? null,
    start: new Date($('start').value).getTime(),
    duration: Number($('duration').value),
    status: $('status').value,
    note: $('note').value.trim(),
    price: blocked ? null : Number($('price').value),
    seriesId: before?.seriesId,
  };

  let batch = [appt];
  if (!$('repeatBox').hidden) {
    const { starts, error } = seriesStarts(appt.start);
    if (error) return alert(error);
    appt.seriesId = newId();
    const copy = (start) => ({ ...appt, id: newId(), start, status: 'planned',
      price: blocked ? null : priceTouched ? appt.price : slotPrice(start) });
    // Имеющаяся запись остаётся как есть и становится первой в серии
    const day = new Date(appt.start).setHours(0, 0, 0, 0);
    batch = before ? [appt, ...starts.filter((t) => t >= addDays(day, 1)).map(copy)] : starts.map(copy);
    const range = `${fmtDay.format(batch[0].start)} — ${fmtDay.format(batch.at(-1).start)}`;
    if (!confirm(`Записей будет: ${batch.length}.\n${range}\nСохранить?`)) return;
  } else if (before?.seriesId && $('scope').value === 'next') {
    batch = [appt, ...nextInSeries(before).map((b) => applyChanges(before, appt, b))];
  }

  // Пересечения ищем только с записями, которые сейчас не меняются
  const ids = new Set(batch.map((b) => b.id));
  const busy = batch.filter((b) => b.status !== 'cancelled' && state.appointments.some((x) =>
    !ids.has(x.id) && x.status !== 'cancelled' && b.start < endOf(x) && x.start < endOf(b)));
  if (busy.length) {
    const dates = busy.slice(0, 5).map((b) => `${fmtDay.format(b.start)} ${fmtTime.format(b.start)}`).join('\n');
    if (!confirm(`Пересечения с другими записями (${busy.length}):\n${dates}\nВсё равно сохранить?`)) return;
  }

  try {
    await write((clients, appointments) => {
      if (client) clients.put(client);
      batch.forEach((b) => appointments.put(b));
    });
  } catch (e) {
    return alert(`Не удалось сохранить: ${e?.message ?? e}`);
  }
  $('formDlg').close();
  weekStart = mondayOf(batch[0].start); // показываем неделю сохранённой записи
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

async function cancelAppointment(withNext) {
  const a = state.appointments.find((x) => x.id === currentId);
  const batch = withNext ? [a, ...nextInSeries(a)] : [a];
  if (!confirm(withNext ? `Отменить приёмов: ${batch.length}?` : 'Отменить этот приём?')) return;
  try {
    await write((_, appointments) => batch.forEach((b) => appointments.put({ ...b, status: 'cancelled' })));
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
$('cancelAppt').onclick = () => cancelAppointment(false);
$('cancelSeries').onclick = () => cancelAppointment(true);
DAY_NAMES.forEach((name, i) => {
  const box = el('input');
  box.type = 'checkbox';
  box.value = i;
  // «В неделю»: число раз равно числу отмеченных дней, подставляем сами
  box.onchange = () => { if ($('period').value !== 'month') $('times').value = checkedDays().length || 1; };
  const label = el('label', name);
  label.prepend(box);
  $('weekdays').append(label);
});
$('repeatKind').onchange = showRepeat;
$('weekdays').addEventListener('change', () => { repeatTouched = true; });
$('until').onchange = () => { repeatTouched = true; };
$('clientId').onchange = fillClient;
$('price').oninput = () => { priceTouched = true; };
$('start').onchange = () => {
  repeatDefaults();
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
