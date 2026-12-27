import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { openDb } from '../src/db.js';
import adminRoutes from '../src/routes/admin.js';

test('копия плейлиста: те же файлы, порядок, длительности и папка, имя только свободное', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plcopy-'));
  const db = openDb(path.join(dir, 'signage.db'));
  const app = Fastify();
  // Вход и лицензия здесь не проверяются: любой запрос — от администратора.
  const auth = { adminFor: () => ({ id: 1, login: 'admin', owner: true }) };
  await app.register(adminRoutes, { ctx: { db, auth, license: {}, excess: {}, subscription: {}, pairing: {}, storage: {}, sheets: {}, mediaDir: dir } });
  t.after(() => app.close());
  const call = async (method, url, payload) => {
    const r = await app.inject({ method, url, payload });
    return { status: r.statusCode, data: r.json() };
  };

  const [a, b] = ['a.png', 'b.png'].map((n) =>
    Number(db.prepare("INSERT INTO media (name, type, filename, size, sha256) VALUES (?, 'image', ?, 1, '')").run(n, n).lastInsertRowid));
  const folder = (await call('POST', '/folders', { name: 'Кафе' })).data.id;
  const src = (await call('POST', '/playlists', { name: 'Меню', folderId: folder })).data.id;
  const items = [{ mediaId: b, duration: 7 }, { mediaId: a, duration: null }, { mediaId: b, duration: 3 }];
  await call('PUT', `/playlists/${src}`, { name: 'Меню', items });

  const made = await call('POST', `/playlists/${src}/copy`, { name: ' Меню — копия ' });
  assert.equal(made.status, 200);
  assert.notEqual(made.data.id, src);
  const read = async (pid) => (await call('GET', `/playlists/${pid}`)).data;
  const short = (p) => p.items.map(({ mediaId, duration }) => ({ mediaId, duration }));
  const copy = await read(made.data.id);
  assert.deepEqual([copy.name, copy.folderId, short(copy)], ['Меню — копия', folder, items]);

  for (const name of ['Меню', ' мЕНЮ ', 'меню — КОПИЯ']) {
    assert.equal((await call('POST', `/playlists/${src}/copy`, { name })).status, 409, `имя «${name}» занято`);
  }
  assert.equal((await call('POST', `/playlists/${src}/copy`, { name: '  ' })).status, 400);
  assert.equal((await call('POST', '/playlists/999/copy', { name: 'Новый' })).status, 404);
  assert.equal((await call('GET', '/playlists')).data.length, 2, 'отказы ничего не создают');

  await call('PUT', `/playlists/${made.data.id}`, { name: 'Меню — копия', items: [] });
  assert.deepEqual(short(await read(src)), items, 'правка копии не меняет исходный плейлист');
});
