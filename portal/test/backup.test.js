import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPortal } from '../src/app.js';
import { backupPortal, scheduleBackups } from '../src/backup.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'portal-backup-'));
const build = (dataDir) => buildPortal({ dataDir, adminLogin: 'owner', adminPassword: 'pw', sendCode: async () => {} });
const names = (store) => store.db.prepare('SELECT name FROM customers ORDER BY id').all().map((r) => r.name);
const add = (store, name) => store.db.prepare('INSERT INTO customers (name) VALUES (?)').run(name);

test('копия портала: из неё он запускается с теми же данными и ключом подписи', async (t) => {
  const dir = tmp();
  const { app, store, signingKey } = await build(dir);
  t.after(() => app.close());
  add(store, 'Ромашка');
  backupPortal(store.db, dir);
  add(store, 'После копии');

  const latest = path.join(dir, 'backups', 'latest');
  assert.equal(fs.statSync(path.join(latest, 'signing-key.pem')).mode & 0o077, 0, 'ключ не должен открываться всем');
  const whole = tmp();
  fs.cpSync(latest, whole, { recursive: true });
  const b = await build(whole);
  t.after(() => b.app.close());
  assert.deepEqual(names(b.store), ['Ромашка']);
  assert.equal(b.signingKey.publicKey, signingKey.publicKey);

  // Как в инструкции: в папке data заменяется только база, а файлы -wal и -shm от прежней удаляются.
  const moved = tmp();
  fs.cpSync(dir, moved, { recursive: true });
  for (const f of ['portal.db', 'portal.db-wal', 'portal.db-shm']) fs.rmSync(path.join(moved, f), { force: true });
  fs.copyFileSync(path.join(moved, 'backups', 'latest', 'portal.db'), path.join(moved, 'portal.db'));
  const c = await build(moved);
  t.after(() => c.app.close());
  assert.deepEqual(names(c.store), ['Ромашка']);
  assert.equal(c.signingKey.publicKey, signingKey.publicKey);
});

test('старые копии удаляются, а при ошибке остаются и она видна в журнале', async (t) => {
  const dir = tmp();
  const { app, store } = await build(dir);
  t.after(() => app.close());
  const days = path.join(dir, 'backups', 'days');
  for (const d of [1, 2, 3]) backupPortal(store.db, dir, { keepDays: 2, now: new Date(2026, 0, d, 3, 30) });
  assert.deepEqual(fs.readdirSync(days).sort(), ['2026-01-02', '2026-01-03']);

  fs.renameSync(path.join(dir, 'secret'), path.join(dir, 'secret-old'));
  const errors = [];
  const log = { info() {}, error: (m) => errors.push(m) };
  t.after(scheduleBackups(store, dir, { keepDays: 1, log }));
  assert.equal(errors.length, 1);
  assert.equal(store.db.prepare("SELECT COUNT(*) n FROM log WHERE action = 'backup-error'").get().n, 1);
  assert.ok(fs.existsSync(path.join(dir, 'backups', 'latest', 'portal.db')));
  assert.ok(fs.existsSync(path.join(days, '2026-01-02', 'portal.db')));
});

test('при запуске копия делается, только если сегодняшней ещё нет', async (t) => {
  const dir = tmp();
  const { app, store } = await build(dir);
  t.after(() => app.close());
  const done = [];
  const log = { info: (m) => done.push(m), error: assert.fail };
  t.after(scheduleBackups(store, dir, { log }));
  t.after(scheduleBackups(store, dir, { log }));
  assert.equal(done.length, 1);
});
