// Stickers for the devices and the list of lines for the door as data. How they look and the size on paper are checked in the browser.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const boards = require('../files/js/v2/boards.js');
const diagram = require('../files/js/v2/board-diagram.js');
const labels = require('../files/js/v2/board-labels.js');

let board, cables;
beforeEach(() => {
  boards.load({});
  cables = [];
  board = boards.setBoard({ name: 'ЩО-1', places: 24, per_row: 12 });
});
const add = (kind, from = null, fields = {}) => boards.setDevice(board.id, { kind, from, ...fields }).id;
function line(device, name = '', type = 'wire_3_25', title = 'Кабель 3 x 2.5') {
  const id = 'cable' + cables.length;
  cables.push({ id, type, title, length: 10, ends: [] });
  return boards.setLine(board.id, { device, name, cables: [id] }).id;
}
const draw = (of = board) => labels.sheets(of, { survey: boards.survey({ cables, boxes: new Set() }) });
const page = title => draw().filter(sheet => sheet.title === title);
const texts = svg => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(([, text]) => text);

// Stickers with the texts that start inside: [{x, width, height, texts: [[text, left, right]]}]
function stickers(svg) {
  return [...svg.matchAll(/<g transform="translate\([\d.]+ [\d.]+\)">(.*?)<\/g>/gs)].flatMap(([, strip]) => {
    const found = [...strip.matchAll(/<text x="([\d.]+)" y="([\d.]+)"[^>]*font-size="([\d.]+)"[^>]*>([^<]*)</g)].map(([, x, y, size, text]) => ({ text, x: Number(x), y: Number(y), right: Number(x) + diagram.measure(text, Number(size)) }));
    return [...strip.matchAll(/<path d="M([\d.]+) ([\d.]+)h([\d.]+)v([\d.]+)h-[\d.]+Z"/g)].map(box => {
      const [x, y, width, height] = box.slice(1).map(Number);
      return { x, y, width, height, texts: found.filter(text => text.x >= x && text.x < x + width && text.y > y) };
    });
  });
}

test('numbers of lines are joined into ranges', () => {
  const of = (...numbers) => labels.ranges(numbers.map(number => ({ number })));
  assert.deepEqual([of(3), of(4, 3), of(2, 3, 4, 6), of(8, 1, 7, 9, 12, 13)], ['Л3', 'Л3, Л4', 'Л2–Л4, Л6', 'Л1, Л7–Л9, Л12, Л13']);
});

test('a sticker is as wide as its device', () => {
  const rcd = add('rcd', null, { poles: '4' });
  add('breaker', rcd, { poles: '1' });
  add('rcbo', rcd, { width: 1.5 });
  const sizes = () => stickers(page('Наліпки')[0].svg).map(({ x, width, height }) => [x, width, height]);
  // 4, 1 and 1.5 modules of 17.5 mm.
  assert.deepEqual(sizes(), [[0, 70, 20], [70, 17.5, 20], [87.5, 26.25, 20]]);
  boards.setBoard({ id: board.id, pitch: 18, label_height: 12 });
  assert.deepEqual(sizes(), [[0, 72, 12], [72, 18, 12], [90, 27, 12]]);
});

test('sizes that make no sense are refused, also from a file', () => {
  for (const values of [{ pitch: 16 }, { pitch: '17.5' }, { pitch: NaN }, { label_height: 100 }, { label_height: 0 }]) assert.throws(() => boards.setBoard({ id: board.id, ...values }), /must be a number from/);
  boards.setBoard({ id: board.id, pitch: 17.8, label_height: 15 });
  const document = {};
  boards.save(document);
  boards.load(document);
  assert.deepEqual([boards.get(board.id).pitch, boards.get(board.id).label_height], [17.8, 15]);
  Object.assign(document.boards[board.id], { pitch: 2, label_height: 'x' });
  boards.load(document);
  const loaded = boards.get(board.id);
  assert.deepEqual([loaded.pitch, loaded.label_height, boards.pitchOf(loaded), boards.labelHeightOf(loaded)], [undefined, undefined, 17.5, 20]);
});

