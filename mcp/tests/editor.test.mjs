// General editing through MCP. Wiring, finishes and the whole catalogue have files of their own.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { at, connected, root, saved, startEditor } from './harness.mjs';

const editor = await startEditor();
const { base, browser, call, client, directory, raw } = editor;
after(editor.close);
let page;

test('without a tab the agent is told what to do', async () => {
  await assert.rejects(raw('get_overview'), /open_editor/);
  page = await editor.openPage();
  const { tabs } = await call('list_tabs');
  assert.equal(tabs.length, 1);
  assert.match(await page.textContent('#agent_access'), new RegExp(tabs[0].id));
  assert.equal((await call('open_editor')).tabs.length, 1);
});

let walls, door, board, socket, lightSwitch, lamps;

test('builds a room with openings', async () => {
  walls = await editor.addRoom(200, 200, 600, 500);
  await saved(page); // saving must not make the revision of the last edit stale
  await call('add_opening', { wall: walls[0], type: 'window', distance: 200 });
  ({ id: door } = await call('add_opening', { wall: walls[2], type: 'door', distance: 100 }));
  await assert.rejects(call('add_opening', { wall: walls[2], type: 'door', distance: 120 }), /overlaps/);
  await call('show_sheet', { sheet: 'rooms' });
  const { rooms, sheet } = await call('get_overview');
  assert.equal(sheet, 'rooms');
  assert.equal(rooms.length, 1);
  assert.equal(rooms[0].area_m2, 11.31);
  await call('set_room', { room: rooms[0].id, name: 'Кухня' });
  assert.equal((await call('get_overview')).rooms[0].name, 'Кухня');
});

test('places items, snaps them to walls and rolls back bad ones', async () => {
  const { types } = await call('search_catalog', { query: 'щит', sheet: 'cables' });
  assert(types.some(type => type.name === 'electric_shield_internal' && type.at_wall));
  ({ ids: [socket] } = await call('add_items', { items: [{ name: 'socket', ...at(300, 225), posts: ['socket'] }] }));
  ({ ids: [lightSwitch] } = await call('add_items', { items: [{ name: 'light_switch_double', ...at(300, 480) }] }));
  ({ ids: lamps } = await call('add_items', { items: [{ name: 'lightspot', ...at(350, 350) }, { name: 'lightspot', ...at(450, 350) }, { name: 'lightspot', ...at(500, 300) }] }));
  ({ ids: [board] } = await call('add_items', { items: [{ name: 'electric_shield_internal', ...at(215, 300) }] }));
  const { objects } = await call('list_objects', { collection: 'items' });
  const placed = objects.find(item => item.id === socket);
  assert.equal(placed.point.x, 300);
  assert(placed.point.y > 205 && placed.point.y < 216);
  assert.equal(placed.posts.length, 2);
  socket = placed.posts[0].id;
  lightSwitch = objects.find(item => item.id === lightSwitch).posts[0].id;

  const count = objects.length;
  await assert.rejects(call('add_items', { items: [{ name: 'socket', ...at(300, 225) }, { name: 'socket', ...at(400, 350) }] }), /No room wall/);
  assert.equal((await call('list_objects', { collection: 'items' })).total, count);
  await assert.rejects(call('update_objects', { collection: 'items', changes: [{ id: lamps[0], set: { plan: { light: null } } }] }), /on one sheet at least/);
  assert.equal((await call('list_objects', { collection: 'items' })).total, count);
});

test('connects lamps, cables, pipes and strips by the rules of the editor', async () => {
  await call('connect', { type: 'cable', path: [{ id: lightSwitch }, { id: lamps[0] }, { id: lamps[1] }] });
  await call('connect', { type: 'cable', path: [{ id: lightSwitch }, { id: lamps[2] }] });
  let { light_groups: groups } = await call('get_overview');
  assert.deepEqual(groups.map(group => group.keys[lightSwitch]).sort(), [1, 2]);
  await call('set_light_group', { group: groups[0].id, color: '#aa3300', switch: lightSwitch, key: groups[1].keys[lightSwitch] });
  const before = groups;
  ({ light_groups: groups } = await call('get_overview'));
  assert.equal(groups[0].color, '#aa3300');
  assert.equal(groups[0].keys[lightSwitch], before[1].keys[lightSwitch]);
  assert.equal(groups[1].keys[lightSwitch], before[0].keys[lightSwitch]);

  await call('connect', { type: 'wire_3_25', path: [{ id: board }, at(260, 260), { id: socket }] });
  await call('connect', { type: 'wire_3_15', path: [{ id: board }, { id: lamps[0] }] });
  await call('connect', { type: 'water_pipe', path: [at(250, 450), at(350, 450), at(350, 400)] });
  await call('connect', { type: 'led_strip', path: [at(450, 250), at(550, 250)] });
  await assert.rejects(call('connect', { type: 'water_pipe', path: [{ id: socket }, at(350, 300)] }), /Cannot draw/);
  const { lines, equipment } = await call('get_quantities');
  const length = type => lines.find(line => line.type === type).length_on_plan_m;
  assert(Math.abs(length('water_pipe') - 1.5) < 0.02);
  assert(lines.find(line => line.type === 'wire_3_25').length_with_lifting_m > length('wire_3_25'));
  assert.equal(Object.values(equipment.sockets)[0], 2);
});

