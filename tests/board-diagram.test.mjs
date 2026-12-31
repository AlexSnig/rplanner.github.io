// The one-line diagram and the DIN rail as data: columns, sheets, rails and texts. How they look is checked in the browser.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const boards = require('../files/js/v2/boards.js');
const diagram = require('../files/js/v2/board-diagram.js');

let board, cables;
beforeEach(() => {
  boards.load({});
  cables = [];
  board = boards.setBoard({ name: 'ЩО-1' });
});
const add = (kind, from = null, fields = {}) => boards.setDevice(board.id, { kind, from, ...fields }).id;
function line(device, type = 'wire_3_25', title = 'Кабель 3 x 2.5', length = 10, fields = {}) {
  const id = 'cable' + cables.length;
  cables.push({ id, type, title, length, ends: [] });
  return boards.setLine(board.id, { device, cables: [id], ...fields }).id;
}
const draw = options => diagram.sheets(board, { survey: boards.survey({ cables, boxes: new Set() }), ...options });
const texts = svg => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map(([, text]) => text);

test('a device stands above the first thing it feeds, and nothing shares a place', () => {
  const inlet = add('breaker'), spd = add('spd', inlet), rcd = add('rcd', inlet);
  const first = add('breaker', rcd), second = add('breaker', rcd), spare = add('breaker', inlet);
  const [a, b, c] = [line(first), line(first), line(second)];
  const loose = boards.setLine(board.id, {}).id;
  const { nodes, columns, depth } = diagram.layout(board);
  const place = id => { const { column, depth } = nodes.find(({ device, line }) => (device || line).id === id); return [column, depth]; };
  assert.deepEqual([inlet, spd, rcd, first, a, b, second, c, spare, loose].map(place),
    [[0, 0], [0, 1], [1, 1], [1, 2], [1, 3], [2, 3], [3, 2], [3, 3], [4, 1], [5, 0]]);
  assert.deepEqual([columns, depth], [6, 3]);
  assert.equal(new Set(nodes.map(({ column, depth }) => `${column}:${depth}`)).size, nodes.length);
});

test('a long diagram goes on over sheets, and each device and line is drawn once', () => {
  const inlet = add('breaker', null, { poles: '3', current: 40, curve: 'C' }), rcd = add('rcd', inlet, { poles: '4', current: 40, leakage: 30 });
  for (let i = 1; i <= 25; i++) line(add('breaker', rcd, { poles: '1', current: 16, curve: 'B' }), undefined, undefined, i, { name: 'Комната ' + i });
  const sheets = draw({ date: '26.12.2026' });
  assert.deepEqual(sheets.map(({ title }) => title), ['Однолінійна схема', 'Однолінійна схема', 'Однолінійна схема', 'DIN-рейка']);
  const found = sheets.map(({ svg }) => texts(svg)), all = found.slice(0, 3).flat();
  for (let i = 1; i <= 25; i++) assert.equal(all.filter(text => text === 'Л' + i).length, 1, `line ${i}`);
  for (let i = 1; i <= 26; i++) assert.equal(all.filter(text => text === 'QF' + i).length, 1, `breaker ${i}`);
  assert(found[0].includes('арк. 2') && !found[0].includes('арк. 1'));
  assert(found[1].includes('QD1') && found[1].includes('арк. 1') && found[1].includes('арк. 3'));
  assert(found[2].includes('QD1') && found[2].includes('арк. 2') && !found[2].includes('арк. 4'));
  assert(found[3].includes('26.12.2026 · аркуш 4 з 4'));
  assert.equal(all.filter(text => text === '3×2,5 мм²').length, 25);
});

