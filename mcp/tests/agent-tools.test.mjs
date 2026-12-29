// Commands for what an electrician does most: set_devices, edit_line, export_document and quantities by room.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { at, connected, saved, startEditor } from './harness.mjs';

const editor = await startEditor(), { call } = editor;
after(editor.close);
let page, room, walls, shield, box, frame, single, far, sofa, light, boardLine, board;
const place = async (name, x, y, more) => (await call('add_items', { items: [{ name, ...at(x, y), ...more }] })).ids[0];
const record = async (id, collection = 'items') => (await call('get_objects', { collection, ids: [id] })).objects[0];
const lines = async (collection = 'cables_socket') => (await call('list_objects', { collection })).objects;
const post = async (id, number = 0) => (await call('list_objects', { collection: 'items' })).objects.find(one => one.id === id).posts[number].id;
const revision = async () => (await call('get_overview')).revision;
const set = (ids, settings) => call('set_devices', { changes: [{ ids: [ids].flat(), ...settings }] });
const edit = (id, args, collection = 'cables_socket') => call('edit_line', { collection, id, ...args });
const seen = async id => {
  const { walls } = (await call('get_wall_elevations', { room })).rooms[0], wall = walls.find(({ devices }) => devices.some(one => one.id === id));
  return { wall: wall.number, length: wall.length, ...wall.devices.find(one => one.id === id) };
};
async function refused(work, message) {
  const was = await revision();
  await assert.rejects(work(), message);
  assert.equal(await revision(), was, 'nothing has changed');
}
const wire = (...path) => call('connect', { type: 'wire_3_25', path: path.map(end => typeof end === 'string' ? { id: end } : end) }).then(({ created }) => created.cables_socket?.[0]);
const clear = async () => call('delete_objects', { collection: 'cables_socket', ids: (await lines()).map(({ id }) => id) });
const joins = (line, a, b) => line.segments.some(pair => pair.includes(a) && pair.includes(b));

before(async () => {
  page = await editor.openPage();
  await assert.rejects(call('export_document', { document: 'plan_pdf' }), /no walls yet/);
  walls = await editor.addRoom(200, 200, 900, 700);
  room = (await call('get_overview')).rooms[0].id;
  shield = await place('electric_shield_internal', 215, 400);
  frame = await place('socket', 885, 300, { posts: ['socket'] });
  single = await place('socket', 885, 600);
  far = await place('socket', 500, 690);
  light = await place('light_switch', 700, 690);
  box = await place('electric_box_wall', 500, 215);
  sofa = await place('sofa', 400, 600);
  ({ board } = await call('set_board', { name: 'ЩО-1', item: shield }));
});

test('height, model, colour and shutters of several devices at once', async () => {
  await page.evaluate(() => { fixture_settings.class_names.premium = 'Zenit'; });
  await revision(); // the project has changed, and the harness has to know
  await set([frame, single], { height: 95, model: 'premium', color: 'graphite', shutters: false });
  for (const id of [frame, single]) {
    const { over_floor, fixture_class, fixture_color, fixture_shutters } = await record(id);
    assert.deepEqual([over_floor.value, fixture_class, fixture_color, fixture_shutters],
      [95, { value: 'premium', title: 'Zenit' }, { value: 'graphite', title: 'Графит' }, { value: 'without_shutters', title: 'Без шторок' }]);
  }
  await set(light, { color: 'steel' });
  assert.equal((await record(light)).fixture_shutters, undefined);
  const { sockets } = (await call('get_quantities')).equipment;
  assert.equal(sockets['Розетка, Zenit, Графит, Без шторок'], 3);
  assert.equal((await page.locator('#equipment_panel').textContent()).includes('Zenit'), true, 'the list on the screen is new too');
  assert.equal((await set(frame, { height: 30 })).updated.items.length, 1);
  assert.equal((await record(frame)).fixture_color.value, 'graphite');
});

