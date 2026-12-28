// Rare cases of edits of walls: sharp angles, plans where walls lie on each other already, rooms that merge or were not there before the renovation.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, startEditor } from './harness.mjs';

const editor = await startEditor(), { call, refused } = editor;
after(editor.close);
let page, walls;
const add = async (stage, ...some) => (await call('add_walls', { stage, walls: some.map(([p1, p2, depth = 10]) => ({ p1: at(...p1), p2: at(...p2), depth })) })).ids;
const change = (id, set, collection = 'walls') => call('update_objects', { collection, changes: [{ id, set }] });
const record = async (id, collection = 'items') => (await call('get_objects', { collection, ids: [id] })).objects[0];
const erase = (...ids) => call('delete_objects', { collection: 'walls', ids });

before(async () => {
  page = await editor.openPage();
  walls = await editor.addRoom(200, 200, 900, 700);
});

test('new walls that nearly meet', async () => {
  // At a sharp angle the end would go far away from where it was drawn.
  const [host] = await add('new', [[300, 600], [600, 600]]);
  await refused(() => add('new', [[400, 600], [597, 565]]), /they meet at too sharp an angle/);
  // Side by side, and nearer than they are thick.
  await refused(() => add('new', [[350, 604], [680, 604]]), new RegExp(`wall "${host}" would lie on each other for 250 cm`));
  await erase(host);
  // An end that two walls cut is joined to the last one only.
  await refused(() => add('new', [[300, 500], [600, 600]], [[220, 450], [580, 570], 20], [[100, 500], [370, 500], 40], [[360, 510], [360, 650]]), /Two walls would cut the same end of new wall 1/);
  // What is left between two thick walls can be inside one of them.
  await refused(() => add('new', [[500, 300], [500, 600], 40], [[515, 450], [700, 450], 40], [[500, 440], [524, 455]]), /new wall 2 and new wall 3 would lie on each other for 4\.72 cm/);
  // The ends of two walls in one line, or nearly. With half a centimetre in common the editor would make one room of the two beside them.
  for (const second of [[[499.5, 500], [895, 500]], [[499, 515], [895, 515]], [[491, 505], [895, 520]]]) await refused(() => add('new', [[205, 500], [500, 500], 40], second), /new wall 1 and new wall 2 would lie on each other for (0\.5|1|9) cm/);
  // Exactly 0.4 cm is allowed, wherever the walls are.
  for (const x of [400, 1100]) await erase(...await add('new', [[x, 550], [x + 100, 550], 20], [[x + 99.6, 550], [x + 210, 550], 20]));
  const line = await add('new', [[205, 500], [500, 500], 40], [[500, 515], [895, 515]]);
  assert.equal((await call('get_overview')).rooms.length, 2);
  await refused(() => change(line[1], { p1: at(499.4, 515) }), /would lie on wall "\w+" for 0\.6 cm/);
  await erase(...line);
});

test('walls that lie on each other already can still be edited', async () => {
  const [one, two] = await add('new', [[300, 400], [500, 400]], [[600, 500], [800, 500]]);
  // The commands do not allow it, but the user can draw them so.
  await page.evaluate(([id, ends]) => {
    const document = agentBridge.copy();
    Object.assign(document.walls[id], ends);
    agentBridge.restore(document);
    project.localSave();
  }, [two, { p1: at(450, 400), p2: at(650, 400) }]);
  await call('get_overview');
  await change(two, { height: 200 });
  await change(two, { p2: at(700, 400) });
  await refused(() => change(two, { p1: at(440, 400) }), new RegExp(`"${two}" would lie on wall "${one}" for 60 cm`));
  await erase(one, two);
});

test('a wall that is demolished in part does not lie on its own pieces', async () => {
  const [wall] = await add('existing', [[300, 500], [600, 500]]);
  await call('demolish', { section: { wall, from: 100, to: 200 } });
  await call('show_sheet', { sheet: 'sockets' });
  assert.equal(await page.evaluate(() => Object.values(agentBridge.copy().walls).filter(({ child }) => child).length), 2);
  await change(wall, { p2: at(700, 500) });
  assert.equal((await record(wall, 'walls')).p2.x, at(700, 500).x);
  await erase(wall);
});

