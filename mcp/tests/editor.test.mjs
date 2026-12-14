// Runs the real editor in Chromium and drives it through the MCP server, the way an agent does.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../../', import.meta.url));
const commands = createRequire(import.meta.url)(join(root, 'files/js/v2/agent-commands.js'));
const used = new Set();
const pageErrors = [];
let directory, server, browser, page, client, base, revision;

async function raw(name, args = {}) {
  used.add(name);
  const reply = await client.callTool({ name, arguments: args });
  const text = reply.content.find(part => part.type === 'text').text;
  if (reply.isError) throw new Error(text);
  return { ...JSON.parse(text), image: reply.content.find(part => part.type === 'image') };
}

// Passes the latest revision along, as the instructions tell agents to.
async function call(name, args = {}) {
  const needsRevision = name === 'import_plan' || commands.get(name)?.kind === 'edit';
  const result = await raw(name, needsRevision ? { revision, ...args } : args);
  revision = result.revision ?? revision;
  return result;
}

const at = (x, y) => ({ x, y });
const connected = target => target.waitForFunction(() =>
  window.project_loaded && document.getElementById('agent_access').getAttribute('aria-pressed') === 'true');

before(async () => {
  directory = await mkdtemp(join(tmpdir(), 'rplanner-mcp-'));
  server = spawn(process.execPath, [join(root, 'tools/server.mjs')], {
    env: { ...process.env, RPLANNER_PORT: '0', RPLANNER_STATE_DIR: join(directory, 'state') },
  });
  base = (await once(server.stderr, 'data')).toString().match(/http:\S+/)[0];
  client = new Client({ name: 'test', version: '1' });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [join(root, 'mcp/server.mjs')],
    env: { ...process.env, RPLANNER_URL: base, RPLANNER_PLANS_DIR: join(directory, 'plans') },
  }));
  browser = await chromium.launch({ executablePath: process.env.RPLANNER_CHROMIUM || undefined });
});

after(async () => {
  await client?.close();
  await browser?.close();
  if (server && server.exitCode === null) { server.kill(); await once(server, 'exit'); }
  if (directory) await rm(directory, { recursive: true, force: true });
});

test('without a tab the agent is told what to do', async () => {
  await assert.rejects(raw('get_overview'), /open_editor/);
  page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('dialog', dialog => dialog.accept());
  await page.goto(base);
  await connected(page);
  const { tabs } = await call('list_tabs');
  assert.equal(tabs.length, 1);
  assert.match(await page.textContent('#agent_access'), new RegExp(tabs[0].id));
  assert.equal((await call('open_editor')).tabs.length, 1);
});

let walls, door, board, socket, lightSwitch, lamps;

test('builds a room with openings', async () => {
  await call('get_overview');
  ({ ids: walls } = await call('add_walls', { walls: [
    { p1: at(200, 200), p2: at(600, 200) }, { p1: at(600, 200), p2: at(600, 500) },
    { p1: at(600, 500), p2: at(200, 500) }, { p1: at(200, 500), p2: at(200, 200) },
  ] }));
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
  await assert.rejects(call('update_objects', { collection: 'items', changes: [{ id: lamps[0], set: { pc: null } }] }), /rejected|failed/);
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
  const { deleted } = await call('delete_objects', { collection: 'items', ids: [lamps[2]] });
  assert.deepEqual(deleted.items, [lamps[2]]);
  assert.equal(deleted.cables.length, 1, 'its light group goes too');
});

