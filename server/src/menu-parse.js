/**
 * Разбор таблицы с меню на неделю (CSV из Google Таблицы) в меню по дням: 1 = пн … 7 = вс.
 *
 * Понимает три вида:
 *  - столбцы по порядку: слева необязательный столбец с датами недели («14.12-18.12»), дальше пн, вт, ср…;
 *  - строка с названиями дней («Понедельник» или «пн»), блюда — в столбцах под ними;
 *  - названия дней в первом столбце, блюда — справа и в строках ниже.
 *
 * Полное меню с ценами разбирает parsePriceMenu ниже.
 *
 * Прочерк — «блюда нет». Строки, одинаковые во все дни (напиток, хлеб), идут отдельно: они мельче внизу экрана.
 */

const DAY_RE = [
  /^(понедельник|пн)(?![а-я])/, /^(вторник|вт)(?![а-я])/, /^(среда|ср)(?![а-я])/, /^(четверг|чт)(?![а-я])/,
  /^(пятница|пт)(?![а-я])/, /^(суббота|сб)(?![а-я])/, /^(воскресенье|вс)(?![а-я])/,
];
const RANGE_RE = /(\d{1,2})\.(\d{1,2})(?:\.\d{2,4})?\s*[-–—]\s*(\d{1,2})\.(\d{1,2})/;
const DASH_RE = /^[-–—]+$/;

const tidy = (s) => String(s ?? '').replace(/\s+/g, ' ').replace(/ ([:,;.])(?= |$)/g, '$1').trim();
const key = (s) => s.toLocaleLowerCase('ru');
const dayOf = (cell) => DAY_RE.findIndex((re) => re.test(key(cell))) + 1; // 0 — не день недели

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; } else if (c !== '\r') cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** Столбцы дней: [{ day, cells }] */
function dayColumns(rows) {
  const width = Math.max(0, ...rows.map((r) => r.length));
  const column = (c, from = 0) => rows.slice(from).map((r) => r[c] ?? '');

  const head = rows.findIndex((r) => r.filter(dayOf).length >= 2);
  if (head >= 0) return rows[head].flatMap((cell, c) => (dayOf(cell) ? [{ day: dayOf(cell), cells: column(c, head + 1) }] : []));

  const first = rows.findIndex((r) => dayOf(r[0] ?? ''));
  if (first >= 0) {
    const days = [];
    for (const r of rows.slice(first)) {
      const day = dayOf(r[0]);
      if (day) days.push({ day, cells: [] });
      days.at(-1).cells.push(r.slice(1).filter(Boolean).join(' — '));
    }
    return days;
  }

  let start = 0;
  while (start < width && column(start).every((v) => !v)) start++;
  if (column(start).some((v) => RANGE_RE.test(v))) start++;
  return Array.from({ length: Math.min(7, width - start) }, (_, i) => ({ day: i + 1, cells: column(start + i) }));
}

/** Последний миг недели, на которую составлено меню (Date), или null, если дат в таблице нет. Год — ближайший к now. */
function weekEnd(text, now) {
  const [, d, m] = text.match(RANGE_RE) ?? [];
  if (!d || +m < 1 || +m > 12 || +d < 1 || +d > 31) return null;
  const start = [-1, 0, 1]
    .map((y) => new Date(now.getFullYear() + y, m - 1, d))
    .sort((a, b) => Math.abs(a - now) - Math.abs(b - now))[0];
  return new Date(start.getFullYear(), start.getMonth(), start.getDate() + 7 - ((start.getDay() + 6) % 7));
}

/** { week: '14.12-18.12' | null, until: ISO | null, days: { 1: { dishes: [], extras: [] }, … } } — дней без меню в days нет. */
export function parseMenu(csv, now = new Date()) {
  const rows = parseCsv(csv).map((r) => r.map(tidy));
  const columns = dayColumns(rows).map(({ day, cells }) => ({
    day,
    lines: cells.filter((v) => v && !DASH_RE.test(v)),
    dash: cells.some((v) => DASH_RE.test(v)),
  }));
  const filled = columns.filter((c) => c.lines.length);
  const sets = filled.map((c) => new Set(c.lines.map(key)));
  const common = (line) => filled.length > 1 && sets.every((s) => s.has(key(line)));

  const days = {};
  for (const { day, lines, dash } of filled) {
    let dishes = lines.filter((l) => !common(l));
    let extras = lines.filter(common);
    if (!dishes.length) {
      if (dash) continue; // вместо блюд прочерки, остались только напиток и хлеб — в этот день ланча нет
      [dishes, extras] = [extras, []];
    }
    days[day] ??= { dishes, extras };
  }
  const week = rows.flat().map((v) => v.match(RANGE_RE)?.[0]).find(Boolean) ?? null;
  return { week, until: week ? weekEnd(week, now)?.toISOString() ?? null : null, days };
}


// ---------- Полное меню: разделы, блюда, цены ----------

const HEAD = {
  section: /^(раздел|категори|групп)/,
  name: /^(блюд|назван|наименован|позици|товар)/,
  about: /^(описан|состав)/,
  weight: /^(вес|выход|об[ъь]?[её]м|порци|граммовк)/,
  price: /^(цен|стоимост)/,
  stop: /^стоп/,
};
const NOT_STOP = /^(false|ложь|нет|0|[-–—]+)$/; // снятый флажок Google отдаёт как FALSE
const PRICE_LIKE = /^(от )?(р\.|₽)? ?\d[\d ]*([.,]\d{1,2})?( ?\/ ?\d[\d ]*)*( ?(₽|р|руб)\.?)?$/i;

