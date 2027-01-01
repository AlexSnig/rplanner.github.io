// "routes" of draw_wiring: the editor finds the ways of the cables itself. The geometry alone is tested in tests/cable-routes.test.mjs.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, startEditor } from './harness.mjs';

const editor = await startEditor(), { call, refused } = editor;
after(editor.close);
let page, shield, living, kitchen, switches, lamps, bath, rooms;
const place = async (name, x, y, more) => (await call('add_items', { items: [{ name, ...at(x, y), ...more }] })).ids[0];
const lines = async () => (await call('list_objects', { collection: 'cables_socket' })).objects;
const draw = (args, more = {}) => call('draw_wiring', { board: { name: 'ЩО-1', item: shield }, ...args, ...more });
const undo = () => call('history', { direction: 'undo' });
const sum = metres => Object.values(metres).reduce((whole, one) => whole + one, 0);
const close = (actual, expected, by = 0.05) => assert(Math.abs(actual - expected) <= by, `${actual} instead of ${expected}`);

// Hall below, over it a living room, a bathroom and a kitchen. The partitions are 10 cm thick, a door leads from the hall into every room.
before(async () => {
  page = await editor.openPage();
  await editor.addRoom(100, 100, 1100, 600);
  const [long] = (await call('add_walls', { walls: [{ p1: at(100, 450), p2: at(1100, 450) }, { p1: at(500, 100), p2: at(500, 450) }, { p1: at(700, 100), p2: at(700, 450) }] })).ids;
  for (const distance of [200, 500, 800]) await call('add_opening', { type: 'door', wall: long, distance });
  shield = await place('electric_shield_internal', 180, 465);
  living = [await place('socket', 115, 300), await place('socket', 115, 200), await place('socket', 485, 200, { posts: ['socket'] })];
  kitchen = [await place('socket', 1085, 200), await place('socket', 1085, 350)];
  bath = await place('socket', 685, 200);
  switches = [await place('light_switch_through', 250, 465), await place('light_switch_through', 1000, 465), await place('light_switch', 390, 465)];
  lamps = [await place('chandelier', 400, 525), await place('chandelier', 800, 525), await place('chandelier', 300, 280)];
  ({ rooms } = await call('get_overview'));
});

test('three schemes from the same devices', async () => {
  const to = [...living, ...kitchen], route = scheme => ({ routes: [{ key: 'r', type: 'wire_3_25', to, scheme }] });
  const found = {};
  for (const scheme of ['star', 'chain', 'boxes']) {
    const seen = await draw(route(scheme), { preview: true }), drawn = await draw({ ...route(scheme), lines: [{ name: 'Розетки', cables: ['r'] }] });
    assert.deepEqual([seen.metres_by_type, seen.routes], [drawn.metres_by_type, drawn.routes], scheme);
    found[scheme] = { drawn, lines: await lines(), board: (await call('get_boards')).boards[0] };
    const fed = new Set(found[scheme].lines.flatMap(({ points }) => points.map(({ id }) => id.split('|s|')[0])));
    assert(to.every(id => fed.has(id)), scheme);
    assert.equal(found[scheme].board.lines[0].length_with_lifting_m, Math.round(sum(drawn.metres_by_type) * 100) / 100, 'all of it is in the line');
    await undo();
  }
  const { star, chain, boxes } = found;
  assert.deepEqual([star.lines.length, chain.lines.length, Object.keys(star.drawn.boxes).length], [5, 1, 0]);
  assert.deepEqual(chain.drawn.routes[0].order.length, 5);
  assert.deepEqual([star, chain, boxes].map(({ drawn }) => drawn.routes[0].way), ['floor', 'floor', 'ceiling']);
  assert.deepEqual(Object.keys(boxes.drawn.boxes), ['r: box 1', 'r: box 2'], 'one in each room');
  assert.equal(boxes.lines.length, 2 + to.length);
  for (const { x, y } of Object.values(boxes.drawn.boxes)) assert(![300, 600, 900].some(door => Math.abs(y - 450) < 10 && Math.abs(x - door) < 50), 'not over a door');
  assert(sum(chain.drawn.metres_by_type) < sum(star.drawn.metres_by_type));
  assert.deepEqual([star, chain].flatMap(({ drawn }) => drawn.routes[0].holes_in_walls), [], 'on the floor through the doors');
});

