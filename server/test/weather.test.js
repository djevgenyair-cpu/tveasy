import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from '../src/db.js';
import { buildManifest } from '../src/manifest.js';
import { cityById, createWeather, findCities, isNight, kindOf, parseForecast, tzOffset } from '../src/weather.js';
import { createWidgets } from '../src/widgets.js';

const HOUR = 3600_000;
const START = Date.UTC(2026, 11, 28, 9);
const kazan = findCities('каз')[0];

/** Ответ MET Norway: 60 часов по часу, дальше по шесть часов. */
function answer(start = START) {
  const timeseries = [];
  for (let h = 0; h < 60; h++) {
    timeseries.push({ time: new Date(start + h * HOUR).toISOString(), data: {
      instant: { details: { air_temperature: -5 - (h % 24) / 10 } },
      next_1_hours: { summary: { symbol_code: h < 5 ? 'lightsnow' : 'partlycloudy_night' } },
      next_6_hours: { summary: { symbol_code: 'rain' }, details: { air_temperature_max: -1, air_temperature_min: -12 } },
    } });
  }
  for (let h = 60; h < 150; h += 6) {
    timeseries.push({ time: new Date(start + h * HOUR).toISOString(), data: {
      instant: { details: { air_temperature: 2 } }, next_6_hours: { summary: { symbol_code: 'clearsky_day' }, details: {} },
    } });
  }
  return { properties: { timeseries } };
}

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'weather-'));
  const mediaDir = path.join(dir, 'media');
  fs.mkdirSync(mediaDir);
  const db = openDb(path.join(dir, 'signage.db'));
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const clock = { now: START + 41 * 60_000 };
  const met = { status: 200, calls: [], expires: null, down: false };
  t.mock.method(globalThis, 'fetch', async (url, o) => {
    met.calls.push({ url: String(url), headers: o.headers });
    if (met.down) throw new TypeError('fetch failed');
    const headers = { 'last-modified': 'Mon, 28 Dec 2026 09:00:00 GMT', ...(met.expires ? { expires: new Date(met.expires).toUTCString() } : {}) };
    return new Response(met.status === 200 ? JSON.stringify(answer()) : null, { status: met.status, headers });
  });
  const weather = createWeather({ db, version: '1.2.3', now: () => clock.now });
  const widgets = createWidgets({ db, mediaDir, weather });
  return { db, mediaDir, clock, met, weather, widgets };
}

test('города: поиск по началу названия и слова, ё как е', () => {
  assert.deepEqual([kazan.name, kazan.region], ['Казань', 'Республика Татарстан']);
  assert.equal(findCities('МОСК')[0].name, 'Москва');
  assert.equal(findCities('дону')[0].name, 'Ростов-на-Дону');
  assert.ok(findCities('королев').some((c) => c.name === 'Королёв'));
  assert.ok(findCities('киров').length <= 8);
  assert.deepEqual(findCities('  '), []);
  assert.equal(cityById('нет'), null);
});

test('время города, день и ночь, вид неба', () => {
  assert.equal(tzOffset('Europe/Moscow', START), 180);
  assert.equal(tzOffset('Europe/Moscow', START + 59_999), 180, 'в конце минуты');
  assert.equal(tzOffset('Asia/Kamchatka', START), 720);
  assert.equal(isNight(55.75, 37.62, Date.UTC(2026, 11, 28, 9)), false, 'Москва, полдень');
  assert.equal(isNight(55.75, 37.62, Date.UTC(2026, 11, 28, 15)), true, 'Москва, 18:00 зимой');
  assert.equal(isNight(55.75, 37.62, Date.UTC(2026, 5, 21, 16)), false, 'Москва, 19:00 летом');
  assert.equal(isNight(53.02, 158.65, Date.UTC(2026, 11, 28, 0)), false, 'Камчатка, полдень');
  assert.deepEqual(['heavysnowshowersandthunder_day', 'lightsleet', 'snowshowers_day', 'heavyrain', 'fog', 'clearsky_night', 'fair_day', 'cloudy'].map(kindOf),
    ['thunder', 'sleet', 'snow', 'rain', 'fog', 'clear', 'partly', 'cloudy']);
});

test('прогноз: часы и дни по времени города', () => {
  const f = parseForecast(answer(), cityById(kazan.id));
  assert.equal(f.hours.length, 60);
  assert.deepEqual(f.hours[0], { at: START, temp: -5, kind: 'snow', night: false });
  assert.deepEqual(f.days.slice(0, 2).map((d) => d.date), ['2026-12-28', '2026-12-29']);
  assert.deepEqual(f.days[1], { date: '2026-12-29', min: -12, max: -1, kind: 'rain' });
  assert.ok(f.days.length >= 5);
  assert.throws(() => parseForecast({}, cityById(kazan.id)));
});

