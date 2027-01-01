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

test('an ordinary socket is not protected by more than 16 A', () => {
  const { group } = goodBoard();
  for (const [name, current, count] of [['socket', 20, 1], ['floor_socket', 20, 1], ['socket', 16, 0], ['socket_power', 32, 0]]) {
    line(add('breaker', group, { poles: '1', current, curve: 'B' }), 'wire_3_60', [{ ...socket, name }]);
    assert.equal(only('socket_rating').length, count, `${name} ${current} A`);
    boards.remove(boards.get(board).lines.at(-1).id);
  }
  line(add('breaker', group, { poles: '1', current: 20, curve: 'B' }), 'wire_3_25', [{ ...socket, name: 'socket' }]);
  assert.deepEqual([only('socket_rating').length, only('owner_limit').length], [0, 1], 'one remark is enough');
});

test('a board that follows the norm gets no remarks', () => {
  const { fire, group } = goodBoard();
  line(add('breaker', group, { poles: '1', current: 16, curve: 'C' }), 'wire_3_25', [socket, socket], [wetSocket]);
  line(add('breaker', fire, { poles: '1', current: 10, curve: 'B' }), 'wire_3_15', [lamp], [keys]);
  line(add('breaker', group, { poles: '2', current: 10, curve: 'B' }), 'wire_3_15', [wetLamp]);
  boards.setLine(board, { id: line(add('breaker', fire, { poles: '2', current: 32, curve: 'C' }), 'wire_3_60', [stove]), laying: 'B2' });
  assert.deepEqual(run(), []);
  boards.load({});
  assert.deepEqual(run(), [], 'no boards, nothing to say');
});

// ПУЕ:2026, 3.1.32, by hand: In <= 1.3 / 1.45 of the current in tables B.52.2 (single-phase) and B.52.4 (three-phase).
// For 4 mm² in plaster with three phases: 32 A * 1.3 / 1.45 = 28.7 A, so 25 A passes and 32 A does not.
const HIGHEST = {
  A2: { 3: [10, 16, 20, 25, 32], 5: [10, 13, 20, 25, 32] },
  B2: { 3: [13, 20, 25, 32, 40], 5: [13, 16, 20, 25, 40] },
  B1: { 3: [13, 20, 25, 32, 50], 5: [13, 16, 25, 32, 40] },
  C: { 3: [16, 20, 32, 40, 50], 5: [13, 20, 25, 32, 50] },
};
const RATINGS = [6, 10, 13, 16, 20, 25, 32, 40, 50, 63];

test('the way a cable is laid decides the highest breaker', () => {
  const { group } = goodBoard();
  const device = add('breaker', group, { curve: 'D' });
  ['15', '25', '40', '60', '100'].forEach((size, column) => {
    for (const cores of [3, 5]) {
      const id = line(device, `wire_${cores}_${size}`, [socket]);
      const levels = (laying, current) => {
        boards.setLine(board, { id, laying });
        boards.setDevice(board, { id: device, current, poles: cores === 5 ? '3' : '1' });
        return run().filter(found => found.line === id).map(({ level, rule }) => `${level}:${rule}`);
      };
      for (const [laying, limits] of Object.entries(HIGHEST)) {
        const good = limits[cores][column], bad = RATINGS[RATINGS.indexOf(good) + 1], place = `${cores}x${size} ${laying}`;
        assert(!levels(laying, good).some(found => found.startsWith('must')), `${good} A on ${place}`);
        assert.deepEqual(levels(laying, bad), ['must:breaker_cable'], `${bad} A on ${place}`);
        assert.match(only('breaker_cable')[0].text, new RegExp(` не больше ${good}\u00a0А\\.$`));
      }
      // Not said how: fine up to the worst way, a question up to the best one, a mistake above it.
      const [worst, best] = [HIGHEST.A2[cores][column], HIGHEST.C[cores][column]], own = { 15: 10, 25: 16 }[size] ?? Infinity;
      for (const current of RATINGS) {
        const expected = current > best ? ['must:breaker_cable']
          : [current > own && 'advice:owner_limit', current > worst && 'unknown:laying'].filter(Boolean);
        assert.deepEqual(levels(null, current), expected, `${current} A on ${cores}x${size}, laid in an unknown way`);
      }
      boards.remove(id);
    }
  });
  assert.throws(() => boards.setLine(board, { laying: 'E' }), /"laying" must be one of B2, B1, C, A2/);
});