test('a hole that several cables share is counted once', async () => {
  const { routes: [{ holes_in_walls: holes }], notices = [] } = await draw({ way: 'ceiling', routes: [{ key: 'r', type: 'wire_3_25', to: kitchen, scheme: 'star' }] }, { preview: true });
  assert.deepEqual(holes.map(({ cables, depth }) => [cables, depth]), [[2, 10]]);
  assert(!notices.some(text => /at the floor/.test(text)), 'under the ceiling a hole is nothing special');
});

test('a box does not hang over a door, even if that is the shortest', async () => {
  const pair = [await place('chandelier', 300, 380), await place('chandelier', 300, 330)]; // opposite the door
  const { boxes } = await draw({ routes: [{ key: 'r', type: 'wire_3_25', to: pair, scheme: 'boxes' }] }, { preview: true }), [{ x, y }, ...others] = Object.values(boxes);
  assert(!others.length && !(Math.abs(y - 450) < 10 && Math.abs(x - 300) < 50), JSON.stringify(boxes)); // the door is 80 cm wide
  await undo();
  await undo();
});

test('neighbours on a wall are joined in it, unless that is not wanted', async () => {
  const pair = { routes: [{ key: 'r', type: 'wire_3_25', from: shield, to: living.slice(0, 2), scheme: 'chain' }] };
  const inWall = await draw(pair, { preview: true }), overFloor = await draw(pair, { preview: true, in_walls: false });
  // Without the wall: 30 cm down to the floor and up again, 35 cm there and back to the lane, less the few centimetres of the bend.
  close(sum(overFloor.metres_by_type) - sum(inWall.metres_by_type), 0.6 + 2 * 0.28, 0.1);
  await call('set_devices', { changes: [{ ids: [living[1]], height: 70 }] });
  assert.equal(sum((await draw(pair, { preview: true })).metres_by_type), sum((await draw(pair, { preview: true, in_walls: false })).metres_by_type), 'not from one zone to another');
  await undo();
});

test('lamps get their cable from their switch, two-way switches from each other', async () => {
  const lights = [{ switches: switches.slice(0, 2), lamps: lamps.slice(0, 2) }, { switches: [switches[2]], lamps: [lamps[2]] }], to = [...lamps, ...switches];
  const route = scheme => ({ lights, routes: [{ key: 'l', type: 'wire_3_15', to, scheme }] });
  const joins = (all, one, other) => all.some(({ segments, points }) => {
    // Follows free points only, so a way over another device does not count.
    const free = new Set(points.filter(({ type }) => type === 'node').map(({ id }) => id)), is = (id, item) => id.split('|s|')[0] === item, seen = new Set(), open = points.map(({ id }) => id).filter(id => is(id, one));
    for (const id of open) for (const pair of segments.filter(pair => pair.includes(id))) {
      const next = pair[0] === id ? pair[1] : pair[0];
      if (is(next, other)) return true;
      if (free.has(next) && !seen.has(next)) { seen.add(next); open.push(next); }
    }
    return false;
  });
  const drawn = await draw(route('star')), all = await lines();
  assert.equal(drawn.routes[0].way, 'ceiling');
  assert(joins(all, switches[0], switches[1]) && joins(all, switches[2], lamps[2]) && joins(all, lamps[0], lamps[1]));
  assert(joins(all, switches[0], lamps[0]) || joins(all, switches[1], lamps[1]) || joins(all, switches[0], lamps[1]) || joins(all, switches[1], lamps[0]));
  assert(!joins(all, shield, lamps[0]) && !joins(all, shield, lamps[2]) && !(joins(all, shield, switches[0]) && joins(all, shield, switches[1])));
  await undo();

  const boxes = await draw(route('boxes')), withBoxes = await lines(), [box] = Object.values(boxes.boxes);
  assert(switches.every(id => joins(withBoxes, box, id)) && joins(withBoxes, box, lamps[2]) && (joins(withBoxes, box, lamps[0]) || joins(withBoxes, box, lamps[1])));
  assert(!switches.some(id => lamps.some(lamp => joins(withBoxes, id, lamp))));
  await undo();
  assert.deepEqual((await call('get_boards')).boards, []);
});

