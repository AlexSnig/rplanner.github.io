// The calculation of lines in the real editor: the way to the farthest point, the command for agents and the window.
// The formulas are tested by hand-counted numbers in tests/circuit-calc.test.mjs.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, connected, saved, startEditor } from './harness.mjs';

const editor = await startEditor();
const { call } = editor;
after(editor.close);
const page = await editor.openPage();
page.setDefaultTimeout(5000);
await editor.addRoom(200, 200, 900, 700);

const place = async (name, x, y, more) => (await call('add_items', { items: [{ name, ...at(x, y), ...more }] })).ids[0];
const post = async id => (await call('list_objects', { collection: 'items' })).objects.find(item => item.id === id).posts[0].id;
const cable = async (type, ...path) => (await call('connect', { type, path: path.map(end => typeof end === 'string' ? { id: end } : end) })).created.cables_socket[0];
const symbol = await place('electric_shield_internal', 215, 300), box = await place('electric_box_wall', 500, 215);
const near = await post(await place('socket', 700, 215)), far = await post(await place('socket', 885, 500)), other = await post(await place('socket', 500, 690));

const calculated = async id => (await call('get_line_calculations')).boards.flatMap(({ lines }) => lines).find(line => line.id === id);
const lengths = async () => new Map((await call('get_boards')).boards.flatMap(({ lines }) => lines).flatMap(({ cables }) => cables).map(({ id, length_with_lifting_m }) => [id, length_with_lifting_m]));
const close = (value, expected, by = 0.02) => assert(Math.abs(value - expected) <= by, `${value} instead of ${expected}`);
const rules = async () => (await call('check_boards')).findings.filter(({ source }) => source === 'calculation').map(({ level, rule }) => `${level}:${rule}`);
let board, line, trunk, short, long;

test('the farthest point is behind the longer branch of a box', async () => {
  [trunk, short, long] = [await cable('wire_3_25', symbol, box), await cable('wire_3_25', box, near), await cable('wire_3_25', box, far)];
  board = (await call('set_board', { item: symbol })).board;
  const [breaker] = (await call('set_board_devices', { board, devices: [{ kind: 'breaker', poles: '1', current: 16, curve: 'C' }] })).devices;
  [line] = (await call('set_board_lines', { board, lines: [{ name: 'Розетки', device: breaker, cables: [trunk], load: 3000 }] })).lines;
  const metres = await lengths(), found = await calculated(line);
  assert.equal(metres.size, 3, 'the branches follow the line of the trunk');
  assert(metres.get(long) > metres.get(short));
  close(found.to_farthest_point_m, metres.get(trunk) + metres.get(long));
  assert.equal(found.all_cables_counted, undefined);
  close(found.current_a, 13, 0.05);
  close(found.voltage_drop_percent, 100 * 2 * found.to_farthest_point_m * 0.00741 * 1.1965 * 3000 / 230 / 230);
  assert.deepEqual([found.fault_a, found.trip_a], [null, 160]);
  assert.deepEqual(await rules(), ['unknown:no_loop']);
  await cable('wire_3_25', box, await post(await place('socket', 400, 215)));
  close((await calculated(line)).to_farthest_point_m, found.to_farthest_point_m, 0.001);
});

test('a chain goes on through a socket and through a frame, a ring counts whole', async () => {
  const frame = await place('socket', 300, 690, { posts: ['socket'] }), left = await post(await place('socket', 215, 600));
  const posts = (await call('list_objects', { collection: 'items' })).objects.find(({ id }) => id === frame).posts;
  assert.equal(posts.length, 2);
  const draw = (...path) => call('connect', { type: 'wire_3_25', path });
  // From an end of a cable the core goes on with the same cable, so the first one runs through a socket to the frame.
  const parts = [await cable('wire_3_25', symbol, at(600, 400), other)];
  await draw({ id: other }, { id: posts[0].id });
  const [second] = (await call('set_board_lines', { board, lines: [{ cables: parts }] })).lines;
  const sum = async () => { const metres = await lengths(); return parts.reduce((all, id) => all + metres.get(id), 0); };
  const first = await sum();
  close((await calculated(second)).to_farthest_point_m, first);

  parts.push(await cable('wire_3_25', posts[1].id, left));
  await call('set_board_lines', { board, lines: [{ id: second, cables: parts }] });
  assert(await sum() > first + 1);
  assert.equal((await calculated(second)).all_cables_counted, undefined);
  close((await calculated(second)).to_farthest_point_m, await sum());

  const chain = await sum();
  await draw({ id: left }, { id: symbol });
  assert(await sum() > chain + 2);
  assert.equal((await calculated(second)).all_cables_counted, true);
  close((await calculated(second)).to_farthest_point_m, await sum());
});