test('the original plan does not change for a new partition', async () => {
  const [stub] = await add('existing', [[550, 205], [550, 450]]), rooms = async () => (await call('get_overview')).rooms.length, ends = async id => (({ p1, p2 }) => [p1, p2].map(p => Math.round(p.y - at(0, 0).y)))(await record(id, 'walls'));
  await refused(() => add('new', [[205, 450], [895, 450], 40]), new RegExp(`The end of wall "${stub}" would be 20 cm inside new wall 1.*move the partition by 20 cm`));
  const [across] = await add('new', [[205, 470], [895, 470], 40]);
  assert.deepEqual([await ends(stub), await rooms()], [[205, 450], 3]);
  await refused(() => add('existing', [[400, 470], [400, 205]]), new RegExp(`The end of new wall 1 is 20 cm inside wall "${across}", which is not in the original plan`));
  await erase(across, stub);
  // A partition in the place of a demolished wall does not take the board of that wall along.
  const [old] = await add('existing', [[600, 205], [600, 695]]), { ids: [board] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(589, 300) }] });
  await call('demolish', { walls: [old] });
  const [instead] = await add('new', [[600, 205], [600, 695]]), places = { p1: at(700, 205), p2: at(700, 695) };
  for (const sheet of ['init', 'sockets', 'create_walls']) {
    await call('show_sheet', { sheet });
    await refused(() => change(instead, places), new RegExp(`"${board}" .*would not be on a wall of a room any more`));
  }
  // When the board is demolished too, it is on the original plan only and in the way of nothing.
  await call('demolish', { items: [board] });
  await change(instead, places);
  assert.equal(Math.round((await record(board)).projection.x), at(595, 0).x);
  const { notices = [] } = await call('add_walls', { stage: 'new', walls: [{ p1: at(300, 300), p2: at(594, 300) }] });
  assert.deepEqual(notices, []);
  await call('history', { direction: 'undo' });
  await call('delete_objects', { collection: 'items', ids: [board] });
  await erase(instead, old);
});

test('a device belongs to the new wall in the place of the demolished one', async () => {
  const [old] = await add('existing', [[600, 205], [600, 695], 20]);
  await call('demolish', { walls: [old] });
  const [instead] = await add('new', [[600, 205], [600, 695], 20]), { ids: [socket] } = await call('add_items', { items: [{ name: 'socket', ...at(583, 300) }] });
  const { projection } = await record(socket), back = async () => { await call('history', { direction: 'undo' }); await call('get_overview'); };
  await change(old, { p1: at(700, 205), p2: at(700, 695) });
  assert.deepEqual((await record(socket)).projection, projection);
  await back();
  assert.deepEqual((await erase(old)).deleted, { walls: [old] });
  assert.deepEqual((await record(socket)).projection, projection);
  await back();
  assert.deepEqual((await erase(instead)).deleted.items, [socket]);
  await back();
  // The other face of the new wall, 20 cm away, is no place for a board of the original plan.
  const { ids: [board] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(583, 500) }] });
  await refused(() => change(instead, { p1: at(580, 205), p2: at(580, 695) }), new RegExp(`"${board}" .*would not be on a wall of a room any more`));
  const { notices, deleted } = await erase(instead);
  assert.deepEqual(deleted.items, [socket]);
  assert.match(notices.join(), new RegExp(`no wall holds them any more: ${board}. Move, demolish or delete them`));
  await back();
  assert.deepEqual((await erase(old, instead)).deleted.items.sort(), [socket, board].sort());
});

