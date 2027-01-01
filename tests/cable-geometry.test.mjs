// Ceiling or floor, the metres of a cable and the spare in a board, without a browser. The same with the real core is in mcp/tests/cable-way.test.mjs.
import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const boards = require('../files/js/v2/boards.js'), geometry = require('../files/js/v2/cable-geometry.js'), boardDiagram = require('../files/js/v2/board-diagram.js');
const saved = () => { const plan = {}; boards.save(plan); return JSON.parse(JSON.stringify(plan)); };

const CEILING = 270;
// What the core and the modules of the editor give to cable-geometry.js. "chain", "saved" and "wall" stand for their own results, which have tests in the browser.
let plan, chain, saving, wall, isInside;
Object.assign(globalThis, {
  LIB: { round: (value, digits) => Math.round(value * 10 ** digits) / 10 ** digits, l: (p1, p2) => ({ p1, p2 }), lineLength: ({ p1, p2 }) => Math.hypot(p1.x - p2.x, p1.y - p2.y) },
  is_empty: value => !value || Object.keys(value).length === 0,
  mountingHeights: {
    rise: ({ props }, isUp) => isUp ? CEILING - props.over_floor.value : props.over_floor.value,
    isBoxUnderCeiling: ({ props }) => props.name === 'electric_box_wall' && props.over_floor.value > CEILING / 2,
  },
  wiringLayers: { chainLifting: () => chain, savedInWall: () => saving, staysInWall: () => isInside },
  cableGeometry: geometry, global_tools: {}, cabling: { switches_list: {} }, LED_STRIPS: {}, LINE_STRIPS: {}, STRIPES_LIGHT: {},
});

beforeEach(() => {
  boards.load({});
  [plan, chain, saving, wall, isInside] = ['floor', 0, 0, null, false];
  [globalThis.ITEMS, globalThis.CABLES_SOCKET] = [{}, {}];
  for (const [id, name, height] of [['b1', 'electric_shield_internal', 120], ['b2', 'electric_shield', 150], ['s1', 'socket_group', 30], ['s2', 'socket_group', 40], ['low', 'electric_box_wall', 60]]) put(id, name, height);
});
afterEach(() => boards.load({}));

const put = (id, name, height = 0, more = {}) => { ITEMS[id] = { props: { id, name, over_floor: { value: height }, pc: { x: 0, y: 0 }, ...more } }; };
// A cable of these metres on the plan. Each path is a row of IDs; paths that have an ID in common meet there. "types" = what the core calls its ends.
function draw(id, length, paths, { type = 'wire_3_25', types = {} } = {}) {
  const ids = [...new Set(paths.flat())], isNext = (a, b) => paths.some(path => path.some((one, i) => one === a && [path[i - 1], path[i + 1]].includes(b)));
  return CABLES_SOCKET[id] = {
    id, type, length, items: Object.fromEntries(ids.map(one => [one, types[one] || 'electrospot'])), vertexes: ids.map(one => ({ id: one, type: 'electrospot' })),
    matrix: ids.map(a => ids.map(b => isNext(a, b) ? { length: 1 } : null)), getConnectedVertexes: a => ids.filter(b => isNext(a, b)), horizontalInstallationInWall: () => wall,
    getElectricShield: () => ({ props: { electric_direction: { value: plan === 'ceiling' ? '2' : '1' } } }),
    updateCablesLength() { Object.assign(this, geometry.measure(this)); },
  };
}
const way = cable => { const { direction, source } = geometry.directionOf(cable); return `${direction} ${source}`; };
const metres = cable => { const { length_cables: along, length_lifting: up } = geometry.measure(cable); return [along, up]; };

// ---- the spare in a board ----

