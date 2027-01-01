// The calculation of lines without a browser. Every expected number is counted by hand from the formula in the comment.
// How the way to the farthest point is read from a real drawing is tested in mcp/tests/circuit-calc.test.mjs.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const boards = require('../files/js/v2/boards.js'), calc = require('../files/js/v2/circuit-calc.js');

let cables, reach, consumers, board;
beforeEach(() => {
  boards.load({});
  [cables, reach, consumers] = [[], new Map(), new Map()];
  board = boards.setBoard({ name: 'ЩО-1' }).id;
});

const OHMS = { 15: 12.1, 25: 7.41, 40: 4.61, 60: 3.08, 100: 1.83 };
const add = (kind, from, fields, to = board) => boards.setDevice(to, { kind, from, ...fields }).id;
const line = (device, type, metres, { to = board, ends = ['socket'], ...fields } = {}) => {
  const cable = 'c' + cables.length;
  cables.push({ id: cable, type, title: type, length: metres, ends: [] });
  consumers.set(cable, ends.map(kind => ({ kind, wet: false })));
  const { id } = boards.setLine(to, { device, cables: [cable], ...fields });
  reach.set(id, { metres, ohms: metres * OHMS[type.split('_')[2]] / 1000 });
  return id;
};
const survey = () => boards.survey({ cables, boxes: new Set() });
const result = id => calc.results(survey(), reach).find(({ line }) => line.id === id);
const remarks = () => calc.check(survey(), reach, consumers);
const rules = () => remarks().map(({ level, rule }) => `${level}:${rule}`);
const only = rule => remarks().filter(found => found.rule === rule);
const loops = (loop, loop_n = loop, id = board) => boards.setBoard({ id, loop, loop_n });
const parts = require('../files/js/v2/board-parts.js');
const near = (value, expected, by = 0.005) => assert.ok(Math.abs(value - expected) <= by, `${value} instead of ${expected}`);

test('a socket line: current, voltage drop and short circuit', () => {
  loops(0.5, 0.4);
  const id = line(add('breaker', null, { poles: '1', current: 16, curve: 'C' }), 'wire_3_25', 20, { load: 3500 });
  const found = result(id);
  near(found.current, 15.217); // 3500 / 230
  near(found.drop, 2.346); // 2 * 20 m * 7.41 Ω/km = 0.2964 Ω, * 1.1965 at 70 °C * 15.217 A / 230 V
  near(found.fault, 192.5, 0.1); // 2/3 * 230 / (0.5 + 0.2964)
  near(found.faultN, 220.2, 0.1); // 2/3 * 230 / (0.4 + 0.2964)
  assert.equal(found.trip, 160);
  near(found.highestLoop, 0.6619, 0.0001); // 2/3 * 230 / 160 - 0.2964
  assert.deepEqual(rules(), []);
});

test('resistance of the cores by IEC 60228', () => {
  assert.deepEqual(calc.OHMS, { 1.5: 12.1, 2.5: 7.41, 4: 4.61, 6: 3.08, 10: 1.83 }); // Ω/km, copper, 20 °C
});

test('a line that ends nowhere yet has the common limit', () => {
  line(add('breaker', null, { poles: '1', current: 16, curve: 'C' }), 'wire_3_25', 50, { load: 3680, ends: [] });
  assert.deepEqual(rules().filter(rule => /drop/.test(rule)), ['must:drop']);
});

test('a power factor raises the current but not the loss of voltage', () => {
  const id = line(add('breaker', null, { poles: '1', current: 16, curve: 'B' }), 'wire_3_25', 20, { load: 2300, cos: 0.8 });
  near(result(id).current, 12.5); // 2300 / (230 * 0.8)
  near(result(id).drop, 1.542); // the same 10 A in phase with the voltage: 0.2964 * 1.1965 * 10 / 230
});

test('a three-phase line loses voltage in one core', () => {
  const id = line(add('breaker', null, { poles: '3', current: 16, curve: 'C' }), 'wire_5_25', 30, { load: 9000 });
  near(result(id).current, 13.043); // 9000 / 3 / 230
  near(result(id).drop, 1.508); // 0.2223 Ω * 1.1965 * 13.043 / 230
  const single = line(add('breaker', null, { poles: '1', current: 16, curve: 'C' }), 'wire_5_25', 30, { load: 2300 });
  assert.equal(result(single).three, false, 'five cores behind one pole are one phase');
});

test('without a load the line is counted by its breaker, and nothing is called a mistake', () => {
  const device = add('breaker', null, { poles: '1', current: 16, curve: 'B' });
  const id = line(device, 'wire_3_15', 50);
  assert.equal(result(id).basis, 'breaker');
  near(result(id).drop, 10.071); // 1.21 Ω * 1.1965 * 16 / 230
  assert.deepEqual(rules().filter(rule => /drop/.test(rule)), ['unknown:drop_load']);
  boards.setLine(board, { id, load: 3000 });
  assert.deepEqual(rules().filter(rule => /drop/.test(rule)), ['must:drop']);
  boards.setLine(board, { id, load: 1000 }); // 4.35 A, 2.7 %
  assert.deepEqual(rules().filter(rule => /drop/.test(rule)), []);
});

test('light may lose 3 per cent, LED lamps what their maker allows', () => {
  const id = line(add('breaker', null, { poles: '1', current: 10, curve: 'B' }), 'wire_3_15', 50, { load: 1300, ends: ['lamp', 'switch'] });
  near(result(id).drop, 3.557); // 1.21 * 1.1965 * 5.652 / 230
  assert.deepEqual(rules().filter(rule => /drop/.test(rule)), ['unknown:drop_light']);
  boards.setLine(board, { id, load: 2000 }); // 5.47 %: the limit is not for LED lamps at all, 5.11
  assert.deepEqual(rules().filter(rule => /drop/.test(rule)), ['unknown:drop_light']);
  consumers.set('c0', [{ kind: 'lamp' }, { kind: 'socket' }]);
  assert.match(only('drop')[0].text, /5,47? %.*не больше 5 %|5,5 %.*не больше 5 %/, 'a socket on the same line may not');
});

test('the load has to fit the breaker, also that of several lines together', () => {
  const device = add('breaker', null, { poles: '1', current: 10, curve: 'B' }), id = line(device, 'wire_3_25', 5, { load: 2300 });
  assert.deepEqual(only('load_breaker'), [], '10 A for 10 A');
  boards.setLine(board, { id, load: 2400 });
  assert.match(only('load_breaker')[0].text, /10,4\u00a0А.*10\u00a0А/);
  boards.setLine(board, { id, load: 1200 });
  line(device, 'wire_3_25', 5, { load: 1000 });
  assert.deepEqual(only('load_breaker'), []);
  line(device, 'wire_3_25', 5, { load: 500 }); // 2700 W, 11.7 A
  assert.match(only('load_breaker')[0].text, /Л1, Л2, Л3 вместе нужно 11,7\u00a0А/);
  assert.equal(only('load_breaker')[0].device, device);
  assert.deepEqual(only('load_upstream'), [], 'said once');
});

test('loads behind one breaker are added pole by pole and with their power factors', () => {
  const single = add('breaker', null, { poles: '1', current: 16, curve: 'B' });
  line(single, 'wire_3_25', 5, { load: 2070 }); // 9 A
  const second = line(single, 'wire_3_25', 5, { load: 920, cos: 0.5 }); // 8 A, but 14.7 A together: 13 A and 6.9 A idle
  assert.deepEqual(only('load_breaker'), []);
  boards.setLine(board, { id: second, load: 1380, cos: 0.6 }); // 15 A and 8 A idle
  assert.match(only('load_breaker')[0].text, /вместе нужно 17\u00a0А/);
  boards.remove(second);

  const three = add('breaker', null, { poles: '3', current: 16, curve: 'C' }), rcd = add('rcd', three, { poles: '2', current: 40, leakage: 30, phase: 'L1' });
  line(rcd, 'wire_3_25', 5, { load: 2300 });
  const other = line(rcd, 'wire_3_25', 5, { load: 2300 });
  assert.match(only('load_breaker')[0].text, /20\u00a0А на фазе L1/);
  boards.setLine(board, { id: other, device: add('rcd', three, { poles: '2', current: 40, leakage: 30, phase: 'L2' }) });
  assert.deepEqual(only('load_breaker'), []);
  line(three, 'wire_5_25', 5, { load: 6000 }); // 8.7 A on every phase
  assert.match(only('load_breaker')[0].text, /18,7\u00a0А на фазе L1/);
  boards.remove(boards.get(board).lines.at(-1).id);

  boards.setDevice(board, { id: three, poles: null });
  assert.deepEqual(only('load_breaker').concat(only('no_poles')), [], 'different phases, so it has several poles');
  for (const { id } of boards.get(board).lines.slice(1)) boards.setLine(board, { id, device: three });
  assert.deepEqual(only('load_breaker').concat(only('no_poles')).map(({ level, device }) => [level, device]), [['unknown', three]]);
  boards.setDevice(board, { id: three, poles: '3' });
  assert.deepEqual(only('load_breaker').concat(only('no_poles')), [], 'nobody knows the phases');
});

test('a breaker further up gets an advice, because not everything is on at once', () => {
  const main = add('breaker', null, { poles: '1', current: 16, curve: 'C' }), [one, two] = [1, 2].map(() => add('breaker', main, { poles: '1', current: 16, curve: 'B' }));
  line(one, 'wire_3_25', 5, { load: 2300 });
  const second = line(two, 'wire_3_25', 5, { load: 1380 }); // 16 A together
  assert.deepEqual(only('load_upstream'), []);
  boards.setLine(board, { id: second, load: 2300 }); // 20 A
  assert.deepEqual(only('load_upstream').map(({ level, device }) => [level, device]), [['advice', main]]);
  assert.match(only('load_upstream')[0].text, /Л1, Л2 вместе нужно 20\u00a0А, а общий .* 16\u00a0А\. Это если включить всё сразу/);
  assert.deepEqual(only('load_breaker'), []);
  // A line straight from the upper breaker counts too, each line once.
  boards.setLine(board, { id: second, load: 1000 });
  line(main, 'wire_3_25', 5, { load: 1000 }); // 4300 W
  assert.match(only('load_upstream')[0].text, /Л1, Л2, Л3 вместе нужно 18,7/);
  boards.setDevice(board, { id: main, current: null });
  assert.deepEqual(only('load_upstream'), [], 'nothing to compare with');
  boards.setDevice(board, { id: main, current: 16 });
  // The inlet of a flat is calculated with the demand factor instead.
  boards.setBoard({ id: board, dwelling: Object.keys(calc.DWELLINGS).find(kind => calc.DWELLINGS[kind].power) });
  assert.deepEqual(only('load_upstream'), []);
});

test('behind three poles every phase has its own sum', () => {
  const main = add('breaker', null, { poles: '3', current: 16, curve: 'C' }), [one, two] = ['L1', 'L1'].map(phase => add('breaker', main, { poles: '1', current: 16, curve: 'B', phase }));
  line(one, 'wire_3_25', 5, { load: 2300 });
  line(two, 'wire_3_25', 5, { load: 2300 });
  assert.match(only('load_upstream')[0].text, /20\u00a0А на фазе L1/);
  boards.setDevice(board, { id: two, phase: 'L2' });
  assert.deepEqual(only('load_upstream'), []);
});