test('a device counted from the ceiling follows it', async () => {
  await set(box, { below_ceiling: 25 });
  assert.equal((await record(box)).over_floor.value, 245);
  await call('set_ceiling_height', { height: 300 });
  assert.equal((await record(box)).over_floor.value, 275);
  await set(box, { height: 240 });
  await call('set_ceiling_height', { height: 270 });
  assert.deepEqual([(await record(box)).over_floor.value, (await record(box)).over_floor.from_ceiling], [240, undefined]);
  await set(box, { below_ceiling: 30 });
  await set(box, { height: 240 }); // where it is already, but from now on fixed
  await call('set_ceiling_height', { height: 300 });
  assert.equal((await record(box)).over_floor.value, 240);
  await call('set_ceiling_height', { height: 270 });
});

test('a height on the reveal of a window is counted from the floor too', async () => {
  const { id: hole } = await call('add_opening', { wall: walls[0], type: 'window', distance: 350, width: 120, height: 150, floor_height: 85 });
  const id = await place('socket', 600, 215);
  // Only the user can put it there, with the mouse.
  await page.evaluate(([id, hole, wall]) => {
    Object.assign(ITEMS[id].props, { slope_side: 'l1', hole_group: 'windows', id_hole: hole, id_wall: wall });
    agentBridge.restore(agentBridge.copy());
    project.localSave();
  }, [id, hole, walls[0]]);
  await call('get_overview');
  await set(id, { height: 100 });
  assert.equal((await record(id)).over_floor.value, 15);
  await refused(() => set(id, { height: 50 }), /its sill is 85 cm/);
  await refused(() => set(id, { below_ceiling: 50 }), /does not hang on a wall/);
  await call('delete_objects', { collection: 'items', ids: [id] });
  await call('delete_objects', { collection: 'openings', ids: [hole] });
});

test('the colours and models are those of the menus', async () => {
  const { model, color } = (await editor.client.listTools()).tools.find(({ name }) => name === 'set_devices').inputSchema.properties.changes.items.properties;
  assert.deepEqual(await page.evaluate(() => [fixture_options.classes, fixture_options.colorOptions].map(list => list.map(({ value }) => value))), [model.enum, color.enum]);
});

test('a device moves along its own wall, also next to a corner, and takes its cable with it', async () => {
  const cable = await wire(shield, at(500, 400), await post(single)), was = await seen(single);
  const { angle } = await record(single);
  for (const from_left of [100, 7, was.length - 7]) {
    await set(single, { from_left });
    const now = await seen(single);
    assert.deepEqual([now.wall, now.from_left, now.height], [was.wall, from_left, was.height]);
    const { pc, projection, angle: turned } = await record(single);
    assert.deepEqual([turned, projection.x - pc.x, projection.y - pc.y], [angle, 7, 0], 'the same side and distance from the wall');
  }
  await set(single, { from_left: was.from_left, height: 30 });
  assert.deepEqual((await lines()).find(({ id }) => id === cable).points.find(({ type }) => type === 'electrospot').point, (({ pc }) => ({ x: pc.x, y: pc.y }))(await record(single)));
  const place0 = await seen(shield), depth = async () => { const { pc, projection } = await record(shield); return [projection.x - pc.x, projection.y - pc.y].map(value => +value.toFixed(2)); }, into = await depth();
  await set(shield, { from_left: place0.from_left + 40 });
  assert.deepEqual([(await seen(shield)).wall, (await seen(shield)).from_left, await depth()], [place0.wall, place0.from_left + 40, into]);
  await set(shield, { from_left: place0.from_left });
  // Its caption goes with it.
  const caption = async () => { const { p, pc } = (await call('list_objects', { collection: 'comments' })).objects.length ? await page.evaluate(id => { const { p, pc } = Object.values(COMMENTS).find(one => one.id_item === id); return { p, pc }; }, shield) : {}; return [p.x, p.y, pc.x, pc.y].map(value => +value.toFixed(2)); };
  const [first, centre] = [await caption(), (await record(shield)).pc];
  await set(shield, { from_left: place0.from_left + 40 });
  const [second, moved] = [await caption(), (await record(shield)).pc], step = [moved.x - centre.x, moved.y - centre.y];
  assert.deepEqual(second.map((value, i) => +(value - first[i]).toFixed(1)), [...step, ...step].map(value => +value.toFixed(1)));
  await set(shield, { from_left: place0.from_left });
  await refused(() => set(single, { from_left: 3 }), /14 cm wide.*from 7 to 483/);
  await refused(() => set(single, { from_left: 484 }), /from 7 to 483/);
  await refused(() => set([single, frame], { from_left: 100 }), /one device/);
  await refused(() => set(sofa, { from_left: 100 }), /not on the elevations/);
  await refused(() => call('set_devices', { changes: [150, 200].map(from_left => ({ ids: [single], from_left })) }), /gets "from_left" twice/);
  // A partition that ends just before this wall leaves no room for it, and the original plan has walls of its own.
  const { ids: partition } = await call('add_walls', { stage: 'new', walls: [{ p1: at(700, 450), p2: at(885, 450) }] });
  await refused(() => set(single, { from_left: 245 }), /would go through another wall/);
  await call('delete_objects', { collection: 'walls', ids: partition });
  await set(single, { from_left: 245 });
  await set(single, { from_left: was.from_left });
  const { ids: [old] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(885, 600) }] });
  await call('show_sheet', { sheet: 'sockets' });
  await refused(() => set(old, { from_left: 100 }), /belongs to the original plan|not on the elevations/);
  await call('delete_objects', { collection: 'items', ids: [old] });
  await call('delete_objects', { collection: 'cables_socket', ids: [cable] });
});

