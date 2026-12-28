import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { tx } from './db.js';
import { THEMES, renderMenu } from './menu-image.js';
import { parseMenu, parsePriceMenu } from './menu-parse.js';
import { layoutPriceMenu } from './price-menu-image.js';

/**
 * Меню из Google Таблицы.
 *
 * Сервер сам читает таблицу по ссылке и рисует картинки: у меню на неделю (kind = week) — на каждый день,
 * у меню с ценами (kind = price) — на каждую страницу, все дни одинаково. В библиотеке это одна запись
 * media, в плейлисте — один элемент. Для плеера страницы меню с ценами
 * встают в плейлист подряд, а плейлист с меню на неделю разворачивается в плейлисты по дням
 * (splitByDays), поэтому подходит плеер любой версии, а день сменяется сам и без связи с сервером.
 */

const KINDS = ['week', 'price'];
const RENDER_VERSION = 1; // увеличить, если меняется вид картинки: сервер перерисует меню после обновления
const MAX_CSV = 1024 * 1024;
const MAX_DISHES = 400;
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
const kindOf = (b) => (KINDS.includes(b.kind) ? b.kind : 'week');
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

  async function menu(link, kind, fresh) {
    const url = csvUrl(link);
    const hit = cache.get(url);
    if (fresh || !hit || Date.now() - hit.at > CACHE_MS) {
      const csv = await download(link);
      for (const [k, v] of cache) if (Date.now() - v.at > CACHE_MS) cache.delete(k);
      cache.set(url, { at: Date.now(), csv });
    }
    if (kind === 'price') {
      const { sections, count, stopped } = parsePriceMenu(cache.get(url).csv);
      if (!sections.length) throw fail(stopped ? 'Все блюда в таблице отмечены «стоп»' : 'В таблице не нашлось блюд. Нужны столбцы «Блюдо» и «Цена». Если в ней блюда по дням недели, выберите «Меню на неделю»');
      if (count > MAX_DISHES) throw fail(`В таблице больше ${MAX_DISHES} блюд. Разнесите меню по листам и добавьте каждый лист отдельно`);
      return { kind, sections, stopped, week: null, until: null };
    }
    const m = parseMenu(cache.get(url).csv, now());
    if (!Object.keys(m.days).length) throw fail('В таблице не нашлось блюд. Дни недели должны идти столбцами или строками');
    return { ...m, kind };
  }

  const get = (id) => db.prepare('SELECT * FROM sheets WHERE media_id = ?').get(id);
  const dayRows = (id) => db.prepare('SELECT day, filename FROM sheet_days WHERE media_id = ? ORDER BY day').all(id);
  /** День (или страница), с которого открывается просмотр: у меню на неделю — сегодня или ближайший, у меню с ценами — первая страница. */
  const nearest = (days, kind) => {
    if (kind === 'price') return days[0];
    const today = mondayBased(now());
    return days.find((d) => d >= today) ?? days[0];
  };
  const print = (m, look) => crypto.createHash('sha256').update(JSON.stringify([RENDER_VERSION, m.sections ?? m.days, look])).digest('hex');

  /** Картинки меню: { days: номера дней или страниц, render(day) }. */
  async function pictures(m, look) {
    if (m.kind === 'price') {
      const { pages, render } = await layoutPriceMenu({ ...look, sections: m.sections });
      return { days: Array.from({ length: pages }, (_, i) => i + 1), render: (page) => render(page - 1) };
    }
    return { days: Object.keys(m.days).map(Number), render: (day) => renderMenu({ ...look, ...m.days[day], day }) };
  }

  /** Рисует все дни или страницы и кладёт файлы в папку медиа. */
  async function paint(m, look) {
    const files = [];
    try {
      const { days, render } = await pictures(m, look);
      for (const day of days) {
        const png = await render(day);
        const filename = `${crypto.randomUUID()}.png`;
        await fs.promises.writeFile(path.join(mediaDir, filename), png);
        files.push({ day, filename, size: png.length, sha256: crypto.createHash('sha256').update(png).digest('hex') });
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
        kind: s.kind, url: s.url, title: s.title, note: s.note, orientation: s.orientation, theme: s.theme, hideOld: !!s.hide_old,
        week: s.week, old: s.until != null && s.until <= now().toISOString(),
        checkedAt: s.checked_at, error: s.error, days: days.get(s.media_id) ?? [], today: nearest(days.get(s.media_id) ?? [], s.kind) ?? null,
      }]));
    },

    async preview(body) {
      const m = await menu(body.url, kindOf(body), !!body.fresh);
      const { days, render } = await pictures(m, design(body));
      const day = days.includes(Number(body.day)) ? Number(body.day) : nearest(days, m.kind);
      const png = await render(day);
      return { kind: m.kind, stopped: m.stopped ?? 0, week: m.week, old: m.until != null && m.until <= now().toISOString(), days, day, image: `data:image/png;base64,${png.toString('base64')}` };
    },

    create: (body, { name, folderId }) => inTurn(async () => {
      const m = await menu(body.url, kindOf(body));
      const look = design(body);
      const files = await paint(m, look);
      try {
        return tx(db, () => {
          const id = Number(db.prepare("INSERT INTO media (name, type, filename, mime, size, sha256, folder_id) VALUES (?, 'image', '', 'image/png', 0, '', ?)")
            .run(name, folderId).lastInsertRowid);
          db.prepare(
            `INSERT INTO sheets (media_id, kind, url, title, note, orientation, theme, hide_old, week, until, content, checked_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          ).run(id, m.kind, String(body.url).trim(), look.title, look.note, look.orientation, look.theme, body.hideOld ? 1 : 0, m.week, m.until, print(m, look), now().toISOString());
          saveDays(id, files);
          return id;
        });
      } catch (e) {
        drop(files.map((f) => f.filename));
        throw e;
      }
    }),

    update: (id, body, name) => inTurn(async () => {
      const m = await menu(body.url, body.kind == null ? get(id)?.kind : kindOf(body));
      const look = design(body);
      await store(id, m, look, () => {
        db.prepare('UPDATE sheets SET kind = ?, url = ?, title = ?, note = ?, orientation = ?, theme = ?, hide_old = ? WHERE media_id = ?')
          .run(m.kind, String(body.url).trim(), look.title, look.note, look.orientation, look.theme, body.hideOld ? 1 : 0, id);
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
            if (await store(id, await menu(s.url, s.kind, true), design(s))) log?.info(`Меню из таблицы обновлено (медиа ${id})`);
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
      const d = rows.some((r) => r.day === day) ? day : nearest(rows.map((r) => r.day), get(id).kind);
      const { name, createdAt } = db.prepare('SELECT name, created_at AS createdAt FROM media WHERE id = ?').get(id);
      return { name: `${name}.png`, createdAt, filename: rows.find((r) => r.day === d).filename };
    },

    /** Файлы для архива: у меню на неделю — сегодняшний день, у меню с ценами — все страницы. null — это не меню. */
    downloads(id) {
      const s = get(id);
      if (!s) return null;
      if (s.kind !== 'price') return [this.file(id)];
      const pages = dayRows(id);
      return pages.map(({ day }) => {
        const f = this.file(id, day);
        return pages.length > 1 ? { ...f, name: f.name.replace(/\.png$/, ` ${day}.png`) } : f;
      });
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
 * Ставит в плейлисты страницы меню с ценами, а плейлисты с меню на неделю разворачивает в отдельные плейлисты на каждый день недели и делит по дням их правила расписания.
 * В день без меню элемент пропускается; если больше в плейлисте ничего нет, правило в этот день не действует
 * и экран играет следующее по приоритету. Остальные плейлисты и правила не меняются.
 */
export function splitByDays(db, playlists, rules, now = new Date().toISOString()) {
  const sheets = new Map(db.prepare('SELECT s.media_id AS id, s.kind, s.hide_old, s.until, m.expires_at FROM sheets s JOIN media m ON m.id = s.media_id').all().map((s) => [s.id, s]));
  const uses = (p, kind) => p.items.some((i) => sheets.get(i.mediaId)?.kind === kind);
  const withMenu = new Set(playlists.filter((p) => uses(p, 'week')).map((p) => p.id));
  const sheetMedia = new Map();
  if (!playlists.some((p) => withMenu.has(p.id) || uses(p, 'price'))) return { playlists, schedules: rules, sheetMedia };

  const getDay = db.prepare('SELECT size, sha256, filename FROM sheet_days WHERE media_id = ? AND day = ?');
  const getPages = db.prepare('SELECT day, size, sha256, filename FROM sheet_days WHERE media_id = ? ORDER BY day');
  const picture = (id, f, expiresAt) => {
    sheetMedia.set(id, { id, type: 'image', size: f.size, sha256: f.sha256, ext: path.extname(f.filename), expiresAt });
    return id;
  };
  const itemOn = (item, day) => {
    const s = sheets.get(item.mediaId);
    if (!s) return [item];
    if (s.kind === 'price') return getPages.all(s.id).map((f) => ({ ...item, mediaId: picture(dayId(s.id, f.day), f, s.expires_at) }));
    const hideAt = s.hide_old ? s.until : null;
    const f = getDay.get(s.id, day);
    if (!f || (hideAt && hideAt <= now)) return [];
    // Срок показа — раньше из двух: «Показывать до» и конец недели из таблицы. Плеер соблюдает его и без связи.
    const expiresAt = [s.expires_at, hideAt].filter(Boolean).sort()[0] ?? null;
    return [{ ...item, mediaId: picture(dayId(s.id, day), f, expiresAt) }];
  };

  const outPlaylists = playlists.filter((p) => !withMenu.has(p.id)).map((p) => ({ ...p, items: p.items.flatMap((i) => itemOn(i)) }));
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
