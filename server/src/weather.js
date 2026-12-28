import fs from 'node:fs';

/**
 * Прогноз погоды для виджета: MET Norway (api.met.no), данные под CC BY 4.0, источник подписан на экране.
 *
 * Правила сервиса: не спрашивать раньше времени из Expires, передавать If-Modified-Since, называть себя в User-Agent.
 * Прогноз лежит в базе: после перезапуска сервера и без интернета экраны показывают последний полученный.
 */
const API = 'https://api.met.no/weatherapi/locationforecast/2.0/complete';
const TIMEOUT = 15_000;
const HOUR = 3600_000;
const MIN_AGE = 30 * 60_000; // чаще прогноз не меняется
const RETRY = 5 * 60_000; // пауза после ошибки

/** Города России: [номер, название, регион, широта, долгота, часовой пояс], сначала самые крупные. */
const CITIES = JSON.parse(fs.readFileSync(new URL('./cities.json', import.meta.url), 'utf8'))
  .map(([id, name, region, lat, lon, tz]) => ({ id, name, region, lat, lon, tz }));
const byId = new Map(CITIES.map((c) => [c.id, c]));

const plain = (s) => String(s ?? '').toLocaleLowerCase('ru').replaceAll('ё', 'е').replace(/[^a-zа-я0-9]+/g, ' ').trim();
const index = CITIES.map((c) => ({ c, name: plain(c.name) }));
export const cityById = (id) => byId.get(String(id ?? '')) ?? null;

/** Подсказки по началу названия или любого его слова («Дону» → «Ростов-на-Дону»). */
export function findCities(query, limit = 8) {
  const q = plain(query);
  if (!q) return [];
  const starts = index.filter((x) => x.name.startsWith(q));
  const inside = index.filter((x) => !x.name.startsWith(q) && ` ${x.name}`.includes(` ${q}`));
  return [...starts, ...inside].slice(0, limit).map(({ c }) => ({ id: c.id, name: c.name, region: c.region }));
}

/** Сдвиг часового пояса в минутах: UTC+3 → 180. */
export function tzOffset(tz, time) {
  const ms = Math.floor(time / 60_000) * 60_000; // Intl отдаёт время без секунд
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
  }).formatToParts(ms).map((x) => [x.type, Number(x.value)]));
  return Math.round((Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - ms) / 60_000);
}

