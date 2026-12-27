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
const cable = async (type, ...path) => (await call('connect', { type, path: path.map(end => typeof end === 'string' ? { id: end } : end) })).created.cables_socket[0];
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
  await saved(page); // the core works out the rooms on the way, about a second after the change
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
  await call('history', { direction: 'undo', users_step: true }); // typed in the window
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

test('a lamp in a suspended ceiling gets the cable from the slab down to it', async () => {
  const [first, second] = [await place('lightspot', 500, 450), await place('lightspot', 600, 450)];
  await call('set_finish', { room, type: 'stretch_ceiling', height: 10 });
  const id = await cable('wire_3_15', board, first, second);
  near(await added('wire_3_15'), 0.15 + 1.5 + 3 * 0.1); // the board is still wired from the slab
  assert.equal((await call('get_quantities')).finishes[0].ceiling[0].height, 10);
  await remove(id);
  await call('remove_finish', { room, sheet: 'ceiling' });
  await call('delete_objects', { collection: 'items', ids: [first, second] });
});

test('a cable to a wall box under the ceiling goes along the ceiling, even when sockets are wired along the floor', async () => {
  const box = await place('electric_box_wall', 885, 460), key = await post(await place('light_switch', 500, 690));
  const toBox = await cable('wire_3_25', board, box);
  near(await added('wire_3_25'), 0.3 + 1.5 + 0.3);
  await remove(toBox);
  const toKey = await cable('wire_3_25', box, key);
  near(await added('wire_3_25'), 0.3 + 0.3 + 1.8);
  await call('update_objects', { collection: 'items', changes: [{ id: box, set: { over_floor: { value: 30 } } }] });
  near(await added('wire_3_25'), 0.3 + 0.3 + 0.9);
  await remove(toKey);
  await call('delete_objects', { collection: 'items', ids: [box, key.split('|')[0]] });
});

test('a cable that goes on from a wall to another device keeps its whole length', async () => {
  const [first, second] = [await post(await place('socket', 400, 690)), await post(await place('socket', 600, 690))];
  const far = await place('ceiling_socket', 600, 390), low = await place('floor_socket', 600, 390);
  const wall = [first, at(500, 698), second];
  let id = await cable('wire_3_25', ...wall, far);
  near(await added('wire_3_25'), 0.45 + 2.4); // 5 m on the plan, and one rise from the second socket to the ceiling
  await remove(id);
  id = await cable('wire_3_25', ...wall, low);
  near(await added('wire_3_25'), 0.45 + 0.3);
  await remove(id);

  // A balcony block has the height of its door, not "height".
  id = await cable('wire_3_25', ...wall);
  await route(CEILING);
  const inWall = await added('wire_3_25');
  assert(inWall < 0.31, `${inWall}`);
  const { id: block } = await call('add_opening', { wall: walls[2], type: 'window_balcony', distance: 330, width: 140 });
  near(await added('wire_3_25'), 0.3 + 2 * 2.4);
  await call('delete_objects', { collection: 'openings', ids: [block] });
  await route(FLOOR);
  await remove(id);
  await call('delete_objects', { collection: 'items', ids: [first, second].map(id => id.split('|')[0]).concat(far, low) });
});

test('the height of a socket on the reveal of a window is counted from the sill', async () => {
  const { id: hole } = await call('add_opening', { wall: walls[0], type: 'window', distance: 350, width: 120, height: 150, floor_height: 85 });
  const id = await cable('wire_3_25', board, socket);
  const lifting = await page.evaluate(([item, hole, wall, cable]) => {
    const { props } = ITEMS[item], before = { ...props };
    Object.assign(props, { slope_side: 'l1', hole_group: 'windows', id_hole: hole, id_wall: wall, over_floor: { value: 15 } });
    CABLES_SOCKET[cable].updateCablesLength();
    const { length_lifting } = CABLES_SOCKET[cable];
    for (const key of Object.keys(props)) if (!(key in before)) delete props[key];
    Object.assign(props, before);
    return length_lifting;
  }, [socket.split('|')[0], hole, walls[0], id]);
  near(lifting, 1.2 + 0.85 + 0.15);
  await remove(id);
  await call('delete_objects', { collection: 'openings', ids: [hole] });
});

