/**
 * Виджет «Часы и погода»: рисует кадр на canvas. Нужен для просмотра в админке.
 *
 * На экране тот же вид рисует плеер (player/lib/src/weather_view.dart): числа и порядок слоёв у них одинаковые,
 * поэтому менять их нужно в обоих местах. Всё движение считается от времени t, без накопленного состояния.
 */
const TveasyWidget = (() => {
  const FONT = 'Golos, sans-serif';
  const DAYS = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
  const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  const LABELS = {
    clear: 'Ясно', partly: 'Переменная облачность', cloudy: 'Облачно', fog: 'Туман',
    rain: 'Дождь', sleet: 'Дождь со снегом', snow: 'Снег', thunder: 'Гроза',
  };
  // Небо сверху вниз. Все цвета достаточно тёмные, чтобы белый текст читался издалека.
  const SKY = {
    clear: { day: ['#1558a6', '#3f86cb', '#78b0dc'], night: ['#050b20', '#101d42', '#2b3a68'] },
    partly: { day: ['#2464a8', '#4b88c0', '#7ba9cd'], night: ['#070d21', '#152142', '#303d62'] },
    cloudy: { day: ['#4a6078', '#64798e', '#8495a5'], night: ['#0d131f', '#1c2534', '#343e4f'] },
    fog: { day: ['#626f7a', '#7b868f', '#949da4'], night: ['#12171e', '#232a33', '#3b434c'] },
    rain: { day: ['#2c3e51', '#42576b', '#5f7486'], night: ['#080d16', '#142030', '#293848'] },
    sleet: { day: ['#3a4c60', '#536779', '#73869a'], night: ['#0a101b', '#192434', '#303d4f'] },
    snow: { day: ['#46607c', '#657f99', '#8ea2b5'], night: ['#0a1224', '#1b2942', '#3a4a66'] },
    thunder: { day: ['#1b2433', '#2f3b4e', '#4b586a'], night: ['#060911', '#121926', '#272f40'] },
  };
  // Облака: непрозрачность, доля неба, цвет днём и ночью.
  const CLOUDS = {
    partly: [0.62, 0.42, '#f4f8fc', '#5d6b8c'], cloudy: [0.85, 0.7, '#c3ced8', '#46526a'],
    fog: [0.5, 0.85, '#d5dadd', '#5a636e'], rain: [0.85, 0.75, '#8b9cac', '#2e3b4e'],
    sleet: [0.8, 0.75, '#a3b2c0', '#37445a'], snow: [0.7, 0.7, '#cbd6e0', '#46557a'],
    thunder: [0.95, 0.8, '#5d6a7e', '#232c3e'],
  };

  /** Одинаковая последовательность «случайных» чисел здесь и в плеере. */
  const random = (seed) => {
    let s = seed;
    return () => (s = (s * 16807) % 2147483647) / 2147483647;
  };
  const mod = (a, n) => ((a % n) + n) % n;
  const smooth = (a, b, x) => {
    const k = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return k * k * (3 - 2 * k);
  };

  // ---------- Облака: шум, который по горизонтали повторяется без шва ----------
  const CW = 512;
  const CH = 256;
  function noise(seed) {
    const out = new Float64Array(CW * CH);
    const rnd = random(seed);
    let amp = 0.5;
    for (let cells = 4; cells <= 128; cells *= 2) {
      const rows = cells + 1;
      const grid = Array.from({ length: cells * rows }, rnd);
      for (let y = 0; y < CH; y++) {
        const gy = (y / CH) * cells;
        const y0 = Math.floor(gy);
        const fy = smooth(0, 1, gy - y0);
        for (let x = 0; x < CW; x++) {
          const gx = (x / CW) * cells;
          const x0 = Math.floor(gx);
          const fx = smooth(0, 1, gx - x0);
          const x1 = (x0 + 1) % cells;
          const a = grid[y0 * cells + x0] * (1 - fx) + grid[y0 * cells + x1] * fx;
          const b = grid[(y0 + 1) * cells + x0] * (1 - fx) + grid[(y0 + 1) * cells + x1] * fx;
          out[y * CW + x] += amp * (a * (1 - fy) + b * fy);
        }
      }
      amp /= 2;
    }
    return out;
  }
  const sprites = new Map();
  function cloudSprite(kind, night, layer) {
    const key = `${kind}/${night}/${layer}`;
    if (sprites.has(key)) return sprites.get(key);
    const [, cover, day, dark] = CLOUDS[kind];
    const c = night ? dark : day;
    const rgb = [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
    const n = noise(layer ? 7919 : 104729);
    const img = new ImageData(CW, CH);
    const edge = 0.72 - cover * 0.42;
    for (let y = 0; y < CH; y++) {
      const fade = smooth(0, 0.12, y / CH) * (1 - smooth(0.4, 0.95, y / CH));
      for (let x = 0; x < CW; x++) {
        const v = n[y * CW + x];
        const above = n[Math.max(0, y - 10) * CW + x];
        const light = 0.86 + Math.max(-0.22, Math.min(0.14, (v - above) * 1.5)); // верх облака светлее низа
        const i = (y * CW + x) * 4;
        for (let k = 0; k < 3; k++) img.data[i + k] = Math.min(255, rgb[k] * light);
        img.data[i + 3] = 255 * smooth(edge, edge + 0.2, v) * fade;
      }
    }
    const el = document.createElement('canvas');
    el.width = CW;
    el.height = CH;
    el.getContext('2d').putImageData(img, 0, 0);
    sprites.set(key, el);
    return el;
  }
  function clouds(g, W, H, t, kind, night) {
    if (!CLOUDS[kind]) return;
    const alpha = CLOUDS[kind][0];
    const u = Math.max(W, H);
    [[1.7, 0.62, -0.06, 0.006, 0.6], [1.25, 0.6, -0.02, 0.012, 1]].forEach(([w, h, y, speed, a], layer) => {
      const sw = u * w;
      const img = cloudSprite(kind, night, layer);
      const low = kind === 'fog' ? H * 0.42 : 0;
      g.globalAlpha = alpha * a;
      // Повторяющаяся заливка: отдельные картинки встык дали бы заметную полосу.
      const p = g.createPattern(img, 'repeat-x');
      p.setTransform(new DOMMatrix([sw / CW, 0, 0, (u * h) / CH, -mod(-t * speed * u - layer * 0.4 * sw, sw), H * y + low]));
      g.fillStyle = p;
      g.fillRect(0, H * y + low, W, u * h);
    });
    g.globalAlpha = 1;
  }

  // ---------- Осадки, солнце, звёзды ----------
  const glow = (g, x, y, r, stops) => {
    const f = g.createRadialGradient(x, y, 0, x, y, r);
    stops.forEach(([p, c]) => f.addColorStop(p, c));
    g.fillStyle = f;
    g.fillRect(x - r, y - r, 2 * r, 2 * r);
  };
  function sun(g, W, H, t, soft) {
    const u = Math.max(W, H);
    const x = W * 0.8;
    const y = H * 0.1;
    const k = 1 + 0.04 * Math.sin(t * 0.5);
    glow(g, x, y, u * 0.62 * k, [[0, `rgba(255,236,190,${soft ? 0.5 : 0.7})`], [0.25, 'rgba(255,226,170,.26)'], [1, 'rgba(255,226,170,0)']]);
    g.save();
    g.translate(x, y);
    g.rotate(t * 0.02);
    for (let i = 0; i < 12; i++) {
      const len = u * (0.42 + 0.12 * Math.sin(t * 0.35 + i * 2.1));
      const wide = 0.05 + 0.02 * Math.sin(i * 1.7);
      const f = g.createRadialGradient(0, 0, 0, 0, 0, len);
      f.addColorStop(0, 'rgba(255,244,214,.11)');
      f.addColorStop(1, 'rgba(255,244,214,0)');
      g.fillStyle = f;
      g.beginPath();
      g.moveTo(0, 0);
      g.lineTo(Math.cos(-wide) * len, Math.sin(-wide) * len);
      g.lineTo(Math.cos(wide) * len, Math.sin(wide) * len);
      g.fill();
      g.rotate((Math.PI * 2) / 12);
    }
    g.restore();
    glow(g, x, y, u * 0.075, [[0, '#fffdf4'], [0.62, '#fff6d8'], [0.72, 'rgba(255,240,196,.55)'], [1, 'rgba(255,236,186,0)']]);
  }
  function stars(g, W, H, t, few) {
    const rnd = random(4242);
    g.fillStyle = '#fff';
    for (let i = 0; i < (few ? 60 : 150); i++) {
      const x = rnd() * W;
      const y = rnd() ** 1.4 * H * 0.85;
      const r = (0.5 + rnd() * 1.5) * (Math.max(W, H) / 1920);
      g.globalAlpha = 0.35 + 0.5 * Math.abs(Math.sin(t * (0.25 + rnd() * 0.6) + rnd() * 6.3));
      g.beginPath();
      g.arc(x, y, r, 0, 6.3);
      g.fill();
    }
    g.globalAlpha = 1;
    const u = Math.max(W, H);
    const [x, y, r] = [W * 0.86, H * 0.14, u * 0.036];
    glow(g, x, y, u * 0.24, [[0, 'rgba(206,220,255,.34)'], [1, 'rgba(206,220,255,0)']]);
    g.fillStyle = '#f3f1e4';
    g.beginPath();
    g.arc(x, y, r, 0, 6.3);
    g.fill();
    g.fillStyle = 'rgba(150,156,170,.32)';
    for (const [dx, dy, k] of [[-0.35, -0.2, 0.26], [0.25, 0.3, 0.2], [0.3, -0.38, 0.14], [-0.2, 0.45, 0.13]]) {
      g.beginPath();
      g.arc(x + dx * r, y + dy * r, k * r, 0, 6.3);
      g.fill();
    }
  }
  function rain(g, W, H, t, count) {
    const rnd = random(1777);
    const u = Math.max(W, H) / 1920;
    g.lineCap = 'round';
    g.strokeStyle = '#dcebf8';
    for (let i = 0; i < count; i++) {
      const near = rnd();
      const len = (34 + 70 * near) * u;
      const speed = (1000 + 1000 * near) * u;
      const y = mod(rnd() * (H + len) + t * speed, H + len) - len;
      const x = mod(rnd() * (W + H * 0.12) - ((y + len) * 0.12), W + H * 0.12);
      g.globalAlpha = 0.14 + 0.3 * near;
      g.lineWidth = (1.2 + 1.6 * near) * u;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x - len * 0.12, y + len);
      g.stroke();
    }
    g.globalAlpha = 1;
  }
  function snow(g, W, H, t, count) {
    const rnd = random(2718);
    const u = Math.max(W, H) / 1920;
    g.fillStyle = '#fff';
    for (let i = 0; i < count; i++) {
      const near = rnd() ** 2;
      const r = (1.8 + 7 * near) * u;
      const speed = (38 + 110 * near) * u;
      const y = mod(rnd() * (H + 40) + t * speed, H + 40) - 20;
      const x = mod(rnd() * (W + 80) + Math.sin(t * (0.3 + rnd() * 0.5) + i) * (18 + 34 * near) * u - t * 12 * u, W + 80) - 40;
      g.globalAlpha = 0.18 * (0.6 + near);
      g.beginPath();
      g.arc(x, y, r * 1.7, 0, 6.3);
      g.fill();
      g.globalAlpha = 0.55 + 0.35 * near;
      g.beginPath();
      g.arc(x, y, r, 0, 6.3);
      g.fill();
    }
    g.globalAlpha = 1;
  }
  /** Молния раз в семь секунд: две короткие вспышки, без резкого мигания на весь экран. */
  function lightning(g, W, H, t) {
    const at = mod(t, 7) - 1.2;
    if (at < 0 || at > 0.9) return;
    const power = Math.max(1 - at / 0.25, at > 0.3 ? 0.8 * (1 - (at - 0.3) / 0.6) : 0);
    if (power <= 0) return;
    const rnd = random(31 + Math.floor(t / 7) * 97);
    let x = W * (0.42 + rnd() * 0.4);
    let y = 0;
    glow(g, x, H * 0.12, Math.max(W, H) * 0.55, [[0, `rgba(196,208,255,${0.42 * power})`], [1, 'rgba(196,208,255,0)']]);
    g.beginPath();
    g.moveTo(x, y);
    while (y < H * 0.52) {
      x += (rnd() - 0.5) * W * 0.05;
      y += H * (0.03 + rnd() * 0.04);
      g.lineTo(x, y);
    }
    g.lineJoin = 'round';
    g.strokeStyle = `rgba(200,212,255,${0.3 * power})`;
    g.lineWidth = Math.max(W, H) * 0.008;
    g.stroke();
    g.strokeStyle = `rgba(255,255,255,${power})`;
    g.lineWidth = Math.max(W, H) * 0.002;
    g.stroke();
  }

  function scene(g, W, H, t, kind, night) {
    const sky = SKY[kind][night ? 'night' : 'day'];
    const f = g.createLinearGradient(0, 0, 0, H);
    sky.forEach((c, i) => f.addColorStop(i / 2, c));
    g.fillStyle = f;
    g.fillRect(0, 0, W, H);
    if (kind === 'clear' || kind === 'partly') (night ? stars : sun)(g, W, H, t, kind === 'partly');
    clouds(g, W, H, t, kind, night);
    if (kind === 'thunder') lightning(g, W, H, t);
    if (kind === 'rain') rain(g, W, H, t, 240);
    if (kind === 'thunder') rain(g, W, H, t, 320);
    if (kind === 'sleet') { rain(g, W, H, t, 110); snow(g, W, H, t, 90); }
    if (kind === 'snow') snow(g, W, H, t, 210);
  }

  // ---------- Значок погоды в квадрате со стороной s ----------
  function icon(g, kind, night, x, y, s) {
    g.save();
    g.translate(x, y);
    g.scale(s / 100, s / 100);
    g.lineCap = 'round';
    const dot = (cx, cy, r, c) => { g.fillStyle = c; g.beginPath(); g.arc(cx, cy, r, 0, 6.3); g.fill(); };
    const line = (x1, y1, x2, y2, c, w) => { g.strokeStyle = c; g.lineWidth = w; g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke(); };
    const light = (cx, cy, r) => {
      if (night) {
        g.fillStyle = '#f3ecd0';
        g.beginPath();
        g.arc(cx, cy, r * 1.15, 0.35, 4.36);
        g.quadraticCurveTo(cx - r * 0.35, cy + r * 0.35, cx + r * 1.08, cy + r * 0.394);
        g.fill();
        return;
      }
      dot(cx, cy, r, '#ffd04a');
      for (let i = 0; i < 8; i++) {
        const a = (i * Math.PI) / 4;
        line(cx + Math.cos(a) * r * 1.4, cy + Math.sin(a) * r * 1.4, cx + Math.cos(a) * r * 1.75, cy + Math.sin(a) * r * 1.75, '#ffd04a', r * 0.24);
      }
    };
    const cloud = (dy, c) => {
      g.fillStyle = c;
      g.beginPath();
      g.arc(30, 58 + dy, 17, 0, 6.3);
      g.arc(50, 45 + dy, 23, 0, 6.3);
      g.arc(73, 57 + dy, 18, 0, 6.3);
      g.rect(30, 55 + dy, 43, 20);
      g.fill();
    };
    if (kind === 'clear') light(50, 50, 24);
    if (kind === 'partly') { light(66, 34, 17); cloud(9, '#fff'); }
    if (kind === 'cloudy') cloud(2, '#fff');
    if (kind === 'fog') { cloud(-14, '#fff'); line(20, 74, 80, 74, '#fff', 6); line(30, 88, 70, 88, '#fff', 6); }
    if (['rain', 'sleet', 'snow', 'thunder'].includes(kind)) {
      cloud(-14, '#fff');
      if (kind === 'rain') [30, 50, 70].forEach((v) => line(v + 3, 72, v - 3, 90, '#8fd0ff', 6));
      if (kind === 'snow') [[30, 76], [50, 86], [70, 76]].forEach(([a, b]) => dot(a, b, 5.5, '#fff'));
      if (kind === 'sleet') { line(33, 72, 28, 88, '#8fd0ff', 6); dot(52, 84, 5.5, '#fff'); line(75, 72, 70, 88, '#8fd0ff', 6); }
      if (kind === 'thunder') {
        g.fillStyle = '#ffd04a';
        g.beginPath();
        [[56, 60], [38, 82], [49, 82], [43, 99], [64, 75], [52, 75]].forEach(([a, b], i) => (i ? g.lineTo(a, b) : g.moveTo(a, b)));
        g.fill();
      }
    }
    g.restore();
  }

  // ---------- Текст поверх неба ----------
  const degrees = (v) => { const n = Math.round(v); return `${n < 0 ? '−' : n > 0 ? '+' : ''}${Math.abs(n)}°`; };
  const two = (n) => String(n).padStart(2, '0');

  /**
   * o: { clock, date, city, weather }, weather: { offset, hours: [{ at, temp, kind, night }], days: [{ date, min, max, kind }] } или null.
   * now и at — миллисекунды, offset — сдвиг времени города в минутах (без города часы идут по времени устройства),
   * date — 'ГГГГ-ММ-ДД' по времени города, t — секунды для анимации.
   */
  function draw(g, W, H, t, now, o) {
    const offset = o.weather?.offset ?? o.offset ?? -new Date(now).getTimezoneOffset();
    const wall = (ms) => new Date(ms + offset * 60_000); // дальше — только getUTC…
    const w = wall(now);
    const h = w.getUTCHours();
    const hours = (o.weather?.hours ?? []).filter((x) => x.at > now - 3600_000);
    const cur = hours[0] && hours[0].at <= now ? hours[0] : null;
    scene(g, W, H, t, cur?.kind ?? 'clear', cur ? cur.night : h < 7 || h >= 20);

    const portrait = H > W;
    const u = Math.min(W, H) / 1080;
    const text = (s, x, y, size, { bold = false, align = 'left', alpha = 1, max = 0 } = {}) => {
      const set = (n) => (g.font = `${bold ? 700 : 400} ${n * u}px ${FONT}`);
      set(size);
      const width = g.measureText(s).width;
      if (max && width > max) set((size * max) / width);
      g.textAlign = align;
      g.fillStyle = `rgba(255,255,255,${alpha})`;
      g.fillText(s, x, y);
    };
    const pad = 96 * u;
    const time = `${two(h)}:${two(w.getUTCMinutes())}`;
    const upper = (s) => s[0].toUpperCase() + s.slice(1);
    const date = upper(`${DAYS[w.getUTCDay()]}, ${w.getUTCDate()} ${MONTHS[w.getUTCMonth()]}`);

    if (!cur) {
      const c = H / 2;
      if (o.clock) text(time, W / 2, c + (o.date ? 90 : 160) * u, portrait ? 360 : 460, { bold: true, align: 'center' });
      if (o.date) text(date, W / 2, c + (o.clock ? 230 : 30) * u, o.clock ? 76 : 120, { align: 'center', max: W - 2 * pad });
      return;
    }

    const today = w.toISOString().slice(0, 10);
    const tomorrow = wall(now + 86_400_000).toISOString().slice(0, 10);
    const next = [3, 6, 9].map((i) => hours.find((x) => x.at === cur.at + i * 3600_000)).filter(Boolean)
      .map((x) => ({ head: `${two(wall(x.at).getUTCHours())}:00`, kind: x.kind, night: x.night, temp: degrees(x.temp) }));
    const days = (o.weather.days ?? []).filter((d) => d.date > today).slice(0, 3)
      .map((d) => ({ head: d.date === tomorrow ? 'Завтра' : upper(DAYS[new Date(`${d.date}T00:00Z`).getUTCDay()]), kind: d.kind, night: false, temp: degrees(d.max), low: degrees(d.min) }));
    const strip = (cells, x, y, width, height) => {
      if (!cells.length) return;
      g.fillStyle = 'rgba(10,22,40,.3)';
      g.beginPath();
      g.roundRect(x, y, width, height, 36 * u);
      g.fill();
      const cell = width / cells.length;
      cells.forEach((c, i) => {
        const cx = x + cell * (i + 0.5);
        text(c.head, cx, y + 58 * u, 36, { align: 'center', alpha: 0.9, max: cell - 16 * u });
        icon(g, c.kind, c.night, cx - 48 * u, y + 76 * u, 96 * u);
        if (c.low == null) return text(c.temp, cx, y + height - 32 * u, 50, { bold: true, align: 'center' });
        text(c.temp, cx - 8 * u, y + height - 32 * u, 50, { bold: true, align: 'right' });
        text(c.low, cx + 12 * u, y + height - 32 * u, 42, { alpha: 0.8 });
      });
    };
    const label = LABELS[cur.kind];
    const gap = 32 * u;
    const box = 250 * u;
    const bottom = H - 92 * u;
    if (portrait) {
      let y = H * 0.095;
      text(o.city, W / 2, y, 64, { align: 'center', max: W - 2 * pad });
      if (o.clock) text(time, W / 2, (y += 320 * u), 340, { bold: true, align: 'center' });
      if (o.date) text(date, W / 2, (y += 105 * u), 62, { align: 'center', max: W - 2 * pad });
      const ty = Math.max(y + 330 * u, H * 0.52);
      text(degrees(cur.temp), W / 2, ty, 250, { align: 'center' });
      text(label, W / 2, ty + 95 * u, 60, { align: 'center', max: W - 2 * pad });
      strip(next, pad, bottom - 2 * box - gap, W - 2 * pad, box);
      strip(days, pad, bottom - box, W - 2 * pad, box);
    } else {
      const base = H * 0.56;
      const left = o.clock || o.date;
      text(o.city, pad, 140 * u, 60, { max: W * 0.55 });
      if (o.clock) text(time, pad - 14 * u, base, 380, { bold: true });
      if (o.date) text(date, pad, o.clock ? base + 104 * u : base, o.clock ? 64 : 88, { max: W * 0.52 });
      const x = left ? W - pad : pad;
      const align = left ? 'right' : 'left';
      text(degrees(cur.temp), x, base, left ? 260 : 380, { align });
      text(label, x, base + 104 * u, 56, { align, max: W * 0.36 });
      const half = (W - 2 * pad - gap) / 2;
      strip(next, pad, bottom - box, half, box);
      strip(days, pad + half + gap, bottom - box, half, box);
    }
    text('Прогноз: MET Norway, CC BY 4.0', W - pad, H - 36 * u, 22, { align: 'right', alpha: 0.7 });
  }

  return { draw, scene, icon, LABELS };
})();
