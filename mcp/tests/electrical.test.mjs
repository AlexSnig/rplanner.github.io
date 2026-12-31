// Wiring, boards and light groups. Expected lengths are worked out by hand from docs/ELECTRICAL.md:
// ceiling 270 cm, board at 120, sockets at 30, 0.15 m spare per connected device.
import { after, afterEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, connected, saved, startEditor } from './harness.mjs';

const editor = await startEditor();
const { call } = editor;
after(editor.close);
const page = await editor.openPage();
const [, , south] = await editor.addRoom(200, 200, 900, 700);

const place = async (name, x, y, more) => (await call('add_items', { items: [{ name, ...at(x, y), ...more }] })).ids[0];
const post = async id => (await call('list_objects', { collection: 'items' })).objects.find(item => item.id === id).posts[0].id;
const board = await place('electric_shield_internal', 215, 300);
const socketA = await post(await place('socket', 885, 300));
const socketB = await post(await place('socket', 885, 500));
const socketC = await post(await place('socket', 500, 690));
const lamps = [await place('lightspot', 500, 500), await place('lightspot', 600, 500), await place('lightspot', 700, 500)];

const cable = async (type, ...path) => (await call('connect', { type, path: path.map(end => typeof end === 'string' ? { id: end } : end) }));
const lines = async type => (await call('get_quantities')).lines.filter(line => line.collection === 'cables_socket' && (!type || line.type === type));
// Metres that the editor adds to the length on the plan: rises, drops and spare ends.
const added = async type => { const [line] = await lines(type); return line.length_with_lifting_m - line.length_on_plan_m; };
const near = (actual, expected) => assert(Math.abs(actual - expected) < 0.015, `${actual.toFixed(2)} m instead of ${expected} m`);
const route = value => call('update_objects', { collection: 'items', changes: [{ id: board, set: { electric_direction: { value } } }] });
const FLOOR = '1', CEILING = '2';

afterEach(async () => {
  await call('get_overview');
  const { objects } = await call('list_objects', { collection: 'cables_socket' });
  if (objects.length) await call('delete_objects', { collection: 'cables_socket', ids: objects.map(({ id }) => id) });
});

test('length of a cable from the board to a socket', async () => {
  await cable('wire_3_25', board, socketA);
  near(await added('wire_3_25'), 0.3 + 1.2 + 0.3); // a new board is wired along the floor
  await route(CEILING);
  near(await added('wire_3_25'), 0.3 + 1.5 + 2.4);
  await call('set_ceiling_height', { height: 300 });
  near(await added('wire_3_25'), 0.3 + 1.8 + 2.7);
  await call('set_ceiling_height', { height: 270 });
  await route(FLOOR);
  near(await added('wire_3_25'), 0.3 + 1.2 + 0.3);
});

test('a cable to a ceiling lamp goes along the ceiling whatever the board says', async () => {
  await cable('wire_3_15', board, lamps[0]);
  near(await added('wire_3_15'), 0.15 + 1.5);
});

test('a socket in the middle of a chain needs a drop and a rise', async () => {
  await cable('wire_3_25', board, socketA, socketC);
  near(await added('wire_3_25'), 0.45 + 1.2 + 2 * 0.3 + 0.3);
  await route(CEILING);
  near(await added('wire_3_25'), 0.45 + 1.5 + 2 * 2.4 + 2.4);
  await cable('wire_3_25', socketA, socketB); // now three cables meet at the first socket
  const [line] = await lines();
  assert.equal(line.count, 1);
  near(await added('wire_3_25'), 0.6 + 1.5 + 3 * 2.4 + 2.4 + 2.4);
  await route(FLOOR);
  near(await added('wire_3_25'), 0.6 + 1.2 + 3 * 0.3 + 0.3 + 0.3);
});

