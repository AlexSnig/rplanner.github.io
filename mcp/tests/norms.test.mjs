// A saved plan has to get the same remarks as the open one, and texts of a plan leave the computer only through check_texts.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { isPointOverPolygon, openPlan, outlineOf } from '../../tools/norms/saved-plan.mjs';
import { at, connected, saved, startEditor } from './harness.mjs';

// Stands in for TypeSafe: a line whose name has "Індукція" feeds a stove, everything else is a clear "no".
const requests = [];
const service = createServer(async (request, response) => {
  const parts = [];
  for await (const part of request) parts.push(part);
  const { state, questions, model } = JSON.parse(Buffer.concat(parts));
  requests.push({ state, key: request.headers.authorization });
  response.end(JSON.stringify({ model, usage: { input_tokens: 1000 }, answers: Object.fromEntries(Object.entries(questions).map(([id, { type, criteria }]) => {
    const [subject, question] = id.split('.');
    return [id, type === 'choice' ? { type, choice: Object.keys(criteria)[0] } : { type, noul: question === 'stove' && state.lines[subject].name.includes('Індукція') ? 0.93 : 0.04 }];
  })) }));
}).listen(0, '127.0.0.1');
await once(service, 'listening');
Object.assign(process.env, { TYPESAFE_BASE_URL: `http://127.0.0.1:${service.address().port}`, TYPESAFE_API_KEY: 'test' });

// Stands in for the browser of the user: writes down what it was given.
const programs = await mkdtemp(join(tmpdir(), 'rplanner-programs-')), opened = join(programs, 'environment');
for (const name of ['xdg-open', 'open']) await writeFile(join(programs, name), `#!/bin/sh\nenv > '${opened}.part' && mv '${opened}.part' '${opened}'\n`, { mode: 0o755 });
process.env.PATH = programs + delimiter + process.env.PATH;

const editor = await startEditor(), { call } = editor;
after(async () => {
  service.close();
  await rm(programs, { recursive: true, force: true });
  await editor.close();
});
let page, saves = 0;
const place = async (name, x, y) => (await call('add_items', { items: [{ name, ...at(x, y) }] })).ids[0];
const cable = async (type, ...path) => (await call('connect', { type, path: path.map(end => typeof end === 'string' ? { id: end } : end) })).created.cables_socket[0];
const savedPlan = async () => openPlan(JSON.parse(await readFile((await call('export_plan', { name: `norms-${++saves}.plan` })).path, 'utf8')));
const same = async () => {
  // A saved plan has no lengths with rises and drops, so nothing is calculated for it.
  const findings = (await call('check_boards')).findings.filter(({ source }) => source !== 'calculation'), saved = await savedPlan();
  assert.deepEqual(saved.findings, findings);
  const kinds = await page.evaluate(() => {
    const consumers = boardChecks.drawn(), { lines } = boards.survey();
    return Object.fromEntries([...lines].map(([id, { cables }]) => [id, [...new Set(cables.flatMap(cable => consumers.get(cable.id).map(({ kind }) => kind)))]]));
  });
  assert.deepEqual(Object.fromEntries(saved.lines.map(({ id, kinds }) => [id, kinds])), kinds);
  return { findings, saved, rules: findings.map(({ rule }) => rule) };
};

before(async () => {
  const opening = call('open_editor');
  page = await editor.openPage();
  await opening;
  page.setDefaultTimeout(5000);
  await editor.addRoom(200, 200, 700, 700);
  await editor.addRoom(1000, 200, 1300, 700);
});

test('a plan without texts has nothing to send', async () => {
  const { id, texts } = await call('get_texts');
  assert.deepEqual([id, texts], [undefined, []]);
  const { sent, remarks } = await call('check_texts', { id: 'any' });
  assert.deepEqual([sent, remarks], [false, []]);
  assert.equal(requests.length, 0);
});