test('the spare goes by the size of the board, and by its number if the user gives one', () => {
  const places = [undefined, 1, 18, 19, 36, 37, 54, 55, 200];
  assert.deepEqual(places.map(count => boards.suggestedTail({ places: count })), [1.2, 0.8, 0.8, 1.2, 1.2, 1.5, 1.5, 1.8, 1.8]);
  const board = boards.setBoard({ name: 'ЩО-1' }), tail = () => boards.tailOf(boards.get(board.id));
  assert.equal(tail(), 1.2, 'a new board has it by itself');
  boards.setBoard({ id: board.id, places: 12 });
  assert.equal(tail(), 0.8, 'it follows the size');
  boards.setBoard({ id: board.id, tail: 2 });
  boards.setBoard({ id: board.id, places: 54 });
  assert.equal(tail(), 2, 'a number stays');
  boards.load(saved());
  assert.equal(tail(), 2);
  boards.setBoard({ id: board.id, tail: null });
  assert.equal(tail(), 1.5, 'null = by size again');
  boards.load(saved());
  assert.equal(tail(), 1.5);
  assert.equal(boards.tailOf(boards.setBoard({ tail: 0.5 })), 0.5);
  for (const wrong of [0.1, 5.1, '1.2', NaN]) assert.throws(() => boards.setBoard({ id: board.id, tail: wrong }), /"tail" must be a number from 0.15 to 5/);
});

test('a plan that says nothing about the spare keeps its metres', () => {
  boards.load({ boards: { old: { id: 'old', item: 'b1', places: 36 }, bad: { id: 'bad', item: 'b2', tail: 99, direction: 'up', lines: [{ id: 'l', direction: 42 }] } } });
  assert.deepEqual(boards.all().map(boards.tailOf), [null, null]);
  assert.deepEqual([boards.get('bad').direction, boards.get('bad').lines[0].direction], [undefined, undefined]);
  assert.deepEqual(metres(draw('c', 5, [['s1', 'b1', 's2']])), [5.45, 1.9], 'once 0.15 m at the board, as before');
  boards.setBoard({ id: 'old', name: 'ЩО' });
  assert.equal(boards.tailOf(boards.get('old')), null, 'another change does not touch it');
});

test('every entry into a board has its spare, and a cable between two boards has both', () => {
  boards.setBoard({ item: 'b1', tail: 1 });
  assert.equal(metres(draw('one', 5, [['b1', 's1']]))[0], 6.15);
  assert.equal(metres(draw('two', 5, [['s1', 'b1', 's2']]))[0], 7.3, 'two ends in the board, two sockets');
  assert.equal(metres(draw('inside', 5, [['b1']]))[0], 6, 'a piece that lies in the symbol as a whole');
  assert.equal(metres(draw('feeder', 5, [['b1', 'b2']]))[0], 6.15, 'the second symbol has no board yet');
  boards.setBoard({ item: 'b2', tail: 0.5 });
  assert.equal(metres(CABLES_SOCKET.feeder)[0], 6.5);
});

// ---- ceiling or floor ----

test('the line says where its cables lie, or else its board, or else the plan', () => {
  const board = boards.setBoard({ name: 'ЩО-1', item: 'b1' }), cable = draw('c', 5, [['b1', 's1']]), line = boards.setLine(board.id, { cables: ['c'] });
  const set = (ofLine, ofBoard, ofPlan) => { boards.setLine(board.id, { id: line.id, direction: ofLine }); boards.setBoard({ id: board.id, direction: ofBoard }); plan = ofPlan; return way(cable); };
  assert.deepEqual([set(null, null, 'floor'), set(null, null, 'ceiling'), set(null, 'ceiling', 'floor'), set(null, 'floor', 'ceiling'), set('floor', 'ceiling', 'ceiling'), set('ceiling', 'floor', 'floor')],
    ['floor plan', 'ceiling plan', 'ceiling board', 'floor board', 'floor line', 'ceiling line']);
  assert.deepEqual([boards.DIRECTIONS[saved().boards[board.id].direction], saved().boards[board.id].lines[0].direction], ['По полу', 'ceiling']);
  assert.throws(() => boards.setBoard({ id: board.id, direction: 'wall' }), /"direction" must be one of ceiling, floor/);
  assert.throws(() => boards.setLine(board.id, { id: line.id, direction: 'side' }), /"direction" must be one of ceiling, floor/);
  assert.equal(set(null, null, 'floor'), 'floor plan');
  assert(!('direction' in saved().boards[board.id]) && !('direction' in saved().boards[board.id].lines[0]));
});

