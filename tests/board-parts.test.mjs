// What to buy for a board, as data. How the sheet looks and prints is checked in the browser.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const boards = require('../files/js/v2/boards.js');
const { hager, barsFor, parts, sheets } = require('../files/js/v2/board-parts.js');

let board;
beforeEach(() => {
  boards.load({});
  board = boards.setBoard({ name: 'ЩО-1' });
});
const add = (kind, from = null, fields = {}) => boards.setDevice(board.id, { kind, from, ...fields }).id;
const line = (device, name = '', fields = {}) => boards.setLine(board.id, { device, name, ...fields }).id;
const wiring = (...cables) => ({ survey: boards.survey({ cables: cables.map(([id, type, ends, more]) => ({ id, type, title: type, length: 5, ends, ...more })), boxes: new Set() }) });
const list = (given = wiring()) => parts(board, given);
const breaker = (from, phase, fields = {}) => add('breaker', from, { poles: '1', current: 16, curve: 'C', ...(phase && { phase }), ...fields });
const RCD = { poles: '2', current: 40, leakage: 30, rcd_type: 'A' };

test('an article is given only for exactly such a device in the catalogue', () => {
  const article = (kind, fields) => hager({ kind, ...fields })?.article ?? null;
  assert.deepEqual([
    article('breaker', { poles: '1', current: 16, curve: 'C' }), article('breaker', { poles: '3', current: 6, curve: 'B' }),
    article('breaker', { poles: '1', current: 32, curve: 'C' }), article('breaker', { poles: '1', current: 16, curve: 'D' }), // not in 6 kA
    article('breaker', { poles: '2', current: 16, curve: 'C' }), article('breaker', { poles: '2', current: 25, curve: 'B' }),
    article('rcd', RCD), article('rcd', { ...RCD, poles: '1N' }), article('rcd', { poles: '4', current: 63, leakage: 300, rcd_type: 'A', selective: true }),
    article('rcbo', { poles: '1N', current: 16, curve: 'C', leakage: 30, rcd_type: 'A' }), article('switch', { poles: '4', current: 63 }), article('spd', { poles: '3N', spd_type: '1+2' })
  ], ['MCN116', 'MBN306', 'NCN132', 'NDN116', 'MCN216', 'MBN225', 'CDA240D', 'CDA240D', 'CPH663D', 'ADA566D', 'SBN463', 'SPA931']);
  assert.deepEqual([
    article('breaker', { poles: '1', current: 16 }), article('breaker', { poles: '1', current: 15, curve: 'C' }), article('rcd', { ...RCD, rcd_type: 'AC' }), article('rcd', { ...RCD, rcd_type: undefined }),
    article('rcd', { ...RCD, selective: true }), article('voltage_relay', { poles: '1N', current: 63 }), article('breaker', {})
  ], Array(7).fill(null));
});

test('equal devices make one row, blanks fill the free places', () => {
  boards.setBoard({ id: board.id, places: 12 });
  const rcd = add('rcd', null, RCD);
  breaker(rcd, 'L1'); breaker(rcd, 'L1'); breaker(rcd, 'L1', { current: 10, curve: 'B' });
  add('rcbo', rcd, { poles: '1N', current: 16, curve: 'C', leakage: 30, rcd_type: 'A' }); // two modules by the catalogue
  const { devices, blanks, warnings } = list();
  assert.deepEqual(devices.map(({ codes, article }) => [codes.join(' '), article]), [['QD1', 'CDA240D'], ['QF1 QF2', 'MCN116'], ['QF3', 'MBN110'], ['QFD1', 'ADA566D']]);
  assert.equal(blanks, 12 - 2 - 3 - 2);
  assert.deepEqual(warnings, []);
  add('voltage_relay', rcd, {});
  assert.deepEqual([list().blanks, list().warnings], [0, ['Ширину не вказано: KV1. Заглушки не пораховано.']]);
});