test('lines behind one device of a single phase share it, whether somebody has named it or not', () => {
  // [RCDs of two poles with two lines of 10 A each, the inlet of 16 A: in the board or before it]
  for (const isBefore of [false, true]) {
    boards.load({});
    board = boards.setBoard({ name: 'ЩО-1', phases: '3', inlet: isBefore ? 16 : null }).id;
    const main = isBefore ? null : add('breaker', null, { poles: '4', current: 16, curve: 'C' }), about = () => only('load_upstream').map(({ text }) => text.match(/^(.*?\.)( Слишком.*?\.)? Это если/).slice(1).join('').replaceAll('\u00a0', ' '));
    const name = isBefore ? 'вводной автомат до щита' : 'общий QF1 Автомат C16 · 4P', rcds = [1, 2].map(() => add('rcd', main, { poles: '2', current: 40, leakage: 30 })), groups = rcds.map(rcd => [1, 2].map(() => add('breaker', rcd, { poles: '1', current: 16, curve: 'B' })));
    for (const device of groups[0]) line(device, 'wire_3_25', 5, { load: 2300 });
    assert.deepEqual(about(), [`Линиям Л1, Л2 вместе нужно 20 А, а ${name} рассчитан на 16 А.`]);
    // Another line may be on another phase, so now the device tells which one it is about. A breaker without a line changes nothing.
    line(add('breaker', main, { poles: '1', current: 16, curve: 'B' }), 'wire_3_25', 5, { load: 2300 });
    add('breaker', main, { poles: '1', current: 16, curve: 'B' });
    assert.deepEqual(about(), [`Линиям Л1, Л2 вместе нужно 20 А на фазе QD1 УЗО 40 А · 2P · 30 мА, а ${name} рассчитан на 16 А.`]);
    for (const device of groups[1]) line(device, 'wire_3_25', 5, { load: 2070 });
    assert.deepEqual(about(), [`Линиям Л1, Л2 вместе нужно 20 А на фазе QD1 УЗО 40 А · 2P · 30 мА, а ${name} рассчитан на 16 А. Слишком много и здесь: QD2 УЗО 40 А · 2P · 30 мА — 18 А.`]);
    // Nobody knows whether a named phase is another one.
    boards.setDevice(board, { id: rcds[1], phase: 'L2' });
    assert.match(about()[0], /^Линиям Л1, Л2 вместе нужно 20 А на фазе QD1 .* Слишком много и здесь: L2 — 18 А\.$/);
    boards.setDevice(board, { id: rcds[1], phase: null });
    // The phase of one line is the phase of its neighbours. The other RCD may be on the same one.
    boards.setDevice(board, { id: groups[0][1], phase: 'L2' });
    assert.match(about()[0], /^Линиям Л1, Л2 вместе нужно 20 А на фазе L2, .* Слишком много и здесь: QD2 .* — 18 А\.$/);
    boards.setDevice(board, { id: rcds[1], phase: 'L2' });
    assert.match(about()[0], /^Линиям Л1, Л2, Л4, Л5 вместе нужно 38 А на фазе L2, [^:]*$/);
    // Two phases behind one device of a single phase cannot be: that is a remark of its own, but the current is the same.
    boards.setDevice(board, { id: rcds[1], phase: null });
    boards.setDevice(board, { id: groups[0][0], phase: 'L1' });
    assert.match(about()[0], /^Линиям Л1, Л2 вместе нужно 20 А на фазе QD1 /);
  }
  // Three phases are on every one, also on one that nobody has named: 10 A and 8.7 A.
  boards.load({});
  board = boards.setBoard({ name: 'ЩО-1' }).id;
  const main = add('breaker', null, { poles: '4', current: 16, curve: 'C' });
  line(add('breaker', main, { poles: '3', current: 16, curve: 'C' }), 'wire_5_25', 5, { load: 6000 });
  line(add('breaker', main, { poles: '1', current: 16, curve: 'B' }), 'wire_3_25', 5, { load: 2300 });
  assert.match(only('load_upstream')[0].text, /^Линиям Л1, Л2 вместе нужно 18,7\u00a0А, а общий QF1/);
  // Three phases, not four: what only the lines of three phases take is told once for all that are left. 2 x 6 kW and 2.3 kW, then another 2.3 kW elsewhere.
  line(boards.get(board).devices[1].id, 'wire_5_25', 5, { load: 6000 });
  const about = () => only('load_upstream')[0].text.replaceAll('\u00a0', ' ').split(' Это если')[0], name = 'общий QF1 Автомат C16 · 4P', second = add('breaker', main, { poles: '1', current: 16, curve: 'B' });
  assert.equal(about(), `Линиям Л1, Л2, Л3 вместе нужно 27,4 А на одной фазе, а ${name} рассчитан на 16 А. Слишком много и на остальных фазах: 17,4 А.`);
  line(second, 'wire_3_25', 5, { load: 2070 });
  assert.equal(about(), `Линиям Л1, Л2, Л3 вместе нужно 27,4 А на фазе QF3 Автомат B16 · 1P, а ${name} рассчитан на 16 А. Слишком много и здесь: QF4 Автомат B16 · 1P — 26,4 А, остальные фазы — 17,4 А.`);
  boards.setDevice(board, { id: second, phase: 'L3' });
  assert.match(about(), / Слишком много и здесь: L3 — 26,4 А, остальные фазы — 17,4 А\.$/);
  // With one for each phase nothing may be left. When all are named, each stands for itself.
  const third = add('breaker', main, { poles: '1', current: 16, curve: 'B' });
  line(third, 'wire_3_25', 5, { load: 1150 });
  assert.match(about(), / Слишком много и здесь: L3 — 26,4 А, QF5 Автомат B16 · 1P — 22,4 А\.$/);
  boards.setDevice(board, { id: third, phase: 'L3' });
  boards.setDevice(board, { id: boards.get(board).lines[1].device, phase: 'L1' });
  assert.match(about(), /^Линиям Л1, Л3, Л4, Л5 вместе нужно 31,4 А на фазе L3, .* Слишком много и на других фазах: L1 — 27,4 А, L2 — 17,4 А\.$/);

  // What is left of the three is told as long as one is free. An RCD with two names behind it is on one of these phases, it takes no other. 2 x 14 A, then
  // 2 A on L1 and 3 + 1 A on L2. The RCD carries 2 + 1 A of them.
  boards.load({});
  board = boards.setBoard({ name: 'ЩО-1' }).id;
  const big = add('breaker', null, { poles: '3', current: 25, curve: 'C' }), group = (from, fields) => add('breaker', from, { poles: '1', current: 16, curve: 'B', ...fields }), half = add('rcd', big, { poles: '2', current: 40, leakage: 30 });
  for (let i = 0; i < 2; i++) line(add('breaker', big, { poles: '3', current: 16, curve: 'C' }), 'wire_5_25', 5, { load: 9660 });
  line(group(big, { phase: 'L2' }), 'wire_3_25', 5, { load: 690 });
  line(group(half, { phase: 'L1' }), 'wire_3_25', 5, { load: 460 });
  line(group(half, { phase: 'L2' }), 'wire_3_25', 5, { load: 230 });
  assert.match(about(), /^Линиям Л1, Л2, Л3, Л5 вместе нужно 32 А на фазе L2, .* Слишком много и здесь: QD1 УЗО .* — 31 А, L1 — 30 А, остальные фазы — 28 А\.$/);

  // No current is told twice: what is behind the RCD is on L1 with its neighbours. 14 + 14 + 5 A, and 10 A on L2.
  boards.load({});
  board = boards.setBoard({ name: 'ЩО-1' }).id;
  const feed = add('breaker', null, { poles: '3', current: 25, curve: 'C' }), common = add('rcd', feed, { poles: '2', current: 40, leakage: 30 });
  for (const [load, phase, from] of [[3220, 'L1', common], [3220, 'L1', common], [1150, null, common], [2300, 'L2', feed]]) line(group(from, { phase }), 'wire_3_25', 5, { load });
  assert.match(about(), /^Линиям Л1, Л2, Л3 вместе нужно 33 А на фазе L1, [^:]*$/);
  // Where the names differ, those nearest to the lines count, and still nothing is told twice: 14 + 14 A, the RCD itself is on another phase.
  boards.setDevice(board, { id: common, phase: 'L2' });
  boards.remove(boards.get(board).lines[2].id);
  assert.match(about(), /^Линиям Л1, Л2 вместе нужно 28 А на фазе L1, [^:]*$/);
  // A name holds for the neighbours, also when its own line has no load yet, or no line at all. Without it nobody knows whether the two RCDs share a phase.
  // 1 + 14 A behind the first one, 14 A on L1 behind the second one.
  boards.load({});
  board = boards.setBoard({ name: 'ЩО-1' }).id;
  const whole = add('breaker', null, { poles: '3', current: 25, curve: 'C' }), [near, far] = [1, 2].map(() => add('rcd', whole, { poles: '2', current: 40, leakage: 30 })), small = group(near, { phase: 'L1' });
  const first = line(small, 'wire_3_25', 5, { load: 230 });
  for (const [from, phase] of [[near, null], [far, 'L1']]) line(group(from, { phase }), 'wire_3_25', 5, { load: 3220 });
  assert.match(about(), /^Линиям Л1, Л2, Л3 вместе нужно 29 А на фазе L1, [^:]*$/);
  boards.setLine(board, { id: first, load: null });
  assert.match(about(), /^Линиям Л2, Л3 вместе нужно 28 А на фазе L1, [^:]*$/);
  boards.remove(first);
  assert.match(about(), /^Линиям Л\d, Л\d вместе нужно 28 А на фазе L1, [^:]*$/);
  boards.setDevice(board, { id: small, phase: null });
  assert.deepEqual(only('load_upstream'), []);
  // A line that is too much even alone shares the phase with its neighbours too, whichever of them is named: 14 A, then 5 + 6 A.
  for (const names of [['L1', null], [null, 'L1']]) {
    boards.load({});
    board = boards.setBoard({ name: 'ЩО-1' }).id;
    const weak = add('breaker', null, { poles: '3', current: 10, curve: 'C' }), relay = add('voltage_relay', weak, { poles: '2', current: 40 });
    for (const [load, phase, from] of [[3220, names[0], relay], [1150, names[1], relay], [1380, 'L1', weak]]) line(group(from, { phase }), 'wire_3_25', 5, { load });
    assert.match(about(), /^Линиям Л2, Л3, Л1 вместе нужно 25 А на фазе L1, [^:]*$/, names.join());
  }

  // Without the poles of the breaker nobody knows whether two RCDs share a phase, so that is asked.
  boards.load({});
  board = boards.setBoard({ name: 'ЩО-1' }).id;
  const bare = add('breaker', null, { current: 16, curve: 'C' });
  for (let i = 0; i < 2; i++) line(add('rcd', bare, { poles: '2', current: 40, leakage: 30 }), 'wire_3_25', 5, { load: 2300 });
  assert.equal(only('no_poles').length, 1);

  // Straight behind the breaker of the lines it is no advice: that breaker trips.
  boards.load({});
  board = boards.setBoard({ name: 'ЩО-1' }).id;
  const rcd = add('rcd', add('breaker', null, { poles: '3', current: 16, curve: 'C' }), { poles: '2', current: 40, leakage: 30 });
  for (let i = 0; i < 2; i++) line(rcd, 'wire_3_25', 5, { load: 2300 });
  assert.match(only('load_breaker')[0].text, /^Линиям Л1, Л2 вместе нужно 20\u00a0А, а общий QF1/);
  assert.deepEqual(only('load_upstream').concat(only('no_poles')), []);
  // So nothing else is told about that phase, whoever has named it: 5 A more behind a breaker on L1.
  line(group(rcd, { phase: 'L1' }), 'wire_3_25', 5, { load: 1150 });
  assert.match(only('load_breaker')[0].text, /^Линиям Л1, Л2 вместе нужно 20\u00a0А на фазе L1, а общий QF1/);
  assert.deepEqual(only('load_upstream').concat(only('no_poles')), []);
  // Nor when that breaker is on another phase than its RCD.
  boards.setDevice(board, { id: rcd, phase: 'L1' });
  boards.setDevice(board, { id: boards.get(board).lines[2].device, phase: 'L2' });
  assert.match(only('load_breaker')[0].text, /^Линиям Л1, Л2 вместе нужно 20\u00a0А на фазе L1, а общий QF1 [^:]*$/);
  assert.deepEqual(only('load_upstream').concat(only('no_poles')), []);
});

