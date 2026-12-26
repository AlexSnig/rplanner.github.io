// The checks against ДБН В.2.5-23:2025 without a browser. How consumers are read from the drawing is tested in mcp/tests/boards.test.mjs.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const boards = require('../files/js/v2/boards.js'), checks = require('../files/js/v2/board-checks.js');

let cables, consumers, board;
beforeEach(() => {
  boards.load({});
  cables = [];
  consumers = new Map();
  board = boards.setBoard({ name: 'ЩО-1' }).id;
});

const add = (kind, from, fields) => boards.setDevice(board, { kind, from, ...fields }).id;
// A line with one cable of the given type for every list of consumers.
const line = (device, type, ...ends) => {
  const ids = ends.map(to => {
    const id = 'c' + cables.length;
    cables.push({ id, type, title: type, length: 1, ends: [] });
    consumers.set(id, to);
    return id;
  });
  return boards.setLine(board, { device, cables: ids }).id;
};
const run = () => checks.check(boards.survey({ cables, boxes: new Set() }), consumers);
const rules = () => run().map(({ level, rule }) => `${level}:${rule}`);
const only = rule => run().filter(found => found.rule === rule);

const socket = { kind: 'socket', wet: false }, wetSocket = { kind: 'socket', wet: true };
const lamp = { kind: 'lamp', wet: false }, wetLamp = { kind: 'lamp', wet: true };
const stove = { kind: 'stove', wet: false }, keys = { kind: 'switch', wet: false };

// Inlet breaker → SPD, arc fault detection, fire RCD of type S → group RCD.
const goodBoard = () => {
  const inlet = add('breaker', null, { poles: '2', current: 40, curve: 'C' });
  add('spd', inlet, { poles: '2', spd_type: '2' });
  const afdd = add('afdd', inlet, { poles: '2', current: 40 });
  const fire = add('rcd', afdd, { poles: '2', current: 63, leakage: 300, selective: true });
  return { inlet, afdd, fire, group: add('rcd', fire, { poles: '2', current: 40, leakage: 30 }) };
};

test('a board that follows the norm gets no remarks', () => {
  const { fire, group } = goodBoard();
  line(add('breaker', group, { poles: '1', current: 16, curve: 'C' }), 'wire_3_25', [socket, socket], [wetSocket]);
  line(add('breaker', fire, { poles: '1', current: 10, curve: 'B' }), 'wire_3_15', [lamp], [keys]);
  line(add('breaker', group, { poles: '2', current: 10, curve: 'B' }), 'wire_3_15', [wetLamp]);
  line(add('breaker', fire, { poles: '2', current: 32, curve: 'C' }), 'wire_3_60', [stove]);
  assert.deepEqual(run(), []);
  boards.load({});
  assert.deepEqual(run(), [], 'no boards, nothing to say');
});

test('the breaker has to protect the thinnest cable of the line', () => {
  const { group } = goodBoard();
  // Section, the highest rating that passes and the next standard one. Two loaded cores, then three.
  for (const [type, poles, good, bad] of [
    ['wire_3_15', '1', 10, 13], ['wire_3_25', '1', 16, 20], ['wire_3_40', '1', 25, 32], ['wire_3_60', '1', 32, 40], ['wire_3_100', '1', 40, 50],
    ['wire_5_15', '3', 10, 13], ['wire_5_25', '3', 16, 20], ['wire_5_40', '3', 20, 25], ['wire_5_60', '3', 25, 32], ['wire_5_100', '3', 32, 40],
    ['wire_5_40', '1', 25, 32],
  ]) {
    const device = add('breaker', group, { poles, current: good, curve: 'D' }), id = line(device, type, [socket]);
    assert.deepEqual(only('breaker_cable'), [], `${good} A on ${type}`);
    boards.setDevice(board, { id: device, current: bad });
    assert.deepEqual(only('breaker_cable').map(({ level, line }) => [level, line]), [['must', id]], `${bad} A on ${type}`);
    boards.remove(id);
  }
  const device = add('breaker', group, { poles: '1', current: 16, curve: 'C' });
  boards.assign('c0', line(device, 'wire_3_25', [socket])); // c0 is the 1.5 mm² cable from the loop above
  assert.match(only('breaker_cable')[0].text, /^Л1: Автомат C16 · 1P слишком велик для кабеля 1,5 мм²: не больше 10\u00a0А\.$/);
  boards.setDevice(board, { id: device, current: null });
  assert.deepEqual(rules(), ['unknown:no_current']);
});

test('a line without a breaker, a device or a cable', () => {
  const { group } = goodBoard();
  const inlet = boards.get(board).devices[0].id;
  const id = line(group, 'wire_3_100', [socket]);
  assert.deepEqual(run(), [], 'the inlet breaker of 40 A protects 10 mm²');
  boards.setDevice(board, { id: inlet, kind: 'switch' });
  assert.deepEqual(rules(), ['must:no_breaker', 'must:afdd_breaker']);
  boards.setLine(board, { id, device: null, cables: [] });
  assert.deepEqual(only('no_cable').concat(only('no_device')).map(({ level, line }) => [level, line]), [['unknown', id], ['unknown', id]]);
});

