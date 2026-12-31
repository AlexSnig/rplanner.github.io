// The form for measurements as data. How it looks and prints is checked in the browser.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const boards = require('../files/js/v2/boards.js');
const protocol = require('../files/js/v2/board-protocol.js');

let board;
beforeEach(() => {
  boards.load({});
  board = boards.setBoard({ name: 'ЩО-1' });
});
const add = (kind, from = null, fields = {}) => boards.setDevice(board.id, { kind, from, ...fields }).id;
const line = (device, name) => boards.setLine(board.id, { device, name }).id;
const draw = () => protocol.sheets(board, { survey: boards.survey({ cables: [], boxes: new Set() }) }).map(({ svg }) => svg);
const texts = svg => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(([, text]) => text);
// Texts of the table between a line and the next one.
const row = (svg, number, nth = 0) => {
  const all = texts(svg), at = all.flatMap((text, i) => text === 'Л' + number ? [i] : [])[nth], end = all.findIndex((text, i) => i > at && /^(Л\d+$|R ізоляції:)/.test(text));
  return all.slice(at, end);
};

test('a row tells what protects the line, and a dash stands where there is no RCD', () => {
  const inlet = add('breaker', null, { poles: '2', current: 40, curve: 'C' }), rcd = add('rcd', inlet, { leakage: 30 });
  line(add('breaker', rcd, { current: 16, curve: 'C' }), 'Кухня');
  line(add('breaker', inlet, { current: 10, curve: 'B' }), 'Свет');
  line(null, 'Домофон');
  const [svg] = draw();
  assert.deepEqual([row(svg, 1), row(svg, 2), row(svg, 3)], [
    ['Л1', 'Кухня', 'QF2 C16', 'QD1 30 мА'], ['Л2', 'Свет', 'QF3 B10', '—', '—', '—'], ['Л3', 'Домофон'],
  ]);
});

test('an RCD above the RCDs of the lines has a row of its own', () => {
  const fire = add('rcd', null, { leakage: 300, selective: true }), rcd = add('rcd', fire, { leakage: 30 });
  line(add('breaker', rcd, { current: 16, curve: 'C' }), 'Кухня');
  const all = texts(draw()[0]), at = all.indexOf('селективне ПЗВ перед іншими ПЗВ');
  // No line, breaker or cable, then the RCD, continuity, insulation, loop and, after two empty cells, polarity.
  assert.deepEqual(all.slice(at - 1, all.indexOf('Л1')), ['—', 'селективне ПЗВ перед іншими ПЗВ', '—', '—', 'QD1 300 мА', '—', '—', '—', '—']);
  line(add('breaker', fire, { current: 10, curve: 'B' }), 'Свет'); // now a line names it
  assert(!texts(draw()[0]).some(text => text.includes('перед іншими')));
});

test('a line is measured on every source, its cable only once', () => {
  const inlet = add('breaker', null, { current: 40, curve: 'C' }), generator = add('generator'), inverter = add('inverter', inlet);
  const first = add('changeover', inlet, { reserve: generator }), second = add('changeover', first, { reserve: inverter });
  line(add('breaker', second, { current: 16, curve: 'C' }), 'Котёл');
  line(add('breaker', inlet, { current: 16, curve: 'C' }), 'Плита');
  assert.deepEqual(protocol.records(board).map(({ own, source }) => [own.number, source?.kind ?? null]), [[1, null], [1, 'generator'], [1, 'inverter'], [2, null]]);
  const [svg] = draw();
  // Cable, RCD with its two cells, continuity, insulation and polarity.
  assert.deepEqual(row(svg, 1, 1), ['Л1', 'те саме, живлення від G1', 'QF2 C16', '—', '—', '—', '—', '—', '—', '—']);
  assert.match(texts(svg).join(' '), /зніміть напругу, від'єднайте прилади й ПЗІП, зупиніть G1, UZ1, від'єднайте N від PE/);
});

test('protection on the grid side is not named for another source', () => {
  const rcd = add('rcbo', null, { current: 16, curve: 'C', leakage: 30 }), inverter = add('inverter', rcd);
  line(inverter, 'Котёл');
  const [svg] = draw();
  assert.deepEqual(row(svg, 1), ['Л1', 'Котёл', 'QFD1 C16', 'QFD1 30 мА']);
  assert(!row(svg, 1, 1).some(text => text.includes('QFD1')), row(svg, 1, 1).join('; '));
});

test('the form prints only the limits that were read in the standard', () => {
  line(add('breaker'), 'Свет');
  const found = texts(draw()[0]).join(' ');
  assert.match(found, /не менше 1 МОм за 500 В; для SELV і PELV не менше 0,5 МОм за 250 В \(IEC 60364-6:2006, табл. 6A\)/);
  assert.match(found, /За редакцією 2016 року \(п\. 6\.4\.3\.3\) міряють ще й між струмовідними провідниками/);
  assert.match(found, /Межі для петлі, струму й часу ПЗВ візьміть із проєкту/);
});

test('a long form goes on over sheets with a place to sign on each, and a board without lines has none', () => {
  assert.deepEqual(draw(), []);
  for (let i = 1; i <= 40; i++) line(null, 'Очень длинное название помещения и всего, что в нём стоит, номер ' + i);
  const sheets = draw();
  assert(sheets.length > 1);
  assert.deepEqual(sheets.flatMap(svg => texts(svg).filter(text => /^Л\d+$/.test(text))), board.lines.map(({ number }) => 'Л' + number));
  assert(sheets.every(svg => texts(svg).includes('Підпис:') && texts(svg).includes('Полярність')));
});

test('a generator is stopped before measuring, also when nothing else feeds the board', () => {
  const generator = add('generator');
  line(add('breaker', generator, { current: 16, curve: 'C' }), 'Котёл');
  assert.match(texts(draw()[0]).join(' '), /зупиніть G1/);
});

test('a second inlet of the grid is measured as well', () => {
  const first = add('breaker', null, { current: 40, curve: 'C' }), second = add('breaker', null, { current: 25, curve: 'C' });
  line(add('changeover', first, { reserve: second }), 'Котёл');
  const [svg] = draw();
  assert.deepEqual([row(svg, 1).slice(0, 3), row(svg, 1, 1).slice(0, 3)], [['Л1', 'Котёл', 'QF1 C40'], ['Л1', 'те саме, живлення через QF2', 'QF2 C25']]);
});

test('the earthing system is filled in when it is known', () => {
  const feeder = line(add('breaker', null, { current: 16, curve: 'C' }), 'Гараж');
  assert(texts(draw()[0]).includes('Заземлення (TN-S, TN-C-S, TT):'), 'a place to write on');
  boards.setBoard({ id: board.id, earthing: 'TN-C-S' });
  board = boards.setBoard({ name: 'ЩГ', fed_by: feeder }); // it has the system of the board above
  line(add('breaker', null, { current: 10, curve: 'B' }), 'Світло');
  const all = texts(draw()[0]), at = all.indexOf('Система заземлення:');
  assert.deepEqual([all[at + 1], all.includes('Заземлення (TN-S, TN-C-S, TT):')], ['TN-C-S', false]);
});