test('a line is on the phase that is named on its way to the breaker, whatever is named elsewhere', () => {
  const group = (from, fields) => add('breaker', from, { poles: '1', current: 16, curve: 'B', ...fields }), one = { poles: '2', current: 40 }, told = () => remarks().filter(({ rule }) => /^load_|^no_poles/.test(rule)).map(({ text }) => text.replaceAll('\u00a0', ' ').split(' Это если')[0]);
  const start = fields => { boards.load({}); board = boards.setBoard({ name: 'ЩО-1', ...fields }).id; return fields ? add('meter', null, { poles: '4' }) : add('breaker', null, { poles: '3', current: 25, curve: 'C' }); };
  // The name on an inverter is for what it feeds, whether a breaker without a name stands before it or not. 14 A each.
  for (const fields of [undefined, { phases: '3', inlet: 25 }]) for (const isBehindBreaker of [false, true]) {
    const main = start(fields), inverter = add('inverter', isBehindBreaker ? group(main) : main, { poles: '2', phase: 'L1' });
    line(group(inverter), 'wire_3_25', 5, { load: 3220 });
    line(group(main, { phase: 'L1' }), 'wire_3_25', 5, { load: 3220 });
    assert.match(told().join(), /^Линиям Л1, Л2 вместе нужно 28 А на фазе L1, а [^:]*$/, [Boolean(fields), isBehindBreaker].join());
  }
  // A name behind a change-over switch counts on the normal input, whatever stands before the switch. 14 A each.
  {
    const main = start(), change = add('changeover', add('voltage_relay', main, one), { ...one, reserve: add('generator') });
    line(group(change, { phase: 'L1' }), 'wire_3_25', 5, { load: 3220 });
    line(group(main, { phase: 'L1' }), 'wire_3_25', 5, { load: 3220 });
    assert.match(told().join(), /^Линиям Л1, Л2 вместе нужно 28 А на фазе L1, а [^:]*$/);
  }
  // A bypass from another phase changes nothing for the other lines of a relay, whoever has named its phase: 14 + 2 + 12 A. The bypass comes from the same
  // breaker or from another one. Then what it feeds goes through the relay on its other way: 5 A more, and not on the phase of the bypass.
  for (const phase of ['L1', null]) for (const isSame of [true, false]) {
    const main = start(), relay = add('voltage_relay', main, { ...one, phase }), inverter = add('inverter', group(relay), { poles: '2' });
    for (const [load, fields] of [[3220, {}], [460, { phase: 'L1' }]]) line(group(relay, fields), 'wire_3_25', 5, { load });
    line(group(main, { phase: 'L1' }), 'wire_3_25', 5, { load: 2760 });
    const bypass = group(isSame ? main : add('breaker', null, { poles: '3', current: 25, curve: 'C' }), { phase: 'L2' }), change = add('changeover', inverter, { ...one, reserve: bypass }), say = [phase, isSame].join();
    boards.setDevice(board, { id: change, phase: 'L2' });
    assert.match(told().join(), /^Линиям Л1, Л2, Л3 вместе нужно 28 А на фазе L1, а [^:]*$/, say);
    line(change, 'wire_3_25', 5, { load: 1150 });
    assert.match(told().join(), isSame ? /^Линиям Л1, Л2, Л3 вместе нужно 28 А на фазе L1, а [^:]*$/ : /^Линиям Л1, Л2, Л3, Л4 вместе нужно 33 А на фазе L1, а [^:]*$/, say);
  }
  // With nothing of a single phase before the switch the phases are the same on both ways: 14 A each on L2, the second breaker is for the other input.
  {
    const main = start(), second = add('breaker', null, { poles: '3', current: 16, curve: 'C' }), change = add('changeover', main, { poles: '4', reserve: second });
    for (let i = 0; i < 2; i++) line(group(change, { phase: 'L2' }), 'wire_3_25', 5, { load: 2300 });
    assert.match(told().join(), /^Линиям Л1, Л2 вместе нужно 20 А на фазе L2, а общий QF\d Автомат C16 [^:]*$/);
  }
  // Behind two switches, one after the other, a name is not about a switch that is only on the other way. 10 A each: two lines behind it, one on L2.
  {
    const main = start(), second = add('breaker', null, { poles: '3', current: 16, curve: 'C' }), near = add('changeover', main, { ...one, reserve: second }), far = add('changeover', main, { poles: '4', reserve: near });
    for (const device of [group(near), group(far, { phase: 'L2' }), group(second, { phase: 'L2' })]) line(device, 'wire_3_25', 5, { load: 2300 });
    assert.match(told().join(), /^Линиям Л1, Л2 вместе нужно 20 А на фазе QS1 [^,]*, а общий QF\d Автомат C16 [^:]*$/);
  }
  // A name holds without a load too, although a relay of one phase stands on the normal way. 10 A behind the RCD with that name and 10 A on L1.
  {
    const second = (start(), add('breaker', null, { poles: '3', current: 16, curve: 'C' })), change = add('changeover', add('voltage_relay', boards.get(board).devices[0].id, one), { poles: '4', reserve: second });
    const rcd = add('rcd', change, { ...one, leakage: 30 });
    group(rcd, { phase: 'L1' });
    for (const device of [group(rcd), group(second, { phase: 'L1' })]) line(device, 'wire_3_25', 5, { load: 2300 });
    assert.match(told().join(), /^Линиям Л1, Л2 вместе нужно 20 А на фазе L1, а общий QF\d Автомат C16 [^:]*$/);
  }
  // The name of the breaker that charges an inverter is for that one: behind three poles further down the lines stay on their own phases.
  {
    boards.load({});
    board = boards.setBoard({ name: 'ЩО-1' }).id;
    const first = add('breaker', null, { poles: '3', current: 40, curve: 'C' }), charge = add('breaker', first, { poles: '1', current: 16, curve: 'C', phase: 'L1' });
    const main = add('breaker', add('changeover', first, { poles: '4', reserve: add('inverter', charge, { poles: '2' }) }), { poles: '3', current: 25, curve: 'C' });
    for (const phase of ['L2', 'L3']) line(group(main, { phase }), 'wire_3_25', 5, { load: 3220 });
    assert.deepEqual(told().filter(text => text.includes(' C25 ')), []);
  }
  // A phase that is left on a device of more poles says nothing.
  for (const kind of ['breaker', 'rcd']) {
    const main = start(), rcd = add('rcd', main, { poles: '4', current: 40, leakage: 300 });
    boards.setDevice(board, { id: kind === 'rcd' ? rcd : main, phase: 'L1' });
    for (let i = 0; i < 2; i++) line(group(rcd), 'wire_3_25', 5, { load: 3220 });
    assert.deepEqual(told(), [], kind);
  }
  // Two names on one way cannot be, and that is told elsewhere. The one next to the line counts.
  {
    const main = start();
    line(group(add('voltage_relay', main, { ...one, phase: 'L1' }), { phase: 'L2' }), 'wire_3_25', 5, { load: 3220 });
    line(group(main, { phase: 'L2' }), 'wire_3_25', 5, { load: 3220 });
    assert.match(told().join(), /^Линиям Л1, Л2 вместе нужно 28 А на фазе L2, а [^:]*$/);
  }
  // The poles of the breaker are asked as long as the normal way does not tell the phase, though the other one does.
  {
    boards.load({});
    board = boards.setBoard({ name: 'ЩО-1' }).id;
    const main = add('breaker', null, { current: 25, curve: 'C' });
    line(add('changeover', main, { reserve: add('voltage_relay', main, { ...one, phase: 'L1' }) }), 'wire_3_40', 5, { load: 3450 });
    line(add('voltage_relay', main, { ...one, phase: 'L2' }), 'wire_3_40', 5, { load: 3450 });
    assert.equal(only('no_poles').length, 1);
  }
});

test('a breaker carries the lines of the boards behind it too', () => {
  const one = (current, from, to) => add('breaker', from, { poles: '1', current, curve: 'B' }, to), main = one(16, null), second = boards.setBoard({ name: 'ЩО-2' }).id;
  line(one(16, main), 'wire_3_25', 5, { load: 2300 });
  const feeder = line(one(16, main), 'wire_3_25', 5, {});
  boards.setBoard({ id: second, fed_by: feeder });
  line(one(16, null, second), 'wire_3_25', 5, { load: 2300, to: second });
  const [found, ...others] = only('load_upstream');
  assert.deepEqual([found.board, found.device, others], [board, main, []]);
  assert.match(found.text, /Л1, Л1 \(ЩО-2\) вместе нужно 20\u00a0А/);
  boards.setLine(board, { id: feeder, load: 1000 }); // 14.3 A: the user has said how much the second board takes
  assert.deepEqual(only('load_upstream'), []);
  // The rule of the inlet belongs to the first board, wherever the lines are.
  boards.setLine(board, { id: feeder, load: null });
  boards.setBoard({ id: board, dwelling: 'gas' });
  assert.deepEqual(only('load_upstream'), []);
  boards.setBoard({ id: board, dwelling: 'house' });
  assert.deepEqual([only('load_upstream'), only('no_declared').length], [[], 1], 'one question is enough');
});

test('a breaker further up is compared with every load, whatever else is known', () => {
  const main = add('breaker', null, { poles: '1', current: 16, curve: 'C' }), [one, blank] = [16, null].map(current => add('breaker', main, { poles: '1', current, curve: 'B' }));
  line(one, 'wire_3_25', 5, { load: 2300 });
  const second = line(blank, 'wire_3_25', 5, { load: 2300 });
  assert.match(only('load_upstream')[0].text, /20\u00a0А/, 'the rating of the line breaker is not given');
  boards.setDevice(board, { id: blank, current: 20 });
  boards.setLine(board, { id: second, load: 4140 }); // 18 A alone
  assert.deepEqual(only('load_upstream'), []);
  assert.deepEqual(only('load_breaker').map(({ level, device }) => [level, device]), [['must', main]]);
  assert.match(only('load_breaker')[0].text, /больше, чем пропускает .*, который стоит выше: он рассчитан на 16\u00a0А, а нужно Л2 — 18\u00a0А\./);
  boards.setLine(board, { id: boards.get(board).lines[0].id, load: 4370 }); // 19 A through its own 16 A too
  assert.deepEqual(only('load_breaker').filter(({ device }) => device === main).map(({ text }) => /нужно Л1 — 19\u00a0А, Л2 — 18\u00a0А\./.test(text)), [true], 'one remark for both lines');
  for (const { id } of boards.get(board).lines) boards.setLine(board, { id, load: 1288, cos: 0.7 }); // 8 A each
  assert.deepEqual([only('load_upstream'), only('load_breaker')], [[], []], '16 A for 16 A');
});

test('every breaker that a line is too much for is named', () => {
  const first = add('breaker', null, { poles: '1', current: 20, curve: 'C' }), second = add('breaker', first, { poles: '1', current: 16, curve: 'C' });
  line(add('breaker', second, { poles: '1', current: 25, curve: 'B' }), 'wire_3_40', 5, { load: 5060 }); // 22 A
  assert.deepEqual(only('load_breaker').map(({ level, device }) => [level, device]).sort(), [['must', first], ['must', second]].sort());
});

test('the breaker of the second inlet carries the lines too', () => {
  const [one, two] = [25, 10].map(current => add('breaker', null, { poles: '2', current, curve: 'C' })), change = add('changeover', one, { poles: '2', current: 40, reserve: two });
  const device = add('breaker', change, { poles: '1', current: 16, curve: 'B' }), id = line(device, 'wire_3_25', 5, { load: 2760 }); // 12 A
  const found = () => [...only('load_breaker'), ...only('load_upstream')];
  assert.deepEqual(found().map(({ level, device }) => [level, device]), [['advice', two]], 'often it is weaker on purpose');
  assert.match(found()[0].text, /При питании по другому пути .* рассчитан на 10\u00a0А, а нужно Л1 — 12\u00a0А/);
  boards.setLine(board, { id, load: 1840 }); // 8 A
  assert.deepEqual(found(), []);
  line(add('breaker', change, { poles: '1', current: 16, curve: 'B' }), 'wire_3_25', 5, { load: 1840 });
  assert.deepEqual(found().map(({ device, text }) => [device, /вместе нужно 16\u00a0А/.test(text)]), [[two, true]]);
  const third = line(add('breaker', change, { poles: '1', current: 16, curve: 'B' }), 'wire_3_25', 5, { load: 2760 }); // 28 A together
  assert.deepEqual(found().filter(({ device }) => device === two).map(({ text }) => /нужно Л3 — 12\u00a0А/.test(text)), [true], 'one advice for a breaker');
  boards.remove(third);
  // The second inlet of a flat goes by the demand too.
  boards.setBoard({ id: board, dwelling: 'gas' }); // 23.63 A
  assert.deepEqual([found(), only('inlet_current').map(({ level, device }) => [level, device])], [[], [['advice', two]]]);
  boards.setDevice(board, { id: two, current: 25 });
  assert.deepEqual([found(), only('inlet_current')], [[], []]);
  // A breaker behind the switch serves both inlets, and is spoken of once.
  const common = add('breaker', change, { poles: '2', current: 20, curve: 'C' });
  for (const { id, from } of boards.get(board).devices) if (from === change && id !== common) boards.setDevice(board, { id, from: common });
  for (const id of [one, two]) boards.setDevice(board, { id, kind: 'switch' });
  assert.deepEqual(only('inlet_current').map(({ level, device }) => [level, device]), [['must', common]]);
  for (const [id, current] of [[one, 25], [two, 25]]) boards.setDevice(board, { id, kind: 'breaker', current, curve: 'C' });
  // A generator is not calculated, in either position of the switch.
  boards.setBoard({ id: board, dwelling: null });
  boards.setDevice(board, { id: two, current: 6, from: add('generator', null, {}) });
  assert.deepEqual(found(), []);
  boards.setDevice(board, { id: change, from: two, reserve: one });
  assert.deepEqual(found(), []);
  // The line has the phases of the grid, and the breaker of the generator is not its own.
  for (const { id } of [...boards.get(board).lines, ...boards.get(board).devices.filter(({ from }) => from === change)]) boards.remove(id);
  for (const [id, poles, current] of [[change, '4', 40], [one, '3', 20]]) boards.setDevice(board, { id, poles, current });
  const three = line(add('breaker', change, { poles: '3', current: 16, curve: 'C' }), 'wire_5_25', 5, { load: 5520 });
  near(result(three).current, 8);
  assert.deepEqual(found(), []);
  boards.remove(three);
  boards.setDevice(board, { id: one, poles: '2', current: 25 });
  const direct = line(change, 'wire_3_40', 5, { load: 3450 }); // 15 A
  assert.deepEqual([result(direct).breaker.id, found()], [one, []]);
  // So is the RCD on the way of the grid, and so are the phases of the inlet.
  loops(0.8);
  boards.setDevice(board, { id: one, kind: 'rcbo', poles: '2', current: 16, curve: 'C', leakage: 30 });
  boards.remove(direct);
  const outlet = line(change, 'wire_3_25', 20, { load: 2300 });
  assert(result(outlet).fault < result(outlet).trip);
  assert.deepEqual(only('fault_earth'), []);
  boards.remove(outlet);
  boards.setDevice(board, { id: one, kind: 'meter', poles: '4' });
  const all = add('breaker', change, { poles: '3', current: 25, curve: 'C' });
  boards.setBoard({ id: board, dwelling: 'house', declared: 15 }); // 17.7 A on each of three phases
  for (const phase of ['L1', 'L2', 'L3']) line(add('breaker', all, { poles: '1', current: 16, curve: 'B', phase }), 'wire_3_25', 5, { load: 1000 });
  for (const poles of [null, '4']) {
    boards.setDevice(board, { id: one, poles });
    assert.equal(calc.supply(boards.get(board)).phases, 3, 'the poles of a meter are often left out');
  }
  assert.deepEqual(only('inlet_current'), []);
  boards.setDevice(board, { id: all, current: 16 });
  assert.deepEqual(only('inlet_current').map(({ level, device, text }) => [level, device, /17,7\u00a0А на фазу/.test(text)]), [['must', all, true]]);
  // But where nothing else feeds a board, its breakers still have to carry their lines.
  const alone = boards.setBoard({ name: 'Генератор' }).id, own = add('breaker', add('generator', null, {}, alone), { poles: '1', current: 10, curve: 'B' }, alone);
  for (let i = 0; i < 2; i++) line(own, 'wire_3_25', 5, { load: 1380, to: alone }); // 12 A
  assert.deepEqual(only('load_breaker').map(({ device }) => device), [own]);
});