/** «250», «250,00 ₽», «р.250», «1200 руб.» → «250 ₽», «1 200 ₽». Цену словами («по весу») не меняет. */
export function formatPrice(raw) {
  let s = tidy(raw);
  if (!/\d/.test(s)) return DASH_RE.test(s) ? '' : s;
  s = s
    .replace(/^(?:р\.|руб\.?|₽) ?(.+)$/i, '$1 ₽')
    .replace(/(\d) ?(?:руб(?:лей|ля|ль)?|р)(?![а-яё])\.?/gi, '$1 ₽')
    .replace(/(\d)[.,]00(?!\d)/g, '$1')
    .replace(/(\d) (?=\d{3}(?!\d))/g, '$1')
    .replace(/(?<![\d.,])\d{4,6}(?!\d)/g, (n) => n.replace(/(?=(?:\d{3})+$)/g, '\u00a0'))
    .replace(/ ?₽/g, '\u00a0₽');
  return /[₽$€₸]/.test(s) || !/\d$/.test(s) ? s : `${s}\u00a0₽`;
}

/** Вес без единиц дополняется: «250» → «250 г», а в столбце «Объём» или «мл» — «250 мл». */
const formatWeight = (raw, unit) => (DASH_RE.test(raw) ? '' : /^[\d.,/ ]*\d$/.test(raw) ? `${raw}\u00a0${unit}` : raw);

/** Столбцы таблицы без заголовков: цена — столбец, где больше всего чисел (при равенстве правый: слева обычно вес), блюдо — первый из остальных. */
function guessColumns(rows) {
  const width = Math.max(0, ...rows.map((r) => r.length));
  const score = Array.from({ length: width }, (_, c) => rows.filter((r) => PRICE_LIKE.test(r[c] ?? '')).length);
  const price = score.lastIndexOf(Math.max(1, ...score));
  const rest = score.map((_, c) => c).filter((c) => c !== price && rows.some((r) => r[c]));
  return { price: price < 0 ? [] : [price], name: rest[0] ?? -1, about: rest.slice(1), weight: -1, stop: -1, section: -1 };
}

/**
 * Меню с ценами: { sections: [{ name, dishes: [{ name, about, weight, price }] }], count, stopped } — сколько блюд показано и скрыто.
 *
 * Столбцы узнаются по заголовкам: «Раздел», «Блюдо», «Описание», «Вес», «Цена», «Стоп», порядок любой, обязательны блюдо и цена.
 * Раздел можно указать и отдельной строкой, где заполнена одна ячейка. Без заголовков таблица читается как «блюдо … цена».
 * Блюдо с любой отметкой в столбце «Стоп» (или со словом «стоп» вместо цены) на экран не попадает.
 */
export function parsePriceMenu(csv) {
  const rows = parseCsv(csv).map((r) => r.map(tidy));
  const find = (r, re) => r.findIndex((v) => re.test(key(v)));
  const head = rows.findIndex((r) => find(r, HEAD.name) >= 0 && find(r, HEAD.price) >= 0);
  const all = (r, re) => r.flatMap((v, c) => (re.test(key(v)) ? [c] : []));
  const h = rows[head];
  const col = h
    ? { price: all(h, HEAD.price), name: find(h, HEAD.name), about: all(h, HEAD.about), weight: find(h, HEAD.weight), stop: find(h, HEAD.stop), section: find(h, HEAD.section) }
    : guessColumns(rows);
  if (!col.price.length) return { sections: [], count: 0, stopped: 0 };
  const unit = h && /мл|об[ъь]?[её]м/.test(key(h[col.weight] ?? '')) ? 'мл' : 'г';

  const sections = new Map(); // раздел, встретившийся дважды, собирается в один
  let current = '';
  let count = 0;
  let stopped = 0;
  for (const r of rows.slice(head + 1)) {
    const at = (c) => r[c] ?? '';
    const filled = r.filter(Boolean);
    if (!filled.length) continue;
    if (at(col.section)) current = at(col.section);
    const name = at(col.name);
    if (col.section < 0 && filled.length === 1 && !PRICE_LIKE.test(filled[0])) { current = filled[0]; continue; }
    if (!name || DASH_RE.test(name)) continue;
    const prices = col.price.map(at).filter((v) => v && !DASH_RE.test(v));
    const mark = key(at(col.stop));
    if ((mark && !NOT_STOP.test(mark)) || filled.some((v) => key(v) === 'стоп')) { stopped++; continue; }
    count++;
    const k = key(current);
    if (!sections.has(k)) sections.set(k, { name: current.slice(0, 60), dishes: [] });
    sections.get(k).dishes.push({
      name: name.slice(0, 120),
      about: col.about.map(at).filter((v) => v && !DASH_RE.test(v)).join(', ').slice(0, 200),
      weight: formatWeight(at(col.weight), unit).slice(0, 30),
      price: prices.map(formatPrice).join(' / ').slice(0, 24),
    });
  }
  return { sections: [...sections.values()], count, stopped };
}