test('chains of wall lamps and floor sockets', async () => {
  const wallLamps = [await place('bra', 500, 215), await place('bra', 700, 215)]; // 140 cm above the floor
  await cable('wire_3_15', board, ...wallLamps);
  near(await added('wire_3_15'), 0.45 + 1.5 + 2 * 1.3 + 1.3);
  await cable('wire_3_25', board, await place('floor_socket', 650, 350), socketA);
  near(await added('wire_3_25'), 0.45 + 1.2 + 0 + 0.3);
  await route(CEILING);
  near(await added('wire_3_25'), 0.45 + 1.5 + 2 * 2.7 + 2.4);
  await route(FLOOR);
});

// Plans converted from 22.5 keep heights as text. "120" + "30" once made 120.3 m out of 1.5 m.
test('a height stored as text is still a number', async () => {
  const height = (id, value) => call('update_objects', { collection: 'items', changes: [{ id: id.split('|')[0], set: { over_floor: { value } } }] });
  await cable('wire_3_25', board, socketA, socketC);
  for (const [id, value] of [[board, '120'], [socketA, '30'], [socketC, '30']]) await height(id, value);
  near(await added('wire_3_25'), 0.45 + 1.2 + 2 * 0.3 + 0.3);
  for (const [id, value] of [[board, 120], [socketA, 30], [socketC, 30]]) await height(id, value);
});

test('sockets and cable outlets on the ceiling are wired along it, without a drop', async () => {
  const socket = await place('ceiling_socket', 500, 400);
  for (const end of [socket, await place('ceiling_wire', 600, 400)]) {
    await cable('wire_3_25', board, end);
    for (const direction of [CEILING, FLOOR]) {
      await route(direction);
      near(await added('wire_3_25'), 0.3 + 1.5);
    }
    await call('history', { direction: 'undo' });
    await call('history', { direction: 'undo' });
    await call('history', { direction: 'undo' });
  }
  await cable('wire_3_25', board, socket, socketA);
  near(await added('wire_3_25'), 0.45 + 1.5 + 0 + 2.4);
});

test('fans and dome cameras hang on the ceiling, so their cables do not come down to the floor', async () => {
  await route(CEILING);
  for (const [name, type] of [['fan', 'wire_3_15'], ['fan_channel', 'wire_3_15'], ['dome_camera', 'wire_utp']]) {
    const end = await place(name, 500, name === 'dome_camera' ? 215 : 400);
    await cable(type, board, end);
    near(await added(type), 0.3 + 1.5);
    await call('history', { direction: 'undo' });
    await call('history', { direction: 'undo' });
  }
  await route(FLOOR);
});

test('a cable inside a wall goes from device to device, however many there are, but not through a door', async () => {
  await route(CEILING);
  const [first, second, third, key] = [await post(await place('socket', 560, 690)), await post(await place('socket', 650, 690)), await post(await place('socket', 740, 690)), await post(await place('light_switch', 830, 690))];
  await cable('wire_3_25', first, at(605, 698), second);
  near(await added('wire_3_25'), 0.3 - 0.02); // between two devices the core takes the straight 90 cm, not the 92 cm of the path
  await call('history', { direction: 'undo' });
  await cable('wire_3_25', first, at(605, 698), second, at(695, 698), third);
  near(await added('wire_3_25'), 0.45);
  await call('history', { direction: 'undo' });
  // The stretch without a bend in the wall goes over the ceiling, as between two sockets.
  await cable('wire_3_25', first, at(605, 698), second, third);
  near(await added('wire_3_25'), 0.45 + 2 * 2.4);
  await call('history', { direction: 'undo' });
  await cable('wire_3_15', second, at(695, 698), third, at(785, 698), key); // 30 cm and 90 cm above the floor
  near(await added('wire_3_15'), 0.45 + 0.6);
  await call('add_opening', { wall: south, type: 'doorway', distance: 900 - 695, width: 60 });
  near(await added('wire_3_15'), 0.45 + 2 * 2.4 + 0.6);
  await call('history', { direction: 'undo' });
  await call('add_opening', { wall: south, type: 'window', distance: 900 - 695, width: 60, height: 100, floor_height: 100 });
  near(await added('wire_3_15'), 0.45 + 0.6); // it passes under the window
  await call('history', { direction: 'undo' });
  await route(FLOOR);
});