test('a cable without a line follows the line behind its junction box, or the board that it comes to', () => {
  const one = boards.setBoard({ name: 'ЩО-1', item: 'b1', direction: 'ceiling' }), other = boards.setBoard({ name: 'ЩО-2', item: 'b2', direction: 'floor' });
  const feed = draw('feed', 5, [['b1', 'low']]), behind = draw('behind', 3, [['low', 's1']]), free = draw('free', 3, [['b2', 's2']]), between = draw('between', 6, [['b1', 'b2']]), apart = draw('apart', 2, [['s1', 's2']]);
  assert.deepEqual([feed, behind, free, between, apart].map(way), ['ceiling board', 'ceiling board', 'floor board', 'floor plan', 'floor plan']);
  plan = 'ceiling';
  assert.equal(way(between), 'ceiling plan', 'two boards that say different things decide nothing');
  put('second', 'electric_box_wall', 50);
  const further = draw('further', 2, [['low', 'second']]), last = draw('last', 2, [['second', 's2']]), back = draw('back', 2, [['second', 'b2']]);
  assert.deepEqual([behind, further, last].map(way), ['ceiling plan', 'ceiling plan', 'ceiling plan'], 'both boards meet in these boxes');
  boards.setBoard({ id: other.id, item: null });
  assert.deepEqual([behind, further, last, back].map(way), Array(4).fill('ceiling board'), 'however many boxes lie between');
  boards.setBoard({ id: other.id, item: 'b2' });
  for (const id of ['further', 'last', 'back']) delete CABLES_SOCKET[id];
  boards.setLine(one.id, { direction: 'floor', cables: ['feed'] });
  assert.deepEqual([feed, behind].map(way), ['floor line', 'floor line']);
  boards.setLine(one.id, { cables: ['between'] });
  assert.equal(way(between), 'ceiling board', 'the board of its line');
  boards.setBoard({ id: other.id, direction: null });
  boards.assign('between', null);
  assert.equal(way(between), 'ceiling board', 'the only one that says anything');
  const signal = draw('signal', 3, [['low', 's1']], { type: 'wire_internet' });
  assert.equal(way(signal), 'ceiling plan', 'a cable of another kind in the same box is not of this line');
  boards.setLine(one.id, { id: one.lines[0].id, cables: [] });
  assert.deepEqual([behind, signal].map(way), ['ceiling board', 'ceiling plan'], 'nor does it follow the board through the box');
});

test('a cable that is not drawn yet can ask whose way it will take', () => {
  const { id } = boards.setBoard({ name: 'ЩО-1', item: 'b1', direction: 'ceiling' }), line = boards.setLine(id, { direction: 'floor', cables: ['first'] }); // "first" is a name for a cable to come
  const drafts = [{ id: 'first', type: 'wire_3_25', ends: ['b1', 'low'] }, { id: 'second', type: 'wire_3_25', ends: ['low', 's1'] }, { id: 'third', type: 'wire_3_25', ends: ['b1', 's2'] }, { id: 'fourth', type: 'wire_3_25', ends: ['s1', 's2'] }];
  const owners = boards.owners(drafts), ask = drafts.map(draft => geometry.ownWay(draft.id, draft.ends, () => owners));
  assert.deepEqual(ask.map(own => own && [own.direction, own.source, own.line?.id]), [['floor', 'line', line.id], ['floor', 'line', line.id], ['ceiling', 'board', undefined], null]);
});

test('a cable that stays in the wall lies neither on the ceiling nor on the floor', () => {
  boards.setBoard({ item: 'b1', direction: 'ceiling' });
  const cable = draw('c', 5, [['b1', 's1']]);
  assert.equal(geometry.liesOn(cable), 'ceiling');
  isInside = true;
  assert.equal(geometry.liesOn(cable), 'wall');
  assert.equal(way(cable), 'ceiling board', 'the choice is still there');
});

