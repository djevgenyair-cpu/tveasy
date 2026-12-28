import { THEMES, createCanvas, text } from './menu-image.js';

/** Полное меню с разделами и ценами: одна или несколько страниц, каждая — обычная картинка для плеера. */

const MAX_PAGES = 9; // столько номеров у одного меню в манифесте, см. dayId в sheets.js
const READABLE = 34; // мельче блюда не рисуются: вместо этого добавляется страница
const SMALLEST = 24; // только если меню не уместилось и в MAX_PAGES страниц
const LONGEST_WORD = 20;

const chop = (s) => s.replace(new RegExp(`\\S{${LONGEST_WORD}}(?=\\S)`, 'g'), '$& ');

/** → { pages: число страниц, render(i) → PNG страницы i (с нуля) } */
export async function layoutPriceMenu({ sections, title, note, orientation, theme }) {
  const c = THEMES[theme] ?? THEMES.dark;
  const accent = c.panel;
  const portrait = orientation === 'portrait';
  const [W, H] = portrait ? [1080, 1920] : [1920, 1080];
  const { wrap, measure, png } = await createCanvas(W, H);

  const pad = portrait ? 72 : 90;
  const band = title || note ? (portrait ? 170 : 140) : 0;
  const top = band + (band ? 56 : 72);
  const height = H - top - 84; // внизу место для точек с номером страницы
  const dishes = sections.reduce((n, s) => n + s.dishes.length, 0);
  const cols = !portrait && (sections.length > 1 || dishes > 6) ? 2 : 1;
  const gutter = 110;
  const width = (W - 2 * pad - gutter * (cols - 1)) / cols;

  /** Блоки меню при размере шрифта size: у каждого высота и функция рисования. */
  const build = (size) => {
    const small = size * 0.7;
    let fits = true;
    const block = (h, draw) => ({ h, draw });
    const list = sections.map((s) => {
      const headSize = size * 1.25;
      const head = s.name ? wrap(chop(s.name), headSize, width, true) : null;
      if (head && !head.fits) fits = false;
      return {
        head: head && block(head.lines.length * headSize * 1.2 + size * 0.45, (x, y) => head.lines
          .map((l, i) => text(l, x, y + headSize * (0.95 + i * 1.2), headSize, accent, true)).join('')),
        items: s.dishes.map((d) => {
          const priceWidth = d.price ? measure(d.price, size, true) : 0;
          const room = width - (priceWidth ? priceWidth + size : 0);
          const name = wrap(chop(d.name), size, room, true);
          const more = [d.weight, d.about].filter(Boolean).join(' · ');
          const about = more ? wrap(chop(more), small, Math.min(room, width * 0.86), false) : { lines: [], fits: true };
          if (!name.fits || !about.fits) fits = false;
          const nameH = name.lines.length * size * 1.18;
          return block(nameH + about.lines.length * small * 1.28, (x, y) => {
            const base = y + size * (0.92 + (name.lines.length - 1) * 1.18);
            const from = x + measure(name.lines.at(-1), size, true) + size * 0.4;
            const to = x + width - priceWidth - size * 0.4;
            return [
              ...name.lines.map((l, i) => text(l, x, y + size * (0.92 + i * 1.18), size, c.text, true)),
              ...about.lines.map((l, i) => text(l, x, y + nameH + small * (0.92 + i * 1.28), small, c.soft, false)),
              d.price ? text(d.price, x + width, base, size, c.text, true, ' text-anchor="end"') : '',
              // Отточие ведёт взгляд от блюда к цене.
              d.price && to - from > size ? `<path d="M${from} ${base - 2}H${to}" stroke="${c.soft}" stroke-opacity=".6" stroke-width="3" stroke-linecap="round" stroke-dasharray="0 11"/>` : '',
            ].join('');
          });
        }),
      };
    });
    return { size, list, fits };
  };

  /**
   * Раскладывает блоки по колонкам высотой h: [[{ y, block }]], или null, если что-то не помещается.
   * whole — раздел, который влезает в колонку целиком, не разрывается. У продолжения раздела заголовок повторяется.
   */
  const flow = ({ size, list }, h, whole) => {
    const gap = size * 0.55;
    const columns = [];
    let y = Infinity;
    const next = () => { columns.push([]); y = 0; };
    const put = (block) => { columns.at(-1).push({ y, block }); y += block.h; };
    for (const { head, items } of list) {
      const headH = head?.h ?? 0;
      const need = (n) => headH + items.slice(0, n).reduce((sum, b) => sum + b.h, 0) + gap * (Math.min(n, items.length) - 1);
      if (items.some((b) => headH + b.h > h)) return null;
      const before = y ? size * (head ? 1.15 : 0.55) : 0;
      // Заголовок не остаётся внизу колонки с одним блюдом, если в разделе их больше.
      const together = whole && need(items.length) <= h ? items.length : need(2) <= h ? 2 : 1;
      if (y + before + need(together) > h) next();
      else y += before;
      if (head) put(head);
      items.forEach((b, i) => {
        if (i && y + gap + b.h > h) {
          next();
          if (head) put(head);
        } else if (i) y += gap;
        put(b);
      });
    }
    return columns;
  };

  /** Самый крупный шрифт, при котором страниц столько же, сколько при самом мелком из разрешённых. */
  const choose = (min, whole) => {
    const pagesAt = (b) => Math.ceil((flow(b, height, whole)?.length ?? Infinity) / cols);
    const smallest = build(min);
    const pages = pagesAt(smallest);
    for (let size = cols === 2 ? 60 : 84; size > min; size -= 1) {
      const b = build(size);
      if (b.fits && pagesAt(b) <= pages) return { ...b, pages, whole };
    }
    return { ...smallest, pages, whole };
  };

  let best;
  for (let min = READABLE; ; min -= 2) {
    const split = choose(min, false);
    const whole = choose(min, true);
    best = whole.pages <= split.pages && whole.size >= split.size * 0.85 ? whole : split;
    if (best.pages <= MAX_PAGES || min <= SMALLEST) break;
  }

  if (best.pages > MAX_PAGES) {
    throw Object.assign(new Error('Меню слишком длинное для одного экрана. Разнесите его по листам таблицы и добавьте каждый лист отдельно'), { sheet: true });
  }

  // Колонки выравниваются по высоте: ищем наименьшую, при которой страниц не становится больше.
  let columns = flow(best, height, best.whole);
  const slots = best.pages * cols;
  for (let low = 0, high = height; high - low > 4;) {
    const mid = (low + high) / 2;
    const f = flow(best, mid, best.whole);
    if (f && f.length <= slots) { columns = f; high = mid; } else low = mid;
  }
  const pages = Math.ceil(columns.length / cols);

  let header = '';
  if (band) {
    const mid = band / 2;
    const fitted = (s, size, max, bold) => Math.min(size, (size * max) / measure(s, size, bold));
    const full = W - 2 * pad;
    const noteSize = note ? fitted(note, 38, title ? full * 0.45 : full, false) : 0;
    const noteWidth = note ? measure(note, noteSize, false) + 60 : 0;
    const titleSize = title ? fitted(title, portrait ? 80 : 72, full - noteWidth, true) : 0;
    header = [
      `<rect width="${W}" height="${band}" fill="${c.panel}"/>`,
      title ? text(title, pad, mid + titleSize * 0.35, titleSize, c.panelText, true) : '',
      note ? text(note, title ? W - pad : pad, mid + noteSize * 0.35, noteSize, c.panelText, false, title ? ' text-anchor="end"' : '') : '',
    ].join('');
  }

  return {
    pages,
    render: (page) => png([
      `<rect width="${W}" height="${H}" fill="${c.bg}"/>`,
      header,
      ...columns.slice(page * cols, (page + 1) * cols)
        .flatMap((col, i) => col.map(({ y, block }) => block.draw(pad + i * (width + gutter), top + y))),
      ...(pages > 1 ? Array.from({ length: pages }, (_, i) =>
        `<circle cx="${W / 2 + (i - (pages - 1) / 2) * 34}" cy="${H - 40}" r="8" fill="${i === page ? accent : c.soft}" fill-opacity="${i === page ? 1 : 0.4}"/>`) : []),
    ].join('')),
  };
}
