// The height of the room, heights counted from the ceiling and what they do to cables, see files/js/v2/mounting-heights.js.
// Ceiling 270 cm, board at 120, sockets at 30, 0.15 m spare per connected device, as in electrical.test.mjs.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, connected, saved, startEditor } from './harness.mjs';

const editor = await startEditor();
const { call } = editor;
after(editor.close);
const page = await editor.openPage();
page.setDefaultTimeout(5000);
const walls = await editor.addRoom(200, 200, 900, 700);
const [{ id: room }] = (await call('get_overview')).rooms;

const place = async (name, x, y) => (await call('add_items', { items: [{ name, ...at(x, y) }] })).ids[0];
const post = async id => (await call('list_objects', { collection: 'items' })).objects.find(item => item.id === id).posts[0].id;
const board = await place('electric_shield_internal', 215, 300);
const socket = await post(await place('socket', 885, 300));
const cable = async (type, ...path) => (await call('connect', { type, path: path.map(id => ({ id })) })).created.cables_socket[0];
const remove = id => call('delete_objects', { collection: 'cables_socket', ids: [id] });
const placeOf = async id => (await call('get_objects', { collection: 'items', ids: [id] })).objects[0].over_floor;
const ceiling = height => call('set_ceiling_height', { height });
const route = value => call('update_objects', { collection: 'items', changes: [{ id: board, set: { electric_direction: { value } } }] });
const near = (actual, expected) => assert(Math.abs(actual - expected) < 0.015, `${actual} m instead of ${expected} m`);
// Metres that the editor adds to the length on the plan.
const added = async type => {
  const line = (await call('get_quantities')).lines.find(line => line.collection === 'cables_socket' && line.type === type);
  return line.length_with_lifting_m - line.length_on_plan_m;
};
// What the user does: a value and Enter in a field of a menu. The core ignores the same field for half a second after that.
const enter = async (selector, value) => {
  await page.evaluate(([selector, value]) => $(selector).val(value).trigger($.Event('keyup', { keyCode: 13 })), [selector, value]);
  await page.waitForTimeout(600);
  await call('get_overview'); // the revision after a change by the user
};
const heightNow = () => page.evaluate(() => params.total_height);
const FLOOR = '1', CEILING = '2';

test('a new wall junction box hangs 30 cm below the ceiling and moves with it until its height is set by hand', async () => {
  const box = await place('electric_box_wall', 885, 460);
  assert.equal((await placeOf(box)).value, 240);
  await enter('#cm-room2--zone-height', '300');
  assert.equal((await placeOf(box)).value, 270);
  await ceiling(250);
  assert.equal((await placeOf(box)).value, 220);
  await call('history', { direction: 'undo' });
  await call('history', { direction: 'undo' });
  assert.equal((await placeOf(box)).value, 240);

  await call('show_sheet', { sheet: 'cables' });
  const [x, y] = await page.evaluate(id => {
    const { x, y, width, height } = ITEMS[id].image.node.getBoundingClientRect();
    return [x + width / 2, y + height / 2];
  }, box);
  await page.mouse.click(x, y, { button: 'right' });
  const [fromFloor, fromCeiling] = ['#cm-furniture--floor-height', '#cm-furniture--ceiling-height'].map(field => page.locator(field));
  const shown = async () => [await fromFloor.getAttribute('placeholder'), await fromCeiling.getAttribute('placeholder')].map(Number);
  await fromCeiling.waitFor();
  assert.deepEqual(await shown(), [240, 30]);
  await fromCeiling.fill('20');
  await fromCeiling.press('Enter');
  assert.deepEqual(await shown(), [250, 20]);
  assert.equal(await page.evaluate(id => ITEMS[id].IMG_legend_over_floor.node.textContent.trim(), box), 'H=250');
  await fromFloor.fill('200');
  await fromFloor.press('Enter');
  assert.deepEqual(await shown(), [200, 70]);
  await fromFloor.press('Enter'); // the field is empty now
  assert.deepEqual(await shown(), [200, 70]);
  await enter('#cm-room2--zone-height', '260');
  assert.deepEqual(await placeOf(box), { value: 200, display: false });
  await enter('#cm-room2--zone-height', '270');
  await call('delete_objects', { collection: 'items', ids: [box] });
});

test('a box of an older plan keeps its height', async () => {
  const box = await place('electric_box_wall', 885, 460);
  await call('update_objects', { collection: 'items', changes: [{ id: box, set: { over_floor: { value: 30, from_ceiling: null } } }] });
  await ceiling(300);
  await ceiling(270);
  assert.equal((await placeOf(box)).value, 30);
  await call('delete_objects', { collection: 'items', ids: [box] });
});