test('edits, deletes and annotates', async () => {
  await call('update_objects', { collection: 'walls', changes: [{ id: walls[2], set: { holes: { [door]: { width: 90 } } } }] });
  const { objects: [wall] } = await call('get_objects', { collection: 'walls', ids: [walls[2]] });
  assert.equal(wall.holes[door].width, 90);
  await call('update_objects', { collection: 'items', changes: [{ id: lamps[0], set: { pc: at(360, 380) } }] });
  const { objects: cables } = await call('list_objects', { collection: 'cables_socket', name: 'wire_3_15' });
  assert(cables[0].points.some(({ point }) => point.x === 360 && point.y === 380), 'the cable follows the lamp');
  assert.equal((await call('add_note', { text: 'Перевірити', point: at(400, 300) })).created.comments.length, 1);
  assert.equal((await call('add_note', { from: at(250, 300), to: at(350, 300) })).created.rulers.length, 1);
  assert.equal((await call('add_pillar', { point: at(540, 440), width: 30, height: 30 })).created.pillars.length, 1);
  assert.equal((await call('set_ceiling_height', { height: 300 })).updated.walls.length, 4);
  await saved(page);
  const { deleted } = await call('delete_objects', { collection: 'items', ids: [lamps[2]] });
  assert.deepEqual(deleted.items, [lamps[2]]);
  assert.equal(deleted.cables.length, 1, 'its light group goes too');
});

test('what the core rewrites by itself does not make a revision stale', async () => {
  // The core cuts coordinates to 0.001 cm, and 512.04 becomes 512.039 with the next reading. The user moves things by 0.01 cm at least.
  const [exact, noise, edited, whole, cut] = await page.evaluate(() => [402.3371, 402.33710000005805, 402.3471, 512.04, 512.039]
    .map(y => agentBridge.revisionOf({ walls: { w: { p1: { y } } } })));
  assert.equal(noise, exact);
  assert.notEqual(edited, exact);
  assert.equal(cut, whole);
  const [first, reread, hidden] = await page.evaluate(() => [[{ a: '', b: '' }, true], [{ b: '' }, 1], [{ a: '', b: '' }, false]]
    .map(([neighbors, display]) => agentBridge.revisionOf({ walls: { w: { neighbors } }, items: { i: { dimensions: { display } } } })));
  assert.equal(reread, first, 'the core works out the neighbours again and writes this flag as a number after reading a plan');
  assert.notEqual(hidden, first);
});

test('undo and redo step over sheet changes', async () => {
  const total = async () => (await call('list_objects', { collection: 'items' })).total;
  const before = await total();
  await call('add_items', { items: [{ name: 'lightspot', ...at(300, 300) }] });
  await call('show_sheet', { sheet: 'cables' });
  await call('show_sheet', { sheet: 'furniture' });
  await call('history', { direction: 'undo' });
  assert.equal(await total(), before);
  await call('history', { direction: 'redo' });
  assert.equal(await total(), before + 1);
  await call('history', { direction: 'undo' });
  assert.equal(await total(), before);
});

test('renders a PNG', async () => {
  const { image, sheet } = await call('get_image', { sheet: 'cables', pixels: 800 });
  assert.equal(sheet, 'cables');
  const png = Buffer.from(image.data, 'base64');
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.equal(Math.max(png.readUInt32BE(16), png.readUInt32BE(20)), 800);
});

test('a stale revision never overwrites the work of the user', async () => {
  const { revision: old } = await call('get_overview');
  await page.evaluate(() => { ROOMS2[Object.keys(ROOMS2)[0]].zones[0].name = 'Спальня'; project.localSave(); });
  await assert.rejects(raw('set_ceiling_height', { height: 250, revision: old }), /has changed/);
  assert.equal((await call('get_overview')).rooms[0].name, 'Спальня');
  await assert.rejects(raw('set_ceiling_height', { height: 5, revision: editor.revision }), /Invalid arguments/);
});

test('saved work survives a reload', async () => {
  await call('set_ceiling_height', { height: 280 });
  await saved(page);
  const before = (await call('get_overview')).counts;
  await page.reload();
  await connected(page);
  const overview = await call('get_overview');
  assert.equal(overview.ceiling_height, 280);
  const { rooms2: _, ...kept } = overview.counts;
  const { rooms2: __, ...expected } = before;
  assert.deepEqual(kept, expected);
});

