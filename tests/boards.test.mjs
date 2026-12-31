// The model of electrical boards without a browser. Drawing, saving and the window are tested in mcp/tests/boards.test.mjs.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const boards = createRequire(import.meta.url)('../files/js/v2/boards.js');
const saved = () => { const plan = {}; boards.save(plan); return JSON.parse(JSON.stringify(plan)); };
const cable = (id, type, length, ...ends) => ({ id, type, title: type, length, ends });

beforeEach(() => boards.load({}));

test('a cable may have several points of one box, and the way on begins at any of them', () => {
  const cable = (...ids) => {
    const matrix = ids.map((_, i) => ids.map((_, j) => Math.abs(i - j) === 1 ? { length: 1 } : null)); // one after another
    return {
      vertexes: ids.map(id => ({ id, type: id === 'box' ? 'multi' : 'node', point: { x: 0, y: 0 } })), matrix,
      getConnectedVertexes: id => ids.filter((_, i) => matrix[ids.indexOf(id)][i]), // like the core, which looks at the first point with this ID
    };
  };
  globalThis.ITEMS = { box: { props: { id: 'box', name: 'electric_box' } } };
  try {
    const dropped = cable('box', 'box', 'a', 'z'), ring = cable('box', 'a', 'z', 'box'); // a bend was dropped on the box; the cable comes back to it
    assert.deepEqual([[...boards.reached(dropped)], boards.returnsTo(dropped)], [[['box', 1]], null]);
    assert.deepEqual([[...boards.reached(ring)], boards.returnsTo(ring)], [[['box', 2]], 'box']);
  } finally {
    delete globalThis.ITEMS;
  }
});

test('a socket without a cable hangs on the nearest one in its frame that has a cable', () => {
  const board = boards.setBoard({ name: 'ЩО-1' });
  // Places in the frame that each cable feeds, one of these cables to each of the given places.
  const fed = (names, ...places) => {
    const cables = places.map(place => ({
      id: 'c' + place, type: 'wire_3_25', items: {}, vertexes: [{ id: 'n' + place, type: 'node', point: { x: 0, y: 0 } }, { id: 'frame|s|p' + place, type: 'electrospot' }],
      matrix: [[null, {}], [{}, null]], updateCablesLength() {}, getConnectedVertexes: () => ['n' + place],
    }));
    Object.assign(globalThis, {
      global_tools: {}, CABLES_SOCKET: Object.fromEntries(cables.map(cable => [cable.id, cable])),
      ITEMS: { frame: { props: { name: 'socket_group', socket_group: names.map((name, i) => ({ id: 'p' + i, name })) } } },
    });
    try {
      const lines = cables.map(({ id }) => { const line = boards.setLine(board.id, {}).id; boards.assign(id, line); return line; });
      const survey = boards.survey();
      return lines.map(id => survey.lines.get(id).cables[0].sockets.map(({ place }) => place));
    } finally {
      for (const name of ['global_tools', 'CABLES_SOCKET', 'ITEMS']) delete globalThis[name];
    }
  };
  const [one, ip44] = ['socket', 'socket_ip44'];
  assert.deepEqual(fed([one, ip44, one, one], 0, 3), [[0, 1], [2, 3]]);
  assert.deepEqual(fed([one, one, one], 0, 2), [[0, 1], [2]], 'the left one if both are as near');
  assert.deepEqual(fed([one, 'light_switch', one, one], 0, 3), [[0], [2, 3]], 'a switch takes a place in the frame');
  assert.deepEqual(fed(['socket_tv', one, 'socket_usb', one], 3), [[1, 3]], 'what has no earth is not counted');
});