test('a reserve of one phase carries what three phases carried', () => {
  const [one, two] = [['3', 25], ['2', 16]].map(([poles, current]) => add('breaker', null, { poles, current, curve: 'C' })), change = add('changeover', one, { poles: '4', current: 40, reserve: two });
  const feeder = line(add('breaker', change, { poles: '3', current: 16, curve: 'C' }), 'wire_5_25', 5, { load: 5520 }); // 8 A on each of three phases, 24 A on one
  assert.deepEqual(only('load_upstream').map(({ device, text }) => [device, /нужно Л1 — 24\u00a0А/.test(text)]), [[two, true]]);
  boards.remove(feeder);
  for (const phase of ['L1', 'L2']) line(add('breaker', change, { poles: '1', current: 16, curve: 'B', phase }), 'wire_3_25', 5, { load: 1380 });
  boards.setBoard({ id: board, dwelling: 'gas' }); // 7.9 A on each of three phases, 23.6 A on one
  assert.deepEqual([only('load_upstream'), only('inlet_current').map(({ level, device, text }) => [level, device, /это 23,6\u00a0А, а/.test(text)])], [[], [['advice', two, true]]]);
  boards.setDevice(board, { id: change, from: two, reserve: one }); // and the other way round
  assert.deepEqual(only('inlet_current').map(({ level, device, text }) => [level, device, /это 23,6\u00a0А, а/.test(text)]), [['must', two, true]]);
  // The user says that the inlet has one phase. Three phases of the second inlet still share it, 7.9 A each. Three poles at the first one do not.
  boards.setBoard({ id: board, phases: '1' });
  boards.setDevice(board, { id: two, current: 25 });
  boards.setDevice(board, { id: one, current: 16 });
  assert.deepEqual(only('inlet_current'), []);
  boards.setDevice(board, { id: one, current: 6 });
  assert.deepEqual(only('inlet_current').map(({ level, device, text }) => [level, device, /это 7,9\u00a0А на фазу, а/.test(text)]), [['advice', one, true]]);
  boards.setDevice(board, { id: change, from: one, reserve: null });
  assert.deepEqual(only('inlet_current').map(({ level, device, text }) => [level, device, /это 23,6\u00a0А, а/.test(text)]), [['must', one, true]]);
  // Behind three poles of the second inlet a change-over switch of two poles leaves one phase for everything.
  boards.setDevice(board, { id: one, poles: '2', current: 40 });
  boards.setDevice(board, { id: two, poles: '3', current: 16 });
  boards.setDevice(board, { id: change, poles: '2', reserve: two });
  assert.deepEqual(only('inlet_current').map(({ level, device, text }) => [level, device, /это 23,6\u00a0А, а/.test(text)]), [['advice', two, true]]);
  // The same with three phases at the inlet, for the breaker before the board too.
  boards.setBoard({ id: board, phases: '3', inlet: 16 });
  boards.remove(two);
  boards.setDevice(board, { id: one, poles: '4', current: 16 });
  assert.deepEqual(only('inlet_current').map(({ level, device, text }) => [level, device, /это 23,6\u00a0А, а/.test(text)]), [['must', one, true], ['must', undefined, true]]);
  boards.setDevice(board, { id: change, poles: '4' });
  assert.deepEqual(only('inlet_current'), []);
});

test('the breaker before an inverter is chosen for the inverter, whichever input of the change-over switch it has', () => {
  boards.setBoard({ id: board, phases: '1', dwelling: 'gas' }); // 5 kW, 23.6 A
  const meter = add('meter', null, { poles: '2' }), charge = add('breaker', meter, { poles: '2', current: 16, curve: 'C' }), inverter = add('inverter', charge, { poles: '2' });
  const change = add('changeover', meter, { poles: '2', reserve: inverter }), output = add('breaker', change, { poles: '2', current: 25, curve: 'C' });
  for (const load of [920, 4600]) line(add('breaker', output, { poles: '1', current: 25, curve: 'B' }), 'wire_3_40', 5, { load }); // 4 A and 20 A
  const found = () => remarks().filter(({ rule }) => /^(inlet_current|load_)/.test(rule)).map(({ level, rule, device }) => `${level}:${rule}:${device === charge}`).sort();
  assert.deepEqual(found(), ['advice:inlet_current:true', 'advice:load_upstream:true']);
  boards.setDevice(board, { id: change, from: inverter, reserve: meter });
  assert.deepEqual(found(), ['advice:inlet_current:true', 'advice:load_upstream:true']);
  // Without a way past the inverter everything goes through that breaker.
  boards.setDevice(board, { id: change, from: inverter, reserve: null });
  assert.deepEqual(found(), ['must:inlet_current:true', 'must:load_breaker:true']);
});

test('an inverter of one phase makes no single-phase board of one with a way of three phases past it', () => {
  boards.setBoard({ id: board, phases: '3', inlet: 16 });
  const meter = add('meter', null, { poles: '4' }), inverter = add('inverter', meter, { poles: '2' }), change = add('changeover', inverter, { poles: '4', reserve: meter });
  for (const phase of ['L1', 'L2']) line(add('breaker', change, { poles: '1', current: 16, curve: 'B', phase }), 'wire_3_25', 5, { load: 2300 }); // 10 A each
  assert.deepEqual(only('load_upstream'), []);
  const before = remarks();
  boards.setDevice(board, { id: change, from: meter, reserve: inverter });
  assert.deepEqual(remarks(), before, 'the inputs may be swapped');
  boards.setDevice(board, { id: meter, poles: '2' }); // now everything goes through one pole
  assert.equal(only('load_upstream').length, 1);
});

test('one remark for a breaker names a line that is too much and a phase that is too much', () => {
  const main = add('breaker', null, { poles: '3', current: 16, curve: 'C' }), rcd = add('rcd', main, { poles: '2', current: 40, leakage: 30, phase: 'L1' });
  for (let i = 0; i < 2; i++) line(rcd, 'wire_3_25', 5, { load: 2300 }); // 10 A each
  line(add('breaker', main, { poles: '1', current: 20, curve: 'B', phase: 'L2' }), 'wire_3_40', 5, { load: 4140 }); // 18 A
  assert.deepEqual(only('load_breaker').map(({ device, text }) => [device, /нужно Л3 — 18\u00a0А\. Линиям Л1, Л2 вместе нужно 20\u00a0А на фазе L1/.test(text)]), [[main, true]]);
  // The same behind the second inlet.
  const change = add('changeover', add('breaker', null, { poles: '3', current: 63, curve: 'C' }), { poles: '4', current: 63, reserve: main });
  for (const { id } of boards.get(board).lines) boards.remove(id);
  for (const [phase, load] of [['L1', 4140], ['L2', 2070], ['L2', 2070]]) line(add('breaker', change, { poles: '1', current: 20, curve: 'B', phase }), 'wire_3_40', 5, { load });
  assert.deepEqual([only('load_breaker'), only('load_upstream').map(({ device, text }) => [device, /по другому пути .* — 18\u00a0А\. Линиям .* вместе нужно 18\u00a0А на фазе L2/.test(text)])], [[], [[main, true]]]);
  line(add('breaker', change, { poles: '1', current: 20, curve: 'B', phase: 'L2' }), 'wire_3_40', 5, { load: 4140 });
  assert.match(only('load_upstream')[0].text, /вместе нужно 36\u00a0А на фазе L2/, 'the sum of a phase holds that line too');
});

test('a breaker before the boards of a dwelling is the one of the inlet', () => {
  loops(0.3);
  boards.setBoard({ id: board, dwelling: 'gas' }); // 23.63 A
  const main = add('breaker', null, { poles: '2', current: 25, curve: 'C' });
  for (const name of ['ЩО-2', 'ЩО-3']) {
    const next = boards.setBoard({ name, fed_by: line(main, 'wire_3_60', 5) }).id;
    line(add('breaker', null, { poles: '1', current: 16, curve: 'B' }, next), 'wire_3_25', 5, { load: 3450, to: next }); // 15 A
  }
  assert.deepEqual([only('load_upstream'), only('inlet_current')], [[], []]);
  boards.setDevice(board, { id: main, current: 20 });
  assert.deepEqual([only('load_upstream'), only('inlet_current').map(({ level, device }) => [level, device])], [[], [['must', main]]]);
  // Also when only a switch stands in the board between them.
  boards.load({});
  board = boards.setBoard({ name: 'ЩО-1', dwelling: 'gas' }).id;
  const meter = add('breaker', null, { poles: '2', current: 20, curve: 'C' }), middle = boards.setBoard({ name: 'ЩО-2', fed_by: line(meter, 'wire_3_60', 5) }).id;
  const last = boards.setBoard({ name: 'ЩО-3', fed_by: line(add('switch', null, { poles: '2', current: 40 }, middle), 'wire_3_60', 5, { to: middle }) }).id;
  assert.deepEqual(only('inlet_current'), []);
  line(add('breaker', null, { poles: '1', current: 16, curve: 'B' }, last), 'wire_3_25', 5, { load: 2300, to: last });
  assert.deepEqual(only('inlet_current').map(({ level, device }) => [level, device]), [['must', meter]]);
});

test('a remark about one phase does not hide another phase', () => {
  const main = add('breaker', null, { poles: '3', current: 16, curve: 'C' }), rcd = add('rcd', main, { poles: '2', current: 40, leakage: 30, phase: 'L1' });
  for (let i = 0; i < 2; i++) line(rcd, 'wire_3_25', 5, { load: 2300 });
  for (let i = 0; i < 2; i++) line(add('breaker', main, { poles: '1', current: 16, curve: 'B', phase: 'L2' }), 'wire_3_25', 5, { load: 2300 });
  assert.match(only('load_breaker').map(({ text }) => text).join('|'), /^[^|]*Л1, Л2 [^|]*на фазе L1[^|]*$/);
  assert.match(only('load_upstream').map(({ text }) => text).join('|'), /^[^|]*Л3, Л4 [^|]*на фазе L2[^|]*$/);
  // Nor when the lines that stand straight behind the breaker are too much on both.
  const other = add('rcd', main, { poles: '2', current: 40, leakage: 30, phase: 'L2' });
  for (let i = 0; i < 2; i++) line(other, 'wire_3_25', 5, { load: 2070 });
  assert.match(only('load_breaker').map(({ text }) => text).join('|'), /^[^|]*Л1, Л2 вместе нужно 20\u00a0А на фазе L1,[^|]*на других фазах: L2 — 18\u00a0А\.$/);
});