test('the wiring of a board along the ceiling changes the lengths', async () => {
  const cable = await wire(shield, at(500, 400), await post(far));
  const length = async () => (await call('get_quantities')).lines.find(({ type }) => type === 'wire_3_25').length_with_lifting_m, low = await length();
  await set(shield, { wiring: 'ceiling' });
  assert.deepEqual((await record(shield)).electric_direction, { value: '2', title: 'Разводка по потолку' });
  const high = await length();
  assert(high > low, `${high} > ${low}`);
  await set(shield, { wiring: 'floor' });
  assert.equal(await length(), low);
  // One board decides for the whole plan.
  const second = await place('electric_shield', 600, 690);
  await refused(() => set(second, { wiring: 'ceiling' }), new RegExp(`as board "${shield}" says`));
  await call('delete_objects', { collection: 'cables_socket', ids: [cable] });
  await refused(() => set(second, { wiring: 'ceiling' }), new RegExp(`as board "${shield}" says`));
  await call('delete_objects', { collection: 'items', ids: [second] });
});

test('set_devices says what a device does not have', async () => {
  await refused(() => set(frame, {}), /Nothing to change/);
  await refused(() => set(frame, { height: 90, below_ceiling: 20 }), /either "height" or "below_ceiling"/);
  await refused(async () => set(await post(frame), { height: 90 }), new RegExp(`belong to the whole frame: use "${frame}"`));
  await refused(() => set(sofa, { color: 'steel' }), /no model or colour/);
  await refused(() => set(light, { shutters: true }), /no shutters/);
  await refused(() => set(frame, { wiring: 'ceiling' }), /is not a board/);
  await refused(() => set(frame, { height: 280 }), /above the ceiling/);
  await refused(() => set(frame, { below_ceiling: 280 }), /under the floor/);
  await refused(() => set(sofa, { height: 20 }), /no mounting height/);
  const heater = await place('electro_convector', 700, 400);
  await refused(() => set(heater, { below_ceiling: 20 }), /does not hang on a wall/);
  await call('delete_objects', { collection: 'items', ids: [heater] });
  await refused(() => set(frame, { color: 'pink' }), /must be one of/);
  await refused(() => call('set_devices', { changes: [{ ids: [frame], height: 50 }, { ids: ['nobody'], height: 50 }] }), /No "nobody"/);
});

