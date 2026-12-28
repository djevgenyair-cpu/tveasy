import { createZip } from './zip.js';

/** Шаблоны меню (.xlsx) для Google Таблиц: на неделю и с ценами. Первый лист читает menu-parse.js, второй — подсказка человеку. */

const DAYS = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];
const DISHES = [
  ['Салат', 'Винегрет', 'Оливье', 'Греческий салат', 'Салат из капусты', 'Цезарь с курицей', '-', '-'],
  ['Суп', 'Борщ со сметаной', 'Куриный суп с лапшой', 'Солянка', 'Щи из свежей капусты', 'Грибной суп', '-', '-'],
  ['Горячее', 'Котлета по-домашнему', 'Гуляш из говядины', 'Куриная отбивная', 'Рыба запечённая', 'Плов с курицей', '-', '-'],
  ['Гарнир', 'Картофельное пюре', 'Гречка', 'Макароны', 'Рис отварной', '', '-', '-'],
  ['Напиток', ...Array(5).fill('Напиток: морс / компот'), '', ''],
  ['Хлеб', ...Array(5).fill('Хлеб'), '', ''],
];
const HELP = [
  'Как пользоваться шаблоном',
  '1. Откройте новую Google Таблицу: sheets.new',
  '2. «Файл» → «Импортировать» → «Загрузка», выберите этот файл и «Заменить таблицу».',
  '3. Замените примеры своими блюдами. Числа недели в левой верхней ячейке меняйте каждую неделю.',
  '4. «Настройки доступа» → «Все, у кого есть ссылка» → «Читатель». Скопируйте ссылку и вставьте её в TVEasy.',
  '',
  'Что можно менять',
  'Строк может быть больше или меньше. Слова в столбце слева (салат, суп) на экран не выводятся.',
  'Пустая ячейка — блюда нет. Если в столбце дня только прочерки, меню в этот день не показывается.',
  'Строки, одинаковые во все дни (напиток, хлеб), на экране идут мелко внизу.',
  'Названия дней недели не меняйте: по ним TVEasy находит меню.',
];


const PRICE_HEAD = ['Раздел', 'Блюдо', 'Описание', 'Вес, г', 'Цена', 'Стоп'];
const PRICES = [
  ['Завтраки', 'Сырники со сметаной', 'творог, ванильный соус, ягоды', 220, 340],
  ['Завтраки', 'Овсяная каша', 'на молоке, с мёдом и орехами', 250, 210],
  ['Салаты', 'Цезарь с курицей', 'романо, пармезан, гренки', 230, 420],
  ['Салаты', 'Греческий салат', 'фета, маслины, оливковое масло', 240, 380],
  ['Супы', 'Борщ со сметаной', 'говядина, чесночная булочка', 350, 320],
  ['Супы', 'Куриный суп с лапшой', '', 350, 260],
  ['Горячее', 'Паста карбонара', 'бекон, сливки, пармезан', 300, 460],
  ['Горячее', 'Котлета по-киевски', 'с картофельным пюре', 320, 490],
  ['Десерты', 'Медовик', '', 140, 240],
  ['Напитки', 'Капучино', '', '250 мл / 400 мл', '190 / 250'],
  ['Напитки', 'Чай в чайнике', 'чёрный, зелёный, облепиховый', '500 мл', 280],
  ['Напитки', 'Морс клюквенный', '', '300 мл', 150],
];
const PRICE_HELP = [
  'Как пользоваться шаблоном',
  '1. Откройте новую Google Таблицу: sheets.new',
  '2. «Файл» → «Импортировать» → «Загрузка», выберите этот файл и «Заменить таблицу».',
  '3. Замените примеры своими блюдами и ценами.',
  '4. «Настройки доступа» → «Все, у кого есть ссылка» → «Читатель». Скопируйте ссылку и вставьте её в TVEasy.',
  '',
  'Как менять меню',
  'Блюдо закончилось: выберите «стоп» в последнем столбце, и оно пропадёт с экрана. Появилось снова: очистите ячейку.',
  'Разделы и блюда идут на экране в том же порядке, что и в таблице.',
  'Описание и вес можно не заполнять. Две цены пишите через дробь: 190 / 250.',
  'Если блюд много, меню само делится на несколько страниц, и они сменяют друг друга.',
  'Чтобы показать на разных экранах разное (кухню и бар), сделайте в таблице два листа и добавьте в TVEasy ссылку на каждый.',
  'Названия столбцов не меняйте: по ним TVEasy находит блюда и цены.',
];

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006';
const esc = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const cell = (r, c, v, s) => `<c r="${String.fromCharCode(65 + c)}${r}" s="${s}"${typeof v === 'number' ? `><v>${v}</v></c>` : v ? ` t="inlineStr"><is><t>${esc(v)}</t></is></c>` : '/>'}`;
const row = (r, height, cells) => `<row r="${r}" ht="${height}" customHeight="1">${cells.join('')}</row>`;
const sheet = (cols, rows, pane = '', extra = '') => `${XML}<worksheet xmlns="${MAIN}">${pane}<cols>${cols
  .map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${rows.join('')}</sheetData>${extra}</worksheet>`;