test('the breaker has to protect the thinnest cable of the line', () => {
  const { group } = goodBoard();
  const device = add('breaker', group, { poles: '1', current: 25, curve: 'C' });
  line(device, 'wire_3_40', [socket]);
  const [{ level, clause, text }] = run();
  assert.deepEqual([level, clause], ['unknown', 'п. 8.7, ПУЕ:2026 п. 3.1.32']);
  assert.equal(text, 'Л1: QF2 Автомат C25 · 1P подходит для кабеля 4 мм², только если он проложен в трубе или узкой пустоте, без трубы в пустоте от 5 диаметров кабеля, в штукатурке или по стене. Укажите прокладку линии.');
  boards.setDevice(board, { id: device, current: 32 });
  assert.match(run()[0].text, /только если он проложен в штукатурке или по стене\./);

  const id = line(device, 'wire_3_25', [socket], [socket]);
  cables.at(-1).type = 'wire_3_15';
  assert.match(only('breaker_cable')[0].text, /^Л2: QF2 Автомат C32 · 1P слишком велик для кабеля 1,5 мм²: в штукатурке или по стене не больше 16\u00a0А\.$/);
  boards.setLine(board, { id, device: add('breaker', group, { poles: '1', current: 16 }), laying: 'C' });
  assert.match(only('owner_limit')[0].text, /у вас принято не больше 10\u00a0А/);
  boards.setDevice(board, { id: device, current: null });
  assert.deepEqual(only('no_current').map(({ level }) => level), ['unknown']);
});

test('a line without a breaker, a device or a cable', () => {
  const { group } = goodBoard();
  const inlet = boards.get(board).devices[0].id;
  const id = line(group, 'wire_3_100', [socket]);
  boards.setLine(board, { id, laying: 'B2' });
  assert.deepEqual(run(), [], 'the inlet breaker of 40 A protects 10 mm² in a conduit');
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
  assert.deepEqual(rules(), ['unknown:no_leakage', 'unknown:rcd_leakage']);

  boards.setDevice(board, { id: device, leakage: 30 });
  boards.setDevice(board, { id: fire, leakage: 30, selective: false });
  assert.deepEqual(rules(), ['must:rcd_ratio', 'unknown:rcd_delay'], 'told once, however many RCDs follow');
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
  assert.deepEqual(rules(), ['must:wet_rcd', 'must:wet_light_poles', 'advice:fire_rcd']);
  boards.setDevice(board, { id: single, poles: '1N', from: add('rcd', afdd, { leakage: 300 }) });
  assert.deepEqual(run().map(({ rule, clause }) => [rule, clause]), [['wet_rcd', 'п. 7.25, ДСТУ HD 60364-7-701']], '300 mA protects from fire, not people');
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
  const mixed = line(breaker(16), 'wire_3_25', [socket], []);
  cables.at(-1).type = 'wire_2_25'; // from the board to a junction box
  expect('no_earth', mixed);
  expect('no_earth', line(breaker(10), 'wire_2_15', [keys, lamp])); // the lamp has no PE
  expect('no_earth', line(breaker(10), 'wire_2_15', [{ kind: 'heat', wet: false }]));
  expect('stove_section', line(breaker(20, '2'), 'wire_3_40', [stove]));
  line(breaker(13, '3', fire), 'wire_5_25', [stove]);
  expect('phase_conflict', undefined); // three phases behind the inlet of one
  expect('stove_phases', line(breaker(20, '2'), 'wire_5_40', [stove])); // one phase or two
  expect('stove_line', line(breaker(25, '2'), 'wire_3_60', [stove, socket]));
  expect('stove_section', line(breaker(20, '1N'), 'wire_5_40', [stove])); // five cores, but one phase
  line(breaker(10), 'wire_5_15', [keys], [lamp]); // one phase and several switched cores
  expect('mixed_line', line(breaker(10), 'wire_3_15', [socket], [keys]));
  const found = run().map(({ rule, line }) => [rule, line]);
  assert.deepEqual(found.sort(), expected.sort());
});

test('the checks go on through the board that feeds this one', () => {
  const { group, inlet } = goodBoard();
  const feeder = add('breaker', inlet, { poles: '2', current: 25, curve: 'C' });
  const toGarage = line(feeder, 'wire_3_60', []);
  assert.deepEqual(rules(), ['advice:fire_rcd', 'advice:afdd'], 'without a board behind it, it is a line like others');
  const main = board;
  board = boards.setBoard({ name: 'Гараж', fed_by: toGarage }).id;
  assert.deepEqual(rules(), [], 'the SPD of the main board covers both');
  const cable = cables.find(({ id }) => boards.findLine(toGarage).line.cables.includes(id));
  cable.type = 'wire_3_15';
  assert.deepEqual(only('feeder_section').map(({ level }) => level), ['unknown'], 'only a feeder of an apartment needs 2.5 mm²');
  cable.type = 'wire_3_60';
  const id = line(add('breaker', null, { poles: '1', current: 16 }), 'wire_3_25', [socket]);
  assert.deepEqual(run().map(({ rule, board, line }) => [rule, board, line]), [['socket_rcd', board, id], ['fire_rcd', board, undefined], ['afdd', board, undefined]]);
  boards.setDevice(main, { id: feeder, from: group });
  assert.deepEqual(rules(), []);
  const first = line(null, 'wire_3_25', [socket]);
  boards.setLine(board, { id: first, device: add('switch', null, { poles: '2', current: 40 }) });
  assert.match(only('breaker_cable')[0].text, /^Л2: QF\d Автомат C25/, 'the breaker of the main board protects it');

  boards.load({});
  board = boards.setBoard({}).id;
  assert.deepEqual(rules(), [], 'an empty board is not a mistake');
  add('breaker', null, { poles: '2', current: 25 });
  assert.deepEqual(rules(), ['must:no_spd']);
});