test('a device on the free end of a partition or on a column does not belong to the demolished wall there', async () => {
  const [old] = await add('existing', [[300, 450], [800, 450], 20]);
  await call('demolish', { walls: [old] });
  const [partition] = await add('new', [[550, 440], [550, 650], 40]), { ids: [socket] } = await call('add_items', { items: [{ name: 'socket', ...at(550, 433) }] });
  const { projection } = await record(socket), back = async () => { await call('history', { direction: 'undo' }); await call('get_overview'); };
  assert.deepEqual([projection.x - at(0, 0).x, projection.y - at(0, 0).y].map(Math.round), [550, 440]);
  assert.deepEqual((await erase(old)).deleted, { walls: [old] });
  await back();
  await change(partition, { p1: at(600, 440), p2: at(600, 650) });
  assert.equal(Math.round((await record(socket)).projection.x - at(0, 0).x), 600);
  await back();
  assert.deepEqual((await erase(partition)).deleted.items, [socket]);
  // The same with a column whose side is where the face of the demolished wall was.
  const { id: column } = await call('add_pillar', { type: 'gypsum_box', point: at(400, 460), width: 40, height: 40 }), { ids: [second] } = await call('add_items', { items: [{ name: 'socket', ...at(400, 433) }] });
  assert.equal(Math.round((await record(second)).projection.y - at(0, 0).y), 440);
  assert.deepEqual((await erase(old)).deleted, { walls: [old] });
  await call('delete_objects', { collection: 'pillars', ids: [column] });
  // Nor does it when the room is open and so has no faces.
  const [beside] = await add('existing', [[550, 441], [550, 650], 40]);
  await call('demolish', { walls: [beside] });
  const { id: box } = await call('add_pillar', { type: 'gypsum_box', point: at(550, 460), width: 40, height: 40 }), { ids: [third] } = await call('add_items', { items: [{ name: 'socket', ...at(550, 433) }] });
  await erase(walls[1]);
  assert.equal((await call('get_overview')).rooms.length, 0);
  assert.deepEqual((await erase(beside)).deleted, { walls: [beside] });
  await back();
  await back();
  // Nor to a wall that ends beside the column, although the socket is less than half a centimetre from it.
  await call('delete_objects', { collection: 'items', ids: [third] });
  await call('delete_objects', { collection: 'pillars', ids: [box] });
  await erase(beside);
  const corner = await add('new', [[300, 450], [550, 450], 20], [[550, 450], [550, 650], 60]);
  const { id: longer } = await call('add_pillar', { type: 'gypsum_box', point: at(600, 460), width: 40, height: 40 }), { ids: [near] } = await call('add_items', { items: [{ name: 'socket', ...at(580.4, 433) }] });
  const spot = async () => (({ projection }) => [projection.x - at(0, 0).x, projection.y - at(0, 0).y].map(v => Math.round(v * 10) / 10))(await record(near));
  assert.deepEqual(await spot(), [580.4, 440]);
  await call('update_objects', { collection: 'walls', changes: [{ id: corner[0], set: { p1: at(300, 480), p2: at(550, 480) } }, { id: corner[1], set: { p1: at(550, 480) } }] });
  assert.deepEqual(await spot(), [580.4, 440]);
  await back();
  // Exactly between the two it stays as well when the walls go.
  await change(near, { pc: at(580, 433) }, 'items');
  assert.deepEqual(await spot(), [580, 440]);
  assert.deepEqual((await erase(...corner)).deleted, { walls: corner });
  await back();
  // And the other way round: what is on the wall stays when the column goes, and what is on the column goes with it.
  await change(near, { pc: at(579.7, 433) }, 'items');
  assert.deepEqual((await call('delete_objects', { collection: 'pillars', ids: [longer] })).deleted, { pillars: [longer] });
  await back();
  await change(near, { pc: at(580.4, 433) }, 'items');
  assert.deepEqual((await call('delete_objects', { collection: 'pillars', ids: [longer] })).deleted.items, [near]);
  await back();
  // A column does not leave its device behind, also in an open room.
  await change(near, { pc: at(600, 433) }, 'items');
  await erase(walls[1]);
  await refused(() => change(longer, { pc: at(700, 460) }, 'pillars'), new RegExp(`"${near}" .*would not be on a wall of a room any more`));
  await back();
  await call('delete_objects', { collection: 'pillars', ids: [longer] });
  await erase(...corner);
});

test('a device in the corner of two partitions belongs to the one whose face goes on there', async () => {
  const place = async id => (({ projection }) => [projection.x - at(0, 0).x, projection.y - at(0, 0).y].map(Math.round))(await record(id)), back = async () => { await call('history', { direction: 'undo' }); await call('get_overview'); };
  const [old] = await add('existing', [[300, 450], [800, 450], 20]);
  const { ids: [board] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(565, 433) }] });
  await call('demolish', { walls: [old] });
  // The middle of the first wall ends at 550, and its upper face at 580.
  const [flat, thick] = await add('new', [[300, 450], [550, 450], 20], [[550, 450], [550, 650], 60]);
  const { ids: [socket] } = await call('add_items', { items: [{ name: 'socket', ...at(568, 433) }] });
  assert.deepEqual([await place(board), await place(socket)], [[565, 440], [568, 440]]);
  const both = await erase(flat, thick);
  assert.deepEqual(both.deleted.items, [socket]);
  assert.match(both.notices.join(), new RegExp(`no wall holds them any more: ${board}\\.`));
  await back();
  // When only the other wall goes, the editor makes this one as long as its face was.
  const one = await erase(thick);
  assert.deepEqual([one.deleted, one.notices, (await record(flat, 'walls')).p2.x - at(0, 0).x], [{ walls: [thick] }, undefined, 580]);
  await back();
  await call('delete_objects', { collection: 'items', ids: [board] });
  await call('update_objects', { collection: 'walls', changes: [{ id: flat, set: { p1: at(300, 480), p2: at(550, 480) } }, { id: thick, set: { p1: at(550, 480) } }] });
  assert.deepEqual(await place(socket), [568, 470]);
  // The corner can move while the longer face still holds the socket.
  const corner = x => [{ id: flat, set: { p2: at(x, 480) } }, { id: thick, set: { p1: at(x, 480), p2: at(x, 650) } }];
  await call('update_objects', { collection: 'walls', changes: corner(545) });
  assert.deepEqual(await place(socket), [568, 470]);
  const tooFar = () => refused(() => call('update_objects', { collection: 'walls', changes: corner(530) }), new RegExp(`"${socket}" .*would not be on a wall of a room any more`));
  await tooFar();
  await erase(walls[1]);
  await tooFar(); // in an open room as well
  await back();
  await erase(flat, thick, old);
  // On the original plan the drawing of the later sheets says nothing about it.
  const first = await add('existing', [[300, 450], [550, 450], 20], [[550, 450], [550, 650], 60]);
  const { ids: [gone] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(570, 433) }] });
  assert.deepEqual(await place(gone), [570, 440]);
  await call('demolish', { items: [gone] });
  await call('show_sheet', { sheet: 'sockets' });
  const shift = x => call('update_objects', { collection: 'walls', changes: [{ id: first[0], set: { p2: at(x, 450) } }, { id: first[1], set: { p1: at(x, 450), p2: at(x, 650) } }] });
  await refused(() => shift(530), new RegExp(`would end before "${gone}"`));
  await call('update_objects', { collection: 'walls', changes: [{ id: first[0], set: { p1: at(300, 480), p2: at(550, 480) } }, { id: first[1], set: { p1: at(550, 480) } }] });
  assert.deepEqual(await place(gone), [570, 470]);
  assert.deepEqual((await erase(...first)).deleted.items, [gone]);
});

