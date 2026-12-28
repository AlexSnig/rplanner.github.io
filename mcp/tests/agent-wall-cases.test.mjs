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