test('neighbours behind one device share a busbar, and pieces are cut from as few as possible', () => {
  boards.setBoard({ id: board.id, places: 48, per_row: 24 });
  const inlet = add('switch', null, { poles: '2', current: 40 });
  for (const count of [7, 5, 4, 1]) {
    const rcd = add('rcd', inlet, RCD);
    for (let i = 0; i < count; i++) breaker(rcd);
  }
  // Rails: 2+2+7+2+5+2 = 20 and 4 more, then 2+1.
  const [comb, ...rest] = list().combs;
  assert.deepEqual([comb.poles, comb.places, comb.article, comb.pieces, comb.feeds, comb.count, rest.length], [1, 12, 'KDN180A', [7, 5, 4], ['QD1', 'QD2', 'QD3'], 2, 0]);
});

test('behind a three-phase device one-pole breakers take a busbar of three phases, in the order of its teeth', () => {
  boards.setBoard({ id: board.id, places: 24, per_row: 24 });
  const rcd = add('rcd', null, { ...RCD, poles: '4' });
  for (const phase of ['L2', 'L3', 'L1', 'L2']) breaker(rcd, phase);
  breaker(rcd, undefined, { poles: '3' });
  assert.deepEqual(list().combs.map(({ poles, pieces, article }) => [poles, pieces, article]), [[3, [7], 'KDN363A']]);
  assert.deepEqual(list().warnings, []);
  breaker(rcd, 'L2'); // the eighth tooth is L3 when the first is L2
  assert.match(list().warnings.join(), /^Фази QF1–QF6 не йдуть по черзі/);
});

test('a group longer than 12 modules takes the long busbar, and its current is compared with the feeder', () => {
  boards.setBoard({ id: board.id, places: 24, per_row: 24 });
  const inlet = add('switch', null, { poles: '1', current: 80 });
  for (let i = 0; i < 14; i++) breaker(inlet);
  assert.deepEqual(list().combs.map(({ article, count, pieces }) => [article, count, pieces]), [['KDN163B', 1, [14]]]);
  assert.deepEqual(list().warnings, ['QS1: 80 А більше за струм гребінки 63 А.']);
});

test('each RCD has its own N bar, a device that switches the neutral needs none', () => {
  const inlet = add('switch', null, { poles: '2', current: 63 });
  add('spd', inlet, { poles: '1N', spd_type: '2' });
  const [first, second, third] = [1, 2, 3].map(() => add('rcd', inlet, RCD));
  for (let i = 0; i < 7; i++) line(breaker(first));
  for (let i = 0; i < 8; i++) line(breaker(second));
  line(breaker(third)); // its only neutral goes straight to the RCD
  line(add('rcbo', inlet, { poles: '1N', current: 16, curve: 'C', leakage: 30, rcd_type: 'A' }));
  line(breaker(inlet));
  assert.deepEqual(list().bars, [
    { kind: 'N', of: null, needed: 1 + 1 + 3 + 1 + 1, holes: [8], article: 'KM07N' }, // the inlet, the SPD, three RCDs, the RCBO, the last line
    { kind: 'N', of: 'QD1', needed: 8, holes: [8], article: 'KM11N' },
    { kind: 'N', of: 'QD2', needed: 9, holes: [12], article: 'KM11N' },
    { kind: 'PE', of: null, needed: 1 + 1 + 18, holes: [12, 12], article: 'KM25E' }
  ]);
});

test('only cables that begin at the board take holes', () => {
  boards.setBoard({ id: board.id, item: 'panel' });
  const rcd = add('rcd', null, RCD);
  const [a, b] = [line(breaker(rcd)), line(breaker(rcd))];
  for (const [id, cable] of [[a, 'c1'], [a, 'c2'], [a, 'c3'], [b, 'c4']]) boards.assign(cable, id);
  const given = wiring(['c1', 'wire_3_25', ['panel', 'x']], ['c2', 'wire_3_25', ['panel', 'y']], ['c3', 'wire_3_25', ['x', 'z']], ['c4', 'wire_2_15', ['panel', 'w']]);
  // Three neutrals and the feed; the cable of two cores has no PE.
  assert.deepEqual(list(given).bars.map(({ kind, needed }) => [kind, needed]), [['N', 4], ['PE', 3]]);
  // A cable that leaves the board twice, and a line of a television and a computer: no neutral and no earth of its own.
  boards.assign('c5', line(null, 'Інтернет'));
  const more = wiring(['c1', 'wire_3_25', ['panel', 'x'], { exits: { panel: 2 } }], ['c4', 'wire_2_15', ['panel', 'w']], ['c5', 'wire_utp', ['panel', 'v']]);
  assert.deepEqual(list(more).bars.map(({ kind, needed }) => [kind, needed]), [['N', 4], ['PE', 3]]);
});

