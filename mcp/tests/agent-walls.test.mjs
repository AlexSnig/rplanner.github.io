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

test('three rooms in a row', async () => {
  const lines = [[[1100, 100], [2000, 100]], [[2000, 100], [2000, 500]], [[2000, 500], [1100, 500]], [[1100, 500], [1100, 100]], [[1300, 100], [1300, 500]], [[1600, 100], [1600, 500]]];
  const { ids } = await call('add_walls', { walls: lines.map(([p1, p2]) => ({ p1: at(...p1), p2: at(...p2) })) }), first = ids[4];
  // Hides the elevation at this x, or tells the x of the hidden ones.
  const hide = x => page.evaluate(x => {
    const target = Object.values(ROOMS2).find(room => (room.prs_get({ force: 1 }), room.prs.some(({ p1, p2 }) => Math.round(p1.x) === x && Math.round(p2.x) === x)));
    target.pr_signs = target.prs.map(({ p1, p2 }) => ({ disable: 0, disabled: Number(Math.round(p1.x) === x && Math.round(p2.x) === x) }));
    project.localSave();
  }, x);
  const hidden = () => page.evaluate(() => Object.values(ROOMS2).flatMap(room => { room.prs_get({ force: 1 }); return Object.values(room.pr_signs || {}).flatMap(({ disabled }, i) => disabled ? [Math.round(room.prs[i].p1.x)] : []); }).sort());
  await hide(1105);
  await hide(1595);
  await call('get_overview');
  assert.deepEqual(await hidden(), [1105, 1595]);
  // The first two rooms become one, and the third becomes two. What was hidden in either of the two stays hidden.
  await change({ [first]: { p1: at(1800, 105), p2: at(1800, 495) } });
  assert.deepEqual(await hidden(), [1105, 1595]);
  await back();
  // A board of the original plan hangs on a partition that is demolished later.
  await call('show_sheet', { sheet: 'init' });
  const { ids: [board] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(1289, 300) }] });
  await call('demolish', { walls: [first] });
  await call('show_sheet', { sheet: 'init' });
  const set = fields => call('update_objects', { collection: 'items', changes: [{ id: board, set: fields }] }), { plan } = await record(board);
  assert.ok(plan.a && plan.sockets, JSON.stringify(plan));
  await refused(() => set({ plan: { a: null }, pc: at(1289, 310) }), /No room wall within 60 cm/);
  for (const sheet of ['init', 'sockets']) { // the core knows the rooms before the renovation only on the first one
    await call('show_sheet', { sheet });
    await refused(() => set({ plan: { a: null } }), /hangs on a wall that is not there on the other sheets/);
  }
  await set({ plan: { a: null }, pc: at(1111, 300) });
  assert.deepEqual([Math.round((await record(board)).projection.x), (await record(board)).plan.a], [1105, undefined]);
  // Nor does a board on a new partition get into the original plan, where that partition is not there yet.
  const { ids: [later] } = await call('add_walls', { stage: 'new', walls: [{ p1: at(1450, 105), p2: at(1450, 495) }] });
  await set({ pc: at(1444, 300) });
  assert.equal(Math.round((await record(board)).projection.x), 1445);
  for (const sheet of ['init', 'sockets']) for (const more of [{}, { pc: at(1444, 310) }]) {
    await call('show_sheet', { sheet });
    await refused(() => set({ plan: { a: 1 }, ...more }), /not there on the other sheets|No room wall within 60 cm/);
  }
  assert.equal((await record(board)).plan.a, undefined);
  // The same goes for one of the original plan that moves, also along one axis, or grows. The core tells where on the sheet of the original plan only.
  await call('show_sheet', { sheet: 'init' });
  const { ids: [first_board] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(1111, 250) }] });
  for (const fields of [{ pc: { x: at(1444, 0).x } }, { pc: at(1444, 250) }]) {
    await call('show_sheet', { sheet: 'sockets' });
    await refused(() => call('update_objects', { collection: 'items', changes: [{ id: first_board, set: fields }] }), /No room wall within 60 cm/);
  }
  assert.equal(Math.round((await record(first_board)).projection.x), 1105);
  await call('show_sheet', { sheet: 'sockets' });
  const { width } = await record(first_board);
  assert.equal((await call('update_objects', { collection: 'items', changes: [{ id: first_board, set: { width: width + 5 } }] })).sheet, 'init');
  await erase('items', board, first_board);
  await erase('walls', later);
  await erase('walls', ...ids);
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
  const { pc, projection, socket_group: posts } = await record(id);
  for (const [set, move] of [[{ p1d: 250 }, 50], [{ width: 160 }, -20]]) {
    await change({ 0: { holes: { [window]: set } } });
    const now = await record(id);
    assert.deepEqual([now.pc.x - pc.x, now.projection.x - projection.x, now.pc.y - pc.y].map(Math.round), [move, move, 0], JSON.stringify(set));
    await back();
  }
  await refused(() => change({ 0: { depth: 30 } }), new RegExp(`"${id}" .*is on the reveal of opening "${window}"`));
  await refused(() => call('update_objects', { collection: 'items', changes: [{ id, set: { socket_group: [...posts, { name: 'socket', layer: 2 }] } }] }), /is on the reveal of an opening, and nobody can tell here whether it would fit/);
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
  for (const [stage, wall] of [['existing', one], ['new', one], ['new', back_to_front]]) await refused(() => add(stage, wall), new RegExp(`new wall 1 and wall "${old}" would lie on each other`));
  await refused(() => add('new', [[300, 500], [500, 500]], [[300, 500], [500, 500]]), /new wall 1 and new wall 2 would lie on each other for 200 cm. Pass one wall/);
  // A demolished wall can be built again, and so can a demolished part of one.
  await call('demolish', { walls: [old] });
  const { ids: [again] } = await add('new', one);
  await refused(() => add('new', one), new RegExp(`wall "${again}" would lie on each other for 200 cm`));
  await erase('walls', again);
  await call('demolish', { walls: [old], undo: true });
  await call('demolish', { section: { wall: old, from: 50, to: 120 } });
  await refused(() => add('new', one), new RegExp(`wall "${old}" would lie on each other for 80 cm`)); // what is left of it
  const { ids: [part] } = await add('new', [[350, 600], [420, 600]]);
  await erase('walls', part, old);
  // No matter in which order they come: the end on the centre line of a wall is moved to its face.
  const host = [[600, 300], [600, 650]], near = [[605, 450], [800, 450]], far = [[600, 450], [800, 450]];
  for (const some of [[near, far, host], [host, near, far], [far, host, near]]) await refused(() => add('new', ...some), /new wall \d and new wall \d would lie on each other for 195 cm/);
  const { ids } = await add('new', host, near);
  await refused(() => add('new', far), new RegExp(`wall "${ids[1]}" would lie on each other for 195 cm`));
  await refused(() => add('new', [[700, 450], [870, 450]]), /would lie on each other for 100 cm/);
  await refused(() => add('new', [[650, 450], [700, 450]]), /would lie on each other for 50 cm/);
  // Only the stretch where they are side by side counts, and the far end of the longer one is 2 cm away.
  const { ids: [short] } = await add('new', [[250, 560], [350, 560]]);
  await refused(() => add('new', [[250, 560], [580, 562]]), new RegExp(`wall "${short}" would lie on each other`));
  await erase('walls', short);
  // It does not matter which of the two comes first, also at the very limit.
  for (const [one, two] of [[[[250, 560], [350, 560]], [[250, 560], [750, 565]]], [[[250, 560], [350, 560]], [[250, 560], [750, 564.9]]]]) for (const [wall, other] of [[one, two], [two, one]]) {
    const { ids: [there] } = await add('new', wall);
    await refused(() => add('new', other), new RegExp(`wall "${there}" would lie on each other`));
    await erase('walls', there);
  }
  // Nor does a nearly parallel wall cut off a part of the one that is there.
  const { ids: [whole] } = await add('new', [[300, 560], [580, 560]]);
  await refused(() => add('new', [[290, 560], [350, 560.9]]), new RegExp(`wall "${whole}" would lie on each other`));
  await refused(() => add('new', [[290, 562], [308, 562.9]]), new RegExp(`The end of wall "${whole}" is inside new wall 1, and they meet at too sharp an angle`));
  await refused(() => add('new', [[290, 560], [570, 566]]), new RegExp(`wall "${whole}" would lie on each other for 2\\d\\d`));
  await refused(() => add('new', [[300, 561], [580, 561]]), new RegExp(`wall "${whole}" would lie on each other for 280 cm`)); // one centimetre aside
  assert.deepEqual((({ p1, p2 }) => [p1.x, p2.x])(await record(whole, 'walls')), [300, 580]);
  // A wall cannot be moved onto another one either.
  const { ids: [aside] } = await add('new', [[300, 600], [500, 600]]);
  await refused(() => change({ [aside]: { p1: at(300, 560), p2: at(500, 560) } }), new RegExp(`Wall "${aside}" would lie on wall "${whole}" for 200 cm`));
  await change({ [aside]: { p1: at(300, 580), p2: at(500, 580) } });
  await erase('walls', whole, aside);
  // Beside it, or where it ends, there is room.
  const { ids: more } = await add('new', [[800, 450], [870, 450]], [[650, 460], [750, 460]]);
  await erase('walls', ...more, ...ids);
});

