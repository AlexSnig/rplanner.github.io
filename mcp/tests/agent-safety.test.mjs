// Mistakes of agents that used to look like a success. Each of them has to change nothing and say what to do instead.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, connected, saved, startEditor } from './harness.mjs';

const editor = await startEditor(), { call, client, raw, refused } = editor;
after(editor.close);
let page, room, walls, board, shield, socket, post;
const place = async (name, x, y, more) => (await call('add_items', { items: [{ name, ...at(x, y), ...more }] })).ids[0];
const record = async (id, collection = 'items') => (await call('get_objects', { collection, ids: [id] })).objects[0];
const set = (id, fields, collection = 'items') => call('update_objects', { collection, changes: [{ id, set: fields }] });
const revision = async () => (await call('get_overview')).revision;
const elevations = async () => (await call('get_wall_elevations', { room })).rooms[0];

before(async () => {
  page = await editor.openPage();
  walls = await editor.addRoom(200, 200, 700, 700);
  room = (await call('get_overview')).rooms[0].id;
  await call('set_room', { room, name: 'Кухня' });
  shield = await place('electric_shield', 215, 400);
  socket = await place('socket', 300, 215, { posts: ['socket'] });
  post = (await call('list_objects', { collection: 'items', name: 'socket' })).objects[0].posts[0].id;
});

test('a cable cannot end at a post that does not exist', async () => {
  const connect = (...ids) => call('connect', { type: 'wire_3_25', path: ids.map(id => ({ id })) });
  await refused(() => connect(shield, `${socket}|s|not-a-post`), new RegExp(`has no post "not-a-post".*${post.replaceAll('|', '\\|')}`));
  await refused(() => connect(`${shield}|s|x`, post), /is not a frame/);
  await refused(() => connect(shield, `${post}|s|missing`), /is not the ID of a post/);
  assert.equal((await connect(shield, post)).created.cables_socket.length, 1);
});

test('a copy is a new object without the cables of the original', async () => {
  await set(socket, { over_floor: { value: 110 }, fixture_color: { value: 'black_matte' } });
  const original = await record(socket);
  const copy = await place('socket_group', 500, 215, { props: original });
  assert.notEqual(copy, socket);
  assert.deepEqual((await record(socket)).pc, original.pc);
  const made = await record(copy);
  assert.deepEqual([made.over_floor.value, made.fixture_color.value, made.socket_group.length, made.pc.x], [110, 'black_matte', 2, 500]);
  assert.equal(new Set([...original.socket_group, ...made.socket_group].map(({ id }) => id)).size, 4);
  assert(made.socket_group.every(one => !one.cables_socket));
  assert.equal((await call('list_objects', { collection: 'cables_socket' })).total, 1);
  const table = await place('sofa', 450, 450, { angle: 30, width: 150 }), other = await place('sofa', 450, 600, { props: await record(table) });
  assert.deepEqual([(await record(other)).width, (await record(other)).pc.y], [150, 600]);
  await refused(() => place('socket_group', 600, 215), /pass the first one as "name"/);
});

test('a height is an object with centimetres below the ceiling', async () => {
  for (const [value, message] of [[90, /"over_floor" is an object.*"value": 90/], [{ valeu: 90 }, /no field "valeu"/], [{ value: 'high' }, /"high" is not a height/], [{ value: -5 }, /not a height/], [{ value: null }, /not a height/],
    [null, /"over_floor" is an object/], [{ value: 450 }, /above the ceiling: 450 cm.*270 cm/]]) {
    await refused(() => set(socket, { over_floor: value }), message);
    await refused(() => place('socket', 600, 215, { props: { over_floor: value } }), message);
  }
  await refused(() => set(shield, { over_floor: { value: 250 } }), /above the ceiling/); // its upper edge
  await set(socket, { over_floor: { value: 95 } });
  assert.equal((await elevations()).walls.flatMap(({ devices }) => devices).find(({ id }) => id === socket).height, 95);
  // A device that is already too high can still be moved, and any edit that leaves one above the ceiling says so.
  const { notices, above_ceiling } = await call('set_ceiling_height', { height: 90 });
  assert(above_ceiling.some(({ id }) => id === socket) && /Выше потолка/.test(notices));
  await set(socket, { pc: at(330, 212) });
  await call('set_ceiling_height', { height: 270 });
  const { self_height } = await record(shield);
  assert.match(String((await set(shield, { self_height: 260 })).notices), /Выше потолка/, 'a taller board ends above the ceiling');
  await set(shield, { self_height });
});