test('the end of a cable goes to another device, and the cable stays in its line of the board', async () => {
  const [one, two, other] = [await post(frame), await post(frame, 1), await post(single)];
  const id = await wire(shield, at(500, 400), one), bend = (await lines())[0].points.find(({ type }) => type === 'node').id;
  ([boardLine] = (await call('set_board_lines', { board, lines: [{ name: 'Розетки', cables: [id] }] })).lines);
  const inBoard = async () => (await call('get_boards')).boards[0].lines[0].cables.map(cable => cable.id);
  const before = await revision();
  for (const [from, to] of [[one, two], [two, other]]) { // the neighbour in the frame is 7 cm away
    const { lines: [now] } = await edit(id, { action: 'reconnect', segment: [bend, from], to: { id: to } });
    assert(joins(now, bend, to) && joins(now, bend, shield) && now.points.length === 3, JSON.stringify(now));
    assert.deepEqual(await inBoard(), [now.id]);
  }
  assert.equal(JSON.stringify(await record(frame)).includes(id), false, 'the first device has let the cable go');
  await call('history', { direction: 'undo' });
  await call('history', { direction: 'undo' });
  assert.equal(await revision(), before);

  const { lines: [loose] } = await edit(id, { action: 'reconnect', segment: [bend, one], to: at(600, 520) });
  const end = loose.points.find(({ type, id: point }) => type === 'node' && point !== bend);
  assert.deepEqual(end.point, { x: 600, y: 520 });
  const { lines: [back] } = await edit(loose.id, { action: 'reconnect', segment: [bend, end.id], to: { id: one } });
  assert(joins(back, bend, one));
  // A box takes a cable on its outline, on the side the cable comes from.
  const { lines: [boxed] } = await edit(back.id, { action: 'reconnect', segment: [bend, shield], to: { id: box } });
  const { vertexes } = await record(boxed.id, 'cables_socket');
  assert.equal(vertexes.find(vertex => vertex.id === box).pp[bend].i >= 0, true);
  const { lines: [again] } = await edit(boxed.id, { action: 'reconnect', segment: [bend, box], to: { id: shield } });
  assert.deepEqual([await inBoard(), again.points.length], [[again.id], 3]);
});

test('a line led to a device of another line joins it, unless that makes a loop', async () => {
  const [one, other, third] = [await post(frame), await post(single), await post(far)]; // the board feeds the first one
  const short = await wire(at(650, 650), other), loose = (await lines()).find(({ id }) => id === short).points.find(({ type }) => type === 'node').id;
  const { lines: [joined] } = await edit(short, { action: 'reconnect', segment: [other, loose], to: { id: one } });
  assert(joins(joined, other, one) && joined.points.length === 4, JSON.stringify(joined));
  assert.equal((await lines()).length, 1);
  await refused(() => edit(joined.id, { action: 'reconnect', segment: [one, other], to: { id: shield } }), new RegExp(`loop.*"${shield}" twice`));
  const second = await wire(shield, at(400, 600), third), bend = (await lines()).find(({ id }) => id === second).points.find(({ type }) => type === 'node').id;
  await refused(() => edit(second, { action: 'reconnect', segment: [bend, third], to: { id: one } }), new RegExp(`loop.*"${shield}" twice`));
  await refused(() => wire(third, at(700, 600), one), /loop/);
  await refused(() => wire(third, one), /loop/);
  // The mouse still draws such a loop. It must not stand in the way of other changes.
  await page.evaluate(ends => {
    window.tool = 'wire_3_25';
    const lining = manager_lining.get_all_lining().find(({ tools }) => tools.includes(tool));
    for (const end of ends) { mouse.end = { ...ITEMS[end.split('|')[0]].props.pc }; lining.mousedown(ITEMS[end.split('|')[0]], end); }
    lining.unselect_source_item();
    window.tool = 'none';
    project.localSave();
  }, [third, one]);
  await saved(page);
  assert.equal((await lines()).some(({ points }) => points.filter(({ id }) => id === shield).length === 2), true);
  // But no other loop may take its place.
  const ring = (await lines()).find(({ points }) => points.filter(({ id }) => id === shield).length === 2), closing = ring.segments.find(pair => pair.includes(shield) && pair.includes(third) || pair.includes(shield) && pair.includes(bend));
  await refused(() => edit(ring.id, { action: 'reconnect', segment: [closing.find(id => id !== shield), shield], to: { id: other } }), /loop|Cannot lead this line/);
  const apart = await wire(at(300, 300), at(400, 300)), { segments: [pair] } = (await lines()).find(({ id }) => id === apart);
  await edit(apart, { action: 'reconnect', segment: pair, to: at(400, 350) });
  await clear();
});