test('a warm floor cable goes up the wall to its thermostat, and the user sees it', async () => {
  const thermostat = await place('socket_thermo', 885, 600);
  await call('show_sheet', { sheet: 'warm_floor' });
  const { created: { cables_warm_floor: [id] } } = await call('connect', { type: 'warm_floor_wire', path: [{ id: await post(thermostat) }, at(585, 600)] });
  const row = async () => (await call('get_quantities')).lines.find(({ type }) => type === 'warm_floor_wire');
  const { length_on_plan_m: flat, length_with_lifting_m: full } = await row();
  assert(Math.abs(flat - 3) < 0.15, `${flat}`);
  near(full - flat, 0.9 + 0.15);
  const tooltip = await page.evaluate(id => (CABLES_WARM_FLOOR[id].showTooltip(), document.querySelector('#item_name_tooltip span').textContent), id);
  assert.match(tooltip, new RegExp(`Длина ${full} м.п. .*запас 1.05 м.п.`));
  await page.evaluate(id => CABLES_WARM_FLOOR[id].hideTooltip(), id);

  await call('update_objects', { collection: 'items', changes: [{ id: thermostat, set: { over_floor: { value: 150 } } }] });
  await call('set_finish', { room, type: 'cap_wet', height: 8 });
  near((await row()).length_with_lifting_m - flat, 1.58 + 0.15);
  await call('show_sheet', { sheet: 'cables' });
  await page.waitForFunction(text => document.querySelector('#wiring_warm_floor:not([hidden]) strong')?.textContent === text, `${(flat + 1.73).toFixed(2).replace('.', ',')} м`);
  await call('remove_finish', { room, sheet: 'styazhka' });
  await call('delete_objects', { collection: 'cables_warm_floor', ids: [id] });
  await page.waitForSelector('#wiring_warm_floor', { state: 'hidden' });
  await call('delete_objects', { collection: 'items', ids: [thermostat] });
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
  await enter('#cm-room2--zone-height', '280'); // centimetres by mistake
  assert.equal(await heightNow(), 280);
  assert.match(await page.textContent('#warning-text'), /от 500 до 9990/);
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

test('a new opening is not higher than the ceiling', async () => {
  const before = await heightNow();
  await ceiling(200);
  const heights = {};
  for (const [type, distance] of [['french_window', 100], ['door', 300], ['window_balcony', 480]]) {
    const { id } = await call('add_opening', { wall: walls[2], type, distance });
    const hole = await page.evaluate(([wall, id]) => WALLS[wall].holes[id], [walls[2], id]);
    heights[type] = (hole.door_height ?? hole.height) + (hole.floor_height || 0);
    await call('delete_objects', { collection: 'openings', ids: [id] });
  }
  assert.deepEqual(heights, { french_window: 200, door: 200, window_balcony: 200 });
  await ceiling(before);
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

test('an elevation draws every piece of a screed and of a ceiling where it is, and a room with nothing but boxes is printed', async () => {
  const drawn = await page.evaluate(id => {
    const room = ROOMS2[id], pieces = [0, 100, 200].map(distance => ({ distance, length: 100, height: 5, level: 10 }));
    const places = draw => {
      const known = new Set(layers.prs.node.querySelectorAll('rect'));
      draw.call(room, 50, 0, { top_offset: 0, caps: pieces, ceilings: pieces });
      const added = [...layers.prs.node.querySelectorAll('rect')].filter(node => !known.has(node));
      const found = added.map(node => +node.getAttribute('x'));
      for (const node of added) node.remove();
      return found;
    };
    return [places(room.prs_draw_caps), places(room.prs_draw_ceilings)];
  }, room);
  assert.deepEqual(drawn, [[50, 150, 250], [50, 150, 250]]);

  const [, , , other] = await editor.addRoom(1200, 200, 1600, 600);
  assert(other);
  const { rooms } = await call('get_overview');
  const { id: second } = rooms.find(({ id }) => id !== room);
  const isPrinted = () => page.evaluate(id => (ROOMS2[id].prs_get({ force: true }), ROOMS2[id].prs.print), second);
  assert.equal(await isPrinted(), 0);
  await place('electric_box_wall', 1585, 400);
  assert.equal(await isPrinted(), 1);
});

test('a low wall stays low when the ceiling moves, and keeps its height when it is split', async () => {
  const { walls: [low] } = (await call('add_walls', { walls: [{ p1: at(400, 350), p2: at(700, 350), height: 120 }] })).created;
  const heights = () => page.evaluate(ids => ids.map(id => WALLS[id].height), [low, walls[0]]);
  await ceiling(300);
  assert.deepEqual(await heights(), [120, 300]);
  await ceiling(270);
  assert.deepEqual(await heights(), [120, 270]);
  const halves = await page.evaluate(id => {
    const known = new Set(Object.keys(WALLS));
    WALLS[id].split();
    return Object.values(WALLS).filter(wall => wall.id === id || !known.has(wall.id)).map(({ height }) => height);
  }, low);
  assert.deepEqual(halves, [120, 120]);
  await call('get_overview');
});

test('a board that does not fit under the ceiling with its upper edge is reported', async () => {
  await call('update_objects', { collection: 'items', changes: [{ id: board, set: { over_floor: { value: 225 } } }] }); // 25 cm high
  const reported = async height => Boolean((await ceiling(height)).above_ceiling?.some(({ id }) => id === board));
  assert.equal(await reported(250), false);
  assert.equal(await reported(249), true);
});
