// What agents write into the records of the plan. The core takes almost anything, so every wrong value has to be refused before it does harm.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, startEditor } from './harness.mjs';

const editor = await startEditor(), { call, refused } = editor;
after(editor.close);
let page, room, shield, frame, posts;
const place = async (name, x, y, more, sheet) => (await call('add_items', { items: [{ name, ...at(x, y), ...more }], ...(sheet && { sheet }) })).ids[0];
const record = async (id, collection = 'items') => (await call('get_objects', { collection, ids: [id] })).objects[0];
const set = (id, fields, collection = 'items') => call('update_objects', { collection, changes: [{ id, set: fields }] });
const erase = (...ids) => call('delete_objects', { collection: 'items', ids });
const onElevations = async id => (await call('get_wall_elevations')).rooms.flatMap(({ walls }) => walls).flatMap(({ devices }) => devices).filter(device => device.id === id).length;

before(async () => {
  page = await editor.openPage();
  await editor.addRoom(200, 200, 700, 700);
  room = (await call('get_overview')).rooms[0].id;
  shield = await place('electric_shield', 215, 400);
  frame = await place('socket', 300, 215, { posts: ['socket'] });
  const [, second] = (await record(frame)).socket_group;
  await call('connect', { type: 'wire_3_25', path: [{ id: shield }, { id: `${frame}|s|${second.id}` }] });
  posts = (await record(frame)).socket_group;
});

test('a copied leakage panel does not own the sensors of the original', async () => {
  const [panel, sensor] = [await place('water_leakage_panel', 400, 215), await place('water_leakage_sensor', 400, 400)];
  await page.evaluate(([panel, sensor]) => { ITEMS[panel].props.water_sensors = [sensor]; ITEMS[sensor].props.water_panel_id = panel; project.localSave(); }, [panel, sensor]);
  await call('get_overview');
  const copy = await place('water_leakage_panel', 500, 215, { props: await record(panel) });
  assert.equal((await record(copy)).water_sensors, undefined);
  await erase(copy);
  assert.deepEqual((await record(panel)).water_sensors, [sensor]);
  assert.equal((await record(sensor)).water_panel_id, panel);
  await erase(panel);
});

test('any device can be copied with its whole record', async () => {
  const ids = [];
  for (const [name, x, y] of [['bra', 500, 690], ['electric_shield', 690, 400], ['electric_box_wall', 210, 600], ['conditioner', 450, 690], ['light_switch_double', 600, 690], ['chandelier', 450, 450], ['sofa', 450, 450], ['steel_bath', 400, 500], ['motion_sensor', 500, 500]]) {
    const id = await place(name, x, y), original = await record(id), copy = await place(original.name, x, y, { props: original });
    const own = ({ id, item_id, comment, center3d, icon_center, wall_line, socket_group, plan, dimensions, ...rest }) => ({ ...rest, dimensions: Boolean(dimensions?.display), sheets: Object.keys(plan), posts: socket_group?.map(({ name }) => name) });
    assert.deepEqual(own(await record(copy)), own(original), name);
    ids.push(id, copy);
  }
  await erase(...ids);
});