test('the table tells what is known about a line', () => {
  const inlet = add('breaker', null, { phase: 'L2' });
  const garage = line(inlet, 'wire_5_40', 'Кабель 5 x 4', 12.345, { name: 'Гараж', laying: 'C' });
  boards.setBoard({ name: 'ЩГ', fed_by: garage });
  let found = texts(draw()[0].svg);
  assert(found.join(' ').includes('Гараж, живить ЩГ'));
  for (const text of ['Л1', '5×4 мм²', '12,35', 'L2', 'У штукатурці', 'Прокладання', 'Фаза', 'Ввід']) assert(found.includes(text), text);
  assert(!found.includes('Із запасом, м'));
  found = texts(draw({ withReserve: metres => metres * 1.1 })[0].svg);
  assert(found.includes('Із запасом, м') && found.includes('13,58'));

  boards.setDevice(board.id, { id: inlet, phase: null });
  boards.setLine(board.id, { id: garage, laying: null, cables: [], device: null });
  found = texts(draw()[0].svg);
  assert(!found.includes('Фаза') && !found.includes('Прокладання'));
  assert(found.includes('немає на плані') && found.join(' ').includes('апарат не вибрано'));

  board = boards.all()[1];
  add('switch');
  assert(texts(draw()[0].svg).join(' ').includes('Від ЩО-1 Л1 Гараж'));
});

test('devices get letters and numbers, unless they have a name', () => {
  const ids = [add('breaker'), add('breaker', null, { name: 'QF2' }), add('breaker'), add('rcd'), add('rcbo'), add('meter', null, { name: 'Счётчик РЭС' })];
  const codes = boards.codes(board);
  assert.deepEqual(ids.map(id => codes.get(id)), ['QF1', 'QF2', 'QF3', 'QD1', 'QFD1', 'Счётчик РЭС']);
});

test('rails take whole devices, and tell when the enclosure is too small', () => {
  boards.setBoard({ id: board.id, places: 10, per_row: 4 });
  for (const width of [3, 2, 2, 1.5]) add('breaker', null, { width });
  const rows = () => boards.pack(board).map(({ devices, places, extra }) => [devices.map(({ width }) => width), places, extra]);
  assert.deepEqual(rows(), [[[3], 4, false], [[2, 2], 4, false], [[1.5], 2, false]]);
  add('breaker', null, { width: 1 });
  assert.deepEqual(rows().slice(2), [[[1.5], 2, false], [[1], null, true]]);
  assert(texts(draw().at(-1).svg).some(text => text.includes('У щиті немає стільки місць')));
  boards.setBoard({ id: board.id, places: null, per_row: null });
  assert.deepEqual(rows(), [[[3, 2, 2, 1.5, 1], null, false]], 'twelve on a rail, unless told otherwise');
  boards.setDevice(board.id, { id: add('meter'), width: 14 });
  assert.deepEqual(rows()[1], [[14], null, false], 'a device wider than the rail stands alone');

  const relay = add('voltage_relay');
  const found = texts(draw().at(-1).svg);
  assert(found.includes('ширина?') && found.includes(`Ширину не вказано, показано найменшу: ${boards.codes(board).get(relay)}`));
});

test('texts are cut to their width and cannot become markup', () => {
  assert.deepEqual(diagram.wrap('Розетки кухни', 100), ['Розетки кухни']);
  assert.deepEqual(diagram.wrap('Розетки кухни', 12), ['Розетки', 'кухни']);
  assert.deepEqual(diagram.wrap('', 12), []);
  for (const text of ['Электроводонагреватель', 'Очень длинное название линии для кухни', 'ЩЩЩЩЩЩЩЩЩЩЩЩЩЩ', '💡'.repeat(12)]) {
    const lines = diagram.wrap(text, 12, 3, 2);
    assert.equal(lines.length, 2);
    assert(lines[1].endsWith('…') && lines.every(line => diagram.measure(line) <= 12), text);
  }
  boards.setBoard({ id: board.id, name: '<img src=x>&"' });
  line(add('breaker', null, { name: '<b>' }), undefined, undefined, undefined, { name: '</text><script>' });
  for (const { svg } of draw()) {
    assert(!/<(img|b|script)\b/.test(svg));
    assert(svg.includes('&lt;img src=x&gt;&amp;&quot;'));
  }
});