let board, symbol, devices, lines;
test('a saved plan gets the remarks of the editor', async () => {
  symbol = await place('electric_shield_internal', 215, 300);
  const ends = [['wire_3_25', 'socket', 685, 300], ['wire_3_15', 'light_switch', 215, 600], ['wire_3_40', 'wire_stove', 500, 690], ['wire_3_15', 'bra', 1015, 600], ['wire_3_15', 'chandelier', 450, 450], ['wire_3_25', 'socket_ip44', 1285, 400]];
  const cables = [];
  for (const [type, name, x, y] of ends) cables.push(await cable(type, symbol, await place(name, x, y)));
  board = (await call('set_board', { name: 'ЩО-1', item: symbol })).board;
  ({ devices } = await call('set_board_devices', { board, devices: [
    { key: 'inlet', kind: 'breaker', poles: '2', current: 40, curve: 'C' }, { from: 'inlet', kind: 'rcd', poles: '2', current: 40 }, { from: 'inlet', kind: 'breaker', poles: '1', current: 16, curve: 'C' },
  ] }));
  ({ lines } = await call('set_board_lines', { board, lines: cables.map((id, i) => ({ name: `Лінія ${i + 1}`, device: devices[2], cables: [id] })) }));
  await same();
  await place('bathtub_acryl', 1100, 300);
  const { rules } = await same();
  for (const rule of ['stove_section', 'socket_rcd', 'wet_rcd', 'wet_light_poles', 'wet_afdd', 'no_spd']) assert(rules.includes(rule), `${rule}: ${rules}`);
});

test('also with junction boxes, light strips and heated floors', async () => {
  // The box comes after the cable, so only its outline says that the free end lies in it.
  const feed = await cable('wire_3_25', symbol, at(400, 300), at(398, 547));
  const box = await place('electric_box', 400, 550);
  const branch = await cable('wire_3_25', box, await place('socket', 685, 550));
  await call('connect', { type: 'led_strip', path: [at(450, 250), at(550, 250)] });
  const strip = await page.evaluate(() => Object.keys(LED_STRIPS)[0]);
  const thin = await cable('wire_2_07', symbol, strip);
  const thermostat = await place('socket_thermo', 350, 690), warm = await cable('wire_3_25', symbol, thermostat);
  await call('connect', { type: 'warm_floor_wire', path: [{ id: thermostat }, at(400, 500)] });
  const added = (await call('set_board_lines', { board, lines: [{ device: devices[1], cables: [feed] }, { device: devices[1], cables: [thin] }, { device: devices[2], cables: [warm] }] })).lines;
  const { saved, rules } = await same();
  assert.deepEqual(added.map(id => saved.lines.find(line => line.id === id).kinds), [['socket'], ['strip'], ['heat']], `the branch ${branch} belongs to the line of the feed`);
  assert(rules.includes('no_leakage') && rules.includes('heat'));
  assert(saved.lines.every(({ rooms, socketRooms }) => Array.isArray(rooms) && Array.isArray(socketRooms)));
});

test('and with risers beside the cables', async () => {
  // One gas riser stands in the wall beside the first socket, the other one behind plasterboard beside the outlet for a stove.
  await call('add_pillar', { type: 'gypsum_box', point: at(540, 675), width: 40, height: 40 });
  for (const [name, x, y] of [['gas_pipe', 702, 320], ['gas_pipe', 535, 680], ['heat_pipe', 400, 304], ['air', 300, 300]]) await place(name, x, y);
  // Two sockets with a cable in the wall between them, and two with a door between them: only there it goes up or down the wall, beside a riser.
  const wall = (await call('list_objects', { collection: 'walls' })).objects.find(({ p1, p2 }) => [p1, p2].every(({ x, y }) => y > 690 && x > 990)).id;
  await call('add_opening', { type: 'door', wall, distance: 150 });
  const pairs = [[at(215, 400), at(197, 450), at(215, 500)], [at(1060, 685), at(1090, 702), at(1240, 685)]], between = [];
  for (const [one, bend, other] of pairs) between.push(await cable('wire_3_25', await place('socket_ip44', one.x, one.y), bend, await place('socket_ip44', other.x, other.y)));
  for (const [x, y] of [[215, 380], [1040, 685]]) await place('gas_pipe', x, y);
  await call('set_board_lines', { board, lines: between.map(id => ({ device: devices[2], cables: [id] })) });
  const { findings, rules } = await same();
  for (const rule of ['pipe_across', 'pipe_sleeve', 'air_duct']) assert(rules.includes(rule), `${rule}: ${rules}`);
  assert.deepEqual(findings.filter(({ rule }) => rule === 'pipe_beside').map(({ text }) => text.match(/«.*?»/)[0]).sort(), ['«Вывод под варочную панель»', '«Розетка с влагозащитой»', '«Стандартная розетка»']);
});