test('a socket stays on the box that holds it when the box beside it is deleted', async () => {
  const box = async (x, y = 460) => (await call('add_pillar', { type: 'gypsum_box', point: at(x, y), width: 40, height: 40 })).id;
  const socketAt = async x => (await call('add_items', { items: [{ name: 'socket', ...at(x, 433) }] })).ids[0], drop = (...ids) => call('delete_objects', { collection: 'pillars', ids });
  const first = await box(560), second = await box(600), socket = await socketAt(580.4);
  // The editor takes the first box within half a centimetre, and the socket is on the second one.
  assert.equal((await record(socket)).id_pillar, first);
  assert.deepEqual((await drop(first)).deleted, { pillars: [first] });
  assert.equal((await record(socket)).id_pillar, second);
  await call('history', { direction: 'undo' });
  await call('get_overview');
  // One exactly between them stays as long as one of them does, and one on the first box goes with it.
  const between = await socketAt(580), own = await socketAt(579.6);
  assert.deepEqual((await drop(first)).deleted, { pillars: [first], items: [own] });
  await call('history', { direction: 'undo' });
  await call('get_overview');
  for (const order of [[second, first], [first, second]]) {
    const { deleted, notices } = await drop(...order);
    assert.deepEqual([deleted.items.sort(), notices], [[socket, between, own].sort(), undefined]);
    if (order[0] === first) break;
    await call('history', { direction: 'undo' });
    await call('get_overview');
  }
  // A board of the original plan does not hang on a box, although the box is as near as its wall.
  const [old] = await add('existing', [[300, 450], [540, 450], 20]), { ids: [board] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(539.8, 433) }] });
  const beside = await box(560);
  assert.deepEqual((await drop(beside)).deleted, { pillars: [beside] });
  assert.deepEqual((await erase(old)).deleted.items, [board]);
  // The same between a wall and a box: the socket goes with the wall and stays without the box.
  const [ending] = await add('new', [[300, 450], [580, 450], 20]), next = await box(600), end = await socketAt(579.6);
  assert.deepEqual((await drop(next)).deleted, { pillars: [next] });
  await call('history', { direction: 'undo' });
  await call('get_overview');
  assert.deepEqual((await erase(ending)).deleted.items, [end]);
  await drop(next);
  // The face of this box is 1 cm before the face of the wall, and the socket is on the box.
  const [behind] = await add('new', [[300, 450], [580, 450], 20]), ahead = await box(600, 459), { ids: [on] } = await call('add_items', { items: [{ name: 'socket', ...at(579.6, 432) }] });
  assert.equal(Math.round((await record(on)).projection.y - at(0, 0).y), 439);
  assert.deepEqual((await erase(behind)).deleted, { walls: [behind] });
  await call('history', { direction: 'undo' });
  await call('get_overview');
  assert.deepEqual((await drop(ahead)).deleted.items, [on]);
  await erase(behind);
  // A corner of this box draws the end of the wall to itself, and the socket is on the slanting end.
  const [slanting] = await add('new', [[550, 440], [550, 650], 60]), corner = await box(599, 459.7), { ids: [tilted] } = await call('add_items', { items: [{ name: 'socket', ...at(578.8, 432.7) }] });
  assert.equal(Math.round((await record(tilted)).angle * 100) / 100, 359.71);
  assert.deepEqual((await drop(corner)).deleted, { pillars: [corner] });
  await call('history', { direction: 'undo' });
  await call('get_overview');
  assert.deepEqual((await erase(slanting)).deleted.items, [tilted]);
  await drop(corner);
  // A box with its side in the face of the wall: whichever stays holds the socket. The editor draws only one face for both.
  const [long] = await add('new', [[300, 450], [700, 450], 20]), shared = await socketAt(500), inside = await box(500);
  assert.deepEqual((await drop(inside)).deleted, { pillars: [inside] });
  await call('history', { direction: 'undo' });
  await call('get_overview');
  assert.deepEqual((await erase(long)).deleted, { walls: [long] });
  assert.deepEqual((await drop(inside)).deleted.items, [shared]);
  // A box that moves over its socket holds it no longer, although its other side is there then.
  const only = await box(600), front = await socketAt(600), over = () => refused(() => change(only, { pc: at(600, 420) }, 'pillars'), new RegExp(`"${front}" .*would not be on a wall of a room any more`));
  await over();
  await erase(walls[1]);
  await over(); // in an open room as well
  assert.deepEqual((await drop(only)).deleted.items, [front]);
  await call('history', { direction: 'undo' });
  await call('history', { direction: 'undo' });
  await call('get_overview');
  await drop(only);
});