test('the choice between floor and ceiling is set with the cables, and does not touch those of the user', async () => {
  const [theirs] = (await call('connect', { type: 'wire_3_25', path: [{ id: shield }, { id: kitchen[0] }] })).created.cables_socket;
  const route = { routes: [{ key: 'r', type: 'wire_3_25', to: living, scheme: 'star' }], way: 'ceiling' };
  await refused(() => draw(route), new RegExp(`"${theirs}", which is on the plan already, would get another length.*Pass "way": "floor"`));
  assert.equal((await draw(route, { may_extend: [theirs] })).routes[0].way, 'ceiling');
  await undo();
  await undo();
  const { created: { cables_socket: drawn } } = await draw(route);
  assert.equal((await call('get_objects', { collection: 'items', ids: [shield] })).objects[0].electric_direction.value, '2');
  assert.equal(drawn.length, 3);
  await undo();
});

test('a cable to another room goes round the bathroom, and straight is shorter than along the walls', async () => {
  const bathroom = rooms.find(({ points }) => Math.min(...points.map(({ x }) => x)) > 490 && Math.max(...points.map(({ x }) => x)) < 710);
  await call('set_room', { room: bathroom.id, name: 'Ванная' });
  const isWallOfBath = ({ x, y }) => (Math.abs(x - 500) < 10 || Math.abs(x - 700) < 10) && y < 440, path = { way: 'ceiling', board: undefined, routes: [{ key: 'r', type: 'wire_3_25', from: shield, to: [living[2], kitchen[0]], scheme: 'chain' }] };
  const passes = async more => {
    const { metres_by_type, routes: [{ holes_in_walls: holes }] } = await draw(path, { ...more, preview: true });
    return [holes.some(isWallOfBath), sum(metres_by_type)];
  };
  const [round, freely, straight] = [await passes({}), await passes({ avoid: [] }), await passes({ avoid: [], along: 'straight' })];
  assert.deepEqual([round[0], freely[0]], [false, true]);
  assert(freely[1] < round[1] && straight[1] <= freely[1]);
  const inside = await draw({ way: 'ceiling', routes: [{ key: 'r', type: 'wire_3_25', to: [bath], scheme: 'star' }] });
  assert.equal(inside.cables.length, 1, 'its own devices are reached');
  await undo();
  await undo();
});

test('the metres follow the way of every single cable', async () => {
  const alone = async (id, more = {}) => sum((await draw({ routes: [{ key: 'r', type: 'wire_3_25', to: [id], scheme: 'star' }], ...more }, { preview: true })).metres_by_type);
  const boxes = await draw({ routes: [{ key: 'r', type: 'wire_3_25', to: [kitchen[0]], scheme: 'boxes' }] }, { preview: true });
  assert.deepEqual([boxes.routes[0].way, Object.keys(boxes.boxes), sum(boxes.metres_by_type)], ['floor', [], await alone(kitchen[0])], 'one socket needs no box, and its cable stays on the floor');
  const mixed = await draw({ routes: [{ key: 'r', type: 'wire_3_25', to: [lamps[2], kitchen[0]], scheme: 'star' }] }, { preview: true });
  assert.equal(mixed.routes[0].way, 'both');
  close(sum(mixed.metres_by_type), await alone(lamps[2]) + await alone(kitchen[0]), 0.011);
  // The core lays a cable to a lamp on a wall along the ceiling too: 270 - 120 down to the board and 270 - 180 to the lamp.
  const sconce = await place('bra', 1085, 280), seen = await draw({ routes: [{ key: 'r', type: 'wire_3_15', to: [sconce], scheme: 'star' }] });
  const [{ length_m: flat }] = await lines(), height = (await call('get_objects', { collection: 'items', ids: [sconce] })).objects[0].over_floor.value;
  assert.deepEqual([seen.routes[0].way, seen.routes[0].holes_in_walls.length], ['ceiling', 1]);
  const boardHeight = (await call('get_objects', { collection: 'items', ids: [shield] })).objects[0].over_floor.value;
  close(sum(seen.metres_by_type), flat + (2 * 270 - boardHeight - height) / 100 + 0.15 + 1.2, 0.02); // the spare at the lamp and in the board
  await undo();
  await undo();
});