test('a cable to something on the ceiling lies there, whatever its line says', () => {
  const { id } = boards.setBoard({ item: 'b1', direction: 'floor' }), names = {
    chandelier: 'lamp on the ceiling', bra: 'lamp on a wall', electric_box: 'free box', ceiling_socket: 'socket', motion_sensor: 'sensor', dome_camera: 'camera',
  };
  for (const name of Object.keys(names)) { put(name, name, 200); assert.equal(way(draw('c', 5, [['b1', name]])), 'ceiling device', names[name]); }
  put('high', 'electric_box_wall', 240);
  assert.equal(way(draw('c', 5, [['b1', 'high']])), 'ceiling device', 'a wall box near the ceiling');
  assert.equal(way(draw('c', 5, [['b1', 'low']])), 'floor board');
  for (const type of ['lamp', 'led_strip', 'line_strip', 'strip_light']) assert.equal(way(draw('c', 5, [['b1', 'x']], { types: { x: type } })), 'ceiling device', type);
  boards.setLine(id, { direction: 'floor', cables: ['c'] });
  assert.equal(way(CABLES_SOCKET.c), 'ceiling device');
});

// ---- metres ----

test('the way up and down is counted to the slab where the cable lies', () => {
  const cable = draw('c', 5, [['b1', 's1']]);
  assert.deepEqual(metres(cable), [5.3, 1.5], 'on the floor: 1.2 and 0.3');
  plan = 'ceiling';
  assert.deepEqual(metres(cable), [5.3, 3.9], 'on the ceiling: 1.5 and 2.4');
  [chain, saving] = [70, 30];
  assert.deepEqual(metres(cable), [5.3, 4.3], 'what wiring-layers.js adds for a chain and takes off in a wall');
  draw('c', 0.004, [['b1', 's1']]);
  assert.equal(metres(CABLES_SOCKET.c)[0], 0.3, 'whole centimetres');
});

test('devices on the ceiling need no way down, and lamps no spare', () => {
  const to = (name, height = 200) => { put('x', name, height); return metres(draw('c', 5, [['b1', 'x']])); }; // 1.5 m up from the board and 0.15 m in it
  assert.deepEqual(to('chandelier'), [5.15, 1.5]);
  assert.deepEqual(to('ceiling_socket'), [5.3, 1.5]);
  assert.deepEqual(to('electric_box'), [5.3, 1.5]);
  assert.deepEqual(to('motion_sensor'), [5.3, 1.5]);
  assert.deepEqual(to('bra'), [5.3, 2.2], 'a lamp on a wall has both');
  put('fan', 'fan_channel', 200);
  assert.deepEqual(metres(draw('c', 5, [['b1', 'fan']], { types: { fan: 'lamp' } })), [5.3, 1.5]);
  assert.deepEqual(metres(draw('c', 5, [['b1', 'fan']])), [5.3, 3.2], 'along the floor it goes up to it');
});

test('a cable inside one wall goes straight from device to device', () => {
  put('s2', 'socket_group', 110, { pc: { x: 300, y: 400 } });
  wall = { items: [ITEMS.s1, ITEMS.s2] };
  [chain, saving] = [0, 999]; // that is for a longer cable with such a stretch
  for (plan of ['floor', 'ceiling']) assert.deepEqual(metres(draw('c', 7, [['s1', 's2']])), [5.3, 0.8]);
});

test('half a centimetre is rounded as in the core, so that ready estimates stay as they are', () => {
  // 1.005 + 0.15 + 0.15 is a little less than 1.305, and 1.005 + 0.3 is not.
  assert.equal(metres(draw('c', 1.005, [['s1', 's2']]))[0], 1.3);
  put('s1', 'socket_group', 30.1);
  put('s2', 'socket_group', 0.2);
  [chain, saving] = [0.3, 0.1];
  assert.equal(metres(CABLES_SOCKET.c)[1], Math.round((30.1 + 0.2 + 0.3 - 0.1) / 100 * 100) / 100);
});

