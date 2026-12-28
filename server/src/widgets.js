import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { tx } from './db.js';
import { cityById } from './weather.js';

/**
 * Виджет «Часы и погода». В библиотеке это запись media с картинкой-обложкой, в плейлисте — обычный элемент
 * с длительностью. Плеер получает не файл, а настройки (type = weather) и рисует часы и небо сам.
 */
const COVER = new URL('./weather-cover.jpg', import.meta.url);
const fail = (message) => Object.assign(new Error(message), { widget: true });

function settings(body) {
  const s = { clock: body.clock === true, date: body.date === true, weather: body.weather === true };
  if (!s.clock && !s.date && !s.weather) throw fail('Отметьте, что показывать');
  const city = body.cityId == null || body.cityId === '' ? null : cityById(body.cityId);
  if (!city && (s.weather || body.cityId)) throw fail('Выберите город из списка');
  return { ...s, city };
}
const view = (r) => {
  const city = cityById(r.city_id);
  return { clock: !!r.show_clock, date: !!r.show_date, weather: !!r.show_weather, city: city && { id: city.id, name: city.name } };
};

export function createWidgets({ db, mediaDir, weather }) {
  const bits = (s) => [s.clock ? 1 : 0, s.date ? 1 : 0, s.weather ? 1 : 0, s.city?.id ?? null];
  return {
    has: (id) => !!db.prepare('SELECT 1 FROM weather_widgets WHERE media_id = ?').get(id),

    /** Map: номер медиа → настройки для админки, ошибка погоды и экраны, где плеер ещё не умеет показывать виджет. */
    list() {
      const rows = db.prepare('SELECT * FROM weather_widgets').all();
      if (!rows.length) return new Map();
      const old = db.prepare(
        `SELECT DISTINCT i.media_id AS id, d.name FROM displays d
         JOIN playlist_items i ON i.playlist_id = d.playlist_id
           OR (d.playlist_id IS NULL AND i.playlist_id IN (SELECT playlist_id FROM schedules WHERE group_id = d.group_id))
         JOIN weather_widgets w ON w.media_id = i.media_id
         WHERE d.paired = 1 AND d.app_version IS NOT NULL AND ' ' || coalesce(d.features, '') || ' ' NOT LIKE '% weather %'
         ORDER BY d.name`,
      ).all();
      return new Map(rows.map((r) => {
        const w = view(r);
        const error = w.weather && w.city ? weather.error(w.city) : null;
        return [r.media_id, { ...w, error, oldPlayers: old.filter((o) => o.id === r.media_id).map((o) => o.name ?? 'без имени') }];
      }));
    },

    create(body, { name, folderId }) {
      const s = settings(body);
      const cover = fs.readFileSync(COVER);
      const filename = `${crypto.randomUUID()}.jpg`;
      fs.writeFileSync(path.join(mediaDir, filename), cover);
      try {
        return tx(db, () => {
          const id = Number(db.prepare("INSERT INTO media (name, type, filename, mime, size, sha256, folder_id) VALUES (?, 'image', ?, 'image/jpeg', ?, ?, ?)")
            .run(name, filename, cover.length, crypto.createHash('sha256').update(cover).digest('hex'), folderId).lastInsertRowid);
          db.prepare('INSERT INTO weather_widgets (media_id, show_clock, show_date, show_weather, city_id) VALUES (?, ?, ?, ?, ?)').run(id, ...bits(s));
          return id;
        });
      } catch (e) {
        fs.rmSync(path.join(mediaDir, filename), { force: true });
        throw e;
      }
    },

    update(id, body, name) {
      const s = settings(body);
      tx(db, () => {
        db.prepare('UPDATE weather_widgets SET show_clock = ?, show_date = ?, show_weather = ?, city_id = ? WHERE media_id = ?').run(...bits(s), id);
        db.prepare('UPDATE media SET name = ? WHERE id = ?').run(name, id);
      });
    },
  };
}

/** Элемент манифеста для виджета или null, если медиа — обычный файл. */
export function widgetMedia(db, m) {
  const r = db.prepare('SELECT * FROM weather_widgets WHERE media_id = ?').get(m.id);
  if (!r) return null;
  const widget = view(r);
  const sha256 = crypto.createHash('sha256').update(JSON.stringify(widget)).digest('hex');
  return { id: m.id, type: 'weather', size: 0, sha256, ext: '', expiresAt: m.expires_at, widget };
}
