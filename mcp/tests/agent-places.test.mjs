// Edits of openings and of devices in corners by agents: pairs of doors, the limits of the editor, and what fits between the walls.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, startEditor } from './harness.mjs';

const editor = await startEditor(), { call, refused } = editor;
after(editor.close);
let page, room, walls, window;
const place = async (name, x, y, more) => (await call('add_items', { items: [{ name, ...at(x, y), ...more }] })).ids[0];
const record = async (id, collection = 'items') => (await call('get_objects', { collection, ids: [id] })).objects[0];
const change = changes => call('update_objects', { collection: 'walls', changes: Object.entries(changes).map(([i, set]) => ({ id: walls[i] ?? i, set })) });
const erase = (collection, ...ids) => call('delete_objects', { collection, ids });
const back = async () => { await call('history', { direction: 'undo' }); await call('get_overview'); };

before(async () => {
  page = await editor.openPage();
  walls = await editor.addRoom(200, 200, 900, 700);
  room = (await call('get_overview')).rooms[0].id;
  await call('set_room', { room, name: 'Кухня' });
  await call('set_finish', { room, type: 'laminate' });
  ({ id: window } = await call('add_opening', { wall: walls[0], type: 'window', distance: 200, width: 120, height: 150, floor_height: 85 }));
});

test('an old door and the new one in its place stay together', async () => {
  const { id: old } = await call('add_opening', { wall: walls[2], type: 'door', distance: 200, width: 80 }), fresh = 'new_door';
  // As the editor does it when the user puts a door of the new plan on the old one.
  await page.evaluate(([wall, old, fresh]) => {
    const { holes } = agentBridge.copy().walls[wall];
    WALLS[wall].holes[fresh] = { ...holes[old], id: fresh, plan: 'c', replacement: 1 };
    WALLS[wall].holes[old].hasReplacement = 1;
    project.draw({ rooms: 1 });
    project.localSave();
  }, [walls[2], old, fresh]);
  await call('get_overview');
  const holes = async () => (await record(walls[2], 'walls')).holes, set = fields => change({ 2: { holes: fields } });
  for (const fields of [{ [fresh]: { p1d: 400 } }, { [old]: { p1d: 400 } }, { [fresh]: { width: 90 } }]) await refused(() => set(fields), /are the old and the new door of one opening/);
  await set({ [fresh]: { p1d: 400 }, [old]: { p1d: 400 } });
  await set({ [fresh]: { height: 210 } });
  assert.deepEqual([(await holes())[old].p1d, (await holes())[fresh].p1d, (await holes())[fresh].height], [400, 400, 210]);
  await erase('openings', fresh);
  assert.equal((await holes())[old].hasReplacement, undefined, 'the old door is seen again');
  await back();
  await erase('openings', old);
  assert.equal((await holes())[fresh].replacement, undefined);
  await erase('openings', fresh);
  // The editor takes doors for a pair while their ends are within 0.5 cm.
  const { id: wide } = await call('add_opening', { wall: walls[2], type: 'door', distance: 200, width: 80 });
  await set({ [wide]: { width: 80.4 } });
  await page.evaluate(([wall, old, fresh]) => {
    WALLS[wall].holes[fresh] = { ...agentBridge.copy().walls[wall].holes[old], id: fresh, plan: 'c', replacement: 1 };
    WALLS[wall].holes[old].hasReplacement = 1;
    project.draw({ rooms: 1 });
    project.localSave();
  }, [walls[2], wide, fresh]);
  await call('get_overview');
  await set({ [wide]: { p1d: 300 }, [fresh]: { p1d: 300.2 } });
  await set({ [fresh]: { height: 205 } });
  assert.deepEqual([(await holes())[wide].p1d, (await holes())[fresh].p1d, (await holes())[fresh].height], [300, 300.2, 205]);
  await refused(() => set({ [fresh]: { p1d: 420 } }), /are the old and the new door of one opening/);
  await refused(() => set({ [wide]: { p1d: 299.6 } }), /are the old and the new door of one opening/);
  await refused(() => set({ [fresh]: { p1d: 300.51 } }), /are the old and the new door of one opening/);
  await erase('openings', fresh);
  assert.equal((await holes())[wide].hasReplacement, undefined);
  await erase('openings', wide);
  // On a slanting wall they can stand farther apart, but not any more when it turns.
  const { ids: [slanting] } = await call('add_walls', { stage: 'existing', walls: [{ p1: at(300, 300), p2: at(600, 600) }] }), { id: first } = await call('add_opening', { wall: slanting, type: 'door', distance: 150, width: 80 });
  await page.evaluate(([wall, old, fresh]) => {
    WALLS[wall].holes[fresh] = { ...agentBridge.copy().walls[wall].holes[old], id: fresh, plan: 'c', replacement: 1 };
    WALLS[wall].holes[old].hasReplacement = 1;
    project.draw({ rooms: 1 });
    project.localSave();
  }, [slanting, first, fresh]);
  await call('get_overview');
  await change({ [slanting]: { holes: { [fresh]: { p1d: 150.6 } } } });
  await refused(() => change({ [slanting]: { p2: at(725, 300) } }), new RegExp(`"${first}" and "${fresh}" are the old and the new door of one opening`));
  await change({ [slanting]: { p2: at(601, 600) } });
  await erase('openings', fresh);
  assert.equal((await record(slanting, 'walls')).holes[first].hasReplacement, undefined);
  await erase('walls', slanting);
});