test('a cable is not cut off, joined or led in a ring by a wrong end', async () => {
  const [one, other, third] = [await post(frame), await post(single), await post(far)];
  // The end is led back to where the segment comes from.
  const id = await wire(one, at(600, 500), other), bend = (await lines())[0].points.find(({ type }) => type === 'node').id;
  await refused(() => edit(id, { action: 'reconnect', segment: [bend, other], to: { id: one } }), /joined already/);
  // A ring through three devices has none of them twice.
  await wire(other, third);
  await refused(() => wire(third, one), /loop/);
  await clear();
  // Cables of two lines of the board stay two cables, with one end or with both.
  const [left, right] = [await wire(at(300, 300), one), await wire(at(300, 600), other)], node = (await lines()).find(line => line.id === left).points.find(({ type }) => type === 'node');
  await call('set_board_lines', { board, lines: [{ name: 'Кухня', cables: [left] }, { name: 'Спальня', cables: [right] }] });
  await refused(() => edit(left, { action: 'reconnect', segment: [one, node.id], to: { id: other } }), /two lines of a board, .*"Кухня".*"Спальня"/);
  await refused(() => wire(one, other), /two lines of a board/);
  // A loose end that is there already changes nothing, and what the user has undone can still be redone.
  await call('add_note', { text: 'x', point: at(500, 500) });
  await saved(page);
  await call('history', { direction: 'undo' });
  const was = await revision();
  await edit(left, { action: 'reconnect', segment: [one, node.id], to: at(node.point.x, node.point.y) });
  assert.equal(await revision(), was);
  await call('history', { direction: 'redo' });
  const { lines: [moved] } = await edit(left, { action: 'reconnect', segment: [one, node.id], to: at(320, 320) });
  assert.deepEqual(moved.points.find(point => point.id === node.id).point, { x: 320, y: 320 });
  await clear();
  // The frame with one socket is named without its post, and the reply has the cable.
  const loose = await wire(at(300, 300), one), start = (await lines())[0].points.find(({ type }) => type === 'node').id;
  await wire(at(300, 600), other);
  const { lines: [joinedNow], lines_note } = await edit(loose, { action: 'reconnect', segment: [one, start], to: { id: single } });
  assert.deepEqual([joins(joinedNow, one, other), lines_note], [true, undefined]);
  await clear();
  // The reply leaves out a cable of another type between the same two points.
  await call('connect', { type: 'wire_earth_3_15', path: [{ id: shield }, { id: other }] });
  const own = await wire(shield, at(300, 300)), tail = (await lines()).find(line => line.id === own).points.find(({ type }) => type === 'node').id;
  assert.deepEqual((await edit(own, { action: 'reconnect', segment: [shield, tail], to: { id: single } })).lines.map(({ type }) => type), ['wire_3_25']);
  await clear();
  // Two sockets above each other are joined straight.
  const { from_left } = await seen(single), high = await place('socket', 886, 300);
  await set(high, { from_left: from_left + 6, height: 110 });
  const upright = await wire(other, at(700, 450), await post(high)), middle = (await lines())[0].points.find(({ type }) => type === 'node').id;
  const { lines: [direct] } = await edit(upright, { action: 'remove_bend', bend: middle });
  assert(joins(direct, other, await post(high)) && direct.points.length === 2, JSON.stringify(direct));
  await clear();
  await call('delete_objects', { collection: 'items', ids: [high] });
  // Without the bend its neighbours would be 5 cm apart.
  const sharp = await wire(at(300, 300), at(400, 300), at(300, 305)), tip = (await lines())[0].points.find(({ point }) => point.x === 400).id;
  await refused(() => edit(sharp, { action: 'remove_bend', bend: tip }), /at least 10 cm apart/);
  await clear();
});

