import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backupClient } from '../src/cloud-backup.js';
import { openDb } from '../src/db.js';
import { buildManifest } from '../src/manifest.js';
import { formatPrice, parseMenu, parsePriceMenu } from '../src/menu-parse.js';
import { menuTemplate, priceTemplate } from '../src/menu-template.js';
import { layoutPriceMenu } from '../src/price-menu-image.js';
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

/** Первый лист шаблона как CSV. Архив без сжатия: лист виден в файле как текст. */
function templateCsv(file) {
  assert.equal(file.readUInt32LE(0), 0x04034b50);
  const xml = file.toString('utf8').match(/<sheetData>.*?<\/sheetData>/)[0];
  return [...xml.matchAll(/<row .*?<\/row>/g)]
    .map(([r]) => [...r.matchAll(/<c [^>]*?(?:\/>|>.*?<\/c>)/g)].map(([c]) => `"${c.match(/<[tv]>(.*?)<\/[tv]>/)?.[1] ?? ''}"`).join(','))
    .join('\n');
}

test('шаблон: настоящий xlsx, а его лист «Меню» читается как меню на пн–пт этой недели', async () => {
  const read = async (now) => parseMenu(templateCsv(await menuTemplate(now)), now);
  const m = await read(wed);
  assert.equal(m.week, '14.12-18.12');
  assert.deepEqual(Object.keys(m.days), ['1', '2', '3', '4', '5']);
  assert.deepEqual(m.days[1], { dishes: ['Винегрет', 'Борщ со сметаной', 'Котлета по-домашнему', 'Картофельное пюре'], extras: ['Напиток: морс / компот', 'Хлеб'] });
  assert.equal((await read(new Date(2026, 11, 27))).week, '28.12-01.01', 'в воскресенье — уже следующая неделя');
});

const flat = (m) => m.sections.map((s) => [s.name, ...s.dishes.map((d) => [d.name, d.weight, d.about, d.price].filter(Boolean).join('|'))]);

test('меню с ценами: столбцы по заголовкам, разделы и «стоп»', () => {
  const nb = '\u00a0';
  const m = parsePriceMenu([
    'Наше кафе,,,,,',
    'Цена,Блюдо,Раздел,Описание,"Вес, г",Стоп',
    '340,Сырники,Завтраки,"творог, ягоды",220,',
    '210,Каша,,-,250,стоп',
    '"1200,00 ₽",Стейк,Горячее,,"300/50",FALSE',
    '150,Морс,Напитки,,300 мл,TRUE',
    ',Хлеб,Завтраки,,,',
  ].join('\n'));
  assert.deepEqual(flat(m), [['Завтраки', `Сырники|220${nb}г|творог, ягоды|340${nb}₽`, 'Хлеб'], ['Горячее', `Стейк|300/50${nb}г|1${nb}200${nb}₽`]]);
  assert.deepEqual([m.count, m.stopped], [3, 2]);

  // Раздел отдельной строкой, несколько цен, объём в мл.
  const bar = parsePriceMenu('Название,Объём,Цена 1,Цена 2\nКофе,,,\nКапучино,250/400,190,250\nЧай,,,\nЗелёный,500,280,\n');
  assert.deepEqual(flat(bar), [['Кофе', `Капучино|250/400${nb}мл|190${nb}₽ / 250${nb}₽`], ['Чай', `Зелёный|500${nb}мл|280${nb}₽`]]);

  // Без заголовков: блюдо и цена.
  assert.deepEqual(flat(parsePriceMenu('Супы,\nБорщ,320\nЩи,стоп\nУха,от 300\n')), [['Супы', `Борщ|320${nb}₽`, `Уха|от 300${nb}₽`]]);
  assert.deepEqual(parsePriceMenu('').sections, []);
  assert.deepEqual(parsePriceMenu(CSV).sections, [], 'меню на неделю не принимается за меню с ценами');
});

test('меню с ценами: вид цены', () => {
  const show = (s) => formatPrice(s).replaceAll('\u00a0', ' ');
  for (const [from, to] of [['250', '250 ₽'], ['р.250,00', '250 ₽'], ['1 200,00 ₽', '1 200 ₽'], ['12500', '12 500 ₽'], ['99,50', '99,50 ₽'],
    ['190 / 250', '190 / 250 ₽'], ['900 руб/кг', '900 ₽/кг'], ['250р', '250 ₽'], ['$5', '$5'], ['по весу', 'по весу'], ['-', '']]) {
    assert.equal(show(from), to, from);
  }
});