test('a device does not stay in a corner where the face ends before it', async () => {
  const many = (...changes) => call('update_objects', { collection: 'walls', changes: changes.map(([id, set]) => ({ id, set })) }), lost = id => new RegExp(`"${id}" .*would not be on a wall of a room any more`);
  const undo = async () => { await call('history', { direction: 'undo' }); await call('get_overview'); };
  const [flat, thick] = await add('new', [[300, 450], [550, 450], 20], [[550, 450], [550, 250], 60]), { ids: [socket] } = await call('add_items', { items: [{ name: 'socket', ...at(500, 433) }] });
  const corner = x => many([flat, { p2: at(x, 450) }], [thick, { p1: at(x, 450), p2: at(x, 250) }]);
  await erase(walls[1]); // only closed rooms have outlines that would tell it
  await refused(() => corner(499.5), lost(socket)); // it would be inside of the thick wall
  await corner(540);
  await undo();
  await undo();
  await erase(flat, thick);
  // A free end is covered when another wall comes there.
  const [stub, moving] = await add('new', [[300, 450], [600, 450], 20], [[700, 350], [700, 550], 20]), { ids: [last, facing] } = await call('add_items', { items: [607, 293].map(x => ({ name: 'socket', ...at(x, 450) })) });
  await erase(walls[1]);
  await refused(() => change(moving, { p1: at(608, 350), p2: at(608, 550) }), lost(last));
  await change(moving, { p1: at(650, 350), p2: at(650, 550) });
  await undo();
  // The same with a box, which may stand there, but not in silence.
  const boxAt = x => call('add_pillar', { type: 'gypsum_box', point: at(x, 450), width: 40, height: 40 });
  assert.match((await boxAt(622)).notices.join(), new RegExp(`covers these devices or a part of them: ${last}\\.`));
  await undo();
  assert.equal((await boxAt(640)).notices, undefined);
  await undo();
  // Half a centimetre at its side is allowed, like in a closed room.
  for (const [y, isCovered] of [[476.2, true], [476.8, false]]) {
    assert.equal(Boolean((await call('add_pillar', { type: 'gypsum_box', point: at(622, y), width: 40, height: 40 })).notices), isCovered);
    await undo();
  }
  // Two that lie on each other cover a half of it, and side by side the whole of it. One centimetre at its corner counts as well.
  const { id: under } = await call('add_pillar', { type: 'pillar', point: at(612, 460), width: 20, height: 20 }), { id: above } = await call('add_pillar', { type: 'gypsum_box', point: at(622, 469), width: 40, height: 40 });
  await refused(() => change(above, { pc: at(622, 430) }, 'pillars'), lost(last));
  await undo();
  const { id: opposite } = await call('add_pillar', { type: 'gypsum_box', point: at(622, 430), width: 40, height: 40 });
  await change(opposite, { pc: at(622, 469) }, 'pillars');
  await undo();
  await undo();
  await undo();
  const { id: far } = await call('add_pillar', { type: 'gypsum_box', point: at(640, 476), width: 40, height: 40 });
  await refused(() => change(far, { pc: at(633, 476) }, 'pillars'), lost(last));
  await undo();
  // One millimetre more than is allowed is refused, whether the box has touched the space of the socket before or not.
  for (const x of [266.5, 266.4]) {
    const { id: touching } = await call('add_pillar', { type: 'gypsum_box', point: at(x, 423.6), width: 40, height: 40 });
    await refused(() => change(touching, { pc: at(266.6, 423.6) }, 'pillars'), lost(facing));
    await undo();
  }
  // One that covers a half of the socket may stay, but not bury it. It is the same from either side.
  for (const y of [430, 470]) {
    const { id: half } = await call('add_pillar', { type: 'gypsum_box', point: at(622, y), width: 40, height: 40 });
    for (const more of [1.8, 6, 20]) await refused(() => change(half, { pc: at(622, y < 450 ? y + more : y - more) }, 'pillars'), lost(last));
    await change(half, { pc: at(622, y < 450 ? 425 : 475) }, 'pillars');
    await undo();
    // From one centimetre that is free to none, and back.
    await undo();
    const { id: nearly } = await call('add_pillar', { type: 'gypsum_box', point: at(622, y < 450 ? 436 : 464), width: 40, height: 40 });
    await refused(() => change(nearly, { pc: at(622, 450) }, 'pillars'), lost(last));
    await undo();
    const { id: whole } = await call('add_pillar', { type: 'gypsum_box', point: at(622, 450), width: 40, height: 40 });
    await change(whole, { pc: at(622, y < 450 ? 436 : 464) }, 'pillars');
    await undo();
    await undo();
  }
  await undo();
  await undo();
  await erase(stub, moving);
  // The same on the original plan, which the editor does not draw on the other sheets.
  const [low, side] = await add('existing', [[300, 450], [550, 450], 20], [[550, 450], [550, 650], 60]), { ids: [board] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(570, 433) }] });
  await call('demolish', { items: [board] });
  await call('show_sheet', { sheet: 'sockets' });
  await erase(walls[1]);
  await refused(() => many([low, { p1: at(300, 480), p2: at(550, 480) }], [side, { p1: at(550, 480), depth: 20 }]), lost(board));
  // The editor joins ends up to 2 cm apart, and the face ends where the lines of the faces meet.
  await refused(() => many([side, { p1: at(548, 450), p2: at(548, 650), depth: 40 }]), lost(board));
  await many([side, { p1: at(552, 450), p2: at(552, 650), depth: 36 }]);
  await undo();
  await many([low, { p1: at(300, 480), p2: at(550, 480) }], [side, { p1: at(550, 480), depth: 44 }]);
  await undo();
  await undo();
  // Another wall of the original plan may not come over the board, but a new partition is not in its way.
  const [other] = await add('existing', [[750, 400], [750, 300], 20]);
  await call('show_sheet', { sheet: 'sockets' });
  await erase(walls[1]);
  await refused(() => change(other, { p1: at(570, 435), p2: at(570, 300) }), lost(board));
  await undo();
  await erase(other);
  assert.equal((await add('new', [[570, 435], [570, 300], 20])).length, 1);
  await undo();
  await erase(low, side);
  // At a sharp corner the inner face ends early, so this board hangs on the thin wall only.
  const [wide, turned, thin] = await add('existing', [[300, 450], [550, 450], 60], [[550, 450], [400, 600], 40], [[580, 475], [800, 475], 10]);
  const { ids: [below] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(595, 487) }] });
  await call('demolish', { items: [below] });
  assert.deepEqual((await erase(thin)).deleted.items, [below]);
  await erase(wide, turned);
  const [upper, , beside] = await add('existing', [[300, 450], [550, 450], 20], [[552, 450], [562, 650], 40], [[571.8, 445], [800, 445], 10]);
  const { ids: [between] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(570.9, 433) }] });
  await call('demolish', { items: [between] });
  assert.equal((await erase(beside)).deleted.items, undefined);
  assert.deepEqual((await erase(upper)).deleted.items, [between]);
  await erase(...Object.keys((await page.evaluate(() => agentBridge.copy())).walls).filter(id => !walls.includes(id)));
  // The editor makes a wall longer when its neighbour is demolished. On the original plan it still ends where it did.
  const [stays, goes] = await add('existing', [[300, 450], [550, 450], 40], [[550, 450], [550, 650], 60]), { ids: [aside] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(587, 449.6) }] });
  await call('demolish', { walls: [goes], items: [aside] });
  await call('show_sheet', { sheet: 'sockets' });
  assert.equal((await record(stays, 'walls')).p2.x, at(580, 450).x);
  assert.equal((await erase(stays)).deleted.items, undefined);
  assert.deepEqual((await erase(goes)).deleted.items, [aside]);
  // While the editor deletes a wall, it draws the neighbours and looks anew for the wall of every device. The answer is the same on every sheet.
  const [holds, joined] = await add('existing', [[300, 450], [550, 450], 20], [[550, 450], [550, 650], 40]), { ids: boards } = await call('add_items', { sheet: 'init', items: [545, 565].map(x => ({ name: 'electric_shield_old', ...at(x, 433) })) });
  await call('demolish', { walls: [holds], items: boards });
  for (const sheet of ['init', 'sockets']) {
    await call('show_sheet', { sheet });
    assert.deepEqual((await erase(holds)).deleted.items.sort(), [...boards].sort(), sheet);
    if (sheet === 'init') await undo();
  }
  await erase(joined);
});