test('a deep board is made smaller to stay on the sheet, an empty one has no sheets', () => {
  assert.deepEqual(draw(), []);
  let from = null;
  for (let i = 0; i < 14; i++) from = add('switch', from);
  line(from);
  const [{ svg }] = draw();
  const scale = Number(/scale\(([\d.]+)\)/.exec(svg)[1]);
  const lowest = Math.max(...[...svg.matchAll(/y="([\d.]+)"/g)].map(([, y]) => Number(y)), ...[...svg.matchAll(/M[\d.]+ ([\d.]+)L/g)].map(([, y]) => Number(y)));
  assert(scale < 0.7 && 20 + lowest * scale <= 200.5, `${lowest} at ${scale}`);
});

test('places that make no sense do not come in from a file', () => {
  const plan = {};
  boards.setBoard({ id: board.id, places: 24, per_row: 12 });
  boards.save(plan);
  const file = JSON.parse(JSON.stringify(plan));
  boards.load(file);
  assert.deepEqual([boards.get(board.id).places, boards.get(board.id).per_row], [24, 12]);
  Object.assign(file.boards[board.id], { places: 1e9, per_row: '12' });
  boards.load(file);
  assert.deepEqual(['places' in boards.get(board.id), 'per_row' in boards.get(board.id)], [false, false]);
  for (const per_row of [0.5, -1, 49]) assert.throws(() => boards.setBoard({ id: board.id, per_row }), /whole number from 1 to 48/);
});

test('no rating of a device gets lost, neither on the diagram nor on a narrow rail', () => {
  const values = { poles: '3N', current: 125, curve: 'C', leakage: 300, rcd_type: 'AC', selective: true, spd_type: '1+2', phase: 'L3', transfer: 'manual' };
  boards.setBoard({ id: board.id, per_row: 48 });
  for (const [kind, { fields, source }] of Object.entries(boards.KINDS)) {
    const own = Object.fromEntries(Object.entries(values).filter(([field]) => fields.includes(field)));
    for (const name of ['', 'Диф ванной', 'Очень длинное название аппарата для ванной комнаты']) {
      const id = add(kind, null, { ...own, name, width: source ? null : 1 });
      const expected = boards.ratings(boards.findDevice(id).device).split(' · ');
      assert.equal(draw().some(({ title }) => title === 'DIN-рейка'), !source, 'a generator does not stand on the rail');
      for (const { title, svg } of draw()) {
        const found = ` ${texts(svg).join(' ')} `;
        for (const rating of expected) assert(found.includes(` ${rating} `), `${rating} of ${kind} "${name}" on ${title}`);
      }
      boards.remove(id);
    }
  }
});

test('the phase of a line comes from the nearest device, even in the board above', () => {
  const phases = () => { const found = texts(draw()[0].svg), at = found.indexOf('Фаза'); return at < 0 ? [] : found.slice(at + 1).filter(text => /^L\d$/.test(text)); };
  const inlet = add('breaker', null, { poles: '3', phase: 'L3' });
  line(inlet, 'wire_5_40');
  assert.deepEqual(phases(), [], 'a three-phase line has no single phase');
  const single = line(add('breaker', inlet, { poles: '1', phase: 'L2' }));
  assert.deepEqual(phases(), ['L2']);
  board = boards.setBoard({ name: 'Гараж', fed_by: single });
  line(add('breaker', add('rcd', null, { poles: '2' }), { poles: '1' }));
  assert.deepEqual(phases(), ['L2']);
});

test('the rail tells which group a device belongs to and cuts long names instead of dropping them', () => {
  const rcd = add('rcd', null, { poles: '2', current: 40, leakage: 30 }), breaker = add('breaker', rcd, { poles: '1' });
  const on = () => texts(draw().at(-1).svg).join(' ');
  line(breaker, undefined, undefined, undefined, { name: 'Розетки кухни: фартук, остров и посудомойка' });
  assert.match(on(), /від QD1 Л1 Розетки кухни: фартук, остров и…/);
  line(breaker, undefined, undefined, undefined, { name: 'Розетки спальни и детской комнаты' });
  assert.match(on(), /Л1 Розетки кухни:… Л2 Розетки спальни и…/);
  for (let i = 0; i < 3; i++) line(breaker, undefined, undefined, undefined, { name: 'Свет' });
  assert.match(on(), /Л1, Л2, Л3, Л4, Л5/);
});

