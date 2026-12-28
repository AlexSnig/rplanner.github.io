// Edits of walls and openings by agents: what hangs on a wall goes with it, rooms keep their names and finishes, and openings keep the limits of the editor.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, startEditor } from './harness.mjs';

const editor = await startEditor(), { call, refused } = editor;
after(editor.close);
let page, room, walls, devices, window;
const place = async (name, x, y, more) => (await call('add_items', { items: [{ name, ...at(x, y), ...more }] })).ids[0];
const record = async (id, collection = 'items') => (await call('get_objects', { collection, ids: [id] })).objects[0];
const change = changes => call('update_objects', { collection: 'walls', changes: Object.entries(changes).map(([i, set]) => ({ id: walls[i] ?? i, set })) });
const erase = (collection, ...ids) => call('delete_objects', { collection, ids });
const rooms = async () => (await call('get_overview')).rooms.map(({ id, name }) => [id, name]);
const seen = async () => (await call('get_wall_elevations')).rooms.flatMap(({ walls }) => walls).flatMap(({ devices }) => devices).map(({ id, from_left }) => [id, Math.round(from_left)]).sort();
const back = async () => { await call('history', { direction: 'undo' }); await call('get_overview'); };

before(async () => {
  page = await editor.openPage();
  walls = await editor.addRoom(200, 200, 900, 700);
  room = (await call('get_overview')).rooms[0].id;
  await call('set_room', { room, name: 'Кухня' });
  await call('set_finish', { room, type: 'laminate' });
  devices = [await place('socket', 500, 212), await place('electric_shield', 600, 212), await place('electric_box_wall', 700, 212), await place('bra', 800, 212), await place('socket', 888, 450)];
  ({ id: window } = await call('add_opening', { wall: walls[0], type: 'window', distance: 200, width: 120, height: 150, floor_height: 85 }));
});

test('a room keeps its name and its floor when its walls get another thickness', async () => {
  const floors = async () => (await record(room, 'rooms2')).floors.filter(({ exist }) => exist).map(({ cover }) => cover);
  for (const some of [[0], [0, 1], [0, 1, 2, 3]]) {
    await change(Object.fromEntries(some.map(i => [i, { depth: 20 }])));
    assert.deepEqual([await rooms(), await floors()], [[[room, 'Кухня']], ['laminate']], some.join());
    for (const i of some) assert.equal((await record(walls[i], 'walls')).depth, 20);
    assert.deepEqual((await seen()).map(([id]) => id), [...devices].sort(), 'every device is still on its wall');
    await back();
  }
  // The whole room at once: the editor would make a new one.
  const corners = [[250, 200], [950, 200], [950, 700], [250, 700]];
  await refused(() => change(Object.fromEntries(corners.map((from, i) => [i, { p1: at(...from), p2: at(...corners[(i + 1) % 4]) }]))), /\(Кухня\) would lose its name.*one wall at a time/);
});

test('devices go with their wall', async () => {
  const was = await seen(), places = async () => Promise.all(devices.map(async id => (await record(id)).pc)), before = await places();
  await change({ 0: { p1: at(200, 150), p2: at(900, 150) }, 1: { p1: at(900, 150) }, 3: { p2: at(200, 150) } });
  const now = await places();
  for (const i of [0, 1, 2, 3]) assert.deepEqual([now[i].x, now[i].y].map(Math.round), [before[i].x, before[i].y - 50].map(Math.round), String(i));
  assert.deepEqual(now[4], before[4], 'the wall only got longer');
  assert.deepEqual((await seen()).filter(([id]) => id !== devices[4]), was.filter(([id]) => id !== devices[4]));
  await back();
  for (const [depth, y] of [[30, 10], [12, 1]]) {
    await change({ 0: { depth } });
    assert.equal(Math.round((await record(devices[0])).pc.y - before[0].y), y, 'the face of the wall');
  }
  await back();
  await back();
  // A partition that turns takes its sockets along, on both sides.
  const { ids: [partition] } = await call('add_walls', { stage: 'new', walls: [{ p1: at(400, 500), p2: at(700, 500) }] });
  await call('show_sheet', { sheet: 'sockets' });
  await page.evaluate(([wall, id]) => {
    const { props } = ITEMS[id];
    Object.assign(props, { projection: { x: 500, y: 505 }, pc: { x: 500, y: 512 }, angle: 180 });
    agentBridge.restore(agentBridge.copy());
    project.localSave();
  }, [partition, devices[0]]);
  await call('get_overview');
  await change({ [partition]: { p2: at(400, 690) } });
  const { pc, angle } = await record(devices[0]);
  assert.deepEqual([pc.x, pc.y, angle].map(Math.round), [388, 600, 270]);
  await back();
  await call('history', { direction: 'undo', users_step: true });
  await call('get_overview');
  await erase('walls', partition);
});