test('a copy is on the sheets of its original and keeps its settings', async () => {
  const copyOf = async (id, x, y) => { const whole = await record(id); return record((await call('add_items', { items: [{ name: whole.name, ...at(x, y), props: whole }] })).ids[0]); };
  const { ids: [board, collector, camera, duct] } = { ids: [await place('electric_shield', 300, 215), await place('radiator_collector', 215, 400), await place('dome_camera', 500, 215), await place('duct_indoor_block', 500, 400)] };
  for (const [id, sheet, x, y] of [[board, 'cables', 400, 215], [collector, 'radiators', 215, 500]]) {
    await call('update_objects', { collection: 'items', changes: [{ id, set: { plan: { [sheet]: null } } }] });
    const { id: copy, plan } = await copyOf(id, x, y);
    assert.deepEqual(plan, (await record(id)).plan, sheet);
    await erase(copy);
  }
  await editor.page.evaluate(id => { delete ITEMS[id].props.field_view_obstacle; project.localSave(); }, camera);
  await call('get_overview');
  const { id: other, field_view_obstacle } = await copyOf(camera, 560, 215);
  assert.equal(field_view_obstacle, undefined, 'the user has switched the obstacles off');
  // The editor would put it back without a word.
  await refused(() => call('update_objects', { collection: 'items', changes: [{ id: duct, set: { plan: { ventilation: null }, width: 100 } }] }), /cannot be left off "ventilation" while it is on "conditioners"/);
  const copy = (name, plan, sheet) => call('add_items', { ...(sheet && { sheet }), items: [{ name, ...at(400, 215), props: { id: 'copy', plan } }] });
  await refused(() => copy('duct_indoor_block', { conditioners: 12 }, 'conditioners'), /"duct_indoor_block" .*cannot be left off "ventilation"/);
  // A board of the original plan is one only while its sheet is open.
  for (const sheets of [{ a: 1 }, { a: 1, sockets: 9, cables: 31 }]) {
    await refused(() => copy('electric_shield_old', sheets, 'sockets'), /not available on "sockets". They belong to: electric_shield_old – init/);
    await call('show_sheet', { sheet: 'sockets' });
    const { sheet, ids: [old] } = await copy('electric_shield_old', sheets);
    assert.deepEqual([sheet, (await record(old)).plan], ['init', sheets]);
    await erase(old);
  }
  // A new device in the same call must not become one of the original plan without a word.
  await call('show_sheet', { sheet: 'sockets' });
  await refused(() => call('add_items', { items: [{ name: 'electric_shield_old', ...at(400, 215), props: { id: 'copy', plan: { a: 1 } } }, { name: 'electric_shield_old', ...at(500, 215) }] }), /Only a part of these objects belongs to the original plan.*"sheet": "init"/);
  // A copy of a board that the original plan does not show goes to a wall that stays after the renovation.
  await call('show_sheet', { sheet: 'furniture' });
  for (const plan of [{ sockets: 9, cables: 31 }, { a: null, sockets: 9, cables: 31 }]) { // null takes it off the sheet
    const { sheet, ids: [kept] } = await copy('electric_shield_old', plan);
    assert.deepEqual([sheet !== 'init', (await record(kept)).plan], [true, { sockets: 9, cables: 31 }]);
    await erase(kept);
    await call('show_sheet', { sheet: 'furniture' });
  }
  await refused(() => copy('electric_shield_old', { sockets: 9, cables: 31 }, 'init'), /not available on "init"/);
  // A frame is on the sheets of its devices, whatever the record says.
  const { ids: [socket] } = await call('add_items', { items: [{ name: 'socket', ...at(630, 215), props: { item_id: 20, plan: {} } }] });
  assert.ok(Object.keys((await record(socket)).plan).includes('sockets'));
  await refused(() => call('add_items', { items: [{ name: 'sofa', ...at(500, 500), props: { id: 'copy', width: 0 } }] }), /"width" is a number from 0.1/);
  await erase(board, collector, camera, other, duct, socket);
});

test('the devices of a frame are a list of known ones', async () => {
  const sofa = await place('sofa', 450, 450);
  await refused(() => set(sofa, { socket_group: {} }), /is not a frame/);
  await refused(() => set(sofa, { socket_group: [{ name: 'socket' }] }), /is not a frame/);
  await erase(sofa);
  for (const [value, message] of [[{}, /"socket_group" is the list/], [[], /"socket_group" is the list/], [null, /"socket_group" is the list/], [['socket'], /"socket_group" is the list/], [[...posts, { name: 'sofa' }], /"sofa" cannot be placed in a frame/],
    [[...posts, posts[0]], /two posts have the ID/i], [[...posts, { id: 'a|s|b', name: 'socket' }], /not an ID of a post/], [[...posts, { name: 'socket', layr: 2 }], /no field "layr".*"layer"/],
    [[...posts, ...Array(5).fill({ name: 'socket' })], /at most 6/]]) await refused(() => set(frame, { socket_group: value }), message);
  await refused(() => place('socket', 600, 215, { props: { socket_group: posts } }), /pass "socket_group" as the name/);
  await refused(() => place('socket_group', 600, 215, { props: { socket_group: [{ name: 'sofa' }] } }), /cannot be placed in a frame/);
  const six = await place('socket_group', 600, 215, { props: { socket_group: Array(6).fill({ name: 'socket' }) } });
  await refused(async () => place('socket_group', 600, 690, { posts: ['socket'], props: await record(six) }), /at most 6/);
  await erase(six);
});