test('a cable inside the walls goes round their corners too, but not through a door or across the room', async () => {
  const corner = at(898, 698), way = [at(898, 600), corner, at(600, 698)];
  for (const value of [CEILING, FLOOR]) {
    await route(value);
    await cable('wire_3_25', socketB, ...way, socketC);
    near(await added('wire_3_25'), 0.3);
    await call('history', { direction: 'undo' });
    // Round two corners, from the board at 120 cm to a socket at 30 cm.
    await cable('wire_3_25', board, at(202, 260), at(202, 202), at(898, 202), at(898, 260), socketA);
    near(await added('wire_3_25'), 0.3 + 0.9);
    await call('history', { direction: 'undo' });
  }
  await route(CEILING);
  await cable('wire_3_25', board, at(500, 300), socketA, at(898, 400), socketB, ...way, socketC); // only the first stretch lies on the ceiling
  near(await added('wire_3_25'), 0.6 + 1.5 + 2.4);
  await call('history', { direction: 'undo' });
  for (const bends of [[at(898, 600), at(800, 698)], [corner, at(600, 698), at(600, 600)], [at(800, 600)]]) { // cuts the corner, comes out of the wall, never was in one
    await cable('wire_3_25', socketB, ...bends, socketC);
    near(await added('wire_3_25'), 0.3 + 2 * 2.4);
    await call('history', { direction: 'undo' });
  }

  await cable('wire_3_25', socketB, ...way, socketC);
  for (const [opening, isShut] of [[{ type: 'doorway', width: 80 }, true], [{ type: 'window', width: 80, height: 100, floor_height: 100 }, false], [{ type: 'window', width: 80, height: 200, floor_height: 10 }, true]]) {
    await call('add_opening', { wall: south, distance: 900 - 760, ...opening });
    near(await added('wire_3_25'), 0.3 + (isShut ? 2 * 2.4 : 0));
    await call('history', { direction: 'undo' });
  }
  await call('add_opening', { wall: south, distance: 900 - 300, type: 'doorway', width: 80 }); // behind the last socket
  near(await added('wire_3_25'), 0.3);
  await call('history', { direction: 'undo' });

  // From a wall into a partition that ends on it, away from any end of the wall.
  await call('add_walls', { walls: [{ p1: at(400, 700), p2: at(400, 450) }] });
  const [beside, inside] = [await post(await place('socket', 460, 690)), await post(await place('socket', 408, 560))];
  await cable('wire_3_15', beside, at(430, 698), at(400, 698), at(400, 600), inside);
  near(await added('wire_3_15'), 0.3);
  for (let i = 0; i < 4; i++) await call('history', { direction: 'undo' });
  await route(FLOOR);
});