test('columns are passed round, and sockets back to back are not joined inside the wall', async () => {
  await call('add_pillar', { point: at(950, 300), width: 40, height: 40 });
  const pair = [await place('socket', 715, 250), await place('socket', 1085, 300)], isColumn = ({ x, y }) => x > 930 && x < 970 && y > 280 && y < 320;
  await draw({ way: 'ceiling', routes: [{ key: 'r', type: 'wire_3_25', from: shield, to: pair, scheme: 'chain' }] });
  for (const { points, segments } of await lines()) {
    const placed = new Map(points.map(({ id, point }) => [id, point]));
    for (const [p, q] of segments.map(pair => pair.map(id => placed.get(id)))) for (let t = 0; t <= 1; t += 0.05) assert(!isColumn({ x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t }));
  }
  await undo();
  for (let i = 0; i < 3; i++) await undo();
  // On both faces of the partition between the living room and the bathroom, 1 m apart along it.
  const back = await place('socket', 515, 300), { routes: [{ holes_in_walls: holes }] } = await draw({ way: 'ceiling', routes: [{ key: 'r', type: 'wire_3_25', to: [living[2], back], scheme: 'chain' }] }, { preview: true });
  assert(holes.some(({ x }) => Math.abs(x - 500) < 1), 'the hole is reported');
  await undo();
});

test('two switches in one frame get one cable, and lamps of both hang there', async () => {
  const frame = await place('light_switch', 590, 465, { posts: ['light_switch', 'light_switch'] }), [post, other] = (await call('get_objects', { collection: 'items', ids: [frame] })).objects[0].socket_group.map(({ id }) => `${frame}|s|${id}`);
  const lights = [{ switches: [post], lamps: [lamps[0]] }, { switches: [other], lamps: [lamps[1]] }];
  for (const to of [[frame, ...lamps.slice(0, 2)], [post, other, ...lamps.slice(0, 2)]]) {
    const { routes: [{ order }] } = await draw({ lights, routes: [{ key: 'l', type: 'wire_3_15', to, scheme: 'star' }] });
    const cables = await lines();
    assert.deepEqual([order.length, cables.length], [3, 1], 'one cable from the board, and both lamps on it');
    await undo();
  }
  await undo();
});

test('a cable from a new box lies on the ceiling and does not look for a doorway', async () => {
  const far = await place('socket', 485, 120), { boxes, routes: [{ way, holes_in_walls: holes }] } = await draw({ way: 'floor', avoid: [], routes: [{ key: 'r', type: 'wire_3_25', to: [living[2], far, bath], scheme: 'boxes' }] });
  const [box] = Object.values(boxes), drawn = await lines(), toBath = drawn.find(({ points }) => points.some(({ id }) => id.startsWith(bath)));
  assert(toBath.points.some(({ id }) => id === box), 'the bathroom hangs on the box');
  assert(way === 'ceiling' && holes.some(({ x }) => Math.abs(x - 500) < 1), JSON.stringify([way, holes]));
  await undo();
  await undo();
});

test('a route that meets a cable to a lamp cannot stay on the floor', async () => {
  const mixed = { routes: [{ key: 'r', type: 'wire_3_15', to: [switches[1]], scheme: 'star' }], cables: [{ key: 'own', type: 'wire_3_15', path: [{ id: switches[1] }, { id: lamps[1] }] }] };
  await refused(() => draw(mixed), new RegExp(`Route "r" was found along the floor.*"${lamps[1]}" at the ceiling`));
  assert.equal((await draw({ ...mixed, way: 'ceiling' })).routes[0].way, 'ceiling');
  await undo();
});

