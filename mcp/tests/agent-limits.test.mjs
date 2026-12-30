// The edges of what agents may change: the history of the user, objects that the core deletes by itself, cables and their devices.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, saved, startEditor } from './harness.mjs';

const editor = await startEditor(), { call, refused } = editor;
after(editor.close);
let page, walls, shield, frame, cable;
const place = async (name, x, y, more, sheet) => (await call('add_items', { items: [{ name, ...at(x, y), ...more }], ...(sheet && { sheet }) })).ids[0];
const record = async (id, collection = 'items') => (await call('get_objects', { collection, ids: [id] })).objects[0];
const set = (id, fields, collection = 'items') => call('update_objects', { collection, changes: [{ id, set: fields }] });
const erase = (...ids) => call('delete_objects', { collection: 'items', ids });
const undo = more => call('history', { direction: 'undo', ...more });
const reserve = () => page.evaluate(() => wiringLayers.reserve);
// What the user does with the mouse: the drawing changes and the editor saves a step.
const byUser = change => page.evaluate(change => { eval(change); project.localSave(); }, change);
const steps = () => page.evaluate(() => [copy_counter, copy_counter_max_value]);

before(async () => {
  page = await editor.openPage();
  walls = await editor.addRoom(200, 200, 900, 700);
  shield = await place('electric_shield', 215, 400);
  frame = await place('socket', 300, 215, { posts: ['socket'] });
  const post = (await record(frame)).socket_group[1].id;
  ({ created: { cables_socket: [cable] } } = await call('connect', { type: 'wire_3_25', path: [{ id: shield }, at(400, 450), { id: `${frame}|s|${post}` }] }));
});

test('a change of the user on another sheet is not taken for opening the sheet', async () => {
  await call('show_sheet', { sheet: 'sockets' });
  await call('set_cable_reserve', { percent: 10 });
  await call('show_sheet', { sheet: 'cables' });
  await byUser('wiringLayers.reserve = 15');
  await call('get_overview');
  await refused(() => undo(), /was not made by an agent/);
  assert.equal(await reserve(), 15);
  await undo({ users_step: true });
  assert.equal(await reserve(), 10);
  // The user only opens a sheet: that is a step of the core, but no work of the user.
  await page.evaluate(() => $('#groups_navi .groups_navi_item[data-plan="light"]').click());
  await page.waitForFunction(() => plan === 'light');
  await call('get_overview');
  await undo();
  assert.equal(await reserve(), 0);
});

test('a sheet is open and a step is read only when the core has done it', async () => {
  // Timers of earlier clicks and the end of a save clear the signs that the core is busy. Here that comes long before the drawing: all timers of 50 to
  // 100 ms are ten times slower, so it does not depend on the speed of the computer.
  await page.evaluate(() => {
    const native = window.usualTimeout = window.setTimeout;
    window.setTimeout = (work, ms, ...more) => native(work, ms >= 50 && ms < 100 ? ms * 10 : ms, ...more);
    document.addEventListener('click', window.tooEarly = () => {
      for (let ms = 5; ms < 450; ms += 20) native(() => { undo_redo_process = false; $('#planner_container').removeClass('plan_change'); $('#fog').hide(); }, ms);
    }, true);
  });
  try {
    const was = await steps(), { revision, sheet } = await call('get_overview'), other = sheet === 'sockets' ? 'create_walls' : 'sockets';
    for (const name of ['init', other, 'floor', sheet]) assert.equal((await call('show_sheet', { sheet: name })).sheet, name);
    assert.deepEqual(await steps(), was);
    await refused(() => call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(550, 450) }] }), /No room wall within 60 cm/);
    await call('set_cable_reserve', { percent: 25 });
    await call('show_sheet', { sheet: other });
    // The step before was made on another sheet, and the core opens that one.
    assert.equal((await undo()).sheet, await page.evaluate(() => agentBridge.activeSheet()));
    assert.equal((await call('get_overview')).revision, revision);
  } finally {
    await page.evaluate(() => { document.removeEventListener('click', tooEarly, true); window.setTimeout = usualTimeout; });
  }
});

test('what the user does while a step is undone is not undone as well', async () => {
  for (const percent of [20, 25]) await call('set_cable_reserve', { percent });
  const was = await steps(), meanwhile = change => page.evaluate(change => document.querySelector('.footer_bar_tool.undo').addEventListener('click', () => setTimeout(() => { eval(change); project.localSave(); }, 40), { once: true }), change);
  await meanwhile('wiringLayers.reserve = 35');
  await assert.rejects(undo(), /The user has changed the drawing meanwhile/);
  assert.deepEqual([await reserve(), await steps()], [35, was]);
  await call('get_overview');
  await refused(() => undo(), /was not made by an agent/);
  // Here the user goes one more step back and changes something there, so the number of the step is the expected one.
  await meanwhile('copy_counter--; wiringLayers.reserve = 45');
  await assert.rejects(undo({ users_step: true }), /The user has changed the drawing meanwhile/);
  assert.equal(await reserve(), 45);
  await call('get_overview');
  await undo({ users_step: true });
  // Some menus only mark the drawing as changed. Here the first step to undo has only opened a sheet, and the next click would take the change away.
  await call('set_cable_reserve', { percent: 25 });
  const [last] = await steps();
  for (const sheet of ['floor', 'light', 'floor']) await page.evaluate(sheet => agentBridge.press($(`#groups_navi .groups_navi_item[data-plan="${sheet}"]`).last()[0]), sheet);
  assert.ok((await steps())[0] > last);
  await call('get_overview');
  await page.evaluate(() => document.querySelector('.footer_bar_tool.undo').addEventListener('click', () => setTimeout(() => { wiringLayers.reserve = 55; project.need_saving = 1; }, 40), { once: true }));
  await assert.rejects(undo(), /The user has changed the drawing meanwhile/);
  assert.equal(await reserve(), 55);
  await call('get_overview');
  await undo({ users_step: true });
  await undo();
});