test('one segment is removed, and both parts stay in their line of the board', async () => {
  const one = await post(frame), id = await wire(shield, at(400, 400), at(600, 400), one);
  await call('set_board_lines', { board, lines: [{ id: boardLine, cables: [id] }] });
  const [{ points }] = await lines(), [left, right] = [400, 600].map(x => points.find(({ point }) => point.x === x).id);
  const { lines: parts } = await edit(id, { action: 'remove_segment', segment: [right, left] });
  assert.equal(parts.length, 2);
  assert.deepEqual(parts.map(part => part.segments.length), [1, 1]);
  assert.deepEqual((await call('get_boards')).boards[0].lines[0].cables.map(cable => cable.id).sort(), parts.map(part => part.id).sort());
  const part = parts.find(({ points }) => points.some(point => point.id === one));
  const { lines: rest, lines_note, deleted } = await edit(part.id, { action: 'remove_segment', segment: part.segments[0] });
  assert.deepEqual([rest, deleted.cables_socket, /line is gone/.test(lines_note)], [[], [part.id], true]);
  await clear();
});

test('bends are added, moved and removed, and the lengths follow', async () => {
  const one = await post(frame), id = await wire(shield, one), [{ segments, length_m: straight }] = await lines();
  const { lines: [bent] } = await edit(id, { action: 'add_bend', segment: segments[0], to: at(500, 600) });
  const { id: bend, point } = bent.points.find(({ type }) => type === 'node');
  assert.deepEqual([bent.id, point, bent.segments.length, bent.length_m > straight], [id, { x: 500, y: 600 }, 2, true]);
  const { lines: [moved] } = await edit(id, { action: 'move_bend', bend, to: at(500, 500) });
  assert(moved.length_m < bent.length_m && moved.length_m > straight);
  await saved(page);
  await page.reload();
  await connected(page);
  assert.deepEqual((await lines())[0].points.find(point => point.id === bend).point, { x: 500, y: 500 });
  await refused(() => edit(id, { action: 'move_bend', bend, to: at(886, 296) }), /at least 10 cm apart/);
  await refused(() => edit(id, { action: 'add_bend', segment: [shield, bend], to: at(505, 500) }), /at least 10 cm apart/);
  await wire({ id: bend }, at(300, 600));
  await refused(() => edit(id, { action: 'remove_bend', bend }), /3 segments meet/);
  await call('history', { direction: 'undo' });
  const { lines: [flat] } = await edit(id, { action: 'remove_bend', bend });
  assert.deepEqual([flat.length_m, flat.points.length], [straight, 2]);
});

