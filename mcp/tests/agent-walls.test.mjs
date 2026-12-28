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

test('elevations that the user has hidden stay hidden', async () => {
  const hidden = async () => (await call('get_objects', { collection: 'rooms2', ids: [(await call('get_overview')).rooms[0].id] })).objects.map(({ pr_signs }) => Object.values(pr_signs).flatMap(({ disabled }, i) => disabled ? [i] : []))[0];
  const higher = { 0: { p1: at(200, 150), p2: at(900, 150) }, 1: { p1: at(900, 150) }, 3: { p2: at(200, 150) } };
  // One that stays as it is, and then the longer one and the one that moves.
  for (const signs of [[0, 1, 0, 0], [1, 0, 0, 1]]) {
    await page.evaluate(([id, signs]) => { ROOMS2[id].pr_signs = signs.map(disabled => ({ disable: 0, disabled })); project.localSave(); }, [room, signs]);
    await call('get_overview');
    const was = await hidden();
    for (const set of [{ 0: { depth: 20 } }, higher]) {
      await change(set);
      assert.deepEqual(await hidden(), was);
      await back();
    }
  }
  // The front of a box is not at the same number when the box goes to another wall.
  const { id: moved } = await call('add_pillar', { type: 'gypsum_box', point: at(550, 675), width: 60, height: 40 });
  const front = await page.evaluate(id => {
    const target = ROOMS2[id];
    target.prs_get({ force: 1 });
    const i = target.prs.findIndex(({ p1, p2 }) => [p1, p2].every(({ y }) => Math.round(y) === 655));
    target.pr_signs = target.prs.map((_, j) => ({ disable: 0, disabled: Number(i === j) }));
    project.localSave();
    return i;
  }, room);
  await call('get_overview');
  const shift = pc => call('update_objects', { collection: 'pillars', changes: [{ id: moved, set: { pc } }] });
  await shift(at(600, 675));
  assert.deepEqual(await hidden(), [front]);
  await refused(() => shift(at(865, 600)), /elevations again that the user has hidden/);
  await erase('pillars', moved);
  await page.evaluate(id => { ROOMS2[id].pr_signs = [0, 1, 0, 0].map(disabled => ({ disable: 0, disabled })); project.localSave(); }, room);
  await call('get_overview');
  // A room without a name and a floor can be made anew, unless one of its elevations is hidden.
  const corners = [[250, 200], [950, 200], [950, 700], [250, 700]], whole = Object.fromEntries(corners.map((from, i) => [i, { p1: at(...from), p2: at(...corners[(i + 1) % 4]) }]));
  const strip = signs => page.evaluate(([id, signs]) => {
    const target = ROOMS2[id];
    Object.assign(target, { name: 'none', floors: [], pr_signs: signs.map(disabled => ({ disable: 0, disabled })) });
    for (const zone of target.zones) zone.name = 'none';
    project.localSave();
  }, [room, signs]);
  await strip([0, 0, 0, 0]);
  await call('get_overview');
  await change(whole);
  await back();
  // So can one whose signs are out of date: the editor forgets them as soon as somebody opens the elevations.
  await strip([0, 1, 0]);
  await call('get_overview');
  await change({ 0: { depth: 20 } });
  assert.deepEqual(await hidden(), []);
  await back();
  await strip([0, 1, 0, 0]);
  await call('get_overview');
  await refused(() => change(whole), /elevations again that the user has hidden/);
  for (let i = 0; i < 4; i++) await call('history', { direction: 'undo', users_step: true });
  assert.deepEqual([await rooms(), await hidden()], [[[room, 'Кухня']], []]);
  // A box at a partition in the middle of the room has elevations, and a low one has none. The editor alone would show all of them again.
  const { ids: [partition] } = await call('add_walls', { stage: 'new', walls: [{ p1: at(450, 450), p2: at(650, 450) }] }), { created: { pillars: [box] } } = await call('add_pillar', { type: 'gypsum_box', point: at(550, 475), width: 60, height: 40 });
  await call('show_sheet', { sheet: 'projections' });
  await page.evaluate(id => { project.draw({ rooms: 1 }); ROOMS2[id].pr_signs[1].disabled = 1; project.localSave(); }, room);
  const lower = height => call('update_objects', { collection: 'pillars', changes: [{ id: box, set: { total_height: height } }] });
  await call('get_overview');
  assert.deepEqual(await hidden(), [1]);
  for (const sheet of ['projections', 'create_walls']) { // on the second one the core finds it out only later
    await call('show_sheet', { sheet });
    await lower(120);
    await call('show_sheet', { sheet: 'projections' });
    assert.deepEqual([await hidden(), await page.evaluate(id => ROOMS2[id].prs.length, room)], [[1], 4], sheet);
    await call('show_sheet', { sheet });
    await back();
    assert.deepEqual(await hidden(), [1]);
  }
  // An elevation of the box itself is gone with it, so this edit is refused.
  await call('show_sheet', { sheet: 'projections' });
  const own = await page.evaluate(id => { project.draw({ rooms: 1 }); const { prs, pr_signs } = ROOMS2[id], i = prs.findIndex(({ p1, p2 }) => [p1, p2].every(({ x, y }) => x > 400 && x < 700 && y > 400 && y < 600)); pr_signs[i].disabled = 1; project.localSave(); return i; }, room);
  await call('get_overview');
  await refused(() => lower(120), /elevations again that the user has hidden/);
  await page.evaluate(([id, i]) => { delete ROOMS2[id].pr_signs[i].disabled; project.localSave(); }, [room, own]);
  await call('get_overview');
  // Reading the plan on this very sheet, the core would show them all, and so would its undo.
  await place('sofa', 300, 300);
  await call('show_sheet', { sheet: 'projections' });
  await page.evaluate(() => { project.need_saving = 1; document.querySelector('.footer_bar_tool.undo').click(); });
  await page.waitForFunction(() => getComputedStyle(document.getElementById('fog')).display === 'none' && !window.undo_redo_process);
  await call('get_overview');
  assert.deepEqual(await hidden(), [1]);
  await change({ 0: { depth: 20 } });
  assert.deepEqual(await hidden(), [1]);
  await call('show_sheet', { sheet: 'projections' });
  assert.deepEqual(await page.evaluate(id => [ROOMS2[id].prs.length, ROOMS2[id].pr_signs.length], room), [12, 12]);
  // Without the box the room has four elevations, and the same one is hidden. With the box it is hidden again.
  for (const sheet of ['projections', 'create_walls']) {
    await call('show_sheet', { sheet });
    assert.equal((await erase('pillars', box)).notices, undefined);
    await call('show_sheet', { sheet: 'projections' });
    assert.deepEqual([await hidden(), await page.evaluate(id => ROOMS2[id].prs.length, room)], [[1], 4]);
    await call('show_sheet', { sheet });
    await back();
    assert.deepEqual(await hidden(), [1]);
  }
  // Another box on the hidden elevation divides it, so it cannot stay hidden. That is said.
  const { id: second, notices } = await call('add_pillar', { type: 'gypsum_box', point: at(550, 685), width: 60, height: 20 });
  assert.match(String(notices), /1 of the elevations that the user has hidden are gone or shown again/);
  assert.deepEqual(await hidden(), []);
  await erase('pillars', second);
  await page.evaluate(id => { ROOMS2[id].pr_signs = []; project.localSave(); }, room);
  await call('get_overview');
  await lower(120);
  await change({ 0: { depth: 10 } });
  await erase('pillars', box);
  await erase('walls', partition);
});