test('the board of the first cable decides between floor and ceiling, before anything is drawn', async () => {
  const second = await place('electric_shield_internal', 600, 585);
  await editor.page.evaluate(id => { ITEMS[id].props.electric_direction = { value: '2' }; project.localSave(); }, second); // in the menu of the board
  await call('get_overview');
  const from = (id, type) => call('draw_wiring', { routes: [{ key: 'r', type, from: id, to: [kitchen[0]], scheme: 'star' }], preview: true });
  assert.deepEqual([(await from(second, 'wire_3_25')).routes[0].way, (await from(shield, 'wire_3_25')).routes[0].way, (await from(second, 'wire_3_15')).routes[0].way], ['ceiling', 'floor', 'floor']);
  await call('delete_objects', { collection: 'items', ids: [second] });
});

test('a box between two sockets keeps their cable out of the wall', async () => {
  const box = await place('electric_box_wall', 115, 250), pair = { routes: [{ key: 'r', type: 'wire_3_25', from: shield, to: living.slice(0, 2), scheme: 'chain' }] };
  const { cables: [{ id }], metres_by_type: metres } = await draw(pair);
  assert.equal(await editor.page.evaluate(([id, box]) => boards.reached(CABLES_SOCKET[id]).has(box), [id, box]), false);
  await undo();
  assert.equal(sum((await draw(pair, { preview: true, in_walls: false })).metres_by_type), sum(metres));
  await undo();
});

test('a box on the other face of the wall leaves the cable in it', async () => {
  const pair = { routes: [{ key: 'r', type: 'wire_3_25', from: shield, to: [living[2], await place('socket', 485, 330)], scheme: 'chain' }] };
  const was = sum((await draw(pair, { preview: true })).metres_by_type), behind = await place('electric_box_wall', 515, 265);
  assert(was < sum((await draw(pair, { preview: true, in_walls: false })).metres_by_type), 'it goes in the wall');
  assert.equal(sum((await draw(pair, { preview: true })).metres_by_type), was);
  assert(behind);
  await undo();
  await undo();
});

test('a cable to a fan, a strip of light or a box on a loose end lies under the ceiling', async () => {
  const fan = await place('fan_channel', 300, 200), { routes: [{ way }] } = await draw({ routes: [{ key: 'r', type: 'wire_3_15', to: [fan], scheme: 'star' }] }, { preview: true });
  assert.equal(way, 'ceiling');
  await undo();

  const strip = (await call('connect', { type: 'led_strip', path: [at(300, 200), at(400, 200)] })).created.led_strips[0];
  const [toStrip] = (await call('connect', { type: 'wire_3_15', path: [{ id: switches[2] }, { id: strip }] })).created.cables_socket, more = { routes: [{ key: 'r', type: 'wire_3_15', to: [switches[2]], scheme: 'star' }], may_extend: [toStrip] };
  await refused(() => draw(more), new RegExp(`Route "r" was found along the floor.*"${strip}.*at the ceiling`));
  assert.equal((await draw({ ...more, way: 'ceiling' }, { preview: true })).routes[0].way, 'ceiling');
  await undo();
  await undo();

  const [loose] = (await call('connect', { type: 'wire_3_25', path: [{ id: living[0] }, at(300, 300)] })).created.cables_socket;
  const boxed = { boxes: [{ key: 'b', name: 'electric_box', ...at(300, 300) }], may_extend: [loose], routes: [{ key: 'r', type: 'wire_3_25', to: [living[0]], scheme: 'star' }] };
  await refused(() => draw(boxed), /Route "r" was found along the floor.*at the ceiling/);
  await undo();
});

