import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { backupClient } from '../src/cloud-backup.js';
import { openDb } from '../src/db.js';
import { createScreenCopies } from '../src/screen-copy.js';

const PORT = 18121;
const base = `http://127.0.0.1:${PORT}/api`;
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const picture = (width, height) => sharp({ create: { width, height, channels: 3, background: '#c03020' } });
const wait = async (what, check) => {
  for (let i = 0; i < 150; i++) {
    const r = await check();
    if (r) return r;
    await new Promise((ok) => setTimeout(ok, 100));
  }
  assert.fail(`не дождались: ${what}`);
};

async function start(t, dir) {
  const srv = spawn(process.execPath, [fileURLToPath(new URL('../src/index.js', import.meta.url))], {
    env: { ...process.env, DATA_DIR: dir, PORT: String(PORT), DISCOVERY: 'off', LICENSE_PORTAL_URL: '', ADMIN_LOGIN: 'a@b.ru', ADMIN_PASSWORD: 'right-pass' },
    stdio: 'ignore',
  });
  const stop = () => new Promise((ok) => (srv.exitCode ?? srv.signalCode) != null ? ok() : srv.once('exit', ok).kill());
  t.after(stop);
  const json = (method, url, body, token) => fetch(base + url, {
    method, headers: { ...(body && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }) }, body: body && JSON.stringify(body),
  });
  await wait('запуск', () => fetch(`${base}/player/hello`).then((r) => r.ok, () => false));
  const { token } = await (await json('POST', '/admin/login', { login: 'a@b.ru', password: 'right-pass' })).json();
  return { stop, json, admin: (method, url, body) => json(method, `/admin${url}`, body, token), token };
}

test('большая картинка: экран получает копию, библиотека — исходный файл', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tveasy-screen-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let s = await start(t, dir);
  const upload = async (name, data, type = 'image/jpeg') => {
    const form = new FormData();
    form.append('file', new Blob([data], { type }), name);
    const r = await fetch(`${base}/admin/media`, { method: 'POST', headers: { authorization: `Bearer ${s.token}` }, body: form });
    assert.equal(r.status, 200);
    return (await r.json()).id;
  };
  // Как макет из Photoshop: прогрессивный JPEG 8000×4500.
  const source = await picture(8000, 4500).jpeg({ progressive: true, chromaSubsampling: '4:4:4' }).toBuffer();
  const big = await upload('макет.jpg', source);
  const small = await upload('мелкая.png', await picture(1920, 1080).png().toBuffer(), 'image/png');

  const { id: playlistId } = await (await s.admin('POST', '/playlists', { name: 'Витрина' })).json();
  assert.equal((await s.admin('PUT', `/playlists/${playlistId}`, { name: 'Витрина', items: [{ mediaId: big }, { mediaId: small }] })).status, 200);
  const { token: device, pairCode } = await (await s.json('POST', '/player/register', {})).json();
  assert.equal((await s.admin('POST', '/displays/pair', { code: pairCode, playlistId })).status, 200);

  const onScreen = async () => {
    const { media } = await (await s.json('GET', '/player/manifest', null, device)).json();
    const m = media.find((x) => x.id === big);
    const data = Buffer.from(await (await s.json('GET', `/player/media/${big}`, null, device)).arrayBuffer());
    const { width, height, isProgressive } = await sharp(data).metadata();
    return { same: m.sha256 === sha256(data) && m.size === data.length, ext: m.ext, size: `${width}×${height}`, isProgressive, media };
  };
  const copied = () => fs.readdirSync(path.join(dir, 'media')).filter((f) => f.endsWith('.screen.jpg'));
  const ready = () => wait('копия для экрана', async () => {
    const r = await onScreen();
    return r.size === '3840×2160' && r;
  });
  const { media, ...rest } = await ready();
  assert.deepEqual(rest, { same: true, ext: '.jpg', size: '3840×2160', isProgressive: false });
  assert.equal(media.find((m) => m.id === small).ext, '.png', 'небольшая картинка остаётся как есть');

  const original = await s.admin('GET', `/media/${big}/file`);
  assert.ok(source.equals(Buffer.from(await original.arrayBuffer())), 'из библиотеки скачивается исходный файл');

  // Копия данных облачного сервера: без уменьшенного файла восстановленный сервер отдавал бы экранам 404.
  const backup = `${dir}-backup`;
  t.after(() => fs.rmSync(backup, { recursive: true, force: true }));
  backupClient(dir, backup);
  assert.ok(fs.existsSync(path.join(backup, 'media', copied()[0])));

  // База прежней версии: картинка уже загружена, копии нет. После обновления она появляется сама.
  await s.stop();
  const db = openDb(path.join(dir, 'signage.db'));
  db.exec('DROP TABLE screen_copies');
  db.close();
  fs.rmSync(path.join(dir, 'media', copied()[0]));
  s = await start(t, dir);
  assert.equal((await onScreen()).size, '8000×4500');
  await ready();

  assert.equal((await s.admin('DELETE', `/media/${big}`)).status, 200);
  assert.deepEqual(copied(), [], 'копия удаляется вместе с картинкой');
});