test('a sticker names the lines of its device, and a group device the lines behind it', () => {
  const inlet = add('switch', null, { poles: '2' }), rcd = add('rcd', inlet, { poles: '2' });
  const breakers = [1, 2, 3].map(() => add('breaker', rcd, { poles: '1' }));
  add('breaker', inlet, { poles: '1' });
  line(breakers[0], 'Кухня');
  line(breakers[1], 'Спальня');
  line(breakers[1], 'Балкон');
  line(breakers[2], 'Ванная');
  const found = stickers(page('Наліпки')[0].svg).map(({ texts }) => texts.map(({ text }) => text).join(' '));
  assert.deepEqual(found, ['QS1 Вимикач навантаження Л1–Л4', 'QD1 ПЗВ Л1–Л4', 'QF1 Л1 Кухня', 'QF2 Л2 Спальня Л3 Балкон', 'QF3 Л4 Ванная', 'QF4']);
});

test('texts stay inside the smallest stickers, and a number of a line is never lost', () => {
  boards.setBoard({ id: board.id, places: null, per_row: 12, label_height: 8, pitch: 17 });
  const rcd = add('rcd', null, { poles: '2', name: 'Групповое УЗО кухни и ванной' });
  for (let i = 0; i < 9; i++) {
    const breaker = add('breaker', rcd, { poles: '1' });
    for (let j = 0; j <= i % 4; j++) line(breaker, 'Электроводонагреватель ванной комнаты ' + i);
  }
  const all = page('Наліпки').flatMap(({ svg }) => stickers(svg));
  assert.equal(all.length, 10);
  for (const { x, y, width, height, texts } of all) {
    for (const { text, right, y: base } of texts) assert(right <= x + width + 0.01 && base <= y + height, `"${text}" leaves its sticker`);
  }
  // Four lines have no room for names, so their numbers are joined and stay large.
  assert(all[4].texts.some(({ text }) => text === 'Л7–Л10'));
  const numbers = all.slice(1).flatMap(({ texts }) => texts.map(({ text }) => text).join(' ').match(/Л\d+(–Л\d+)?/g) || []);
  const named = numbers.flatMap(text => { const [from, to = from] = text.match(/\d+/g).map(Number); return Array.from({ length: to - from + 1 }, (_, i) => from + i); });
  assert.deepEqual(named, board.lines.map(({ number }) => number));
});

test('a rail longer than the sheet goes on in a new strip between devices', () => {
  boards.setBoard({ id: board.id, places: 24, per_row: 24 });
  for (let i = 0; i < 6; i++) add('rcd', null, { poles: '4' });
  // 277 mm take three devices of 70 mm.
  assert.deepEqual(labels.strips(board).map(({ title, devices }) => [title, devices.length]), [['Ряд 1', 3], ['Ряд 1, продовження', 3]]);
  assert.match(texts(page('Наліпки')[0].svg).join(' '), /100 мм/);
});

test('devices of unknown width are listed', () => {
  add('meter');
  assert(texts(page('Наліпки')[0].svg).some(text => text.startsWith('Ширину не вказано, наліпка найменша: PI1.')));
});

test('the list for the door gives each line its breaker, RCD, cable and phase', () => {
  const inlet = add('breaker', null, { poles: '2', current: 40, curve: 'C' }), rcd = add('rcd', inlet, { poles: '2', leakage: 30 });
  line(add('breaker', rcd, { poles: '1', current: 16, curve: 'C', phase: 'L2' }), 'Кухня');
  line(add('rcbo', inlet, { poles: '2', current: 32, curve: 'B', leakage: 10 }), 'Душ', 'wire_3_60', 'Кабель 3 x 6');
  line(add('contactor', inlet), 'Ворота');
  const found = texts(page('Перелік ліній')[0].svg);
  const after = (first, count) => found.slice(found.indexOf(first), found.indexOf(first) + count);
  assert.deepEqual(after('Л1', 6), ['Л1', 'Кухня', 'QF2 C16', 'QD1 30 мА', '3×2,5 мм²', 'L2']);
  assert.deepEqual(after('Л2', 5), ['Л2', 'Душ', 'QFD1 B32', 'QFD1 10 мА', '3×6 мм²']);
  // Only the inlet protects it, and there is no RCD.
  assert.deepEqual(after('Л3', 4), ['Л3', 'Ворота', 'QF1 C40', '3×2,5 мм²']);
  assert(found.includes('Вимкнути всі лінії: QF1'));
  add('spd', null, { poles: '2', spd_type: '2' });
  boards.setDevice(board.id, { id: inlet, from: add('meter') });
  assert(texts(page('Перелік ліній')[0].svg).includes('Вимкнути всі лінії: QF1'), 'an SPD beside the inlet and a meter before it change nothing');
  boards.setLine(board.id, { name: 'Домофон' });
  assert(!texts(page('Перелік ліній')[0].svg).some(text => text.startsWith('Вимкнути')), 'nobody knows what feeds the new line');
});