test('bars of 8 and 12 holes: a joint takes a hole in both', () => {
  assert.deepEqual([1, 8, 9, 12, 13, 14, 15, 18, 19, 22, 23].map(barsFor), [[8], [8], [12], [12], [8, 8], [8, 8], [12, 8], [12, 8], [12, 12], [12, 12], [12, 8, 8]]);
});

const to = (...ends) => ({ branches: Object.fromEntries(ends.map(([box, ...list]) => [box, list.map(([to, keys = 0]) => ({ to, keys }))])) });
// Connectors for one line with these cables.
const joined = (poles, ...cables) => {
  boards.load({});
  board = boards.setBoard({});
  const own = line(add('breaker', null, { poles, current: 16, curve: 'C' }));
  cables.forEach((cable, i) => boards.assign('c' + i, own));
  const { connectors, warnings } = list(wiring(...cables.map(([type, more], i) => ['c' + i, type, [], more])));
  return [...connectors.map(({ article, count }) => `${count} × ${article}`), ...warnings];
};

test('in a box the cores are joined the way the circuit goes', () => {
  const feed = ['wire_3_15', to(['A', ['other']])], lamp = ['wire_3_15', to(['A', ['lamp']])];
  // Phase to the key, neutral and earth to the lamp, the key back to the lamp: four joints of two wires.
  assert.deepEqual(joined('1', feed, ['wire_2_15', to(['A', ['switch', 1]])], lamp), ['4 × 221-412']);
  // Two keys and two lamps: neutral and earth of three cables, phase of two, a pair for every key.
  assert.deepEqual(joined('1', feed, ['wire_3_15', to(['A', ['switch', 2]])], lamp, lamp), ['3 × 221-412', '2 × 221-413']);
  // Two keys and a chandelier of five cores: phase, neutral, earth and two keys.
  assert.deepEqual(joined('1', feed, ['wire_3_15', to(['A', ['switch', 2]])], ['wire_5_15', to(['A', ['lamp']])]), ['5 × 221-412']);
  // Sockets: every core of four ends, one of the cables branches in the box. Box B has one end only.
  assert.deepEqual(joined('1', ['wire_3_25', to(['A', ['other']])], ['wire_3_25', to(['A', ['other'], ['other'], ['other']], ['B', ['other']])]), ['3 × 221-415']);
  // Three phases part into three cables: a pair for each phase, neutral and earth of four.
  const single = ['wire_3_25', to(['A', ['other']])];
  assert.deepEqual(joined('3', ['wire_5_25', to(['A', ['other']])], single, single, single), ['3 × 221-412', '2 × 221-415']);
  // While nobody has told the poles, five cores are three phases, unless one phase comes into the board.
  const five = ['wire_5_25', to(['A', ['other']])];
  assert.deepEqual(joined(null, five, single, single, single).slice(0, 2), ['3 × 221-412', '2 × 221-415']);
  boards.setBoard({ id: board.id, phases: '1' });
  assert.deepEqual(list(wiring(['c0', 'wire_5_25', [], five[1]], ...[1, 2, 3].map(i => ['c' + i, 'wire_3_25', [], single[1]]))).connectors.map(({ article, count }) => `${count} × ${article}`), ['3 × 221-415']);
  // One cable goes on as another.
  assert.deepEqual(joined('3', ['wire_5_60', to(['C', ['other']])], ['wire_5_60', to(['C', ['other']])]), ['5 × 221-612']);
  assert.deepEqual(joined('1', ['wire_3_100', to(['C', ['other'], ['other']])]), ['У коробках ліній Л1 є проводи понад 6 мм²: WAGO 221 для них немає, з\'єднання не пораховано.']);
});