test('a cable counts as inside a wall only where the wall stands and is high enough', async () => {
  await route(CEILING);
  // The outer half of the corner belongs to the walls as well.
  await cable('wire_3_25', socketB, at(905, 600), at(905, 705), at(600, 705), socketC);
  near(await added('wire_3_25'), 0.3);
  await call('history', { direction: 'undo' });

  // On the sheet of the demolition the wall is still whole, on the sheet of cables two pieces stand for it.
  const beside = await post(await place('socket', 850, 690));
  for (const [inside, ...path] of [[0.3, socketB, at(898, 600), at(898, 698), at(600, 698), socketC], [0.25, beside, at(840, 698), at(600, 698), socketC]]) { // 5 cm: on one wall the core takes the straight way
    await cable('wire_3_25', ...path);
    near(await added('wire_3_25'), inside);
    await call('demolish', { section: { wall: south, from: 100, to: 200 } });
    for (const sheet of ['break_walls', 'cables']) {
      await call('show_sheet', { sheet });
      near(await added('wire_3_25'), 0.3 + 2 * 2.4);
    }
    await call('history', { direction: 'undo' });
    near(await added('wire_3_25'), inside);
    await call('history', { direction: 'undo' });
  }
  // An opening that has been taken out is a gap as well, until something is built there. A new wall in the gap carries the cable again.
  const { id: door } = await call('add_opening', { wall: south, type: 'doorway', distance: 150, width: 80 });
  await cable('wire_3_25', beside, at(840, 698), at(600, 698), socketC);
  near(await added('wire_3_25'), 0.3 + 2 * 2.4);
  await call('demolish', { openings: [door] });
  for (const sheet of ['break_walls', 'cables']) {
    await call('show_sheet', { sheet });
    near(await added('wire_3_25'), 0.3 + 2 * 2.4);
  }
  for (let i = 0; i < 3; i++) await call('history', { direction: 'undo' });
  await cable('wire_3_25', beside, at(840, 698), at(600, 698), socketC);
  await call('demolish', { section: { wall: south, from: 100, to: 200 } });
  await call('add_walls', { walls: [{ p1: at(800, 700), p2: at(700, 700) }], stage: 'new' });
  for (const sheet of ['break_walls', 'cables']) {
    await call('show_sheet', { sheet });
    near(await added('wire_3_25'), 0.25);
  }
  for (let i = 0; i < 4; i++) await call('history', { direction: 'undo' });

  // A partition of 90 cm between two devices: at 30 cm there is a way in it, at 120 cm there is none.
  for (const [height, over] of [[90, true], [130, false], [undefined, false]]) {
    await call('add_walls', { walls: [{ p1: at(500, 200), p2: at(500, 700), ...(height && { height }) }] });
    for (const [over_floor, isOutside] of [[120, over], [30, false]]) {
      const high = { props: { over_floor: { value: over_floor } } };
      const [one, other] = [await post(await place('socket', 560, 210, high)), await post(await place('socket', 560, 690, high))];
      await cable('wire_3_15', one, at(540, 202), at(500, 202), at(500, 698), at(540, 698), other);
      near(await added('wire_3_15'), 0.3 + (isOutside ? 2 * (2.7 - over_floor / 100) : 0));
      if (height === 90) { // what stays of it is as high as before
        const { id: low } = (await call('list_objects', { collection: 'walls' })).objects.find(wall => wall.height === 90);
        await call('demolish', { section: { wall: low, from: 200, to: 300 } });
        await call('show_sheet', { sheet: 'cables' });
        near(await added('wire_3_15'), 0.3 + 2 * (2.7 - over_floor / 100));
        await call('history', { direction: 'undo' });
      }
      for (let i = 0; i < 3; i++) await call('history', { direction: 'undo' });
    }
    await call('history', { direction: 'undo' });
  }

  // A low partition with a high one on it, and a device at 120 cm on the high one. The low one keeps its height when another part of it goes.
  await call('add_walls', { walls: [{ p1: at(500, 200), p2: at(500, 700), height: 90 }] });
  await call('add_walls', { walls: [{ p1: at(500, 450), p2: at(900, 450) }] });
  const [upper, lower] = [await post(await place('socket', 560, 210, { props: { over_floor: { value: 120 } } })), await post(await place('socket', 600, 460, { props: { over_floor: { value: 120 } } }))];
  await cable('wire_3_15', upper, at(540, 202), at(500, 202), at(500, 450), at(580, 450), lower);
  near(await added('wire_3_15'), 0.3 + 2 * 1.5);
  const { id: low } = (await call('list_objects', { collection: 'walls' })).objects.find(wall => wall.height === 90);
  await call('demolish', { section: { wall: low, from: 350, to: 450 } });
  await call('show_sheet', { sheet: 'cables' });
  near(await added('wire_3_15'), 0.3 + 2 * 1.5);
  for (let i = 0; i < 6; i++) await call('history', { direction: 'undo' });

  // Heights are counted from the finished floor, and only one of the two rooms has a screed of 8 cm.
  await call('add_walls', { walls: [{ p1: at(500, 450), p2: at(900, 450) }, { p1: at(500, 200), p2: at(500, 700) }] });
  const [bare, covered] = [await post(await place('socket', 600, 440)), await post(await place('socket', 490, 560))];
  await cable('wire_3_15', bare, at(580, 450), at(500, 450), at(500, 540), covered);
  near(await added('wire_3_15'), 0.3);
  const [west, east] = [await post(await place('socket', 440, 690)), await post(await place('socket', 560, 690))]; // on one wall, the partition ends between them
  await cable('wire_3_25', west, at(460, 698), at(540, 698), east);
  const level = await added('wire_3_25');
  near(level, 0.25); // the core takes the straight way here too
  const room = await page.evaluate(id => ITEMS[id.split('|s|')[0]].props.id_room, covered);
  await call('set_finish', { room, type: 'cap_wet', height: 8 });
  near(await added('wire_3_15'), 0.3 + 0.08);
  near(await added('wire_3_25'), level + 0.08);
  for (let i = 0; i < 8; i++) await call('history', { direction: 'undo' });

  // A camera hangs on the ceiling, though the catalogue puts it on a wall.
  for (const [x, y, ...bends] of [[600, 210, at(202, 260), at(202, 202), at(600, 202)], [210, 600, at(202, 340), at(202, 560)]]) {
    const camera = await place('dome_camera', x, y);
    await cable('wire_utp', board, ...bends, camera);
    near(await added('wire_utp'), 0.3 + 1.5);
    for (let i = 0; i < 2; i++) await call('history', { direction: 'undo' });
  }
  await route(FLOOR);
});