test('the comment of a device points at it', async () => {
  const id = devices[1], comment = () => page.evaluate(id => { const { p, pc } = Object.values(COMMENTS).find(({ id_item }) => id_item === id), { x, y } = ITEMS[id].props.pc; return { off: [p.x - x, p.y - y].map(Math.round), text: [pc.x, pc.y].map(Math.round) }; }, id);
  const { text: [x, y] } = await comment();
  await call('update_objects', { collection: 'items', changes: [{ id, set: { pc: at(630, 212) } }] });
  assert.deepEqual(await comment(), { off: [0, 0], text: [x + 30, y] }, 'the text goes along');
  await back();
  await change({ 0: { p1: at(200, 150), p2: at(900, 150) }, 1: { p1: at(900, 150) }, 3: { p2: at(200, 150) } });
  assert.deepEqual(await comment(), { off: [0, 0], text: [x, y] }, 'the text stays where the user has put it');
  await back();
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
  // Without its window the socket would be on no wall and at another height.
  const { deleted } = await erase('openings', window);
  assert.deepEqual(deleted.items, [id]);
  await back();
  assert.equal((await record(id)).id_hole, window);
  await erase('items', id);
});

test('a partition that turns round the end of a window does not leave the socket on its reveal behind', async () => {
  const { ids: [wall] } = await call('add_walls', { stage: 'new', walls: [{ p1: at(400, 500), p2: at(700, 500), depth: 30 }] }), { id: hole } = await call('add_opening', { wall, type: 'window', distance: 150, width: 120 });
  const id = await place('socket', 500, 212);
  await page.evaluate(([id, hole, wall]) => {
    Object.assign(ITEMS[id].props, { slope_side: 'l1', hole_group: 'windows', id_hole: hole, id_wall: wall, pc: { x: 497, y: 491 }, projection: { x: 490, y: 491 } });
    project.localSave();
  }, [id, hole, wall]);
  await call('get_overview');
  // The end of the window at (490, 500) stays where it is.
  await refused(() => change({ [wall]: { p1: at(490, 410), p2: at(490, 710) } }), new RegExp(`"${id}" .*is on the reveal of opening "${hole}"`));
  await refused(() => change({ [wall]: { p1: at(400.0045, 499.1), p2: at(699.9895, 502.0999) } }), new RegExp(`"${id}" .*is on the reveal`)); // by half a degree
  // A long wall that turns by so little that the distance of the core is rounded to nothing.
  const { ids: [long] } = await call('add_walls', { stage: 'new', walls: [{ p1: at(210, 620), p2: at(890, 620), depth: 30 }] }), { id: middle } = await call('add_opening', { wall: long, type: 'window', distance: 400, width: 120 }), tiny = await place('socket', 400, 212);
  await page.evaluate(([id, hole, wall]) => {
    Object.assign(ITEMS[id].props, { slope_side: 'l1', hole_group: 'windows', id_hole: hole, id_wall: wall, pc: { x: 557, y: 611 }, projection: { x: 550, y: 611 } });
    project.localSave();
  }, [tiny, middle, long]);
  await call('get_overview');
  await refused(() => change({ [long]: { p1: at(210, 619.987), p2: at(890, 620.0137) } }), new RegExp(`"${tiny}" .*is on the reveal`));
  await erase('walls', long);
  // While the user points at one device of a frame, the editor would delete only that one.
  const frame = await place('socket', 600, 212, { posts: ['socket'] }), other = await place('socket', 700, 212, { posts: ['socket'] });
  await page.evaluate(([frame, other, hole, wall]) => {
    Object.assign(ITEMS[frame].props, { slope_side: 'l2', hole_group: 'windows', id_hole: hole, id_wall: wall });
    for (const id of [frame, other]) ITEMS[id].selected_socket_group = ITEMS[id].props.socket_group[1].id;
  }, [frame, other, hole, wall]);
  await call('get_overview');
  assert.deepEqual((await erase('items', other)).deleted.items, [other]);
  await page.evaluate(frame => { ITEMS[frame].selected_socket_group = ITEMS[frame].props.socket_group[1].id; }, frame);
  assert.deepEqual((await erase('openings', hole)).deleted.items.sort(), [id, frame].sort());
  await erase('walls', wall);
});