test('a branch from the middle of a cable: only the longer way counts', async () => {
  const end = await post(await place('socket', 700, 690)), side = await post(await place('socket', 885, 640));
  const trunk = await cable('wire_3_15', symbol, at(500, 400), end), [, bend] = (await call('list_objects', { collection: 'cables_socket' })).objects.find(({ id }) => id === trunk).points;
  const [third] = (await call('set_board_lines', { board, lines: [{ cables: [trunk] }] })).lines;
  const before = await calculated(third), alone = (await lengths()).get(trunk);
  close(before.to_farthest_point_m, alone);
  await call('connect', { type: 'wire_3_15', path: [{ id: side }, { id: bend.id }] });
  // The core keeps the branch in the same cable. All verticals count, but only one of the two flat ways from the bend.
  const joined = (await lengths()).get(trunk), { points } = (await call('list_objects', { collection: 'cables_socket' })).objects.find(({ id }) => id === trunk);
  const flat = to => { const [from, there] = [bend.id, to].map(id => points.find(one => one.id === id).point); return Math.hypot(from.x - there.x, from.y - there.y) / 100; };
  assert(flat(side) > flat(end) + 0.5);
  close((await calculated(third)).to_farthest_point_m, joined - flat(end));
});

test('the phase of a lamp goes to its switch and back', async () => {
  const joint = await place('electric_box_wall', 600, 215), lamp = await place('lightspot', 760, 420);
  const near = await post(await place('light_switch', 640, 215)), far = await post(await place('light_switch', 885, 230));
  const [trunk, light, first, second] = [await cable('wire_3_15', symbol, at(400, 350), joint), await cable('wire_3_15', joint, lamp), await cable('wire_3_15', joint, near), await cable('wire_3_15', joint, far)];
  const [id] = (await call('set_board_lines', { board, lines: [{ cables: [trunk, light, first, second] }] })).lines, metres = await lengths();
  const sum = (...ids) => ids.reduce((all, one) => all + metres.get(one), 0), way = async () => (await calculated(id)).to_farthest_point_m;
  close(await way(), sum(trunk, light, second), 0.03); // nobody has said which switch it is
  const [here, there] = [await post(await place('light_switch_through', 500, 215)), await post(await place('light_switch_through', 420, 215))];
  const two = [await cable('wire_3_15', joint, here), await cable('wire_3_15', joint, there)], all = [trunk, light, first, second, ...two];
  await call('set_board_lines', { board, lines: [{ id, cables: all }] });
  const more = await lengths(), sumOf = (...ids) => ids.reduce((whole, one) => whole + more.get(one), 0);
  close(await way(), Math.max(sumOf(trunk, light, second), sumOf(trunk, light, ...two)), 0.03); // two-way switches work together
  await call('connect', { type: 'cable', path: [{ id: near }, { id: lamp }] });
  close(await way(), Math.max(sum(trunk, light, first), sum(trunk, second)), 0.03);
  assert.equal((await calculated(id)).all_cables_counted, undefined);
});

test('two boards on one line: each gets its own cable', async () => {
  const [close5, away] = [await place('electric_shield', 215, 500), await place('electric_shield', 885, 400)], fork = await place('electric_box_wall', 215, 440);
  const parts = [await cable('wire_3_100', symbol, fork), await cable('wire_3_100', fork, close5), await cable('wire_3_100', fork, away)];
  const [feeder] = (await call('set_board_lines', { board, lines: [{ cables: parts }] })).lines;
  await call('set_board', { id: board, loop: 0.02, loop_n: 0.02 });
  const ids = [];
  for (const item of [close5, away]) ids.push((await call('set_board', { name: item, item, fed_by: feeder })).board);
  const metres = await lengths(), found = (await call('get_line_calculations')).boards, loopOf = id => found.find(one => one.id === id).loop_ohm;
  const [short, long] = [metres.get(parts[0]) + metres.get(parts[1]), metres.get(parts[0]) + metres.get(parts[2])];
  close(loopOf(ids[0]), 0.02 + 2 * short * 0.00183, 0.0002);
  close(loopOf(ids[1]), 0.02 + 2 * long * 0.00183, 0.0002);
  close(found.find(({ id }) => id === ids[0]).greatest_fault_a, 253 / loopOf(ids[0]), 20);
  await call('delete_from_boards', { ids: [...ids, feeder] });
  await call('set_board', { id: board, loop: null, loop_n: null });
});