test('the reserve is added apart from the calculated length and stays with the project', async () => {
  await cable('wire_3_25', board, socketA);
  await call('show_sheet', { sheet: 'cables' });
  const [plain] = await lines();
  assert.equal(plain.length_with_reserve_m, plain.length_with_lifting_m);
  const field = page.locator('#wiring_reserve');
  const shown = async () => Number((await page.textContent('#wiring_reserve_length')).replace(',', '.'));
  await field.click();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('15');
  await page.keyboard.press('Tab');
  await field.evaluate(input => input.blur());
  const check = async percent => {
    const quantities = await call('get_quantities');
    const [line] = quantities.lines.filter(line => line.collection === 'cables_socket');
    assert.equal(quantities.cable_reserve_percent, percent);
    near(line.length_with_lifting_m, plain.length_with_lifting_m);
    near(line.length_with_reserve_m, plain.length_with_lifting_m * (1 + percent / 100));
    await page.waitForFunction(value => document.getElementById('wiring_reserve').value === value, String(percent));
    near(await shown(), line.length_with_reserve_m);
  };
  await check(15);
  await saved(page);
  await page.reload();
  await connected(page);
  await call('show_sheet', { sheet: 'cables' });
  await check(15);
  await call('get_overview');
  await call('set_cable_reserve', { percent: 10 });
  await check(10);
  await call('history', { direction: 'undo' });
  await check(15);
  await call('set_cable_reserve', { percent: 0 });
  await check(0);
  // On a phone the summary and the filter of cables are close; neither may cover the other.
  const desktop = page.viewportSize();
  await page.setViewportSize({ width: 400, height: 800 });
  for (const box of ['#wiring_lights', '#wiring_sockets']) {
    await page.uncheck(box, { timeout: 3000 });
    await page.check(box, { timeout: 3000 });
  }
  await page.setViewportSize(desktop);
});

test('two runs of the same cable from one board stay two lines', async () => {
  await cable('wire_3_25', board, socketA);
  await cable('wire_3_25', board, at(500, 350), socketB);
  const [line] = await lines();
  assert.equal(line.count, 2);
  near(await added('wire_3_25'), 2 * (0.3 + 1.2 + 0.3));
});