test('a chain through a low box lies on the floor up to it, and under the ceiling behind it', async () => {
  const box = await place('electric_box_wall', 485, 300), fan = await place('fan_channel', 600, 300);
  await call('set_devices', { changes: [{ ids: [box], height: 60 }] });
  const { routes: [{ way, holes_in_walls: holes }] } = await draw({ avoid: [], routes: [{ key: 'r', type: 'wire_3_15', to: [box, fan], scheme: 'chain' }] });
  assert.equal(way, 'both');
  assert(holes.length === 1 && Math.abs(holes[0].x - 500) < 1, JSON.stringify(holes));
  for (let i = 0; i < 4; i++) await undo();
});

test('without a new board the old one decides, and without any board only what lies on the ceiling anyway goes there', async () => {
  await call('delete_objects', { collection: 'items', ids: [shield] });
  const box = await place('electric_box', 600, 525), up = { way: 'ceiling', routes: [{ key: 'r', type: 'wire_3_15', from: box, to: [lamps[1]], scheme: 'star' }] };
  assert.equal((await call('draw_wiring', { ...up, preview: true })).routes[0].way, 'ceiling');
  const side = { way: 'ceiling', routes: [{ key: 'r', type: 'wire_3_25', from: living[0], to: [living[1]], scheme: 'chain' }], preview: true };
  close(sum((await call('draw_wiring', side)).metres_by_type), 1.3, 0.02); // 1 m in the wall and two spare ends
  await refused(() => call('draw_wiring', { ...side, in_walls: false }), /Without the symbol of a board/);
  const third = await place('socket', 115, 400);
  const row = { ...side, routes: [{ key: 'r', type: 'wire_3_25', from: third, to: living.slice(0, 2), scheme: 'chain' }] };
  close(sum((await call('draw_wiring', row)).metres_by_type), sum((await call('draw_wiring', { ...row, way: 'floor' })).metres_by_type), 0.001);
  await undo();
  await undo();

  const { ids: [old] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(180, 465) }] });
  const { ids: [another] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(600, 585) }] });
  await refused(() => call('set_devices', { changes: [{ ids: [another], wiring: 'ceiling' }] }), new RegExp(`as board "${old}" says`));
  await undo();
  await editor.page.evaluate(id => { ITEMS[id].props.electric_direction = { value: '2' }; project.localSave(); }, old); // in the menu of the board
  await call('get_overview');
  const { routes: [{ way }] } = await call('draw_wiring', { routes: [{ key: 'r', type: 'wire_3_25', from: old, to: [kitchen[0]], scheme: 'star' }] });
  assert.equal(way, 'ceiling');
  await undo();
  await call('history', { direction: 'undo', users_step: true }); // the menu
  await undo();
  await undo();
  assert((await call('get_objects', { collection: 'items', ids: [shield] })).objects[0], 'the board is back');
});

test('a crossover switch stays between the others, in a frame with another switch too', async () => {
  const frame = await place('light_switch', 215, 465, { posts: ['light_switch_cross'] }), [, cross] = (await call('get_objects', { collection: 'items', ids: [frame] })).objects[0].socket_group.map(({ id }) => `${frame}|s|${id}`);
  for (const scheme of ['star', 'chain']) {
    const { routes: [{ order }] } = await draw({ lights: [{ switches: [switches[0], cross, switches[1]], lamps: [lamps[1]] }], routes: [{ key: 'l', type: 'wire_3_15', to: [frame, switches[0], switches[1], lamps[1]], scheme }] }, { preview: true });
    const places = order.map(id => id.split('|s|')[0]);
    assert.equal(places.indexOf(frame), 1, `${scheme} ${places}`);
  }
  await undo();
});

