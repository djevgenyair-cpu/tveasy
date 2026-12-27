import fs from 'node:fs';
import { createRequire } from 'node:module';
import { Resvg, initWasm } from '@resvg/resvg-wasm';

/** Картинка с меню на один день. Рисует сервер, поэтому плееру она — обычное изображение. */

const DAY_FULL = ['', 'Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];
export const THEMES = {
  dark: { bg: '#17211c', text: '#ffffff', soft: '#b3c2ba', panel: '#f0b93a', panelText: '#17211c' },
  light: { bg: '#ffffff', text: '#16231c', soft: '#55665d', panel: '#1f5a3d', panelText: '#ffffff' },
};

let ready = null;
const load = () => (ready ??= (async () => {
  await initWasm(fs.readFileSync(createRequire(import.meta.url).resolve('@resvg/resvg-wasm/index_bg.wasm')));
  return ['Regular', 'Bold'].map((w) => fs.readFileSync(new URL(`./fonts/GolosText-${w}.ttf`, import.meta.url)));
})());

const esc = (s) => s.replace(/[\u0000-\u001f]/g, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
export const text = (s, x, y, size, fill, bold, attrs = '') =>
  `<text x="${x}" y="${y}" font-family="Golos Text" font-weight="${bold ? 700 : 400}" font-size="${size}" fill="${fill}"${attrs}>${esc(s)}</text>`;

const widths = new Map(); // ширина слова при размере 100: переносы и подбор размера считаются по ней
const SPACE = 27;
const words = (s) => s.split(/(?<!(?:^| )\S{1,2}) /); // «со», «в» и «/» не остаются в конце строки

/** Холст W×H: рисование строк и расчёт переносов. */
export async function createCanvas(W, H) {
  const fonts = await load();
  const make = (body) => new Resvg(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${body}</svg>`, {
    font: { fontBuffers: fonts, defaultFontFamily: 'Golos Text' },
  });
  const wordWidth = (word, bold) => {
    const k = `${bold}${word}`;
    if (!widths.has(k)) {
      const r = make(text(word, 0, 100, 100, '#000', bold));
      const box = r.getBBox();
      if (widths.size > 20_000) widths.clear();
      widths.set(k, box ? box.x + box.width : 0);
      box?.free();
      r.free();
    }
    return widths.get(k);
  };
  return {
    /** Ширина строки. */
    measure: (s, size, bold) => ((s.split(' ').reduce((n, w) => n + wordWidth(w, bold), 0) + SPACE * (s.split(' ').length - 1)) * size) / 100,
    wrap(s, size, max, bold) {
      const lines = [];
      let width = Infinity;
      for (const word of words(s)) {
        const w = (wordWidth(word, bold) * size) / 100;
        if (width + (SPACE * size) / 100 + w <= max) {
          lines[lines.length - 1] += ` ${word}`;
          width += (SPACE * size) / 100 + w;
        } else {
          lines.push(word);
          width = w;
        }
      }
      return { lines, fits: words(s).every((word) => (wordWidth(word, bold) * size) / 100 <= max) };
    },
    png(body) {
      const r = make(body);
      const image = r.render();
      const png = Buffer.from(image.asPng());
      image.free();
      r.free();
      return png;
    },
  };
}

export async function renderMenu({ day, dishes, extras, title, note, orientation, theme }) {
  const c = THEMES[theme] ?? THEMES.dark;
  const portrait = orientation === 'portrait';
  const [W, H] = portrait ? [1080, 1920] : [1920, 1080];
  const { wrap, png } = await createCanvas(W, H);

  /** Самый крупный размер, при котором абзацы помещаются в прямоугольник. */
  const fit = (paragraphs, { width, height, max, min, bold, gap }) => {
    for (let size = max; ; size -= 2) {
      const blocks = paragraphs.map((p) => wrap(p, size, width, bold));
      const total = blocks.reduce((n, b) => n + b.lines.length * size * 1.16, 0) + gap * size * (blocks.length - 1);
      if (size <= min || (total <= height && blocks.every((b) => b.fits))) return { size, blocks, total, gap: gap * size, bold };
    }
  };
  const draw = (f, x, top, fill) => {
    let y = top;
    return f.blocks.map((b, i) => {
      if (i) y += f.gap;
      return b.lines.map((l) => {
        y += f.size * 1.16;
        return text(l, x, y - f.size * 0.3, f.size, fill, f.bold);
      }).join('');
    }).join('');
  };

  const pad = portrait ? 80 : 90;
  const panel = portrait ? { w: W, h: 470 } : { w: 640, h: H };
  const area = portrait
    ? { x: pad, y: panel.h + 90, w: W - 2 * pad, h: H - panel.h - 90 - pad }
    : { x: panel.w + 100, y: pad, w: W - panel.w - 100 - pad, h: H - 2 * pad };

  const inner = panel.w - 2 * (portrait ? pad : 64);
  const px = portrait ? pad : 64;
  const head = title ? fit([title], { width: inner, height: portrait ? 90 : 260, max: 64, min: 24, bold: false, gap: 0 }) : null;
  const name = fit([DAY_FULL[day]], { width: inner, height: 170, max: portrait ? 132 : 104, min: 40, bold: true, gap: 0 });
  const foot = note ? fit([note], { width: inner, height: portrait ? 90 : 220, max: 46, min: 22, bold: false, gap: 0 }) : null;
  const bottom = panel.h - (portrait ? 64 : pad);
  const footTop = bottom - (foot ? foot.total : 0);

  const more = extras.length ? fit(extras, { width: area.w, height: area.h * 0.25, max: portrait ? 44 : 42, min: 18, bold: false, gap: 0.2 }) : null;
  const dishArea = area.h - (more ? more.total + 60 : 0);
  const list = fit(dishes, { width: area.w, height: dishArea, max: portrait ? 92 : 88, min: 20, bold: true, gap: 0.62 });

  return png([
    `<rect width="${W}" height="${H}" fill="${c.bg}"/><rect width="${panel.w}" height="${panel.h}" fill="${c.panel}"/>`,
    head ? draw(head, px, portrait ? 64 : pad, c.panelText) : '',
    draw(name, px, footTop - name.total - (foot ? 14 : 0), c.panelText),
    foot ? draw(foot, px, footTop, c.panelText) : '',
    draw(list, area.x, portrait ? area.y : area.y + Math.max(0, (dishArea - list.total) / 2), c.text),
    more ? draw(more, area.x, area.y + area.h - more.total, c.soft) : '',
  ].join(''));
}