test('a wall does not leave its devices behind', async () => {
  const { ids: [partition] } = await call('add_walls', { stage: 'new', walls: [{ p1: at(650, 205), p2: at(650, 695) }] }), socket = await place('socket', 660, 600);
  await refused(() => change({ [partition]: { p2: at(650, 500) } }), new RegExp(`would end before "${socket}"`));
  await refused(() => change({ [partition]: { p1: at(600, 205), p2: at(600, 695) } }), new RegExp(`"${devices[1]}" .*would not be on a wall`));
  await erase('items', socket);
  await erase('walls', partition);
  await call('set_room', { room: (await call('get_overview')).rooms[0].id, name: 'Кухня' });
});

test('devices on the reveal go with their window', async () => {
  const id = await place('socket', 420, 212);
  await page.evaluate(([id, hole, wall]) => {
    const { l1 } = WALLS[wall].holes[hole];
    Object.assign(ITEMS[id].props, { slope_side: 'l1', hole_group: 'windows', id_hole: hole, id_wall: wall, pc: { x: l1.x + 7, y: 198 }, projection: { x: l1.x, y: 198 } });
    agentBridge.restore(agentBridge.copy());
    project.localSave();
  }, [id, window, walls[0]]);
  await call('get_overview');
  const { pc, projection } = await record(id);
  for (const [set, move] of [[{ p1d: 250 }, 50], [{ width: 160 }, -20]]) {
    await change({ 0: { holes: { [window]: set } } });
    const now = await record(id);
    assert.deepEqual([now.pc.x - pc.x, now.projection.x - projection.x, now.pc.y - pc.y].map(Math.round), [move, move, 0], JSON.stringify(set));
    await back();
  }
  await refused(() => change({ 0: { depth: 30 } }), new RegExp(`"${id}" .*is on the reveal of opening "${window}"`));
  await erase('items', id);
});

test('openings keep the limits of the editor', async () => {
  const { id: block } = await call('add_opening', { wall: walls[2], type: 'window_balcony', distance: 150 }), { id: door } = await call('add_opening', { wall: walls[2], type: 'door', distance: 400 });
  const hole = id => record(walls[2], 'walls').then(({ holes }) => holes[id]), set = (id, fields) => change({ 2: { holes: { [id]: fields } } });
  for (const [id, fields, message] of [
    [block, { door_height: 269 }, /would end 279 cm above the floor/], [block, { floor_height: 80 }, /would end 305 cm above the floor/], [block, { door_width: 15 }, /"door_width" would be 15 cm. The editor allows 50 to 120/],
    [door, { width: 15, height: 5 }, /"width" would be 15 cm. The editor allows 50 to 600/], [door, { height: 90 }, /"height" would be 90 cm. The editor allows 100/],
    [door, { offset: 200 }, /at most 3 cm from the middle/], [door, { position: 'l', offset: 2 }, /"offset" is negative for the position "l"/], [door, { depth: 40 }, /cannot be thicker than its 10 cm wall/],
    [block, { opening: 'l-l', door_position: 'r' }, /"door_position" is the last letter/], [door, { casements: 2 }, /has no "casements"/], [window, { width: 100 }, /has no opening/]
  ]) await refused(() => set(id, fields).then(() => assert.fail(JSON.stringify(fields))), message);
  for (const patch of [false, 25, 'x', []]) await refused(() => change({ 2: { depth: 12, holes: { [door]: patch } } }), /is an object with the fields to change/);
  await refused(() => call('add_opening', { wall: walls[3], type: 'window_balcony', distance: 250, floor_height: 300 }), /"door_height" would be -30 cm/);
  await refused(() => call('add_opening', { wall: walls[3], type: 'door', distance: 250, width: 20 }), /"width" would be 20 cm/);
  // Fields that go together.
  await set(door, { position: 'c' });
  assert.equal((await hole(door)).offset, 0);
  await set(door, { position: 'l', casing: 0 });
  assert.deepEqual((({ offset, casing }) => [offset, casing])(await hole(door)), [-3, 0]);
  await set(block, { opening: 'r-r' });
  assert.equal((await hole(block)).door_position, 'r');
  // Openings that change places do not get in each other's way.
  const { id: other } = await call('add_opening', { wall: walls[2], type: 'door', distance: 500 });
  await change({ 2: { holes: { [door]: { p1d: 500 }, [other]: { p1d: 600 } } } });
  assert.deepEqual([(await hole(door)).p1d, (await hole(other)).p1d], [500, 600]);
  // Nor does the order of the fields matter: the block gets narrower, so the door fits beside it.
  await set(other, { p1d: 640 });
  const near = (await hole(block)).p1d + (await hole(block)).width / 2 + 30;
  for (const fields of [{ [door]: { p1d: near }, [block]: { window_width: 60 } }, { [block]: { window_width: 60 }, [door]: { p1d: near } }]) {
    await change({ 2: { holes: fields } });
    assert.deepEqual([(await hole(door)).p1d, (await hole(block)).width], [near, 60 + (await hole(block)).door_width]);
    await back();
  }
  await erase('openings', block, door, other);
});

