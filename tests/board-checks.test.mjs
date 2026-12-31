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
  assert.deepEqual(rules(), ['unknown:no_leakage', 'unknown:afdd_current', 'unknown:rcd_leakage']);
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
  assert.deepEqual(rules().filter(rule => /wet/.test(rule)).sort(), ['must:wet_afdd', 'must:wet_afdd', 'must:wet_light_poles']);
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
  boards.setDevice(board, { id: guard, current: null });
  assert.equal(only('backup_no_current').length, 1);
});
