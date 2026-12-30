// What the checks of boards read from the drawing: sockets, lamps, switches, stoves and bathrooms, and how the window shows it.
// The rules themselves are tested without a browser in tests/board-checks.test.mjs.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, startEditor } from './harness.mjs';

const editor = await startEditor();
const { call } = editor;
after(editor.close);
const page = await editor.openPage();
page.setDefaultTimeout(5000);
await editor.addRoom(200, 200, 700, 700);
await editor.addRoom(1000, 200, 1300, 700);

const place = async (name, x, y) => (await call('add_items', { items: [{ name, ...at(x, y) }] })).ids[0];
const cable = async (type, ...path) => (await call('connect', { type, path: path.map(end => typeof end === 'string' ? { id: end } : end) })).created.cables_socket[0];
// What circuit-calc.js finds is tested in circuit-calc.test.mjs.
const findings = async () => (await call('check_boards')).findings.filter(({ source }) => !source);
const about = async line => (await findings()).filter(found => found.line === line).map(({ level, rule }) => `${level}:${rule}`).sort();

const symbol = await place('electric_shield_internal', 215, 300);
let board, group, lines;

test('consumers are recognised on the plan', async () => {
  const [socket, keys, stove, lamp] = [await place('socket', 685, 300), await place('light_switch', 215, 600), await place('wire_stove', 500, 690), await place('chandelier', 450, 450)];
  const cables = [await cable('wire_3_25', symbol, socket), await cable('wire_3_15', symbol, keys), await cable('wire_3_40', symbol, stove), await cable('wire_5_15', symbol, lamp)];
  board = (await call('set_board', { item: symbol })).board;
  const { devices } = await call('set_board_devices', { board, devices: [
    { key: 'inlet', kind: 'breaker', poles: '2', current: 40, curve: 'C' }, { from: 'inlet', kind: 'spd', poles: '2' },
    { key: 'fire', from: 'inlet', kind: 'rcd', poles: '2', current: 63, leakage: 300, selective: true },
    { key: 'group', from: 'fire', kind: 'rcd', poles: '2', current: 40, leakage: 30 },
    { from: 'fire', kind: 'breaker', poles: '1', current: 25, curve: 'C' },
  ] });
  group = devices[3];
  ({ lines } = await call('set_board_lines', { board, lines: cables.map(id => ({ device: devices[4], cables: [id] })) }));
  assert.deepEqual(await about(lines[0]), ['must:breaker_cable', 'must:socket_rcd']);
  assert.deepEqual(await about(lines[1]), ['must:breaker_cable']);
  assert.deepEqual(await about(lines[2]), ['must:stove_section', 'unknown:laying']);
  assert.deepEqual(await about(lines[3]), ['must:breaker_cable']);
  assert.deepEqual((await findings()).filter(({ line }) => !line).map(({ rule, clause }) => [rule, clause]), [['afdd', 'п. 7.26']]);

  await call('set_board_lines', { board, lines: [{ id: lines[1], cables: [cables[0], cables[1]] }] });
  assert.deepEqual(await about(lines[1]), ['advice:mixed_line', 'must:breaker_cable', 'must:socket_rcd']);
  assert.deepEqual(await about(lines[0]), ['unknown:no_cable']);
  await call('set_board_lines', { board, lines: [{ id: lines[0], cables: [cables[0]] }] });
});

test('a thermostat counts as heating once a heating cable is joined to it', async () => {
  const thermostat = await place('socket_thermo', 350, 690);
  const [id] = (await call('set_board_lines', { board, lines: [{ device: group, laying: 'B2', cables: [await cable('wire_3_100', symbol, thermostat)] }] })).lines;
  assert.deepEqual(await about(id), []);
  await call('connect', { type: 'warm_floor_wire', path: [{ id: thermostat }, at(400, 500)] });
  assert.deepEqual(await about(id), ['must:heat']);
  assert.match((await findings()).find(({ line }) => line === id).text, /нужно УЗДП/);

  // The mat of another thermostat lies in the bathroom, on the other side of the wall.
  const far = await place('socket_thermo', 685, 500);
  await call('connect', { type: 'warm_floor_wire', path: [{ id: far }, at(1150, 600)] });
  await call('set_board_devices', { board, devices: [{ id: group, leakage: 100 }] });
  await call('set_board_lines', { board, lines: [{ id, cables: [await cable('wire_3_100', symbol, far)] }] });
  assert.deepEqual(await about(id), ['must:heat']);
  const bath = await place('bathtub_acryl', 1100, 300);
  assert.deepEqual(await about(id), ['must:heat', 'must:wet_rcd']);

  // A mat of the dry room that only comes close to the wall of the bathroom does not lie in it.
  const [{ x: edge }] = await page.evaluate(() => Object.values(ROOMS2).map(({ polygon }) => ({ x: Math.min(...polygon.map(({ x }) => x)) })).sort((a, b) => b.x - a.x));
  const near = await place('socket_thermo', 685, 600);
  await call('connect', { type: 'warm_floor_wire', path: [{ id: near }, at(edge - 0.25, 650)] });
  await call('set_board_lines', { board, lines: [{ id, cables: [await cable('wire_3_100', symbol, near)] }] });
  assert.deepEqual(await about(id), ['must:heat']);
  await call('delete_objects', { collection: 'items', ids: [bath] });
  await call('set_board_devices', { board, devices: [{ id: group, leakage: 30 }] });
  await call('delete_from_boards', { ids: [id] });
});