test('sockets need an RCD of 30 mA, and RCDs in a row have to be selective', () => {
  const { fire, group } = goodBoard();
  const device = add('breaker', fire, { poles: '1', current: 16, curve: 'C' });
  const id = line(device, 'wire_3_25', [socket]);
  assert.deepEqual(run().map(({ rule, clause, line }) => [rule, clause, line]), [['socket_rcd', 'п. 7.24', id]]);
  boards.setDevice(board, { id: device, from: group });
  assert.deepEqual(rules(), []);
  boards.setDevice(board, { id: device, from: fire, kind: 'rcbo', leakage: 10 });
  assert.deepEqual(rules(), [], 'an RCD with a breaker does both');
  boards.setDevice(board, { id: device, kind: 'rcbo', leakage: null });
  assert.deepEqual(rules(), ['unknown:no_leakage']);

  boards.setDevice(board, { id: device, leakage: 30 });
  boards.setDevice(board, { id: fire, leakage: 30, selective: false });
  assert.deepEqual(rules(), ['must:rcd_ratio', 'must:rcd_delay'], 'told once, however many RCDs follow');
  assert.match(only('rcd_ratio')[0].text, /не меньше 90 мА/);
  boards.setDevice(board, { id: fire, leakage: 100, selective: true });
  assert.deepEqual(rules(), []);

  // Without the fire RCD a line of lamps has none at all.
  const lamps = line(add('breaker', boards.get(board).devices[2].id, { poles: '1', current: 10 }), 'wire_3_15', [lamp]);
  assert.deepEqual(rules(), ['advice:fire_rcd']);
  assert.match(only('fire_rcd')[0].text, /^Л2: нет УЗО до 300 мА/);
  boards.remove(lamps);
});

test('a bathroom needs more', () => {
  const { inlet, afdd } = goodBoard();
  const single = add('breaker', afdd, { poles: '1', current: 10, curve: 'B' });
  line(single, 'wire_3_15', [wetLamp]);
  assert.deepEqual(rules(), ['must:wet_light_rcd', 'must:wet_light_poles', 'advice:fire_rcd']);
  boards.setDevice(board, { id: single, poles: null });
  assert.deepEqual(only('no_poles').length, 1);
  boards.remove(afdd);
  line(add('rcbo', inlet, { poles: '2', current: 16, curve: 'C', leakage: 30 }), 'wire_3_25', [wetSocket]);
  assert.deepEqual(only('wet_afdd').map(({ level, clause }) => [level, clause]), [['must', 'п. Д.3.6'], ['must', 'п. 7.25, п. Д.3.6']]);
  assert.deepEqual(only('afdd'), [], 'the demand is not repeated as an advice');
});

test('an arc fault device needs a breaker, a combined one brings its own', () => {
  const { afdd, inlet } = goodBoard();
  boards.setDevice(board, { id: afdd, current: 25 });
  assert.deepEqual(rules(), ['must:afdd_current']);
  boards.setDevice(board, { id: afdd, current: null });
  assert.deepEqual(rules(), ['unknown:afdd_current']);
  const combined = add('afdd', inlet, { poles: '1N', current: 16, curve: 'B', leakage: 30, rcd_type: 'A' });
  boards.setDevice(board, { id: afdd, current: 40 });
  line(combined, 'wire_3_25', [wetSocket]);
  assert.deepEqual(rules(), []);
  assert.equal(boards.ratings(boards.findDevice(combined).device), 'B16 · 1P+N · 30 мА · тип A');
  line(add('breaker', inlet, { poles: '1', current: 10 }), 'wire_3_15', [lamp]);
  assert.match(only('afdd')[0].text, /^Л2: нет УЗДП/);
});

test('cables: section, cores, stoves and mixed lines', () => {
  const { fire, group } = goodBoard();
  const breaker = (current, poles = '1', from = group) => add('breaker', from, { poles, current });
  const expected = [];
  const expect = (rule, id) => { expected.push([rule, id]); };
  const strip = { kind: 'strip', wet: false };
  expect('section', line(breaker(6), 'wire_2_07', [keys]));
  line(breaker(6), 'wire_2_07', [strip]);
  expect('no_earth', line(breaker(16), 'wire_2_25', [socket]));
  line(breaker(10), 'wire_2_15', [keys, lamp]);
  expect('stove_section', line(breaker(25, '2'), 'wire_3_40', [stove]));
  line(breaker(16, '3', fire), 'wire_5_25', [stove]);
  expect('stove_line', line(breaker(32, '2'), 'wire_3_60', [stove, socket]));
  expect('light_poles', line(breaker(10), 'wire_5_15', [lamp]));
  expect('mixed_line', line(breaker(10), 'wire_3_15', [socket], [keys]));
  const found = run().map(({ rule, line }) => [rule, line]);
  assert.deepEqual(found.sort(), expected.sort());
});

test('the checks go on through the board that feeds this one', () => {
  const { group, inlet } = goodBoard();
  const feeder = add('breaker', inlet, { poles: '2', current: 32, curve: 'C' });
  const toGarage = line(feeder, 'wire_3_60', []);
  assert.deepEqual(rules(), ['advice:fire_rcd', 'advice:afdd'], 'without a board behind it, it is a line like others');
  const main = board;
  board = boards.setBoard({ name: 'Гараж', fed_by: toGarage }).id;
  assert.deepEqual(rules(), [], 'the SPD of the main board covers both');
  const id = line(add('breaker', null, { poles: '1', current: 16 }), 'wire_3_25', [socket]);
  assert.deepEqual(run().map(({ rule, board, line }) => [rule, board, line]), [['socket_rcd', board, id], ['fire_rcd', board, undefined], ['afdd', board, undefined]]);
  boards.setDevice(main, { id: feeder, from: group });
  assert.deepEqual(rules(), []);
  const first = line(null, 'wire_3_25', [socket]);
  boards.setLine(board, { id: first, device: add('switch', null, { poles: '2', current: 40 }) });
  assert.match(only('breaker_cable')[0].text, /^Л2: Автомат C32/, 'the breaker of the main board protects it');

  boards.load({});
  board = boards.setBoard({}).id;
  assert.deepEqual(rules(), [], 'an empty board is not a mistake');
  add('breaker', null, { poles: '2', current: 25 });
  assert.deepEqual(rules(), ['must:no_spd']);
});