test('devices form a tree and a loop is refused', () => {
  const { id } = boards.setBoard({ name: ' ЩО-1 ' });
  const add = (kind, from, fields) => boards.setDevice(id, { kind, from, ...fields }).id;
  const inlet = add('breaker', null, { poles: '2', current: 40, curve: 'C' });
  const spd = add('spd', inlet, { poles: '2', spd_type: '2' });
  const fire = add('rcd', inlet, { poles: '2', current: 63, leakage: 300, selective: true });
  const group = add('rcd', fire, { poles: '2', current: 40, leakage: 30, rcd_type: 'A' });
  const kitchen = add('breaker', group, { poles: '1', current: 16, curve: 'C', phase: 'L1' });
  const light = add('breaker', fire, { poles: '1', current: 10, curve: 'B' });

  const board = boards.get(id);
  assert.equal(board.name, 'ЩО-1');
  assert.deepEqual(boards.tree(board).map(({ device, depth }) => [device.id, depth]),
    [[inlet, 0], [spd, 1], [fire, 1], [group, 2], [kitchen, 3], [light, 2]]);
  assert.equal(boards.ratings(board.devices[0]), 'C40 · 2P');
  assert.equal(boards.ratings(board.devices[2]), '63 А · 2P · 300 мА · S');
  assert.equal(boards.ratings(board.devices[4]), 'C16 · 1P · L1');

  assert.throws(() => boards.setDevice(id, { id: fire, from: kitchen }), /cannot be fed from itself/);
  assert.throws(() => boards.setDevice(id, { id: fire, from: fire }), /cannot be fed from itself/);
  assert.throws(() => add('breaker', spd), /surge protection/);
  assert.throws(() => boards.setDevice(id, { id: group, kind: 'spd' }), /feeds others/);
  assert.throws(() => add('rcd', null, { curve: 'C' }), /does not apply to rcd/);
  assert.throws(() => add('breaker', null, { poles: '5' }), /must be one of/);
  assert.throws(() => add('breaker', null, { current: -1 }), /must be a number/);
  assert.throws(() => add('fuse'), /must be one of/);
  assert.equal(board.devices.length, 6, 'a refused device leaves nothing behind');

  boards.moveDevice(light, -1);
  assert.deepEqual(boards.tree(board).map(({ device }) => device.id), [inlet, spd, fire, light, group, kitchen]);
  boards.moveDevice(light, -1);
  assert.deepEqual(boards.tree(board).map(({ device }) => device.id), [inlet, spd, fire, light, group, kitchen]);

  boards.orderDevices(id, [group, light]);
  assert.deepEqual(boards.tree(board).map(({ device }) => device.id), [inlet, spd, fire, group, kitchen, light]);
  boards.orderDevices(id, [light, group]);
  assert.throws(() => boards.orderDevices(id, [group, group]), /twice/);
  assert.throws(() => boards.orderDevices(id, [group, 'none']), /No device "none"/);
  assert.deepEqual(boards.tree(board).map(({ device }) => device.id), [inlet, spd, fire, light, group, kitchen]);

  // Another kind keeps only the values that make sense for it.
  boards.setDevice(id, { id: light, kind: 'rcd' });
  assert.deepEqual(board.devices.find(device => device.id === light), { id: light, kind: 'rcd', from: fire, poles: '1', current: 10 });

  // What a removed device fed moves up to its source.
  const line = boards.setLine(id, { name: 'Кухня', device: group });
  boards.remove(group);
  assert.equal(board.devices.find(device => device.id === kitchen).from, fire);
  assert.equal(line.device, null);
});

test('modules are counted only where the width is known', () => {
  const { id } = boards.setBoard({ places: 12 });
  boards.setDevice(id, { kind: 'breaker', poles: '2' });
  boards.setDevice(id, { kind: 'rcd', poles: '4' });
  const relay = boards.setDevice(id, { kind: 'voltage_relay', poles: '2' });
  boards.setDevice(id, { kind: 'breaker', poles: '1N' });
  assert.deepEqual(boards.modules(boards.get(id)), { used: 6, unknown: 2, free: 6, missing: 0, unplaced: 0 });
  boards.setDevice(id, { id: relay.id, width: 3 });
  assert.deepEqual(boards.modules(boards.get(id)), { used: 9, unknown: 1, free: 3, missing: 0, unplaced: 0 });
  boards.setDevice(id, { id: relay.id, width: null });
  assert.equal('width' in relay, false);
  assert.throws(() => boards.setBoard({ id, places: 2.5 }), /whole number/);
});

test('every board numbers its own lines, and a taken number is exchanged', () => {
  const first = boards.setBoard({}), second = boards.setBoard({});
  assert.deepEqual([first.name, second.name], ['ЩО-1', 'ЩО-2']);
  const [a, b, c] = ['Свет', 'Кухня', 'Ванная'].map(name => boards.setLine(first.id, { name }));
  const other = boards.setLine(second.id, { name: 'Улица' });
  assert.deepEqual([a, b, c, other].map(line => line.number), [1, 2, 3, 1]);
  boards.setLine(first.id, { id: c.id, number: 1 });
  assert.deepEqual(first.lines.map(boards.lineTitle), ['Л1 Ванная', 'Л2 Кухня', 'Л3 Свет']);
  assert.throws(() => boards.setLine(first.id, { number: 2 }), /already exists/);
  boards.remove(b.id);
  assert.equal(boards.setLine(first.id, {}).number, 4, 'a free number in the middle is not reused by itself');
  boards.setLine(first.id, { id: c.id, number: 9999 });
  assert.equal(boards.setLine(first.id, {}).number, 1, 'until the numbers are over');
  assert.throws(() => boards.setLine(second.id, { id: a.id }), /No line/);
});