test('a deleted wall or box takes whole frames along', async () => {
  const pointAt = ids => page.evaluate(ids => { for (const id of ids) ITEMS[id].selected_socket_group = ITEMS[id].props.socket_group[1].id; }, ids), exist = ids => page.evaluate(ids => ids.filter(id => ITEMS[id]), ids);
  const { ids: [wall] } = await call('add_walls', { stage: 'new', walls: [{ p1: at(400, 500), p2: at(700, 500), depth: 30 }] }), { id: hole } = await call('add_opening', { wall, type: 'window', distance: 150, width: 120 });
  const two = { posts: ['socket'] }, reveal = await place('socket', 660, 212, two), face = await place('socket', 430, 478, two), other = await place('socket', 700, 688, two);
  await page.evaluate(([id, hole, wall]) => { Object.assign(ITEMS[id].props, { slope_side: 'l2', hole_group: 'windows', id_hole: hole, id_wall: wall }); project.localSave(); }, [reveal, hole, wall]);
  await call('get_overview');
  await pointAt([reveal, face, other]);
  // The user still points at the frame on another wall.
  assert.deepEqual((await erase('walls', wall)).deleted.items.sort(), [reveal, face].sort());
  assert.equal(await page.evaluate(id => ITEMS[id].selected_socket_group === ITEMS[id].props.socket_group[1].id, other), true);
  const { created: { pillars: [box] } } = await call('add_pillar', { type: 'gypsum_box', point: at(550, 450), width: 100, height: 60 }), onBox = await place('socket', 550, 412, two);
  assert.equal((await record(onBox)).id_pillar, box);
  await pointAt([onBox]);
  await erase('pillars', box);
  assert.deepEqual(await exist([reveal, face, onBox, other]), [other]);
  await erase('items', other);
});