test('electric heating needs an RCD and arc fault detection', () => {
  const { inlet, afdd, group } = goodBoard();
  const device = add('breaker', inlet, { poles: '2', current: 16 });
  const id = line(device, 'wire_3_25', [{ kind: 'heat', wet: false }]);
  assert.deepEqual(only('heat').map(({ clause, text }) => [clause, text]), [['п. 13.1', 'Л1: электрическому обогреву нужно УЗО и УЗДП.']]);
  assert.deepEqual(only('afdd'), []);
  boards.setDevice(board, { id: device, from: afdd });
  assert.match(only('heat')[0].text, /нужно УЗО\.$/);
  boards.setDevice(board, { id: device, from: group });
  assert.deepEqual(run(), []);
  boards.remove(id);
});

test('an SPD protects what is fed from its board and below, not above', () => {
  const inlet = add('breaker', null, { poles: '2', current: 40 });
  const feeder = line(inlet, 'wire_3_100', []);
  const main = board;
  board = boards.setBoard({ name: 'Квартира', fed_by: feeder }).id;
  add('spd', null, { poles: '2', spd_type: '2' });
  assert.deepEqual(only('no_spd'), [], 'the board on the staircase feeds nothing but this one');
  board = main;
  // A socket on the way to the other board is fed from here, whatever else the line does.
  consumers.set(cables[0].id, [socket]);
  cables[0].type = 'wire_2_60';
  assert.deepEqual(only('no_spd').map(({ board }) => board), [main]);
  assert.deepEqual(only('no_earth').map(({ line }) => line), [feeder]);
});

test('a missing residual current is told even when others are known', () => {
  const { fire } = goodBoard();
  const blank = add('rcd', fire, { poles: '2', current: 25 });
  assert.deepEqual(rules(), ['unknown:rcd_leakage']);
  boards.setDevice(board, { id: fire, leakage: 60 });
  assert.deepEqual(rules(), ['must:rcd_ratio', 'unknown:rcd_leakage']);

  // A file may hold anything; what is not a number must not pass for a good one.
  const plan = {};
  boards.save(plan);
  const file = JSON.parse(JSON.stringify(plan));
  const [first, , , upper, group, last] = file.boards[board].devices;
  first.current = true;
  last.selective = 'false';
  upper.leakage = '300';
  group.leakage = null;
  last.leakage = 'x';
  boards.load(file);
  assert.deepEqual(boards.get(board).devices.slice(3).map(({ leakage }) => leakage), [300, undefined, undefined]);
  line(add('breaker', group.id, { poles: '1', current: 16 }), 'wire_3_25', [socket]);
  assert.deepEqual(rules(), ['unknown:no_leakage', 'unknown:no_current', 'unknown:afdd_current', 'unknown:rcd_leakage']);
  const { device } = boards.findDevice(blank);
  assert.deepEqual([device.current, 'selective' in device, 'current' in boards.get(board).devices[0]], [25, false, false]);
});

// ---- a second supply ----

test('protection before a change-over switch does not count on the second supply', () => {
  const inlet = add('breaker', null, { poles: '2', current: 16, curve: 'C' }), rcd = add('rcd', inlet, { poles: '2', current: 40, leakage: 30 });
  const generator = add('generator', null, { current: 20 });
  const change = add('changeover', rcd, { reserve: generator, poles: '2', transfer: 'manual' });
  line(change, 'wire_3_25', [socket]);
  assert.match(only('backup_no_breaker')[0].text, /при питании от «G1 Генератор»/);
  assert.equal(only('backup_rcd').length, 1);
  assert(!rules().includes('must:socket_rcd'), 'from the grid the socket is protected');
  assert.deepEqual(only('backup_fire_rcd'), [], 'said once about a line');

  // A breaker of the generator that is too big for the cable, then a proper one, then an RCD behind the switch.
  const guard = add('breaker', generator, { poles: '2', current: 32, curve: 'C' });
  boards.setDevice(board, { id: change, reserve: guard });
  assert.equal(only('backup_no_breaker').length, 0);
  assert.match(only('backup_breaker_cable')[0].text, /«G1 Генератор»: .*C32.* слишком велик/);
  boards.setDevice(board, { id: guard, current: 16 });
  assert.equal(only('backup_breaker_cable').length, 0);
  const group = add('rcd', change, { poles: '2', current: 40, leakage: 30 });
  boards.setLine(board, { id: boards.get(board).lines[0].id, device: group });
  assert.equal(only('backup_rcd').length, 0);
});

test('on its battery an inverter leaves behind it only what stands after it', () => {
  const inlet = add('breaker', null, { poles: '2', current: 16, curve: 'C' }), rcd = add('rcd', inlet, { poles: '2', current: 40, leakage: 30 });
  const inverter = add('inverter', rcd, { current: 16 });
  const kitchen = line(inverter, 'wire_3_25', [socket]);
  assert.deepEqual([only('backup_no_breaker').length, only('backup_rcd').length], [1, 1]);
  const own = add('rcbo', inverter, { poles: '1N', current: 16, curve: 'C', leakage: 30 });
  boards.setLine(board, { id: kitchen, device: own });
  assert.deepEqual([only('backup_no_breaker').length, only('backup_rcd').length], [0, 0]);
  assert.match(only('backup_earth')[0].text, /своё заземление/);
});

