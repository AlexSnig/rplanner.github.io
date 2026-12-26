// Everything printed is Ukrainian, see files/js/v2/print-language.js. Names from the catalogue are checked in the browser, mcp/tests/plan-print.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url), at = name => require(`../files/js/v2/${name}.js`);
const { say, WORDS } = at('print-language'), boards = at('boards');
const RUSSIAN = /[ыъэё]/i;

test('ready-made texts are translated whole, and what people type stays', () => {
  assert.deepEqual(['Розетки', 'Лист 12', 'Кабель с сечением 3 x 2.5', 'Кабель 5 x 4', 'Кабель заземления 1 x 2.5', 'Проект №0', 'Комната 2'].map(say),
    ['Розетки', 'Аркуш 12', 'Кабель 3×2,5 мм²', 'Кабель 5×4 мм²', 'Кабель заземлення 1×2,5 мм²', 'Проєкт', 'Кімната 2']);
  assert.equal(say('Развертки стен. Спальня (1-4)'), 'Розгортки стін. Спальня (1-4)');
  assert.equal(say('Развертки стен. Комната Иры (2)'), 'Розгортки стін. Комната Иры (2)');
  assert.equal(say('Развертки стенРазвертки стен'), 'Розгортки стін', 'the page has two tabs for this sheet');
  for (const own of ['Розетки кухни и ванной', 'Світло їдальні', 'constructor', 'H=30', '']) assert.equal(say(own), own);
  assert.deepEqual(Object.values(WORDS).filter(word => RUSSIAN.test(word) || word !== word.trim()), []);
});

test('no Russian word of the program is left on the sheets of a board', () => {
  const kinds = Object.keys(boards.KINDS), layings = Object.keys(boards.LAYING);
  for (const title of [...Object.values(boards.KINDS).map(({ title }) => title), ...Object.values(boards.LAYING)]) assert(Object.hasOwn(WORDS, title), title);
  boards.load({});
  const board = boards.setBoard({ name: 'ЩО-1', places: 6, per_row: 6 }), add = (kind, fields = {}) => boards.setDevice(board.id, { kind, ...fields }).id;
  const inlet = add('switch', { poles: '2' }), inverter = add('inverter'), change = add('changeover', { from: inlet, reserve: inverter });
  const first = kinds.filter(kind => !['generator', 'changeover', 'inverter'].includes(kind)).map(kind => add(kind, { from: change }));
  add('generator');
  const second = boards.setBoard({ name: 'ЩГ' }), feeder = boards.setLine(board.id, { name: 'ЩГ', device: first[0], laying: layings[0] });
  boards.setBoard({ id: second.id, fed_by: feeder.id });
  boards.setDevice(second.id, { kind: 'breaker' });
  for (const laying of layings) boards.setLine(board.id, { name: 'QF', device: first[1], laying });
  boards.setLine(board.id, {});
  const cables = [['wire_3_25', 'Кабель с сечением 3 x 2.5'], ['wire_earth_3_15', 'Кабель заземления 1 x 2.5'], ['wire_tv', 'Телевизионный кабель']];
  const types = cables.map(([type, title]) => ({ type, title, count: 2, length: 5 }));
  const survey = { lines: new Map(boards.all().flatMap(({ lines }) => lines).map(({ id }) => [id, { cables: [], types, length: 15 }])) };
  const found = [board, second].flatMap(own => ['board-diagram', 'board-parts', 'board-labels', 'board-protocol']
    .flatMap(name => at(name).sheets(own, { survey, withReserve: metres => metres * 1.1, date: '26.12.2026' })))
    .flatMap(({ title, svg }) => [title, ...[...svg.matchAll(/<text[^>]*>([^<]*)</g)].map(([, text]) => text)]);
  assert(found.length > 300);
  const words = new Set(Object.entries(WORDS).filter(([key, value]) => key !== value).map(([key]) => key));
  assert.deepEqual(found.filter(text => RUSSIAN.test(text) || words.has(text) || /(^|\s)(от|и|из|при|для линии|лист|нет|без сети)(\s|$)/i.test(text)), []);
  assert(found.some(text => text.includes('Телевізійний')) && found.some(text => text.includes('заземлення')));
});