test('of several phases that are too heavy the heaviest is named', () => {
  const main = add('breaker', null, { poles: '3', current: 16, curve: 'C' });
  for (const [phase, load] of [['L1', 2000], ['L1', 2000], ['L2', 2300], ['L2', 2300]]) line(add('breaker', main, { poles: '1', current: 16, curve: 'B', phase }), 'wire_3_25', 5, { load });
  assert.deepEqual(only('load_upstream').map(({ text }) => /на фазе L2/.test(text)), [true]);
});

test('a breaker with one pole needs no phase, whatever stands before it', () => {
  const device = add('breaker', add('breaker', null, { poles: '3', current: 25, curve: 'C' }), { poles: '1', current: 16, curve: 'B' });
  for (let i = 0; i < 2; i++) line(device, 'wire_3_25', 5, { load: 2300 });
  assert.deepEqual(only('load_breaker').map(({ level }) => level), ['must']);
  assert.deepEqual(only('load_upstream').concat(only('no_poles')), []);
});

test('five cores behind a breaker without poles', () => {
  const main = add('switch', null, { current: 40 }), device = add('breaker', main, { current: 16, curve: 'C' });
  const id = line(device, 'wire_5_25', 5, { load: 4000 });
  near(result(id).current, 5.797); // three phases
  assert.deepEqual(rules().filter(rule => /poles|load/.test(rule)), ['unknown:no_poles']);
  boards.setDevice(board, { id: main, poles: '2' });
  near(result(id).current, 17.391);
  assert.deepEqual(rules().filter(rule => /poles|load/.test(rule)), ['must:load_breaker'], 'nothing behind one phase has three');
  const three = add('breaker', null, { poles: '3', current: 16, curve: 'C' }), rcd = add('rcd', three, { poles: '2', current: 40, leakage: 30, phase: 'L1' });
  near(result(line(rcd, 'wire_5_25', 5, { load: 4000 })).current, 17.391, 0.005, 'one phase behind three poles');
  boards.setDevice(board, { id: rcd, poles: null });
  near(result(boards.get(board).lines[1].id).current, 17.391, 0.005, 'its phase is enough');
  const bare = boards.setLine(board, { device: add('breaker', null, { poles: '3', current: 16, curve: 'C' }), load: 9000 }).id;
  near(result(bare).current, 13.043, 0.005, 'a line without a cable goes by its breaker');
});

test('a short circuit at the end has to trip the breaker at once', () => {
  loops(0.8);
  const rcd = add('rcd', null, { poles: '2', current: 40, leakage: 30 }), device = add('breaker', null, { poles: '1', current: 16, curve: 'C' });
  line(device, 'wire_3_25', 20); // 2/3 * 230 / 1.0964 = 139.9 A, 160 A are needed
  assert.equal(only('fault_earth')[0].level, 'must');
  assert.match(only('fault_earth')[0].text, /140\u00a0А.*160\u00a0А.*не гарантировано/);
  assert.equal(only('fault_neutral').length, 0, 'one remark is enough');
  boards.setDevice(board, { id: device, from: rcd });
  assert.deepEqual([only('fault_earth').length, only('fault_neutral')[0].level], [0, 'advice'], 'the RCD takes care of the earth fault');
  loops(0.8, 0.3);
  assert.deepEqual(rules().filter(rule => /fault/.test(rule)), [], 'the loop L-N decides about L-N');
  loops(0.3, 0.8);
  assert.deepEqual(rules().filter(rule => /fault/.test(rule)), ['advice:fault_neutral']);
  boards.setDevice(board, { id: device, curve: 'B' }); // 80 A
  assert.deepEqual(rules().filter(rule => /fault/.test(rule)), []);
  boards.setDevice(board, { id: device, curve: 'K' });
  assert.equal(result(boards.get(board).lines[0].id).trip, null, 'EN 60898-1 has no curve K');
});

test('without a measured loop the board says how high it may be', () => {
  const device = curve => add('breaker', null, { poles: '1', current: 16, curve });
  line(device('B'), 'wire_3_25', 20, { name: 'спальня' });
  line(device('C'), 'wire_3_25', 25, { name: 'кухня' }); // 153.33 / 160 - 0.3705 = 0.5878
  assert.match(only('no_loop')[0].text, /петлю L–PE и L–N.*не больше 0,58\u00a0Ом.*Л2 кухня/);
  const long = line(device('D'), 'wire_3_15', 40); // 153.33 / 320 < 0.968
  assert.match(only('fault_earth')[0].text, /слишком длинный/);
  assert.equal(only('fault_earth')[0].line, long);
  loops(0.58, null);
  assert.match(only('no_loop')[0].text, /петлю L–N на.*отключающая способность/);
  loops(0.58);
  assert.deepEqual([only('no_loop').length, only('fault_earth').length], [0, 1]);
});

test('a line to another board and one above 32 A may take longer', () => {
  loops(1.5);
  const feeder = line(add('breaker', null, { poles: '1', current: 25, curve: 'C' }), 'wire_3_60', 10, { ends: [] });
  boards.setBoard({ name: 'ЩО-2', fed_by: feeder });
  assert.deepEqual(rules().filter(rule => /fault|no_loop|slow/.test(rule)), ['unknown:slow_trip']); // 2/3 * 230 / 1.5616 = 98 A for C25
  loops(0.3);
  const stove = line(add('breaker', null, { poles: '2', current: 40, curve: 'C' }), 'wire_3_100', 10, { ends: ['stove'] });
  assert.deepEqual(only('slow_trip'), []); // 455 A for 400 A
  loops(0.35); // 153.33 / 0.3866 = 397 A for 400 A
  assert.deepEqual(only('slow_trip').map(found => found.line), [stove], 'more than 32 A for fixed equipment');
  boards.setLine(board, { id: stove, load: 6000 }); // 26 A
  assert.deepEqual([only('slow_trip').length, only('fault_earth')[0].line], [0, stove], 'the current of the line decides');
  boards.setLine(board, { id: stove, load: null });
  consumers.set('c0', [{ kind: 'socket' }]);
  loops(0.6);
  assert(only('fault_earth').some(found => found.line === feeder), 'a socket on the way to the board');
  consumers.set('c0', []);
  loops(1.5);
  line(add('breaker', null, { poles: '2', current: 32, curve: 'C' }), 'wire_3_60', 10, { ends: ['stove'] });
  assert.equal(only('fault_earth').length, 1, 'up to 32 A 0.4 s are allowed');
});

test('a board behind another one gets its loops and its loss of voltage', () => {
  loops(0.4, 0.3);
  const feeder = line(add('breaker', null, { poles: '2', current: 32, curve: 'C' }), 'wire_3_60', 25, { load: 4600, ends: [] });
  const second = boards.setBoard({ name: 'ЩО-2', fed_by: feeder }).id;
  const id = line(add('breaker', null, { poles: '1', current: 16, curve: 'B' }, second), 'wire_3_25', 10, { to: second, load: 2300 });
  near(result(id).fault, 2 / 3 * 230 / (0.4 + 0.154 + 0.1482), 1e-6);
  near(result(id).faultN, 2 / 3 * 230 / (0.3 + 0.154 + 0.1482), 1e-6);
  near(result(id).drop, 1.602 + 0.771); // 0.154 * 1.1965 * 20 / 230 and 0.1482 * 1.1965 * 10 / 230
  loops(0.9, null, second);
  near(result(id).fault, 2 / 3 * 230 / (0.9 + 0.1482), 1e-6, 'measured is better than counted');
  near(result(id).faultN, 2 / 3 * 230 / (0.3 + 0.154 + 0.1482), 1e-6);
  boards.setLine(board, { id: feeder, load: null });
  assert.deepEqual(result(id).why, ['load']);
});

test('one phase behind a three-phase line to another board', () => {
  const feeder = line(add('breaker', null, { poles: '3', current: 25, curve: 'C' }), 'wire_5_25', 50, { load: 3000, ends: [] });
  const second = boards.setBoard({ name: 'ЩО-2', fed_by: feeder }).id;
  const id = line(add('breaker', null, { poles: '1', current: 16, curve: 'B' }, second), 'wire_3_25', 10, { to: second, load: 3000 });
  near(result(feeder).drop, 0.838); // 0.3705 * 1.1965 * 4.348 / 230: equal phases
  near(result(id).drop, 6.034, 0.01); // all on one phase: 2 * 0.3705 * 1.1965 * 13.043 / 230 = 5.028 and 1.005 of its own
  assert.deepEqual([result(id).why, rules().filter(rule => /drop/.test(rule))], [['phases'], ['unknown:drop_phases']]);
  const three = line(add('breaker', null, { poles: '3', current: 16, curve: 'B' }, second), 'wire_5_25', 10, { to: second, load: 3000 });
  near(result(three).drop, 0.838 + 0.168);
  boards.setLine(board, { id: feeder, load: 9000 }); // 39 A on one phase: C25 lets no more than 1.45 * 25 A through for long
  near(result(id).drop, 13.974 + 1.005, 0.01);
  boards.setLine(board, { id: feeder, load: 7000 }); // 30.4 A trip C25 only after an hour or never, so they count
  near(result(id).drop, 11.732 + 1.005, 0.01);
});

test('earthing systems without a PE of the grid', () => {
  boards.setBoard({ id: board, earthing: 'TT', loop: 40, loop_n: 0.5 });
  const device = add('breaker', null, { poles: '1', current: 16, curve: 'B' });
  line(device, 'wire_3_25', 10);
  assert.deepEqual(rules(), ['must:tt_rcd']);
  boards.setDevice(board, { id: device, from: add('rcd', null, { poles: '2', current: 40, leakage: 30 }) });
  assert.deepEqual(rules(), []);
  const [{ id }] = boards.get(board).lines;
  assert.equal(result(id).fault, null, 'the earth fault goes through the ground');
  near(result(id).faultN, 236.5, 0.1); // 153.33 / 0.6482
  near(calc.greatestFault(boards.get(board), { least: { loop: 0.1, loopN: 0.5 } }), 506); // 1.1 * 230 / 0.5
  loops(120, 0.5);
  assert.match(only('tt_ground')[0].text, /120\u00a0Ом.*100\u00a0Ом/);
  loops(null, 0.5);
  assert.deepEqual(rules(), ['unknown:tt_ground']);
  const second = boards.setBoard({ name: 'ЩО-2', fed_by: line(add('breaker', null, { poles: '2', current: 32, curve: 'C' }), 'wire_3_60', 5, { ends: [] }) }).id;
  line(add('breaker', null, { poles: '1', current: 10, curve: 'B' }, second), 'wire_3_15', 5, { to: second });
  assert.deepEqual(remarks().filter(found => found.board === second).map(({ rule }) => rule), ['tt_rcd'], 'the same system in the board behind');
  boards.remove(second);
  boards.setBoard({ id: board, earthing: 'TN-C', loop: null });
  assert.deepEqual(rules().filter(rule => rule.startsWith('must')), ['must:tn_c_rcd']);
});

test('in TT every way of the supply needs an RCD', () => {
  boards.setBoard({ id: board, earthing: 'TT', loop: 40, loop_n: 0.5 });
  const rcd = add('rcd', add('breaker', null, { poles: '2', current: 32, curve: 'C' }), { poles: '2', current: 40, leakage: 30 });
  const reserve = add('breaker', add('generator', null, {}), { poles: '2', current: 25, curve: 'C' });
  const change = add('changeover', rcd, { poles: '2', current: 40, reserve, transfer: 'manual' });
  line(add('breaker', change, { poles: '1', current: 10, curve: 'B' }), 'wire_3_15', 5, { ends: ['lamp'] });
  assert.match(only('tt_rcd')[0].text, /другого ввода/);
  boards.setDevice(board, { id: change, from: rcd, reserve: add('rcd', reserve, { poles: '2', current: 40, leakage: 30 }) });
  assert.deepEqual(only('tt_rcd'), []);
});