test('a board can feed other boards but not itself', () => {
  const [main, floor, garage] = ['ГРЩ', 'ЩО-2', 'Гараж'].map(name => boards.setBoard({ name }));
  const toFloor = boards.setLine(main.id, {}), toGarage = boards.setLine(floor.id, {}), back = boards.setLine(garage.id, {});
  boards.setBoard({ id: floor.id, fed_by: toFloor.id });
  boards.setBoard({ id: garage.id, fed_by: toGarage.id });
  assert.throws(() => boards.setBoard({ id: main.id, fed_by: toFloor.id }), /cannot feed itself/);
  assert.throws(() => boards.setBoard({ id: main.id, fed_by: back.id }), /cannot feed itself/);
  boards.setBoard({ id: floor.id, item: 'symbol' });
  assert.throws(() => boards.setBoard({ id: main.id, item: 'symbol' }), /already belongs/);
  boards.remove(toFloor.id);
  assert.equal(floor.fed_by, null);
  boards.remove(floor.id);
  assert.equal(garage.fed_by, null);
});

test('cables behind junction boxes take the line of the cable that comes in', () => {
  const { id } = boards.setBoard({});
  const kitchen = boards.setLine(id, { cables: ['in', 'gone'] }), hall = boards.setLine(id, {});
  const drawing = {
    boxes: new Set(['box1', 'box2', 'box3']),
    cables: [
      cable('in', 'wire_3_25', 10, 'board', 'box1'), cable('mid', 'wire_3_25', 4, 'box1', 'box2'),
      cable('end', 'wire_3_15', 2.5, 'box2', 'lamp'), cable('tv', 'wire_tv', 7, 'box1', 'tv'),
      cable('own', 'wire_3_25', 5, 'board', 'box3'), cable('both', 'wire_3_25', 1, 'box3', 'box2'),
      cable('alone', 'wire_3_25', 3, 'board', 'socket'),
    ],
  };
  let result = boards.survey(drawing);
  const ids = line => result.lines.get(line.id).cables.map(({ id, inherited }) => id + (inherited ? '*' : ''));
  assert.deepEqual(ids(kitchen), ['in', 'mid*', 'end*', 'own*', 'both*']);
  assert.equal(result.lines.get(kitchen.id).length, 22.5);
  assert.deepEqual(result.lines.get(kitchen.id).types.map(({ type, count, length }) => [type, count, length]), [['wire_3_25', 4, 20], ['wire_3_15', 1, 2.5]]);
  assert.deepEqual(result.free.map(({ id }) => id), ['alone'], 'a TV cable needs no line');

  // Now two lines come together through boxes 1, 2 and 3.
  boards.assign('own', hall.id);
  result = boards.survey(drawing);
  assert.deepEqual(ids(kitchen), ['in']);
  assert.deepEqual(ids(hall), ['own']);
  assert.deepEqual([...result.conflicts.keys()].sort(), ['both', 'end', 'mid']);
  for (const found of result.conflicts.values()) assert.deepEqual(found, [kitchen.id, hall.id]);
  boards.assign('both', hall.id);
  boards.assign('mid', kitchen.id);
  boards.assign('end', kitchen.id);
  result = boards.survey(drawing);
  assert.deepEqual([ids(kitchen), ids(hall), result.conflicts.size], [['in', 'mid', 'end'], ['own', 'both'], 0]);

  boards.assign('in', hall.id);
  assert.deepEqual(kitchen.cables, ['gone', 'mid', 'end'], 'a cable belongs to one line');
  boards.assign('in', null);
  assert.equal(boards.survey(drawing).owner.get('in').inherited, true);
});

