import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { openDb } from '../src/db.js';
import { createExcess, GRACE_DAYS } from '../src/excess.js';
import { page } from '../src/html-widget.js';
import { buildManifest } from '../src/manifest.js';

const display = (db) => db.prepare('SELECT * FROM displays WHERE id = 1').get();
function setup() {
  const db = openDb(':memory:');
  db.prepare("INSERT INTO displays (id, name, token, paired) VALUES (1, 'Зал', 't', 1)").run();
  return db;
}

test('отметка «слабая приставка» доходит до плеера и не перезапускает показ', () => {
  const db = setup();
  const before = buildManifest(db, display(db));
  db.exec('UPDATE displays SET lite = 1');
  const after = buildManifest(db, display(db));
  assert.deepEqual([before.lite, after.lite], [false, true]);
  assert.equal(after.version, before.version);
});

test('облегчённый показ включается и у экрана с остановленными обновлениями', () => {
  const db = setup();
  let at = 0;
  const excess = createExcess({ db, license: { maxDisplays: 0 }, now: () => at });
  const show = () => excess.manifest(display(db), () => buildManifest(db, display(db)));
  show();
  at = (GRACE_DAYS + 1) * 86_400_000;
  show();
  db.exec('UPDATE displays SET lite = 1');
  assert.equal(show().lite, true);
});

/** Выполняет скрипт внешней страницы и возвращает код, который получит вложенное окно. */
function inner(code, search) {
  const html = page({ code, background: '#000000', zoom: 100, center: 0 });
  const script = html.match(/<script>([^]*)<\/script>/)[1];
  let srcdoc = html.match(/srcdoc="([^"]*)"/)[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  const frame = { style: {}, getAttribute: () => srcdoc, set srcdoc(v) { srcdoc = v; } };
  vm.runInNewContext(script, {
    document: { querySelector: () => frame }, location: { search }, innerWidth: 1920, innerHeight: 1080,
    addEventListener() {}, setInterval() {},
  });
  return srcdoc;
}

test('HTML-код: облегчение вставляется после doctype и только с ?lite', () => {
  const full = '<!-- моё -->\n<!DOCTYPE html><html><body><canvas></canvas></body></html>';
  assert.equal(inner(full, ''), full);
  const lite = inner(full, '?lite');
  assert.match(lite, /^<!-- моё -->\n<!DOCTYPE html><script>[^]*devicePixelRatio[^]*<\/script><style>/);
  assert.ok(lite.endsWith('<html><body><canvas></canvas></body></html>'));
  assert.match(inner('<b>x</b>', '?lite'), /^<!doctype html><script>/);
  assert.match(inner('<body>x</body>', '?lite'), /^<script>/);
});

test('HTML-код: на слабой приставке не больше 30 кадров в секунду, отмена работает', () => {
  const shim = inner('<b>x</b>', '?lite').match(/<script>([^]*?)<\/script>/)[1];
  let queue = [];
  const window = { requestAnimationFrame: (f) => queue.push(f) };
  vm.runInNewContext(shim, { window, setTimeout });
  let frames = 0;
  let cancelled = 0;
  const draw = () => { frames++; window.requestAnimationFrame(draw); };
  window.requestAnimationFrame(draw);
  window.cancelAnimationFrame(window.requestAnimationFrame(() => cancelled++));
  for (let i = 0; i < 60; i++) { const q = queue; queue = []; q.forEach((f) => f(i * 1000 / 60)); }
  assert.equal(frames, 30);
  assert.equal(cancelled, 0);
  assert.ok(window.devicePixelRatio < 1);
});