test('запросы: не раньше срока, If-Modified-Since, при ошибке остаётся прежний прогноз', async (t) => {
  const { met, clock, weather } = setup(t);
  const city = cityById(kazan.id);
  met.expires = clock.now + 40 * 60_000;
  await Promise.all([weather.refresh(city), weather.refresh(city)]);
  await weather.refresh(city);
  assert.equal(met.calls.length, 1);
  assert.match(met.calls[0].url, /lat=55\.79&lon=49\.11$/);
  assert.equal(met.calls[0].headers['user-agent'], 'TVEasy/1.2.3 https://tveasy.ru');
  assert.equal(weather.forecast(city).hours[0].at, START);

  clock.now += HOUR;
  met.status = 304;
  await weather.refresh(city);
  assert.equal(met.calls[1].headers['if-modified-since'], 'Mon, 28 Dec 2026 09:00:00 GMT');
  assert.equal(weather.error(city), null);
  assert.equal(weather.forecast(city).hours[0].at, START + HOUR, 'прошедший час не отдаётся');

  clock.now += HOUR;
  met.down = true;
  await weather.refresh(city);
  assert.equal(weather.error(city), 'нет связи с сервисом погоды');
  assert.ok(weather.forecast(city).hours.length > 50);
});

test('виджет: библиотека, манифест, старый плеер и расписание', async (t) => {
  const { db, mediaDir, clock, met, weather, widgets } = setup(t);
  assert.throws(() => widgets.create({ clock: true, weather: true }, { name: 'x', folderId: null }), { widget: true });
  assert.throws(() => widgets.create({ clock: false }, { name: 'x', folderId: null }), { widget: true });
  const id = widgets.create({ clock: true, date: true, weather: true, cityId: kazan.id }, { name: 'Погода', folderId: null });
  assert.equal(fs.readdirSync(mediaDir).length, 1, 'обложка');
  await weather.refreshAll();
  assert.equal(met.calls.length, 1);

  const playlist = (name, items) => {
    const pid = Number(db.prepare('INSERT INTO playlists (name) VALUES (?)').run(name).lastInsertRowid);
    items.forEach((m, i) => db.prepare('INSERT INTO playlist_items (playlist_id, media_id, position, duration) VALUES (?, ?, ?, 15)').run(pid, m, i));
    return pid;
  };
  const photo = Number(db.prepare("INSERT INTO media (name, type, filename, size, sha256) VALUES ('a.jpg', 'image', 'a.jpg', 3, 'aa')").run().lastInsertRowid);
  const both = playlist('Фото и погода', [photo, id]);
  const only = playlist('Погода', [id]);
  db.prepare('INSERT INTO schedules (playlist_id, group_id) VALUES (?, 1)').run(both);
  db.prepare('INSERT INTO schedules (playlist_id, group_id, priority) VALUES (?, 1, 5)').run(only);
  db.prepare("INSERT INTO displays (token, paired, name, group_id, app_version) VALUES ('t', 1, 'Зал', 1, '0.11.0')").run();
  const display = db.prepare('SELECT * FROM displays').get();
  const build = (features) => buildManifest(db, display, { weather, features });

  const m = build(['weather']);
  const item = m.media.find((x) => x.id === id);
  assert.equal(item.type, 'weather');
  assert.deepEqual(item.widget, { clock: true, date: true, weather: true, city: { id: kazan.id, name: 'Казань' } });
  assert.equal(m.weather[kazan.id].offset, 180);
  clock.now += 2 * HOUR;
  const later = build(['weather']);
  assert.equal(later.version, m.version, 'новый прогноз не перезапускает показ');
  assert.notDeepEqual(later.weather, m.weather);

  const old = build([]);
  assert.deepEqual(old.media.map((x) => x.id), [photo]);
  assert.deepEqual(old.playlists.map((p) => [p.id, p.items.length]), [[both, 1]]);
  assert.deepEqual(old.schedule.map((s) => s.playlistId), [both], 'пустой плейлист уступает следующему правилу');
  assert.equal('weather' in old, false);

  assert.deepEqual(widgets.list().get(id).oldPlayers, ['Зал']);
  db.prepare("UPDATE displays SET features = 'weather'").run();
  assert.deepEqual(widgets.list().get(id).oldPlayers, []);

  widgets.update(id, { clock: true, date: false, weather: false }, 'Часы');
  assert.notEqual(build(['weather']).version, m.version);
  assert.equal('weather' in build(['weather']), false);
  await weather.refreshAll();
  assert.equal(db.prepare('SELECT count(*) AS n FROM weather').get().n, 0, 'прогноз ненужного города удалён');
});