test('what is unknown about a change-over switch is asked for', () => {
  const change = add('changeover', add('breaker', null, { poles: '2', current: 16, curve: 'C' }));
  line(change, 'wire_3_25', [lamp]);
  const asked = () => run().filter(({ device }) => device === change).map(({ rule }) => rule).sort();
  assert.deepEqual(asked(), ['no_poles', 'no_second_supply', 'transfer']);
  assert.equal(only('transfer')[0].clause, 'п. 14.6');
  const second = add('breaker', null, { poles: '2', current: 16, curve: 'C' });
  boards.setDevice(board, { id: change, reserve: second, transfer: 'auto', poles: '1' });
  assert.deepEqual(asked(), ['backup_neutral', 'same_supply']);
  const generator = add('generator', null);
  assert.equal(only('unused_source').length, 1);
  boards.setDevice(board, { id: change, reserve: generator, poles: '2' });
  assert.deepEqual([asked(), only('unused_source').length, only('backup_earth').length], [[], 0, 1]);
});

test('a board without a second supply hears nothing about it', () => {
  const inlet = add('breaker', null, { poles: '2', current: 16, curve: 'C' });
  line(inlet, 'wire_3_25', [socket]);
  assert(!rules().some(rule => /backup|second|transfer|source/.test(rule)));
});

test('the rules for a bathroom hold on every supply', () => {
  const grid = add('breaker', null, { poles: '2', current: 10, curve: 'B' }), afdd = add('afdd', grid, { poles: '2', current: 40, leakage: 30 });
  const generator = add('generator', null), guard = add('breaker', generator, { poles: '1', current: 10, curve: 'B' }), rcd = add('rcd', guard, { poles: '2', current: 25, leakage: 30 });
  const change = add('changeover', afdd, { reserve: rcd, poles: '2', transfer: 'manual' });
  line(change, 'wire_3_15', [wetSocket]);
  line(change, 'wire_3_15', [wetLamp]);
  assert.deepEqual(rules().filter(rule => /wet/.test(rule)), ['must:backup_wet_afdd', 'must:backup_wet_afdd', 'must:backup_wet_light_poles']);
  boards.setDevice(board, { id: change, from: rcd, reserve: afdd });
  assert.deepEqual(rules().filter(rule => /wet/.test(rule)), ['must:backup_wet_afdd', 'must:backup_wet_afdd', 'must:backup_wet_light_poles'], 'the same when the grid has the second input');
});

test('RCDs in a row are compared on every supply', () => {
  const grid = add('breaker', null, { poles: '2', current: 16, curve: 'C' });
  const spare = add('rcd', add('generator', null), { poles: '2', current: 25, leakage: 30 });
  const change = add('changeover', grid, { reserve: spare, poles: '2', transfer: 'manual' });
  line(add('rcd', change, { poles: '2', current: 25, leakage: 30 }), 'wire_3_25', [socket]);
  assert.deepEqual([only('rcd_ratio').map(({ device }) => device), only('rcd_delay').map(({ device }) => device)], [[spare], [spare]]);
});

test('the breaker of the second supply decides how many cores are loaded there', () => {
  const generator = add('generator', null), guard = add('breaker', generator, { poles: '3', current: 20, curve: 'C' });
  const change = add('changeover', add('breaker', null, { poles: '2', current: 16, curve: 'C' }), { reserve: guard, poles: '4', transfer: 'manual' });
  const own = line(change, 'wire_5_25', [lamp]);
  boards.setLine(board, { id: own, laying: 'B2' });
  assert.equal(only('backup_breaker_cable').length, 1); // 16 A at most for three loaded cores of 2.5 mm² laid as B2
  boards.setBoard({ id: board, phases: '1' });
  assert.equal(only('backup_breaker_cable').length, 1, 'one phase of the grid says nothing about the generator');
  assert.deepEqual(only('phase_conflict').filter(({ device }) => device === guard), []);
  boards.setDevice(board, { id: guard, poles: null });
  assert.equal(only('backup_breaker_cable').length, 1, 'nor does it when the poles are not given');
  boards.setDevice(board, { id: guard, poles: '2' });
  assert.deepEqual(only('backup_breaker_cable'), []); // two loaded cores stand 20 A
  boards.setDevice(board, { id: guard, poles: '3' });
  boards.setDevice(board, { id: guard, current: null });
  assert.equal(only('backup_no_current').length, 1);
});

