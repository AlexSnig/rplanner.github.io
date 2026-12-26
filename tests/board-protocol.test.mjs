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
  const all = texts(svg), at = all.flatMap((text, i) => text === 'Л' + number ? [i] : [])[nth], end = all.findIndex((text, i) => i > at && /^(Л\d+$|R изоляции:)/.test(text));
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

test('a line is measured on every source, its cable only once', () => {
  const inlet = add('breaker', null, { current: 40, curve: 'C' }), generator = add('generator'), inverter = add('inverter', inlet);
  const first = add('changeover', inlet, { reserve: generator }), second = add('changeover', first, { reserve: inverter });
  line(add('breaker', second, { current: 16, curve: 'C' }), 'Котёл');
  line(add('breaker', inlet, { current: 16, curve: 'C' }), 'Плита');
  assert.deepEqual(protocol.records(board).map(({ own, source }) => [own.number, source?.kind ?? null]), [[1, null], [1, 'generator'], [1, 'inverter'], [2, null]]);
  const [svg] = draw();
  // Cable, RCD with its two cells, continuity, insulation and polarity.
  assert.deepEqual(row(svg, 1, 1), ['Л1', 'то же при питании от G1', 'QF2 C16', '—', '—', '—', '—', '—', '—', '—']);
  assert.match(texts(svg).join(' '), /снимите напряжение, отключите приборы и УЗИП, остановите G1, UZ1, отсоедините N от PE/);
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
  assert.match(found, /не меньше 1 МОм при 500 В; для SELV и PELV не меньше 0,5 МОм при 250 В \(IEC 60364-6:2006, табл. 6A\)/);
  assert.match(found, /Пределы для петли, тока и времени УЗО возьмите из проекта/);
});

test('a long form goes on over sheets with a place to sign on each, and a board without lines has none', () => {
  assert.deepEqual(draw(), []);
  for (let i = 1; i <= 40; i++) line(null, 'Очень длинное название помещения и всего, что в нём стоит, номер ' + i);
  const sheets = draw();
  assert(sheets.length > 1);
  assert.deepEqual(sheets.flatMap(svg => texts(svg).filter(text => /^Л\d+$/.test(text))), board.lines.map(({ number }) => 'Л' + number));
  assert(sheets.every(svg => texts(svg).includes('Подпись:') && texts(svg).includes('Полярность')));
});