test('a post with a cable stays in its frame', async () => {
  const [free, wired] = posts, cable = async () => (await call('list_objects', { collection: 'cables_socket' })).objects[0];
  const was = await cable();
  await refused(() => set(frame, { socket_group: [{ id: 'NEW', name: 'socket' }] }), new RegExp(`"${wired.id}".*has a cable`));
  await refused(() => set(frame, { socket_group: [free, { id: wired.id, name: 'light_switch' }] }), /has a cable/);
  // The free one may go, and what an agent leaves out of the wired one is kept.
  const { updated } = await set(frame, { socket_group: [{ id: wired.id, name: 'socket_ip44' }, { name: 'socket_usb' }] });
  assert(updated.items.includes(frame));
  const { socket_group } = await record(frame);
  assert.deepEqual(socket_group.map(({ name }) => name), ['socket_ip44', 'socket_usb']);
  assert.deepEqual([socket_group[0].id, socket_group[0].cables_socket], [wired.id, wired.cables_socket]);
  assert(socket_group[1].id && socket_group[1].id !== free.id);
  assert.deepEqual((await cable()).points.map(({ id }) => id), was.points.map(({ id }) => id));
  // A switch in a frame of sockets shows it on both sheets.
  await set(frame, { socket_group: [...socket_group, { name: 'light_switch' }] });
  assert.deepEqual(Object.keys((await record(frame)).plan).sort(), ['light_connections', 'sockets']);
  await set(frame, { socket_group });
  assert.deepEqual(Object.keys((await record(frame)).plan), ['sockets']);
});