test('what the user has decided to do without is not recommended again', () => {
  const inlet = add('breaker', null, { poles: '2', current: 40, curve: 'C' });
  line(add('breaker', add('rcd', inlet, { poles: '2', leakage: 30 }), { poles: '1', current: 16, curve: 'B' }), 'wire_3_25', [socket]);
  const light = line(add('breaker', inlet, { poles: '2', current: 10, curve: 'B' }), 'wire_3_15', [lamp]);
  const about = () => rules().filter(rule => /spd|fire_rcd|afdd/.test(rule));
  assert.deepEqual(about(), ['must:no_spd', 'advice:fire_rcd', 'advice:afdd']);
  for (const what of ['rcd', 'afdd']) boards.protect(board, what, 'no');
  assert.deepEqual(about(), ['must:no_spd']);
  // Surge protection may be left out only under the terms of the code, so they are told: ПУЕ:2026, 2.1.82.
  boards.protect(board, 'spd', 'no');
  assert.deepEqual(only('no_spd').map(({ level, clause, text }) => [level, /2\.1\.82/.test(clause), /в земле/.test(text)]), [['advice', true, true]]);
  // What the code demands stays demanded, whatever was decided for the whole board.
  consumers.set(cables[1].id, [wetLamp]);
  assert.deepEqual(about(), ['must:wet_afdd', 'advice:no_spd']);
  consumers.set(cables[1].id, [lamp]);
  // A board that is fed from here goes by the same decisions.
  const feeder = line(inlet, 'wire_3_60'), first = board;
  boards.remove(light);
  board = boards.setBoard({ name: 'ЩГ', fed_by: feeder }).id;
  line(add('breaker', null, { poles: '1', current: 10, curve: 'B' }), 'wire_3_15', [lamp]);
  assert.deepEqual(run().filter(({ rule }) => /spd|fire_rcd|afdd/.test(rule)).map(({ rule, level, board }) => [rule, level, board]), [['no_spd', 'advice', first], ['no_spd', 'advice', board]]);
});

test('a main breaker before the board stands before its arc fault device too', () => {
  const afdd = add('afdd', null, { poles: '2', current: 25 }), about = () => rules().filter(rule => /afdd_/.test(rule));
  const outside = value => { boards.setBoard({ id: board, inlet: value }); return about(); };
  assert.deepEqual([outside(null), outside(25), outside(32)], [['must:afdd_breaker'], [], ['must:afdd_current']]);
  boards.setDevice(board, { id: afdd, current: null });
  assert.deepEqual(about(), ['unknown:afdd_current']);
  // It stands before the boards behind this one as well, and a breaker on the way counts first.
  const feeder = line(null, 'wire_3_60'), top = board;
  boards.setDevice(board, { id: afdd, current: 40 });
  board = boards.setBoard({ name: 'ЩГ', fed_by: feeder }).id;
  add('afdd', null, { poles: '2', current: 25 });
  assert.deepEqual(only('afdd_current').map(({ board }) => board), [board]);
  boards.setLine(top, { id: feeder, device: boards.setDevice(top, { kind: 'breaker', from: null, poles: '2', current: 20 }).id });
  assert.deepEqual(only('afdd_current'), []);
});

test('an arc fault device needs its breaker on every supply', () => {
  boards.setBoard({ id: board, phases: '1', inlet: 25 });
  const guard = add('breaker', add('generator', null), { poles: '2', current: 25, curve: 'C' }), change = add('changeover', null, { reserve: guard, poles: '2', transfer: 'manual' });
  line(add('breaker', change, { poles: '1', current: 16, curve: 'B' }), 'wire_3_25', [socket]);
  const [afdd] = boards.protect(board, 'afdd', 'common');
  assert.equal(afdd.from, change);
  boards.setDevice(board, { id: afdd.id, current: 25 });
  const about = () => run().filter(({ rule }) => /^afdd_/.test(rule)).map(({ level, rule, text }) => [level + ':' + rule, text]);
  assert.deepEqual(about(), []);
  boards.setDevice(board, { id: guard, current: 40 });
  assert.deepEqual(about().map(([rule, text]) => [rule, /на 40 А, а должен быть не больше 25 А/.test(text)]), [['must:afdd_current', true]]);
  // What is known to be wrong is not hidden by what is not known.
  boards.setDevice(board, { id: guard, current: null });
  assert.deepEqual(about().map(([rule]) => rule), ['unknown:afdd_current']);
  boards.setBoard({ id: board, inlet: 32 });
  assert.deepEqual(about().map(([rule]) => rule), ['must:afdd_current']);
  boards.setBoard({ id: board, inlet: 25 });
  boards.remove(guard);
  boards.setDevice(board, { id: change, reserve: boards.get(board).devices.find(({ kind }) => kind === 'generator').id });
  assert.deepEqual(about().map(([rule, text]) => [rule, /нет автомата при питании от «G1/.test(text)]), [['must:afdd_breaker', true]]);
});