test('an edit far away does not touch a device that is covered in part', async () => {
  // The editor cuts all coordinates to 0.001 cm with every edit, and on a slanting wall that moves the device a little.
  const [slope] = await add('new', [[300, 650], [700, 250], 20]), { ids: [shield] } = await call('add_items', { items: [{ name: 'electric_shield', ...at(489.0005, 438.9995) }] });
  const far = (await call('add_pillar', { type: 'gypsum_box', point: at(750, 450), width: 40, height: 40 })).id;
  for (const [x, y] of [[475, 425], [463.2, 412.9]]) {
    const { id: over } = await call('add_pillar', { type: 'gypsum_box', point: at(x, y), width: 40, height: 40, angle: -45 });
    for (const to of [800, 750]) await change(far, { pc: at(to, 450) }, 'pillars');
    await call('delete_objects', { collection: 'pillars', ids: [over] });
  }
  await call('delete_objects', { collection: 'items', ids: [shield] });
  await call('delete_objects', { collection: 'pillars', ids: [far] });
  await erase(slope);
});

test('a device on an end that a demolished section has left goes along with the wall', async () => {
  const [wall] = await add('existing', [[300, 450], [800, 450], 40]);
  await call('demolish', { section: { wall, from: 150, to: 250 } });
  const { ids: [socket] } = await call('add_items', { items: [{ name: 'socket', ...at(457, 450) }] });
  const place = async () => (({ projection, angle }) => [projection.x - at(0, 0).x, projection.y - at(0, 0).y, angle].map(Math.round))(await record(socket));
  assert.deepEqual(await place(), [450, 450, 90]);
  await change(wall, { p1: at(300, 500), p2: at(800, 500) });
  assert.deepEqual(await place(), [450, 500, 90]);
  // The section is measured from the first end, also in an open room.
  await erase(walls[1]);
  await change(wall, { p1: at(250, 500) });
  assert.deepEqual(await place(), [400, 500, 90]);
  await change(wall, { p2: at(780, 500) });
  assert.deepEqual(await place(), [400, 500, 90]);
  for (let i = 0; i < 3; i++) { await call('history', { direction: 'undo' }); await call('get_overview'); }
  assert.deepEqual((await erase(wall)).deleted.items, [socket]);
});