test('the outline of a box, a shield or a riser is the one of the editor', async () => {
  const corners = [at(1500, 200), at(1900, 200), at(1900, 700)]; // one wall runs at an angle
  await call('add_walls', { walls: corners.map((p1, i) => ({ p1, p2: corners[(i + 1) % 3] })) });
  const names = ['electric_box', 'electric_box_wall', 'electric_shield', 'electric_shield_internal', 'electric_shield_old'], ids = [];
  for (const [i, name] of names.entries()) {
    const along = 250 + i * 80;
    for (const [x, y] of [[215, along], [685, along], [along, 215], [along, 685], [1590 + i * 45, 290 + i * 56]]) ids.push(await place(name, x, y));
  }
  const compare = async () => {
    const drawn = await page.evaluate(ids => ids.map(id => ({ props: project.copy().items[id], polygon: ITEMS[id].polygon.map(({ x, y }) => ({ x, y })) })), ids);
    for (const { props, polygon } of drawn) {
      const outline = outlineOf(props);
      for (const corner of polygon) assert(outline.some(({ x, y }) => Math.hypot(x - corner.x, y - corner.y) < 0.2), `${props.name} at ${props.angle}°: ${JSON.stringify([polygon, outline])}`);
    }
    return new Set(drawn.map(({ props }) => Math.round(props.angle)));
  };
  assert((await compare()).size >= 5, 'every wall and the one at an angle');
  const risers = ['gas_pipe', 'heat_pipe', 'drainage_column', 'water', 'air'].map((name, i) => ({ name, ...at(300 + i * 60, 620), angle: i * 20 }));
  ids.push(...(await call('add_items', { items: [...risers, { name: 'ceiling_water', ...at(600, 215) }] })).ids);
  await saved(page);
  await page.reload();
  await connected(page);
  await compare();
  await call('get_overview');
});

test('a point is inside an outline when the editor says so', async () => {
  const cases = await page.evaluate(() => {
    const found = [], random = (from, to) => from + Math.random() * (to - from);
    for (let i = 0; i < 4000; i++) {
      const size = [random(5, 40), random(5, 40)], angle = i % 2 ? random(0, 360) : 90 * (i % 4);
      const polygon = LIB.rotateRectangle(LIB.GetPolygonBySize({ x: 100, y: 100 }, ...size), angle), corner = polygon[i % 4], next = polygon[(i + 1) % 4], along = Math.random();
      const near = i % 3 ? corner : { x: corner.x + (next.x - corner.x) * along, y: corner.y + (next.y - corner.y) * along };
      const point = { x: near.x + random(-1, 1), y: near.y + random(-1, 1) };
      found.push({ point, polygon, edge: i % 5 ? 1 : 0, isInside: Boolean(LIB.isPointOverPolygon(point, polygon, i % 5 ? 1 : 0)) });
    }
    // The core rounds distances to 4 digits, so a little more than 0.5 cm is still near.
    const polygon = LIB.rotateRectangle(LIB.GetPolygonBySize({ x: 100, y: 100 }, 30, 20), 0);
    for (const y of [89.5, 89.49997, 89.49996, 89.4999, 89.49]) found.push({ point: { x: 90, y }, polygon, edge: 1, isInside: Boolean(LIB.isPointOverPolygon({ x: 90, y }, polygon, 1)) });
    return found;
  });
  assert(cases.some(({ isInside }) => isInside) && cases.some(({ isInside }) => !isInside));
  assert.deepEqual(cases.filter(({ point, polygon, edge, isInside }) => isPointOverPolygon(point, polygon, edge) !== isInside), []);
});

