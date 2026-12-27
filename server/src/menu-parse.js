/**
 * Разбор таблицы с меню на неделю (CSV из Google Таблицы) в меню по дням: 1 = пн … 7 = вс.
 *
 * Понимает три вида:
 *  - столбцы по порядку: слева необязательный столбец с датами недели («14.12-18.12»), дальше пн, вт, ср…;
 *  - строка с названиями дней («Понедельник» или «пн»), блюда — в столбцах под ними;
 *  - названия дней в первом столбце, блюда — справа и в строках ниже.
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