test('lines that a cable meets in boxes, whatever it was given itself', () => {
  const { id } = boards.setBoard({ item: 'board' });
  const kitchen = boards.setLine(id, { cables: ['in'] }), hall = boards.setLine(id, {});
  const drawing = {
    boxes: new Set(['box1', 'box2']),
    cables: [cable('in', 'wire_3_25', 1, 'board', 'box1'), cable('a', 'wire_3_25', 1, 'box1', 'box2'), cable('b', 'wire_3_25', 1, 'box2', 'lamp'), cable('far', 'wire_3_25', 1, 'board', 'socket')],
  };
  const look = () => {
    const { through, isBehindBox } = boards.survey(drawing);
    return Object.fromEntries(['in', 'a', 'b', 'far'].map(id => [id, [through(id), isBehindBox(id)]]));
  };
  assert.deepEqual(look(), { in: [[], false], a: [[kitchen.id], true], b: [[kitchen.id], true], far: [[], false] });
  boards.assign('b', kitchen.id);
  assert.deepEqual(look(), { in: [[kitchen.id], false], a: [[kitchen.id], true], b: [[kitchen.id], true], far: [[], false] }, 'the cable from the board does not come through a box');
  boards.assign('b', hall.id);
  assert.deepEqual(look(), { in: [[hall.id], false], a: [[kitchen.id, hall.id], false], b: [[kitchen.id], false], far: [[], false] });
});

test('a change-over switch never keeps the same supply twice', () => {
  const { id } = boards.setBoard({});
  const add = (kind, from, fields) => boards.setDevice(id, { kind, from, ...fields }).id;
  const inlet = add('breaker', null), relay = add('voltage_relay', inlet), change = add('changeover', relay, { reserve: inlet });
  boards.remove(relay);
  const { from, reserve } = boards.get(id).devices.find(device => device.id === change);
  assert.deepEqual([from, reserve ?? null], [inlet, null]);
  boards.setDevice(id, { id: change, name: 'QS9' });
});

test('a table for the estimate', () => {
  const main = boards.setBoard({ name: 'ГРЩ' });
  const board = boards.setBoard({ name: 'ЩО-1', fed_by: boards.setLine(main.id, { name: 'Квартира' }).id });
  const inlet = boards.setDevice(board.id, { kind: 'switch', poles: '2', current: 63 });
  const breaker = boards.setDevice(board.id, { kind: 'breaker', from: inlet.id, poles: '1', current: 16, curve: 'C', name: 'QF1', note: 'верхний ряд' });
  boards.setLine(board.id, { name: 'Кухня', device: breaker.id, cables: ['a', 'b'] });
  boards.setLine(board.id, { name: 'Резерв' });
  const survey = boards.survey({ boxes: new Set(), cables: [cable('a', 'wire_3_25', 10.004, 'x', 'y'), cable('b', 'wire_3_15', 2, 'x', 'y')] });
  assert.deepEqual(boards.csvRows(board, survey, metres => metres * 1.1), [
    ['Аппараты', 1, 'QS1 Выключатель нагрузки', '63 А · 2P', 'ГРЩ Л1 Квартира', '2', '', '', '', ''],
    ['Аппараты', 2, 'Автомат «QF1»', 'C16 · 1P', 'QS1 Выключатель нагрузки 63 А · 2P', '1', '', '', '', 'верхний ряд'],
    ['Линии', 1, 'Кухня', '', 'Автомат «QF1» C16 · 1P', '', 'wire_3_25', '10,00', '11,00', ''],
    ['Линии', 1, 'Кухня', '', 'Автомат «QF1» C16 · 1P', '', 'wire_3_15', '2,00', '2,20', ''],
    ['Линии', 2, 'Резерв', '', '', '', '', '', '', 'Нет кабеля на плане'],
  ]);
  for (const row of boards.csvRows(board, survey)) assert.equal(row.length, boards.CSV_HEADER.length);
});

test('a plan keeps the boards, and a damaged one opens with the broken links cut', () => {
  assert.deepEqual(saved(), {}, 'a plan without boards stays as it was');
  const { id } = boards.setBoard({ places: 24 });
  const device = boards.setDevice(id, { kind: 'rcbo', current: 16 });
  boards.setLine(id, { device: device.id, cables: ['a'] });
  const plan = saved();
  boards.setBoard({ id, name: 'другое' });
  assert.equal(plan.boards[id].name, 'ЩО-1', 'the saved copy is independent');
  boards.load(plan);
  assert.deepEqual(saved(), plan);

  boards.load({ boards: {
    a: { id: 'a', devices: [{ id: '1', kind: 'breaker', from: '2' }, { id: '2', kind: 'laser', from: '1', power: 5 }, { id: '3', kind: 'spd', from: 'none' }, null, 'x'],
      lines: [{ id: 'l1', device: 'none', cables: 'x' }, { id: 'l2', number: '2', device: '2', cables: ['c'] }], fed_by: 'l1' },
    b: { id: 'b', name: 5, fed_by: 'none', item: 'gone' }, c: null, d: 'text',
  } });
  const [a, b] = boards.all();
  assert.deepEqual(boards.tree(a).map(({ device, depth }) => [device.id, depth]), [['1', 0], ['2', 1], ['3', 0]]);
  assert.equal(a.devices[1].power, 5, 'fields of a newer version are kept');
  assert.equal(boards.title(a.devices[1]), 'Другой аппарат');
  assert.deepEqual(a.lines.map(({ number, device, cables }) => [number, device, cables]), [[3, null, []], [2, '2', ['c']]]);
  assert.deepEqual([a.fed_by, b.fed_by, b.name, b.item, b.lines], [null, null, '5', 'gone', []]);
  const once = saved();
  boards.load(once);
  assert.deepEqual(saved(), once);
  for (const bad of [undefined, {}, { boards: [] }, { boards: 'x' }, { boards: null }]) {
    boards.load(bad);
    assert.deepEqual(boards.all(), []);
  }
});