test('the breaking capacity stands the current at the board', () => {
  loops(0.1, 0.05); // 1.1 * 230 / 0.05 = 5060 A
  const device = add('breaker', null, { poles: '1', current: 16, curve: 'C' });
  assert.deepEqual(rules(), [], 'Hager MCN116 has 6 kA');
  boards.setDevice(board, { id: device, breaking: 4.5 });
  assert.match(only('breaking')[0].text, /4,5\u00a0?\s?кА.*5,1\u00a0кА/);
  boards.setDevice(board, { id: device, breaking: 6 });
  assert.deepEqual(rules(), []);
  boards.setDevice(board, { id: device, breaking: null, curve: 'K' });
  assert.deepEqual(rules(), ['unknown:no_breaking']);
  boards.setDevice(board, { id: device, breaking: 10, poles: '3' });
  assert.deepEqual(rules(), ['must:breaking'], 'a fault between three phases is about twice as strong: 10.1 kA');
  boards.setDevice(board, { id: device, breaking: 4.5, poles: '1' });
  loops(0.1, null);
  assert.deepEqual(rules(), ['unknown:no_loop'], 'L-PE alone proves nothing about L-N');
  const [{ id: bare }] = boards.get(board).devices;
  boards.setDevice(board, { id: bare, from: add('rcd', null, { poles: '2', current: 40, leakage: 30 }) });
  loops(null, 0.1);
  assert.match(only('no_loop')[0].text, /петлю L–PE на/, 'nor L-N about L-PE, also behind an RCD');
  boards.setBoard({ id: board, earthing: 'TN-C' });
  assert.deepEqual(only('no_loop'), [], 'there is no PE');
  boards.setBoard({ id: board, earthing: null });
  loops(0.05, null);
  assert.deepEqual(rules(), ['must:breaking', 'unknown:no_loop']);
});

test('how many phases come in', () => {
  loops(0.06); // 4217 A of one phase, 8433 A of three
  const greatest = () => Math.round(calc.greatestFault(boards.get(board), calc.inletOf(boards.get(board), reach)));
  const meter = add('meter', null, {}), device = add('breaker', meter, { poles: '1', current: 16, curve: 'C', breaking: 6 });
  assert.equal(greatest(), 4217);
  const other = add('breaker', meter, { poles: '3', current: 16, curve: 'C', breaking: 6 });
  assert.equal(greatest(), 8433, 'three poles behind a meter');
  assert.equal(only('breaking').length, 2);
  boards.remove(other);
  boards.setDevice(board, { id: device, phase: 'L1' });
  assert.equal(greatest(), 4217);
  add('breaker', meter, { poles: '1', current: 16, curve: 'C', phase: 'L2' });
  assert.equal(greatest(), 8433, 'different phases');
  boards.setDevice(board, { id: meter, from: add('switch', null, { poles: '2', current: 63 }) });
  assert.equal(greatest(), 4217, 'one phase at the inlet decides');
  add('breaker', null, { poles: '3', current: 25, curve: 'C', breaking: 25 });
  assert.equal(greatest(), 8433, 'a spare of one pole says nothing about the inlet');
});

test('a board on the way of a line gets the cable up to it', () => {
  loops(0.02);
  const feeder = line(add('breaker', null, { poles: '2', current: 63, curve: 'C', breaking: 25 }), 'wire_3_100', 25, { ends: [] });
  const near5 = boards.setBoard({ name: 'ЩО-2', fed_by: feeder, item: null }).id, inlet = () => calc.inletOf(boards.get(near5), reach);
  near(inlet().loop, 0.1115, 1e-9);
  near(inlet().least.loop, 0.02, 1e-9, 'the cable is left out while nobody knows how far the board is');
  reach.set(feeder, { ...reach.get(feeder), waysTo: new Map([[boards.get(near5).item, 0.00915]]) });
  near(inlet().loop, 0.0383, 1e-9); // 0.02 + 2 * 5 m * 0.00183
  near(inlet().least.loop, 0.0383, 1e-9);
  add('breaker', null, { poles: '1', current: 16, curve: 'C', breaking: 6 }, near5); // 1.1 * 230 / 0.0383 = 6606 A
  assert.deepEqual(only('breaking').map(found => found.board), [near5]);
});

test('the list to buy has the breaking capacity that was chosen', () => {
  const article = fields => parts.hager({ kind: 'breaker', poles: '1', current: 16, curve: 'C', ...fields })?.article;
  assert.deepEqual([article({}), article({ breaking: 4.5 }), article({ breaking: 6 }), article({ breaking: 10 })], ['MCN116', 'MCN116', 'MCN116', 'NCN116']);
  const [first] = [add('breaker', null, { poles: '1', current: 16, curve: 'C' }), add('breaker', null, { poles: '1', current: 16, curve: 'C', breaking: 10 })];
  const { devices } = parts.parts(boards.get(board), { survey: survey() });
  assert.deepEqual(devices.map(({ title, article, codes }) => [/10 кА/.test(title), article, codes.length]), [[false, 'MCN116', 1], [true, 'NCN116', 1]]);
  const warnings = () => parts.parts(boards.get(board), { survey: survey() }).warnings;
  assert.deepEqual(warnings(), []);
  loops(0.035); // 7229 A
  assert.deepEqual(warnings(), ['Вимикальна здатність замала: QF1. Потрібно не менше 7,3 кА.']);
  assert.match(only('no_breaking')[0].text, /не меньше 7,3\u00a0кА/);
  boards.setDevice(board, { id: first, breaking: 10 });
  assert.deepEqual([warnings(), rules()], [[], []]);
});

test('the inlet of a flat by table 6.1', () => {
  const main = add('breaker', null, { poles: '2', current: 40, curve: 'C' }), device = add('breaker', main, { poles: '1', current: 16, curve: 'B' });
  line(device, 'wire_3_25', 5);
  loops(0.3);
  const need = kind => { boards.setBoard({ id: board, dwelling: kind }); return calc.supply(boards.get(board)); };
  near(need('gas').current, 23.63); // 5000 / (230 * 0.92)
  assert.deepEqual(rules(), []);
  near(need('stove').current, 46.75); // 10000 / (230 * 0.93)
  assert.deepEqual(rules(), ['must:inlet_current']);
  assert.equal(only('inlet_current')[0].device, main);
  assert.equal(need('stove_large').power, 12);
  assert.deepEqual(rules().sort(), ['must:inlet_current', 'must:three_phase'], 'more than 10 kW: 6.1.11');
  boards.setDevice(board, { id: main, poles: '3', current: 25 });
  near(need('stove_large').current, 18.7); // on each phase
  assert.deepEqual(rules(), []);
  boards.setBoard({ id: board, allowed: 10 });
  assert.deepEqual(rules(), ['advice:allowed_power']);
  assert.equal(need(null), null);
});

test('only a breaker before all lines is the one of the inlet', () => {
  boards.setBoard({ id: board, dwelling: 'gas' });
  loops(0.3);
  const main = add('switch', null, { poles: '2', current: 63 }), rcd = add('rcd', main, { poles: '2', current: 40, leakage: 30 });
  add('breaker', null, { poles: '1', current: 6, curve: 'B', name: 'запас' });
  const first = add('breaker', rcd, { poles: '1', current: 16, curve: 'B' });
  line(add('afdd', first, { poles: '1N', current: 16 }), 'wire_3_25', 5);
  assert.deepEqual(only('inlet_current'), [], 'a board with one line so far');
  line(add('breaker', rcd, { poles: '1', current: 10, curve: 'B' }), 'wire_3_15', 5, { ends: ['lamp'] });
  assert.deepEqual(only('inlet_current'), []);
  boards.setDevice(board, { id: rcd, from: add('breaker', main, { poles: '2', current: 20, curve: 'C' }) });
  assert.equal(only('inlet_current').length, 1);
});

test('the first of several common breakers is the one of the inlet, whichever was added first', () => {
  boards.setBoard({ id: board, dwelling: 'gas' });
  const second = add('breaker', null, { poles: '2', current: 32, curve: 'C' }), first = add('breaker', null, { poles: '2', current: 20, curve: 'C' });
  boards.setDevice(board, { id: second, from: first });
  for (const current of [10, 16]) line(add('breaker', second, { poles: '1', current, curve: 'B' }), 'wire_3_25', 5);
  assert.deepEqual(only('inlet_current').map(({ device }) => device), [first]);
  line(add('breaker', null, { poles: '1', current: 16, curve: 'B' }), 'wire_3_25', 5);
  assert.deepEqual(only('inlet_current'), [], 'not every line goes through it');
});

test('a house goes by the rated power of its appliances and table 6.2', () => {
  const main = add('breaker', null, { poles: '3', current: 10, curve: 'C' });
  line(add('breaker', main, { poles: '3', current: 32, curve: 'C' }), 'wire_5_60', 5, { load: 6000 });
  loops(0.2);
  boards.setBoard({ id: board, dwelling: 'house' });
  assert.deepEqual(rules(), ['unknown:no_declared'], 'loads of the lines work at the same time, so they are not the declared power');
  const power = declared => { boards.setBoard({ id: board, declared }); return calc.supply(boards.get(board)).power; };
  near(power(12), 9); // * 0.75
  near(power(15), 11.25);
  near(power(20), 13); // * 0.65
  near(power(25), 16); // * 0.64, half way between 0.65 and 0.63
  near(power(150), 67.5); // * 0.45
  assert.equal(only('inlet_current')[0].clause, 'п. 8.5, табл. 6.2');
  boards.setBoard({ id: board, dwelling: 'gas' });
  boards.setDevice(board, { id: main, current: 6 });
  assert.equal(only('inlet_current')[0].clause, 'п. 8.5, табл. 6.1');
  boards.setBoard({ id: board, dwelling: 'house_heated' });
  assert.equal(power(20), null, 'the table begins at 40 kW');
  assert.match(only('no_demand')[0].text, /40\u00a0кВт/);
  near(power(45), 32.625); // * 0.725
});

test('no more than twenty outlets on a phase', () => {
  const ends = Array(21).fill('socket'), device = add('breaker', null, { poles: '1', current: 16, curve: 'B' });
  line(device, 'wire_3_25', 5, { ends: ends.slice(1) });
  assert.deepEqual(only('outlets'), []);
  line(device, 'wire_3_25', 5, { ends });
  assert.deepEqual(only('outlets').map(({ level, text }) => [level, text.includes('21')]), [['advice', true]]);
  consumers.set('c1', ends.map((kind, i) => ({ kind, vertex: `frame|s|${i % 20}` })));
  assert.deepEqual(only('outlets'), [], 'two cables that meet at one socket');
});

test('the new fields are checked, saved and cleaned', () => {
  const { id } = boards.setLine(board, { load: 2000, cos: 0.9 });
  boards.setBoard({ id: board, earthing: 'TN-S', dwelling: 'gas', loop: 0.35, loop_n: 0.3, allowed: 7, declared: 12 });
  assert.throws(() => boards.setLine(board, { id, load: 0 }), /"load" must be a number from 1/);
  assert.throws(() => boards.setLine(board, { id, cos: 1.2 }), /"cos"/);
  assert.throws(() => boards.setBoard({ id: board, earthing: 'IT' }), /"earthing" must be one of/);
  assert.throws(() => boards.setBoard({ id: board, loop: 0 }), /"loop"/);
  const plan = {};
  boards.save(plan);
  boards.load(JSON.parse(JSON.stringify(plan)));
  const { earthing, dwelling, loop, loop_n: neutral, allowed, declared, lines } = boards.get(board);
  assert.deepEqual([earthing, dwelling, loop, neutral, allowed, declared, lines[0].load, lines[0].cos], ['TN-S', 'gas', 0.35, 0.3, 7, 12, 2000, 0.9]);
  for (const wrong of ['XX', 5, ['TT'], { toString: null }, null]) {
    const damaged = JSON.parse(JSON.stringify(plan));
    Object.assign(damaged.boards[board], { earthing: wrong, dwelling: wrong, loop: 'много' });
    Object.assign(damaged.boards[board].lines[0], { load: -1, laying: wrong });
    boards.load(damaged);
    const cleaned = boards.get(board);
    assert.deepEqual([cleaned.earthing, cleaned.dwelling, cleaned.loop, cleaned.lines[0].load, cleaned.lines[0].laying, cleaned.allowed], [undefined, undefined, undefined, undefined, undefined, 7]);
  }
  boards.setBoard({ id: board, allowed: null });
  boards.setLine(board, { id, cos: null });
  assert.deepEqual(['allowed' in boards.get(board), 'cos' in boards.get(board).lines[0]], [false, false]);
});

// ---- the choice of a breaker ----

const chosen = id => calc.choose(result(id), survey(), reach, consumers);
const named = id => { const { current, curve, poles, leakage } = chosen(id); return [current, curve, poles, leakage]; };

test('a breaker for ordinary lines before anything is measured', () => {
  const sockets = line(null, 'wire_3_25', 10, { laying: 'C' }), light = line(null, 'wire_3_15', 13, { laying: 'C', ends: ['lamp', 'switch'] });
  assert.deepEqual([named(sockets), named(light)], [[16, null, '1', 30], [10, null, '1', null]]);
  const { limits, least, greatest, loops, missing, breaking } = chosen(sockets);
  assert.deepEqual([limits, least, greatest, missing, breaking], [{ cable: 20, owner: 16 }, null, 20, ['load', 'earthing', 'loop', 'loop_n'], null]); // 1.45 * 20 <= 1.3 * 27
  const far = line(null, 'wire_3_25', 135, { laying: 'C' }), farthest = line(null, 'wire_3_25', 350, { laying: 'C' }); // 2.0007 Ω and 5.187 Ω there and back
  assert.deepEqual([chosen(far).current, chosen(far).limits.loop, chosen(farthest).current, chosen(farthest).obstacle], [13, 13, null, 'loop']); // B16 needs 1.917 Ω, B13 2.359, B6 5.111
  near(loops.B, 1.7685); // 2/3 * 230 / 80 - 2 * 10 m * 7.41 Ω/km
  near(loops.C, 0.8101); // 2/3 * 230 / 160 - 0.1482
  assert.deepEqual(chosen(light).limits, { cable: 16, owner: 10 }); // 1.45 * 16 <= 1.3 * 19.5
});