// Sockets that a cable goes to, A2 = the second one in frame A: {A1: how many ends of the cable come there}. A2: 'A1' = no cable goes there, a jumper from A1 does.
const feeds = sockets => ({ sockets: Object.entries(sockets).map(([id, own]) => ({ id, frame: id[0], place: Number(id[1]), ...(own in sockets ? { from: own } : { ends: own }) })) });

test('the earth of a chain is joined in every back box where the chain goes on', () => {
  const one = (type, sockets) => joined('1', [type, feeds(sockets)]);
  // Three sockets in a chain: cable, cable and a tail in the first two. The core goes straight to the last socket, and to a single one.
  assert.deepEqual(one('wire_3_25', { A1: 2, B1: 2, C1: 1 }), ['2 × 221-413']);
  assert.deepEqual(one('wire_3_25', { A1: 1 }), []);
  assert.deepEqual(one('wire_3_25', { A1: 3 }), ['1 × 221-415'], 'the cable branches in the back box');
  // A frame of three at the end of a cable: two jumpers. In the middle of a chain the cable comes in at one side and goes on at the other.
  assert.deepEqual(one('wire_3_25', { A1: 1, A2: 'A1', A3: 'A1' }), ['2 × 221-413']);
  assert.deepEqual(one('wire_3_25', { A1: 2, A2: 'A1', A3: 'A1' }), ['3 × 221-413']);
  assert.deepEqual(one('wire_3_25', { A1: 3, A2: 'A1' }), ['1 × 221-413', '1 × 221-415']);
  // A cable of two cores has no earth. Three phases still have one earth.
  assert.deepEqual(one('wire_2_25', { A1: 2, B1: 1 }), []);
  assert.deepEqual(joined('3', ['wire_5_40', feeds({ A1: 2, B1: 1 })]), ['1 × 221-413']);
  assert.deepEqual(one('wire_3_100', { A1: 2, B1: 1 }), ['У підрозетниках ліній Л1 є проводи понад 6 мм²: WAGO 221 для них немає, з\'єднання не пораховано.']);
  assert.deepEqual(one('wire_3_100', { A1: 1 }), []);
});

test('a jumper joins the sockets of a frame only where no cable joins them', () => {
  const cable = (sockets, ends = [], type = 'wire_3_25') => [type, { ...feeds(sockets), ends: ['A', ...ends] }], feeder = ['wire_3_25', { ends: ['panel', 'box'] }];
  // The chain goes on as another cable, from the same socket or from its neighbour in the frame, near or far.
  assert.deepEqual(joined('1', cable({ A1: 1 }, ['panel']), cable({ A1: 1, B1: 1 })), ['1 × 221-413']);
  assert.deepEqual(joined('1', cable({ A1: 1 }, ['panel']), cable({ A2: 1, B1: 1 })), ['2 × 221-413']);
  assert.deepEqual(joined('1', cable({ A1: 1, A2: 'A1' }, ['panel']), cable({ A4: 1, A3: 'A4', B1: 1 })), ['4 × 221-413']);
  // Two sockets with a cable each from the board, directly or through a box, need no jumper. Then every back box has the wires of its own cables.
  assert.deepEqual(joined('1', cable({ A1: 1 }, ['panel']), cable({ A2: 1 }, ['panel'])), []);
  assert.deepEqual(joined('1', cable({ A1: 1 }, ['panel']), cable({ A2: 1 }, ['box']), feeder), []);
  assert.deepEqual(joined('1', feeder, cable({ A1: 3, B1: 1, C1: 1 }, ['box']), cable({ A2: 1 }, ['box'])), ['1 × 221-415']);
  assert.deepEqual(joined('1', cable({ A1: 1, A2: 'A1' }, ['panel']), cable({ A4: 1, A3: 'A4' }, ['panel'])), ['2 × 221-413']);
  // A jumper that is drawn as a cable is counted as it is drawn: here three cables meet in the first back box.
  assert.deepEqual(joined('1', cable({ A1: 1 }, ['panel']), cable({ A1: 1, A2: 1 })), ['1 × 221-413']);
  assert.deepEqual(joined('1', cable({ A1: 2, B1: 1 }, ['panel']), cable({ A1: 1, A2: 1 })), ['1 × 221-415']);
  // One jumper is enough for two frames that a cable joins, and the order of the cables does not choose the frame.
  const [far, near, between] = [cable({ A2: 2, C1: 1 }, ['box']), cable({ B2: 1 }, ['box']), cable({ A1: 1, B1: 1 })];
  for (const order of [[far, near, between], [near, far, between], [between, near, far], [near, between, far]]) assert.deepEqual(joined('1', feeder, ...order), ['1 × 221-413', '1 × 221-415']);
  // The thickest wire of a back box chooses the connector, and a row with jumpers has wires of one thickness.
  assert.deepEqual(joined('1', cable({ A1: 1 }, ['panel'], 'wire_3_60'), cable({ A1: 1, B1: 1 }, [], 'wire_3_40')), ['1 × 221-613']);
  assert.deepEqual(joined('1', cable({ A1: 1 }, ['panel'], 'wire_3_60'), cable({ A2: 1, B1: 1 }, [], 'wire_3_40')), ['2 × 221-613']);
  assert.deepEqual(joined('1', cable({ A1: 2, B1: 1 }, ['panel'], 'wire_3_60'), cable({ A2: 2, C1: 1 }, ['panel'])), ['1 × 221-413', '1 × 221-613']);
  assert.deepEqual(joined('1', cable({ A1: 1 }, ['panel']), cable({ A1: 1, B1: 1 }, [], 'wire_2_25')), []);
});