test('a new wall leaves the older ones and their openings where they are', async () => {
  const add = async (wall, depth = 10, stage = 'new') => call('add_walls', { stage, walls: [{ p1: at(...wall[0]), p2: at(...wall[1]), depth }] });
  const ends = async id => (({ p1, p2 }) => [p1, p2].map(p => [p.x, p.y].map(v => Math.round(v * 100) / 100)))(await record(id, 'walls'));
  const holeOf = async id => { const [hole] = Object.values((await record(id, 'walls')).holes); return [hole.p1d, hole.pc.x].map(v => Math.round(v * 100) / 100); };
  // The door stays when the first or the second end of its wall is cut at the face of the new one.
  for (const [wall, x, cut] of [[[[300, 450], [600, 450]], 300, [[305, 450], [600, 450]]], [[[600, 450], [300, 450]], 300, [[600, 450], [305, 450]]]]) {
    const { ids: [old] } = await add(wall);
    await call('add_opening', { wall: old, type: 'door', distance: 150, width: 80 });
    const [, centre] = await holeOf(old), { ids: [cross] } = await add([[x, 350], [x, 550]]);
    assert.deepEqual(await ends(old), cut);
    const [p1d, now] = await holeOf(old);
    assert.equal(now, centre);
    assert.equal(p1d, wall[0][0] === 300 ? 145 : 150);
    await erase('walls', cross, old);
  }
  // A door too close to that end has no room any more, and a wall hardly longer than the other one is thick would vanish.
  const { ids: [narrow] } = await add([[300, 450], [600, 450]]);
  await call('add_opening', { wall: narrow, type: 'door', distance: 42, width: 80 });
  await refused(() => add([[300, 350], [300, 550]]), /does not fit into its 295 cm wall/);
  await erase('walls', narrow);
  const { ids: [stub] } = await add([[300, 450], [322, 450]]);
  await refused(() => add([[300, 350], [300, 550]], 40), new RegExp(`Nothing would be left of wall "${stub}"`));
  assert.deepEqual(await ends(stub), [[300, 450], [322, 450]]);
  await erase('walls', stub);
  const { ids: [thick] } = await add([[300, 350], [300, 550]], 40);
  await refused(() => add([[300, 450], [322, 450]]), /Nothing would be left of new wall 1/);
  await erase('walls', thick);
  // What is demolished neither moves nor stops a new wall.
  const { ids: [gone] } = await add([[300, 450], [600, 450]], 10, 'existing');
  await call('demolish', { walls: [gone] });
  const { ids: free } = await add([[300, 350], [300, 550]]), { ids: [through] } = await add([[450, 450], [450, 600]]);
  assert.deepEqual([await ends(gone), await ends(through)], [[[300, 450], [600, 450]], [[450, 450], [450, 600]]]);
  await erase('walls', ...free, through);
  await call('demolish', { walls: [gone], undo: true });
  await call('demolish', { section: { wall: gone, from: 100, to: 200 } });
  const { ids: [inGap] } = await add([[450, 450], [450, 600]]), { ids: [onRest] } = await add([[350, 450], [350, 600]]);
  assert.deepEqual([await ends(inGap), await ends(onRest)], [[[450, 450], [450, 600]], [[350, 455], [350, 600]]]);
  await refused(() => add([[300, 350], [300, 550]]), new RegExp(`The end of wall "${gone}", which is demolished in part, would be inside new wall 1`));
  await erase('walls', inGap, onRest);
  // A moved wall is compared by what is left of it.
  const { ids: [beside] } = await add([[320, 500], [380, 500]]);
  await refused(() => change({ [gone]: { p1: at(300, 500), p2: at(600, 500) } }), new RegExp(`"${beside}" for 60 cm`));
  await erase('walls', beside, gone);
  // The place of a demolished door can be closed.
  const { ids: [doored] } = await add([[300, 450], [600, 450]], 10, 'existing'), { id: door } = await call('add_opening', { wall: doored, type: 'door', distance: 150, width: 80 });
  await call('demolish', { openings: [door] });
  const { ids: [closing] } = await add([[410, 450], [490, 450]]);
  await refused(() => add([[380, 450], [490, 450]]), /would lie on each other/);
  // Then neither can the door or the wall come back there, nor can the hole go elsewhere.
  const onIt = new RegExp(`"${closing}" for 80 cm`);
  await refused(() => call('demolish', { openings: [door], undo: true }), onIt);
  await refused(() => call('demolish', { walls: [doored], undo: true }), onIt);
  await refused(() => erase('openings', door), onIt);
  await refused(() => change({ [doored]: { holes: { [door]: { p1d: 240 } } } }), onIt);
  await erase('walls', closing);
  // Marks that lie on each other: the core keeps the piece between the middles of the two.
  await call('demolish', { section: { wall: doored, from: 70, to: 140 } });
  await refused(() => add([[370, 450], [490, 450]]), new RegExp(`wall "${doored}" would lie on each other for 30 cm`));
  await erase('walls', doored);
  // An end that is demolished is not inside a new wall any more.
  const { ids: [short] } = await add([[300, 450], [600, 450]], 10, 'existing');
  await call('demolish', { section: { wall: short, from: 0, to: 100 } });
  const { ids: [instead] } = await add([[300, 350], [300, 550]]);
  assert.deepEqual([await ends(short), await ends(instead)], [[[300, 450], [600, 450]], [[300, 350], [300, 550]]]);
  await erase('walls', instead, short);
  // Nothing is cut where the face of the new wall ends before.
  const { ids: [slanting] } = await add([[300, 450], [600, 550]]);
  await refused(() => add([[250, 450], [325, 450]], 40), /too near its end to be joined/);
  assert.deepEqual(await ends(slanting), [[300, 450], [600, 550]]);
  await erase('walls', slanting);
  // A thicker wall reaches the one beside it. Walls that cross a little may stay so, but not come nearer.
  const { ids: [one, two] } = await call('add_walls', { stage: 'new', walls: [450, 465].map(y => ({ p1: at(300, y), p2: at(600, y) })) });
  await refused(() => change({ [one]: { depth: 40 } }), new RegExp(`"${one}" would lie on wall "${two}" for 300 cm`));
  await erase('walls', one, two);
});

test('a new wall tells which devices it covers', async () => {
  const socket = await place('socket', 400, 212), far = await place('socket', 600, 212);
  for (const [x, isCovered] of [[409, true], [400, true], [420, false]]) {
    const { notices = [] } = await call('add_walls', { stage: 'new', walls: [{ p1: at(x, 200), p2: at(x, 695) }] });
    assert.deepEqual(notices.filter(text => text.includes('covers these devices')).map(text => [text.includes(socket), text.includes(far)]), isCovered ? [[true, false]] : [], `${x}: ${notices}`);
    await back(); // the room is whole again and keeps its name
  }
  await erase('items', socket, far);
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