test('no breaker on one supply and too great a one on another are two remarks', () => {
  const change = add('changeover', add('breaker', null, { poles: '2', current: 40, curve: 'C' }), { reserve: add('generator', null), poles: '2', transfer: 'manual' });
  const afdd = add('afdd', change, { poles: '2', current: 25 });
  line(add('breaker', afdd, { poles: '1', current: 16, curve: 'B' }), 'wire_3_25', [socket]);
  assert.deepEqual(rules().filter(rule => /afdd_/.test(rule)), ['must:afdd_breaker', 'must:afdd_current']);
  boards.setDevice(board, { id: afdd, current: 40 });
  assert.deepEqual(rules().filter(rule => /afdd_/.test(rule)), ['must:afdd_breaker']);
  boards.setDevice(board, { id: afdd, current: null });
  assert.deepEqual(rules().filter(rule => /afdd_/.test(rule)), ['must:afdd_breaker'], 'the rating can wait');
});

test('a change-over switch needs a source, at whichever input', () => {
  const generator = add('generator', null), main = add('breaker', null, { poles: '2', current: 25 }), change = add('changeover', main, { reserve: generator, poles: '2', transfer: 'manual' });
  assert.deepEqual(only('same_supply'), []);
  boards.setDevice(board, { id: change, from: generator, reserve: main });
  assert.deepEqual(only('same_supply'), []);
  boards.setDevice(board, { id: change, from: add('breaker', null) });
  assert.deepEqual(only('same_supply').map(({ device }) => device), [change]);
});

test('protection before the second input counts for the grid that comes there', () => {
  const main = add('breaker', null, { poles: '2', current: 40, curve: 'C' }), afdd = add('afdd', main, { poles: '2', current: 40 }), fire = add('rcd', afdd, { poles: '2', current: 63, leakage: 300, selective: true });
  const guard = add('breaker', add('generator', null), { poles: '2', current: 20, curve: 'C' }), change = add('changeover', guard, { reserve: fire, poles: '2', transfer: 'manual' });
  line(add('breaker', change, { poles: '1', current: 10, curve: 'B' }), 'wire_3_15', [lamp]);
  const about = () => rules().filter(rule => /fire_rcd|afdd$/.test(rule));
  assert.deepEqual(about(), ['advice:backup_fire_rcd', 'advice:backup_afdd']);
  boards.setDevice(board, { id: change, from: fire, reserve: guard });
  assert.deepEqual(about(), ['advice:backup_fire_rcd', 'advice:backup_afdd']);
});

test('the breaker before the board stands on one inlet only', () => {
  boards.setBoard({ id: board, inlet: 25 });
  const second = add('switch', null, { poles: '2' }), change = add('changeover', null, { reserve: second, poles: '2', transfer: 'manual' });
  const afdd = add('afdd', change, { poles: '2', current: 25 });
  line(add('breaker', afdd, { poles: '1', current: 16, curve: 'B' }), 'wire_3_25', [socket]);
  assert.deepEqual(only('afdd_breaker').map(({ device, text }) => [device, /нет автомата при питании от второго ввода/.test(text)]), [[afdd, true]]);
  boards.setDevice(board, { id: second, kind: 'breaker', current: 25 });
  assert.deepEqual(rules().filter(rule => /afdd_/.test(rule)), []);
});

test('the common protection has to work on every supply', () => {
  const main = add('breaker', null, { poles: '2', current: 40, curve: 'C' }), fire = add('rcd', main, { poles: '2', current: 63, leakage: 300, selective: true }), afdd = add('afdd', fire, { poles: '2', current: 40 });
  const change = add('changeover', afdd, { reserve: add('breaker', add('generator', null), { poles: '2', current: 20, curve: 'C' }), poles: '2', transfer: 'manual' });
  const light = line(add('breaker', change, { poles: '1', current: 10, curve: 'B' }), 'wire_3_15', [lamp]);
  line(add('breaker', add('rcd', change, { poles: '2', current: 40, leakage: 30 }), { poles: '1', current: 16, curve: 'B' }), 'wire_3_25', [socket]);
  const about = () => run().filter(({ rule }) => /^(backup_)?(fire_rcd|afdd)$/.test(rule)).map(({ level, rule, text }) => [`${level}:${rule}`, text.match(/Л\d/g).join()]);
  assert.deepEqual(about(), [['advice:backup_fire_rcd', 'Л1'], ['advice:backup_afdd', 'Л1,Л2']], 'the sockets have an RCD of their own');
  // A bathroom has to have it on every supply. That is said about the line itself.
  const { cables: [cable] } = boards.get(board).lines.find(({ id }) => id === light);
  consumers.set(cable, [wetLamp]);
  assert.deepEqual([about(), only('backup_wet_afdd').map(({ line }) => line)], [[['advice:backup_fire_rcd', 'Л1'], ['advice:backup_afdd', 'Л2']], [light]]);
  consumers.set(cable, [lamp]);
  // Taken away and chosen again it stands behind the switch.
  for (const id of [fire, afdd]) boards.remove(id);
  assert.deepEqual(about(), [['advice:fire_rcd', 'Л1'], ['advice:afdd', 'Л1,Л2']]);
  for (const [what, choice] of [['rcd', '300'], ['afdd', 'common']]) boards.protect(board, what, choice);
  assert.deepEqual(about(), []);
});

