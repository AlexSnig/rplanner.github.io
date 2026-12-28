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
  await refused(() => add('new', [[500, 300], [500, 600], 40], [[515, 450], [700, 450], 40], [[500, 450], [524, 450]]), /new wall 2 and new wall 3 would lie on each other for 4 cm/);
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