// ---- a second supply ----

test('a change-over switch has two supplies, and every way to a line is known', () => {
  const { id } = boards.setBoard({ name: 'ЩК' }), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id;
  const inlet = add('breaker'), into = add('breaker', inlet), inverter = add('inverter', into), generator = add('generator'), guard = add('breaker', generator);
  const first = add('changeover', inlet, { reserve: guard }), second = add('changeover', first, { reserve: inverter });
  const board = boards.get(id), ways = of => boards.routes(board, of).map(route => route.map(device => device.id));
  assert.deepEqual(ways(second), [[second, first, inlet], [second, first, guard, generator], [second, inverter, into, inlet], [second, inverter]]);
  assert.deepEqual(boards.upstream(board, second).map(device => device.id), [second, first, inlet]);
  assert.deepEqual(boards.sourcesOf(board, second).map(device => device.id), [generator, inverter]);
  assert.deepEqual([boards.sourcesOf(board, inlet), boards.below(board, generator)], [[], new Set([guard, first, second])]);

  // The board behind such a line is backed as well.
  const feeder = boards.setLine(id, { device: second }).id, other = boards.setBoard({ name: 'ЩД', fed_by: feeder });
  const last = boards.setDevice(other.id, { kind: 'breaker' }).id;
  assert.deepEqual(boards.sourcesOf(other, last).map(device => device.id), [generator, inverter]);
});

test('links of a second supply that make no sense are refused', () => {
  const { id } = boards.setBoard({}), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id;
  const inlet = add('breaker'), spd = add('spd', inlet), change = add('changeover', inlet), rcd = add('rcd', change);
  const set = values => () => boards.setDevice(id, values);
  assert.throws(set({ id: change, reserve: rcd }), /from itself or from what it feeds/);
  assert.throws(set({ id: change, reserve: change }), /from itself/);
  assert.throws(set({ id: change, reserve: inlet }), /same device/);
  assert.throws(set({ id: change, reserve: spd }), /surge protection/);
  assert.throws(set({ id: change, reserve: 'none' }), /No device "none"/);
  assert.throws(set({ id: rcd, reserve: spd }), /Only a change-over switch/);
  assert.throws(set({ kind: 'generator', from: inlet }), /supply of its own/);
  assert.throws(set({ kind: 'generator', width: 2 }), /does not apply/);
  const inverter = add('inverter', rcd);
  assert.throws(set({ id: change, reserve: inverter }), /from itself or from what it feeds/);
});

test('a second supply survives saving, changes of kind and removals', () => {
  const { id } = boards.setBoard({ places: 12 }), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id;
  const inlet = add('breaker', null, { poles: '2' }), generator = add('generator', null, { current: 20 }), guard = add('breaker', generator, { poles: '2' });
  const change = add('changeover', inlet, { reserve: guard, width: 4, transfer: 'manual' });
  assert.deepEqual(boards.modules(boards.get(id)), { used: 8, unknown: 0, free: 4, missing: 0, unplaced: 0 }, 'a generator takes no modules');
  const document = {}, reserve = () => boards.findDevice(change).device.reserve;
  boards.save(document);
  boards.load(JSON.parse(JSON.stringify(document)));
  assert.equal(reserve(), guard);
  boards.remove(guard);
  assert.equal(reserve(), generator);
  boards.remove(generator);
  assert.equal(reserve(), undefined);

  // A file in which the switch feeds itself is opened without the wrong link.
  const broken = JSON.parse(JSON.stringify(document)).boards[id];
  broken.devices.find(device => device.id === guard).from = change;
  boards.load({ boards: { [id]: broken } });
  assert.deepEqual([reserve(), boards.findDevice(guard).device.from], [undefined, change]);
  boards.load(document);
  boards.setDevice(id, { id: change, kind: 'switch' });
  assert.equal(reserve(), undefined);
});