test('an opening is not thicker than its wall and has a way to open', async () => {
  const add = options => call('add_opening', { wall: walls[1], distance: 150, ...options }), hole = async id => (await record(walls[1], 'walls')).holes[id];
  await refused(() => add({ type: 'french_window_coupe', depth: 14 }), /would be 14 cm thick. It cannot be thicker than its 10 cm wall. Pass a smaller "depth"/);
  for (const [type, opening, message] of [['door', 'r', /"door" opens one of: l-l/], ['door_double', 'r-l', /"door_double" opens one of: l, r/], ['window_balcony', 'l', /opens one of: l-l/], ['doorway', 'r', /no leaf/]]) await refused(() => add({ type, opening }), message);
  const { id: thin } = await add({ type: 'french_window_coupe', depth: 8 }), { id: sliding, notices } = await add({ type: 'door_system_x3', distance: 380 });
  assert.equal((await hole(thin)).depth, 8);
  const usual = await call('add_opening', { wall: walls[2], type: 'french_window_coupe', distance: 300 });
  assert.equal((await record(walls[2], 'walls')).holes[usual.id].depth, 10);
  assert.match(String(usual.notices), /is 10 cm thick, like its wall. The usual thickness .* is 14 cm/);
  await erase('openings', usual.id);
  assert.match(String(notices), /3 layers of doors need 16 cm, and the wall is 10 cm thick/);
  await refused(() => change({ 1: { depth: 7 } }), new RegExp(`"${thin}" is 8 cm thick and would stick out of a 7 cm wall. Change both at once`));
  await change({ 1: { depth: 7, holes: { [thin]: { depth: 7 } } } });
  assert.equal((await hole(thin)).depth, 7);
  await back();
  await erase('openings', thin, sliding);
  // The editor draws these leaves 4 cm thick and does not ask for "depth".
  for (const [type, depth] of [['door_garage', 8], ['door_system_x2', 2], ['door_penal', 6]]) await refused(() => add({ type, distance: 350, depth }), new RegExp(`always draws the leaves of "${type}" 4 cm thick`));
  const { id: narrow } = await add({ type: 'door_system_x2', distance: 350 });
  await refused(() => change({ 1: { holes: { [narrow]: { depth: 6 } } } }), /always draws the leaves/);
  await page.evaluate(([wall, id]) => { WALLS[wall].holes[id].depth = 2; project.localSave(); }, [walls[1], narrow]); // as an older plan can have it
  await call('get_overview');
  assert.match(String((await change({ 1: { depth: 9 } })).notices), /2 layers of doors need 10 cm, and the wall is 9 cm thick/);
  await erase('openings', narrow);
  const { id: three } = await add({ type: 'door_system_x3', distance: 250 });
  await page.evaluate(([wall, id]) => { WALLS[wall].holes[id].depth = 8; project.localSave(); }, [walls[1], three]);
  await call('get_overview');
  assert.equal((await change({ 1: { depth: 22 } })).notices, undefined);
  assert.match(String((await change({ 1: { depth: 18 } })).notices), /3 layers of doors need 20 cm, and the wall is 18 cm thick/);
  await erase('openings', three);
  await change({ 1: { depth: 9 } });
  const { notices: tight } = await add({ type: 'door_system_x2', distance: 350 });
  assert.match(String(tight), /2 layers of doors need 10 cm, and the wall is 9 cm thick/);
  await back();
  await change({ 1: { depth: 10 } });
  // An older plan can have a door with one letter. It gets the right two.
  const { id: door } = await add({ type: 'door' });
  await page.evaluate(([wall, id]) => { WALLS[wall].holes[id].opening = 'r'; project.localSave(); }, [walls[1], door]);
  await call('get_overview');
  await refused(() => change({ 1: { holes: { [door]: { opening: 'l' } } } }), /cannot be "l"/);
  await change({ 1: { holes: { [door]: { opening: 'l-r' } } } });
  assert.equal((await hole(door)).opening, 'l-r');
  await erase('openings', door);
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
  // It could slide along its own wall to this point, but the other wall is nearer, and the corner has no room for it.
  await refused(() => call('update_objects', { collection: 'items', changes: [{ id: moved, set: { pc: at(212, 206) } }] }), /would go through another wall: it does not fit into this corner/);
  // A wide device does not fit there either when its own wall is the nearer one.
  const board = await place('electric_shield', 208, 450), { pc } = await record(board), slide = y => call('update_objects', { collection: 'items', changes: [{ id: board, set: { pc: { x: pc.x, y } } }] });
  await refused(() => slide(215), /the object, 30 cm wide, would go through another wall/);
  await slide(220);
  assert.deepEqual([(await record(board)).pc, (await record(board)).angle], [{ x: pc.x, y: 220 }, 90]);
  // A partition in the way is a corner as well, from both sides, but not for a device that stands clear of it.
  const { ids: [partition] } = await call('add_walls', { stage: 'new', walls: [{ p1: at(200, 450), p2: at(400, 450) }] });
  for (const y of [435, 465]) await refused(() => slide(y), /does not fit into this corner/);
  for (const y of [430, 470]) await slide(y);
  assert.equal((await record(board)).pc.y, 470);
  await erase('walls', partition);
  await erase('items', moved, made, board);
});

