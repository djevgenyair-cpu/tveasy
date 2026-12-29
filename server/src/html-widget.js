import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { tx } from './db.js';

/**
 * Свой HTML-код на экране.
 *
 * В библиотеке это запись media с mime = text/html, в плейлисте — обычный элемент с длительностью. Сервер
 * собирает из кода готовую страницу и отдаёт её плееру как файл, поэтому показ работает и без связи (кроме
 * того, что сам код берёт из интернета). Та же страница показывается в окне просмотра.
 */

export const HTML_MIME = 'text/html';
/** Тип медиа для плеера и админки: в колонке media.type у HTML-кода остаётся image. */
export const mediaType = (m = 'media') => `CASE WHEN ${m}.mime = '${HTML_MIME}' THEN 'html' ELSE ${m}.type END`;

const PAGE_VERSION = 2; // увеличить, если меняется page(): страницы пересоберутся при запуске сервера
export const MAX_CODE = 1024 * 1024;
const ZOOMS = [50, 75, 100, 125, 150, 200, 300, 400];

const fail = (message) => Object.assign(new Error(message), { html: true });

function parse(body) {
  const code = String(body?.code ?? '');
  if (!code.trim()) throw fail('Вставьте HTML-код');
  if (Buffer.byteLength(code) > MAX_CODE) throw fail('Код больше 1 МБ. Загрузите картинки в интернет и вставьте на них ссылки');
  return {
    code,
    background: /^#[0-9a-f]{6}$/i.test(body.background ?? '') ? body.background.toLowerCase() : '#000000',
    zoom: ZOOMS.includes(Number(body.zoom)) ? Number(body.zoom) : 100,
    center: body.center ? 1 : 0,
  };
}

const attr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
const isDark = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  return r * 0.299 + g * 0.587 + b * 0.114 < 140;
};