test('the sheet tells the connectors of boxes from those of back boxes', () => {
  const [a, b] = [line(breaker(null)), line(breaker(null))];
  for (const [id, cable] of [[a, 'c1'], [a, 'c2'], [b, 'c3'], [b, 'c4']]) boards.assign(cable, id);
  // Two lines in one frame, a socket each: only the second goes on from there. In the box of the first line three cables meet.
  const given = wiring(['c1', 'wire_3_25', [], { ...to(['X', ['other'], ['other'], ['other']]), ...feeds({ A1: 1 }) }], ['c2', 'wire_utp', [], feeds({ A1: 1 })],
    ['c3', 'wire_3_25', [], feeds({ A2: 1 })], ['c4', 'wire_3_25', [], feeds({ A2: 1, B1: 1 })]);
  assert.deepEqual(list(given).connectors.map(({ article, count, lines, sockets }) => [article, count, [...lines], [...sockets]]), [['221-413', 4, [[1, 3]], [[2, 1]]]]);
  const print = given => sheets(board, given)[0].svg.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
  assert.match(print(given), /З'єднувач WAGO 221 на 3 проводи, до 4 мм² коробки ліній: Л1 \(3\); земля в підрозетниках ліній: Л2 \(1\) 4 221-413/);
  assert.match(print(given), /WAGO: фаза в коробці.*WAGO в підрозетниках/);
  const chain = wiring(['c1', 'wire_3_25', [], feeds({ A1: 2 })]);
  assert.match(print(chain), / земля в підрозетниках ліній: Л1 \(1\) 1 221-413/);
  assert.doesNotMatch(print(chain), /коробки ліній|фаза в коробці/);
});

test('a voltage relay and the coil of a contactor take a hole on the N bar', () => {
  const inlet = add('switch', null, { poles: '2', current: 40 });
  const count = () => list().bars.find(({ kind, of }) => kind === 'N' && !of)?.needed ?? 0;
  for (let i = 0; i < 3; i++) line(breaker(inlet)); // three neutrals and the feed
  const before = count();
  assert.equal(before, 4);
  const relay = add('voltage_relay', inlet, { poles: '1', current: 63 });
  assert.equal(count(), before + 1);
  add('contactor', relay, { poles: '1', current: 25 });
  assert.equal(count(), before + 2);
  boards.setDevice(board.id, { id: relay, poles: '1N' }); // the neutral goes through it and has its hole already
  assert.equal(count(), before + 2);
});

test('the sheet is in Ukrainian and has a row for everything', () => {
  boards.setBoard({ id: board.id, places: 12 });
  const rcd = add('rcd', null, RCD);
  line(breaker(rcd), 'Кухня'); line(breaker(rcd), 'Зал');
  const [{ svg, title }, ...rest] = sheets(board, wiring());
  const texts = [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(([, text]) => text).join(' | ');
  assert.deepEqual([title, rest.length], ['Специфікація', 0]);
  for (const text of ['ПЗВ 40 А · 2P · 30 мА · тип A', 'Hager CDA240D', 'Автомат C16 · 1P', 'Hager MCN116 (6 кА)', 'Гребінка вилкова 1P, 12 мод.', 'Шина N ізольована, 8 отворів', 'нулі після QD1: проводів 3', 'Шина PE, 8 отворів', 'Заглушка на вільне місце, 1 мод.']) assert(texts.includes(text), text);
  assert.doesNotMatch(texts, /[ыъэё]/i);
  boards.load({});
  assert.deepEqual(sheets(boards.setBoard({ name: 'Порожній' }), wiring()), []);
});

test('neutrals stay apart behind an RCBO whose leakage nobody has filled in yet', () => {
  const inlet = add('switch', null, { poles: '2', current: 40 });
  const rcbo = add('rcbo', inlet, { poles: '1N', current: 16, curve: 'C' });
  line(breaker(rcbo)); line(breaker(rcbo)); line(breaker(inlet));
  const neutrals = () => list().bars.filter(({ kind }) => kind === 'N').map(({ of, needed }) => [of, needed]);
  assert.deepEqual(neutrals(), [[null, 3], ['QFD1', 3]]);
  boards.setDevice(board.id, { id: rcbo, leakage: 30 });
  assert.deepEqual(neutrals(), [[null, 3], ['QFD1', 3]]);
});

test('the place of a generator in the list changes nothing', () => {
  const generator = add('generator'), change = add('changeover', null, { poles: '2', reserve: generator });
  const rcd = add('rcd', change, RCD);
  line(breaker(rcd)); line(breaker(rcd));
  const neutrals = () => list().bars.filter(({ kind }) => kind === 'N').map(({ of, needed }) => [of, needed]);
  assert.deepEqual(neutrals(), [['QD1', 3]]);
  boards.orderDevices(board.id, [change, generator]);
  assert.deepEqual(neutrals(), [['QD1', 3]]);
});

test('busbars follow the rails with the widths of the chosen articles', () => {
  boards.setBoard({ id: board.id, places: 12, per_row: 6 });
  const inlet = add('switch', null, { poles: '2', current: 40 });
  for (let i = 0; i < 3; i++) add('rcbo', inlet, { poles: '1N', current: 16, curve: 'C', leakage: 30, rcd_type: 'A' });
  // 2 + 2 + 2 fill the first rail, the third RCBO stands alone on the second one.
  assert.deepEqual(list().combs.map(({ poles, pieces }) => [poles, pieces]), [[2, [4]]]);
});

test('a one-pole busbar gives one phase', () => {
  const rcd = add('rcd', null, RCD);
  breaker(rcd, 'L1'); breaker(rcd, 'L2');
  assert.deepEqual(list().warnings, ['QF1–QF2: указано фази L1 і L2, а спільна гребінка дасть їм одну.']);
});

test('pieces are cut from the fewest busbars, not from the first that fits', () => {
  boards.setBoard({ id: board.id, places: 96, per_row: 48 });
  const inlet = add('switch', null, { poles: '2', current: 40 });
  for (const count of [6, 5, 4, 3, 3, 3]) {
    const rcd = add('rcd', inlet, RCD);
    for (let i = 0; i < count; i++) breaker(rcd);
  }
  const [comb] = list().combs;
  assert.deepEqual([comb.pieces, comb.count], [[6, 5, 4, 3, 3, 3], 2]); // 6 + 3 + 3 and 5 + 4 + 3
});

test('one terminal of Hager stands for all ordinary bars of the earth', () => {
  const inlet = add('switch', null, { poles: '2', current: 40 });
  for (let i = 0; i < 14; i++) line(breaker(inlet));
  // 15 wires: a bar of 12 holes and one of 8, a joint takes a hole in both.
  const texts = [...sheets(board, wiring())[0].svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(([, text]) => text).join(' | ');
  assert.match(texts, /Шина PE, 12 отворів .*або замість усіх 1 × Hager KM25E .*Шина PE, 8 отворів .*див\. рядок вище/);
  assert.equal(texts.match(/KM25E/g).length, 1);
});