test('a frame that gets more devices has to fit where it goes', async () => {
  const id = await place('socket', 212, 450), { socket_group: [post] } = await record(id), more = [post, ...Array(3).fill({ name: 'socket' })];
  const move = (y, set) => call('update_objects', { collection: 'items', changes: [{ id, set: { pc: at(212, y), ...set } }] });
  await move(215);
  await move(450);
  await refused(() => move(215, { socket_group: more }), /the object, 35 cm wide, would go through another wall/);
  // It cannot grow through the corner where it is either.
  await move(215);
  await refused(() => call('update_objects', { collection: 'items', changes: [{ id, set: { socket_group: more } }] }), /would be 35 cm wide and 14 cm deep and go through another wall/);
  // The second row makes it deeper, but it still slides along its own wall and does not turn to the next one.
  await move(450);
  await refused(() => move(210, { socket_group: [post, { name: 'socket', layer: 2 }] }), /would go through another wall/);
  // With the upper row alone it is drawn as deep as one row, and with the lower one it reaches the partition.
  await move(450, { socket_group: [{ ...post, layer: 2 }] });
  const { ids: [partition] } = await call('add_walls', { stage: 'new', walls: [{ p1: at(225, 450), p2: at(400, 450) }] });
  await refused(() => call('update_objects', { collection: 'items', changes: [{ id, set: { socket_group: [{ name: 'socket' }, { ...post, layer: 2 }] } }] }), /would be 14 cm wide and 38 cm deep and go through another wall/);
  await erase('walls', partition);
  await call('update_objects', { collection: 'items', changes: [{ id, set: { socket_group: [{ name: 'socket' }, { ...post, layer: 2 }] } }] });
  assert.equal(Math.round((await record(id)).pc.x), 224);
  await move(450, { socket_group: [{ ...post, layer: 1 }] });
  assert.equal(Math.round((await record(id)).pc.x), 212);
  // Two rows are as wide as the longer one.
  await move(214, { socket_group: [post, { name: 'socket', layer: 2 }] });
  await move(450, { socket_group: [post] });
  await move(223, { socket_group: more });
  assert.deepEqual((({ width, height, socket_group }) => [width, height, socket_group.length])(await record(id)), [35, 14, 4]);
  // What the user has put into a corner may get another device there.
  await page.evaluate(id => { const { pc, projection } = ITEMS[id].props; pc.y = projection.y = 210; project.localSave(); }, id);
  await call('get_overview');
  await call('update_objects', { collection: 'items', changes: [{ id, set: { socket_group: [...more, { name: 'socket' }] } }] });
  assert.equal((await record(id)).width, 42);
  await erase('items', id);
});