/** Темно ли в этом месте: солнце ниже −4°. */
export function isNight(lat, lon, ms) {
  const rad = Math.PI / 180;
  const d = ms / 86_400_000 - 10957.5; // дней от полудня 1 января 2000
  const g = (357.529 + 0.98560028 * d) * rad;
  const l = (280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
  const e = 23.439 * rad;
  const decl = Math.asin(Math.sin(e) * Math.sin(l));
  const ra = Math.atan2(Math.cos(e) * Math.sin(l), Math.cos(l));
  const hourAngle = (280.46061837 + 360.98564736629 * d + lon) * rad - ra;
  const alt = Math.asin(Math.sin(lat * rad) * Math.sin(decl) + Math.cos(lat * rad) * Math.cos(decl) * Math.cos(hourAngle));
  return alt < -4 * rad;
}

/** Код погоды MET Norway → вид неба в виджете. */
export function kindOf(symbol) {
  const s = String(symbol ?? '');
  if (s.includes('thunder')) return 'thunder';
  for (const k of ['sleet', 'snow', 'rain', 'fog']) if (s.includes(k)) return k;
  if (s.startsWith('clearsky')) return 'clear';
  if (s.startsWith('fair') || s.startsWith('partlycloudy')) return 'partly';
  return 'cloudy';
}

/** Ответ сервиса → часы (пока прогноз почасовой) и дни по времени города. */
export function parseForecast(json, city) {
  const series = json?.properties?.timeseries;
  if (!Array.isArray(series) || !series.length) throw new Error('в ответе нет прогноза');
  const hours = [];
  const days = new Map();
  for (const x of series) {
    const at = Date.parse(x.time);
    const temp = x.data?.instant?.details?.air_temperature;
    if (Number.isNaN(at) || typeof temp !== 'number') continue;
    const one = x.data.next_1_hours?.summary?.symbol_code;
    if (one) hours.push({ at, temp, kind: kindOf(one), night: isNight(city.lat, city.lon, at) });
    const wall = new Date(at + tzOffset(city.tz, at) * 60_000);
    const date = wall.toISOString().slice(0, 10);
    const d = days.get(date) ?? { date, min: temp, max: temp, kind: null, noon: 99 };
    const six = x.data.next_6_hours;
    const same = wall.getUTCHours() <= 18; // шестичасовой отрезок целиком в этом дне
    d.min = Math.min(d.min, temp, (same && six?.details?.air_temperature_min) || temp);
    d.max = Math.max(d.max, temp, (same && six?.details?.air_temperature_max) || temp);
    const far = Math.abs(wall.getUTCHours() - 12); // погода дня — та, что в середине дня
    if (six?.summary?.symbol_code && far < d.noon) Object.assign(d, { noon: far, kind: kindOf(six.summary.symbol_code) });
    days.set(date, d);
  }
  return { hours, days: [...days.values()].filter((d) => d.kind).slice(0, 7).map(({ noon, ...d }) => d) };
}

export function createWeather({ db, version = '0', now = () => Date.now() }) {
  const userAgent = process.env.WEATHER_USER_AGENT || `TVEasy/${version} https://tveasy.ru`;
  const get = (id) => db.prepare('SELECT * FROM weather WHERE city_id = ?').get(id);
  const running = new Map(); // город → запрос, который уже идёт

  async function download(city) {
    const old = get(city.id);
    const save = (o) => db.prepare(
      `INSERT INTO weather (city_id, data, modified, next_at, error) VALUES ($id, $data, $modified, $next, $error)
       ON CONFLICT(city_id) DO UPDATE SET data = excluded.data, modified = excluded.modified, next_at = excluded.next_at, error = excluded.error`,
    ).run({ $id: city.id, $data: o.data ?? null, $modified: o.modified ?? null, $next: o.next, $error: o.error ?? null });
    try {
      const r = await fetch(`${API}?lat=${city.lat}&lon=${city.lon}`, {
        signal: AbortSignal.timeout(TIMEOUT),
        headers: { 'user-agent': userAgent, ...(old?.data && old.modified ? { 'if-modified-since': old.modified } : {}) },
      });
      const next = Math.max(Date.parse(r.headers.get('expires') ?? '') || 0, now() + MIN_AGE);
      if (r.status === 304 && old?.data) return save({ ...old, next, error: null });
      if (!r.ok) throw new Error(`сервис погоды ответил ошибкой ${r.status}`);
      save({ data: JSON.stringify(parseForecast(await r.json(), city)), modified: r.headers.get('last-modified'), next });
    } catch (e) {
      const error = e.message.startsWith('сервис') ? e.message : e instanceof TypeError || e.name === 'TimeoutError' ? 'нет связи с сервисом погоды' : 'сервис погоды ответил непонятно';
      save({ data: old?.data, modified: old?.modified, next: now() + RETRY, error });
    }
  }
  /** Обновляет прогноз города, если пора. Ошибка не бросается: она сохраняется вместе со старым прогнозом. */
  function refresh(city) {
    if ((get(city.id)?.next_at ?? 0) > now()) return Promise.resolve();
    if (!running.has(city.id)) running.set(city.id, download(city).finally(() => running.delete(city.id)));
    return running.get(city.id);
  }
  /** Сохранённый прогноз без прошедших часов: { offset, hours, days }. Без прогноза — только сдвиг времени города. */
  function forecast(city) {
    const { hours, days } = JSON.parse(get(city.id)?.data ?? '{"hours":[],"days":[]}');
    const from = now() - HOUR;
    return { offset: tzOffset(city.tz, now()), hours: hours.filter((h) => h.at > from), days };
  }

  return {
    refresh,
    forecast,
    error: (city) => get(city.id)?.error ?? null,
    /** Прогнозы всех городов, которые есть в виджетах; ненужные удаляются. */
    async refreshAll(log) {
      db.exec('DELETE FROM weather WHERE city_id NOT IN (SELECT city_id FROM weather_widgets WHERE city_id IS NOT NULL)');
      for (const { city_id: id } of db.prepare('SELECT DISTINCT city_id FROM weather_widgets WHERE show_weather = 1 AND city_id IS NOT NULL').all()) {
        const city = cityById(id);
        if (!city) continue;
        const before = get(id)?.error ?? null;
        await refresh(city);
        const after = get(id)?.error ?? null;
        if (after && after !== before) log?.warn(`Погода, ${city.name}: ${after}`);
      }
    },
  };
}