test('the totals of the wiring sheet match the take-off and ignore the filter', async () => {
  await cable('wire_3_25', board, socketA);
  await cable('wire_3_15', board, lamps[0]);
  await call('show_sheet', { sheet: 'cables' });
  const rows = await lines();
  const sum = key => rows.reduce((total, row) => total + row[key], 0).toFixed(2).replace('.', ',');
  const expected = ['2', sum('length_on_plan_m'), sum('length_with_lifting_m')];
  const shown = () => page.waitForFunction(values => ['wiring_line_count', 'wiring_total_length', 'wiring_full_length']
    .every((id, i) => document.getElementById(id).textContent === values[i]), expected, { timeout: 3000 });
  await shown();
  await page.uncheck('#wiring_lights');
  await shown();
  await assert.rejects(cable('wire_3_15', board, lamps[1]), /hidden lamps or sockets/);
  await page.check('#wiring_lights');
  await cable('wire_3_15', board, lamps[1]);
});

// The core joins a new line to whatever lies under the cursor, so the agent must not depend on the mouse.
test('a new line starts where the agent says, not where the mouse was left', async () => {
  for (const [type, collection] of [['wire_3_25', 'cables_socket'], ['led_strip', 'led_strips'], ['line_light', 'line_strips']]) {
    await cable(type, at(300, 250), at(500, 250));
    const draw = async (cursor, y) => {
      await page.evaluate(end => { mouse.end = end; }, cursor);
      const { created, updated } = await cable(type, at(300, y), at(500, y));
      assert.deepEqual([created[collection]?.length, updated[collection]], [1, undefined], `${type} is a separate line`);
      const { objects } = await call('list_objects', { collection });
      const { points } = objects.find(({ id }) => id === created[collection][0]);
      assert.deepEqual(points.map(({ point }) => point), [at(300, y), at(500, y)]);
    };
    await draw(null, 350); // the page has just been loaded
    await draw(at(400, 250), 400); // the mouse rests on the first line
    const { updated } = await cable(type, at(400, 250), at(400, 300));
    assert.equal(updated[collection].length, 1, `${type} can still branch off from a point of an existing line`);
  }
});

test('light groups: keys of a double switch and control from two places', async () => {
  const double = await post(await place('light_switch_double', 215, 500));
  const through = [await post(await place('light_switch_through', 215, 600)), await post(await place('light_switch_through', 885, 600))];
  await cable('cable', double, lamps[0]);
  await cable('cable', double, lamps[1]);
  for (const id of through) await cable('cable', id, lamps[2]);
  const { light_groups: groups } = await call('get_overview');
  assert.equal(groups.length, 3);
  assert.deepEqual(groups.filter(group => double in group.members).map(group => group.keys[double]).sort(), [1, 2]);
  const both = groups.find(group => lamps[2] in group.members);
  assert.deepEqual(Object.keys(both.members).sort(), [...through, lamps[2]].sort());
  assert.equal(new Set(groups.map(group => group.color)).size, 3, 'every group has its own colour');
});