test('under the ceiling a cable goes through a doorway up to it, but not through glass', async () => {
  const [wall] = (await call('add_walls', { walls: [{ p1: at(970, 450), p2: at(970, 600) }] })).ids, far = await place('socket', 1085, 520);
  for (const [type, isFree, height = 270] of [['doorway', true], ['doorway', false, 269.5], ['door_glass', false], ['french_window', false]]) {
    await call('add_opening', { type, wall, distance: 75, width: 60, height });
    const { routes: [{ holes_in_walls: holes }] } = await draw({ way: 'ceiling', routes: [{ key: 'r', type: 'wire_3_25', to: [far], scheme: 'star' }] }, { preview: true });
    assert(isFree ? !holes.length : holes.length && holes.every(({ x, y }) => Math.abs(x - 970) > 1 || Math.abs(y - 530) >= 40), `${type} ${JSON.stringify(holes)}`);
    await undo();
  }
  await undo();
  await undo();
});

test('a glass door lets a cable through at the floor, a window with a sill does not', async () => {
  const [wall] = (await call('add_walls', { walls: [{ p1: at(970, 450), p2: at(970, 600) }] })).ids, far = await place('socket', 1085, 520), route = { routes: [{ key: 'r', type: 'wire_3_25', to: [far], scheme: 'star' }] };
  for (const [floor_height, holes] of [[0, 0], [40, 1]]) {
    await call('add_opening', { type: 'french_window', wall, distance: 75, width: 90, height: 200, floor_height });
    const seen = await draw(route, { preview: true });
    assert.deepEqual([seen.routes[0].way, seen.routes[0].holes_in_walls.length, (seen.notices || []).filter(text => /through a wall at the floor/.test(text)).length], ['floor', holes, holes], `sill ${floor_height}`);
    await undo();
  }
  await undo();
  await undo();
});