test('what the editor drops or replaces is not a success', async () => {
  const sofa = await place('sofa', 450, 450), cable = (await call('list_objects', { collection: 'cables_socket' })).objects[0].id;
  await refused(() => set(sofa, { name: 'no_such_thing' }), /"sofa" cannot become "no_such_thing"/);
  await refused(() => set(sofa, { pc: { xx: 1 } }), /"pc" is a point/);
  await refused(() => set(cable, { color_custom: '#008800' }, 'cables_socket'), /no field "color_custom".*type, vertexes/);
  await refused(() => set(frame, { fixture_color: 'black' }), /"fixture_color" is an object/);
  for (const value of ['black', { value: 'black' }, { valeu: 'graphite' }, { value: 'black_matte', titel: 'x' }, null]) await refused(() => place('socket', 600, 215, { props: { fixture_color: value } }), /"fixture_color" is an object.*"black_matte"/);
  await set(frame, { fixture_color: { value: 'graphite', title: 'Графит' } });
  assert.equal((await record(frame)).fixture_color.value, 'graphite');
  const wall = (await call('list_objects', { collection: 'walls' })).objects[0].id;
  await refused(() => set(wall, { p1: { z: 3 } }, 'walls'), /"p1" is a point/);
  const { id: door } = await call('add_opening', { wall, type: 'door', distance: 400 });
  await refused(() => set(wall, { holes: { [door]: { widht: 70 } } }, 'walls'), /no field "widht".*"width"/);
  await refused(() => set(wall, { holes: { [door]: { demount: 1 } } }, 'walls'), /demount" cannot be changed here.*use demolish/);
  await refused(() => set(wall, { holes: { nope: { width: 70 } } }, 'walls'), /no opening "nope".*add_opening/);
  await set(wall, { holes: { [door]: { width: 70, demount: 0 } } }, 'walls');
  // null removes only what a record can do without.
  for (const field of ['width', 'angle', 'self_height']) await refused(() => set(sofa, { [field]: null }), new RegExp(`"${field}" cannot be removed`));
  for (const field of ['p1', 'depth', 'holes']) await refused(() => set(wall, { [field]: null }, 'walls'), new RegExp(`"${field}" cannot be removed`));
  for (const field of ['type', 'width', 'p1d']) await refused(() => set(wall, { holes: { [door]: { [field]: null } } }, 'walls'), new RegExp(`"holes.${door}.${field}" cannot be (removed|changed here)`));
  await refused(() => set(cable, { vertexes: null }, 'cables_socket'), /"vertexes" cannot be removed/);
  await refused(() => set(shield, { cables_socket: null }), /lists the lines.*Use connect/);
  await refused(() => call('update_objects', { collection: 'items', changes: [{ id: sofa, set: { width: 150 } }, { id: sofa, set: { width: 160 } }] }), /listed twice/);
  await call('delete_objects', { collection: 'openings', ids: [door] });
  await erase(sofa);
});

test('flags keep the form that the core compares them with', async () => {
  await refused(() => set(frame, { over_floor: { display: 1 } }), /"over_floor\.display" is true or false/);
  await refused(() => set(shield, { demount: true }), /"demount" .* cannot be changed here.*Use demolish/);
  await refused(() => set(shield, { angle: '90' }), /"angle" is a number, not "90"/);
  await refused(() => set(shield, { dimensions: { display: 'yes' } }), /"dimensions" is {"display": true}/);
  await set(frame, { over_floor: { display: true } });
  // Somebody else may still write them, and that changes the drawing.
  const revisions = await page.evaluate(id => {
    const revision = change => { const document = agentBridge.copy(); change(document.items[id]); return agentBridge.revisionOf(document); };
    return [() => {}, item => { item.over_floor.display = 1; }, item => { item.demount = true; }, item => { item.dimensions.display = Number(item.dimensions.display); }].map(revision);
  }, frame);
  assert(revisions[1] !== revisions[0] && revisions[2] !== revisions[0]);
  assert.equal(revisions[3], revisions[0], 'the core writes this one either way');
});

test('a height is a number of centimetres', async () => {
  for (const over_floor of [{ value: true }, { value: ' ' }, { value: [90] }, { value: 'NaN' }]) await refused(() => set(shield, { over_floor }), /is not a height/);
  for (const from_ceiling of [{ distnace: 30 }, { distance: '30' }, { distance: -1 }, 30, {}]) await refused(() => set(shield, { over_floor: { from_ceiling } }), /"from_ceiling" is/);
  await set(shield, { over_floor: { from_ceiling: { distance: 40 } } });
  assert.equal((await record(shield)).over_floor.value, 230);
  await set(shield, { over_floor: { value: 120, from_ceiling: null } });
  assert.equal((await record(shield)).over_floor.value, 120);
});

test('a new device is below the ceiling, and a refused height is not remembered', async () => {
  await call('set_ceiling_height', { height: 130 });
  await refused(() => place('electric_shield', 690, 400), /above the ceiling.*at most 105 cm/i);
  await erase(await place('electric_shield', 690, 400, { props: { over_floor: { value: 100 } } }));
  await call('set_ceiling_height', { height: 270 });
  const { self_height } = await record(shield), shown = () => page.evaluate(() => $('#warning-text').text());
  await page.evaluate(() => $('#warning-text').text(''));
  await refused(() => set(shield, { over_floor: { value: 260 } }), /above the ceiling/);
  assert.equal(await shown(), '', 'the user hears nothing about a refused edit');
  assert.match(String((await set(shield, { self_height: 260 })).notices), /Выше потолка/);
  await set(shield, { self_height });
});

test('a failure at the last moment leaves nothing behind', async () => {
  // The device is above the ceiling and the user has been told, and only then something breaks: first the drawing, then the record.
  for (const breaks of [() => { throw new Error('broken'); }, id => { ITEMS[id].props.socket_group = [null]; }]) {
    await page.evaluate(([id, breaks]) => {
      const draw = project.draw;
      project.draw = function(options) {
        if (options?.for3d && window.no_local_save) { project.draw = draw; eval(breaks)(id); } // in the command, not in a save by itself
        return draw.apply(this, arguments);
      };
    }, [shield, `(${breaks})`]);
    await refused(() => set(shield, { self_height: 260 }), /broken|null/);
  }
  const { self_height } = await record(shield);
  assert.match(String((await set(shield, { self_height: 260 })).notices), /Выше потолка/);
  await set(shield, { self_height });
});

test('a deeper device still touches its wall', async () => {
  const box = await place('electric_box_wall', 500, 210), was = await record(box);
  const back = async () => { const { pc, height } = await record(box); return pc.y - height / 2; };
  const wall = await back();
  await set(box, { height: was.height + 10 });
  assert(Math.abs(await back() - wall) < 0.06, 'only deeper');
  await set(box, { pc: at(550, 212), height: was.height + 4 });
  assert(Math.abs(await back() - wall) < 0.06, 'deeper and further along the wall');
  assert.equal(await onElevations(box), 1);
  await erase(box);
});

test('a device in the middle of a partition keeps its side', async () => {
  await call('add_walls', { walls: [{ p1: at(450, 200), p2: at(450, 700) }] });
  const { rooms } = await call('get_overview');
  assert.equal(rooms.length, 2);
  for (const [x, away] of [[470, 490], [430, 410]]) {
    const id = await place('socket', x, 400), was = await record(id);
    await set(id, { pc: at(450, 500) });
    const now = await record(id);
    assert.deepEqual([now.id_room, now.angle, now.pc], [was.id_room, was.angle, { x: was.pc.x, y: 500 }], `from ${away}`);
    await erase(id);
  }
  await refused(() => place('socket', 450, 400), /middle of a wall.*either side/i);
});

test('a light group can be edited with its own type', async () => {
  const lamp = await place('lightspot', 300, 500), button = await place('light_switch', 300, 215 + 475);
  const post = `${button}|s|${(await record(button)).socket_group[0].id}`;
  const [group] = (await call('connect', { type: 'cable', path: [{ id: post }, { id: lamp }] })).created.cables;
  const { type } = await record(group, 'cables');
  await set(group, { type, color_custom: '#008800' }, 'cables');
  assert.equal((await record(group, 'cables')).color_custom, '#008800');
  await refused(() => set(group, { type: 'cable' }, 'cables'), /"type" of .* cannot be changed here.*set_light_group/);
});

test('a whole record can be written back', async () => {
  const sofa = await place('sofa', 512.0403, 500), x = () => page.evaluate(id => [ITEMS[id].props.pc.x, agentBridge.copy().items[id].pc.x], sofa);
  for (const collection of ['walls', 'rooms2', 'items', 'cables', 'cables_socket']) {
    const ids = (await call('list_objects', { collection })).objects.map(({ id }) => id), { objects, revision } = await call('get_objects', { collection, ids });
    const reply = await call('update_objects', { collection, changes: objects.map(({ id, ...fields }) => ({ id, set: fields })) });
    assert.equal(reply.revision, revision, collection);
    assert.match(String(reply.notices), /Nothing has changed/, collection);
  }
  // Nothing was read again: that would cut 512.0403 to 512.04, and that to 512.039. When it does happen, it is no edit.
  assert.deepEqual(await x(), [512.0403, 512.04]);
  const { revision } = editor;
  for (let i = 0; i < 3; i++) await page.evaluate(() => agentBridge.restore(agentBridge.copy()));
  assert.deepEqual(await x(), [512.039, 512.039]);
  assert.equal((await call('get_overview')).revision, revision);
  await erase(sofa);
});

test('a frame goes to any sheet of its devices', async () => {
  const button = { name: 'light_switch' };
  const one = await place('socket_group', 600, 215, { props: { socket_group: [button] } }, 'light_connections');
  assert.deepEqual(Object.keys((await record(one)).plan), ['light_connections']);
  await call('show_sheet', { sheet: 'cables' });
  const two = await place('socket_group', 650, 215, { props: await record(one) }); // without a sheet
  assert.deepEqual(Object.keys((await record(two)).plan), ['light_connections']);
  await refused(() => place('socket_group', 600, 690, { props: { socket_group: [button] } }, 'sockets'), /not available on "sockets".*light_connections/);
  await erase(one, two);
});

test('a riser of the existing plan follows the existing walls', async () => {
  // A wall that goes away after the renovation: its face is no edge of a room any more, but the riser is on the original plan.
  await call('add_walls', { walls: [{ p1: at(1000, 200), p2: at(1500, 200) }, { p1: at(1500, 200), p2: at(1500, 700) }, { p1: at(1500, 700), p2: at(1000, 700) }, { p1: at(1000, 700), p2: at(1000, 200) }, { p1: at(1250, 200), p2: at(1250, 700) }] });
  const riser = await place('ceiling_water', 1230, 300), was = await record(riser), { revision, rooms } = await call('get_overview');
  assert(was.plan.a, JSON.stringify(was.plan));
  await call('show_sheet', { sheet: 'furniture' });
  await call('show_sheet', { sheet: 'init' });
  assert.equal((await call('get_overview')).revision, revision, 'looking at the original plan is no edit');
  await place('upper_march', 1400, 450); // its area is not the area of the room
  await refused(() => set(rooms.at(-1).id, { area: 1 }, 'rooms2'), /"area" of .* cannot be changed here.*set_room/);
  const { objects } = await call('list_objects', { collection: 'walls' });
  await call('demolish', { walls: [objects.find(({ p1, p2 }) => p1.x === 1250 && p2.x === 1250).id] });
  await set(riser, { pc: at(1232, 500) });
  const now = await record(riser);
  assert.deepEqual([now.angle, now.pc.x, now.pc.y], [was.angle, was.pc.x, 500]);
});