test('lighting is shown and hidden by its own switches, whatever wires are chosen', async () => {
  await call('connect', { type: 'led_strip', path: [at(400, 300), at(600, 300)] });
  await call('connect', { type: 'line_light', path: [at(400, 380), at(600, 380)] });
  // How much of each kind can be seen: 1 is everything, 0 is nothing.
  const lighting = () => page.evaluate(ids => {
    const seen = value => Object.values(value).flatMap(image => [image?.node, image?.[0]?.node]).some(node =>
      node instanceof SVGElement && node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && node.getBoundingClientRect().width > 0);
    const share = list => list.filter(seen).length / list.length;
    const strips = storage => share(Object.values(storage).filter(value => value?.vertexes));
    return { lamps: share(ids.map(id => ITEMS[id])), led: strips(LED_STRIPS), line: strips(LINE_STRIPS) };
  }, lamps);
  const colour = () => page.evaluate(() => document.querySelector('[is_tree_line][LedStrip]').getAttribute('stroke'));
  const all = { lamps: 1, led: 1, line: 1 }, none = { lamps: 0, led: 0, line: 0 };

  await call('show_sheet', { sheet: 'cables' });
  for (const tab of ['power', 'lowcurrent', 'light', 'earth', 'all']) {
    await page.click(`.electric_wires_tab[data-type="${tab}"]`);
    assert.deepEqual(await lighting(), all, tab);
    await page.uncheck('#wiring_lights');
    assert.deepEqual(await lighting(), none, `${tab}, off`);
    await page.check('#wiring_lights');
    assert.deepEqual(await lighting(), all, `${tab}, on again`);
  }

  await call('show_sheet', { sheet: 'light' });
  const own = await colour();
  const plan = () => page.evaluate(() => { const { led_strips, line_strips, items } = project.copy(); return JSON.stringify({ led_strips, line_strips, items }); });
  const before = await plan();
  await call('show_sheet', { sheet: 'ceiling' });
  assert.deepEqual(await lighting(), all, 'the sheet of ceilings shows lighting from the start');
  await call('show_sheet', { sheet: 'furniture' });
  assert.deepEqual(await lighting(), none);
  const press = () => page.evaluate(() => $('#lights').trigger('mousedown'));
  await press();
  assert.deepEqual(await lighting(), all);
  // On a sheet of another trade it is a background: the mouse must not catch it.
  const spot = await page.evaluate(() => {
    const line = Object.values(LED_STRIPS).find(value => value?.vertexes), box = Object.values(line.nodes)[0].circle.node.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  });
  await page.mouse.move(spot.x, spot.y);
  await page.mouse.down();
  await page.mouse.move(spot.x + 60, spot.y + 40, { steps: 5 });
  await page.mouse.up();
  await page.mouse.click(spot.x, spot.y, { button: 'right' });
  assert.equal(await page.locator('.contextmenu:visible').count(), 0);
  assert.equal(await plan(), before);
  await press();
  assert.deepEqual(await lighting(), none);
  await call('show_sheet', { sheet: 'light' });
  assert.deepEqual(await lighting(), all);
  assert.equal(await colour(), own, 'its own sheet gives the strip its colour back');
});

test('several lamps can be selected and deleted only on their own sheet', async () => {
  // Off the centre, where a number of a dimension may lie.
  const spot = id => page.evaluate(id => { const { x, y, width, height } = ITEMS[id].image.node.getBoundingClientRect(); return [x + width / 2 + 5, y + height / 2 - 5]; }, id);
  const left = ids => page.evaluate(ids => ids.filter(id => ITEMS[id]).length, ids);
  for (const [sheet, tab, expected] of [['cables', 'power', 2], ['cables', 'all', 2], ['light_connections', '', 2], ['light', '', 0]]) {
    const pair = [await place('lightspot', 350, 600), await place('lightspot', 420, 600)];
    await call('show_sheet', { sheet });
    if (tab) await page.click(`.electric_wires_tab[data-type="${tab}"]`);
    await page.keyboard.down('Control');
    for (const id of pair) {
      const [x, y] = await spot(id);
      await page.mouse.move(x - 3, y);
      await page.mouse.move(x, y, { steps: 3 });
      await page.mouse.down();
      await page.mouse.up();
    }
    await page.keyboard.up('Control');
    await page.keyboard.press('Delete');
    assert.equal(await left(pair), expected, `${sheet} ${tab}`);
    if (expected) await call('delete_objects', { collection: 'items', ids: pair });
  }
});

test('wiring, light groups and lengths survive a reload unchanged', async () => {
  await route(CEILING);
  await cable('wire_3_25', board, at(500, 350), socketB);
  await cable('wire_3_15', board, lamps[0]);
  const state = async () => ({ drawing: await page.evaluate(() => {
    const { cables, cables_socket, led_strips, line_strips, items } = JSON.parse(JSON.stringify(project.copy()));
    return { cables, cables_socket, led_strips, line_strips, items };
  }), lines: await lines() });
  const before = await state();
  assert.equal(Object.keys(before.drawing.cables).length, 3);
  await saved(page);
  await page.reload();
  await connected(page);
  await call('get_overview');
  await call('show_sheet', { sheet: 'cables' });
  assert.deepEqual(await state(), before);
});