test('an end near the corner of another wall is joined to its face', async () => {
  const rooms = async () => (await call('get_overview')).rooms.length, y = async id => Math.round((await record(id, 'walls')).p2.y - at(0, 0).y);
  // The core takes two ends for one corner when they are up to 2 cm apart.
  for (const [past, end] of [[0, 450], [1.5, 450], [8, 430], [15, 430], [25, 430]]) for (const isFirst of [true, false]) {
    const both = [[[550, 205], [550, 450]], [[205, 450], [550 + past, 450], 40]], ids = await add('new', ...isFirst ? both : both.reverse());
    assert.deepEqual([await y(ids[isFirst ? 0 : 1]), await rooms()], [end, 2], `${past} cm`);
    await erase(...ids);
  }
  // Here either end is inside of the other wall.
  for (const [i, j] of [[0, 1], [1, 0]]) {
    const both = [[[550, 205], [550, 450]], [[205, 450], [554, 450], 40]];
    await refused(() => add('new', both[i], both[j]), /The ends of new wall 1 and new wall 2 are 4 cm apart|The ends of new wall 2 and new wall 1 are 4 cm apart/);
  }
  const [stub] = await add('existing', [[550, 205], [550, 450]]);
  await refused(() => add('new', [[205, 450], [565, 450], 40]), new RegExp(`The end of wall "${stub}" would be 20 cm inside new wall 1`));
  await erase(stub);
  // The same goes for an end that is there since a section is demolished.
  const [split] = await add('existing', [[550, 205], [550, 695]]);
  await call('demolish', { section: { wall: split, from: 245, to: 345 } });
  await refused(() => add('new', [[205, 450], [565, 450], 40]), new RegExp(`What stays of wall "${split}" would end 20 cm inside new wall 1`));
  await erase(split);
  // What stays is short here and does not come out at the other face of the slanting wall, but behind its end.
  for (const [ends, sections] of [[[[550, 450], [550, 650]], [[30, 200]]], [[[550, 300], [550, 600]], [[0, 150], [180, 300]]]]) {
    const [short] = await add('existing', ends);
    for (const [from, to] of sections) await call('demolish', { section: { wall: short, from, to } });
    await refused(() => add('new', [[350, 250], [560, 460], 50]), new RegExp(`The end of wall "${short}" is inside new wall 1, and they meet at too sharp an angle or too near its end`));
    await erase(short);
  }
  // Nearly in one line, but aside.
  const [rest] = await add('existing', [[570, 450], [770, 450]]);
  await call('demolish', { section: { wall: rest, from: 30, to: 200 } });
  await refused(() => add('new', [[350, 430], [578, 440], 40]), new RegExp(`new wall 1 and wall "${rest}" would lie on each other for`));
  await erase(rest);
  // It does not matter from which end a slanting wall is drawn, also when it shares the corner of a short piece.
  const [piece] = await add('existing', [[550, 450], [350, 450]]);
  await call('demolish', { section: { wall: piece, from: 20, to: 200 } });
  for (const ends of [[[400, 300], [550, 450]], [[550, 450], [400, 300]]]) await erase(...await add('new', [...ends, 40]));
  await erase(piece);
  const slanting = [[400, 300], [550, 450]], other = [[350, 650], [553, 447], 40];
  for (const one of [slanting, [...slanting].reverse()]) for (const both of [[one, other], [other, one]]) await refused(() => add('new', ...both), /The ends of new wall \d and new wall \d are 4\.24 cm apart/);
  // Exactly at the face of a slanting wall.
  await erase(...await add('existing', [[370, 455], [850, 455]]), ...await add('new', [[300, 300], [420, 588]]));
});

