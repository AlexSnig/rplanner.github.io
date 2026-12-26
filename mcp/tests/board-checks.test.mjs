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
const findings = async () => (await call('check_boards')).findings;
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
  assert.deepEqual(await about(lines[2]), ['must:stove_section']);
  assert.deepEqual(await about(lines[3]), ['must:breaker_cable', 'must:light_poles']);
  assert.deepEqual((await findings()).filter(({ line }) => !line).map(({ rule, clause }) => [rule, clause]), [['afdd', 'п. 7.26']]);

  await call('set_board_lines', { board, lines: [{ id: lines[1], cables: [cables[0], cables[1]] }] });
  assert.deepEqual(await about(lines[1]), ['advice:mixed_line', 'must:breaker_cable', 'must:socket_rcd']);
  assert.deepEqual(await about(lines[0]), ['unknown:no_cable']);
  await call('set_board_lines', { board, lines: [{ id: lines[0], cables: [cables[0]] }] });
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
  const old = await rename('Ванная');
  assert.deepEqual(await about(light), ['must:wet_afdd', 'must:wet_light_poles']);
  await rename(old);
});

test('the window shows the remarks of the open board', async () => {
  await call('show_sheet', { sheet: 'cables' });
  await page.click('#open_boards');
  const section = page.locator('.boards_checks');
  await section.locator('summary', { hasText: 'замечания: 6, рекомендации: 1' }).waitFor();
  await section.locator('li', { hasText: 'Л1: розеткам нужно УЗО с током утечки не больше 30 мА. п. 7.24' }).waitFor();
  assert.equal(await section.locator('.boards_must li').count(), (await findings()).filter(({ level }) => level === 'must').length);

  // It follows the board, and stays closed when somebody has closed it.
  await section.locator('summary').click();
  await page.locator(`#boards_dialog [data-key="breaker:${lines[0]}"]`).selectOption(group);
  await section.locator('summary', { hasText: 'замечания: 5' }).waitFor();
  assert.equal(await section.locator('li').first().isVisible(), false);
  await section.locator('summary').click();
  await section.locator('li').first().waitFor();

  await page.setViewportSize({ width: 360, height: 740 });
  const [scroll, client] = await page.evaluate(() => [boards_content.scrollWidth, boards_content.clientWidth]);
  assert(scroll <= client, `${scroll} px of contents in ${client} px`);
  if (process.env.SHOTS) {
    await page.screenshot({ path: `${process.env.SHOTS}/phone.png` });
    await page.setViewportSize({ width: 1500, height: 950 });
    await page.screenshot({ path: `${process.env.SHOTS}/desktop.png` });
  }
  await page.click('#boards_close');
});