test('a deep device does not go through a slanting wall with its corner', async () => {
  const corners = [at(1100, 100), at(1600, 600), at(1100, 1100)], { ids } = await call('add_walls', { walls: corners.map((p1, i) => ({ p1, p2: corners[(i + 1) % 3] })) });
  const board = await place('electric_shield', 1112, 600), { pc } = await record(board), slide = y => call('update_objects', { collection: 'items', changes: [{ id: board, set: { pc: { x: pc.x, y } } }] });
  await slide(140);
  // Its middle line is clear of the other wall here, but its front corner is not.
  await refused(() => slide(135), /would go through another wall/);
  assert.equal((await record(board)).pc.y, 140);
  await erase('walls', ...ids);
});

test('a device fits where its outline only touches a wall, and a lamp is as wide as it is drawn', async () => {
  const id = await place('socket', 212, 450), lamp = await place('bra', 215, 350), move = (id, y, more) => call('update_objects', { collection: 'items', changes: [{ id, set: { pc: at(id === lamp ? 215 : 212, y), ...more } }] });
  for (const y of [211.5, 688.5]) await move(id, y);
  for (const y of [211.4, 688.6]) await refused(() => move(id, y), /would go through another wall/);
  // The core does not resize the picture of a lamp.
  for (const more of [{}, { width: 14 }]) await refused(() => move(lamp, 215, more), /the object, 30 cm wide, would go through another wall/);
  await erase('items', id, lamp);
});

test('a device does not go through a partition in the middle of a room or a step of its wall', async () => {
  const slider = async (name, x, y) => { const id = await place(name, x, y), { pc } = await record(id); return y => call('update_objects', { collection: 'items', changes: [{ id, set: { pc: { x: pc.x, y } } }] }); };
  // This partition does not touch any wall, so it is no part of the outline of the room.
  const { ids: [partition] } = await call('add_walls', { stage: 'new', walls: [{ p1: at(209, 450), p2: at(400, 450) }] }), slide = await slider('electric_shield', 212, 600);
  await refused(() => slide(465), /would go through another wall/);
  await slide(470);
  await erase('walls', partition);
  // It begins farther from the wall than the middle of the device, and still the device would reach it.
  const { ids: [farther] } = await call('add_walls', { stage: 'new', walls: [{ p1: at(214, 450), p2: at(400, 450) }] });
  await refused(() => slide(465), /would go through another wall/);
  await refused(() => slide(450), /would go through another wall/);
  await erase('walls', farther);
  await slide(450);
  // The lower wall is thicker, so its face stands 3 cm farther into the room than that of the upper one.
  const corners = [at(1100, 100), at(1500, 100), at(1500, 1100), at(1100, 1100), at(1100, 600)], { ids } = await call('add_walls', { walls: corners.map((p1, i) => ({ p1, p2: corners[(i + 1) % 5], depth: i === 3 ? 16 : 10 })) });
  const along = await slider('electric_shield', 1112, 300);
  await refused(() => along(590), /would go through another wall/);
  await along(584);
  await erase('walls', ...ids);
  await erase('items', ...(await page.evaluate(() => Object.values(ITEMS).filter(({ props }) => props.name === 'electric_shield' && props.pc.y >= 450).map(({ props }) => props.id))));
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