test('edit_line explains a wrong call', async () => {
  const [{ id, segments: [[a, b]] }] = await lines();
  await refused(() => edit(id, { action: 'reconnect', segment: [a, b] }), /takes "segment" and "to"/);
  await refused(() => edit(id, { action: 'remove_segment', segment: [a, b], to: at(1, 1) }), /takes "segment", not "to"/);
  await refused(() => edit(id, { action: 'remove_segment', segment: [a, 'nobody'] }), /has no segment .*Its segments: \[\[/);
  await refused(() => edit(id, { action: 'remove_segment', segment: [a, a] }), /has no segment/);
  await refused(() => edit(id, { action: 'remove_bend', bend: a }), /is not a bend of this line. It has none/);
  await refused(() => edit(id, { action: 'add_bend', segment: [a, b], to: { id: box } }), /takes a free point/);
  await refused(() => edit(id, { action: 'reconnect', segment: [a, b], to: { id: b } }), /ends at ".*" already/);
  await refused(() => edit(id, { action: 'reconnect', segment: [a, b], to: { id: sofa } }), /Cannot|No object/);
  await refused(() => edit(id, { action: 'reconnect', segment: [a, b], to: at(204, 403) }), /at least 10 cm apart/);
  await refused(() => edit('nobody', { action: 'remove_segment', segment: [a, b] }), /No "nobody" in cables_socket/);
  await refused(() => call('edit_line', { collection: 'cables', id, action: 'remove_segment', segment: [a, b] }), /must be one of/);
  const { lines: [loose] } = await edit(id, { action: 'reconnect', segment: [a, b], to: at(600, 500) });
  await refused(() => edit(loose.id, { action: 'remove_bend', bend: loose.points.find(({ type }) => type === 'node').id }), /is a loose end/);
  await call('show_sheet', { sheet: 'cables' });
  await page.uncheck('#wiring_sockets');
  await refused(async () => edit(loose.id, { action: 'reconnect', segment: loose.segments[0], to: { id: await post(far) } }), /has hidden lamps or sockets/);
  await page.check('#wiring_sockets');
});

test('pipes change their route too', async () => {
  await call('connect', { type: 'water_pipe', path: [at(300, 300), at(400, 300), at(400, 500)] });
  const [{ id, points }] = await lines('pipes'), [corner, end] = [points.find(({ point }) => point.x === 400 && point.y === 300).id, points.find(({ point }) => point.y === 500).id];
  const { lines: [now] } = await edit(id, { action: 'reconnect', segment: [corner, end], to: at(600, 300) }, 'pipes');
  assert.deepEqual([now.length_m, now.points.length], [3, 3]);
  const { lines: parts } = await edit(now.id, { action: 'remove_bend', bend: corner }, 'pipes');
  assert.deepEqual([parts[0].segments.length, parts[0].length_m], [1, 3]);
});

test('quantities of each room add up to those of the plan', async () => {
  const whole = await call('get_quantities');
  assert.equal(whole.rooms, undefined);
  await call('divide_room', { room, sheet: 'rooms', path: [at(450, 205), at(450, 695)] });
  const { rooms, items, equipment } = await call('get_quantities', { by_room: true });
  for (const { name, count } of items) assert.equal(rooms.flatMap(one => one.items).filter(one => one.name === name).reduce((sum, one) => sum + one.count, 0), count, name);
  for (const kind of ['sockets', 'switches']) {
    for (const [title, count] of Object.entries(equipment[kind])) assert.equal(rooms.reduce((sum, one) => sum + (one[kind][title] || 0), 0), count, title);
  }
  assert.equal(rooms.every(one => one.room === room), true);
  assert.equal(rooms.length, 2, 'the zones of a divided room are counted apart');
  // A zone without a name does not take that of its neighbour.
  const [{ zone }] = rooms;
  await page.evaluate(([room, zone]) => { ROOMS2[room].zones.find(({ id }) => id === zone).name = 'Кухня'; project.localSave(); }, [room, zone]);
  await call('get_overview');
  assert.deepEqual((await call('get_quantities', { by_room: true })).rooms.map(({ zone: id, name }) => [id, name]).sort(), rooms.map(({ zone: id }) => [id, id === zone ? 'Кухня' : '']).sort());
});

test('finished documents are saved next to the plans', async () => {
  const before = [await revision(), (await call('show_sheet', { sheet: 'sockets' })).sheet];
  const kinds = { plan_pdf: /^План .*\.pdf$/, board_pdf: /^ЩО-1 [\d-]+\.pdf$/, board_parts_pdf: /специфікація/, board_labels_pdf: /наліпки/, board_protocol_pdf: /вимірювання/, board_csv: /^ЩО-1 .*\.csv$/, equipment_csv: /\.csv$/ };
  await page.evaluate(() => { window.downloads = 0; HTMLAnchorElement.prototype.click = () => { downloads++; }; });
  for (const [document, name] of Object.entries(kinds)) {
    const { path, bytes } = await call('export_document', { document, ...(document.startsWith('board') && { board }) }), content = await readFile(path);
    assert.match(basename(path), name);
    assert.equal(content.length, bytes);
    if (document.endsWith('pdf')) assert.equal(content.subarray(0, 5).toString(), '%PDF-');
    else assert.match(content.toString(), document === 'board_csv' ? /^\ufeff"Раздел";.*"Розетки"/s : /^\ufeff"Раздел";"Наименование";"Количество"\r\n"Розетки"/);
  }
  assert.equal(await page.evaluate(() => downloads), 0, 'the browser downloads nothing');
  assert.deepEqual([await revision(), (await call('get_overview')).sheet], before);
  assert.equal(await page.locator('.boards_stage').count(), 0);
  await page.evaluate(() => saveAs(new Blob(['x']), 'x.plan'));
  assert.equal(await page.evaluate(() => downloads), 1, 'what the user saves goes to the user again');
});

test('a plan is printed in a tab in the background, and a failed one is not passed off as a document', async () => {
  // The browser wakes an interval of such a tab once a minute.
  await page.evaluate(() => { window.often = window.setInterval; window.setInterval = (work, ms, ...rest) => often(work, ms === 1000 ? 60000 : ms, ...rest); });
  await call('export_document', { document: 'plan_pdf', name: 'фон.pdf' });
  await page.evaluate(() => { window.setInterval = often; window.whole = print3; window.print3 = (...args) => { setTimeout(() => { throw new Error('test: a sheet is lost'); }); return whole(...args); }; });
  await assert.rejects(call('export_document', { document: 'plan_pdf', name: 'зламаний.pdf' }), /not complete/);
  await page.evaluate(() => { window.print3 = whole; });
  // The server takes no answers above 32 MB, and that is said at once.
  await page.evaluate(() => { window.file = planPrint.file; planPrint.file = async () => ({ name: 'x.pdf', file: new Blob([new Uint8Array(25 * 1024 * 1024)]) }); });
  await assert.rejects(call('export_document', { document: 'plan_pdf', name: 'великий.pdf' }), /takes 34 MB.*32 at most/);
  await page.evaluate(() => { planPrint.file = window.file; });
  assert.deepEqual(editor.errors.splice(0), ['test: a sheet is lost']);
  assert.equal((await readdir((await call('list_plan_files')).directory)).includes('зламаний.pdf'), false);
  await call('export_document', { document: 'plan_pdf', name: 'знову.pdf' });
});

test('a document does not take the place of another file', async () => {
  const { directory } = await call('list_plan_files'), name = 'щит.pdf', save = more => call('export_document', { document: 'board_pdf', board, name, ...more });
  await save();
  await assert.rejects(save(), /already exists/);
  await writeFile(join(directory, name), 'old');
  assert.equal((await readFile((await save({ overwrite: true })).path)).subarray(0, 5).toString(), '%PDF-');
  for (const wrong of ['щит.plan', '../щит.pdf', '.щит.pdf', 'щит.csv']) await assert.rejects(save({ name: wrong, overwrite: true }), /ends in \.pdf/);
  await page.evaluate(() => { window.prints = 0; window.printing = print3; window.print3 = (...args) => { prints++; return printing(...args); }; });
  await assert.rejects(call('export_document', { document: 'plan_pdf', name: 'план.csv' }), /ends in \.pdf/);
  assert.equal(await page.evaluate(() => prints), 0, 'a wrong name is refused before the long work');
  await assert.rejects(call('export_document', { document: 'board_pdf' }), /needs "board"/);
  await assert.rejects(call('export_document', { document: 'plan_pdf', board }), /Leave out "board"/);
  await assert.rejects(call('export_document', { document: 'board_pdf', board: 'nobody' }), /nobody/);
  const { board: empty } = await call('set_board', { name: '.Щит 2/1: гараж' });
  assert.match(basename((await call('export_document', { document: 'board_csv', board: empty })).path), /^Щит 2-1- гараж .*\.csv$/);
  await assert.rejects(call('export_document', { document: 'board_protocol_pdf', board: empty }), /no lines yet/);
  assert.deepEqual((await readdir(directory)).filter(file => file.endsWith('.tmp')), []);
});