test('cables go round risers, and a chain comes through the wall to a socket beside one', async () => {
  const route = { key: 'r', type: 'wire_3_25', to: kitchen, scheme: 'chain' }, drawn = (more, settings) => draw({ way: 'ceiling', routes: [{ ...route, ...more }], lines: [{ name: 'Розетки', cables: ['r'] }], ...settings });
  const told = ({ findings }) => findings.filter(({ rule }) => /^(pipe|air)/.test(rule)).map(({ rule }) => rule), orderOf = ({ routes: [{ order }] }) => order.map(id => kitchen.indexOf(id.split('|s|')[0]));
  // How near the cables come to the riser on the plan, and whether one of them lies in the wall behind it.
  const measure = id => page.evaluate(id => {
    const stretches = Object.values(CABLES_SOCKET).flatMap(line => line.vertexes.flatMap(one => line.getConnectedVertexes(one.id).map(other => [one.point, line.vertexes.find(vertex => vertex.id === other).point])));
    return { gap: Math.min(...stretches.map(ends => cableRoutes.gapTo(ITEMS[id].polygon, ...ends))), isInWall: stretches.flat().some(({ x }) => x > 1095) };
  }, id);
  const during = async (more, settings, id) => { const reply = await drawn(more, settings), found = { told: told(reply), order: orderOf(reply), ...(id && await measure(id)) }; await undo(); return found; };
  assert.deepEqual(await during(), { told: [], order: [1, 0] });
  // 31 cm from the lower socket, in the wall or before it: there the cable must not run down the wall.
  await place('gas_pipe', 1101, 385);
  assert.deepEqual((await during()).order, [0, 1]);
  await undo();
  let pipe = await place('gas_pipe', 1085, 385);
  assert.deepEqual([await during(), (await during({}, { in_walls: false })).told.includes('pipe_beside'), (await during({ scheme: 'star' })).told.includes('pipe_beside')], [{ told: ['pipe_sleeve'], order: [0, 1] }, true, true]);
  assert.deepEqual((await during({}, { in_walls: false })).order, [1, 0], 'without a way through the wall the chain makes no detour for it');
  const loose = await call('draw_wiring', { way: 'ceiling', routes: [{ ...route, from: shield, scheme: 'star' }], preview: true });
  assert.equal(loose.notices.length, 1, JSON.stringify(loose.notices));
  assert.match(loose.notices[0], new RegExp(`^Cable "r" runs down the wall to "${kitchen[1]}.*" 3\\d(\\.\\d+)? cm from the riser "${pipe}", and ПУЕ:2026, 2\\.1\\.79 asks for 40 cm`));
  // Each clause is told. In the wall nobody knows how near it is.
  const about = async (path, more) => { const { notices = [], findings } = await call('draw_wiring', { cables: [{ key: 'own', type: 'wire_3_25', path }], preview: true, ...more }); return { notices: notices.filter(text => text.includes(pipe)), ...(findings && { told: told({ findings }) }) }; };
  const near = await about([{ id: shield }, at(900, 525), at(900, 385), at(1075, 385), { id: kitchen[1] }], { way: 'ceiling' });
  assert.deepEqual(near.notices.map(text => text.match(/runs down|passes|2\.1\.7\d asks for \d+/g)), [['runs down', '2.1.79 asks for 40'], ['passes', '2.1.77 asks for 10']]);
  // A junction box gives its line to a cable, also in a call that names no board and so has no findings.
  const fed = await draw({ way: 'ceiling', boxes: [{ key: 'box', x: 1095, y: 250 }], cables: [{ key: 'feed', type: 'wire_3_25', path: [{ id: shield }, at(900, 525), at(900, 250), { id: 'box' }] }], lines: [{ name: 'Розетки', cables: ['feed'] }] });
  const branch = [{ id: fed.boxes.box }, at(1075, 250), at(1075, 300), { id: kitchen[1] }], [silent, named] = [await about(branch), await about(branch, { board: { id: fed.board } })];
  assert.deepEqual([silent.notices.length, silent.told, named.notices.length, named.told.includes('pipe_beside')], [1, undefined, 0, true]);
  assert.match(silent.notices[0], /runs down the wall to/);
  await undo();
  await undo();
  pipe = await place('gas_pipe', 1085, 275);
  assert.match((await about([{ id: kitchen[0] }, at(1097, 275), { id: kitchen[1] }])).notices.join(), /^Cable "own" lies in the wall beside the riser "[^"]*"\. How deep is not on the plan, and ПУЕ:2026, 2\.1\.77 asks for 10 cm between them\.$/);
  await undo();
  // Between the two it shuts the way through the wall, also when it stands in the wall, and so does a duct. All are passed in the room.
  for (const [name, x, least] of [['gas_pipe', 1085, 10], ['gas_pipe', 1101, 10], ['air', 1080, 5]]) {
    pipe = await place(name, x, 275);
    for (const way of ['ceiling', 'floor']) {
      const found = await during({}, { way }, pipe);
      assert(found.gap >= least - 0.1 && !found.isInWall && !found.told.some(rule => ['pipe_across', 'pipe_beside', 'air_duct'].includes(rule)), `${name} at ${x} ${way}: ${JSON.stringify(found)}`);
    }
    await undo();
  }
  // What the user draws is checked too.
  const duct = await place('air', 900, 300), own = { cables: [{ key: 'own', type: 'wire_3_25', path: [{ id: shield }, at(900, 525), at(900, 200), { id: kitchen[0] }] }] };
  assert(told(await draw({ ...own, way: 'ceiling', lines: [{ name: 'Розетки', cables: ['own'] }] }, { preview: true })).includes('air_duct'));
  assert((await call('draw_wiring', { ...own, way: 'ceiling', preview: true })).notices.some(text => text.startsWith(`Cable "own" goes through the air duct "${duct}"`)));
  await undo();
});

test('mistakes name the route', async () => {
  const route = { key: 'r', type: 'wire_3_25', to: [living[0]], scheme: 'star' };
  for (const [args, message] of [
    [{ board: undefined, routes: [route] }, /Route "r": give "from"/],
    [{ routes: [{ ...route, to: ['none'] }] }, /Route "r": No object "none"/],
    [{ routes: [{ ...route, to: [living[0], living[0]] }] }, /Route "r": .* is there twice/],
    [{ routes: [{ ...route, type: 'cable' }] }, /"cable" is not a cable of the sheet/],
    [{ routes: [route, { ...route, key: 'other', scheme: 'chain' }] }, /loop|would join/],
    [{ routes: [route], avoid: ['none'] }, /none/],
  ]) await refused(() => draw(args), message);
});