test('fields that the editor does not know are refused', async () => {
  await refused(() => set(socket, { heigth: 90 }), /no field "heigth"\. Did you mean "height"/);
  await refused(() => set(socket, { mounting_height: 90 }), /no field "mounting_height".*over_floor/);
  await refused(() => place('socket', 600, 215, { props: { heigth: 1 } }), /no field "heigth"/);
  await refused(() => set(walls[0], { thickness: 20 }, 'walls'), /no field "thickness"/);
  await refused(() => set(walls[0], { p1: 300 }, 'walls'), /"p1" is an object, not a plain value\. Now it is {"x"/);
  await refused(() => set(walls[0], { p1: { x: [300] } }, 'walls'), /"p1\.x" is a plain value, not a list/);
  await refused(() => set(socket, { name: 'no_such_thing' }), /cannot become/);
  await refused(() => set(socket, { socket_group: [{ id: 'a', name: 'no_such_thing' }] }), /cannot be placed in a frame/);
  const [cable] = (await call('list_objects', { collection: 'cables_socket' })).objects;
  await refused(() => set(cable.id, { type: 'wire_9_99' }, 'cables_socket'), /not a type of cables_socket/);
  await set(cable.id, { type: 'wire_3_15' }, 'cables_socket');
  // Fields that no record has yet, but the core knows.
  await set(shield, { electric_direction: { value: '2' }, demount: 0 });
});

test('a device on a wall stays on a wall when it is moved', async () => {
  const here = async () => { const { pc, projection, angle, id_wall } = await record(socket); return { pc, projection, angle, id_wall, away: Math.hypot(pc.x - projection.x, pc.y - projection.y) }; };
  const devices = async () => (await elevations()).walls.map(({ devices }) => devices.map(({ id }) => id));
  const was = await here();
  await set(socket, { pc: at(400, 240) }); // along the same wall, not quite on it
  const along = await here();
  assert.deepEqual([along.pc.x, along.angle, along.id_wall], [400, was.angle, was.id_wall]);
  assert(Math.abs(along.pc.y - was.pc.y) < 0.01);
  await call('show_sheet', { sheet: 'init' }); // the sheet that is open does not matter
  await set(socket, { pc: at(420, 680) });
  const opposite = await here();
  assert.notEqual(opposite.id_wall, was.id_wall);
  assert.equal((opposite.angle + 180) % 360, was.angle);
  assert(Math.abs(opposite.away - was.away) < 0.01 && opposite.pc.y < 695, JSON.stringify(opposite));
  assert.equal((await devices()).filter(ids => ids.includes(socket)).length, 1, 'it is on the elevations');
  const [cable] = (await call('list_objects', { collection: 'cables_socket' })).objects;
  assert(cable.points.some(({ point }) => Math.abs(point.y - opposite.pc.y) < 1), 'the cable follows');
  await refused(() => set(socket, { pc: at(450, 450) }), /No room wall within 60 cm/);
  for (const pc of [null, 400, { x: 'left' }, { y: null }]) await refused(() => set(socket, { pc }), /"pc(\.\w)?" (is an object|is a number|cannot be removed)/);
  await set(socket, { pc: opposite.pc });
  assert.deepEqual((await here()).projection, opposite.projection, 'the same place is no move');
  // The core draws this box a little inside the wall.
  const box = await place('electric_box_wall', 215, 600), before = await record(box);
  await set(box, { pc: at(685, 600) });
  const after = await record(box);
  assert(Math.abs((before.pc.x - 205) - (695 - after.pc.x)) < 0.01, `${before.pc.x} ${after.pc.x}`);
});

test('furniture goes where it is told', async () => {
  const placed = { sofa: at(450, 450), steel_bath: at(450, 400), porch: at(400, 215), negatoscope: at(600, 215) };
  for (const [name, { x, y }] of Object.entries(placed)) {
    const id = await place(name, x, y), { pc } = await record(id);
    await set(id, { pc: { x: pc.x + 20 } });
    await set(id, { angle: (await record(id)).angle, width: 60 });
    assert.deepEqual((await record(id)).pc, { x: pc.x + 20, y: pc.y }, name);
    await call('delete_objects', { collection: 'items', ids: [id] });
  }
});

test('an agent undoes its own steps, not those of the user', async () => {
  const names = async () => (await call('get_overview')).rooms[0].name, undo = more => call('history', { direction: 'undo', ...more }), redo = more => call('history', { direction: 'redo', ...more });
  await call('set_room', { room, name: 'Агент' });
  const old = editor.revision;
  await undo();
  await redo();
  assert.equal(await names(), 'Агент');
  await page.evaluate(() => { Object.values(ROOMS2)[0].zones[0].name = 'Власник'; project.localSave(); });
  await saved(page);
  await assert.rejects(raw('history', { direction: 'undo', revision: old }), /has changed/);
  assert.equal(await names(), 'Власник');
  await assert.rejects(undo(), /Nothing was changed.*Ask the user.*users_step/);
  assert.equal(await names(), 'Власник');
  await undo({ users_step: true });
  assert.equal(await names(), 'Агент');
  await assert.rejects(redo(), /Nothing was changed.*Ask the user/);
  // The user makes another step and takes it back by hand. The plan is as the agent left it, but the last step is not the agent's.
  for (const name of ['Власник', 'Агент']) await page.evaluate(name => { Object.values(ROOMS2)[0].zones[0].name = name; project.localSave(); }, name);
  await call('get_overview');
  await assert.rejects(undo(), /Nothing was changed.*Ask the user/);
  for (let i = 0; i < 2; i++) await undo({ users_step: true });
  await undo();
  assert.equal(await names(), 'Кухня');
  // A new step of the user takes the number of the step that the agent has just undone.
  await page.evaluate(() => { Object.values(ROOMS2)[0].zones[0].name = 'Власник'; project.localSave(); });
  await call('get_overview');
  await assert.rejects(undo(), /Nothing was changed.*Ask the user/);
  await undo({ users_step: true });
  assert.equal(await names(), 'Кухня');
  // The user takes both steps of the agent back and makes two others. The last one leaves the plan exactly as the agent had it.
  for (const name of ['Один', 'Два']) await call('set_room', { room, name });
  for (let i = 0; i < 2; i++) await undo();
  for (const name of ['Три', 'Два']) await page.evaluate(name => { Object.values(ROOMS2)[0].zones[0].name = name; project.localSave(); }, name);
  await call('get_overview');
  await assert.rejects(undo(), /Nothing was changed.*Ask the user/);
  for (let i = 0; i < 2; i++) await undo({ users_step: true });
  assert.equal(await names(), 'Кухня');
});

test('an agent that looks at a sheet or makes a mistake leaves "redo" to the user', async () => {
  const name = () => page.evaluate(() => Object.values(ROOMS2)[0].zones[0].name);
  await page.evaluate(() => { Object.values(ROOMS2)[0].zones[0].name = 'Скасовано'; project.localSave(); });
  await call('get_overview');
  await call('history', { direction: 'undo', users_step: true });
  await call('show_sheet', { sheet: 'cables' });
  await refused(() => place('socket', 600, 215, { props: { heigth: 90 } }), /no field "heigth"/); // needs the sheet of sockets
  for (const { id } of (await call('get_overview')).sheets) await call('show_sheet', { sheet: id });
  assert.notEqual(await name(), 'Скасовано');
  await page.locator('.footer_bar_tool.redo.available').click();
  await page.waitForFunction(() => Object.values(ROOMS2)[0]?.zones[0].name === 'Скасовано');
  await call('get_overview');
  await call('history', { direction: 'undo', users_step: true });
});

test('a device follows a wall at an angle and keeps its depth', async () => {
  const corners = [at(1000, 200), at(1400, 200), at(1000, 600)];
  await call('add_walls', { walls: corners.map((p1, i) => ({ p1, p2: corners[(i + 1) % 3] })) });
  const distance = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
  for (const name of ['socket', 'electric_box_wall']) {
    const id = await place(name, 1185, 385), before = await record(id);
    await set(id, { pc: at(1245, 335) });
    const after = await record(id);
    assert.equal(after.angle, before.angle);
    assert(Math.abs(distance(after.pc, after.projection) - distance(before.pc, before.projection)) < 0.01, name);
    // Both places are on one line at 45 degrees, and the device is about where it was sent.
    assert(Math.abs(after.pc.x + after.pc.y - before.pc.x - before.pc.y) < 0.01 && distance(after.pc, at(1245, 335)) < 25, JSON.stringify([before.pc, after.pc]));
    assert.equal(after.id_room, before.id_room);
  }
});

test('elevations carry the names of the rooms', async () => {
  assert.equal((await elevations()).name, 'Кухня');
});

test('two devices of one call cannot share a key', async () => {
  ({ board } = await call('set_board', { name: 'ЩК', item: shield }));
  await refused(() => call('set_board_devices', { board, devices: [{ key: 'r', kind: 'rcd' }, { key: 'r', kind: 'rcd' }, { kind: 'breaker', from: 'r' }] }), /have the key "r"/);
});

test('errors name what can be used instead', async () => {
  const items = [{ name: 'socket', ...at(600, 215) }, { name: 'light_switch', ...at(650, 215) }];
  await refused(() => call('add_items', { items }), /socket – sockets.*light_switch – light_connections/);
  await refused(() => call('add_items', { items, sheet: 'cables' }), /not available on "cables".*socket – sockets/);
  await refused(() => place('розетка', 600, 215), /Unknown object "розетка"\. Did you mean "socket" \(Стандартная розетка\)/);
  await refused(() => call('connect', { type: 'кабель 3х2,5', path: [{ id: shield }, { id: post }] }), /Did you mean "wire_3_25"/);
  await refused(() => call('list_objects', { collection: 'items', room: 'Кухня' }), new RegExp(`No room "Кухня".*${room} \\(Кухня\\)`));
  await refused(() => call('show_sheet', { sheet: 'Розетки' }), /Use its ID, "sockets"/);
  await refused(() => call('show_sheet', { sheet: 'nope' }), /Use one of: init/);
});

test('wrong arguments are explained', async () => {
  const cases = [
    ['set_board_devices', { board, devices: [{ kind: 'rcd', poles: '2P' }] }, /devices\/0\/poles must be one of "1", "2", "3", "4", "1N", "3N", null, not "2P" \(1N and 3N/],
    ['set_board_devices', { board, devices: [{ kind: 'rcd', poles: 2 }] }, /^Error: Invalid arguments: arguments\/devices\/0\/poles must be one of [^;]*$/],
    ['set_board_devices', { board, devices: [{ kind: 'rcd', leakge: 30 }] }, /devices\/0 has an unknown "leakge"\. Did you mean "leakage"\? It takes: id, key/],
    ['connect', { type: 'wire_3_25', path: [{}, { id: post }] }, /^Error: Invalid arguments: arguments\/path\/0 must be {id, node\?} or {x, y}, not {}\.$/],
    ['set_ceiling_height', { height: 2.7 }, /height must be >= 50, not 2\.7 \(Centimetres\)/],
  ];
  for (const [name, args, message] of cases) await refused(() => call(name, args), message);
  await assert.rejects(raw('set_ceiling_height', { height: 250 }), /'revision' \(Revision from the latest read.*get_overview returns it/);
  await assert.rejects(client.callTool({ name: 'nonexistent', arguments: {} }), error => error.code === -32602 && /nonexistent/.test(error.message));
});

test('the catalogue is searched in both languages and page by page', async () => {
  const first = async query => (await call('search_catalog', { query, limit: 5 })).types.map(({ name }) => name);
  for (const [query, name] of [['розетки', 'socket'], ['кабель 3x2.5', 'wire_3_25'], ['кабель 3х2,5', 'wire_3_25'], ['вимикач', 'light_switch'], ['розподільна коробка', 'electric_box'], ['светодиодная лента', 'led_strip'], ['бра', 'bra'], ['щит', 'electric_shield'], ['бойлер', 'boiler'], ['плита', 'stove'],
    ['2,5', 'wire_3_25'], ['кабель 2.5', 'wire_3_25'], ['вікно', 'window'], ['двері', 'door'], ['балконний блок', 'window_balcony'], ['гаражні ворота', 'door_garage'], ['дзеркало', 'mirror'], ['унітаз', 'toilet'], ['пральна машина', 'washing_machine'], ['стілець', 'bar_chair'], ['2,50', 'wire_3_25']]) {
    assert((await first(query)).includes(name), `${query}: ${await first(query)}`);
  }
  assert.equal((await call('search_catalog', { query: 'подвійна розетка' })).partial, true);
  assert(!(await first('socket_group')).includes('socket_group'), 'a frame is made of its devices');
  const all = [];
  for (let offset = 0; offset !== undefined;) {
    const { types, total, next_offset } = await call('search_catalog', { sheet: 'sockets', limit: 10, offset });
    all.push(...types.map(({ name }) => name));
    if (next_offset === undefined) assert.equal(all.length, total);
    offset = next_offset;
  }
  assert(all.length > 20 && new Set(all).size === all.length);
  const { next_offset, total } = await call('list_objects', { collection: 'walls', limit: 3 });
  assert.deepEqual([next_offset, total], [3, 7]);
});

test('reading the plan again leaves its revision as it was', async () => {
  await place('socket', 640, 215); // a new device has flags that the core rewrites when it reads the plan
  await place('socket', 1150, 420); // and points at an angle that it rounds again
  const was = await revision();
  await saved(page);
  await page.reload();
  await connected(page);
  assert.equal(await revision(), was);
  // The history of this tab is not known any more, so it may hold a step of the user.
  await assert.rejects(call('history', { direction: 'undo' }), /Ask the user|Nothing to undo/);
});

test('an old outline of the walls is no change of the plan', async () => {
  const was = await revision(), size = await page.evaluate(() => { const { length } = window.borders_init; window.borders_init = []; return length; });
  assert(size > 0);
  assert.equal(await revision(), was);
  // Nor is the outline of the flat, which can be empty after the page has opened.
  assert(await page.evaluate(() => { const { length } = window.drawings; window.drawings = []; return length; }) > 0);
  assert.equal(await revision(), was);
});

test('clients are told which tools can lose work', async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.filter(({ annotations }) => annotations.destructiveHint).map(({ name }) => name).sort(),
    ['delete_from_boards', 'delete_objects', 'draw_wiring', 'edit_line', 'export_document', 'export_plan', 'history', 'import_plan', 'remove_finish', 'update_objects']);
});