test('for many cables the lines are looked up once, and not at all while nobody has a way of its own', () => {
  const { id } = boards.setBoard({ item: 'b1' }), walks = { count: 0 };
  for (let i = 0; i < 9; i++) draw('c' + i, 5, [[i ? 'low' : 'b1', i ? 's1' : 'low']]);
  const line = boards.setLine(id, { cables: ['c0'] }), owners = boards.owners;
  boards.owners = (...args) => { walks.count++; return owners(...args); };
  const count = work => { walks.count = 0; work(); return walks.count; };
  try {
    assert.equal(count(geometry.updateAll), 0);
    boards.setLine(id, { id: line.id, direction: 'ceiling' });
    assert.equal(count(geometry.updateAll), 1);
    assert.equal(CABLES_SOCKET.c5.length_lifting, 4.5, 'behind the box too: 2.1 and 2.4');
    assert.equal(count(() => geometry.inOnePass(() => { geometry.updateAll(); geometry.updateAll(); })), 1, 'passes inside of another one share it');
    assert.throws(() => geometry.inOnePass(() => { geometry.updateAll(); throw new Error('stop'); }), /stop/);
    assert.equal(count(() => boards.survey()), 1, 'for the metres');
    assert.equal(count(() => assert.deepEqual(boards.csvRows(boards.get(id)).map(row => row[3]), ['По потолку'])), 2, 'and once more to print where all of them lie');
    boards.setLine(id, { id: line.id, cables: [] });
    assert.equal(count(() => assert.equal(way(CABLES_SOCKET.c5), 'floor plan')), 1, 'the next question gets a new answer');
    assert.equal(count(() => way(CABLES_SOCKET.c0)), 1);
    boards.setLine(id, { id: line.id, cables: ['c0'] });
    assert.equal(count(() => way(CABLES_SOCKET.c0)), 0, 'a cable with a line of its own needs no walk');
  } finally {
    boards.owners = owners;
  }
});

test('the diagram and the table say where the cables of a line lie, once somebody has chosen it', () => {
  const board = boards.setBoard({ name: 'ЩО-1', direction: 'ceiling' }), { id: device } = boards.setDevice(board.id, { kind: 'breaker', poles: '1', current: 16, curve: 'C' });
  const [rooms, kitchen] = ['Комнаты', 'Кухня'].map(name => boards.setLine(board.id, { name, device }));
  const cable = (id, place, type = 'wire_3_25') => ({ id, type, title: type, length: 5, ends: [], lies: () => place });
  let cables = [];
  const survey = () => boards.survey({ cables, boxes: new Set() }), csv = () => boards.csvRows(board, survey()).filter(([part]) => part === 'Линии').map(row => row[3]);
  const print = () => [...boardDiagram.sheets(board, { survey: survey() })[0].svg.matchAll(/<text[^>]*>([^<]*)</g)].map(([, text]) => text).join(' ');
  assert.match(print(), /Траса По стелі По стелі/);
  boards.setLine(board.id, { id: kitchen.id, direction: 'floor' });
  assert.match(print(), /Траса По стелі По підлозі/);
  boards.setLine(board.id, { id: kitchen.id, laying: 'C' });
  assert.deepEqual(csv(), ['По потолку', 'В штукатурке или по стене; По полу']);

  // What is drawn may lie elsewhere: a lamp takes its cable to the ceiling, and a cable between neighbours stays in the wall.
  cables = [cable('a', 'ceiling', 'wire_3_15'), cable('b', 'floor'), cable('c', 'wall')];
  boards.setLine(board.id, { id: kitchen.id, laying: null, cables: ['a'] });
  assert.match(print(), /Траса По стелі По стелі/);
  boards.setLine(board.id, { id: kitchen.id, cables: ['a', 'b', 'c'] });
  assert.match(print(), /Траса По стелі По стелі, по підлозі, у стіні/);
  assert.deepEqual(csv(), ['По потолку', 'По потолку', 'По полу; В стене'], 'every type of cable has a row of its own');
  boards.setBoard({ id: board.id, direction: null });
  assert.deepEqual(csv(), ['', 'По потолку', 'По полу; В стене'], 'nobody has chosen anything for the first line, and it has no cables');
  cables.push(cable('d', 'ceiling'));
  boards.setLine(board.id, { id: rooms.id, cables: ['d'] });
  assert.deepEqual(csv(), ['По потолку', 'По потолку', 'По полу; В стене'], 'beside a line with a way of its own it tells where they lie');
  boards.setLine(board.id, { id: kitchen.id, direction: null });
  assert.deepEqual(csv(), ['', '', ''], 'as in every plan where nobody has chosen a way');
  assert.doesNotMatch(print(), /Траса/);
});