test('exports, imports and converts plan files', async () => {
  const { path } = await call('export_plan', { name: 'room.plan' });
  await assert.rejects(call('export_plan', { name: 'room.plan' }), /already exists/);
  await assert.rejects(call('export_plan', { name: '../room.plan' }), /without directories/);
  const exported = JSON.parse(await readFile(path, 'utf8')).plan;
  await mkdir(join(directory, 'plans'), { recursive: true });
  const [sample] = await readdir(join(root, 'PLANS'));
  const old = JSON.parse(await readFile(join(root, 'PLANS', sample), 'utf8'));
  const node = (id, x) => ({ id, name: 'electrospot_node', center: { x, y: 500 }, settings: { plan: { warm_floor: 1 } } });
  old.plan.items.push(node('a', 500), node('b', 800));
  old.plan.cables_warm_floor = [{ id: 'warm', type: 'warm_floor_wire', items: { a: 'node', b: 'node' }, connections: { a: { b: {} } } }];
  old.plan.total_height = '260';
  await writeFile(join(directory, 'plans', 'old.plan'), JSON.stringify(old));
  assert.deepEqual((await call('list_plan_files')).files, ['old.plan', 'room.plan']);
  await call('import_plan', { name: 'old.plan' });
  assert.equal((await call('list_objects', { collection: 'walls' })).total, 31);
  assert.deepEqual(await page.evaluate(() => [CABLES_WARM_FLOOR.warm?.vertexes.length, params.total_height]), [2, 260]);
  // Every sheet has to open with a converted plan: one that fails leaves the editor behind a grey screen.
  const { sheets, rooms } = await call('get_overview');
  const expectedSheets = [
    'init', 'break_walls', 'create_walls', 'rooms', 'furniture', 'santeh',
    'sockets', 'light', 'light_connections', 'cables', 'warm_floor', 'projections',
    'security', 'conditioners', 'ventilation', 'waterplan', 'radiators',
    'floor', 'walls', 'ceiling', 'hydroisolation', 'isolation', 'shtukaturka', 'styazhka',
  ];
  assert.deepEqual(sheets.map(({ id }) => id), expectedSheets);
  assert.deepEqual(await page.evaluate(() => [...document.getElementById('compact_sheet').options].map(o => o.value)), expectedSheets);
  for (const sheet of sheets) await call('show_sheet', { sheet: sheet.id });
  await call('set_finish', { room: rooms[0].id, type: 'stretch_ceiling' });
  assert.match(JSON.stringify(await call('get_quantities')), /stretch_ceiling/);
  await call('import_plan', { name: 'room.plan' });
  const { counts } = await call('get_overview');
  for (const name of ['walls', 'pillars', 'items', 'cables', 'cables_socket', 'pipes', 'led_strips', 'comments', 'rulers']) {
    assert.equal(counts[name] ?? 0, Object.keys(exported[name]).length, name);
  }
  await saved(page);
  assert((await readdir(join(directory, 'state', 'history'))).length >= 1, 'the server keeps replaced projects');
});

test('top navigation tabs open electrical sheets, wall elevations and rooms by click', async () => {
  for (const id of ['rooms', 'sockets', 'light', 'light_connections', 'cables', 'warm_floor', 'projections', 'cables']) {
    await page.evaluate(id => document.querySelector(`#groups_navi .groups_navi_item[data-plan="${id}"]`).click(), id);
    await page.waitForFunction(id => (window.rename_plan(window.plan) || window.plan) === id &&
      !document.querySelector('#planner_container.plan_change') &&
      getComputedStyle(document.getElementById('fog')).display === 'none', id);
    assert.equal(await page.evaluate(() => document.getElementById('compact_sheet').value), id);
  }
  await call('get_overview');
});

test('several tabs need an explicit choice, and the user can switch access off', async () => {
  const second = await browser.newPage();
  await second.goto(base);
  await connected(second);
  await assert.rejects(raw('get_overview'), /Several editor tabs/);
  const { tabs } = await raw('list_tabs');
  assert.equal(tabs.length, 2);
  assert.equal((await raw('get_overview', { tab: tabs[0].id })).sheet !== undefined, true);
  await second.close();
  await page.click('#agent_access');
  while ((await raw('list_tabs')).tabs.length) await new Promise(resolve => setTimeout(resolve, 20));
  await assert.rejects(raw('get_overview'), /Агент/);
  await page.click('#agent_access');
  await connected(page);
  await raw('get_overview');
});

test('every published tool is called by some test', async () => {
  const files = (await readdir(import.meta.dirname)).filter(name => name.endsWith('.test.mjs'));
  const source = (await Promise.all(files.map(name => readFile(join(import.meta.dirname, name), 'utf8')))).join('\n');
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(({ name }) => name).filter(name => !new RegExp(`\\b(call|raw)\\('${name}'`).test(source)), []);
});
