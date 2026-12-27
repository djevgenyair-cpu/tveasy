import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backupClient } from '../src/cloud-backup.js';
import { openDb } from '../src/db.js';
import { buildManifest } from '../src/manifest.js';
import { parseMenu } from '../src/menu-parse.js';
import { menuTemplate } from '../src/menu-template.js';
import { createSheets, csvUrl, sheetFile } from '../src/sheets.js';

const LINK = 'https://docs.google.com/spreadsheets/d/1abcdefghijklmnopqrstuvwxyz0123456789/edit?usp=sharing';
// Так выглядит таблица клиента: слева даты недели, дальше пн–пт, в субботу прочерки, внизу общие напиток и хлеб.
const CSV = [
  '14.12-18.12,Свекла с киноа ,Мимоза,Капуста,Салат столичный,"Салат ""Рождественник"", большой",-',
  ',Щавелевый суп,Щи,Суп грибной,Куриный,Лагман,-',
  ',Жаркое,Отбивная,Запеканка,Рыба,Тефтель,-',
  ',,Макароны,Спагетти,Рис,Греча,-',
  ',,,,,,-',
  ',Напиток : морс / компот,Напиток : морс / компот,Напиток : морс / компот,Напиток : морс / компот,Напиток : морс / компот,Напиток : морс / компот',
  ',Хлеб,Хлеб,Хлеб,Хлеб,Хлеб,Хлеб',
].join('\r\n');
const wed = new Date(2026, 11, 16, 13);

test('разбор: столбцы по порядку, прочерки, общие строки и даты недели', () => {
  const m = parseMenu(CSV, wed);
  assert.deepEqual(Object.keys(m.days), ['1', '2', '3', '4', '5'], 'в субботу только прочерки, напиток и хлеб');
  assert.deepEqual(m.days[1], { dishes: ['Свекла с киноа', 'Щавелевый суп', 'Жаркое'], extras: ['Напиток: морс / компот', 'Хлеб'] });
  assert.equal(m.days[5].dishes[0], 'Салат "Рождественник", большой');
  assert.equal(m.week, '14.12-18.12');
  assert.equal(m.until, new Date(2026, 11, 21).toISOString());
  assert.equal(parseMenu('28.12-01.01,Суп', new Date(2027, 0, 1)).until, new Date(2027, 0, 4).toISOString(), 'неделя на стыке годов');
});

test('разбор: названия дней в строке или в первом столбце', () => {
  const byHead = parseMenu('Меню,,\n,Понедельник 14.12,Среда\nСуп,Щи,Лагман\n', wed);
  assert.deepEqual(byHead.days, { 1: { dishes: ['Щи'], extras: [] }, 3: { dishes: ['Лагман'], extras: [] } });
  const byRow = parseMenu('Пн,Щи,150\n,Плов,\nвт,Лагман,\n', wed);
  assert.deepEqual(byRow.days, { 1: { dishes: ['Щи — 150', 'Плов'], extras: [] }, 2: { dishes: ['Лагман'], extras: [] } });
  assert.deepEqual(parseMenu('Щи,Щи\n', wed).days[2], { dishes: ['Щи'], extras: [] }, 'одинаковое меню каждый день');
  assert.deepEqual(parseMenu('', wed).days, {});
});

test('ссылка: только Google Таблицы, лист из gid', () => {
  assert.equal(csvUrl(LINK), 'https://docs.google.com/spreadsheets/d/1abcdefghijklmnopqrstuvwxyz0123456789/export?format=csv');
  assert.match(csvUrl(LINK.replace('?usp=sharing', '#gid=42')), /format=csv&gid=42$/);
  for (const bad of ['', 'http://127.0.0.1/', 'https://evil.example/https://docs.google.com/spreadsheets/d/1abcdefghijklmnopqrstuvwxyz']) {
    assert.throws(() => csvUrl(bad), { sheet: true });
  }
});

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sheets-'));
  const mediaDir = path.join(dir, 'media');
  fs.mkdirSync(mediaDir);
  const db = openDb(path.join(dir, 'signage.db'));
  const google = { csv: CSV, status: 200, type: 'text/csv; charset=utf-8' };
  t.mock.method(globalThis, 'fetch', async () => new Response(google.csv, { status: google.status, headers: { 'content-type': google.type } }));
  const clock = { now: wed };
  return { dir, mediaDir, db, google, clock, sheets: createSheets({ db, mediaDir, now: () => clock.now }) };
}