test('a device of unknown width takes at least a module per phase', () => {
  boards.setBoard({ id: board.id, places: 6 });
  for (const [kind, poles, least] of [['breaker', '1N', 1], ['rcd', '3', 3], ['voltage_relay', '3N', 1]]) {
    assert.equal(boards.leastWidth(boards.findDevice(add(kind, null, { poles })).device), least);
  }
  assert.deepEqual(boards.modules(board), { used: 3, unknown: 2, free: 3, missing: 0, unplaced: 0 });
  add('breaker', null, { poles: '2' });
  assert.deepEqual(boards.modules(board), { used: 5, unknown: 2, free: 1, missing: 1, unplaced: 2 }, 'they surely do not fit');
});

test('a narrow rail still tells sources and numbers of lines apart', () => {
  const on = () => texts(draw().at(-1).svg);
  const group = name => add('breaker', add('rcd', null, { poles: '2', name }), { poles: '1', current: 16, curve: 'C' });
  boards.setBoard({ id: board.id, places: 36, per_row: 36 });
  const first = group(''), second = group('');
  assert.deepEqual(on().join(' ').match(/від QD\d/g), ['від QD1', 'від QD2']);
  for (const [i, id] of [first, second].entries()) boards.setDevice(board.id, { id: boards.findDevice(id).device.from, name: ['УЗО кухня', 'УЗО ванная'][i] });
  boards.setBoard({ id: board.id, places: 12, per_row: 12 });
  assert.deepEqual(on().join(' ').match(/від УЗО [а-я]+/g), ['від УЗО кухня', 'від УЗО ванная']);

  boards.setBoard({ id: board.id, places: 48, per_row: 48 });
  for (let number = 12; number < 16; number++) line(first, undefined, undefined, undefined, { number, name: 'Комната ' + number });
  assert.match(on().join(' '), /Л12, Л13, Л14, Л15/);
});

test('texts of half a module stay inside the device', () => {
  boards.setBoard({ id: board.id, places: 48, per_row: 48 });
  add('rcbo', null, { width: 0.5, poles: '1N', current: 16, curve: 'C', leakage: 30, rcd_type: 'AC' });
  const right = 10 + 277 / 48 / 2;
  const found = [...draw().at(-1).svg.matchAll(/<text x="([\d.]+)"[^>]*font-size="([\d.]+)"[^>]*>([^<]*)</g)].map(([, x, size, text]) => [text, 10 + Number(x) + diagram.measure(text, Number(size))]);
  for (const rating of ['C16', '1P+N', '30', 'мА', 'тип', 'AC']) assert(found.find(([text]) => text === rating)?.[1] <= right, rating);
});

test('devices may fit into a board by number but not on its rails', () => {
  boards.setBoard({ id: board.id, places: 12, per_row: 6 });
  for (let i = 0; i < 3; i++) add('rcd', null, { poles: '4' });
  assert.deepEqual(boards.modules(board), { used: 12, unknown: 0, free: 0, missing: 0, unplaced: 4 });
  boards.setBoard({ id: board.id, per_row: 12 });
  assert.equal(boards.modules(board).unplaced, 0);
  // Nobody said how long the rails of a big enclosure are.
  boards.setBoard({ id: board.id, places: 13, per_row: null });
  add('breaker', null, { poles: '1' });
  assert.equal(boards.modules(board).unplaced, 0);
});

// ---- a second supply ----