test('protection in a board above is named with its board', () => {
  const feeder = line(add('breaker', null, { poles: '2', current: 32, curve: 'C' }), 'Гараж');
  const garage = boards.setBoard({ name: 'ЩГ', fed_by: feeder });
  const socket = boards.setDevice(garage.id, { kind: 'switch', poles: '2' }).id;
  boards.setLine(garage.id, { device: socket, name: 'Розетка' });
  assert(texts(draw(garage).find(({ title }) => title === 'Перелік ліній').svg).includes('ЩО-1: QF1 C32'));
});

test('a long list goes on over sheets, and an empty board has none', () => {
  assert.deepEqual(draw().map(({ title }) => title), []);
  for (let i = 1; i <= 60; i++) boards.setLine(board.id, { name: 'Комната ' + i });
  const sheets = page('Перелік ліній');
  assert(sheets.length > 1);
  assert.deepEqual(sheets.flatMap(({ svg }) => texts(svg).filter(text => /^Л\d+$/.test(text))), board.lines.map(({ number }) => 'Л' + number));
});

test('the list warns of lines that a generator or an inverter keeps alive', () => {
  const inlet = add('switch', null, { poles: '2' }), inverter = add('inverter', inlet);
  line(add('breaker', inverter, { poles: '1' }), 'Котёл');
  const heavy = add('breaker', inlet, { poles: '1' });
  line(heavy, 'Плита');
  const found = texts(page('Перелік ліній')[0].svg);
  assert(found.includes('Є резервне живлення: інвертор UZ1. Без мережі під напругою можуть бути: Л1.'), found.join('; '));
  assert(!found.some(text => text.startsWith('Вимкнути')), 'QS1 does not switch off what the inverter feeds');
  assert.deepEqual(found.slice(found.indexOf('Л2')).includes('UZ1'), false);
  assert(!stickers(page('Наліпки')[0].svg).some(({ texts }) => texts.some(({ text }) => text === 'UZ1')), 'an inverter stands beside the board');
});

test('every cable that leaves the board gets two equal tags', () => {
  boards.setBoard({ id: board.id, item: 'panel' });
  const breaker = add('breaker', null, { poles: '1', current: 16, curve: 'C' }), kitchen = line(breaker, 'Розетки кухні, робоча поверхня'), hall = line(breaker, 'Світло');
  for (const id of ['a', 'b', 'c']) boards.assign(id, kitchen);
  const cable = (id, ends) => ({ id, type: 'wire_3_25', title: 'Кабель с сечением 3 x 2.5', length: 5, ends });
  const survey = boards.survey({ cables: [cable('a', ['panel', 'x']), cable('b', ['panel', 'y']), cable('c', ['x', 'z'])], boxes: new Set() }); // "c" goes on from another place
  const [tags, ...rest] = labels.sheets(board, { survey }).filter(({ title }) => title === 'Бирки кабелів');
  const found = texts(tags.svg);
  assert.equal(rest.length, 0);
  assert.deepEqual(found.filter(text => text.startsWith('ЩО-1 · ')), ['ЩО-1 · Л1.1', 'ЩО-1 · Л1.1', 'ЩО-1 · Л1.2', 'ЩО-1 · Л1.2', 'ЩО-1 · Л2', 'ЩО-1 · Л2']);
  assert.equal(found.filter(text => text === '3×2,5 мм²').length, 4, 'nothing is known of the cable that is not drawn');
  assert.deepEqual([boards.findLine(hall).line.name, found.filter(text => text === 'Світло').length], ['Світло', 2]);
});

test('a line without a device does not borrow the breaker of the board above', () => {
  const feeder = line(add('breaker', null, { poles: '2', current: 16, curve: 'C' }), 'Гараж');
  const garage = boards.setBoard({ name: 'ЩГ', fed_by: feeder });
  boards.setLine(garage.id, { name: 'Розетка' });
  const found = texts(draw(garage).find(({ title }) => title === 'Перелік ліній').svg);
  assert(found.includes('Розетка') && !found.some(text => text.includes('QF1')), found.join(' | '));
});

test('a sticker that cannot hold all numbers says so', () => {
  boards.setBoard({ id: board.id, label_height: 8 });
  const breaker = add('breaker', null, { poles: '1' });
  for (let i = 0; i < 15; i++) boards.setLine(board.id, { device: breaker, number: 1001 + 2 * i });
  assert(texts(page('Наліпки')[0].svg).some(text => text.startsWith('Не вмістилися номери всіх ліній: QF1.')));
});
