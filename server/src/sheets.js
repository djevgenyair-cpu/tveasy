import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { tx } from './db.js';
import { THEMES, renderMenu } from './menu-image.js';
import { parseMenu } from './menu-parse.js';

/**
 * Меню из Google Таблицы.
 *
 * Сервер сам читает таблицу по ссылке и рисует картинку на каждый день недели. В библиотеке это одна запись
 * media, в плейлисте — один элемент. Для плеера плейлист с меню разворачивается в плейлисты по дням
 * (splitByDays), поэтому подходит плеер любой версии, а день сменяется сам и без связи с сервером.
 */

const RENDER_VERSION = 1; // увеличить, если меняется вид картинки: сервер перерисует меню после обновления
const MAX_CSV = 1024 * 1024;
const TIMEOUT = 15_000;
const CACHE_MS = 60_000; // правка оформления в админке не перечитывает таблицу на каждый щелчок

// Номера для плеера: у обычных медиа и плейлистов они идут с 1 и до миллиарда не дойдут.
const DAY_ID = 1_000_000_000;
const dayId = (id, day) => DAY_ID + id * 10 + day;

const fail = (message) => Object.assign(new Error(message), { sheet: true });
const mondayBased = (d) => ((d.getDay() + 6) % 7) + 1;

/** Адрес CSV для ссылки на таблицу. Собираем сами из номера таблицы: на другие сайты сервер не ходит. */
export function csvUrl(link) {
  const s = String(link ?? '').trim();
  const at = s.match(/^https:\/\/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/(e\/)?([\w-]{20,})/);
  if (!at) throw fail('Вставьте ссылку на Google Таблицу: она начинается с https://docs.google.com/spreadsheets/');
  const gid = s.match(/[?#&]gid=(\d+)/)?.[1];
  const base = `https://docs.google.com/spreadsheets/d/${at[1] ?? ''}${at[2]}`;
  return at[1] ? `${base}/pub?output=csv${gid ? `&single=true&gid=${gid}` : ''}` : `${base}/export?format=csv${gid ? `&gid=${gid}` : ''}`;
}

async function download(link) {
  const url = csvUrl(link);
  const closed = 'Таблица закрыта. Откройте в ней «Настройки доступа» и выберите «Все, у кого есть ссылка» — «Читатель»';
  let r;
  try {
    r = await fetch(url, { signal: AbortSignal.timeout(TIMEOUT) });
  } catch {
    throw fail('Google Таблицы не отвечают. Проверьте, есть ли у сервера интернет');
  }
  // Загруженный на Диск файл .xlsx открывается в Таблицах, но остаётся файлом Excel; в такой ссылке есть rtpof=true.
  if (!r.ok && /[?&]rtpof=true/.test(link)) throw fail('Это файл Excel. Откройте его в Google Таблицах, выберите «Файл» → «Сохранить как таблицу Google» и вставьте ссылку на новую таблицу');
  if (r.status === 401 || r.status === 403) throw fail(closed);
  if (r.status === 404 || r.status === 410) throw fail('Таблица не найдена. Проверьте ссылку');
  if (!r.ok) throw fail(`Google Таблицы ответили ошибкой ${r.status}`);
  if (!/text\/csv/i.test(r.headers.get('content-type') ?? '')) throw fail(closed); // вместо таблицы пришла страница входа
  const chunks = [];
  let size = 0;
  try {
    for await (const c of r.body) {
      size += c.length;
      if (size > MAX_CSV) break;
      chunks.push(c);
    }
  } catch {
    throw fail('Связь с Google Таблицами прервалась');
  }
  if (size > MAX_CSV) throw fail('Таблица слишком большая для меню');
  return Buffer.concat(chunks).toString('utf8');
}

const line = (v, max) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const design = (b) => ({
  title: line(b.title, 60),
  note: line(b.note, 120),
  orientation: b.orientation === 'portrait' ? 'portrait' : 'landscape',
  theme: Object.hasOwn(THEMES, b.theme ?? '') ? b.theme : 'dark',
});

export function createSheets({ db, mediaDir, now = () => new Date() }) {
  const cache = new Map(); // адрес CSV → { at, csv }
  let queue = Promise.resolve(); // чтение и запись по очереди: правка в админке и проверка по таймеру не мешают друг другу
  const inTurn = (fn) => {
    const r = queue.then(fn);
    queue = r.catch(() => {});
    return r;
  };

  async function menu(link, fresh) {
    const url = csvUrl(link);
    const hit = cache.get(url);
    if (fresh || !hit || Date.now() - hit.at > CACHE_MS) {
      const csv = await download(link);
      for (const [k, v] of cache) if (Date.now() - v.at > CACHE_MS) cache.delete(k);
      cache.set(url, { at: Date.now(), csv });
    }
    const m = parseMenu(cache.get(url).csv, now());
    if (!Object.keys(m.days).length) throw fail('В таблице не нашлось блюд. Дни недели должны идти столбцами или строками');
    return m;
  }

  const get = (id) => db.prepare('SELECT * FROM sheets WHERE media_id = ?').get(id);
  const dayRows = (id) => db.prepare('SELECT day, filename FROM sheet_days WHERE media_id = ? ORDER BY day').all(id);
  const nearest = (days) => {
    const today = mondayBased(now());
    return days.find((d) => d >= today) ?? days[0];
  };
  const print = (m, look) => crypto.createHash('sha256').update(JSON.stringify([RENDER_VERSION, m.days, look])).digest('hex');

  /** Рисует все дни и кладёт файлы в папку медиа. */
  async function paint(m, look) {
    const files = [];
    try {
      for (const [day, d] of Object.entries(m.days)) {
        const png = await renderMenu({ ...look, ...d, day: Number(day) });
        const filename = `${crypto.randomUUID()}.png`;
        await fs.promises.writeFile(path.join(mediaDir, filename), png);
        files.push({ day: Number(day), filename, size: png.length, sha256: crypto.createHash('sha256').update(png).digest('hex') });
      }
      return files;
    } catch (e) {
      drop(files.map((f) => f.filename));
      throw e;
    }
  }
  const drop = (names) => names.forEach((f) => fs.rmSync(path.join(mediaDir, f), { force: true }));

  function saveDays(id, files) {
    db.prepare('DELETE FROM sheet_days WHERE media_id = ?').run(id);
    const ins = db.prepare('INSERT INTO sheet_days (media_id, day, filename, size, sha256) VALUES (?, ?, ?, ?, ?)');
    for (const f of files) ins.run(id, f.day, f.filename, f.size, f.sha256);
    db.prepare('UPDATE media SET filename = ?, sha256 = ?, size = ? WHERE id = ?')
      .run(files[0].filename, files[0].sha256, files.reduce((n, f) => n + f.size, 0), id);
  }

  /** Записывает меню; картинки рисует, только если изменились блюда или оформление. */
  async function store(id, m, look, extra = () => {}) {
    const content = print(m, look);
    const files = get(id)?.content === content ? null : await paint(m, look);
    const old = files ? dayRows(id).map((r) => r.filename) : [];
    try {
      tx(db, () => {
        extra();
        const r = db.prepare('UPDATE sheets SET week = ?, until = ?, content = ?, checked_at = ?, error = NULL WHERE media_id = ?')
          .run(m.week, m.until, content, now().toISOString(), id);
        if (!r.changes) throw fail('Меню уже удалено');
        if (files) saveDays(id, files);
      });
    } catch (e) {
      drop(files?.map((f) => f.filename) ?? []);
      throw e;
    }
    drop(old);
    return !!files;
  }

  return {
    has: (id) => !!get(id),

    /** Map: номер медиа → настройки и состояние меню для админки. */
    list() {
      const days = new Map();
      for (const r of db.prepare('SELECT media_id AS id, day FROM sheet_days ORDER BY day').all()) days.set(r.id, [...(days.get(r.id) ?? []), r.day]);
      return new Map(db.prepare('SELECT * FROM sheets').all().map((s) => [s.media_id, {
        url: s.url, title: s.title, note: s.note, orientation: s.orientation, theme: s.theme, hideOld: !!s.hide_old,
        week: s.week, old: s.until != null && s.until <= now().toISOString(),
        checkedAt: s.checked_at, error: s.error, days: days.get(s.media_id) ?? [], today: nearest(days.get(s.media_id) ?? []) ?? null,
      }]));
    },

    async preview(body) {
      const m = await menu(body.url, !!body.fresh);
      const days = Object.keys(m.days).map(Number);
      const day = days.includes(Number(body.day)) ? Number(body.day) : nearest(days);
      const png = await renderMenu({ ...design(body), ...m.days[day], day });
      return { week: m.week, old: m.until != null && m.until <= now().toISOString(), days, day, image: `data:image/png;base64,${png.toString('base64')}` };
    },

    create: (body, { name, folderId }) => inTurn(async () => {
      const m = await menu(body.url);
      const look = design(body);
      const files = await paint(m, look);
      try {
        return tx(db, () => {
          const id = Number(db.prepare("INSERT INTO media (name, type, filename, mime, size, sha256, folder_id) VALUES (?, 'image', '', 'image/png', 0, '', ?)")
            .run(name, folderId).lastInsertRowid);
          db.prepare(
            `INSERT INTO sheets (media_id, url, title, note, orientation, theme, hide_old, week, until, content, checked_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(id, String(body.url).trim(), look.title, look.note, look.orientation, look.theme, body.hideOld ? 1 : 0, m.week, m.until, print(m, look), now().toISOString());
          saveDays(id, files);
          return id;
        });
      } catch (e) {
        drop(files.map((f) => f.filename));
        throw e;
      }
    }),

    update: (id, body, name) => inTurn(async () => {
      const m = await menu(body.url);
      const look = design(body);
      await store(id, m, look, () => {
        db.prepare('UPDATE sheets SET url = ?, title = ?, note = ?, orientation = ?, theme = ?, hide_old = ? WHERE media_id = ?')
          .run(String(body.url).trim(), look.title, look.note, look.orientation, look.theme, body.hideOld ? 1 : 0, id);
        db.prepare('UPDATE media SET name = ? WHERE id = ?').run(name, id);
      });
    }),

    /** Перечитывает все таблицы. При ошибке на экранах остаётся последнее меню, причина видна в «Медиа». */
    async refreshAll(log) {
      for (const { media_id: id } of db.prepare('SELECT media_id FROM sheets').all()) {
        await inTurn(async () => {
          const s = get(id);
          if (!s) return;
          try {
            if (await store(id, await menu(s.url, true), design(s))) log?.info(`Меню из таблицы обновлено (медиа ${id})`);
          } catch (e) {
            if (!e.sheet) log?.error(e);
            const message = e.sheet ? e.message : 'Не удалось обновить меню';
            if (s.error !== message) log?.warn(`Меню из таблицы (медиа ${id}): ${message}`);
            db.prepare('UPDATE sheets SET error = ? WHERE media_id = ?').run(message, id);
          }
        });
      }
    },

    /** Файл дня (или ближайшего к сегодня) под именем для скачивания; null — это не меню. */
    file(id, day) {
      const rows = dayRows(id);
      if (!rows.length) return null;
      const d = rows.some((r) => r.day === day) ? day : nearest(rows.map((r) => r.day));
      const { name, createdAt } = db.prepare('SELECT name, created_at AS createdAt FROM media WHERE id = ?').get(id);
      return { name: `${name}.png`, createdAt, filename: rows.find((r) => r.day === d).filename };
    },

    files: (id) => dayRows(id).map((r) => r.filename),
  };
}

/** Файл дня по номеру, который плеер получил в манифесте. */
export function sheetFile(db, id) {
  if (!(id > DAY_ID)) return null;
  const n = id - DAY_ID;
  return db.prepare('SELECT filename FROM sheet_days WHERE media_id = ? AND day = ?').get(Math.floor(n / 10), n % 10) ?? null;
}

/**
 * Разворачивает плейлисты с меню в отдельные плейлисты на каждый день недели и делит по дням их правила расписания.
 * В день без меню элемент пропускается; если больше в плейлисте ничего нет, правило в этот день не действует
 * и экран играет следующее по приоритету. Остальные плейлисты и правила не меняются.
 */
export function splitByDays(db, playlists, rules, now = new Date().toISOString()) {
  const sheets = new Map(db.prepare('SELECT s.media_id AS id, s.hide_old, s.until, m.expires_at FROM sheets s JOIN media m ON m.id = s.media_id').all().map((s) => [s.id, s]));
  const withMenu = new Set(playlists.filter((p) => p.items.some((i) => sheets.has(i.mediaId))).map((p) => p.id));
  const sheetMedia = new Map();
  if (!withMenu.size) return { playlists, schedules: rules, sheetMedia };

  const getDay = db.prepare('SELECT size, sha256, filename FROM sheet_days WHERE media_id = ? AND day = ?');
  const itemOn = (item, day) => {
    const s = sheets.get(item.mediaId);
    if (!s) return [item];
    const hideAt = s.hide_old ? s.until : null;
    const f = getDay.get(s.id, day);
    if (!f || (hideAt && hideAt <= now)) return [];
    const id = dayId(s.id, day);
    // Срок показа — раньше из двух: «Показывать до» и конец недели из таблицы. Плеер соблюдает его и без связи.
    const expiresAt = [s.expires_at, hideAt].filter(Boolean).sort()[0] ?? null;
    sheetMedia.set(id, { id, type: 'image', size: f.size, sha256: f.sha256, ext: path.extname(f.filename), expiresAt });
    return [{ ...item, mediaId: id }];
  };

  const outPlaylists = playlists.filter((p) => !withMenu.has(p.id));
  const byDay = new Map(); // `${плейлист}/${день}` → номер плейлиста дня или null, если показывать нечего
  const schedules = rules.flatMap((r) => {
    if (!withMenu.has(r.playlist_id)) return [r];
    return r.days.split('').flatMap((d) => {
      const day = Number(d);
      const k = `${r.playlist_id}/${day}`;
      if (!byDay.has(k)) {
        const p = playlists.find((x) => x.id === r.playlist_id);
        const items = p.items.flatMap((i) => itemOn(i, day));
        byDay.set(k, items.length ? dayId(p.id, day) : null);
        if (items.length) outPlaylists.push({ id: dayId(p.id, day), name: p.name, items });
      }
      return byDay.get(k) == null ? [] : [{ ...r, playlist_id: byDay.get(k), days: d }];
    });
  });
  return { playlists: outPlaylists, schedules, sheetMedia };
}
