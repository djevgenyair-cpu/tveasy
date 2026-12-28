import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Ночная копия данных портала. Портал при этом работает: база копируется средствами SQLite и потому всегда целая,
 * в отличие от файла portal.db, который Hyper Backup может прочитать посреди записи.
 *
 *   <DATA_DIR>/backups/latest          — последняя копия
 *   <DATA_DIR>/backups/days/<дата>     — копии за последние BACKUP_KEEP_DAYS дней
 *
 * В копии всё, что нужно для запуска: база, ключ подписи и secret. Это тот же диск, поэтому DATA_DIR целиком
 * должен копироваться ещё и на другой: docs/portal-synology.md.
 */

const localDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Прежняя копия заменяется, только когда новая готова и проверена. */
function copyTo(db, dataDir, dest) {
  const tmp = `${dest}.tmp`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.mkdirSync(tmp, { recursive: true });
  const file = path.join(tmp, 'portal.db');
  db.prepare('VACUUM INTO ?').run(file);
  const copy = new DatabaseSync(file, { readOnly: true });
  try {
    const [row] = copy.prepare('PRAGMA quick_check(1)').all();
    if (row.quick_check !== 'ok') throw new Error(`копия базы повреждена: ${row.quick_check}`);
  } finally {
    copy.close();
  }
  // Закрытый ключ и secret и в копии доступны только владельцу.
  for (const f of ['signing-key.pem', 'secret']) fs.writeFileSync(path.join(tmp, f), fs.readFileSync(path.join(dataDir, f)), { mode: 0o600 });
  fs.rmSync(dest, { recursive: true, force: true });
  fs.renameSync(tmp, dest);
}

export function backupPortal(db, dataDir, { keepDays = 7, now = new Date() } = {}) {
  const days = path.join(dataDir, 'backups', 'days');
  copyTo(db, dataDir, path.join(days, localDate(now)));
  copyTo(db, dataDir, path.join(dataDir, 'backups', 'latest'));
  const old = fs.readdirSync(days).filter((d) => /^\d{4}-\d\d-\d\d$/.test(d)).sort().slice(0, -keepDays);
  for (const d of old) fs.rmSync(path.join(days, d), { recursive: true, force: true });
}

/** Миллисекунды до ближайшего времени ЧЧ:ММ. */
export function msUntil(hhmm, now = new Date()) {
  const [h, m] = hhmm.split(':').map(Number);
  const next = new Date(now);
  next.setHours(h, m, 0, 0);
  if (next <= now) next.setDate(next.getDate() + 1);
  return next - now;
}

/**
 * Копия каждую ночь, а при запуске — если сегодняшней ещё нет: перезапуск не заменяет хорошую копию.
 * Ошибка не мешает порталу работать, она видна в журнале портала.
 */
export function scheduleBackups(store, dataDir, { at, keepDays, log }) {
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(at ?? '') ? at : '03:30';
  const keep = Math.max(1, Math.floor(Number(keepDays)) || 7);
  const run = () => {
    try {
      backupPortal(store.db, dataDir, { keepDays: keep });
      log.info(`Копия портала готова: ${path.join(dataDir, 'backups', 'latest')}. Следующая в ${time}`);
    } catch (e) {
      log.error(`КОПИЯ ПОРТАЛА НЕ СДЕЛАНА: ${e.message}`);
      try { store.log('system', 'backup-error', e.message); } catch { /* база недоступна для записи: ошибка уже в журнале контейнера */ }
    }
  };
  let timer;
  const plan = () => { timer = setTimeout(() => { run(); plan(); }, msUntil(time)); timer.unref(); };
  if (!fs.existsSync(path.join(dataDir, 'backups', 'days', localDate(new Date()), 'portal.db'))) run();
  plan();
  return () => clearTimeout(timer);
}
