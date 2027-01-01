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
      matrix: [[null, {}], [{}, null]], getConnectedVertexes: () => ['n' + place],
    }));
    Object.assign(globalThis, {
      global_tools: {}, cableGeometry: { updateAll() {} }, CABLES_SOCKET: Object.fromEntries(cables.map(cable => [cable.id, cable])),
      ITEMS: { frame: { props: { name: 'socket_group', socket_group: names.map((name, i) => ({ id: 'p' + i, name })) } } },
    });
    try {
      const lines = cables.map(({ id }) => { const line = boards.setLine(board.id, {}).id; boards.assign(id, line); return line; });
      const survey = boards.survey();
      return lines.map(id => survey.lines.get(id).cables[0].sockets.map(({ place }) => place));
    } finally {
      for (const name of ['global_tools', 'cableGeometry', 'CABLES_SOCKET', 'ITEMS']) delete globalThis[name];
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

// ---- the inlet ----

// The tree of a board as text, one device in a line with what stands at its second input, then the order on the rail.
const outline = id => {
  const board = boards.get(id), name = device => [device.kind, boards.ratings(device), device.name].filter(Boolean).join(' '), second = ({ reserve }) => reserve ? ' | ' + name(boards.findDevice(reserve).device) : '';
  return [...boards.tree(board).map(({ device, depth, lines }) => '  '.repeat(depth) + name(device) + second(device) + lines.map(({ number }) => ' → Л' + number).join('')), 'rail: ' + board.devices.map(({ kind }) => kind).join(' ')];
};
const orders = list => list.length ? list.flatMap((one, i) => orders(list.toSpliced(i, 1)).map(rest => [one, ...rest])) : [[]];

test('protection of the whole board takes its place, in whatever order it is chosen', () => {
  // [what stands there before, what comes out]. ДБН В.2.5-23:2025: the arc fault device right behind the main breaker, Д.3.1 а, the selective RCD before the others, 7.24.
  const cases = [
    [() => {}, ['breaker 40 А', '  spd тип 2', '  afdd 2P', '    rcd 2P · 300 мА · S', 'rail: breaker spd afdd rcd']],
    [(add, line) => {
      const group = add('rcd', null, { leakage: 30 });
      line(add('breaker', group, { current: 16 }));
      line(add('breaker', group, { current: 16 }));
      line(add('breaker', null, { current: 10 }));
    }, ['breaker 40 А', '  spd тип 2', '  afdd 2P', '    rcd 2P · 300 мА · S', '      rcd 30 мА', '        breaker 16 А → Л1', '        breaker 16 А → Л2', '      breaker 10 А → Л3',
      'rail: breaker spd afdd rcd rcd breaker breaker breaker']],
    [(add, line) => { // a meter stands before the main breaker, a relay behind it
      const relay = add('voltage_relay', add('meter', add('switch', null, { current: 63 })), { current: 63 });
      line(add('rcbo', relay, { current: 16 }));
      line(add('rcbo', relay, { current: 10 }));
    }, ['switch 63 А', '  meter', '    breaker 40 А', '      spd тип 2', '      afdd 2P', '        voltage_relay 63 А', '          rcd 2P · 300 мА · S', '            rcbo 16 А → Л1', '            rcbo 10 А → Л2',
      'rail: switch meter breaker spd afdd voltage_relay rcd rcbo rcbo']],
    [(add, line) => { // a generator is no part of the way from the grid, and the two behind the switch work on it too
      const change = add('changeover', null, { reserve: add('breaker', add('generator'), { current: 25 }) });
      line(add('breaker', change, { current: 16 }));
    }, ['generator', '  breaker 25 А', 'breaker 40 А', '  spd тип 2', '  changeover | breaker 25 А', '    afdd 2P', '      rcd 2P · 300 мА · S', '        breaker 16 А → Л1', 'rail: generator breaker breaker spd changeover afdd rcd breaker']],
    [(add, line) => { // an inverter that takes its electricity from the grid stays behind all that stands before it
      const meter = add('meter'), change = add('changeover', meter, { reserve: add('breaker', add('inverter', meter), { current: 25 }) });
      for (const current of [16, 10]) line(add('breaker', change, { current }));
    }, ['meter', '  breaker 40 А', '    spd тип 2', '    inverter', '      breaker 25 А', '    changeover | breaker 25 А', '      afdd 2P', '        rcd 2P · 300 мА · S', '          breaker 16 А → Л1', '          breaker 10 А → Л2',
      'rail: meter breaker spd inverter breaker changeover afdd rcd breaker breaker']],
    [(add, line) => { // the same when nothing stands before its breaker
      const inverter = add('inverter', add('breaker', null, { current: 25 }));
      line(add('breaker', add('changeover', null, { reserve: inverter }), { current: 16 }));
    }, ['breaker 40 А', '  spd тип 2', '  breaker 25 А', '    inverter', '  changeover | inverter', '    afdd 2P', '      rcd 2P · 300 мА · S', '        breaker 16 А → Л1', 'rail: breaker spd breaker inverter changeover afdd rcd breaker']],
    [(add, line) => { // the bypass of an inverter comes from the same place as the inverter
      const meter = add('meter'), change = add('changeover', add('inverter', meter), { reserve: meter });
      line(add('breaker', change, { current: 16 }));
    }, ['meter', '  breaker 40 А', '    spd тип 2', '    inverter', '      changeover | breaker 40 А', '        afdd 2P', '          rcd 2P · 300 мА · S', '            breaker 16 А → Л1', 'rail: meter breaker spd inverter changeover afdd rcd breaker']],
    [(add, line) => { // a breaker before the inverter and one in its bypass: neither is there for all
      const change = add('changeover', add('inverter', add('breaker', null, { current: 25 })), { reserve: add('breaker', null, { current: 32 }) });
      line(add('breaker', change, { current: 16 }));
    }, ['breaker 40 А', '  spd тип 2', '  breaker 25 А', '    inverter', '      changeover | breaker 32 А', '        afdd 2P', '          rcd 2P · 300 мА · S', '            breaker 16 А → Л1', '  breaker 32 А', 'rail: breaker spd breaker inverter breaker changeover afdd rcd breaker']],
    [(add, line) => { // the bypass has the first input, and all goes through one more breaker behind the switch: that one is not the main one either
      const change = add('changeover', add('breaker', null, { current: 32 }), { reserve: add('inverter', add('breaker', null, { current: 25 })) }), common = add('breaker', change, { current: 20 });
      for (const current of [16, 10]) line(add('breaker', common, { current }));
    }, ['breaker 40 А', '  spd тип 2', '  breaker 32 А', '    changeover | inverter', '      breaker 20 А', '        afdd 2P', '          rcd 2P · 300 мА · S', '            breaker 16 А → Л1', '            breaker 10 А → Л2', '  breaker 25 А', '    inverter',
      'rail: breaker spd breaker breaker inverter changeover breaker afdd rcd breaker breaker']],
    [(add, line) => { // the breaker of an inverter that feeds another board is a common one too
      const guard = add('breaker', add('inverter'), { current: 25 });
      line(guard, 'ЩГ');
    }, ['breaker 40 А', '  spd тип 2', '  inverter', '    breaker 25 А', '      afdd 2P', '        rcd 2P · 300 мА · S → Л1', 'rail: breaker spd inverter breaker afdd rcd']],
    [(add, line) => { // an inverter alone at the inlet: the grid comes through it, and the breaker behind it is not the main one, but common: on the battery only that one protects the rest, Д.3.2
      const inverter = add('inverter'), common = add('breaker', inverter, { current: 32 });
      for (const current of [16, 10]) line(add('breaker', common, { current }));
    }, ['breaker 40 А', '  spd тип 2', '  inverter', '    breaker 32 А', '      afdd 2P', '        rcd 2P · 300 мА · S', '          breaker 16 А → Л1', '          breaker 10 А → Л2', 'rail: breaker spd inverter breaker afdd rcd breaker breaker']],
    [(add, line) => { // what hangs on a common device goes on behind the next one, a line to another board too
      const relay = add('voltage_relay', null, { current: 63 });
      line(relay, 'ЩГ');
      line(add('breaker', relay, { current: 16 }));
    }, ['breaker 40 А', '  spd тип 2', '  afdd 2P', '    voltage_relay 63 А', '      rcd 2P · 300 мА · S → Л1', '        breaker 16 А → Л2', 'rail: breaker spd afdd voltage_relay rcd breaker']],
    [(add, line) => line(add('breaker', null, { current: 16 })), ['breaker 40 А', '  spd тип 2', '  afdd 2P', '    rcd 2P · 300 мА · S', '      breaker 16 А → Л1', 'rail: breaker spd afdd rcd breaker']]
  ];
  for (const [start, expected] of cases) for (const order of orders([['breaker', 40], ['spd', '2'], ['rcd', '300'], ['afdd', 'common']])) {
    boards.load({});
    const { id } = boards.setBoard({ phases: '1', inlet: 50 });
    start((kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id, (device, next) => {
      const line = boards.setLine(id, { device });
      if (next) boards.setBoard({ name: next, fed_by: line.id });
    });
    for (const [what, choice] of order) assert.equal(boards.protect(id, what, choice).length, 1);
    assert.deepEqual(outline(id), expected, order.map(([what]) => what).join(', '));
    const board = boards.get(id), found = boards.protectionOf(board);
    assert.deepEqual(Object.entries(found).map(([what, devices]) => [what, devices.map(({ kind }) => kind)]), [['breaker', ['breaker']], ['spd', ['spd']], ['rcd', ['rcd']], ['afdd', ['afdd']]]);
    assert.equal('inlet' in board, false, 'the main breaker is a device now');
    for (const what of Object.keys(found)) assert.throws(() => boards.protect(id, what, { breaker: 40, spd: '1+2', rcd: '100', afdd: 'lines' }[what]), /has it already/);
  }
});

test('what stands there already keeps its meaning', () => {
  // [what stands there with a main breaker of 63 A, what comes out when the rest is chosen].
  const cases = [
    [(add, line, main) => { // a change-over switch has a breaker of its own: the protection still works on the generator too
      const change = add('changeover', add('breaker', main, { current: 25 }), { reserve: add('generator') });
      for (const current of [16, 10]) line(add('breaker', change, { current }));
    }, ['breaker 63 А', '  spd тип 2', '  breaker 25 А', '    changeover | generator', '      afdd 2P', '        rcd 2P · 300 мА · S', '          breaker 16 А → Л1', '          breaker 10 А → Л2', 'generator']],
    [(add, line, main) => { // the way of the generator is not the bypass of anything, so the main breaker does not have to be there
      const change = add('changeover', main, { reserve: add('breaker', add('generator'), { current: 20 }) });
      line(add('breaker', change, { current: 16 }));
    }, ['breaker 63 А', '  spd тип 2', '  changeover | breaker 20 А', '    afdd 2P', '      rcd 2P · 300 мА · S', '        breaker 16 А → Л1', 'generator', '  breaker 20 А']],
    [(add, line, main) => { // the generator has none, but there is a common one behind the switch: the arc fault device needs it before itself
      const relay = add('voltage_relay', add('changeover', main, { reserve: add('generator') }));
      line(add('breaker', add('breaker', relay, { current: 25 }), { current: 16 }));
    }, ['breaker 63 А', '  spd тип 2', '  changeover | generator', '    voltage_relay', '      breaker 25 А', '        afdd 2P', '          rcd 2P · 300 мА · S', '            breaker 16 А → Л1', 'generator']],
    [(add, line, main) => add('breaker', add('changeover', main, { reserve: add('generator') }), { current: 16 }), // a breaker that has nothing behind it yet is a group, not a common one
      ['breaker 63 А', '  spd тип 2', '  changeover | generator', '    afdd 2P', '      rcd 2P · 300 мА · S', '        breaker 16 А', 'generator']],
    [(add, line, main) => line(add('breaker', add('changeover', add('generator'), { reserve: main }), { current: 16 })), // the grid has the second input
      ['breaker 63 А', '  spd тип 2', 'generator', '  changeover | breaker 63 А', '    afdd 2P', '      rcd 2P · 300 мА · S', '        breaker 16 А → Л1']]
  ];
  for (const [start, expected] of cases) for (const order of orders([['spd', '2'], ['rcd', '300'], ['afdd', 'common']])) {
    boards.load({});
    const { id } = boards.setBoard({ phases: '1' }), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id;
    start(add, device => boards.setLine(id, { device }), add('breaker', null, { current: 63 }));
    for (const [what, choice] of order) boards.protect(id, what, choice);
    assert.deepEqual(outline(id).slice(0, -1), expected, order.map(([what]) => what).join(', '));
  }
});

test('surge protection goes before every RCD', () => {
  // [what stands there, what comes out when surge protection is chosen]
  for (const [start, expected] of [
    [add => add('breaker', add('changeover', add('rcd', null, { leakage: 300 }), { reserve: add('generator') }), { current: 40 }),
      ['spd тип 2', 'rcd 300 мА', '  changeover | generator', '    breaker 40 А', '      breaker 16 А → Л1', '      breaker 10 А → Л2', 'generator']],
    [add => add('rcbo', add('meter'), { current: 40, leakage: 300 }), ['meter', '  spd тип 2', '  rcbo 40 А · 300 мА', '    breaker 16 А → Л1', '    breaker 10 А → Л2']],
    [add => add('breaker', null, { current: 40 }), ['breaker 40 А', '  spd тип 2', '  breaker 16 А → Л1', '  breaker 10 А → Л2']]
  ]) {
    boards.load({});
    const { id } = boards.setBoard({}), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id, main = start(add);
    for (const current of [16, 10]) boards.setLine(id, { device: add('breaker', main, { current }) });
    assert.deepEqual(boards.protectionOf(boards.get(id)).breaker.map(({ id }) => id), [main]);
    boards.protect(id, 'spd', '2');
    assert.deepEqual(outline(id).slice(0, -1), expected);
  }
});

test('one change-over switch after another', () => {
  boards.load({});
  const { id } = boards.setBoard({}), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id, board = () => boards.get(id);
  const main = boards.protect(id, 'breaker', 40)[0].id, first = add('changeover', main, { reserve: add('generator') }), second = add('changeover', first, { reserve: add('breaker', null, { current: 25 }) });
  boards.setLine(id, { device: add('breaker', second, { current: 16 }) });
  const common = () => [boards.trunkOf(board()).map(({ id }) => id), boards.protectionOf(board()).breaker.map(({ id }) => id)];
  assert.deepEqual(common(), [[main, first, second], [main]]);
  const { from, reserve } = boards.findDevice(first).device;
  boards.setDevice(id, { id: first, from: reserve, reserve: from }); // the grid at the second input
  assert.deepEqual(common(), [[main, first, second], [main]]);
  // An inverter has its bypass at the first one, so what comes to the second one is another inlet, which the main breaker does not have to cover.
  boards.setDevice(id, { id: first, from: add('inverter', main), reserve: main });
  assert.deepEqual(common()[1], [main]);
});

test('surge protection may have a breaker of its own', () => {
  for (const order of orders([['breaker', 40], ['rcd', '300'], ['afdd', 'common']])) {
    boards.load({});
    const { id } = boards.setBoard({ phases: '1' }), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id;
    add('spd', add('breaker', null, { current: 25 }));
    for (const current of [16, 10]) boards.setLine(id, { device: add('breaker', null, { current }) });
    for (const [what, choice] of order) boards.protect(id, what, choice);
    assert.deepEqual(outline(id), ['breaker 40 А', '  breaker 25 А', '    spd', '  afdd 2P', '    rcd 2P · 300 мА · S', '      breaker 16 А → Л1', '      breaker 10 А → Л2', 'rail: breaker breaker spd afdd rcd breaker breaker'], order.map(([what]) => what).join(', '));
  }
  // Also when it is there before any group: the first group goes behind the last common device and not behind the breaker of the surge protection.
  for (const [start, expected] of [
    [(add, id) => add('spd', add('breaker', boards.protect(id, 'breaker', 40)[0].id, { current: 16 })), ['breaker 40 А', '  breaker 16 А', '    spd', '  afdd', '    rcd 300 мА · S', '      breaker 10 А → Л1', 'rail: breaker breaker spd afdd rcd breaker']],
    // The same with a switch of its own.
    [(add, id) => add('spd', add('switch', boards.protect(id, 'breaker', 40)[0].id, { current: 63 })), ['breaker 40 А', '  switch 63 А', '    spd', '  afdd', '    rcd 300 мА · S', '      breaker 10 А → Л1', 'rail: breaker switch spd afdd rcd breaker']],
    [(add, id) => { // the main breaker stands before the board
      boards.setBoard({ id, inlet: 40 });
      add('spd', add('breaker', null, { current: 16 }));
    }, ['breaker 16 А', '  spd', 'afdd', '  rcd 300 мА · S', '    breaker 10 А → Л1', 'rail: breaker spd afdd rcd breaker']],
    [(add, id) => { // then one that has no line yet is a group as well, not the main one
      boards.setBoard({ id, inlet: 40 });
      add('breaker', null, { current: 16 });
      boards.protect(id, 'spd', '2');
    }, ['spd тип 2', 'afdd', '  rcd 300 мА · S', '    breaker 16 А', '    breaker 10 А → Л1', 'rail: spd afdd rcd breaker breaker']],
    [(add, id) => { // a line to another board is a group too
      boards.setBoard({ id, inlet: 40 });
      const feeder = boards.setLine(id, { device: add('breaker', add('switch', null, { current: 63 }), { current: 25 }) });
      boards.setBoard({ name: 'ЩГ', fed_by: feeder.id });
    }, ['switch 63 А', '  afdd', '    rcd 300 мА · S', '      breaker 25 А → Л1', '      breaker 10 А → Л2', 'rail: switch afdd rcd breaker breaker']],
    [(add, id) => { // surge protection goes behind the main breaker that has a switch before it, and that one stays the main one
      add('breaker', add('switch', null, { current: 63 }), { current: 40 });
      boards.protect(id, 'spd', '2');
    }, ['switch 63 А', '  breaker 40 А', '    spd тип 2', '    afdd', '      rcd 300 мА · S', '        breaker 10 А → Л1', 'rail: switch breaker spd afdd rcd breaker']],
    [(add, id) => { // unless other breakers stand behind it
      boards.setBoard({ id, inlet: 40 });
      add('breaker', add('breaker', null, { current: 32 }), { current: 16 });
      boards.protect(id, 'spd', '2');
    }, ['breaker 32 А', '  spd тип 2', '  afdd', '    rcd 300 мА · S', '      breaker 16 А', '      breaker 10 А → Л1', 'rail: breaker spd afdd rcd breaker breaker']],
    [(add, id) => { // a switch at the inlet is there for all, whatever stands before the board
      boards.setBoard({ id, inlet: 40 });
      add('switch', null, { current: 63 });
      boards.protect(id, 'spd', '2');
    }, ['switch 63 А', '  spd тип 2', '  afdd', '    rcd 300 мА · S', '      breaker 10 А → Л1', 'rail: switch spd afdd rcd breaker']],
    [(add, id) => { // the main breaker stays the main one when the user says later what stands before the board
      add('breaker', null, { current: 32 });
      boards.protect(id, 'spd', '2');
      boards.setBoard({ id, inlet: 40 });
    }, ['breaker 32 А', '  spd тип 2', '  afdd', '    rcd 300 мА · S', '      breaker 10 А → Л1', 'rail: breaker spd afdd rcd breaker']],
    [(add, id) => { // what is fed past the main breaker leaves it to the surge protection: here an inverter and its bypass
      const isolator = add('switch', null, { current: 63 });
      add('breaker', isolator, { current: 32 });
      boards.protect(id, 'spd', '2');
      add('changeover', add('inverter', isolator), { reserve: isolator });
    }, ['switch 63 А', '  breaker 32 А', '    spd тип 2', '  inverter', '    changeover | switch 63 А', '      afdd', '        rcd 300 мА · S', '          breaker 10 А → Л1', 'rail: switch breaker spd inverter changeover afdd rcd breaker']],
    [(add, id) => { // the same with an inverter at the inlet that feeds everything
      add('spd', add('breaker', null, { current: 32 }));
      boards.setLine(id, { device: add('breaker', add('inverter'), { current: 16 }) });
    }, ['breaker 32 А', '  spd', 'inverter', '  afdd', '    rcd 300 мА · S', '      breaker 16 А → Л1', '      breaker 10 А → Л2', 'rail: breaker spd inverter afdd rcd breaker breaker']],
    // Behind a change-over switch the breaker of the surge protection cannot be the main one. A breaker that has stood there before can.
    [add => add('spd', add('breaker', add('changeover', null, { reserve: add('generator') }), { current: 32 })),
      ['generator', 'changeover | generator', '  breaker 32 А', '    spd', '  afdd', '    rcd 300 мА · S', '      breaker 10 А → Л1', 'rail: generator changeover breaker spd afdd rcd breaker']],
    [(add, id) => {
      add('breaker', add('changeover', null, { reserve: add('generator') }), { current: 32 });
      boards.protect(id, 'spd', '2');
    }, ['generator', 'changeover | generator', '  breaker 32 А', '    spd тип 2', '    afdd', '      rcd 300 мА · S', '        breaker 10 А → Л1', 'rail: generator changeover breaker spd afdd rcd breaker']],
    [(add, id) => { // also beside a breaker that feeds nothing yet
      boards.setLine(id, { device: add('breaker', add('inverter'), { current: 16 }) });
      add('breaker', null, { current: 32 });
    }, ['inverter', '  afdd', '    rcd 300 мА · S', '      breaker 16 А → Л1', '      breaker 10 А → Л2', 'breaker 32 А', 'rail: inverter afdd rcd breaker breaker breaker']],
    [add => add('spd', add('breaker', null, { current: 32 })), ['breaker 32 А', '  spd', '  afdd', '    rcd 300 мА · S', '      breaker 10 А → Л1', 'rail: breaker spd afdd rcd breaker']] // the only breaker is the main one
  ]) for (const order of orders([['rcd', '300'], ['afdd', 'common']])) {
    boards.load({});
    const { id } = boards.setBoard({}), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id;
    start(add, id);
    for (const [what, choice] of order) boards.protect(id, what, choice);
    boards.setLine(id, { device: add('breaker', boards.trunkOf(boards.get(id)).at(-1).id, { current: 10 }) });
    assert.deepEqual(outline(id), expected, order.map(([what]) => what).join(', '));
  }
  // A breaker with surge protection behind it is the main one, not that of a group.
  boards.load({});
  const { id } = boards.setBoard({}), main = boards.setDevice(id, { kind: 'breaker', from: null }).id;
  boards.setLine(id, { device: main });
  assert.deepEqual(boards.protectionOf(boards.get(id)).breaker, []);
  for (const between of [false, true]) {
    const own = between && boards.setDevice(id, { kind: 'breaker', from: main }).id, spd = boards.setDevice(id, { kind: 'spd', from: own || main }).id;
    assert.deepEqual(boards.protectionOf(boards.get(id)).breaker.map(({ id }) => id), [main]);
    for (const device of [spd, own]) if (device) boards.remove(device);
  }
  // Behind a switch it is one of its own as soon as a group goes past it, also when what stands before the board has been typed meanwhile.
  boards.load({});
  const aside = boards.setBoard({ phases: '1' }).id, put = (kind, from = null, fields = {}) => boards.setDevice(aside, { kind, from, ...fields }).id, isolator = put('switch', null, { current: 63 });
  put('spd', put('breaker', isolator, { current: 25 }));
  boards.setBoard({ id: aside, inlet: 40 });
  boards.setLine(aside, { device: put('breaker', isolator, { current: 16 }) });
  boards.protect(aside, 'rcd', '300');
  assert.deepEqual(outline(aside), ['switch 63 А', '  breaker 25 А', '    spd', '  rcd 2P · 300 мА · S', '    breaker 16 А → Л1', 'rail: switch breaker spd rcd breaker']);
  // The main breaker with nothing but surge protection behind it is not the main one any more when a group goes past it.
  boards.load({});
  const past = boards.setBoard({ phases: '1' }).id;
  boards.protect(past, 'breaker', 40);
  boards.protect(past, 'spd', '2');
  // More surge protection beside it, or a generator that is not connected yet, is no such group, also with a breaker outside.
  boards.setBoard({ id: past, inlet: 63 });
  for (const kind of ['spd', 'generator']) {
    const { id } = boards.setDevice(past, { kind, from: null });
    assert.deepEqual(boards.protectionOf(boards.get(past)).breaker.map(({ current }) => current), [40], kind);
    boards.remove(id);
  }
  boards.setLine(past, { device: boards.setDevice(past, { kind: 'breaker', from: null, current: 16 }).id });
  assert.deepEqual(boards.protectionOf(boards.get(past)).breaker, []);
  boards.protect(past, 'rcd', '300');
  assert.deepEqual(outline(past), ['breaker 40 А', '  spd тип 2', 'rcd 2P · 300 мА · S', '  breaker 16 А → Л1', 'rail: breaker spd rcd breaker']);
  // A line right on the meter has no breaker at all, and that is told. The main one stays, also with nothing but surge protection behind it.
  boards.load({});
  const bare = boards.setBoard({ phases: '1' }).id, meter = boards.setDevice(bare, { kind: 'meter', from: null }).id;
  boards.protect(bare, 'breaker', 40);
  boards.protect(bare, 'spd', '2');
  assert.deepEqual(boards.protectionOf(boards.get(bare)).breaker.map(({ current }) => current), [40]);
  boards.setLine(bare, { device: meter });
  boards.protect(bare, 'rcd', '300');
  assert.deepEqual(outline(bare), ['meter → Л1', '  breaker 40 А', '    spd тип 2', '    rcd 2P · 300 мА · S', 'rail: meter breaker spd rcd']);
  // The breaker that the user has called the main one keeps that name when there are more of them.
  boards.load({});
  const own = boards.setBoard({}).id, [named] = boards.protect(own, 'breaker', 40), upper = boards.setDevice(own, { kind: 'breaker', from: null, current: 63 }).id;
  boards.setDevice(own, { id: named.id, from: upper });
  boards.setBoard({ id: own, inlet: 63 });
  assert.deepEqual([boards.trunkOf(boards.get(own)).map(({ id }) => id), boards.get(own).main], [[upper, named.id], named.id]);
  const [spd] = boards.protect(own, 'spd', '2');
  assert.equal(boards.get(own).main, named.id);
  boards.remove(spd.id);
  // Behind another board the breaker that once stood before this one does not count any more.
  const feeder = boards.setLine(own, { device: named.id }), next = boards.setBoard({ name: 'ЩГ', inlet: 40 }).id, first = boards.setDevice(next, { kind: 'breaker', from: null }).id, trunk = () => boards.trunkOf(boards.get(next)).map(({ id }) => id);
  boards.setDevice(next, { kind: 'spd', from: first });
  assert.deepEqual(trunk(), []);
  boards.setBoard({ id: next, fed_by: feeder.id });
  assert.deepEqual([trunk(), boards.get(next).inlet], [[first], 40]);
});

test('a breaker behind an inverter is not the main one', () => {
  const { id } = boards.setBoard({}), add = (kind, from, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id;
  const inverter = add('inverter', null), common = add('breaker', inverter, { current: 32 }), fire = add('rcd', common, { leakage: 300, selective: true });
  for (const current of [16, 10]) boards.setLine(id, { device: add('breaker', fire, { current }) });
  assert.deepEqual([boards.trunkOf(boards.get(id)).map(({ id }) => id), boards.protectionOf(boards.get(id)).breaker], [[inverter, common, fire], []]);
  const [main] = boards.protect(id, 'breaker', 40);
  assert.deepEqual([main.from, boards.findDevice(inverter).device.from], [null, main.id]);
});

test('common protection works on a battery too, whatever has no line yet beside the inverter', () => {
  const groups = ['        breaker 16 А → Л1', '        breaker 10 А → Л2'];
  // [the device that both groups hang on, what comes out]
  for (const [start, expected] of [
    [add => { // a spare breaker beside the inverter
      add('breaker', null, { current: 25 });
      return add('inverter');
    }, ['breaker 40 А', '  breaker 25 А', '  inverter', '    afdd 2P', '      rcd 2P · 300 мА · S', ...groups]],
    [add => { // beside the breaker of its charger, and surge protection there too
      add('spd', add('other', null, { current: 63 })); // a fuse of its own
      add('breaker', null, { current: 25 });
      return add('inverter', add('breaker', null, { current: 20 }));
    }, ['breaker 40 А', '  other 63 А', '    spd', '  breaker 25 А', '  breaker 20 А', '    inverter', '      afdd 2P', '        rcd 2P · 300 мА · S', ...groups.map(text => '  ' + text)]],
    [add => { // on its output, past the switch for its bypass
      const meter = add('meter'), inverter = add('inverter', meter);
      add('breaker', inverter, { current: 25 });
      return add('changeover', inverter, { reserve: meter });
    }, ['meter', '  breaker 40 А', '    inverter', '      breaker 25 А', '      changeover | breaker 40 А', '        afdd 2P', '          rcd 2P · 300 мА · S', ...groups.map(text => '    ' + text)]]
  ]) for (const order of orders([['breaker', 40], ['rcd', '300'], ['afdd', 'common']])) {
    boards.load({});
    const { id } = boards.setBoard({ phases: '1' }), last = start((kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id);
    for (const current of [16, 10]) boards.setLine(id, { device: boards.setDevice(id, { kind: 'breaker', from: last, current }).id });
    for (const [what, choice] of order) boards.protect(id, what, choice);
    assert.deepEqual(outline(id).slice(0, -1), expected, order.map(([what]) => what).join(', '));
  }
});

test('a change-over switch for one group changes nothing for the others', () => {
  // [devices behind the meter that have no line yet, lines behind the change-over switch]: the RCD goes before all of them.
  for (const [unused, lines] of [['breaker', 1], ['voltage_relay', 1], ['voltage_relay', 2]]) {
    boards.load({});
    const { id } = boards.setBoard({}), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id;
    const meter = add('meter', boards.protect(id, 'breaker', 40)[0].id), others = [1, 2].map(() => add(unused, meter)), first = add(unused, meter);
    const change = add('changeover', first, { reserve: add('generator') });
    for (let i = 0; i < lines; i++) boards.setLine(id, { device: add('breaker', change, { current: 16 }) });
    const [rcd] = boards.protect(id, 'rcd', '300');
    assert.deepEqual([rcd, ...[first, ...others].map(id => boards.findDevice(id).device)].map(({ from }) => from), [meter, rcd.id, rcd.id, rcd.id], `${unused}, ${lines}`);
  }
});

test('the main breaker goes before the charger of an inverter and before the way past it', () => {
  // [what stands at the inlet, without a feeder there; the devices that the main breaker has to feed]
  const generator = (add, isSwapped) => {
    const charge = add('breaker', null, { current: 16 }), bypass = add('breaker', null, { current: 32 }), selector = add('changeover', add('inverter', charge), { reserve: add('generator') });
    add('group', add('changeover', isSwapped ? selector : bypass, { reserve: isSwapped ? bypass : selector }));
    return [charge, bypass];
  };
  const stove = (add, isSwapped) => { // with a group past the change-over switch
    const meter = add('meter'), charge = add('breaker', meter, { current: 16 }), isolator = add('switch', meter, { current: 63 }), inverter = add('inverter', charge);
    add('group', isolator);
    add('group', add('changeover', isSwapped ? inverter : isolator, { reserve: isSwapped ? isolator : inverter }));
    return [charge, isolator];
  };
  for (const start of [generator, stove]) for (const isSwapped of [false, true]) {
    boards.load({});
    const { id } = boards.setBoard({}), add = (kind, from = null, fields = {}) => kind === 'group' ? boards.setLine(id, { device: add('breaker', from, { current: 10 }) }) : boards.setDevice(id, { kind, from, ...fields }).id;
    const fed = start(add, isSwapped), [main] = boards.protect(id, 'breaker', 40);
    assert.deepEqual(fed.map(id => boards.findDevice(id).device.from), [main.id, main.id], `${start.name}, ${isSwapped}`);
    assert.deepEqual(boards.protectionOf(boards.get(id)).breaker, [main]);
  }
});

test('common protection covers the charger of an inverter when a group hangs on the way past it', () => {
  // The way past the inverter has an isolator or a breaker. A generator or a second inlet may come in before all of it.
  for (const past of ['switch', 'breaker']) for (const other of [null, 'generator', 'breaker']) for (const isSwapped of [false, true]) for (const order of orders([['spd', '2'], ['rcd', '300'], ['afdd', 'common']])) {
    boards.load({});
    const { id } = boards.setBoard({ phases: '1' }), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id;
    const main = boards.protect(id, 'breaker', 40)[0].id, start = other ? add('changeover', main, { reserve: add(other, null) }) : main;
    const charger = add('breaker', start, { current: 25 }), inverter = add('inverter', charger), way = add(past, start, { current: 63 });
    const change = add('changeover', isSwapped ? way : inverter, { reserve: isSwapped ? inverter : way });
    for (const current of [16, 10]) boards.setLine(id, { device: add('breaker', change, { current }) });
    boards.setLine(id, { device: add('breaker', way, { current: 32 }) });
    for (const [what, choice] of order) boards.protect(id, what, choice);
    const { spd: [spd], afdd: [afdd], rcd: [rcd] } = boards.protectionOf(boards.get(id)), say = [past, other, isSwapped, ...order.map(([what]) => what)].join(', ');
    assert.deepEqual([spd.from, afdd.from, rcd.from], [main, start, afdd.id], say);
    assert.deepEqual([charger, way].map(id => boards.findDevice(id).device.from), [rcd.id, rcd.id], say);
    assert.equal(boards.trunkOf(boards.get(id)).at(-1).id, rcd.id, `${say}: the next group goes behind the RCD`);
  }
});

test('one RCD for three phases goes before the devices of each phase', () => {
  // [voltage relays that are there when the RCD is chosen, the inlet, its poles, the poles that the RCD gets]
  for (const [count, phases, poles, expected] of [[3, '3', '4', '4'], [1, '3', '4', '4'], [1, null, '4', '4'], [1, '3', undefined, '4'], [1, '1', '2', '2'], [3, null, undefined, undefined]]) {
    boards.load({});
    const { id } = boards.setBoard({ phases }), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id;
    const meter = add('meter', add('breaker', null, { current: 40, poles }), { poles }), relay = phase => add('voltage_relay', meter, { poles: '1', current: 40, phase: phases === '1' ? undefined : phase });
    const relays = ['L1', 'L2', 'L3'].slice(0, count).map(relay);
    boards.setLine(id, { device: add('breaker', relays[0], { current: 16 }) }); // only the first phase has a group yet
    const [rcd] = boards.protect(id, 'rcd', '300'), text = JSON.stringify([count, phases, poles]);
    assert.equal(rcd.poles, expected, text);
    assert.deepEqual([rcd.from, relays.map(id => boards.findDevice(id).device.from)], phases === '1' ? [relays[0], [meter]] : [meter, relays.map(() => rcd.id)], text);
  }
  // A breaker for the whole board behind a device of one phase: all that it feeds has one phase.
  {
    boards.load({});
    const { id } = boards.setBoard({ phases: '3' }), relay = boards.setDevice(id, { kind: 'voltage_relay', from: null, phase: 'L1' }).id, main = boards.setDevice(id, { kind: 'breaker', from: relay, current: 40 }).id;
    boards.setLine(id, { device: boards.setDevice(id, { kind: 'breaker', from: main, current: 16 }).id });
    const [{ from, poles }] = boards.protect(id, 'rcd', '300');
    assert.deepEqual([from, poles], [main, '2']);
  }
  // Behind a change-over switch of two poles the whole board has one phase. There may be a common breaker of two poles behind it.
  for (const between of [[], ['breaker']]) for (const order of orders([['rcd', '300'], ['afdd', 'common']])) {
    boards.load({});
    const { id } = boards.setBoard({ phases: '3' }), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id;
    const change = add('changeover', add('breaker', null, { current: 40, poles: '4' }), { poles: '2', reserve: add('generator') }), last = between.reduce((from, kind) => add(kind, from, { current: 32, poles: '2' }), change);
    boards.setLine(id, { device: add('breaker', last, { current: 16 }) });
    assert.deepEqual(order.map(([what, choice]) => boards.protect(id, what, choice)[0]).map(({ poles }) => poles), ['2', '2']);
    assert.deepEqual(boards.trunkOf(boards.get(id)).map(({ kind }) => kind), ['breaker', 'changeover', ...between, 'afdd', 'rcd'], order.map(([what]) => what).join(', '));
  }
});

test('surge protection of the whole board does not get behind a new device for all', () => {
  const make = fields => {
    boards.load({});
    const { id } = boards.setBoard(fields), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id;
    return { id, add, group: (from, fields = {}) => { const device = add('breaker', from, { current: 16, ...fields }); boards.setLine(id, { device }); return device; } };
  };
  // The load switch turns off everything but the fridge, so its group goes past the switch and past the surge protection behind it.
  for (const hasFuse of [false, true]) for (const hasLine of [false, true]) for (const order of orders([['rcd', '300'], ['afdd', 'common']])) {
    const { id, add, group } = make({ phases: '1', inlet: 40 }), isolator = add('switch', null, { current: 63 });
    add('spd', hasFuse ? add('breaker', isolator, { current: 32 }) : isolator);
    group(isolator);
    if (hasLine) group(null, { current: 10 });
    else add('breaker', null, { current: 10 });
    for (const [what, choice] of order) boards.protect(id, what, choice);
    assert.deepEqual(outline(id).slice(0, -1), [...hasFuse ? ['breaker 32 А', '  spd'] : ['spd'], 'afdd 2P', '  rcd 2P · 300 мА · S', '    switch 63 А', '      breaker 16 А → Л1', `    breaker 10 А${hasLine ? ' → Л2' : ''}`], JSON.stringify([hasFuse, hasLine, order]));
  }
  // The same when it hangs on the voltage relay of one phase.
  {
    const { id, add, group } = make({ phases: '3', inlet: 25 }), relays = ['L1', 'L2', 'L3'].map(phase => add('voltage_relay', null, { phase })), spd = add('spd', relays[0]);
    relays.forEach(relay => group(relay));
    const [rcd] = boards.protect(id, 'rcd', '300');
    assert.deepEqual([spd, ...relays].map(id => boards.findDevice(id).device.from), [null, rcd.id, rcd.id, rcd.id]);
  }
  // Or behind a change-over switch for a generator that does not feed the stove.
  {
    const { id, add, group } = make({ phases: '1' }), main = boards.protect(id, 'breaker', 40)[0].id, change = add('changeover', main, { reserve: add('generator') }), spd = add('spd', change);
    [change, change, main].forEach(from => group(from));
    const [rcd] = boards.protect(id, 'rcd', '300');
    assert.deepEqual([rcd.from, ...[spd, change].map(id => boards.findDevice(id).device.from)], [main, main, rcd.id]);
  }
  // The switch or the main breaker of the user may have no group yet when the common protection comes.
  for (const order of orders([['rcd', '300'], ['afdd', 'common']])) {
    const { id, add, group } = make({ phases: '1', inlet: 40 }), isolator = add('switch', null, { current: 63 }), [spd] = boards.protect(id, 'spd', '2'), relay = add('voltage_relay', isolator);
    add('breaker', null, { current: 10 });
    boards.protect(id, ...order[0]);
    [1, 2].forEach(() => group(relay));
    boards.protect(id, ...order[1]);
    assert.deepEqual(outline(id).slice(0, 4), ['spd тип 2', 'afdd 2P', '  rcd 2P · 300 мА · S', '    switch 63 А'], order.map(([what]) => what).join(', '));
    assert.equal(spd.from, null);
  }
  // The breaker that it hangs on may be the main one with a line right on it, one with groups of its own, or feed nothing but a relay yet. When the group
  // there is another one, all of them get the RCD.
  for (const kind of ['the main breaker', 'a breaker with groups', 'a breaker with a relay']) {
    const isMain = kind === 'the main breaker', { id, add, group } = make({ phases: '1', inlet: isMain ? null : 63 }), first = isMain ? boards.protect(id, 'breaker', 40)[0].id : add('breaker', null, { current: 40 }), spd = add('spd', first);
    if (isMain) boards.setLine(id, { device: first });
    else if (kind === 'a breaker with groups') [1, 2].forEach(() => group(first));
    else add('voltage_relay', first);
    boards.setBoard({ id, inlet: 63 });
    assert.equal(boards.get(id).main, isMain ? first : undefined);
    group(null);
    const [rcd] = boards.protect(id, 'rcd', '300');
    assert.deepEqual([rcd.from, boards.findDevice(first).device.from, boards.findDevice(spd).device.from], [null, rcd.id, null], kind);
  }
  // Or it hangs on the main breaker of the user, when a group goes past that one and another breaker stands before the board. The next main breaker comes before all of them.
  {
    const { id, group } = make({ phases: '1' }), [first] = boards.protect(id, 'breaker', 40), [spd] = boards.protect(id, 'spd', '2');
    boards.setBoard({ id, inlet: 63 });
    [first.id, null].forEach(from => group(from));
    const [rcd] = boards.protect(id, 'rcd', '300');
    assert.deepEqual([spd, rcd, first].map(({ from }) => from), [null, null, rcd.id]);
    const [main] = boards.protect(id, 'breaker', 50);
    assert.deepEqual([spd, rcd, first].map(({ from }) => from), [main.id, main.id, rcd.id]);
  }
  // That of a single group, of an inverter, and one that the user has put behind an RCD stay where they are.
  const { id, add, group } = make({ phases: '1', inlet: 40 }), own = group(null), output = add('breaker', add('inverter', add('breaker')), { current: 25 }), first = add('rcd', null, { leakage: 100 });
  const fuse = add('breaker', own, { current: 32 }), kept = [own, fuse, output, first].map(from => add('spd', from));
  [output, output, first, first].forEach(from => group(from));
  const [rcd] = boards.protect(id, 'rcd', '300');
  assert.deepEqual([fuse, ...kept].map(id => boards.findDevice(id).device.from), [own, own, fuse, output, first]);
  assert.deepEqual([own, first].map(id => boards.findDevice(id).device.from), [rcd.id, rcd.id]);
});

test('the main breaker of the user stays the main one, whatever comes beside it', () => {
  // [what comes beside it from "place" → the device for a line, does it do nothing until then with a breaker before the board too?]
  const besides = [
    [(add, place) => add('breaker', place, { current: 16 }), true], [(add, place) => add('rcbo', place), true], [(add, place) => add('rcd', place), true], [(add, place) => add('switch', place), true],
    [(add, place) => add('breaker', add('rcd', place)), false], [(add, place) => add('changeover', place, { reserve: add('generator') }), false]
  ];
  for (const [put, isAlways] of besides) for (const start of [null, 'meter', 'switch']) for (const inlet of [null, 63]) for (const groups of [0, 2]) for (const order of orders([['spd', '2'], ['rcd', '300'], ['afdd', 'common']])) {
    boards.load({});
    const { id } = boards.setBoard({ phases: '1' }), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id, before = start && add(start), main = boards.protect(id, 'breaker', 40)[0].id;
    boards.setBoard({ id, inlet });
    for (let i = 0; i < groups; i++) boards.setLine(id, { device: add('breaker', main, { current: 16 }) });
    // Right at the inlet, or behind the meter or the switch that stands before the main breaker.
    const beside = put(add, groups ? before : null), found = () => Object.values(boards.protectionOf(boards.get(id))).map(([device]) => device?.id), trunk = () => boards.trunkOf(boards.get(id)).map(({ id }) => id), lead = before ? [before] : [];
    const say = JSON.stringify([beside && boards.findDevice(beside).device.kind, start, inlet, groups, order]);
    if (!groups && !isAlways) continue; // see the breaker of the surge protection above
    assert.deepEqual([trunk(), found()], [[...lead, main], [main, undefined, undefined, undefined]], say);
    const added = Object.fromEntries(order.map(([what, choice]) => [what, boards.protect(id, what, choice)[0]]));
    assert.deepEqual([added.spd, added.afdd, added.rcd].map(({ from }) => from), [main, main, added.afdd.id], say);
    boards.setLine(id, { device: beside });
    const common = [...lead, main, added.afdd.id, added.rcd.id], all = [main, added.spd.id, added.rcd.id, added.afdd.id], { past } = boards.besideMain(boards.get(id));
    // Nothing else protects the board, so that breaker is still the main one, and what goes past it is told. With another breaker before the board nothing is there for all any more.
    if (!inlet) assert.deepEqual([trunk(), found(), past.map(({ id }) => id)], [common, all, [boards.upstream(boards.get(id), beside).findLast(device => device.id !== before).id]], say);
    else assert.deepEqual([trunk(), found(), past], [groups && before ? lead : [], [undefined, added.spd.id, undefined, undefined], []], say);
  }
});

test('what has no line yet beside the meter changes nothing', () => {
  for (const isBehind of [false, true]) for (const hasLine of [false, true]) for (const order of orders([['spd', '2'], ['rcd', '300'], ['afdd', 'common']])) {
    boards.load({});
    const { id } = boards.setBoard({ phases: '1', inlet: isBehind ? null : 40 }), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id;
    const main = isBehind ? boards.protect(id, 'breaker', 40)[0].id : null, meter = add('meter', main), beside = add('breaker', add('rcd', main, { leakage: 30 }), { current: 16 }), sub = add('meter', add('breaker', meter, { current: 25 }));
    for (const from of [meter, sub]) boards.setLine(id, { device: add('breaker', from, { current: 16 }) });
    if (hasLine) boards.setLine(id, { device: beside });
    const added = Object.fromEntries(order.map(([what, choice]) => [what, boards.protect(id, what, choice)[0]])), say = JSON.stringify([isBehind, hasLine, order]);
    assert.deepEqual([added.spd, added.afdd, added.rcd].map(({ from }) => from), hasLine ? [main, main, added.afdd.id] : [meter, meter, added.afdd.id], say);
    assert.equal(boards.findDevice(meter).device.from, hasLine ? added.rcd.id : main, say);
  }
});

test('the meter and the main breaker that are there for the whole board', () => {
  const start = fields => { boards.load({}); const { id } = boards.setBoard({ phases: '1', ...fields }); return { id, add: (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id }; };
  const found = (id, what) => boards.protectionOf(boards.get(id))[what][0]?.id, from = id => boards.findDevice(id).device.from, spare = { current: 16 };
  // A breaker that nobody has named, with the meter behind it, is the main one, also beside a spare one. The next choice names it.
  {
    const { id, add } = start(), main = add('breaker', null, { current: 40 }), meter = add('meter', main);
    boards.setLine(id, { device: add('breaker', meter, spare) });
    const beside = add('breaker', null, spare), [rcd] = boards.protect(id, 'rcd', '300');
    assert.deepEqual([found(id, 'breaker'), rcd.from, boards.get(id).main, from(beside)], [main, meter, main, null]);
  }
  // A meter that nothing hangs on yet is that of the board too. One before the main breaker stays so when a group goes past that breaker.
  for (const isBare of [true, false]) {
    const { id, add } = start(), meter = add('meter');
    if (!isBare) {
      for (const from of [boards.protect(id, 'breaker', 40)[0].id, meter]) boards.setLine(id, { device: add('breaker', from, spare) });
      boards.setBoard({ id, inlet: 63 });
    }
    const beside = add('breaker', null, spare);
    assert.deepEqual([boards.trunkOf(boards.get(id)).map(({ id }) => id), boards.protect(id, 'rcd', '300')[0].from, from(beside)], [[meter], meter, null], isBare ? 'bare' : 'a group past the main breaker');
  }
  // Behind the main breaker the meter counts too, whether there is another breaker outside or not.
  for (const inlet of [null, 63]) {
    const { id, add } = start(), main = boards.protect(id, 'breaker', 40)[0].id, meter = add('meter', main);
    boards.setBoard({ id, inlet });
    boards.setLine(id, { device: add('breaker', meter, spare) });
    const beside = add('breaker', main, spare);
    assert.deepEqual([boards.protect(id, 'rcd', '300')[0].from, from(beside)], [meter, main], inlet);
  }
  // With a group past it the meter tells nothing about the rest. One that goes past the only main breaker is told by the check and does not count here.
  for (const isOnly of [false, true]) {
    const { id, add } = start(), first = isOnly ? boards.protect(id, 'breaker', 40)[0].id : add('switch'), meter = add('meter', first);
    for (const from of [meter, isOnly ? null : first]) boards.setLine(id, { device: add('breaker', from, spare) });
    const beside = add('breaker', isOnly ? first : null, spare), [rcd] = boards.protect(id, 'rcd', '300');
    assert.deepEqual([rcd.from, from(first), from(beside)], isOnly ? [meter, null, first] : [null, rcd.id, rcd.id], isOnly ? 'past the main breaker' : 'past the meter');
  }
  // What another supply feeds is not set aside, so its line still counts where each line has to have something.
  for (const other of ['generator', 'second']) {
    const { id, add } = start(), main = boards.protect(id, 'breaker', 40)[0].id, second = add(other === 'second' ? 'breaker' : 'generator', null, other === 'second' ? { current: 25 } : {});
    boards.setBoard({ id, inlet: 63 });
    const lines = [other === 'second' ? add('changeover', main, { reserve: second }) : main, second].map(from => boards.setLine(id, { device: add('breaker', from, spare) }).id);
    assert.equal(found(id, 'afdd'), undefined);
    boards.protect(id, 'afdd', 'lines');
    const { afdd } = boards.protectionOf(boards.get(id));
    assert.deepEqual([afdd.length, lines.every(line => afdd.some(({ id: device }) => boards.upstream(boards.get(id), boards.get(id).lines.find(({ id }) => id === line).device).some(({ id }) => id === device)))], [2, true], other);
  }
  // Nor is an inverter that feeds all the lines there are beside a meter with nothing behind it.
  {
    const { id, add } = start(), inverter = add('inverter'), meter = add('meter');
    boards.setLine(id, { device: add('breaker', inverter, spare) });
    assert.deepEqual([boards.protect(id, 'rcd', '300')[0].from, from(meter)], [inverter, null]);
  }
  // Of two meters side by side it is the one in use: that with lines, or else that with devices. When nobody can tell, neither is.
  for (const [firstHas, secondHas, isFirst] of [['line', '', true], ['line', 'device', true], ['device', '', true], ['line', 'line', false], ['device', 'device', false], ['', '', false]]) {
    const { id, add } = start(), meters = [firstHas, secondHas].map(has => {
      const meter = add('meter'), device = has && add('breaker', meter, spare);
      if (has === 'line') boards.setLine(id, { device });
      return meter;
    });
    const [rcd] = boards.protect(id, 'rcd', '300');
    assert.deepEqual([boards.upstream(boards.get(id), rcd.id).some(device => device.id === meters[0]), ...meters.map(from)], isFirst ? [true, null, null] : [false, rcd.id, rcd.id], `${firstHas || 'nothing'}, ${secondHas || 'nothing'}`);
  }
  // Nor is that of one phase of three: those of the others come beside it.
  {
    const { id, add } = start({ phases: '3' }), first = add('meter', null, { poles: '2' });
    boards.setLine(id, { device: add('breaker', first, spare) });
    add('breaker', null, { ...spare, phase: 'L2' });
    assert.deepEqual([boards.trunkOf(boards.get(id)), boards.protect(id, 'spd', '2')[0].from], [[], null]);
  }
  // Behind the relay of one phase it is the same, also while nobody has said how many come in.
  for (const phases of ['3', null]) {
    const { id, add } = start({ phases }), [first] = ['L1', 'L2'].map(phase => add('voltage_relay', null, { phase }));
    boards.setLine(id, { device: add('breaker', add('meter', first), spare) });
    assert.deepEqual([boards.trunkOf(boards.get(id)), boards.protect(id, 'spd', '2')[0].from], [[], null], phases);
  }
  // A new main breaker covers all, also what has no line yet.
  {
    const { id, add } = start(), meter = add('meter'), beside = add('breaker', null, spare);
    boards.setLine(id, { device: add('breaker', meter, spare) });
    const [main] = boards.protect(id, 'breaker', 40);
    assert.deepEqual([main.from, from(meter), from(beside)], [null, main.id, main.id]);
  }
  // With nothing but surge protection behind it the main breaker still stays when a group goes past it: nothing else protects the board.
  for (const fields of [{}, { inlet: 63 }, { fed_by: true }]) {
    boards.load({});
    const feeder = fields.fed_by && boards.setLine(boards.setBoard({ phases: '1' }).id, {}).id, { id } = boards.setBoard({ ...fields, fed_by: feeder || null }), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id;
    const main = boards.protect(id, 'breaker', 40)[0].id;
    boards.setBoard({ id, ...fields.inlet && fields }); // the main breaker has just taken its place
    boards.protect(id, 'spd', '2');
    const group = add('breaker', null, spare);
    boards.setLine(id, { device: group });
    const isOnly = !Object.keys(fields).length, { past } = boards.besideMain(boards.get(id));
    assert.deepEqual([found(id, 'breaker'), past.map(({ id }) => id), boards.protect(id, 'rcd', '300')[0].from], isOnly ? [main, [group], main] : [undefined, [], null], JSON.stringify(fields));
  }
  // A fuse with surge protection beside it is no group, so with a breaker outside the main one does not give way to that, whatever else waits there for its line.
  {
    const { id, add } = start(), meter = add('meter'), main = boards.protect(id, 'breaker', 40)[0].id;
    boards.setBoard({ id, inlet: 63 });
    add('spd', add('breaker', meter, { current: 32 }));
    add('breaker', meter, spare);
    assert.deepEqual([found(id, 'breaker'), boards.protect(id, 'rcd', '300')[0].from], [main, main]);
  }
  // The meter may stand beside the main breaker by mistake. Then it is the breaker, and nothing can be added twice. With another breaker outside it is
  // the meter when all lines are there.
  for (const [inlet, hasLine] of [[null, false], [null, true], [63, false], [63, true]]) {
    const { id, add } = start(), main = boards.protect(id, 'breaker', 40)[0].id;
    boards.setBoard({ id, inlet });
    if (hasLine) add('breaker', main, spare);
    else boards.protect(id, 'spd', '2');
    const meter = add('meter');
    if (hasLine) boards.setLine(id, { device: add('breaker', meter, spare) });
    const [rcd] = boards.protect(id, 'rcd', '300');
    assert.deepEqual([rcd.from, found(id, 'rcd'), from(main), from(meter)], [inlet && hasLine ? meter : main, rcd.id, null, null], `${inlet}, ${hasLine}`);
    assert.throws(() => boards.protect(id, 'rcd', '300'), /has it already/);
  }
  // As a switch the old main breaker is none any more, also in a plan that has been saved so. The next one is named by the next choice.
  for (const isSaved of [false, true]) {
    const { id, add } = start(), old = boards.protect(id, 'breaker', 40)[0].id;
    boards.setDevice(id, { id: old, kind: 'rcbo' });
    assert.equal(boards.get(id).main, old, 'an RCBO is a breaker too');
    boards.setDevice(id, { id: old, kind: 'switch' });
    if (isSaved) { const plan = saved(); plan.boards[id].main = old; boards.load(plan); }
    assert.equal(boards.get(id).main, undefined);
    const main = add('breaker', old, { current: 40 });
    for (let i = 0; i < 2; i++) boards.setLine(id, { device: add('breaker', main, spare) });
    const [rcd] = boards.protect(id, 'rcd', '300');
    add('breaker', old, spare);
    assert.deepEqual([boards.get(id).main, found(id, 'breaker'), found(id, 'rcd')], [main, main, rcd.id]);
  }
  // A line of another supply does not go past it, whether that has a breaker outside or not. One right on what stands before it does, though there is no device to tell it.
  for (const inlet of [null, 63]) for (const other of ['generator', 'second', 'meter']) {
    const { id, add } = start(), meter = add('meter'), main = boards.protect(id, 'breaker', 40)[0].id, second = other === 'second' && add('breaker', null, { current: 25 });
    boards.setBoard({ id, inlet });
    boards.setLine(id, { device: add('breaker', second ? add('changeover', main, { reserve: second }) : main, spare) });
    boards.setLine(id, { device: other === 'meter' ? meter : add('breaker', second || add('generator'), spare) });
    add('rcd', meter);
    const isPast = Boolean(inlet) && other === 'meter';
    assert.deepEqual([boards.besideMain(boards.get(id)).past, found(id, 'breaker')], [[], isPast ? undefined : main], `${inlet}, ${other}`);
  }
  // When the inverter goes, its change-over switch is left right at the inlet. The grid does not come through the breaker of the bypass then.
  {
    const { id, add } = start(), bypass = add('breaker', null, { current: 40 }), inverter = add('inverter'), change = add('changeover', inverter, { reserve: bypass });
    boards.setLine(id, { device: add('breaker', change, spare) });
    boards.protect(id, 'afdd', 'common');
    assert.equal(boards.get(id).main, bypass);
    boards.remove(inverter);
    boards.setLine(id, { device: add('breaker', null, spare) });
    assert.deepEqual([boards.besideMain(boards.get(id)).past, boards.trunkOf(boards.get(id))], [[], []]);
  }
  // Another breaker or an inverter before it protects the rest, or needs a main breaker of its own. So it is not the only one any more.
  for (const kind of ['breaker', 'inverter']) {
    const { id, add } = start(), main = boards.protect(id, 'breaker', 40)[0].id, first = add(kind);
    boards.setDevice(id, { id: main, from: first });
    boards.setLine(id, { device: add('breaker', main, spare) });
    boards.setLine(id, { device: add('breaker', kind === 'breaker' ? first : null, spare) });
    assert.deepEqual([boards.besideMain(boards.get(id)).past, found(id, 'breaker')], [[], kind === 'breaker' ? first : undefined], kind);
  }
});

test('a branch past the main breaker is told by its first device on the way from the grid', () => {
  const { id } = boards.setBoard({ phases: '1' }), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id, line = device => boards.setLine(id, { device }).id;
  const isolator = add('switch'), main = boards.protect(id, 'breaker', 40)[0].id, past = () => boards.besideMain(boards.get(id)).past.map(({ id }) => id);
  line(add('breaker', main));
  // [the device for the line, ...the first ones]
  const branches = [
    () => { const first = add('rcd', isolator); return [add('breaker', first), first]; },
    () => { const first = add('changeover', add('generator'), { reserve: isolator }); return [add('breaker', first), first]; }, // the grid at the second input
    () => { const inverter = add('inverter', isolator), bypass = add('changeover', inverter, { reserve: isolator }); return [add('breaker', bypass), inverter, bypass]; }, // both have to be moved
    () => { const first = add('inverter', isolator); return [add('breaker', first), first]; }, // charged from the grid
    () => { const first = add('breaker', isolator); return [add('breaker', add('changeover', add('inverter', first), { reserve: add('generator') })), first]; },
    // The breaker charges the inverter behind the main one. Alone it is no line, but the line on it goes past the main breaker.
    () => { const first = add('breaker', isolator); line(add('breaker', add('changeover', main, { reserve: add('inverter', first) }))); return [first, first]; }
  ];
  for (const [i, branch] of branches.entries()) {
    const known = new Set(boards.get(id).devices.map(({ id }) => id)), [last, ...first] = branch();
    assert.deepEqual(past(), [], `branch ${i} has no line yet`);
    line(last);
    assert.deepEqual(past(), first, `branch ${i}`);
    for (const { id: device } of [...boards.get(id).devices]) if (!known.has(device)) boards.remove(device);
  }
  // A supply of its own does not go past it, and neither does what has to do with the groups behind it. Surge protection may hang there too.
  for (const source of ['generator', 'inverter']) line(add('breaker', add(source)));
  add('spd', add('breaker', isolator));
  const second = add('breaker', null, { current: 25 });
  line(add('changeover', main, { reserve: second }));
  line(second);
  assert.deepEqual(past(), []);
  // Behind the switch of an inverter the main breaker is fed by the charging breaker too. That one cannot come behind it, so only the branch is told. A line
  // on the inverter or on its charging breaker has to be moved itself, so the device that it hangs on is told.
  for (const { id: device } of [...boards.get(id).devices]) if (device !== main) boards.remove(device);
  const charger = add('breaker'), inverter = add('inverter', charger), change = add('changeover', null, { reserve: inverter });
  boards.setDevice(id, { id: main, from: change });
  line(add('breaker', main));
  assert.deepEqual(past(), []);
  const branch = add('breaker', change), last = add('breaker', branch);
  line(last);
  assert.deepEqual(past(), [branch]);
  // A line right on the switch has no breaker at all. Nothing has to be moved behind the main one for it.
  line(change);
  assert.deepEqual(past(), [branch]);
  line(inverter);
  assert.deepEqual(past(), [inverter, branch]);
  line(charger);
  assert.deepEqual(past(), [charger, inverter, branch]);
});

test('a breaker that the section shows as the main one is named by the next choice there', () => {
  for (const [what, choice] of [['spd', '2'], ['rcd', '300'], ['afdd', 'common'], ['afdd', 'lines']]) {
    boards.load({});
    const { id } = boards.setBoard({ phases: '1' }), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id, main = add('breaker', null, { current: 40 });
    for (let i = 0; i < 2; i++) boards.setLine(id, { device: add('breaker', main) });
    boards.protect(id, what, 'no');
    assert.equal(boards.get(id).main, undefined);
    boards.protect(id, what, choice);
    assert.equal(boards.get(id).main, main, what);
    boards.setLine(id, { device: add('breaker', main) });
    boards.setLine(id, { device: add('breaker') });
    assert.equal(boards.protectionOf(boards.get(id)).breaker[0]?.id, main, what);
    // As another kind of device it is no breaker any more.
    boards.setDevice(id, { id: main, kind: 'switch' });
    assert.deepEqual([boards.protectionOf(boards.get(id)).breaker, boards.besideMain(boards.get(id)).past], [[], []]);
  }
  // The breaker of the only group is not the main one, and protection on its line does not make it one.
  boards.load({});
  const { id } = boards.setBoard({ phases: '1' });
  boards.setLine(id, { device: boards.setDevice(id, { kind: 'breaker', from: null }).id });
  boards.protect(id, 'afdd', 'lines');
  boards.protect(id, 'rcd', '300');
  assert.equal(boards.get(id).main, undefined);
});

test('nothing goes between the main breaker and a meter behind it', () => {
  for (const order of orders([['spd', '2'], ['rcd', '300'], ['afdd', 'common']])) {
    boards.load({});
    const { id } = boards.setBoard({ phases: '1' }), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id;
    const relay = add('voltage_relay', add('meter', add('breaker', null, { current: 40 })), { current: 63 });
    for (const current of [16, 10]) boards.setLine(id, { device: add('breaker', relay, { current }) });
    for (const [what, choice] of order) boards.protect(id, what, choice);
    assert.deepEqual(outline(id).slice(0, -1), ['breaker 40 А', '  meter', '    spd тип 2', '    afdd 2P', '      voltage_relay 63 А', '        rcd 2P · 300 мА · S', '          breaker 16 А → Л1', '          breaker 10 А → Л2']);
  }
});

test('how many poles the new devices have follows from the phases, and is left out while nobody knows them', () => {
  const polesOf = (fields, main) => {
    boards.load({});
    const { id } = boards.setBoard(fields);
    if (main) boards.setDevice(id, { kind: 'breaker', from: null, poles: main });
    return ['rcd', 'afdd', 'spd'].map((what, i) => boards.protect(id, what, ['100', 'common', '1+2'][i])[0].poles);
  };
  assert.deepEqual(polesOf({ phases: '1' }), ['2', '2', undefined]);
  assert.deepEqual(polesOf({ phases: '3' }), ['4', undefined, undefined], 'one device for three phases, or one for each');
  assert.deepEqual(polesOf({}), [undefined, undefined, undefined]);
  assert.deepEqual([polesOf({}, '2'), polesOf({}, '3')], [['2', '2', undefined], ['4', undefined, undefined]], 'the main breaker tells the phases too');
});

test('arc fault protection on the lines', () => {
  const { id } = boards.setBoard({ phases: '1' }), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id;
  assert.throws(() => boards.protect(id, 'afdd', 'lines'), /No line of this board has a device/);
  const rcd = add('rcd', null, { leakage: 30 }), one = add('breaker', rcd, { current: 16 }), two = add('breaker', rcd, { current: 10 }), garage = add('breaker', null, { current: 32 });
  for (const device of [one, one, two, garage, null]) boards.setLine(id, { device });
  boards.setBoard({ name: 'ЩГ', fed_by: boards.get(id).lines[3].id });
  assert.equal(boards.protect(id, 'afdd', 'lines').length, 2, 'two lines of one breaker share a device, a board has its own');
  const expected = ['rcd 30 мА', '  breaker 16 А', '    afdd 2P → Л1 → Л2', '  breaker 10 А', '    afdd 2P → Л3', 'breaker 32 А → Л4', 'rail: rcd breaker afdd breaker afdd breaker'];
  assert.deepEqual(outline(id), expected);
  assert.equal(boards.protectionOf(boards.get(id)).afdd.length, 2);
  // A new line without it leaves the question open, and only that line gets a device.
  boards.setLine(id, { device: add('breaker', rcd, { current: 6 }) });
  assert.deepEqual(boards.protectionOf(boards.get(id)).afdd, []);
  assert.equal(boards.protect(id, 'afdd', 'lines').length, 1);
  assert.deepEqual(outline(id).slice(0, -1), [...expected.slice(0, 5), '  breaker 6 А', '    afdd 2P → Л6', expected[5]]);
});

test('a breaker that lines can be fed past is not the main one', () => {
  const { id } = boards.setBoard({}), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id;
  const meter = add('meter'), breaker = add('breaker', meter, { current: 40 }), change = add('changeover', breaker, { reserve: meter });
  for (const current of [16, 10]) boards.setLine(id, { device: add('breaker', change, { current }) });
  assert.deepEqual(boards.protectionOf(boards.get(id)).breaker, []);
  boards.setDevice(id, { id: change, reserve: null });
  assert.deepEqual(boards.protectionOf(boards.get(id)).breaker.map(({ id }) => id), [breaker]);
});

test('what stands beside the main breaker is not behind it', () => {
  const { id } = boards.setBoard({}), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id;
  const found = () => Object.fromEntries(Object.entries(boards.protectionOf(boards.get(id))).map(([what, devices]) => [what, devices.map(({ id }) => id)]));
  const main = add('breaker', null, { current: 40 }), rcd = add('rcd', main, { leakage: 300 }), spd = add('spd', main);
  assert.deepEqual(found(), { breaker: [main], spd: [spd], rcd: [rcd], afdd: [] });
  add('spd');
  add('generator');
  assert.deepEqual(found().rcd, [rcd], 'a branch and a source feed nothing here');
  const other = add('breaker', null, { current: 16 });
  assert.deepEqual(found(), { breaker: [], spd: [spd], rcd: [], afdd: [] });
  boards.remove(other);
  // It may feed a line right from its terminals too. But then what stands behind it does not protect that line.
  boards.setLine(id, { device: main });
  assert.deepEqual(found(), { breaker: [main], spd: [spd], rcd: [], afdd: [] });
  // Now one for the whole board takes that line as well.
  const [common] = boards.protect(id, 'rcd', '100');
  assert.deepEqual([found().rcd, boards.get(id).lines.map(({ device }) => device), boards.findDevice(rcd).device.from], [[common.id], [common.id], common.id]);
});

test('the only group of a board is not taken for its inlet', () => {
  // [devices from the inlet down, the last one feeds a line] → what of them stands there for the whole board. "!" = the user has called it the main breaker.
  const cases = [
    [[{ kind: 'breaker', current: 16 }], 0], [[{ kind: 'rcbo', leakage: 30 }], 0],
    [[{ kind: 'breaker', current: 16 }, { kind: 'afdd' }], 0], [[{ kind: 'breaker', current: 16 }, { kind: 'rcd', leakage: 30 }, { kind: 'afdd' }], 0], [[{ kind: 'breaker', current: 16 }, { kind: 'contactor' }], 0],
    [[{ kind: 'breaker', current: 40 }, { kind: 'breaker', current: 16 }, { kind: 'afdd' }], 1], [[{ kind: 'meter' }, { kind: 'breaker', current: 16 }, { kind: 'afdd' }], 1],
    // Without a breaker of its own a line has only what is there for all.
    [[{ kind: 'rcd', leakage: 30 }], 1], [[{ kind: 'afdd' }], 1], [[{ kind: 'meter' }], 1],
    [[{ kind: 'breaker', current: 40 }, { kind: 'rcd', leakage: 30, selective: true }], 2], [[{ kind: 'breaker', current: 40 }, { kind: 'rcd', leakage: 300 }], 2], [[{ kind: 'breaker', current: 40 }, { kind: 'voltage_relay' }], 2]
  ];
  const { id } = boards.setBoard({}), common = () => boards.trunkOf(boards.get(id)).length, clear = () => { for (const { id: device } of [...boards.get(id).devices]) boards.remove(device); };
  boards.setLine(id, {});
  for (const [devices, expected] of cases) {
    clear();
    let from = null;
    for (const fields of devices) from = boards.setDevice(id, { ...fields, from }).id;
    boards.setLine(id, { id: boards.get(id).lines[0].id, device: from });
    const text = devices.map(({ kind }) => kind).join(' → ');
    assert.equal(common(), expected, text);
    // The main breaker that is put there next is seen at once, whatever stands behind it.
    if (!boards.protectionOf(boards.get(id)).breaker.length) assert.deepEqual(boards.protect(id, 'breaker', 50), boards.protectionOf(boards.get(id)).breaker, text);
  }
  // What feeds only other boards is there for all of them.
  clear();
  boards.setLine(id, { id: boards.get(id).lines[0].id, device: boards.setDevice(id, { kind: 'breaker', from: null, current: 40 }).id });
  assert.equal(common(), 0);
  boards.setBoard({ name: 'ЩО', fed_by: boards.get(id).lines[0].id });
  assert.equal(common(), 1);
});

test('two supplies stay apart', () => {
  // Two inlets of the grid with a change-over switch: what is there for the whole board stands behind the switch.
  const { id } = boards.setBoard({}), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id;
  const second = add('breaker', null, { current: 25 }), first = add('breaker', null, { current: 40 }), change = add('changeover', first, { reserve: second });
  for (const current of [16, 10]) boards.setLine(id, { device: add('breaker', change, { current }) });
  assert.deepEqual(boards.protectionOf(boards.get(id)).breaker.map(({ id }) => id), [first]);
  const [rcd] = boards.protect(id, 'rcd', '300');
  assert.deepEqual([rcd.from, boards.findDevice(first).device.from, boards.findDevice(second).device.from], [change, null, null]);
  // A main breaker for the first of them leaves the second one alone.
  boards.setDevice(id, { id: change, from: null });
  boards.remove(first);
  const [main] = boards.protect(id, 'breaker', 32);
  assert.deepEqual([boards.findDevice(change).device.from, boards.findDevice(second).device.from], [main.id, null]);
  // Surge protection of another supply does not protect this one.
  add('spd', second);
  add('spd', add('generator'));
  assert.deepEqual(boards.protectionOf(boards.get(id)).spd, []);
  assert.equal(boards.protect(id, 'spd', '2')[0].from, main.id);
});

test('a second inlet stays apart when it has a load of its own', () => {
  for (const order of orders([['breaker', 40], ['spd', '2'], ['rcd', '300'], ['afdd', 'common']])) {
    boards.load({});
    const { id } = boards.setBoard({ phases: '1' }), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id;
    const second = add('breaker', null, { current: 25 }), change = add('changeover', null, { reserve: second });
    for (const from of [change, change, second]) boards.setLine(id, { device: add('breaker', from, { current: 16 }) });
    for (const [what, choice] of order) boards.protect(id, what, choice);
    assert.deepEqual(outline(id), ['breaker 25 А', '  breaker 16 А → Л3', 'breaker 40 А', '  spd тип 2', '  changeover | breaker 25 А', '    afdd 2P', '      rcd 2P · 300 мА · S', '        breaker 16 А → Л1', '        breaker 16 А → Л2',
      'rail: breaker breaker spd changeover afdd rcd breaker breaker breaker'], order.map(([what]) => what).join(', '));
  }
});

test('the grid is the normal supply, whichever input of a change-over switch it has', () => {
  const { id } = boards.setBoard({}), add = (kind, from = null, fields = {}) => boards.setDevice(id, { kind, from, ...fields }).id;
  const main = add('breaker'), generator = add('generator'), change = add('changeover', main, { reserve: generator }), group = add('breaker', change), ways = () => boards.routes(boards.get(id), group).map(way => way.map(({ id }) => id));
  assert.deepEqual(ways(), [[group, change, main], [group, change, generator]]);
  boards.setDevice(id, { id: change, from: generator, reserve: main });
  assert.deepEqual(ways(), [[group, change, main], [group, change, generator]]);
  // With an inverter that the grid charges, it is the way through it, and its battery is another supply.
  const inverter = add('inverter', main);
  boards.setDevice(id, { id: change, reserve: inverter });
  assert.deepEqual(ways(), [[group, change, inverter, main], [group, change, inverter], [group, change, generator]]);
  // Of two supplies of the same sort the first input counts.
  boards.setDevice(id, { id: change, from: add('inverter'), reserve: generator });
  assert.deepEqual(ways().map(way => boards.findDevice(way.at(-1)).device.kind), ['inverter', 'generator']);
});

test('a decision to do without protection is remembered until something else is chosen', () => {
  const { id } = boards.setBoard({}), board = () => boards.get(id);
  assert.deepEqual(boards.undecided(board()), ['earthing', 'phases', 'inlet', 'spd', 'rcd', 'afdd']);
  for (const what of ['afdd', 'spd']) assert.deepEqual(boards.protect(id, what, 'no'), []);
  assert.deepEqual([board().without, boards.undecided(board())], [['spd', 'afdd'], ['earthing', 'phases', 'inlet', 'rcd']]);
  const plan = saved();
  boards.load(plan);
  assert.deepEqual(saved(), plan);

  boards.protect(id, 'afdd', null);
  assert.deepEqual([board().without, boards.isRefused(board(), 'afdd')], [['spd'], false]);
  boards.protect(id, 'spd', '2');
  assert.equal('without' in board(), false);
  boards.setBoard({ id, earthing: 'TT', phases: '3', allowed: 5 });
  assert.deepEqual(boards.undecided(board()), ['rcd', 'afdd'], 'the allowed power will do instead of the main breaker');
  boards.setBoard({ id, allowed: null, inlet: 25 });
  assert.deepEqual(boards.undecided(board()), ['rcd', 'afdd']);
  const [main] = boards.protect(id, 'breaker', null);
  assert.deepEqual([board().main, boards.undecided(board())], [main.id, ['inlet', 'rcd', 'afdd']], 'a main breaker without a rating answers nothing');
  boards.setDevice(id, { id: main.id, current: 25 });
  assert.deepEqual(boards.undecided(board()), ['rcd', 'afdd']);
  boards.remove(main.id);
  assert.equal('main' in board(), false);
  boards.setBoard({ id, inlet: 25 });

  // A board behind another one has it from there.
  boards.protect(id, 'rcd', 'no');
  const next = boards.setBoard({ name: 'ЩГ', fed_by: boards.setLine(id, {}).id });
  assert.deepEqual([boards.undecided(next), boards.isRefused(next, 'rcd'), boards.isRefused(next, 'spd'), boards.protectionOf(next).spd.length], [[], true, false, 1]);
  // What it has remembered from the time when it stood alone cannot be seen there any more, so it does not count.
  const island = boards.setBoard({ name: 'ЩК' });
  boards.protect(island.id, 'afdd', 'no');
  boards.setBoard({ id: island.id, fed_by: boards.setLine(id, {}).id });
  assert.deepEqual([island.without, boards.isRefused(island, 'afdd'), boards.isRefused(island, 'rcd')], [['afdd'], false, true]);
});

test('phases and earthing come from the board above', () => {
  const { id } = boards.setBoard({}), next = boards.setBoard({ name: 'ЩГ', fed_by: boards.setLine(id, {}).id });
  const phases = value => { boards.setBoard({ id, phases: value }); return [boards.get(id), next].map(boards.phasesOf); };
  assert.deepEqual([phases(null), phases('1'), phases('3')], [[null, null], [1, 1], [3, null]], 'behind three phases there may be one');
  boards.setBoard({ id: next.id, phases: '1' });
  assert.equal(boards.phasesOf(next), null, 'only the first board says it');
  const earthing = (above, own) => { boards.setBoard({ id, earthing: above }); boards.setBoard({ id: next.id, earthing: own }); return boards.earthingOf(next); };
  assert.deepEqual([earthing(null, null), earthing('TN-S', null), earthing('TN-S', 'TT')], [null, 'TN-S', 'TT']);
});

test('a wrong choice changes nothing, and wrong answers in a file are left out', () => {
  const { id } = boards.setBoard({ phases: '1' }), before = saved();
  for (const [what, choice, message] of [['fuse', '2', /"fuse" must be one of breaker, spd, rcd, afdd/], ['spd', '5', /"spd" must be one of 2, 1\+2, no/], ['rcd', 300, /"rcd" must be one of 100, 300, no/], ['rcd', 'constructor', /must be one of/], ['breaker', 0, /current/]]) {
    assert.throws(() => boards.protect(id, what, choice), message);
    assert.deepEqual(saved(), before, what);
  }
  for (const fields of [{ phases: '2' }, { phases: 1 }, { inlet: 0 }, { inlet: 9999 }]) assert.throws(() => boards.setBoard({ id, ...fields }));
  assert.deepEqual(saved(), before);

  const damaged = saved();
  Object.assign(damaged.boards[id], { phases: 3, inlet: '40', without: ['spd', 'fuse', 'spd', null] });
  boards.load(damaged);
  const { phases, inlet, without } = boards.get(id);
  assert.deepEqual([phases, inlet, without], [undefined, undefined, ['spd']]);
  for (const wrong of ['spd', {}, []]) {
    boards.load({ boards: { [id]: { id, without: wrong } } });
    assert.equal('without' in boards.get(id), false);
  }
});