test('the measured loops decide between C, B and a smaller rating', () => {
  const id = line(null, 'wire_3_25', 10, { laying: 'C' });
  for (const [loop, expected] of [[0.8, [16, 'C']], [0.82, [16, 'B']], [1.76, [16, 'B']], [1.8, [13, 'B']], [4.9, [6, 'B']], [6, [null, null]]]) {
    loops(loop);
    assert.deepEqual([named(id).slice(0, 2), chosen(id).obstacle], [expected, loop > 5 ? 'loop' : null], loop + ' Ω');
  }
  loops(1.8);
  assert.deepEqual(chosen(id).limits, { cable: 20, owner: 16, loop: 13 });
  loops(5, 0.5); // sockets have an RCD, so a fault to earth trips that and the loop L-PE does not matter
  assert.deepEqual(named(id).slice(0, 2), [16, 'C']);
});

test('light gets an RCD where a breaker alone does not trip at a fault to earth, whatever protects it now', () => {
  const light = line(null, 'wire_3_15', 10, { laying: 'C', ends: ['lamp'] });
  loops(2, 0.4);
  assert.deepEqual(named(light), [10, 'B', '1', null]); // 2/3 * 230 / 50 - 0.242 = 2.82 Ω
  loops(30, 0.4); // 5 A at a fault to earth
  assert.deepEqual(named(light), [10, 'C', '1', true]);
  loops(2, 0.4);
  boards.setLine(board, { id: light, device: add('rcbo', null, { poles: '1N', current: 10, curve: 'C', leakage: 30 }) });
  assert.deepEqual(named(light), [10, 'B', '1', null], 'the RCD that stands there does not count');
});

test('the earthing system decides about the RCD', () => {
  const light = line(null, 'wire_3_15', 10, { laying: 'C', ends: ['lamp'] }), sockets = line(null, 'wire_3_25', 10, { laying: 'C' });
  loops(20, 0.4);
  boards.setBoard({ id: board, earthing: 'TT' });
  assert.deepEqual([named(light), named(sockets)], [[10, 'C', '1', true], [16, 'C', '1', 30]]);
  assert.deepEqual(chosen(sockets).missing, ['load']);
  near(chosen(sockets).breaking, 632.5, 0.1); // 1.1 * 230 / 0.4, in TT the loop L-PE goes through the ground
  boards.setBoard({ id: board, loop: null });
  assert.deepEqual([named(light), chosen(light).missing], [[10, 'C', '1', true], ['load']], 'nobody has to measure what no breaker trips at');
  boards.setBoard({ id: board, earthing: 'TN-C', loop: 0.4 });
  assert.deepEqual([named(light), chosen(sockets).current, chosen(sockets).obstacle], [[10, 'C', '1', null], null, 'tn_c']);
  loops(30, 0.4);
  assert.equal(chosen(light).obstacle, 'loop', 'no RCD can help here');
});

test('a loop that is measured already rules out what it cannot trip', () => {
  const light = line(null, 'wire_3_15', 10, { laying: 'C', load: 1000, ends: ['lamp'] });
  boards.setBoard({ id: board, loop_n: 6 });
  assert.deepEqual([chosen(light).current, chosen(light).obstacle], [null, 'loop']); // 24.6 A, and B6 needs 30 A
  boards.setBoard({ id: board, loop_n: 3 });
  assert.deepEqual([named(light).slice(0, 2), chosen(light).limits.loop], [[8, null], 8]); // B10 needs 2.82 Ω, B8 3.59
  loops(30, null);
  assert.deepEqual(named(light), [10, null, '1', true]);
});

test('the breaking capacity counts all three phases, though a meter does not tell its poles', () => {
  const feeder = line(add('breaker', null, { poles: '3', current: 25, curve: 'B' }), 'wire_5_60', 5), second = boards.setBoard({ name: 'ЩО-2', fed_by: feeder, loop: 0.07, loop_n: 0.07, earthing: 'TN-S' }).id;
  const id = line(add('meter', null, {}, second), 'wire_5_25', 5, { to: second, laying: 'C', load: 6000, ends: ['other'] });
  assert.deepEqual([named(id).slice(0, 3), chosen(id).obstacle], [[16, 'C', '3'], null]);
  near(chosen(id).breaking, 7228.6, 0.1); // 2 * 1.1 * 230 / 0.07
});

test('the breaking capacity waits for both loops', () => {
  const id = line(null, 'wire_3_25', 10, { laying: 'C' });
  boards.setBoard({ id: board, loop_n: 0.06, earthing: 'TN-S' });
  assert.deepEqual([chosen(id).curve, chosen(id).breaking, chosen(id).missing], ['C', null, ['load', 'loop']]);
  loops(0.04, 0.06);
  near(chosen(id).breaking, 6325, 0.1); // 1.1 * 230 / 0.04
});

test('the load and the way of laying give the range', () => {
  const id = line(null, 'wire_3_40', 10, { laying: 'C', load: 5000, ends: ['other'] });
  assert.deepEqual([chosen(id).least, chosen(id).greatest, named(id)[0]], [25, 32, 32]); // 5000 / 230 = 21.7 A; 1.45 * 32 > 1.3 * 36 = 46.8 is 46.4
  boards.setLine(board, { id, laying: 'A2' });
  assert.deepEqual([chosen(id).least, chosen(id).greatest, chosen(id).current, chosen(id).loops], [25, 20, null, null]);
  boards.setLine(board, { id, laying: null, load: null });
  assert.deepEqual([chosen(id).greatest, chosen(id).missing], [20, ['laying', 'load', 'earthing', 'loop', 'loop_n']]); // the worst way counts
  loops(0.3);
  boards.setLine(board, { id, laying: 'C', load: 5000 });
  boards.setLine(board, { id, load: 7360 }); // 32 A exactly
  assert.deepEqual([chosen(id).least, named(id)[0]], [32, 32]);
});

test('the thinnest cable, the sockets and the rooms count', () => {
  const thick = line(null, 'wire_3_40', 5, { laying: 'C' });
  consumers.set(cables.at(-1).id, [{ kind: 'socket', wet: false, name: 'socket' }]);
  assert.deepEqual([chosen(thick).limits, chosen(thick).current], [{ cable: 32, socket: 16 }, 16]);
  consumers.set(cables.at(-1).id, [{ kind: 'socket', wet: false, name: 'socket_power' }]);
  assert.equal(chosen(thick).current, 32);
  const mixed = line(null, 'wire_3_25', 5, { laying: 'C' });
  cables.push({ id: 'thin', type: 'wire_3_15', title: '', length: 2, ends: [] });
  boards.setLine(board, { id: mixed, cables: [cables.at(-2).id, 'thin'] });
  assert.equal(chosen(mixed).current, 10);
  const bath = line(null, 'wire_3_15', 5, { laying: 'C', ends: ['lamp'] });
  consumers.set(cables.at(-1).id, [{ kind: 'lamp', wet: true, name: 'lightspot' }]);
  assert.deepEqual(named(bath), [10, null, '2', 30]);
  const heat = line(null, 'wire_3_25', 5, { laying: 'C', ends: ['heat'] });
  assert.equal(chosen(heat).leakage, true);
});

test('five cores are three phases only when the breaker says so', () => {
  loops(0.07);
  const free = line(null, 'wire_5_25', 5, { laying: 'C', load: 8280, ends: ['other'] }); // 36 A on one phase, 12 A on each of three
  const { current, poles, breaking, least, greatest, obstacle, missing } = chosen(free);
  assert.deepEqual([current, poles, breaking, least, greatest, obstacle, missing], [null, null, null, null, 20, 'phases', ['phases', 'earthing']]);
  boards.setLine(board, { id: free, device: add('breaker', null, { poles: '3' }) });
  assert.deepEqual([named(free), chosen(free).least], [[16, 'C', '3', null], 13]);
  near(chosen(free).breaking, 7228.6, 0.1); // 2 * 1.1 * 230 / 0.07
  const three = line(add('breaker', null, { poles: '3' }), 'wire_5_25', 5, { laying: 'B2', ends: ['other'] });
  assert.deepEqual([chosen(three).poles, chosen(three).greatest], ['3', 16]);
  const one = line(add('breaker', null, { poles: '1' }), 'wire_5_15', 5, { laying: 'C', ends: ['lamp'] });
  assert.deepEqual([chosen(one).poles, chosen(one).current], ['1', 10]);
  assert.equal(chosen(line(null, 'wire_utp', 5)), null);
});

test('a thin branch, a bathroom and heating', () => {
  const id = line(null, 'wire_3_25', 5, { laying: 'C', load: 230, ends: ['lamp'] });
  cables.push({ id: 'thin', type: 'wire_2_07', title: '', length: 2, ends: [] });
  boards.setLine(board, { id, cables: [cables.at(-2).id, 'thin'] });
  consumers.set('thin', [{ kind: 'switch', wet: false }]);
  assert.deepEqual([chosen(id).current, chosen(id).obstacle], [null, 'section']);
  consumers.set('thin', [{ kind: 'strip', wet: false }]); // the driver stands before it
  assert.deepEqual([chosen(id).current, chosen(id).obstacle], [16, null]);
  const of = (...points) => { const id = line(null, 'wire_3_15', 5, { laying: 'C' }); consumers.set(cables.at(-1).id, points); const { poles, leakage, afdd } = chosen(id); return [poles, leakage, afdd]; };
  assert.deepEqual(of({ kind: 'lamp', wet: false }, { kind: 'switch', wet: true }), ['1', 30, false]);
  assert.deepEqual(of({ kind: 'lamp', wet: true }), ['2', 30, true]);
  assert.deepEqual(of({ kind: 'socket', wet: true }), ['1', 30, true]);
  assert.deepEqual(of({ kind: 'heat', wet: false }), ['1', true, true]);
});

// Every breaker there is, tried by the two checks: the choice has to be the greatest one that they let pass, and none has to mean none.
test('no greater breaker than the chosen one passes the checks', () => {
  const checks = require('../files/js/v2/board-checks.js'), OF_THE_CABLE = ['no_spd', 'drop', 'no_earth'];
  const points = {
    light: [{ kind: 'lamp', wet: false }], sockets: [{ kind: 'socket', wet: false, name: 'socket' }], power: [{ kind: 'socket', wet: false, name: 'socket_power' }], bath: [{ kind: 'lamp', wet: true }, { kind: 'socket', wet: true, name: 'socket_ip44' }],
    outside: [{ kind: 'lamp', wet: false }, { kind: 'switch', wet: true }], heat: [{ kind: 'heat', wet: false }]
  };
  let count = 0;
  const found = { none: 0, some: 0 };
  for (const [type, metres] of [['wire_3_15', 12], ['wire_3_25', 30], ['wire_3_60', 12], ['wire_5_25', 12]]) for (const laying of [null, 'C']) for (const to of Object.keys(points))
    for (const [earthing, loop, loop_n] of [['TN-S', 0.4, 0.4], ['TN-C-S', 2, 0.5], ['TN-S', 30, 0.4], ['TT', 20, 0.4], ['TN-C', 0.4, 0.4], ['TN-C', 9, 0.4], ['TN-S', 1.5, 1.5], ['TN-S', 9, 9], ['TN-S', null, 6], ['TN-S', 30, null], ['TN-C', 30, null]]) for (const load of [1000, 5000]) {
      boards.load({});
      [cables, reach, consumers] = [[], new Map(), new Map()];
      board = boards.setBoard({ name: 'ЩО-1', earthing, loop, loop_n }).id;
      const poles = type.startsWith('wire_5') ? '3' : '1', id = line(poles === '3' ? add('breaker', null, { poles }) : null, type, metres, { laying, load });
      consumers.set(cables[0].id, points[to]);
      const choice = chosen(id), scene = [type, laying, to, earthing, loop, loop_n, load, JSON.stringify(choice)].join(' ');
      const complaints = (current, curve, leakage) => {
        for (const { id } of boards.get(board).devices.slice()) boards.remove(id);
        const rcd = leakage ? add('rcd', null, { poles: poles === '3' ? '4' : '2', current: 63, leakage, rcd_type: 'A' }) : null;
        let device = add('breaker', rcd, { poles: choice.poles, current, curve, breaking: choice.breaking ? Math.ceil(choice.breaking / 100) / 10 : 10 });
        if (choice.afdd) device = add('afdd', device, { current: 63 });
        boards.setLine(board, { id, device });
        return [...checks.check(survey(), consumers), ...remarks()].filter(({ level, rule }) => (level === 'must' || ['owner_limit', 'socket_rating', 'fault_neutral', 'laying'].includes(rule)) && !OF_THE_CABLE.includes(rule)).map(({ rule }) => rule);
      };
      if (choice.current) assert.deepEqual(complaints(choice.current, choice.curve || 'B', choice.leakage === true ? 300 : choice.leakage), [], scene);
      for (const rating of checks.RATINGS.filter(rating => rating > (choice.current || 0))) for (const leakage of [null, 30]) { // B trips wherever C does
        assert.notDeepEqual(complaints(rating, 'B', leakage), [], `B${rating} ${leakage} would do: ${scene}`);
        count++;
      }
      found[choice.current ? 'some' : 'none']++;
    }
  assert(found.some > 200 && found.none > 100 && count > 3000, JSON.stringify({ ...found, count }));
});

