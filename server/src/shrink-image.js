/**
 * Уменьшает одну картинку для экрана: node shrink-image.js <исходный файл> <куда>.
 * Запускается из screen-copy.js. Пишет { shrunk }: false — картинка и так подходит или это не обычная картинка.
 */
const LONG = 3840;
const SHORT = 2160;

let sharp;
try {
  ({ default: sharp } = await import('sharp'));
} catch (e) {
  console.error(e.message.trim().split('\n')[0]);
  process.exit(3); // NO_LIBRARY
}
sharp.concurrency(1); // не занимать все ядра: сервер в это время работает
sharp.cache(false);

const [from, to] = process.argv.slice(2);
const image = sharp(from, { failOn: 'none' });
const meta = await image.metadata().catch(() => null); // формат неизвестен: решать плееру
const width = meta?.autoOrient.width ?? 0;
const height = meta?.autoOrient.height ?? 0;
const shrunk = Math.max(width, height) > LONG || Math.min(width, height) > SHORT;
// Анимацию и вектор одной картинкой не заменить.
if (!shrunk || meta.pages > 1 || meta.format === 'svg') {
  console.log(JSON.stringify({ shrunk: false }));
} else {
  // Обычный, не прогрессивный JPEG в sRGB: для показа прогрессивного нужно в разы больше памяти.
  // Фон плеера чёрный, поэтому прозрачное становится чёрным.
  await image
    .autoOrient()
    .resize({ width: width >= height ? LONG : SHORT, height: width >= height ? SHORT : LONG, fit: 'inside' })
    .flatten({ background: '#000000' })
    .jpeg({ quality: 92, chromaSubsampling: '4:4:4' })
    .toFile(to);
  console.log(JSON.stringify({ shrunk: true }));
}