test('metres follow the ceiling whatever sheet is open', async () => {
  await route(CEILING);
  const id = await cable('wire_3_25', board, socket);
  const lifting = () => page.evaluate(id => (boards.survey(), CABLES_SOCKET[id].length_lifting), id);
  for (const sheet of ['cables', 'sockets', 'furniture']) {
    await call('show_sheet', { sheet });
    await enter('#cm-room2--zone-height', '300');
    near(await lifting(), 1.8 + 2.7);
    await enter('#cm-room2--zone-height', '240');
    near(await lifting(), 1.2 + 2.1);
    await enter('#cm-room2--zone-height', '270');
  }
  // Undo builds every cable anew, on any sheet.
  await page.click('.footer_bar_tool.undo');
  await page.waitForFunction(() => params.total_height !== 270);
  assert.equal(await heightNow(), 240);
  near(await lifting(), 1.2 + 2.1);
  await call('get_overview');
  await ceiling(270);
  await remove(id);
  await route(FLOOR);
});

test('a device above the ceiling is reported and does not make the cable shorter', async () => {
  const lamp = await place('painting_lighting', 600, 215); // 220 cm above the floor
  const id = await cable('wire_3_15', board, lamp);
  near(await added('wire_3_15'), 0.3 + 1.5 + 0.5);
  const { above_ceiling, notices } = await ceiling(200);
  assert.deepEqual(above_ceiling.map(({ id, over_floor }) => [id, over_floor]), [[lamp, 220]]);
  assert.match(notices.join(), /Выше потолка/);
  near(await added('wire_3_15'), 0.3 + 0.8);
  assert.equal((await ceiling(270)).above_ceiling, undefined);
  await remove(id);
});

test('cables to cameras and sensors on the ceiling go along it whatever the board says', async () => {
  for (const [name, x, y] of [['dome_camera', 700, 215], ['motion_sensor', 600, 450]]) {
    const id = await cable('wire_utp', board, await place(name, x, y));
    near(await added('wire_utp'), 0.3 + 1.5);
    await ceiling(300);
    near(await added('wire_utp'), 0.3 + 1.8);
    await ceiling(270);
    await remove(id);
  }
});

test('a screed takes its thickness from the runs under the ceiling and adds it to those from the slab', async () => {
  const box = await place('electric_box_wall', 885, 460);
  await call('set_finish', { room, type: 'cap_wet', height: 8 });
  assert.equal((await placeOf(box)).value, 232);
  const id = await cable('wire_3_25', board, socket);
  near(await added('wire_3_25'), 0.3 + 1.28 + 0.38);
  await route(CEILING);
  near(await added('wire_3_25'), 0.3 + (2.62 - 1.2) + (2.62 - 0.3));
  await route(FLOOR);
  await remove(id);
  await call('remove_finish', { room, sheet: 'styazhka' });
  assert.equal((await placeOf(box)).value, 240);
  await call('delete_objects', { collection: 'items', ids: [box] });
});

test('Enter in an empty field changes nothing, and the field shows the units of the project', async () => {
  const { id: door } = await call('add_opening', { wall: walls[2], type: 'door', distance: 100 });
  const doorHeight = () => page.evaluate(id => Object.values(WALLS).flatMap(({ holes }) => Object.values(holes || {})).find(hole => hole.id === id).height, door);
  const before = await doorHeight();
  for (const field of ['#cm-room1--zone-height', '#cm-room2--zone-height']) {
    await enter(field, '');
    assert.equal(await heightNow(), 270);
    assert.equal(await doorHeight(), before);
  }
  await page.evaluate(() => { units = 'mm'; });
  await enter('#cm-room2--zone-height', '2800');
  assert.equal(await heightNow(), 280);
  assert.equal(await page.getAttribute('#cm-room2--zone-height', 'placeholder'), '2800');
  await page.evaluate(() => { units = 'cm'; });
  await enter('#cm-room2--zone-height', '270');
  await call('delete_objects', { collection: 'openings', ids: [door] });
});

test('no opening stays above a lowered ceiling', async () => {
  const add = (type, distance, more = {}) => call('add_opening', { wall: walls[0], type, distance, width: type === 'window_balcony' ? 200 : 100, ...more });
  await add('french_window', 100);
  await add('window', 250, { height: 40, floor_height: 220 });
  await add('window_balcony', 450);
  await ceiling(230);
  const tops = await page.evaluate(() => Object.values(WALLS).flatMap(({ holes }) => Object.values(holes || {})).map(hole => [hole.type, (Number(hole.floor_height) || 0) + (hole.type === 'windoor' ? hole.door_height : hole.height)]));
  assert.equal(tops.length, 3);
  for (const [type, top] of tops) assert(top <= 230, `${type} ends at ${top} cm`);
  await ceiling(270);
});

test('the distance from the ceiling is saved with the plan', async () => {
  const box = await place('electric_box_wall', 885, 560);
  await saved(page);
  await page.reload();
  await connected(page);
  await call('get_overview');
  await ceiling(280);
  assert.equal((await placeOf(box)).value, 250);
});