test('the choice in words', () => {
  const words = id => calc.describe(chosen(id)).replace(/\u00a0/g, ' ');
  const id = line(null, 'wire_3_25', 10, { laying: 'C' }), light = line(null, 'wire_3_15', 10, { laying: 'C', ends: ['lamp'] });
  assert.equal(words(id), '16 А: C при петле до 0,81 Ом, B до 1,76 Ом + УЗО 30 мА');
  loops(0.5);
  assert.deepEqual([words(id), words(light)], ['C16 + УЗО 30 мА', 'C10']);
  loops(1.8);
  assert.equal(words(id), 'B13 из-за петли + УЗО 30 мА');
  loops(6);
  assert.equal(words(light), 'нет: замыкание в конце линии не отключит сразу даже B6');
  boards.setLine(board, { id: light, load: 3000 });
  assert.equal(words(light), 'нет: нагрузке нужно 16 А, а здесь можно не больше 10 А');
  boards.setLine(board, { id: light, load: 20000 });
  assert.equal(words(light), 'нет: нагрузке нужно больше 63 А, а здесь можно не больше 10 А');
  assert.equal(calc.describe(null), '—');
  boards.setBoard({ id: board, earthing: 'TN-C' });
  assert.equal(words(id), 'нет: нужно УЗО, а в TN-C его ставить запрещено. Сначала нужен отдельный PE');
  loops(20, 0.4);
  boards.setBoard({ id: board, earthing: 'TT' });
  boards.setLine(board, { id: light, load: 500 });
  assert.equal(words(light), 'C10 + УЗО');
  consumers.set(cables[1].id, [{ kind: 'lamp', wet: true }]);
  assert.equal(words(light), '2P C10 + УЗО 30 мА + УЗДП');
  assert.equal(words(line(null, 'wire_5_15', 5)), 'нет: укажите полюса автомата, без них неизвестно, сколько фаз в пяти жилах');
});

test('phases and the main breaker as the user has told them, before any device is there', () => {
  boards.setBoard({ id: board, dwelling: 'stove_large' }); // 12 kW
  const need = fields => { boards.setBoard({ id: board, ...fields }); const { phases, current } = calc.supply(boards.get(board)); return [phases, current && Math.round(current * 10) / 10]; };
  assert.deepEqual(need({}), [null, null]);
  assert.deepEqual(need({ phases: '1' }), [1, 56.1]); // 12000 / (230 * 0.93)
  assert.deepEqual(rules(), ['must:three_phase']);
  assert.deepEqual(need({ phases: '3' }), [3, 18.7]);
  assert.deepEqual(rules(), []);
  const inlet = value => { boards.setBoard({ id: board, inlet: value }); return only('inlet_current').map(({ level, device, text }) => [level, device, /18,7\u00a0А на фазу/.test(text) && /16\u00a0А/.test(text)]); };
  assert.deepEqual([inlet(20), inlet(16)], [[], [['must', undefined, true]]]);
  // One in the board does not take the other one away: both have to carry it.
  const main = add('breaker', null, { poles: '3', current: 25, curve: 'C' });
  for (const phase of ['L1', 'L2']) line(add('breaker', main, { poles: '1', current: 16, curve: 'B', phase }), 'wire_3_25', 5);
  assert.deepEqual([inlet(16), inlet(20)], [[['must', undefined, true]], []]);
  boards.setDevice(board, { id: main, current: 16 });
  assert.deepEqual(only('inlet_current').map(({ device }) => device), [main]);
  // The one that the user puts into an empty board as the main breaker is compared at once. Another one may be the first of the groups.
  for (const { id } of [...boards.get(board).lines, ...boards.get(board).devices]) boards.remove(id);
  const [own] = boards.protect(board, 'breaker', 16);
  assert.deepEqual(only('inlet_current').map(({ level, device }) => [level, device]), [['must', own.id]]);
  boards.remove(own.id);
  add('breaker', null, { poles: '1', current: 16 });
  assert.deepEqual(only('inlet_current'), []);
});

test('a main breaker before the board has to carry every line too', () => {
  boards.setBoard({ id: board, phases: '1', inlet: 16 });
  const id = line(add('breaker', null, { poles: '1', current: 25, curve: 'C' }), 'wire_3_40', 5, { load: 4600, laying: 'C' }), about = () => only('load_breaker').map(({ level, device, text }) => [level, device, /16 А, а нужно Л1 — 20 А/.test(text)]);
  assert.deepEqual(about(), [['must', undefined, true]]); // 4600 / 230
  boards.setBoard({ id: board, inlet: 20 });
  assert.deepEqual(about(), []);
  // The same breaker in the board.
  const [main] = boards.protect(board, 'breaker', 16);
  assert.deepEqual(about(), [['must', main.id, true]]);
  // With another one before the board both have to carry it, also when the one in the board has come there by hand.
  boards.setDevice(board, { id: main.id, current: 32 });
  boards.setBoard({ id: board, inlet: 16 });
  assert.deepEqual(about(), [['must', undefined, true]]);
  boards.setDevice(board, { id: main.id, current: 16 });
  assert.deepEqual(about(), [['must', main.id, true], ['must', undefined, true]]);
  // A board behind this one, and a line that only the generator feeds.
  boards.remove(main.id);
  boards.setBoard({ id: board, inlet: 16 });
  boards.setLine(board, { id, load: 2300 });
  const next = boards.setBoard({ name: 'ЩГ', fed_by: line(null, 'wire_3_60', 5) }).id;
  line(add('breaker', null, { poles: '1', current: 32, curve: 'C' }, next), 'wire_3_60', 5, { load: 4600, laying: 'C', to: next });
  assert.deepEqual(only('load_breaker').map(({ board, text }) => [board, /Л1 \(ЩГ\) — 20 А/.test(text)]), [[board, true]]);
  for (const line of [...boards.get(next).lines]) boards.remove(line.id);
  line(add('breaker', add('generator', null), { poles: '1', current: 25, curve: 'C' }), 'wire_3_40', 5, { load: 4600, laying: 'C' });
  assert.deepEqual(only('load_breaker'), []);
});

test('all lines together may be too much for the main breaker before the board', () => {
  boards.setBoard({ id: board, phases: '1', inlet: 16 });
  const main = add('breaker', null, { poles: '2', current: 32, curve: 'C' });
  for (let i = 0; i < 2; i++) line(add('breaker', main, { poles: '1', current: 16, curve: 'B' }), 'wire_3_25', 5, { load: 2300, laying: 'C' });
  const about = () => only('load_upstream').map(({ level, device, text }) => [level, device, text.match(/вместе нужно .*?\./)[0].replaceAll('\u00a0', ' ')]);
  const before = 'вместе нужно 20 А, а вводной автомат до щита рассчитан на 16 А.';
  assert.deepEqual(about(), [['advice', undefined, before]]);
  boards.setBoard({ id: board, phases: null });
  assert.deepEqual(about(), [['advice', undefined, before]], 'two poles that all goes through tell it as well');
  boards.setDevice(board, { id: main, poles: null });
  assert.deepEqual(about(), [], 'nobody knows how many phases there are');
  boards.setBoard({ id: board, phases: '1' });
  // The smaller one of the two is enough to tell, whichever it is.
  boards.setDevice(board, { id: main, poles: '2', current: 16 });
  assert.deepEqual(about().map(([, device]) => device), [main]);
  boards.setBoard({ id: board, inlet: 32 });
  assert.deepEqual(about().map(([, device]) => device), [main]);
  // Its poles are not given, but the user has said that there is one phase.
  boards.setDevice(board, { id: main, poles: null });
  assert.deepEqual(about().map(([, device]) => device), [main]);
  boards.setDevice(board, { id: main, current: 32 });
  boards.setBoard({ id: board, inlet: 16 });
  assert.deepEqual(about(), [['advice', undefined, before]]);
  boards.setBoard({ id: board, phases: null });
  assert.deepEqual(about(), []);
  boards.setBoard({ id: board, phases: '1' });
  // That says nothing about a generator.
  const own = add('breaker', add('generator', null), { current: 16, curve: 'C' }), fed = boards.get(board).lines.map(({ device }) => device);
  for (const id of fed) boards.setDevice(board, { id, from: own });
  assert.deepEqual(about(), []);
  boards.setDevice(board, { id: own, poles: '2' });
  assert.deepEqual(about().map(([, device]) => device), [own]);
  for (const id of fed) boards.setDevice(board, { id, from: main });
  boards.remove(own);
  boards.setDevice(board, { id: main, poles: '2' });
  // Three poles are three phases, also behind a second inlet: 10 A on each of two of them.
  const three = add('breaker', null, { poles: '4', current: 16, curve: 'C' });
  for (const [i, id] of fed.entries()) boards.setDevice(board, { id, from: three, phase: ['L1', 'L2'][i] });
  boards.setBoard({ id: board, inlet: null });
  assert.deepEqual(about(), []);
  for (const id of fed) boards.setDevice(board, { id, from: main, phase: null });
  boards.remove(three);
  // What a second inlet feeds does not go through the breaker before the first one.
  boards.setDevice(board, { id: main, current: 32 });
  boards.setBoard({ id: board, inlet: 16 });
  const [one, other] = boards.get(board).lines.map(({ device }) => device), grid = add('breaker', null, { poles: '2', current: 40 }), change = add('changeover', main, { reserve: grid, poles: '2', transfer: 'manual' });
  boards.setDevice(board, { id: one, from: change });
  assert.deepEqual(about().map(([, device]) => device), [undefined], 'both still hang on the first one');
  boards.setDevice(board, { id: other, from: grid });
  assert.deepEqual(about(), []);
  boards.setDevice(board, { id: other, from: main });
  for (const id of [change, grid]) boards.remove(id);
  // The design power of a dwelling has a rule of its own.
  boards.setDevice(board, { id: main, current: 32 });
  boards.setBoard({ id: board, inlet: 16, dwelling: 'gas' });
  assert.deepEqual([about(), only('inlet_current').map(({ device }) => device)], [[], [undefined]]);
  // Three phases, each for itself.
  boards.setBoard({ id: board, dwelling: null, phases: '3' });
  boards.setDevice(board, { id: main, poles: '4' });
  const [first, second] = boards.get(board).lines.map(({ device }) => device), phases = (one, other) => { boards.setDevice(board, { id: first, phase: one }); boards.setDevice(board, { id: second, phase: other }); return about(); };
  assert.deepEqual([phases('L1', 'L2'), phases('L2', 'L2'), phases(null, null)], [[], [['advice', undefined, 'вместе нужно 20 А на фазе L2, а вводной автомат до щита рассчитан на 16 А.']], []]);
});

test('the phases of the inlet settle what the poles leave open', () => {
  loops(0.4);
  const id = line(add('breaker', null, { current: 16, curve: 'C' }), 'wire_5_25', 20, { load: 3450 });
  const found = value => { boards.setBoard({ id: board, phases: value }); const { three, phasesAreSure, current } = result(id); return [three, phasesAreSure, current]; };
  assert.deepEqual([found(null), found('3')], [[true, false, 5], [true, false, 5]], 'five cores behind three phases may still be one phase');
  assert.deepEqual(found('1'), [false, true, 15]);
  // The fault between three phases is twice as strong: 1.1 * 230 / 0.4 = 632.5 A.
  const greatest = value => { boards.setBoard({ id: board, phases: value }); return calc.greatestFault(boards.get(board), calc.inletOf(boards.get(board), reach)); };
  near(greatest('1'), 632.5);
  near(greatest('3'), 1265);
});