/** Даты пн–пт этой недели, а в выходные — следующей: «28.12-01.01». */
function weekRange(now) {
  const day = (now.getDay() + 6) % 7;
  const shift = (day > 4 ? 7 : 0) - day;
  const at = (n) => {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + shift + n);
    return [d.getDate(), d.getMonth() + 1].map((v) => String(v).padStart(2, '0')).join('.');
  };
  return `${at(0)}-${at(4)}`;
}

// Стили ячеек: 0 обычный, 1 дни недели, 2 даты недели, 3 подписи слева, 4 блюда, 5 заголовок подсказки, 6 текст подсказки.
const border = '<border><left style="thin"><color rgb="FFDFDBEC"/></left><right style="thin"><color rgb="FFDFDBEC"/></right><top style="thin"><color rgb="FFDFDBEC"/></top><bottom style="thin"><color rgb="FFDFDBEC"/></bottom><diagonal/></border>';
const font = (size, color, bold) => `<font>${bold ? '<b/>' : ''}<sz val="${size}"/><color rgb="FF${color}"/><name val="Arial"/></font>`;
const fill = (rgb) => `<fill><patternFill patternType="solid"><fgColor rgb="FF${rgb}"/><bgColor indexed="64"/></patternFill></fill>`;
const xf = (f, bg, b, h) => `<xf numFmtId="0" fontId="${f}" fillId="${bg}" borderId="${b}" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${h}" vertical="center" wrapText="1"/></xf>`;
const STYLES = `${XML}<styleSheet xmlns="${MAIN}"><fonts count="4">${font(11, '1D1838')}${font(11, 'FFFFFF', true)}${font(11, '1D1838', true)}${font(10, '635D7E')}</fonts>
<fills count="5"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${fill('2B2350')}${fill('FFC62E')}${fill('F5F3FB')}</fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>${border}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="7"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>${xf(1, 2, 1, 'center')}${xf(2, 3, 1, 'center')}${xf(3, 4, 1, 'left')}${xf(0, 0, 1, 'left')}${xf(2, 0, 0, 'left')}${xf(0, 0, 0, 'left')}</cellXfs></styleSheet>`;

export async function menuTemplate(now = new Date()) {
  const menu = sheet([14, ...Array(7).fill(26)], [
    row(1, 30, [cell(1, 0, weekRange(now), 2), ...DAYS.map((d, i) => cell(1, i + 1, d, 1))]),
    ...DISHES.map((r, i) => row(i + 2, 30, r.map((v, c) => cell(i + 2, c, v, c ? 4 : 3)))),
  ], '<sheetViews><sheetView workbookViewId="0"><pane xSplit="1" ySplit="1" topLeftCell="B2" activePane="bottomRight" state="frozen"/></sheetView></sheetViews>');
  return workbook(menu, HELP, now);
}

export async function priceTemplate(now = new Date()) {
  const menu = sheet([18, 32, 44, 18, 14, 12], [
    row(1, 30, PRICE_HEAD.map((v, c) => cell(1, c, v, 1))),
    ...PRICES.map((r, i) => row(i + 2, 30, PRICE_HEAD.map((_, c) => cell(i + 2, c, r[c] ?? '', c ? 4 : 3)))),
  ], '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>',
  '<dataValidations count="1"><dataValidation type="list" allowBlank="1" sqref="F2:F400"><formula1>"стоп"</formula1></dataValidation></dataValidations>');
  return workbook(menu, PRICE_HELP, now);
}

/** Книга из листа «Меню» и листа с подсказкой. */
async function workbook(menu, lines, now) {
  const help = sheet([110], lines.map((v, i) => row(i + 1, 24, [cell(i + 1, 0, v, /^(Как|Что)/.test(v) ? 5 : 6)])));
  const files = {
    '[Content_Types].xml': `${XML}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${[
      ['workbook', 'sheet.main'], ['worksheets/sheet1', 'worksheet'], ['worksheets/sheet2', 'worksheet'], ['styles', 'styles'],
    ].map(([p, t]) => `<Override PartName="/xl/${p}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${t}+xml"/>`).join('')}</Types>`,
    '_rels/.rels': `${XML}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `${XML}<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets><sheet name="Меню" sheetId="1" r:id="rId1"/><sheet name="Как заполнять" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `${XML}<Relationships xmlns="${PKG}/relationships">${['worksheets/sheet1', 'worksheets/sheet2', 'styles']
      .map((p, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/${i < 2 ? 'worksheet' : 'styles'}" Target="${p}.xml"/>`).join('')}</Relationships>`,
    'xl/styles.xml': STYLES,
    'xl/worksheets/sheet1.xml': menu,
    'xl/worksheets/sheet2.xml': help,
  };
  const zip = createZip(Object.entries(files).map(([name, text]) => {
    const data = Buffer.from(text, 'utf8');
    return { name, data, size: data.length, date: now };
  }));
  const chunks = [];
  for await (const c of zip.content()) chunks.push(c);
  return Buffer.concat(chunks);
}