test('surge protection of the generator does not protect from the grid', () => {
  const generator = add('generator', null), change = add('changeover', add('breaker', null, { poles: '2', current: 25, curve: 'C' }), { reserve: generator, poles: '2', transfer: 'manual' });
  line(add('breaker', change, { poles: '1', current: 10, curve: 'B' }), 'wire_3_15', [lamp]);
  boards.setDevice(board, { kind: 'spd', from: generator });
  assert.equal(only('no_spd').length, 1);
  boards.setDevice(board, { kind: 'spd', from: change });
  assert.deepEqual(only('no_spd'), []);
});

test('one phase at the inlet makes five cores one phase, and poles that do not agree are asked about', () => {
  line(add('breaker', null, { current: 25, curve: 'C' }), 'wire_5_40', [stove]);
  const stoves = () => rules().filter(rule => /stove/.test(rule)), phases = value => boards.setBoard({ id: board, phases: value });
  assert.deepEqual(stoves(), [], 'five cores and no poles may be three phases');
  phases('1');
  assert.deepEqual(stoves(), ['must:stove_section'], 'a stove on one phase needs 6 mm²');
  const own = boards.get(board).devices[0].id;
  boards.setDevice(board, { id: own, poles: '2' });
  assert.deepEqual(stoves(), ['must:stove_section'], 'two poles cannot be two phases then');
  phases(null);
  assert.deepEqual(stoves(), ['unknown:stove_phases']);
  boards.setDevice(board, { id: own, poles: null });
  phases('3');
  assert.deepEqual(stoves(), []);

  const main = add('breaker', null, { poles: '2', current: 40 }), rcd = add('rcd', main, { poles: '4', leakage: 30 }), conflicts = () => only('phase_conflict').map(({ device }) => device);
  boards.setDevice(board, { id: boards.get(board).devices[0].id, from: rcd });
  phases(null);
  assert.deepEqual(conflicts(), [rcd], 'the devices alone');
  phases('3');
  assert.deepEqual(conflicts(), [main, rcd]);
  boards.setDevice(board, { id: main, poles: '4' });
  assert.deepEqual(conflicts(), []);
  phases('1');
  assert.deepEqual(conflicts(), [main], 'one remark is enough for a chain of three-phase devices');
});

test('a single-phase device cannot be there for three phases', () => {
  boards.setBoard({ id: board, phases: '1' });
  const [fire] = boards.protect(board, 'rcd', '300'), conflicts = () => only('phase_conflict').map(({ device, text }) => [device, /ввод указан трёхфазный/.test(text) || text.match(/L\d/g).join()]);
  assert.equal(fire.poles, '2');
  assert.deepEqual(conflicts(), []);
  boards.setBoard({ id: board, phases: '3' });
  assert.deepEqual(conflicts(), [[fire.id, true]], 'it has two poles since the time of one phase');
  for (const phase of ['L3', 'L1', 'L2']) line(add('breaker', fire.id, { poles: '1', current: 16, curve: 'B', phase }), 'wire_3_25', [socket]);
  assert.deepEqual(conflicts(), [[fire.id, 'L1,L2,L3']]);
  boards.setBoard({ id: board, phases: null });
  assert.deepEqual(conflicts(), [[fire.id, 'L1,L2,L3']], 'whatever is said about the inlet');
  // With a phase of its own it still stands there for the whole board, and what is on another phase is told about each device.
  boards.setBoard({ id: board, phases: '3' });
  boards.setDevice(board, { id: fire.id, phase: 'L1' });
  assert.deepEqual(only('phase_conflict').map(({ device, text }) => [device === fire.id, text.match(/ввод указан трёхфазный|указана фаза L\d/)[0]]), [[true, 'ввод указан трёхфазный'], [false, 'указана фаза L3'], [false, 'указана фаза L2']]);
  boards.setDevice(board, { id: fire.id, phase: null });
  boards.setDevice(board, { id: fire.id, poles: '4' });
  assert.deepEqual(conflicts(), []);
  // One of several that share the phases is right.
  boards.setBoard({ id: board, phases: '3' });
  boards.setDevice(board, { id: fire.id, poles: '2' });
  for (const { id, phase } of [...boards.get(board).devices]) if (phase === 'L2' || phase === 'L3') boards.setDevice(board, { id, from: null });
  assert.deepEqual(conflicts(), []);
});

test('a main breaker without a rating is asked about', () => {
  const [main] = boards.protect(board, 'breaker', null), about = () => only('no_current').map(({ device, line }) => device || line);
  assert.deepEqual(about(), [main.id]);
  const own = line(add('breaker', main.id, { poles: '1', current: 16, curve: 'B' }), 'wire_3_25', [socket]);
  assert.deepEqual(about(), [main.id]);
  const direct = line(main.id, 'wire_3_60', [stove]);
  assert.deepEqual(about(), [direct], 'the line on it says so already');
  boards.setDevice(board, { id: main.id, current: 40 });
  assert.deepEqual([about(), typeof own], [[], 'string']);
});

