import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HTML_MIME } from './html-widget.js';

/**
 * Уменьшенные копии больших картинок для экранов.
 *
 * Макет 8000×4500 весит несколько мегабайт, но в памяти приставки занимает сотни, и вместо него остаётся
 * чёрный экран. Для картинок больше 4K сервер один раз готовит копию до 3840×2160 и отдаёт плеерам её.
 * В библиотеке остаётся исходный файл: его видно в админке и его же скачивают.
 *
 * Картинки, загруженные до обновления, обрабатываются после запуска сервера. Пока копии нет или если сделать
 * её не удалось, экраны получают исходный файл, как раньше.
 */
const SCRIPT = fileURLToPath(new URL('./shrink-image.js', import.meta.url));
const TIMEOUT = 5 * 60_000;
export const NO_LIBRARY = 3; // код выхода shrink-image.js: библиотека не работает на этом компьютере

/** Отдельный процесс: нехватка памяти или сбой на странном файле не заденут сервер. */
const shrink = (from, to) => new Promise((resolve, reject) => {
  execFile(process.execPath, [SCRIPT, from, to], { timeout: TIMEOUT, killSignal: 'SIGKILL', windowsHide: true }, (e, stdout, stderr) => {
    if (e) reject(Object.assign(new Error(stderr.trim().split('\n').pop() || e.message), { noLibrary: e.code === NO_LIBRARY }));
    else resolve(JSON.parse(stdout).shrunk);
  });
});

async function sha256(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export function createScreenCopies({ db, mediaDir }) {
  const failed = new Set(); // не получилось: повторим после перезапуска сервера
  let running = null;
  let off = false;

  // Только загруженные картинки: меню и обложки виджетов сервер рисует сам.
  const pending = () => db.prepare(
    `SELECT id, name, filename FROM media m
     WHERE type = 'image' AND coalesce(mime, '') <> ?
       AND NOT EXISTS (SELECT 1 FROM screen_copies c WHERE c.media_id = m.id)
       AND NOT EXISTS (SELECT 1 FROM sheets s WHERE s.media_id = m.id)
       AND NOT EXISTS (SELECT 1 FROM weather_widgets w WHERE w.media_id = m.id)
     ORDER BY id DESC`,
  ).all(HTML_MIME).find((m) => !failed.has(m.id));

  async function make(m) {
    const filename = `${path.parse(m.filename).name}.screen.jpg`;
    const file = path.join(mediaDir, filename);
    let saved = false;
    try {
      const shrunk = await shrink(path.join(mediaDir, m.filename), file);
      const copy = shrunk ? [filename, (await fs.promises.stat(file)).size, await sha256(file)] : [null, null, null];
      // Пока копия готовилась, файл могли удалить.
      saved = db.prepare(
        'INSERT INTO screen_copies (media_id, filename, size, sha256) SELECT id, ?, ?, ? FROM media WHERE id = ?',
      ).run(...copy, m.id).changes > 0 && shrunk;
      return saved;
    } finally {
      if (!saved) fs.rmSync(file, { force: true });
    }
  }

  async function work(log) {
    for (let m; !off && (m = pending()); ) {
      try {
        if (await make(m)) log?.info(`Для экранов подготовлена уменьшенная копия «${m.name}»`);
      } catch (e) {
        failed.add(m.id);
        off = !!e.noLibrary;
        log?.warn(off ? `Большие картинки не уменьшаются: ${e.message}` : `«${m.name}» не уменьшена, экраны получат исходный файл: ${e.message}`);
      }
    }
  }

  return {
    /** Обрабатывает все новые картинки по одной. Обещание выполняется, когда необработанных не осталось. */
    run(log) {
      running ??= work(log).finally(() => { running = null; });
      return running;
    },

    /** Файлы копий, которые удаляются вместе с картинкой. */
    files: (id) => db.prepare('SELECT filename FROM screen_copies WHERE media_id = ? AND filename IS NOT NULL').all(id).map((r) => r.filename),
  };
}