test('меню с ценами: шаблон читается, большое меню делится на страницы', async () => {
  const m = parsePriceMenu(templateCsv(await priceTemplate(wed)));
  assert.deepEqual(m.sections.map((s) => s.name), ['Завтраки', 'Салаты', 'Супы', 'Горячее', 'Десерты', 'Напитки']);
  assert.equal(m.count, 12);
  const pages = async (sections, orientation) => (await layoutPriceMenu({ sections, title: 'Меню', note: '', orientation, theme: 'dark' })).pages;
  assert.equal(await pages(m.sections, 'landscape'), 1);
  assert.equal(await pages(m.sections, 'portrait'), 1);
  const many = (n) => [{ name: 'Кухня', dishes: Array.from({ length: n }, (_, i) => ({ name: `Блюдо ${i}`, about: 'состав', weight: '', price: '100 ₽' })) }];
  assert.ok(await pages(many(60), 'landscape') > 1);
  await assert.rejects(pages(many(400), 'landscape'), { sheet: true });
  const word = 'Ы'.repeat(120);
  assert.equal(await pages([{ name: word, dishes: [{ name: word, about: word, weight: '', price: '1 ₽' }] }], 'portrait'), 1);
});

test('меню с ценами в манифесте: страницы подряд, без деления по дням; «стоп» убирает блюдо', async (t) => {
  const { dir, mediaDir, db, google, sheets } = setup(t);
  const table = (n, stop = '') => ['Раздел,Блюдо,Цена,Стоп', ...Array.from({ length: n }, (_, i) => `Кухня,Блюдо ${i},100,${i ? '' : stop}`)].join('\n');
  google.csv = table(60);
  const id = await sheets.create({ kind: 'price', url: LINK, title: 'Меню' }, { name: 'Меню', folderId: null });
  const info = sheets.list().get(id);
  assert.equal(info.kind, 'price');
  assert.ok(info.days.length > 1);
  assert.equal(info.today, 1);

  const p = Number(db.prepare("INSERT INTO playlists (name) VALUES ('p')").run().lastInsertRowid);
  const add = (m, pos) => db.prepare('INSERT INTO playlist_items (playlist_id, media_id, position, duration) VALUES (?, ?, ?, 15)').run(p, m, pos);
  add(id, 0);
  const manifest = () => buildManifest(db, { name: 'Экран', playlist_id: p });
  const m = manifest();
  assert.deepEqual(m.schedule.map((s) => [s.playlistId, s.days.length]), [[p, 7]]);
  assert.equal(m.playlists[0].items.length, info.days.length);
  assert.ok(m.playlists[0].items.every((i) => i.duration === 15));
  for (const x of m.media) {
    const file = fs.readFileSync(path.join(mediaDir, sheetFile(db, x.id).filename));
    assert.equal(crypto.createHash('sha256').update(file).digest('hex'), x.sha256);
  }
  assert.deepEqual(sheets.downloads(id).map((f) => f.name), info.days.map((d) => `Меню ${d}.png`));
  backupClient(dir, path.join(dir, 'copy'));
  assert.equal(fs.readdirSync(path.join(dir, 'copy', 'media')).length, info.days.length);

  google.csv = table(60, 'стоп');
  await sheets.refreshAll();
  assert.notEqual(manifest().version, m.version);
  google.csv = table(1, 'стоп');
  await sheets.refreshAll();
  assert.match(sheets.list().get(id).error, /отмечены «стоп»/);

  // Рядом с меню на неделю: оно делится по дням, страницы меню с ценами есть в каждом.
  google.csv = CSV;
  add(await sheets.create({ url: `${LINK}#gid=7` }, { name: 'Ланч', folderId: null }), 1);
  const both = manifest();
  const n = info.days.length;
  assert.deepEqual(both.schedule.map((s) => both.playlists.find((x) => x.id === s.playlistId).items.length), [n + 1, n + 1, n + 1, n + 1, n + 1, n, n]);
});