/** Фрагмент (код виджета с чужого сайта) дополняем до страницы, готовую страницу не меняем. */
function innerDocument({ code, background, center }) {
  if (/<!doctype|<html[\s>]|<body[\s>]/i.test(code)) return code;
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><style>
html,body{margin:0;height:100%}
body{color:${isDark(background) ? '#fff' : '#111'};font:32px/1.35 system-ui,sans-serif${center ? ';display:flex;align-items:center;justify-content:center' : ''}}
</style></head><body>${center ? `<div>${code}</div>` : code}</body></html>`;
}

const LITE = `<script>(function(){
try{Object.defineProperty(window,'devicePixelRatio',{configurable:true,get:function(){return 2/3}})}catch(e){}
var raf=window.requestAnimationFrame.bind(window),calls=new Map(),now=new Map(),id=0,last=-1e9,on=false;
function tick(t){if(t-last<29)return raf(tick);last=t;on=false;now=calls;calls=new Map();
now.forEach(function(f){try{f(t)}catch(e){setTimeout(function(){throw e})}})}
window.requestAnimationFrame=function(f){calls.set(++id,f);if(!on){on=true;raf(tick)}return id};
window.cancelAnimationFrame=function(i){calls.delete(i);now.delete(i)};
})()</script><style>*,*::before,*::after{-webkit-backdrop-filter:none!important;backdrop-filter:none!important}</style>`;

/**
 * Страница для экрана. Код живёт во вложенном окне, у которого короткая сторона всегда 1080 точек (с поправкой
 * на масштаб): на телевизоре, планшете и в окне просмотра он выглядит одинаково. sandbox не даёт коду увести
 * экран на другой сайт или остановить показ окном alert. Прозрачный слой сверху прячет указатель мыши и
 * не пропускает касания. Раз в полчаса и при появлении сети код загружается заново.
 *
 * Плеер на слабой приставке открывает страницу с ?lite: код получает LITE раньше своих скриптов. Кадров не больше
 * 30 в секунду, для canvas экран выглядит как 720p, размытие фона под элементами выключено.
 */
export function page(w) {
  return `<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TVEasy</title>
<style>html,body{margin:0;height:100%;overflow:hidden;background:${w.background}}
iframe{position:absolute;left:0;top:0;border:0;transform-origin:0 0}
div{position:absolute;inset:0;cursor:none}</style></head>
<body><iframe sandbox="allow-scripts allow-same-origin allow-forms" allow="autoplay; encrypted-media" srcdoc="${attr(innerDocument(w))}"></iframe><div></div>
<script>(function(){
var f=document.querySelector('iframe');
function fit(){var w=innerWidth,h=innerHeight,s=Math.min(w,h)/1080*${w.zoom / 100};if(!s)return;f.style.width=Math.ceil(w/s)+'px';f.style.height=Math.ceil(h/s)+'px';f.style.transform='scale('+s+')'}
function load(){f.srcdoc=f.getAttribute('srcdoc')}
if(/[?&]lite/.test(location.search))f.srcdoc=f.getAttribute('srcdoc').replace(/^(\\s|<\\!--[^]*?-->)*(<!doctype[^>]*>)?/i,function(m){return m+${JSON.stringify(LITE).replace(/</g, '\\u003c')}});
addEventListener('resize',fit);addEventListener('online',load);setInterval(load,1800000);fit()
})()</script></body></html>
`;
}

export function createHtmlWidgets({ db, mediaDir }) {
  const get = (id) => db.prepare('SELECT * FROM html_widgets WHERE media_id = ?').get(id);
  const drop = (name) => fs.rmSync(path.join(mediaDir, name), { force: true });

  /** Пишет страницу в новый файл: прежний ещё могут скачивать экраны, а имя входит в запись media. */
  function write(w) {
    const data = Buffer.from(page(w));
    const filename = `${crypto.randomUUID()}.html`;
    fs.writeFileSync(path.join(mediaDir, filename), data);
    return { filename, size: data.length, sha256: crypto.createHash('sha256').update(data).digest('hex') };
  }

  function saving(w, fn) {
    const file = write(w);
    try {
      return tx(db, () => fn(file));
    } catch (e) {
      drop(file.filename);
      throw e;
    }
  }

  function replace(id, w, name) {
    const old = db.prepare('SELECT name, filename FROM media WHERE id = ?').get(id);
    saving(w, (f) => {
      db.prepare('UPDATE media SET name = ?, filename = ?, size = ?, sha256 = ? WHERE id = ?').run(name ?? old.name, f.filename, f.size, f.sha256, id);
      db.prepare('UPDATE html_widgets SET code = ?, background = ?, zoom = ?, center = ?, page_version = ? WHERE media_id = ?')
        .run(w.code, w.background, w.zoom, w.center, PAGE_VERSION, id);
    });
    drop(old.filename);
  }

  // После обновления сервера страницы собираются заново, если изменился их вид.
  for (const w of db.prepare('SELECT * FROM html_widgets WHERE page_version != ?').all(PAGE_VERSION)) replace(w.media_id, w);

  return {
    has: (id) => !!get(id),

    get(id) {
      const w = get(id);
      return w && { code: w.code, background: w.background, zoom: w.zoom, center: !!w.center };
    },

    /** Подключённые экраны, где плеер ещё не умеет показывать HTML и пропустит такой элемент. */
    oldScreens: () => db.prepare('SELECT name, features FROM displays WHERE paired = 1 ORDER BY name').all()
      .filter((d) => !String(d.features ?? '').split(' ').includes('html')).map((d) => d.name ?? 'без имени'),

    preview: (body) => page(parse(body)),

    /** Размер будущего файла — для проверки места на облачном сервере. */
    size: (body) => Buffer.byteLength(page(parse(body))),

    create(body, { name, folderId }) {
      const w = parse(body);
      return saving(w, (f) => {
        const id = Number(db.prepare("INSERT INTO media (name, type, filename, mime, size, sha256, folder_id) VALUES (?, 'image', ?, ?, ?, ?, ?)")
          .run(name, f.filename, HTML_MIME, f.size, f.sha256, folderId).lastInsertRowid);
        db.prepare('INSERT INTO html_widgets (media_id, code, background, zoom, center, page_version) VALUES (?, ?, ?, ?, ?, ?)')
          .run(id, w.code, w.background, w.zoom, w.center, PAGE_VERSION);
        return id;
      });
    },

    update: (id, body, name) => replace(id, parse(body), name),
  };
}