test('поворот, прозрачность и то, что уменьшать нельзя', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tveasy-screen-'));
  const db = openDb(path.join(dir, 'signage.db'));
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const add = (name, data) => {
    fs.writeFileSync(path.join(dir, name), data);
    return Number(db.prepare("INSERT INTO media (name, type, filename, mime, size, sha256) VALUES (?, 'image', ?, 'image/x', ?, '')").run(name, name, data.length).lastInsertRowid);
  };
  // Фото с телефона: лежит на боку, правильное положение записано в EXIF.
  const photo = add('photo.jpg', await picture(5000, 3000).jpeg().withMetadata({ orientation: 6 }).toBuffer());
  const clear = add('clear.png', await sharp({ create: { width: 4000, height: 1000, channels: 4, background: '#ffffff00' } }).png().toBuffer());
  const exact = add('4k.jpg', await picture(2160, 3840).jpeg().toBuffer());
  const vector = add('logo.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9000" height="9000"/>'));
  const broken = add('broken.jpg', Buffer.from('не картинка'));

  const copies = createScreenCopies({ db, mediaDir: dir });
  await copies.run();
  const size = async (id) => {
    const { width, height } = await sharp(path.join(dir, copies.files(id)[0])).metadata();
    return [width, height];
  };
  assert.deepEqual(await size(photo), [2160, 3600]);
  assert.deepEqual(await size(clear), [3840, 960]);
  assert.deepEqual([...(await sharp(path.join(dir, copies.files(clear)[0])).raw().toBuffer()).subarray(0, 3)], [0, 0, 0]);
  for (const id of [exact, vector, broken]) assert.deepEqual(copies.files(id), []);
  assert.equal(db.prepare('SELECT count(*) AS n FROM screen_copies').get().n, 5, 'второй раз файлы не проверяются');
});

test('сбой не мешает остальным картинкам и не оставляет файлов', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tveasy-screen-'));
  const db = openDb(path.join(dir, 'signage.db'));
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const ins = db.prepare("INSERT INTO media (name, type, filename, mime, size, sha256) VALUES (?, 'image', ?, 'image/jpeg', 1, '')");
  fs.writeFileSync(path.join(dir, 'ok.jpg'), await picture(4000, 3000).jpeg().toBuffer());
  const ok = Number(ins.run('ok', 'ok.jpg').lastInsertRowid);
  fs.writeFileSync(path.join(dir, 'bad.jpg'), await picture(4000, 3000).jpeg().toBuffer());
  fs.mkdirSync(path.join(dir, 'bad.screen.jpg')); // записать копию некуда
  const bad = Number(ins.run('bad', 'bad.jpg').lastInsertRowid);
  const warnings = [];
  const copies = createScreenCopies({ db, mediaDir: dir });
  await copies.run({ info() {}, warn: (m) => warnings.push(m) });
  assert.equal(copies.files(ok).length, 1);
  assert.deepEqual(copies.files(bad), []);
  assert.equal(warnings.length, 1);
});