test('в манифесте у каждого дня своя картинка, в день без меню действует другое правило', async (t) => {
  const { dir, mediaDir, db, sheets } = setup(t);
  const id = await sheets.create({ url: LINK, title: 'Бизнес-ланч' }, { name: 'Ланч', folderId: null });
  const photo = Number(db.prepare("INSERT INTO media (name, type, filename, size, sha256) VALUES ('a.png', 'image', 'a.png', 1, 'x')").run().lastInsertRowid);
  const list = (name, ...items) => {
    const p = Number(db.prepare('INSERT INTO playlists (name) VALUES (?)').run(name).lastInsertRowid);
    items.forEach((m, i) => db.prepare('INSERT INTO playlist_items (playlist_id, media_id, position) VALUES (?, ?, ?)').run(p, m, i));
    return p;
  };
  const lunch = list('Ланч', id);
  const mixed = list('Вперемешку', photo, id);
  const usual = list('Обычный', photo);
  const rule = (p, days) => db.prepare("INSERT INTO schedules (playlist_id, group_id, days, start_time, end_time) VALUES (?, 1, ?, '12:00', '16:00')").run(p, days);
  rule(usual, '1234567');
  rule(lunch, '1234567');

  const m = buildManifest(db, { name: 'Экран', group_id: 1 });
  assert.deepEqual(m.schedule.map((s) => s.days), [[1, 2, 3, 4, 5, 6, 7], [1], [2], [3], [4], [5]]);
  assert.equal(new Set(m.schedule.map((s) => s.playlistId)).size, 6);
  for (const s of m.schedule.slice(1)) {
    const [item] = m.playlists.find((p) => p.id === s.playlistId).items;
    const media = m.media.find((x) => x.id === item.mediaId);
    const file = fs.readFileSync(path.join(mediaDir, sheetFile(db, media.id).filename));
    assert.equal(crypto.createHash('sha256').update(file).digest('hex'), media.sha256);
    assert.deepEqual([media.type, media.ext, media.size, media.expiresAt], ['image', '.png', file.length, null]);
    assert.equal(file.subarray(1, 4).toString(), 'PNG');
  }
  assert.equal(new Set(m.media.map((x) => x.sha256)).size, 6);

  // Свой плейлист экрана: в выходные меню пропускается, фото остаётся.
  const own = buildManifest(db, { name: 'Экран', playlist_id: mixed });
  assert.deepEqual(own.schedule.map((s) => own.playlists.find((p) => p.id === s.playlistId).items.length), [2, 2, 2, 2, 2, 1, 1]);

  backupClient(dir, path.join(dir, 'copy'));
  assert.equal(fs.readdirSync(path.join(dir, 'copy', 'media')).length, 5, 'в копию попадают картинки всех дней');
});

test('обновление: перерисовка только при изменениях, при ошибке остаётся прежнее меню', async (t) => {
  const { mediaDir, db, google, clock, sheets } = setup(t);
  const id = await sheets.create({ url: LINK }, { name: 'Ланч', folderId: null });
  const before = sheets.files(id);
  await sheets.refreshAll();
  assert.deepEqual(sheets.files(id), before);

  google.type = 'text/html'; // Google показал страницу входа
  await sheets.refreshAll();
  assert.match(sheets.list().get(id).error, /закрыта/);
  assert.deepEqual(sheets.files(id), before);

  Object.assign(google, { type: 'text/csv', csv: ',,\n' }); // таблицу очистили перед заполнением
  await sheets.refreshAll();
  assert.match(sheets.list().get(id).error, /не нашлось блюд/);
  assert.deepEqual(sheets.files(id), before);

  google.csv = CSV.replace('Щи', 'Борщ');
  await sheets.refreshAll();
  assert.equal(sheets.list().get(id).error, null);
  assert.equal(fs.readdirSync(mediaDir).length, 5, 'старые картинки удалены');
  assert.ok(before.every((f) => !sheets.files(id).includes(f)));

  clock.now = new Date(2026, 11, 21, 8); // понедельник следующей недели, таблицу ещё не заполнили
  assert.equal(sheets.list().get(id).old, true);
});

test('прошедшая неделя скрывается, если так выбрано', async (t) => {
  const { db, sheets, clock } = setup(t);
  // Манифест сверяется с настоящими часами, поэтому неделя берётся от сегодняшнего дня.
  const range = (d) => `${d.getDate()}.${d.getMonth() + 1}-${d.getDate()}.${d.getMonth() + 1}`;
  const today = new Date();
  clock.now = today;
  const ago = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 8);
  const p = Number(db.prepare("INSERT INTO playlists (name) VALUES ('p')").run().lastInsertRowid);
  const show = async (from, hideOld) => {
    t.mock.method(globalThis, 'fetch', async () => new Response(CSV.replace('14.12-18.12', range(from)), { headers: { 'content-type': 'text/csv' } }));
    await sheets.refreshAll();
    db.prepare('UPDATE sheets SET hide_old = ?').run(hideOld);
    return buildManifest(db, { name: 'Экран', playlist_id: p });
  };
  const id = await sheets.create({ url: LINK }, { name: 'Ланч', folderId: null });
  db.prepare('INSERT INTO playlist_items (playlist_id, media_id, position) VALUES (?, ?, 0)').run(p, id);
  assert.equal((await show(ago, 0)).schedule.length, 5);
  assert.equal((await show(ago, 1)).schedule.length, 0);
  const current = await show(today, 1);
  assert.equal(current.schedule.length, 5);
  assert.ok(current.media.every((m) => m.expiresAt > today.toISOString()), 'плеер скроет меню вовремя и без связи');
});

test('шаблон: настоящий xlsx, а его лист «Меню» читается как меню на пн–пт этой недели', async () => {
  const read = async (now) => {
    const file = await menuTemplate(now);
    assert.equal(file.readUInt32LE(0), 0x04034b50);
    // Архив без сжатия: лист виден в файле как текст.
    const xml = file.toString('utf8').match(/<sheetData>.*?<\/sheetData>/)[0];
    const csv = [...xml.matchAll(/<row .*?<\/row>/g)]
      .map(([r]) => [...r.matchAll(/<c [^>]*?(?:\/>|>.*?<\/c>)/g)].map(([c]) => `"${c.match(/<t>(.*?)<\/t>/)?.[1] ?? ''}"`).join(','))
      .join('\n');
    return parseMenu(csv, now);
  };
  const m = await read(wed);
  assert.equal(m.week, '14.12-18.12');
  assert.deepEqual(Object.keys(m.days), ['1', '2', '3', '4', '5']);
  assert.deepEqual(m.days[1], { dishes: ['Винегрет', 'Борщ со сметаной', 'Котлета по-домашнему', 'Картофельное пюре'], extras: ['Напиток: морс / компот', 'Хлеб'] });
  assert.equal((await read(new Date(2026, 11, 27))).week, '28.12-01.01', 'в воскресенье — уже следующая неделя');
});