test('the pieces of a wall are not walls of their own', async () => {
  const [wall] = await add('existing', [[300, 450], [600, 450], 20]);
  for (const [from, to] of [[0, 140], [160, 300]]) await call('demolish', { section: { wall, from, to } });
  // What stays in the middle is in the way of a new wall.
  await refused(() => add('new', [[300, 450], [600, 450], 20]), new RegExp(`wall "${wall}" would lie on each other for 20 cm`));
  await refused(() => add('new', [[450, 300], [450, 600], 40]), new RegExp(`wall "${wall}" would lie on each other for 20 cm`));
  await call('show_sheet', { sheet: 'sockets' });
  const pieces = (await call('list_objects', { collection: 'walls' })).objects.filter(value => 'piece_of' in value), [{ id, piece_of }] = pieces;
  assert.deepEqual([pieces.length, piece_of], [1, wall]);
  assert.equal((await record(id, 'walls')).child, wall);
  for (const work of [() => erase(id), () => change(id, { height: 200 }), () => call('add_opening', { wall: id, type: 'doorway', distance: 10, width: 10 })]) await refused(work, new RegExp(`is only what stays of wall "${wall}".*Use "${wall}"`));
  await erase(wall);
});

test('a wall that hides a gap in its neighbour cannot be deleted alone', async () => {
  const [marked, corner] = await add('existing', [[300, 450], [600, 450]], [[300, 450], [300, 650], 40]);
  await call('demolish', { walls: [corner] });
  const [cover] = await add('new', [[300, 435], [300, 650], 40]);
  await call('demolish', { section: { wall: marked, from: 20, to: 100 } });
  await refused(() => erase(cover), new RegExp(`would not show wall "${marked}" as it is marked for demolition: 20 cm`));
  await erase(cover, marked, corner);
});

test('a short partition is not buried in a thick wall that comes back', async () => {
  const [thick] = await add('existing', [[300, 450], [600, 450], 80]);
  await call('demolish', { section: { wall: thick, from: 100, to: 200 } });
  for (const [x, y1, y2, length] of [[450, 420, 480, 60], [450.5, 420, 480, 60], [450, 410, 490, 80]]) {
    const [short] = await add('new', [[450, y1], [x, y2]]);
    await refused(() => call('demolish', { section: { wall: thick, from: 100, to: 200 }, undo: true }), new RegExp(`for ${length} cm`));
    await erase(short);
  }
  await erase(thick);
});

test('when two rooms become one, the hidden elevations of both stay hidden', async () => {
  const [partition] = await add('new', [[550, 205], [550, 695]]);
  await page.evaluate(x => {
    for (const room of Object.values(ROOMS2)) {
      room.prs_get({ force: 1 });
      room.pr_signs = room.prs.map(({ p1, p2 }) => ({ disable: 0, disabled: Number(p1.x === p2.x && Math.abs(p1.x - x) > 100) }));
    }
    project.localSave();
  }, at(550, 0).x);
  await call('get_overview');
  const { notices = [] } = await erase(partition), { rooms: [{ id }, ...others] } = await call('get_overview');
  assert.deepEqual([others, notices], [[], []]);
  const hidden = await page.evaluate(id => { const room = ROOMS2[id]; room.prs_get({ force: 1 }); return room.prs.filter((_, i) => room.pr_signs[i]?.disabled).map(({ p1, p2 }) => [p1.x, p2.x]); }, id);
  assert.deepEqual(hidden.sort(([a], [b]) => a - b), [205, 895].map(x => [at(x, 0).x, at(x, 0).x]));
});

test('a room that a new wall closes is not there for a device of the original plan', async () => {
  const { ids: [board] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(500, 212) }] });
  await erase(walls[1]);
  await add('new', [[900, 200], [900, 700]]);
  for (const sheet of ['init', 'sockets']) {
    await call('show_sheet', { sheet });
    await refused(() => change(board, { pc: at(600, 212) }, 'items'), /No room wall within 60 cm/);
  }
});