test('a generator is drawn to the left of its change-over switch and one row above it', () => {
  const inlet = add('breaker'), meter = add('meter', inlet), generator = add('generator'), guard = add('breaker', generator);
  const change = add('changeover', meter, { reserve: guard }), first = add('breaker', change), second = add('breaker', meter);
  line(first);
  line(second);
  const places = () => { const { nodes } = diagram.layout(board); return id => { const { column, depth } = nodes.find(({ device }) => device?.id === id); return [column, depth]; }; };
  assert.deepEqual([generator, guard, inlet, meter, change, first, second].map(places()), [[0, 0], [0, 1], [1, 0], [1, 1], [1, 2], [1, 3], [2, 2]]);
  assert(!texts(draw()[0].svg).some(text => text.startsWith('II')), 'the link is drawn, so it needs no words');

  // A longer way from the generator than from the grid moves the grid down.
  const relay = add('voltage_relay', guard), extra = add('switch', relay);
  boards.setDevice(board.id, { id: change, reserve: extra });
  assert.deepEqual([generator, extra, inlet, meter, change].map(places()), [[0, 0], [0, 3], [1, 2], [1, 3], [1, 4]]);
});

test('a second supply that cannot be drawn is named at both ends', () => {
  const inlet = add('breaker'), other = add('breaker', inlet), inverter = add('inverter', other), change = add('changeover', inlet, { reserve: inverter });
  line(add('breaker', change), undefined, undefined, undefined, { name: 'Котёл' });
  line(other);
  const found = texts(draw()[0].svg).join(' ');
  assert.match(found, /II від UZ1/);
  assert.match(found, /до QS1, II/);
  assert.match(found, /Резерв UZ1/);
  const [, onRail] = draw().map(({ svg }) => texts(svg).join(' '));
  assert.match(onRail, /від QF1, II від UZ1/);
  assert.equal(onRail.match(/і від UZ1/g).length, 1, 'only the breaker behind the switch has it from afar');
});

test('two generators never hang on the inlet', () => {
  const inlet = add('breaker'), generators = [add('generator'), add('generator')];
  const changes = generators.map(reserve => add('changeover', inlet, { reserve }));
  changes.forEach(id => line(id));
  const { nodes, roots } = diagram.layout(board);
  assert.deepEqual(roots.map(({ device }) => device.id), [inlet]);
  assert.equal(new Set(nodes.map(({ column, depth }) => `${column}:${depth}`)).size, nodes.length);
  const found = texts(draw()[0].svg);
  assert.deepEqual([found.filter(text => text === 'II від G2').length, found.filter(text => text === 'II від G1').length], [1, 0]);
});

test('the inlet tells what the user has said about it', () => {
  add('breaker', add('rcd'));
  const told = () => { const all = texts(draw()[0].svg); return all.slice(all.indexOf('Ввід') + 1, all.indexOf('QD1')); };
  assert.deepEqual(told(), []);
  boards.setBoard({ id: board.id, earthing: 'TN-C-S', phases: '1', inlet: 40, allowed: 5.5 });
  assert.deepEqual(told(), ['TN-C-S', '1 фаза', 'автомат 40 А', 'до щита', 'дозволено', '5,5 кВт']);
  boards.setBoard({ id: board.id, earthing: null, phases: '3', allowed: null });
  assert.deepEqual(told(), ['3 фази', 'автомат 40 А', 'до щита']);
  // The lines stay above the table even over a single device.
  boards.load({});
  board = boards.setBoard({ name: 'ЩО-1', earthing: 'TN-C-S', phases: '1', inlet: 40, allowed: 5 });
  add('switch');
  const { svg } = draw()[0], y = value => Number(svg.match(new RegExp(`y="([\\d.]+)"[^>]*>${value}<`))[1]);
  assert(y('5 кВт') < y('№ лінії') - 3, `${y('5 кВт')} and ${y('№ лінії')}`);
  // One in the board does not take the other one away. A board behind another one has only an earthing system of its own.
  boards.setDevice(board.id, { kind: 'breaker', from: board.devices[0].id, current: 25 });
  assert(texts(draw()[0].svg).includes('до щита'));
  const feeder = boards.setLine(board.id, { device: board.devices[1].id }).id;
  board = boards.setBoard({ name: 'ЩГ', fed_by: feeder, earthing: 'TT', phases: '1', inlet: 16 });
  add('rcd');
  const all = texts(draw()[0].svg);
  assert(all.includes('TT') && !all.includes('1 фаза') && !all.includes('автомат 16 А'));
});