test('what goes past the main breaker of the user is told', () => {
  const [main] = boards.protect(board, 'breaker', 40), about = () => only('past_main').map(({ level, clause, device }) => [level, clause, device]);
  line(add('breaker', main.id, { poles: '1', current: 16, curve: 'B' }), 'wire_3_25', [socket]);
  const rcd = add('rcd', null, { poles: '2', current: 40, leakage: 30 }), stray = add('breaker', rcd, { poles: '1', current: 16, curve: 'B' });
  assert.deepEqual(about(), [], 'it feeds nothing yet');
  const id = line(stray, 'wire_3_25', [socket]);
  assert.deepEqual(about(), [['unknown', null, rcd]], 'the first device tells enough');
  assert.match(only('past_main')[0].text, /^QD1 УЗО 40 А · 2P · 30 мА: питание идёт мимо вводного автомата «QF1 Автомат 40 А»/);
  // With another breaker before the board this one is no longer for all, so the section asks again and nobody has to be told.
  boards.setBoard({ id: board, inlet: 63 });
  assert.deepEqual([about(), boards.undecided(boards.get(board)).includes('rcd')], [[], true]);
  boards.setBoard({ id: board, inlet: null });
  // A supply of its own does not go past it.
  boards.setLine(board, { id, device: add('breaker', add('generator'), { poles: '1', current: 16, curve: 'B' }) });
  assert.deepEqual(about(), []);
  boards.setLine(board, { id, device: stray });
  boards.setDevice(board, { id: rcd, from: main.id });
  assert.deepEqual(about(), []);
});

test('protection of the board does not belong before the meter', () => {
  const about = () => only('before_meter').map(({ level, clause, device }) => [level, clause, boards.findDevice(device).device.kind]).sort(), advice = kind => ['advice', 'п. 16.4', kind];
  const group = from => line(add('breaker', from, { poles: '1', current: 16, curve: 'B' }), 'wire_3_25', [socket]);
  // Wherever the user puts the main breaker, protect() finds the right place.
  for (const isFirst of [false, true]) {
    boards.load({});
    board = boards.setBoard({ name: 'ЩО-1', phases: '1' }).id;
    const meter = isFirst ? null : add('meter', null), [main] = boards.protect(board, 'breaker', 40), last = isFirst ? add('meter', main.id) : main.id;
    group(last);
    for (const [what, choice] of [['spd', '2'], ['afdd', 'common'], ['rcd', '300']]) boards.protect(board, what, choice);
    assert.deepEqual(about(), [], isFirst ? 'main breaker, meter' : 'meter, main breaker');
    if (meter) continue;
    // The user may move them.
    for (const { id, kind } of [...boards.get(board).devices]) if (kind === 'spd') boards.setDevice(board, { id, from: main.id });
    assert.deepEqual(about(), [advice('spd')]);
  }
  boards.load({});
  board = boards.setBoard({ name: 'ЩО-1', phases: '1', inlet: 40 }).id;
  const afdd = add('afdd', add('rcd', null, { poles: '2', leakage: 300, selective: true }), { poles: '2' }), meter = add('meter', afdd);
  add('spd', add('breaker', null, { current: 32 }), { spd_type: '2' });
  group(meter);
  assert.deepEqual(about(), ['afdd', 'rcd', 'spd'].map(advice));
  assert.match(only('before_meter').at(-1).text, /: стоит до счётчика «PI1 Счётчик»\. Если счётчик расчётный/);
  // A breaker with an RCD inside is told as well.
  boards.setDevice(board, { id: boards.upstream(boards.get(board), afdd).at(-1).id, kind: 'rcbo' });
  boards.setDevice(board, { id: afdd, kind: 'breaker' });
  assert.deepEqual(about(), ['rcbo', 'spd'].map(advice));
  boards.setDevice(board, { id: afdd, kind: 'afdd' });
  // Surge protection of another supply has nothing to do with it, and neither has an RCD that still waits for its lines.
  const generator = add('generator'), second = add('breaker', null, { current: 25 }), change = add('changeover', add('changeover', meter, { reserve: second }), { reserve: generator });
  [generator, second].forEach(from => add('spd', from));
  group(change);
  add('rcd', afdd, { poles: '2', leakage: 30 });
  assert.equal(about().length, 3);
  // A meter of a single group is not that of the board.
  group(afdd);
  assert.deepEqual(about(), []);
});

test('the inputs of a change-over switch may be swapped: the phases come from the way past an inverter', () => {
  const meter = add('meter', null, { poles: '4' }), inverter = add('inverter', meter, { poles: '2' }), change = add('changeover', inverter, { poles: '4', reserve: meter });
  for (const phase of ['L1', 'L2']) line(add('breaker', change, { poles: '1', current: 16, curve: 'B', phase }), 'wire_3_25', [socket]);
  assert.deepEqual(only('phase_conflict'), []);
  const before = run();
  boards.setDevice(board, { id: change, from: meter, reserve: inverter });
  assert.deepEqual(run(), before);
  // Without that way there is one phase for all of them.
  boards.setDevice(board, { id: change, from: inverter, reserve: null });
  assert.deepEqual(only('phase_conflict').map(({ device }) => device), [inverter]);
});