test('a part that hangs on nothing makes the whole line count', async () => {
  const lost = await place('electric_box_wall', 300, 685);
  const [begun, torn] = [await cable('wire_3_25', symbol, at(250, 450), at(260, 460)), await cable('wire_3_25', lost, at(420, 600), at(430, 610))];
  const [id] = (await call('set_board_lines', { board, lines: [{ cables: [begun, torn] }] })).lines, metres = await lengths(), found = await calculated(id);
  assert.equal(found.all_cables_counted, true);
  close(found.to_farthest_point_m, metres.get(begun) + metres.get(torn), 0.03);
});

test('the measured loop gives the short circuit, and everything is saved', async () => {
  await call('set_board', { id: board, loop: 1.2, loop_n: 0.9, earthing: 'TN-C-S', dwelling: 'gas', allowed: 4 });
  const found = await calculated(line), z = 1.2 + 2 * found.to_farthest_point_m * 0.00741;
  close(found.fault_a, 2 / 3 * 230 / z, 1);
  close(found.fault_neutral_a, 2 / 3 * 230 / (z - 0.3), 1);
  assert((await rules()).includes('must:fault_earth'));
  assert((await rules()).includes('advice:allowed_power'));
  const { supply, greatest_fault_a } = (await call('get_line_calculations')).boards[0];
  assert.deepEqual([supply.power_kw, supply.phases, greatest_fault_a], [5, 1, 281]);
  await saved(page);
  await page.reload();
  await connected(page);
  assert.equal((await calculated(line)).fault_a, found.fault_a);
  const [report] = (await call('get_boards')).boards;
  assert.deepEqual([report.loop, report.loop_n, report.earthing, report.dwelling, report.allowed, report.lines[0].load], [1.2, 0.9, 'TN-C-S', 'gas', 4, 3000]);
});

test('the window shows the calculation and takes the loads', async () => {
  await call('show_sheet', { sheet: 'cables' });
  await page.click('#open_boards');
  const section = page.locator('.boards_calculation'), row = section.locator('tbody tr').first(), inlet = page.locator('.boards_inlet');
  assert.match(await inlet.innerText(), /Расчётная мощность ввода 5,0 кВт, ток 23,6 А/);
  assert.match(await row.innerText(), /13,0 А/);
  // 13 A need 16 A at least, and that is the most for 2.5 mm² laid in the worst way. The loop L-N of 0.9 Ω is too high for C.
  const { breaker } = await calculated(line);
  assert.deepEqual([breaker.current_a, breaker.least_a, breaker.greatest_by_code_a, breaker.curve, breaker.rcd_ma, breaker.missing], [16, 16, 16, 'B', 30, ['laying']]);
  assert.match(await row.innerText(), /B16 \+ УЗО 30\sмА/);
  const load = section.locator(`[data-key="load:${line}"]`);
  await load.fill('2300');
  await load.press('Enter');
  await page.waitForFunction(() => /10,0 А/.test(document.querySelector('.boards_calculation tbody tr').innerText));
  assert.equal((await calculated(line)).current_a, 10);
  await inlet.locator('[data-key="earthing"]').selectOption('TT');
  await page.waitForFunction(() => /TT без УЗО/.test(document.querySelector('.boards_checks').textContent));
  await page.evaluate(() => document.activeElement.blur()); // an agent waits while somebody types
  await saved(page);
  await call('get_overview');
  await call('history', { direction: 'undo', users_step: true });
  await call('history', { direction: 'undo', users_step: true });
  assert.equal((await calculated(line)).current_a, 13, 'every value is one undo step');
  if (process.env.SHOT) { await page.setViewportSize({ width: 1500, height: 1300 }); await section.scrollIntoViewIfNeeded(); await page.locator('#boards_dialog').screenshot({ path: process.env.SHOT }); }
});