test('a bathroom is known by its bath or its name', async () => {
  const [breaker] = (await call('set_board_devices', { board, devices: [{ from: group, kind: 'breaker', poles: '1', current: 10, curve: 'B' }] })).devices;
  const [socket, lamp] = [await place('socket_ip44', 1285, 400), await place('lightspot', 1150, 450)];
  const [line, light] = (await call('set_board_lines', { board, lines: [
    { device: breaker, cables: [await cable('wire_3_25', symbol, at(850, 400), socket)] }, { device: breaker, cables: [await cable('wire_3_15', symbol, at(850, 450), lamp)] },
  ] })).lines;
  assert.deepEqual(await about(line), []);
  assert.deepEqual(await about(light), []);
  const bath = await place('bathtub_acryl', 1100, 300);
  assert.deepEqual(await about(line), ['must:wet_afdd']);
  assert.deepEqual(await about(light), ['must:wet_afdd', 'must:wet_light_poles']);
  assert.deepEqual(await about(lines[0]), ['must:breaker_cable', 'must:socket_rcd'], 'the other room is dry');
  await call('delete_objects', { collection: 'items', ids: [bath] });
  assert.deepEqual(await about(line), []);
  const rename = name => page.evaluate(([id, name]) => {
    const zone = ROOMS2[ITEMS[id].props.id_room].zones[0];
    const old = zone.name;
    zone.name = name;
    return old;
  }, [lamp, name]);
  // A bath outside any closed room says nothing about lamps that stand outside too.
  const [far, street] = [await place('bathtub_acryl', 1600, 900), await place('chandelier', 1700, 200)];
  assert.equal(await page.evaluate(ids => ids.some(id => ROOMS2[ITEMS[id].props.id_room]), [far, street]), false);
  const [outside] = (await call('set_board_lines', { board, lines: [{ device: breaker, cables: [await cable('wire_3_15', symbol, at(850, 150), street)] }] })).lines;
  assert.deepEqual(await about(outside), []);
  await call('delete_from_boards', { ids: [outside] });
  const old = await rename('Ванная');
  for (const name of ['Ванная', 'Ванна кімната', 'Санвузол', 'с/в', 'Душова']) {
    await rename(name);
    assert.deepEqual(await about(light), ['must:wet_afdd', 'must:wet_light_poles'], name);
  }
  await rename(old);
});

test('the window shows the remarks of the open board', async () => {
  await call('show_sheet', { sheet: 'cables' });
  await page.click('#open_boards');
  const section = page.locator('.boards_checks');
  await section.locator('summary', { hasText: 'замечания: 5, рекомендации: 1, не проверено: 2' }).waitFor();
  await section.locator('li', { hasText: 'Л1: розеткам нужно УЗО с током утечки не больше 30 мА. п. 7.24' }).waitFor();
  assert.equal(await section.locator('.boards_must li').count(), (await findings()).filter(({ level }) => level === 'must').length);

  // It follows the board, and stays closed when somebody has closed it.
  await section.locator('summary').click();
  await page.locator(`#boards_dialog [data-key="breaker:${lines[0]}"]`).selectOption(group);
  await section.locator('summary', { hasText: 'замечания: 4' }).waitFor();
  assert.equal(await section.locator('li').first().isVisible(), false);
  await section.locator('summary').click();
  await section.locator('li').first().waitFor();

  // 25 A on 4 mm² is right in a conduit in masonry, so saying how the cable is laid answers the question.
  await section.locator('li', { hasText: 'Автомат C25 · 1P подходит' }).waitFor();
  await page.locator(`#boards_dialog [data-key="laying:${lines[2]}"]`).selectOption('B2');
  await section.locator('li', { hasText: 'Укажите прокладку' }).waitFor({ state: 'detached' });
  assert.equal((await call('get_boards')).boards[0].lines[2].laying, 'B2');

  await page.setViewportSize({ width: 360, height: 740 });
  const [scroll, client] = await page.evaluate(() => [boards_content.scrollWidth, boards_content.clientWidth]);
  assert(scroll <= client, `${scroll} px of contents in ${client} px`);
  await page.click('#boards_close');
});