test('there is one wall in one place', async () => {
  const add = (stage, ...some) => call('add_walls', { stage, walls: some.map(([p1, p2]) => ({ p1: at(...p1), p2: at(...p2) })) }), one = [[300, 600], [500, 600]], back_to_front = [one[1], one[0]];
  const { ids: [old] } = await add('existing', one);
  for (const [stage, wall] of [['existing', one], ['new', one], ['new', back_to_front]]) await refused(() => add(stage, wall), new RegExp(`Wall "${old}" is already in this place`));
  await refused(() => add('new', [[300, 500], [500, 500]], [[300, 500], [500, 500]]), /Two of these walls lie on each other for 200 cm/);
  // A demolished wall can be built again, and so can a demolished part of one.
  await call('demolish', { walls: [old] });
  const { ids: [again] } = await add('new', one);
  await refused(() => add('new', one), new RegExp(`Wall "${again}" is already in this place`));
  await erase('walls', again);
  await call('demolish', { walls: [old], undo: true });
  await call('demolish', { section: { wall: old, from: 50, to: 120 } });
  await refused(() => add('new', one), new RegExp(`Wall "${old}_0" is already in this place: they would lie on each other for 50 cm`)); // what is left of it
  const { ids: [part] } = await add('new', [[350, 600], [420, 600]]);
  await erase('walls', part, old);
  // No matter in which order they come: the end on the centre line of a wall is moved to its face.
  const host = [[600, 300], [600, 650]], near = [[605, 450], [800, 450]], far = [[600, 450], [800, 450]];
  for (const some of [[near, far, host], [host, near, far], [far, host, near]]) await refused(() => add('new', ...some), /Two of these walls lie on each other for 195 cm/);
  const { ids } = await add('new', host, near);
  await refused(() => add('new', far), new RegExp(`Wall "${ids[1]}" is already in this place: they would lie on each other for 195 cm`));
  await refused(() => add('new', [[700, 450], [870, 450]]), /lie on each other for 100 cm/);
  await refused(() => add('new', [[650, 450], [700, 450]]), /lie on each other for 50 cm/);
  // Beside it, or where it ends, there is room.
  const { ids: more } = await add('new', [[800, 450], [870, 450]], [[650, 460], [750, 460]]);
  await erase('walls', ...more, ...ids);
});

test('a column does not cut a wall of a room', async () => {
  const before = await rooms();
  assert.deepEqual(before.map(([, name]) => name), ['Кухня']);
  for (const type of ['pillar', 'gypsum_box']) {
    await refused(() => call('add_pillar', { type, point: at(550, 215), width: 60, height: 40 }), /would cut into a wall, and the editor would lose the room/);
    assert.deepEqual(await rooms(), before);
    const { id } = await call('add_pillar', { type, point: at(550, 225), width: 60, height: 40 });
    assert.deepEqual(await rooms(), before);
    await erase('pillars', id);
  }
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
  await refused(() => call('update_objects', { collection: 'items', changes: [{ id, set: { socket_group: more } }] }), /would be 35 cm wide and go through another wall/);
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
