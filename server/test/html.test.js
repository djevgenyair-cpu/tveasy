import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify from 'fastify';
import { openDb } from '../src/db.js';
import { createHtmlWidgets, page } from '../src/html-widget.js';
import { createScreenCopies } from '../src/screen-copy.js';
import { createSheets } from '../src/sheets.js';
import { createWeather } from '../src/weather.js';
import { createWidgets } from '../src/widgets.js';
import { createStorage } from '../src/storage.js';
import adminRoutes from '../src/routes/admin.js';
import playerRoutes from '../src/routes/player.js';

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'html-'));
  const db = openDb(path.join(dir, 'signage.db'));
  const license = { maxDisplays: 10 };
  const weather = createWeather({ db });
  const ctx = {
    db, license, mediaDir: dir, pairing: {},
    auth: { serverId: 's', adminFor: () => ({ id: 1, login: 'admin', owner: true }) },
    excess: { manifest: (_d, build) => build() },
    subscription: { screenNotice: () => null },
    storage: createStorage({ db, license, mediaDir: dir }),
    screenCopies: createScreenCopies({ db, mediaDir: dir }),
    sheets: createSheets({ db, mediaDir: dir }),
    weather, widgets: createWidgets({ db, mediaDir: dir, weather }),
    html: createHtmlWidgets({ db, mediaDir: dir }),
  };
  const app = Fastify();
  await app.register((await import('@fastify/static')).default, { root: dir, serve: false });
  await app.register(adminRoutes, { ctx, prefix: '/admin' });
  await app.register(playerRoutes, { ctx, prefix: '/player' });
  t.after(() => app.close());
  const call = async (method, url, payload, headers) => {
    const r = await app.inject({ method, url, payload, headers });
    return { status: r.statusCode, headers: r.headers, text: r.body, data: /json/.test(r.headers['content-type'] ?? '') ? r.json() : null };
  };
  const files = () => fs.readdirSync(dir).filter((f) => f.endsWith('.html'));
  return { db, dir, call, files };
}

test('HTML-код: добавление, правка, скачивание и удаление', async (t) => {
  const { call, files } = await setup(t);
  assert.equal((await call('POST', '/admin/html', { name: 'Пусто', code: '  ' })).status, 400);
  assert.equal((await call('POST', '/admin/html', { name: 'Много', code: 'x'.repeat(1024 * 1024 + 1) })).status, 400);
  assert.deepEqual(files(), [], 'после отказа файлов не остаётся');

  const { id } = (await call('POST', '/admin/html', { name: 'Акция', code: '<b title="a&b">Скидка</b>', background: '#ffffff', zoom: 150, center: true })).data;
  assert.equal((await call('POST', '/admin/html', { name: 'акция', code: 'x' })).status, 409);
  assert.equal(files().length, 1);
  const m = (await call('GET', '/admin/media')).data[0];
  assert.deepEqual([m.id, m.name, m.type], [id, 'Акция', 'html']);
  assert.deepEqual((await call('GET', `/admin/html/${id}`)).data, { code: '<b title="a&b">Скидка</b>', background: '#ffffff', zoom: 150, center: true });

  // С адреса админки код не открывается, а только скачивается.
  const file = await call('GET', `/admin/media/${id}/file`);
  assert.match(file.headers['content-disposition'], /^attachment/);
  assert.ok(file.text.includes('&lt;') === false && file.text.includes('<b title=&quot;a&amp;b&quot;>Скидка</b>'));

  const before = files()[0];
  assert.equal((await call('PUT', `/admin/html/${id}`, { name: 'Акция', code: '<i>Новое</i>', background: 'red;}', zoom: 7 })).status, 200);
  assert.equal(files().length, 1);
  assert.notEqual(files()[0], before);
  assert.deepEqual((await call('GET', `/admin/html/${id}`)).data, { code: '<i>Новое</i>', background: '#000000', zoom: 100, center: false });
  assert.equal((await call('PUT', `/admin/media/${id}`, { name: 'Другое имя' })).status, 200);

  await call('DELETE', `/admin/media/${id}`);
  assert.deepEqual(files(), []);
  assert.equal((await call('GET', `/admin/html/${id}`)).status, 404);
});

test('страница: фрагмент дополняется, готовая страница остаётся как есть', () => {
  const w = { background: '#000000', zoom: 100, center: 1 };
  assert.match(page({ ...w, code: '<p>x</p>' }), /<div><p>x<\/p><\/div>/);
  const full = '<!DOCTYPE html><html><body>x</body></html>';
  assert.ok(page({ ...w, code: full }).includes(`srcdoc="${full}"`));
  assert.match(page({ ...w, code: 'x' }), /sandbox="allow-scripts allow-same-origin allow-forms"/);
});

test('плеер без поддержки HTML его не получает, а с поддержкой скачивает', async (t) => {
  const { db, call } = await setup(t);
  const { id } = (await call('POST', '/admin/html', { name: 'Акция', code: '<b>1</b>' })).data;
  const img = Number(db.prepare("INSERT INTO media (name, type, filename, size, sha256) VALUES ('a.png', 'image', 'a.png', 1, '')").run().lastInsertRowid);
  const list = async (name, items) => {
    const p = (await call('POST', '/admin/playlists', { name })).data.id;
    await call('PUT', `/admin/playlists/${p}`, { name, items });
    return p;
  };
  const mixed = await list('Вместе', [{ mediaId: img }, { mediaId: id, duration: 20 }]);
  const only = await list('Только HTML', [{ mediaId: id }]);
  assert.deepEqual((await call('GET', `/admin/playlists/${mixed}`)).data.items.map((i) => i.type), ['image', 'html']);
  const group = db.prepare('SELECT id FROM display_groups').get().id;
  for (const playlistId of [mixed, only]) {
    await call('POST', '/admin/schedules', { playlistId, groupId: group, days: '1234567', start: '00:00', end: '24:00', priority: playlistId === only ? 5 : 0 });
  }
  db.prepare("INSERT INTO displays (name, token, paired, group_id) VALUES ('Зал', 'tok', 1, ?)").run(group);
  const manifest = async (features) =>
    (await call('GET', '/player/manifest', undefined, { authorization: 'Bearer tok', ...(features ? { 'x-player-features': features } : {}) })).data;

  const old = await manifest();
  assert.deepEqual(old.media.map((m) => m.type), ['image']);
  assert.deepEqual(old.schedule.map((s) => s.playlistId), [mixed], 'опустевший плейлист не закрывает экран чёрным');
  assert.deepEqual((await call('GET', '/admin/html/old-screens')).data, ['Зал']);

  const now = await manifest('weather html');
  assert.deepEqual(now.media.map((m) => m.type).sort(), ['html', 'image']);
  assert.equal(now.schedule.length, 2);
  assert.equal(now.playlists.find((p) => p.id === mixed).items[1].duration, 20);
  assert.equal(now.media.find((m) => m.type === 'html').ext, '.html');
  assert.deepEqual((await call('GET', '/admin/html/old-screens')).data, []);
  const file = await call('GET', `/player/media/${id}`, undefined, { authorization: 'Bearer tok' });
  assert.match(file.text, /<b>1<\/b>/);
});