test('near a corner a device goes to the nearest wall, wherever it comes from', async () => {
  const { x, y } = at(205, 215), moved = await place('socket', 212, 450), made = await place('socket', 205, 215);
  await call('update_objects', { collection: 'items', changes: [{ id: moved, set: { pc: { x, y } } }] });
  const [one, two] = [await record(moved), await record(made)];
  assert.deepEqual([one.pc, one.angle], [two.pc, two.angle]);
  await erase('items', moved, made);
});

test('a door does not stick out of its wall when the thickness changes', async () => {
  const { id: door } = await call('add_opening', { wall: walls[1], type: 'door', distance: 100 }), place = async () => (({ position, offset }) => [position, offset])((await record(walls[1], 'walls')).holes[door]);
  await change({ 1: { depth: 20 } });
  await change({ 1: { holes: { [door]: { position: 'l' } } } });
  assert.deepEqual(await place(), ['l', -8]);
  await change({ 1: { depth: 24 } });
  assert.deepEqual(await place(), ['l', -8], 'it still fits');
  const { notices } = await change({ 1: { depth: 12 } });
  assert.match(String(notices), new RegExp(`"${door}" stands in the middle`));
  assert.deepEqual(await place(), ['c', 0]);
  await change({ 1: { holes: { [door]: { position: 'r' } } } });
  assert.deepEqual(await place(), ['r', 4]);
  await change({ 1: { holes: { [door]: { depth: 10 } } } });
  assert.deepEqual(await place(), ['c', 0]);
  await change({ 1: { depth: 10, holes: { [door]: { depth: 4, position: 'l' } } } });
  assert.deepEqual(await place(), ['l', -3]);
  await erase('openings', door);
});

test('walls, beams and columns keep the sizes that the editor allows', async () => {
  const { id: beam } = await call('add_beam', { p1: at(210, 600), p2: at(890, 600) }), { id: pillar } = await call('add_pillar', { point: at(500, 500) }), { id: box } = await call('add_pillar', { type: 'gypsum_box', point: at(700, 500) });
  for (const [collection, id, set, message] of [
    ['walls', walls[0], { depth: 300 }, /"depth" .* would be 300 cm. The editor allows 5 to 100/], ['walls', walls[0], { depth: 2 }, /allows 5 to 100/], ['rigels', beam, { depth: 150 }, /allows 10 to 100/],
    ['rigels', beam, { height: 5 }, /allows 10 to 100/], ['pillars', pillar, { width: 5 }, /allows 10 to 2000/], ['pillars', box, { width: 900 }, /allows 10 to 500/]
  ]) await refused(() => call('update_objects', { collection, changes: [{ id, set }] }), message);
  await call('update_objects', { collection: 'pillars', changes: [{ id: pillar, set: { width: 900 } }] });
  await back();
  await erase('rigels', beam);
  await erase('pillars', pillar, box);
});