test('an edit that changes nothing leaves "redo" to the user', async () => {
  const sofa = await place('sofa', 450, 450), signs = value => `Object.values(ROOMS2)[0].pr_signs = ${JSON.stringify(value)}`;
  // As the menu leaves it when the user has hidden two elevations and shown one of them again.
  await byUser(signs([{ disable: 0, disabled: 1 }, { disable: 0, disabled: 0 }, { disable: 0 }, { disable: 0 }]));
  await byUser(`ITEMS['${sofa}'].props.width = 120`);
  await call('get_overview');
  await undo({ users_step: true });
  const was = await steps(), { id, ...whole } = await record(sofa), { revision } = editor;
  for (const reply of [await set(sofa, whole), await call('set_cable_reserve', { percent: 0 })]) {
    assert.match(String(reply.notices), /Nothing has changed/);
    assert.equal(reply.revision, revision);
  }
  assert.deepEqual(await steps(), was);
  await call('history', { direction: 'redo', users_step: true });
  assert.equal((await record(sofa)).width, 120);
  await byUser(signs([]));
  await call('get_overview');
  await erase(sofa);
});

test('no edit deletes an object by the way', async () => {
  const { id: door } = await call('add_opening', { wall: walls[1], type: 'door', distance: 300 }), opening = fields => set(walls[1], { holes: { [door]: fields } }, 'walls');
  for (const width of [0, -5, 5, 49]) await refused(() => opening({ width }), /is a number from|allows 50 to 600 cm/);
  await refused(() => set(walls[1], { holes: { [door]: null } }, 'walls'), /Use delete_objects/);
  await refused(() => opening({ height: 300 }), /end 300 cm above the floor/);
  await refused(() => opening({ pc: at(900, 520) }), /cannot be changed here.*"p1d"/);
  await refused(() => opening({ type: 'window' }), /cannot be changed here.*add_opening/);
  await refused(() => opening({ opening: 'sideways' }), /cannot be "sideways"\. Now it is "/);
  const { id: window } = await call('add_opening', { wall: walls[1], type: 'window_balcony', distance: 120 });
  await refused(() => opening({ p1d: 200 }), new RegExp(`would overlap "${window}"`));
  await set(walls[1], { holes: { [window]: { width: 200 } } }, 'walls');
  const { width, window_width, door_width } = (await record(walls[1], 'walls')).holes[window];
  assert.deepEqual([width, window_width + door_width], [200, 200], 'a balcony block is a window and a door side by side');
  // Its place follows the wall.
  await opening({ p1d: 400 });
  assert.equal((await record(walls[1], 'walls')).holes[door].pc.y, 600);
  await call('delete_objects', { collection: 'openings', ids: [door, window] });

  for (const [x, y] of [[0, 0], [0.0001, 0], [0, 95000]]) await refused(() => call('add_items', { items: [{ name: 'sofa', x, y }] }), /not on the drawing/);
  const sofa = await place('sofa', 450, 450);
  await refused(() => call('update_objects', { collection: 'items', changes: [{ id: sofa, set: { pc: { x: 0, y: 0 } } }] }), /not on the drawing/);
  for (const value of [false, 0, null, []]) await refused(() => place('sofa', 600, 450, { props: { socket_group: value } }), /pass "socket_group" as the name/);
  await erase(sofa);
  // Right where a wall begins there is no direction to measure from.
  const { objects: [{ points }] } = await call('list_objects', { collection: 'rooms2' }), corner = await call('add_items', { items: [{ name: 'electric_shield', ...points[0] }] });
  const { pc } = await record(corner.ids[0]);
  assert(Number.isFinite(pc.x) && Number.isFinite(pc.y), JSON.stringify(pc));
  await erase(...corner.ids);
});

test('objects do not take what belongs to others', async () => {
  const [one, two, sensor, sofa] = [await place('water_leakage_panel', 500, 215), await place('water_leakage_panel', 600, 215), await place('water_leakage_sensor', 500, 400), await place('sofa', 600, 500)];
  await byUser(`ITEMS['${one}'].props.water_sensors = ['${sensor}']; ITEMS['${sensor}'].props.water_panel_id = '${one}'`);
  await call('get_overview');
  await refused(() => set(two, { water_sensors: [sensor, sofa] }), /"water_sensors" .* no field|no field "water_sensors"|cannot be changed here/);
  await refused(() => set(one, { water_sensors: [sensor, sofa] }), /"water_sensors" of .* cannot be changed here/);
  await refused(() => set(sensor, { water_panel_id: two }), /cannot be changed here/);
  await refused(() => set(sofa, { id_room: 'no-room' }), /cannot be changed here/);
  await refused(() => set(sofa, { name: 'electric_shield' }), /cannot become "electric_shield".*add another/);
  await refused(() => set(sofa, { plan: { furniture: 0 } }), /"plan\.furniture" is a positive number, or null/);
  await refused(() => set(sofa, { plan: { cables: 1 } }), /"cables" is not a sheet of "sofa"/);
  await refused(() => set(sofa, { over_floor: { value: 10 } }), /"sofa" .* has no mounting height/);
  for (const width of [0, -20]) await refused(() => set(sofa, { width }), /"width" is a number from/);
  await refused(() => set(sofa, { demount: 1 }), /cannot be changed here.*delete_objects/);
  await refused(() => set(sofa, { field_view: 1 }), /has no "field_view": it is for cameras/);
  await erase(one, two, sofa);
  // What the editor works out is not an edit either, and the reply says so.
  const { neighbors } = await record(walls[0], 'walls');
  const was = editor.revision, { notices, revision } = await set(walls[0], { neighbors: { ...neighbors, unknown: '' } }, 'walls');
  assert.match(String(notices), /Left as it was.*"neighbors".*Nothing has changed/);
  assert.equal(revision, was);
  await refused(() => set(walls[0], { demount: 1 }, 'walls'), /Use demolish/);
  await refused(() => set(walls[0], { material: 'glass' }, 'walls'), /belongs to a new partition/);
});

test('an old board is demolished with "demolish" and keeps the names of its sheets', async () => {
  const old = await place('electric_shield_old', 885, 300, {}, 'init');
  await refused(() => set(old, { demount: 1 }), /Use demolish/);
  await call('demolish', { items: [old] });
  assert.equal((await record(old)).demount, 1);
  await call('demolish', { items: [old], undo: true });
  await erase(old);
  const boiler = await place('gas_boiler', 885, 300, {}, 'init'), { plan } = await record(boiler);
  assert.deepEqual(plan, { a: 1 });
  await set(boiler, { plan: { a: null, init: 1 } });
  assert.deepEqual((await record(boiler)).plan, plan, 'records call this sheet "a"');
  assert.equal(await page.evaluate(id => ITEMS[id].isAvailable(true), boiler), true);
  await refused(() => set(boiler, { plan: { init: null } }), /has to stay on one sheet/);
  await erase(boiler);
  // This sheet has two names in records too, and an object that keeps only one of them would be on no sheet at all.
  const outlet = await place('waterspot_cold', 600, 215, {}, 'waterplan');
  assert.deepEqual((await call('list_objects', { collection: 'items', name: 'waterspot_cold' })).objects.map(({ sheets }) => sheets), [['waterplan']]);
  for (const sheet of ['water', 'waterplan']) await refused(() => set(outlet, { plan: { [sheet]: null } }), /has to stay on one sheet/);
  await erase(outlet);
});

test('a cable keeps its ends and its devices know its type', async () => {
  const { id, ...whole } = await record(cable, 'cables_socket'), end = whole.vertexes.at(-1).id;
  const other = await place('socket', 600, 215), stranger = `${other}|s|${(await record(other)).socket_group[0].id}`;
  for (const name of [`${frame}|s|missing`, stranger]) {
    await refused(() => set(cable, { vertexes: whole.vertexes.map(vertex => vertex.id === end ? { ...vertex, id: name } : vertex) }, 'cables_socket'), /can only change the "point" of its bends/);
    await refused(() => set(cable, { items: { ...whole.items, [name]: 'electrospot' } }, 'cables_socket'), /cannot be changed here.*connect/);
  }
  await refused(() => set(cable, { vertexes: whole.vertexes.slice(1) }, 'cables_socket'), /Pass the whole list/);
  const bent = whole.vertexes.map(vertex => vertex.type === 'node' ? { ...vertex, point: at(420, 500) } : vertex);
  await set(cable, { vertexes: bent }, 'cables_socket');
  const now = await record(cable, 'cables_socket');
  assert.deepEqual(now.vertexes.find(({ type }) => type === 'node').point, at(420, 500));
  assert.notEqual(now.length, whole.length, 'the length follows');

  await refused(() => set(cable, { type: 'wire_utp' }, 'cables_socket'), /cannot become.*different devices/);
  await set(cable, { type: 'wire_3_15' }, 'cables_socket');
  const known = await page.evaluate(([shield, frame]) => [ITEMS[shield].props, ITEMS[frame].props.socket_group[1]].map(({ cables_socket }) => cables_socket), [shield, frame]);
  assert.deepEqual(known.map(({ cable_wire_3_15_id, cable_wire_3_25_id }) => [[cable_wire_3_15_id].flat(), [cable_wire_3_25_id].flat().filter(Boolean)]), [[[cable], []], [[cable], []]]);
  assert.equal((await record(cable, 'cables_socket')).type, 'wire_3_15');
  assert((await call('get_quantities')).lines.some(({ type }) => type === 'wire_3_15'));
  await refused(() => set(cable, { vertexes: whole.vertexes.map((vertex, i) => vertex.type === 'node' ? { ...vertex, point: whole.vertexes[i - 1].point } : vertex) }, 'cables_socket'), /would be in one place/);
  await erase(other);
  assert.equal((await record(cable, 'cables_socket')).id, cable);
});

test('a post with cables only becomes a device that takes them', async () => {
  const [free, wired] = (await record(frame)).socket_group, turn = name => set(frame, { socket_group: [free, { id: wired.id, name }] });
  for (const name of ['socket_tv', 'light_switch']) await refused(() => turn(name), /has a cable.*other cables/);
  await refused(() => set(frame, { socket_group: [{ ...free, cables_socket: wired.cables_socket }, wired] }), /lists the lines that are joined to post/);
  await refused(() => set(frame, { socket_group: [{ ...free, layer: 3 }, wired] }), /"layer" .* is 1 or 2/);
  await turn('socket_ip44');
  assert.deepEqual((await record(frame)).socket_group.map(({ id, name }) => [id, name]), [[free.id, free.name], [wired.id, 'socket_ip44']]);
  await refused(() => set(frame, { socket_group: [free, { ...wired, name: 'socket_ip44' }, { name: 'socket', cables_socket: wired.cables_socket }] }), /a new one has none.*Use connect/);
  await refused(() => set(frame, { socket_group: [free, { ...wired, name: 'socket_ip44' }, { name: ['socket'] }] }), /cannot be placed in a frame/);
  const switches = await place('light_switch_double', 300, 685), lamps = [await place('lightspot', 300, 600), await place('lightspot', 400, 600)];
  const [key] = (await record(switches)).socket_group;
  for (const id of lamps) await call('connect', { type: 'cable', path: [{ id: `${switches}|s|${key.id}` }, { id }] });
  await refused(() => set(switches, { socket_group: [{ id: key.id, name: 'light_switch' }] }), /has a cable.*1 keys for 2 groups/);
  await set(switches, { socket_group: [{ id: key.id, name: 'light_switch_triple' }] });
  // Keys that the user has chosen stay as they are.
  const { light_groups } = await call('get_overview'), id = `${switches}|s|${key.id}`, group = light_groups.find(({ keys }) => keys[id] === 2);
  await call('set_light_group', { group: group.id, switch: id, key: 3 });
  const keys = async () => (await call('get_overview')).light_groups.map(({ keys }) => keys[id]).sort();
  assert.deepEqual(await keys(), [1, 3]);
  await refused(() => set(switches, { socket_group: [{ id: key.id, name: 'light_switch_double' }] }), /is on key 3, and it has 2\..*set_light_group/);
  await refused(() => set(switches, { socket_group: [{ id: key.id, name: 'light_dimmer' }] }), /is on key 3, and it has 1/);
  await set(switches, { socket_group: [{ id: key.id, name: 'light_switch_triple' }, { name: 'socket' }], fixture_shutters: { value: 'without_shutters' } });
  assert.deepEqual([await keys(), (await record(switches)).fixture_shutters.value], [[1, 3], 'without_shutters'], 'shutters belong to the new socket');
  await erase(switches, ...lamps);
});

test('options have a list of values', async () => {
  await refused(() => set(frame, { fixture_color: { value: 'black' } }), /"fixture_color" is an object.*"black_matte"/);
  await refused(() => set(frame, { fixture_color: { valeu: 'graphite' } }), /"fixture_color" is an object/);
  await refused(() => set(shield, { electric_direction: { valeu: '2' } }), /"electric_direction" is an object.*"2"/);
  await refused(() => place('electric_shield', 885, 500, { props: { electric_direction: '2' } }), /"electric_direction" is an object/);
  await refused(() => set(shield, { fixture_color: { value: 'graphite' } }), /has no "fixture_color"/);
  await set(frame, { fixture_color: { value: 'graphite' }, fixture_class: { value: 'premium' } });
  const { fixture_color } = await record(frame);
  assert.deepEqual(fixture_color, { value: 'graphite', title: 'Графит' });
  assert.equal((await record(frame)).fixture_class.value, 'premium');
  assert.match(JSON.stringify((await call('get_quantities')).equipment), /graphite|Графит/);
});

test('a frame of several kinds goes to the sheets of all its devices', async () => {
  for (const [name, posts, sheet] of [['socket', ['light_switch'], 'light_connections'], ['light_switch', ['socket'], 'sockets']]) {
    const id = await place(name, 600, 215, { posts }, sheet), { plan, socket_group } = await record(id);
    assert.deepEqual([Object.keys(plan).sort(), socket_group.map(({ name }) => name)], [['light_connections', 'sockets'], [name, ...posts]]);
    await erase(id);
  }
});

test('a frame can be copied when it is not on the plan any more', async () => {
  const id = await place('socket', 600, 215, { posts: ['socket_tv'] }), whole = await record(id);
  await erase(id);
  assert(whole.socket_group[0].center);
  const other = await place('light_switch', 700, 215); // the only frame besides the wired one
  const copy = await place('socket_group', 600, 215, { props: whole });
  assert.deepEqual((await record(copy)).socket_group.map(({ name }) => name), ['socket', 'socket_tv']);
  await erase(copy, other);
});

test('a new device keeps what the catalogue says about the rest', async () => {
  const made = async (name, props, more) => { const id = await place(name, 600, 215, { props, ...more }), item = await record(id); await erase(id); return item; };
  assert.equal((await made('electric_shield', { over_floor: { display: true } })).over_floor.value, 120);
  const { over_floor } = await made('light_switch', { over_floor: { value: 110 } });
  assert.deepEqual([over_floor.value, over_floor.display], [110, true]);
  assert.equal((await made('socket_group', { socket_group: [{ name: 'light_switch' }] })).over_floor.value, 90);
  assert.equal((await made('electric_shield', { over_floor: { from_ceiling: { distance: 40 } } })).over_floor.value, 230);
  await refused(() => place('light_switch', 600, 215, { width: 40, height: 22 }), /size of a frame follows/);
  const mixed = await place('light_switch', 600, 215, { posts: ['socket'], props: { fixture_shutters: { value: 'without_shutters' } } }, 'sockets');
  assert.equal((await record(mixed)).fixture_shutters.value, 'without_shutters');
  await erase(mixed);
  // What a record cannot have, its copy has not either.
  const board = await place('electric_shield_old', 885, 300, {}, 'init');
  await call('demolish', { items: [board] });
  const again = await place('electric_shield_old', 885, 500, { props: await record(board) }, 'init');
  assert.deepEqual([(await record(board)).demount, (await record(again)).demount ?? 0], [1, 0]);
  await erase(again, board);
  for (const [props, message] of [[{ width: 0 }, /"width" is a number from/], [{ demount: 1 }, /cannot be set/], [{ radius_view: 5 }, /for cameras/]]) await refused(() => place('sofa', 600, 450, { props }), message);
  const camera = await place('dome_camera', 600, 215, { props: { radius_view: 5 } }), sofa = await record(await place('sofa', 600, 450));
  await refused(() => set(camera, { radius_view: 200 }), /from 0.1 to 10/);
  await refused(() => place('sofa', 600, 450, { props: { ...sofa, plan: { furniture: 0 } } }), /has to stay on one sheet/);
  await refused(() => place('sofa', 600, 450, { props: { ...sofa, plan: {} } }), /has to stay on one sheet/);
  await refused(() => place('sofa', 600, 450, { props: { ...sofa, field_view: 1 } }), /for cameras/);
  await erase(sofa.id, camera);
  await refused(() => place('sofa', 600, 450, { props: { id_room: 'x' } }), /"id_room" of a new object cannot be set/);
  await refused(() => place('sofa', 600, 450, { props: { pc: at(1, 1) } }), /"pc" of a new object cannot be set.*x, y/);
});

test('a device on a wall faces its room', async () => {
  const box = await place('electric_box_wall', 885, 400), { angle } = await record(box);
  await refused(() => set(box, { angle: angle + 90 }), /is on a wall and turns with it/);
  await erase(box);
  // A partition 10 cm thick: 449.8 is a little nearer to its left face.
  const { ids: [partition] } = await call('add_walls', { walls: [{ p1: at(650, 200), p2: at(650, 700) }] });
  const left = await place('socket', 649.8, 400), right = await place('socket', 660, 500);
  assert((await record(left)).pc.x < 650);
  await set(right, { pc: at(649.8, 500) });
  assert((await record(right)).pc.x < 650, 'the nearer side');
  await erase(left, right);
  await call('delete_objects', { collection: 'walls', ids: [partition] });
});

test('heights are checked against the ceiling only when they grow', async () => {
  await call('set_ceiling_height', { height: 130 });
  const { id, ...whole } = await record(shield);
  await set(shield, { over_floor: { display: !whole.over_floor.display } });
  assert.equal(Boolean((await record(shield)).over_floor.display), !whole.over_floor.display);
  await set(shield, { ...whole, width: whole.width + 1 });
  await set(shield, { over_floor: { value: 115 } }); // still too high, but lower than before
  await refused(() => set(shield, { over_floor: { value: 119 } }), /above the ceiling.*at most 105 cm/);
  await call('set_ceiling_height', { height: 270 });
  await set(shield, { over_floor: { value: 120 }, width: whole.width });
  await refused(() => set(shield, { self_height: -25 }), /"self_height" is a number from 0/);
  const tall = await place('electric_shield', 885, 300);
  await set(tall, { self_height: 305 });
  await refused(() => set(tall, { over_floor: { value: 200 } }), /305 cm high itself.*not fit here at any height/);
  await erase(tall);
});

test('a height counts either from the floor or from the ceiling', async () => {
  const box = await place('electric_box_wall', 885, 400);
  assert.equal((await record(box)).over_floor.from_ceiling.distance, 30);
  await refused(() => set(box, { over_floor: { value: 180, from_ceiling: { distance: 70 } } }), /Pass one of them/);
  await refused(() => set(box, { over_floor: { from_ceiling: { distance: 410 } } }), /under the floor/);
  const { over_floor } = await record(box);
  await set(box, { over_floor: { ...over_floor, from_ceiling: { distance: 70 } } });
  assert.deepEqual((({ value, from_ceiling }) => [value, from_ceiling.distance])((await record(box)).over_floor), [200, 70]);
  await call('set_ceiling_height', { height: 280 });
  assert.equal((await record(box)).over_floor.value, 210, 'it still follows the ceiling');
  await call('set_ceiling_height', { height: 270 });
  await set(box, { over_floor: { value: 180 } });
  assert.equal((await record(box)).over_floor.from_ceiling, undefined);
  await refused(() => place('electric_shield', 885, 500, { props: { over_floor: { from_ceiling: { distance: 40, height: 7 }, value: 150 } } }), /Pass one of them/);
  // The very ceiling is a distance too, and "vd" is the note of the editor about its default.
  await set(box, { over_floor: { from_ceiling: { distance: 0 }, vd: 'anything' } });
  const { value, vd, from_ceiling } = (await record(box)).over_floor;
  assert.deepEqual([value, vd, from_ceiling.distance], [270, over_floor.vd, 0]);
  await refused(() => set(box, { over_floor: { value: 180, from_ceiling: { distance: 70, height: 180 } } }), /Pass one of them/);
  await set(box, { over_floor: { from_ceiling: { distance: 250 } } });
  await call('set_ceiling_height', { height: 230 });
  await set(box, { over_floor: { display: true } }); // it was there before, and the agent has not made it worse
  assert.equal(Boolean((await record(box)).over_floor.display), true);
  await refused(() => set(box, { over_floor: { from_ceiling: { distance: 251 } } }), /under the floor/);
  await call('set_ceiling_height', { height: 270 });
  await erase(box);
  // A board is as high on one sheet as on another.
  const board = await place('electric_shield', 885, 400);
  await refused(() => set(board, { plan: { cables: null }, over_floor: { value: 265 } }), /above the ceiling.*at most 245 cm/);
  await erase(board);
});

test('walls, columns and beams follow their new points', async () => {
  const { id: pillar } = await call('add_pillar', { point: at(500, 500) }), { id: beam } = await call('add_beam', { p1: at(210, 600), p2: at(890, 600) });
  await set(pillar, { pc: at(520, 500), width: 40 }, 'pillars');
  const { p1, p3 } = await record(pillar, 'pillars');
  assert.deepEqual([p1.x, p3.x].map(Math.round).sort(), [500, 540]);
  await set(beam, { p1: at(210, 620), p2: at(890, 620) }, 'rigels');
  assert.deepEqual((await record(beam, 'rigels')).polygon.map(({ y }) => Math.round(y)).sort(), [605, 605, 635, 635]);
  await call('delete_objects', { collection: 'pillars', ids: [pillar] });
  await call('delete_objects', { collection: 'rigels', ids: [beam] });
  const { ids: [wall] } = await call('add_walls', { stage: 'new', walls: [{ p1: at(600, 400), p2: at(800, 400) }] });
  const { id: door } = await call('add_opening', { wall, type: 'door', distance: 100 });
  await set(wall, { p1: at(600, 420), p2: at(800, 420) }, 'walls');
  const moved = await record(wall, 'walls');
  assert.deepEqual([moved.p1.y, moved.p2.y, moved.holes[door].pc.y].map(Math.round), [420, 420, 420]);
  await refused(() => set(wall, { p2: at(601, 420) }, 'walls'), /longer than 3 cm/);
  await refused(() => set(wall, { p2: at(690, 420) }, 'walls'), new RegExp(`Opening "${door}" does not fit`));
  await call('delete_objects', { collection: 'walls', ids: [wall] });
  // Two walls of the room and their common corner, there and back.
  const [{ id: room, name }] = (await call('get_overview')).rooms;
  for (const x of [950, 900]) {
    await call('update_objects', { collection: 'walls', changes: [{ id: walls[0], set: { p2: at(x, 200) } }, { id: walls[1], set: { p1: at(x, 200), p2: at(x, 700) } }, { id: walls[2], set: { p1: at(x, 700) } }] });
    const [top, right] = [await record(walls[0], 'walls'), await record(walls[1], 'walls')];
    assert.deepEqual([top.p2.x, right.p1.x, right.p2.x].map(Math.round), [x, x, x]);
    const [now] = (await call('get_overview')).rooms;
    assert.deepEqual([now.id, now.name, now.area_m2], [room, name, (x - 210) * 490 / 10000]);
  }
});

test('a socket on the reveal of a window is measured from the sill', async () => {
  const { id: hole } = await call('add_opening', { wall: walls[0], type: 'window', distance: 500, width: 120, height: 150, floor_height: 90 }), socket = await place('socket', 750, 215);
  await byUser(`Object.assign(ITEMS['${socket}'].props, { slope_side: 'l1', hole_group: 'windows', id_hole: '${hole}', id_wall: '${walls[0]}', over_floor: { value: 15, display: true } }); agentBridge.restore(agentBridge.copy())`);
  await call('get_overview');
  await refused(() => set(socket, { over_floor: { value: 200 } }), /290 cm from the floor.*at most 180 cm/);
  await set(socket, { over_floor: { value: 180 } });
  await refused(() => set(socket, { over_floor: { from_ceiling: { distance: 30 } } }), /not counted from the ceiling/);
  await erase(socket);
  await call('delete_objects', { collection: 'openings', ids: [hole] });
});

test('an object can be mirrored', async () => {
  const sofa = await place('sofa', 600, 450);
  await refused(() => set(sofa, { scale_x: 2 }), /1, or -1 for a mirrored object/);
  await set(sofa, { scale_x: -1 });
  const { scale_x, scale_y } = await record(sofa), copy = await place((await record(sofa)).name, 600, 600, { props: { scale_x: -1 } });
  assert.deepEqual([scale_x, scale_y, (await record(copy)).scale_y], [-1, 1, 1]);
  await erase(sofa, copy);
});

test('what the editor puts back or deletes is an error', async () => {
  const { id: note } = await call('add_note', { text: 'x', point: at(600, 600) });
  // The core reads the plan its own way, once.
  const reads = change => page.evaluate(change => { const restore = project.restore; project.restore = function(plan) { project.restore = restore; eval(change); return restore.apply(this, arguments); }; }, change);
  await reads(`plan.walls['${walls[0]}'].depth = 10`);
  await refused(() => set(walls[0], { depth: 12 }, 'walls'), /did not keep "depth".*it would be 10/);
  await reads(`delete plan.comments['${note}']`);
  await refused(() => set(walls[0], { depth: 12 }, 'walls'), new RegExp(`would delete comments/${note}`));
  await call('delete_objects', { collection: 'comments', ids: [note] });
});

test('a mistake that is found at once leaves every record as it was', async () => {
  const { id: note } = await call('add_note', { text: 'Use `L1` here', point: at(600, 600) }), sofa = await place('sofa', 600, 450);
  await byUser(`ITEMS['${frame}'].props.dimensions = { display: false }`);
  await call('get_overview');
  const whole = () => page.evaluate(() => JSON.stringify(agentBridge.copy()).replace(/"log_plan":.*?(?=,"[a-z]+":)/, '')), was = await whole(), { revision } = editor;
  await refused(() => set(sofa, { widht: 60 }), /Did you mean "width"/);
  assert.equal(await whole(), was);
  // And one that is found later.
  await refused(() => call('update_objects', { collection: 'items', changes: [{ id: sofa, set: { width: 100 } }, { id: shield, set: { over_floor: { value: 260 } } }] }), /above the ceiling/);
  assert.deepEqual([(await record(note, 'comments')).text, Number((await record(frame)).dimensions.display)], ['Use `L1` here', 0]);
  // Undo reads the plan with the core, which would change them too, and switch the obstacles of a camera on.
  const camera = await place('dome_camera', 600, 215);
  await byUser(`delete ITEMS['${camera}'].props.field_view_obstacle; ITEMS['${frame}'].props.dimensions = { display: false }`);
  await call('get_overview');
  const others = async () => [(await record(note, 'comments')).text, Number((await record(frame)).dimensions.display), (await record(camera)).field_view_obstacle];
  await set(sofa, { width: 110, id: sofa });
  assert.deepEqual(await others(), ['Use `L1` here', 0, undefined]);
  await undo();
  assert.deepEqual(await others(), ['Use `L1` here', 0, undefined]);
  await call('history', { direction: 'redo' });
  assert.deepEqual([await others(), (await record(sofa)).width], [['Use `L1` here', 0, undefined], 110]);
  await erase(camera);
  await refused(() => set(sofa, { id: note }), /IDs cannot be changed/);
  assert.notEqual(editor.revision, revision);
  await erase(sofa);
  await call('delete_objects', { collection: 'comments', ids: [note] });
});

test('a change of the user that waits for a click is a step of the user', async () => {
  const { id: door } = await call('add_opening', { wall: walls[1], type: 'door', distance: 300 }), casing = async () => (await record(walls[1], 'walls')).holes[door].casing;
  const waiting = value => page.evaluate(([wall, door, value]) => { WALLS[wall].holes[door].casing = value; WALLS[wall].draw(); project.need_saving = 1; }, [walls[1], door, value]);
  await waiting(0);
  await call('get_overview');
  await assert.rejects(undo(), /may be the work of the user/);
  assert.equal(await casing(), 0);
  // Nor does it become a part of the next step of an agent.
  await waiting(1);
  await call('get_overview');
  const sofa = await place('sofa', 600, 450);
  await undo();
  assert.deepEqual([await casing(), (await call('list_objects', { collection: 'items' })).objects.some(({ id }) => id === sofa)], [1, false]);
  await assert.rejects(undo(), /may be the work of the user/);
  assert.equal(await page.evaluate(() => project.need_saving), 0);
  await call('delete_objects', { collection: 'openings', ids: [door] });
  // A sign that is hidden on the elevations is not even marked as a change.
  await call('get_overview');
  const room = (await call('get_overview')).rooms[0].id, hidden = async () => Object.values((await record(room, 'rooms2')).pr_signs || {}).filter(sign => sign.disabled).length;
  await page.evaluate(room => { ROOMS2[room].pr_signs[0] = { ...ROOMS2[room].pr_signs[0], disabled: 1 }; }, room);
  await call('get_overview');
  await assert.rejects(undo(), /may be the work of the user/);
  assert.equal(await hidden(), 1);
  // The mark can be older than an undo of the user. Then there is nothing to save, and "redo" stays.
  await call('get_overview');
  await undo({ users_step: true });
  await page.evaluate(() => { project.need_saving = 1; });
  const was = await steps();
  await call('show_sheet', { sheet: 'light' });
  assert.deepEqual([await steps(), await page.evaluate(() => project.need_saving)], [was, 0]);
  await call('history', { direction: 'redo', users_step: true });
  assert.equal(await hidden(), 1);
  // Undo reads the plan with the core, which changes backticks. That is no work of the user either.
  const { id: note } = await call('add_note', { text: 'Use `L1` here', point: at(600, 600) }), text = async () => (await record(note, 'comments')).text;
  const undoByUser = () => page.evaluate(() => { project.need_saving = 1; document.querySelector('.footer_bar_tool.undo').click(); });
  await place('sofa', 600, 450);
  await undoByUser();
  await call('show_sheet', { sheet: 'furniture' });
  assert.deepEqual([await steps().then(([now, last]) => last - now), await text()], [1, 'Use `L1` here']);
  // Nor is any other value that the core puts into the plan on the way, like the second sheet of this block.
  const duct = await place('duct_indoor_block', 600, 450);
  await byUser(`delete ITEMS['${duct}'].props.plan.ventilation`);
  await call('get_overview');
  await place('sofa', 400, 600);
  await undoByUser();
  await call('show_sheet', { sheet: 'light' });
  assert.deepEqual([await steps().then(([now, last]) => last - now), (await record(duct)).plan.ventilation], [1, 1]);
  await call('get_overview');
  await call('history', { direction: 'redo' });
  await erase(duct, ...(await call('list_objects', { collection: 'items' })).objects.filter(({ name }) => name === 'sofa').map(({ id }) => id));
  await call('delete_objects', { collection: 'comments', ids: [note] });
});

test('whatever breaks, the user can go on working', async () => {
  const works = async () => {
    const [was] = await steps();
    await byUser('wiringLayers.reserve += 1');
    assert.deepEqual(await steps(), [was + 1, was + 1], 'the next edit of the user is saved');
    await call('get_overview');
    await undo({ users_step: true });
  };
  const { self_height } = await record(shield);
  await page.evaluate(() => $('#warning-text').text(''));
  // The drawing breaks and does not recover at once.
  await page.evaluate(() => { const draw = project.draw; let left = 2; project.draw = function(options) { if (options?.for3d && left-- > 0) throw new Error('no drawing'); return draw.apply(this, arguments); }; });
  await assert.rejects(set(shield, { self_height: 260 }), /no drawing.*reload the page/);
  assert.equal(await page.evaluate(() => $('#warning-text').text()), '', 'no warning about an edit that was taken back');
  await call('get_overview');
  assert.equal((await record(shield)).self_height, self_height);
  await works();
  // The core reports a failure of the last drawing and carries on.
  await saved(page); // a late save after the last step would draw first and meet the failure instead
  await page.evaluate(() => { const draw = project.draw; project.draw = function(options) { if (options?.for3d) { project.draw = draw; send_error_js('TypeError', 'half a drawing'); } return draw.apply(this, arguments); }; });
  await refused(() => set(shield, { width: 43 }), /The editor failed: TypeError: half a drawing/);
  // The last step cannot be written.
  await page.evaluate(() => { const copy = project.localCopy; project.localCopy = () => { project.localCopy = copy; throw new Error('no step'); }; });
  await refused(() => set(shield, { self_height: 100 }), /no step/);
  assert.equal((await record(shield)).self_height, self_height);
  await works();
  // The save breaks after it has taken "redo" away.
  await set(shield, { width: 41 });
  await undo();
  const redo = () => page.evaluate(() => document.querySelector('.footer_bar_tool.redo').classList.contains('available'));
  assert.equal(await redo(), true);
  await page.evaluate(() => { const draw = ROOMS2.draw; Object.defineProperty(ROOMS2, 'draw', { configurable: true, value: function() { if (!window.no_local_save && !$('.footer_bar_tool.redo').hasClass('available')) { delete ROOMS2.draw; throw new Error('no rooms'); } return draw.apply(this, arguments); } }); });
  await refused(() => set(shield, { width: 42 }), /no rooms/);
  assert.equal(await redo(), true);
  // The step to redo is still known as one of an agent.
  await call('history', { direction: 'redo' });
  assert.equal((await record(shield)).width, 41);
  // The save only reports its failure.
  const last = await steps();
  await page.evaluate(() => { const save = project.localSave; project.localSave = function() { if (!window.no_local_save) { project.localSave = save; send_error_js('TypeError', 'half a save'); } return save.apply(this, arguments); }; });
  await refused(() => set(shield, { width: 44 }), /The editor failed: TypeError: half a save/);
  assert.deepEqual([(await record(shield)).width, await steps()], [41, last]);
  await works();
});

test('what the user changes while a sheet is opening is not lost', async () => {
  await call('show_sheet', { sheet: 'light' });
  const [was] = await steps();
  await page.evaluate(() => {
    const click = event => { if (!event.target.closest('[data-plan="sockets"]')) return; document.removeEventListener('click', click, true); wiringLayers.reserve = 13; project.localSave(); };
    document.addEventListener('click', click, true);
  });
  await assert.rejects(place('socket', 700, 215), /has changed since this revision/);
  assert.equal(await reserve(), 13);
  assert.deepEqual(await steps(), [was + 1, was + 1], 'it is a step of the user');
  await call('get_overview');
  await assert.rejects(undo(), /may be the work of the user/);
  await undo({ users_step: true });
  assert.equal(await reserve(), 0);
});

test('every change of the user has a step of its own, also while a sheet is opening', async () => {
  await call('show_sheet', { sheet: 'light' });
  const [was] = await steps();
  await page.evaluate(() => {
    const click = event => {
      if (!event.target.closest('[data-plan="sockets"]')) return;
      document.removeEventListener('click', click, true);
      for (const reserve of [13, 14]) { wiringLayers.reserve = reserve; project.localSave(); }
    };
    document.addEventListener('click', click, true);
  });
  await call('show_sheet', { sheet: 'sockets' });
  assert.deepEqual(await steps(), [was + 2, was + 2]);
  await call('get_overview');
  await undo({ users_step: true });
  assert.equal(await reserve(), 13);
  await undo({ users_step: true });
  assert.equal(await reserve(), 0);
});

test('an agent waits while a tool of the editor has switched saving off', async () => {
  await page.evaluate(() => { window.no_local_save = true; });
  await assert.rejects(place('sofa', 600, 450), /does not save at the moment/);
  assert.equal(await page.evaluate(() => { const was = window.no_local_save; window.no_local_save = false; return was; }), true);
  await erase(await place('sofa', 600, 450));
});

test('nor what the user changes while the sheet of a refused edit is closing', async () => {
  await call('show_sheet', { sheet: 'sockets' });
  await call('set_cable_reserve', { percent: 10 });
  await page.evaluate(() => {
    const click = event => { if (!event.target.closest('[data-plan="sockets"]')) return; document.removeEventListener('click', click, true); wiringLayers.reserve = 13; project.localSave(); };
    document.addEventListener('click', click, true);
  });
  const { revision } = editor;
  await assert.rejects(place('sofa', 600, 450, { props: { heigth: 100 } }), /no field "heigth"/);
  assert.equal(await reserve(), 13);
  await assert.rejects(editor.raw('set_cable_reserve', { percent: 15, revision }), /has changed since this revision/);
  await call('get_overview');
  await assert.rejects(undo(), /may be the work of the user/);
  assert.equal(await reserve(), 13);
});
