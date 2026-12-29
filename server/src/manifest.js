import crypto from 'node:crypto';
import path from 'node:path';
import { removeExpired } from './expiry.js';
import { mediaType } from './html-widget.js';
import { splitByDays } from './sheets.js';
import { cityById } from './weather.js';
import { widgetMedia } from './widgets.js';

const BASIC = ['image', 'video']; // показывает плеер любой версии

/**
 * Манифест для плеера: все плейлисты из расписания группы экрана,
 * список нужных файлов и само расписание. Плеер сам выбирает, что
 * играть сейчас, поэтому продолжает работать без связи с сервером.
 */
export function buildManifest(db, display, { weather, features = [] } = {}) {
  removeExpired(db);
  // Плейлист, назначенный самому экрану, играет всегда и заменяет расписание группы.
  const ownPlaylist = display.playlist_id ? db.prepare('SELECT 1 FROM playlists WHERE id = ?').get(display.playlist_id) : null;
  const rules = ownPlaylist
    ? [{ playlist_id: display.playlist_id, days: '1234567', start_time: '00:00', end_time: '24:00', priority: 0 }]
    : display.group_id
      ? db.prepare('SELECT * FROM schedules WHERE group_id = ? ORDER BY id').all(display.group_id)
      : [];

  const playlistIds = [...new Set(rules.map((s) => s.playlist_id))];
  const getPlaylist = db.prepare('SELECT id, name FROM playlists WHERE id = ?');
  const getItems = db.prepare(
    'SELECT media_id AS mediaId, duration FROM playlist_items WHERE playlist_id = ? ORDER BY position',
  );
  const source = playlistIds.map((id) => {
    const p = getPlaylist.get(id);
    return { id: p.id, name: p.name, items: getItems.all(id).map((i) => ({ ...i })) };
  });
  // Меню из таблицы заменяется готовыми картинками; плейлист с меню на неделю становится отдельным на каждый день.
  const split = splitByDays(db, source, rules);
  const { sheetMedia } = split;

  const mediaIds = [...new Set(split.playlists.flatMap((p) => p.items.map((i) => i.mediaId)))];
  // Вместо большой картинки экран получает уменьшенную копию, см. screen-copy.js.
  const getMedia = db.prepare(
    `SELECT m.id, ${mediaType('m')} AS type, coalesce(c.size, m.size) AS size, coalesce(c.sha256, m.sha256) AS sha256,
            coalesce(c.filename, m.filename) AS filename, m.expires_at
     FROM media m LEFT JOIN screen_copies c ON c.media_id = m.id WHERE m.id = ?`,
  );
  const all = mediaIds.map((id) => {
    if (sheetMedia.has(id)) return sheetMedia.get(id);
    const m = getMedia.get(id);
    const widget = widgetMedia(db, m);
    if (widget) return widget;
    // expiresAt передаём плееру: он перестанет показывать файл вовремя даже без связи.
    return { id: m.id, type: m.type, size: m.size, sha256: m.sha256, ext: path.extname(m.filename), expiresAt: m.expires_at };
  });

  // Старому плееру не отдаём то, чего он не умеет: элемент пропускается, остальное играет как обычно.
  // Плейлист, в котором после этого ничего не осталось, уступает место следующему правилу расписания.
  const media = all.filter((m) => BASIC.includes(m.type) || features.includes(m.type));
  const skipped = new Set(all.filter((m) => !media.includes(m)).map((m) => m.id));
  const emptied = new Set();
  const playlists = !skipped.size ? split.playlists : split.playlists.flatMap((p) => {
    const items = p.items.filter((i) => !skipped.has(i.mediaId));
    if (p.items.length && !items.length) emptied.add(p.id);
    return emptied.has(p.id) ? [] : [{ ...p, items }];
  });
  const schedules = split.schedules.filter((s) => !emptied.has(s.playlist_id));

  const schedule = schedules.map((s) => ({
    playlistId: s.playlist_id,
    days: s.days.split('').map(Number),
    start: s.start_time,
    end: s.end_time,
    priority: s.priority,
  }));

  const body = { displayName: display.name, playlists, media, schedule };
  const version = crypto.createHash('sha256').update(JSON.stringify(body)).digest('hex').slice(0, 16);
  // Прогнозы по городам виджетов: { номер города: { offset, hours, days } }.
  const cities = [...new Set(media.map((m) => m.widget?.city?.id).filter(Boolean))].map(cityById);
  const forecasts = Object.fromEntries(cities.map((c) => [c.id, weather.forecast(c)]));
  // Звук, облегчённый показ и погода не входят в version: их изменение не перезапускает показ на экране.
  return { version, muted: !!display.muted, lite: !!display.lite, ...(cities.length ? { weather: forecasts } : {}), ...body };
}
