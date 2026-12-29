import { DatabaseSync } from 'node:sqlite';

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS media (
      id         INTEGER PRIMARY KEY,
      name       TEXT NOT NULL,
      type       TEXT NOT NULL CHECK (type IN ('image', 'video')),
      filename   TEXT NOT NULL,
      mime       TEXT,
      size       INTEGER NOT NULL,
      sha256     TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS playlists (
      id         INTEGER PRIMARY KEY,
      name       TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS playlist_items (
      id          INTEGER PRIMARY KEY,
      playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
      media_id    INTEGER NOT NULL REFERENCES media(id) ON DELETE CASCADE,
      position    INTEGER NOT NULL,
      duration    INTEGER            -- секунды; NULL = по умолчанию (картинка 10 с, видео до конца)
    );

    CREATE TABLE IF NOT EXISTS playlist_folders (
      id   INTEGER PRIMARY KEY,
      name TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS media_folders (
      id   INTEGER PRIMARY KEY,
      name TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS display_groups (
      id   INTEGER PRIMARY KEY,
      name TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS displays (
      id          INTEGER PRIMARY KEY,
      name        TEXT,
      token       TEXT NOT NULL UNIQUE,
      pair_code   TEXT,
      paired      INTEGER NOT NULL DEFAULT 0,
      group_id    INTEGER REFERENCES display_groups(id) ON DELETE SET NULL,
      platform    TEXT,
      app_version TEXT,
      ip          TEXT,
      last_seen   TEXT,
      created_at  TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS schedules (
      id          INTEGER PRIMARY KEY,
      playlist_id INTEGER NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
      group_id    INTEGER NOT NULL REFERENCES display_groups(id) ON DELETE CASCADE,
      days        TEXT NOT NULL DEFAULT '1234567',  -- 1 = пн … 7 = вс
      start_time  TEXT NOT NULL DEFAULT '00:00',
      end_time    TEXT NOT NULL DEFAULT '24:00',
      priority    INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS settings (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    -- Экраны, подключаемые по коду через портал: см. pairing.js.
    CREATE TABLE IF NOT EXISTS pair_tickets (
      ticket_hash TEXT PRIMARY KEY,
      code        TEXT NOT NULL,
      name        TEXT NOT NULL,
      group_id    INTEGER REFERENCES display_groups(id) ON DELETE SET NULL,
      playlist_id INTEGER REFERENCES playlists(id) ON DELETE SET NULL,
      display_id  INTEGER REFERENCES displays(id) ON DELETE CASCADE,
      expires_at  TEXT NOT NULL
    );

    -- Меню из Google Таблицы: запись в media (type = image) и готовые картинки — на каждый день недели
    -- или, у меню с ценами, на каждую страницу. См. sheets.js.
    CREATE TABLE IF NOT EXISTS sheets (
      media_id    INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
      url         TEXT NOT NULL,
      title       TEXT NOT NULL DEFAULT '',
      note        TEXT NOT NULL DEFAULT '',
      orientation TEXT NOT NULL DEFAULT 'landscape',
      theme       TEXT NOT NULL DEFAULT 'dark',
      hide_old    INTEGER NOT NULL DEFAULT 0,  -- 1 — не показывать, когда неделя из таблицы прошла
      week        TEXT,                        -- даты недели, как в таблице
      until       TEXT,                        -- конец этой недели (ISO 8601, UTC)
      content     TEXT,                        -- отпечаток меню и оформления: картинки рисуются, только когда он меняется
      checked_at  TEXT,                        -- последнее успешное чтение таблицы
      error       TEXT
    );
    CREATE TABLE IF NOT EXISTS sheet_days (
      media_id INTEGER NOT NULL REFERENCES sheets(media_id) ON DELETE CASCADE,
      day      INTEGER NOT NULL,               -- 1 = пн … 7 = вс; у меню с ценами — номер страницы
      filename TEXT NOT NULL,
      size     INTEGER NOT NULL,
      sha256   TEXT NOT NULL,
      PRIMARY KEY (media_id, day)
    );

    -- Уменьшенные копии больших картинок для экранов, см. screen-copy.js. filename = NULL — копия не нужна.
    CREATE TABLE IF NOT EXISTS screen_copies (
      media_id INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
      filename TEXT,
      size     INTEGER,
      sha256   TEXT
    );

    -- Свой HTML-код: запись в media с mime = text/html, файл — готовая страница, см. html-widget.js.
    CREATE TABLE IF NOT EXISTS html_widgets (
      media_id     INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
      code         TEXT NOT NULL,
      background   TEXT NOT NULL DEFAULT '#000000',
      zoom         INTEGER NOT NULL DEFAULT 100,  -- масштаб, %
      center       INTEGER NOT NULL DEFAULT 0,    -- 1 — фрагмент стоит по центру экрана
      page_version INTEGER NOT NULL
    );

    -- Виджет «Часы и погода»: запись в media (type = image, файл — обложка) и настройки, см. widgets.js.
    CREATE TABLE IF NOT EXISTS weather_widgets (
      media_id     INTEGER PRIMARY KEY REFERENCES media(id) ON DELETE CASCADE,
      show_clock   INTEGER NOT NULL,
      show_date    INTEGER NOT NULL,
      show_weather INTEGER NOT NULL,
      city_id      TEXT                         -- номер из cities.json; NULL — время устройства, без погоды
    );
    CREATE TABLE IF NOT EXISTS weather (
      city_id  TEXT PRIMARY KEY,
      data     TEXT,                            -- последний прогноз, см. weather.js
      modified TEXT,                            -- Last-Modified этого прогноза
      next_at  INTEGER NOT NULL,                -- раньше не спрашивать (мс)
      error    TEXT
    );
  `);

  // Миграции для баз, созданных предыдущими версиями.
  const mediaCols = db.prepare('PRAGMA table_info(media)').all().map((c) => c.name);
  if (!mediaCols.includes('expires_at')) db.exec('ALTER TABLE media ADD COLUMN expires_at TEXT'); // ISO 8601, UTC
  if (!mediaCols.includes('folder_id')) {
    // Папка медиа — только для порядка в админке; NULL = «Без папки».
    db.exec('ALTER TABLE media ADD COLUMN folder_id INTEGER REFERENCES media_folders(id) ON DELETE SET NULL');
  }
  const playlistCols = db.prepare('PRAGMA table_info(playlists)').all().map((c) => c.name);
  if (!playlistCols.includes('folder_id')) {
    // Папка плейлиста — только для порядка в админке; NULL = «Без папки».
    db.exec('ALTER TABLE playlists ADD COLUMN folder_id INTEGER REFERENCES playlist_folders(id) ON DELETE SET NULL');
  }
  for (const t of ['playlist_folders', 'media_folders']) {
    // Вложенные папки: parent_id = NULL — папка верхнего уровня.
    const cols = db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
    if (!cols.includes('parent_id')) db.exec(`ALTER TABLE ${t} ADD COLUMN parent_id INTEGER REFERENCES ${t}(id) ON DELETE SET NULL`);
  }
  const sheetCols = db.prepare('PRAGMA table_info(sheets)').all().map((c) => c.name);
  if (!sheetCols.includes('kind')) {
    // week — блюда по дням недели, price — полное меню с разделами и ценами.
    db.exec("ALTER TABLE sheets ADD COLUMN kind TEXT NOT NULL DEFAULT 'week'");
  }
  const displayCols = db.prepare('PRAGMA table_info(displays)').all().map((c) => c.name);
  if (!displayCols.includes('playlist_id')) {
    // Плейлист экрана: если задан, экран играет его всегда, вместо расписания группы.
    db.exec('ALTER TABLE displays ADD COLUMN playlist_id INTEGER REFERENCES playlists(id) ON DELETE SET NULL');
  }
  if (!displayCols.includes('muted')) {
    // 1 — плеер играет видео без звука.
    db.exec('ALTER TABLE displays ADD COLUMN muted INTEGER NOT NULL DEFAULT 0');
  }
  if (!displayCols.includes('lite')) {
    // 1 — слабая приставка: плеер показывает всё в облегчённом виде.
    db.exec('ALTER TABLE displays ADD COLUMN lite INTEGER NOT NULL DEFAULT 0');
  }
  if (!displayCols.includes('features')) {
    // Что умеет плеер, кроме картинок и видео, через пробел: заголовок X-Player-Features.
    db.exec('ALTER TABLE displays ADD COLUMN features TEXT');
  }
  if (!displayCols.includes('frozen_manifest')) {
    // Последний манифест экрана, на который не хватает лицензий: см. excess.js.
    db.exec('ALTER TABLE displays ADD COLUMN frozen_manifest TEXT');
  }

  const { n } = db.prepare('SELECT count(*) AS n FROM display_groups').get();
  if (n === 0) db.prepare('INSERT INTO display_groups(name) VALUES (?)').run('Основная');

  return db;
}

/** Выполняет fn внутри транзакции. */
export function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