test('the browser of the user does not get the key', { skip: process.platform === 'win32' }, async () => {
  const environment = await readFile(opened, 'utf8');
  assert.match(environment, /^RPLANNER_URL=/m);
  assert.doesNotMatch(environment, /TYPESAFE_API_KEY/);
});

test('a free end of a cable in the corner of a turned box is connected', async () => {
  const box = await place('electric_box_wall', 215, 460), { pc } = await page.evaluate(id => ITEMS[id].props, box);
  await call('delete_objects', { collection: 'items', ids: [box] });
  const feed = await cable('wire_3_25', symbol, at(pc.x, pc.y + 6)); // inside only if the longer side stands along the wall
  const again = await place('electric_box_wall', 215, 460);
  await cable('wire_3_25', again, await place('socket', 500, 215));
  const [line] = (await call('set_board_lines', { board, lines: [{ device: devices[2], cables: [feed] }] })).lines;
  const { saved, findings } = await same();
  assert.deepEqual(saved.lines.find(({ id }) => id === line).kinds, ['socket']);
  assert(findings.some(finding => finding.rule === 'socket_rcd' && finding.line === line));
});

test('norms are searched on this computer', async () => {
  const { clauses } = await call('search_norms', { query: 'переріз для плити', limit: 3 });
  assert.equal(clauses.length, 3);
  assert.deepEqual([clauses[0].document, clauses[0].clause, clauses[0].verbatim], ['ДБН В.2.5-23:2025', '7.23', true]);
  assert.match(clauses[0].text, /не менше ніж 6 мм²/);
});

test('texts of a plan are sent only after the user agrees', async () => {
  await call('set_board_lines', { board, lines: [{ id: lines[0], name: 'Індукція 7 кВт' }] });
  const shown = await call('get_texts');
  await assert.rejects(call('check_texts'), /"?id"?.*get_texts/);
  assert.equal(requests.length, 0);
  assert(JSON.stringify(shown.texts).includes('Індукція 7 кВт'));

  await assert.rejects(call('check_texts', { id: 'yes' }), /Nothing was sent/);
  await call('set_board_lines', { board, lines: [{ id: lines[0], name: 'Індукція, телефон замовника' }] });
  await assert.rejects(call('check_texts', { id: shown.id }), /Nothing was sent/, 'a text that the user has not seen');
  assert.equal(requests.length, 0);
  await call('set_board_lines', { board, lines: [{ id: lines[0], name: 'Індукція 7 кВт' }] });

  const checked = await call('check_texts', { id: shown.id });
  assert.deepEqual(requests.map(({ state }) => state), shown.texts, 'exactly what was shown is sent');
  assert.equal(requests[0].key, 'Bearer test');
  const [found, ...others] = checked.remarks.filter(({ line }) => line === lines[0]);
  assert.deepEqual([found.level, found.rule, found.clause, found.board, found.p, others.length], ['must', 'stove_section', 'п. 7.23', board, 0.93, 0]);
  const { tools } = await editor.client.listTools();
  assert.deepEqual(tools.filter(({ annotations }) => annotations.openWorldHint).map(({ name }) => name), ['check_texts']);
  // Some clients run read-only tools without asking, so the one that sends must not be among them.
  assert.deepEqual(['get_texts', 'check_texts'].map(wanted => tools.find(({ name }) => name === wanted).annotations.readOnlyHint), [true, false]);
});