test('finishes, regions, new partitions and demolition', async () => {
  const { ids: [partition] } = await call('add_walls', { stage: 'new', type: 'wall_create_glass', walls: [{ p1: at(400, 200), p2: at(400, 500) }] });
  const { objects } = await call('list_objects', { collection: 'walls' });
  const glass = objects.find(wall => wall.id === partition);
  assert.deepEqual([glass.sheet, glass.material, glass.p1.y, glass.p2.y], ['create_walls', 'glass', 205, 495], 'ends stop at the wall faces');
  const { rooms } = await call('get_overview');
  assert.equal(rooms.length, 2, 'a wall ending on another wall closes a room');
  const room = rooms.find(({ points }) => points.every(({ x }) => x > 390)).id;
  const state = async () => (await call('get_overview')).rooms.find(({ id }) => id === room).finishes;

  await assert.rejects(call('add_items', { items: [{ name: 'laminate', ...at(500, 350) }] }), /set_finish/);
  const { types } = await call('search_catalog', { query: 'ламинат', kind: 'finish' });
  assert(types.some(({ name, command }) => name === 'laminate' && command === 'set_finish'));
  const { regions, id: divider } = await call('divide_room', { room, sheet: 'floor', path: [at(410, 350), at(590, 350)] });
  assert.equal(regions.length, 2);
  await call('set_finish', { room, type: 'laminate' });
  await call('set_finish', { room, type: 'floor_tile', at: regions[0].at, width: 30, height: 30 });
  assert.deepEqual((await state()).floor.map(({ type }) => type).sort(), ['floor_tile', 'laminate']);
  await call('set_finish', { room, type: 'paint_wall' });
  await call('set_finish', { room, type: 'wall_tile', walls: [walls[1]] });
  const { walls_faces_m: faces } = await state();
  assert(faces.paint_wall > 0 && faces.wall_tile > 2);
  await assert.rejects(call('set_finish', { room, type: 'paint_wall', walls: [walls[3]] }), /no face in this room/);
  // Each region of a divided ceiling is judged by itself: one at the top wall, one at the bottom wall.
  const { regions: ceilings, id: ceilingDivider } = await call('divide_room', { room, sheet: 'ceiling', path: [at(410, 350), at(590, 350)] });
  const [top, bottom] = ceilings.map(region => region.at).sort((a, b) => a.y - b.y);
  for (const [plain, suspended, good, bad] of [[top, bottom, walls[2], walls[0]], [bottom, top, walls[0], walls[2]]]) {
    await call('set_finish', { room, type: 'stretch_ceiling', at: suspended });
    await assert.rejects(call('add_ceiling_niche', { room, wall: bad }), /set_finish first/);
    await call('add_ceiling_niche', { room, wall: good });
    await call('set_finish', { room, type: 'paint_ceiling', at: plain });
    await assert.rejects(call('add_ceiling_niche', { room, wall: bad }), /painted/);
    await call('remove_finish', { room, sheet: 'ceiling' });
  }
  await call('delete_objects', { collection: 'room_dividers', ids: [ceilingDivider] });
  await call('set_finish', { room, type: 'stretch_ceiling' });
  await call('add_ceiling_niche', { room, wall: walls[1] });
  const { id: beam } = await call('add_beam', { type: 'ceiling_rigel', p1: at(420, 300), p2: at(580, 300) });
  assert((await call('get_quantities')).finishes.some(entry => entry.room === room && entry.ceiling[0].area_m2 > 4));
  await call('delete_objects', { collection: 'ceiling_beams', ids: [beam] });
  await call('remove_finish', { room, sheet: 'walls', walls: [walls[1]] });
  assert.equal((await state()).walls_faces_m.wall_tile, undefined);
  await call('remove_finish', { room, sheet: 'floor' });
  assert.equal((await state()).floor, undefined);
  await call('delete_objects', { collection: 'room_dividers', ids: [divider] });

  await call('demolish', { section: { wall: walls[1], from: 200, to: 260 } });
  await assert.rejects(call('demolish', { section: { wall: walls[1], from: 250, to: 270 } }), /already marked/);
  await call('demolish', { section: { wall: walls[1], from: 200, to: 260 }, undo: true });
  await call('demolish', { walls: [walls[1]] });
  assert.equal((await call('list_objects', { collection: 'walls' })).objects.find(({ id }) => id === walls[1]).demolished, true);
  await call('demolish', { walls: [walls[1]], undo: true });
  await assert.rejects(call('demolish', { walls: [partition] }), /delete_objects/);
  await call('delete_objects', { collection: 'walls', ids: [partition] });
});

test('every opening, line and finish of the catalog works', async () => {
  const names = async kind => (await call('search_catalog', { kind, limit: 200 })).types.map(({ name }) => name);
  for (const type of await names('opening')) {
    const { id } = await call('add_opening', { wall: walls[3], type, distance: 150, width: type === 'ventilation_hole' ? 20 : 200 });
    await call('delete_objects', { collection: 'openings', ids: [id] });
  }
  for (const type of await names('line')) {
    if (type === 'cable') continue;
    await call('connect', { type, path: [at(300, 280), at(420, 280)] });
    await call('history', { direction: 'undo' });
  }
  await call('show_sheet', { sheet: 'create_walls' });
  const room = (await call('get_overview')).rooms[0].id;
  for (const type of await names('finish')) await call('set_finish', { room, type });
  const { finishes } = (await call('get_overview')).rooms[0];
  assert(['floor', 'ceiling', 'styazhka', 'hydroisolation', 'shtukaturka', 'walls_faces_m', 'isolation_faces_m'].every(key => key in finishes));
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
  await assert.rejects(raw('set_ceiling_height', { height: 5, revision }), /Invalid arguments/);
});

test('saved work survives a reload', async () => {
  await call('set_ceiling_height', { height: 280 });
  await page.waitForFunction(() => document.getElementById('local_project').textContent === 'Сохранено локально');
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
  await copyFile(join(root, 'PLANS', sample), join(directory, 'plans', 'old.plan'));
  assert.deepEqual((await call('list_plan_files')).files, ['old.plan', 'room.plan']);
  await call('import_plan', { name: 'old.plan' });
  assert.equal((await call('list_objects', { collection: 'walls' })).total, 31);
  await call('import_plan', { name: 'room.plan' });
  const { counts } = await call('get_overview');
  for (const name of ['walls', 'pillars', 'items', 'cables', 'cables_socket', 'pipes', 'led_strips', 'comments', 'rulers']) {
    assert.equal(counts[name] ?? 0, Object.keys(exported[name]).length, name);
  }
  await page.waitForFunction(() => document.getElementById('local_project').textContent === 'Сохранено локально');
  assert((await readdir(join(directory, 'state', 'history'))).length >= 1, 'the server keeps replaced projects');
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

test('every published tool is covered here', async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map(tool => tool.name).filter(name => !used.has(name)), []);
  assert.deepEqual(pageErrors, []);
});
