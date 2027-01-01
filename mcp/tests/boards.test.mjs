// Electrical boards in the real editor: the window, the menus, metres of lines, undo, saving and the commands for agents.
// The rules of the model itself are tested without a browser in tests/boards.test.mjs.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { at, connected, saved, startEditor } from './harness.mjs';

const editor = await startEditor();
const { call } = editor;
after(editor.close);
const page = await editor.openPage();
page.setDefaultTimeout(5000);
await editor.addRoom(200, 200, 900, 700);

const place = async (name, x, y) => (await call('add_items', { items: [{ name, ...at(x, y) }] })).ids[0];
const post = async id => (await call('list_objects', { collection: 'items' })).objects.find(item => item.id === id).posts[0].id;
const symbol = await place('electric_shield_internal', 215, 300), garageSymbol = await place('electric_shield', 885, 600);
const socketA = await post(await place('socket', 885, 300)), socketB = await post(await place('socket', 500, 690)), socketC = await post(await place('socket', 700, 215));
const box = await place('electric_box_wall', 500, 215);

const cable = async (type, ...path) => (await call('connect', { type, path: path.map(end => typeof end === 'string' ? { id: end } : end) })).created.cables_socket[0];
const onPlan = async id => (await call('list_objects', { collection: 'cables_socket' })).objects.find(line => line.id === id).length_m;
const near = (actual, expected) => assert(Math.abs(actual - expected) < 0.015, `${actual} m instead of ${expected} m`);
const report = async () => (await call('get_boards')).boards;
const undo = () => call('history', { direction: 'undo' });
const field = key => page.locator(`#boards_dialog [data-key="${key}"]`);
const openWindow = async () => {
  await call('show_sheet', { sheet: 'cables' });
  await page.click('#open_boards');
};
const closeWindow = async () => {
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('boards_dialog').open);
};
// Right-clicks a point given in centimetres of the plan.
const menuAt = async (x, y) => {
  const [left, top] = await page.evaluate(([x, y]) => {
    const point = Object.assign(svg.node.createSVGPoint(), { x, y }).matrixTransform(svg.node.getScreenCTM());
    return [point.x, point.y];
  }, [x, y]);
  await page.mouse.move(left - 30, top - 30);
  await page.mouse.move(left, top, { steps: 3 });
  await page.mouse.click(left, top, { button: 'right' });
};

let feed, light, toGarage, main, garage;

test('a plan without boards keeps no trace of them', async () => {
  feed = await cable('wire_3_25', symbol, socketA);
  light = await cable('wire_3_15', symbol, at(300, 600), socketB);
  toGarage = await cable('wire_5_60', symbol, at(400, 500), garageSymbol);
  const result = await call('get_boards');
  assert.deepEqual(result.boards, []);
  assert.deepEqual(result.symbols_without_board.sort(), [symbol, garageSymbol].sort());
  assert.deepEqual(result.cables_without_line.map(({ id }) => id).sort(), [feed, light, toGarage].sort());
  assert.equal(await page.evaluate(() => 'boards' in project.copy() || 'boards' in project.localCopy()), false);
  await call('show_sheet', { sheet: 'cables' });
  assert.equal(await page.isVisible('#wiring_free'), false, 'who does not use boards is not told about lines');
});

test('a board that stands on the plan is in the window before anybody fills it', async () => {
  await openWindow();
  const tabs = page.locator('#boards_tabs button'), text = () => page.innerText('#boards_content');
  assert.deepEqual(await tabs.evaluateAll(all => all.map(({ dataset }) => dataset.key)), ['symbol:' + symbol, 'symbol:' + garageSymbol, 'add']);
  assert.match(await text(), /стоит на плане, но ещё не наполнен/);
  await field('symbol:' + garageSymbol).click();
  await page.waitForFunction(id => document.querySelector(`[data-key="symbol:${id}"]`).ariaPressed === 'true', garageSymbol);
  await field('create').click();
  await page.waitForFunction(() => document.querySelector('#boards_tabs [data-key^="tab:"]'));
  assert.deepEqual((await report()).map(({ item }) => item), [garageSymbol], 'the tab that was open, not the first one');
  assert.deepEqual((await call('get_boards')).symbols_without_board, [symbol]);
  assert.equal(await field('symbol:' + symbol).count(), 1, 'the other one still waits');
  // An agent fills the board whose tab is open.
  await field('symbol:' + symbol).click();
  await field('create').waitFor();
  await page.evaluate(() => document.activeElement.blur());
  await call('get_overview');
  const { board } = await call('set_board', { item: symbol });
  await page.waitForFunction(id => document.querySelector(`[data-key="tab:${id}"]`)?.ariaPressed === 'true', board);
  await closeWindow();
  await call('delete_from_boards', { ids: (await report()).map(({ id }) => id) });
});

test('the open tab and the plan behind the window stay as they were after a board is filled', async () => {
  const pressed = key => page.waitForFunction(key => document.querySelector('#boards_tabs [aria-pressed="true"]').dataset.key.startsWith(key), key);
  const step = async keys => {
    await page.keyboard.press(keys);
    await page.waitForFunction(() => !undo_redo_process && !document.querySelector('#planner_container.plan_change'));
  };
  await call('show_sheet', { sheet: 'sockets' });
  const corner = await page.evaluate(id => ITEMS[id].props.pc, symbol);
  await menuAt(corner.x, corner.y + 11); // the core takes this symbol for the selected one
  await page.click('#cm-furniture--board');
  await pressed('symbol:' + symbol);
  await field('symbol:' + garageSymbol).click();
  await pressed('symbol:' + garageSymbol);
  await field('create').click();
  await pressed('tab:');
  // The pressed button is gone, so nothing in the window has the focus.
  await page.keyboard.press('Delete');
  assert.deepEqual(await page.evaluate(ids => ids.map(id => id in ITEMS), [symbol, garageSymbol]), [true, true], 'Delete does not reach the plan');
  assert.equal(await page.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true }))), false, 'Ctrl+S saves the plan and not the page');
  const [{ id: board, item }] = await report();
  assert.equal(item, garageSymbol);
  await step('Control+z');
  await pressed('symbol:' + garageSymbol);
  await step('Control+Shift+z');
  await pressed('tab:' + board);
  // Two boards without a symbol come back to their tabs too, one by one.
  await step('Control+z');
  await pressed('symbol:' + garageSymbol);
  const added = [];
  for (let count = 1; count < 3; count++) {
    await field('add').click();
    await page.waitForFunction(count => document.querySelectorAll('#boards_tabs [data-key^="tab:"]').length === count, count);
    added.push(await page.evaluate(() => document.querySelector('#boards_tabs [aria-pressed="true"]').dataset.key));
  }
  assert.deepEqual((await report()).map(({ id, item }) => ['tab:' + id, item]), added.map(key => [key, null]), 'nobody knows which of the two symbols is meant');
  await step('Control+z');
  await pressed(added[0]);
  await step('Control+z');
  await pressed('symbol:');
  for (const key of added) {
    await step('Control+Shift+z');
    await pressed(key);
  }
  await closeWindow();
  await call('get_overview');
  await call('delete_from_boards', { ids: (await report()).map(({ id }) => id) });
});

test('only a board that stays on the plan can be filled', async () => {
  const waiting = async () => (await call('get_boards')).symbols_without_board;
  const { ids: [old] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(885, 450) }] });
  const inMenu = async () => {
    await call('show_sheet', { sheet: 'init' });
    const { x, y } = await page.evaluate(id => ITEMS[id].props.pc, old);
    await menuAt(x, y);
    await page.waitForSelector('#cm-furniture', { state: 'visible' });
    return page.isVisible('#cm-furniture--board');
  };
  assert((await waiting()).includes(old), 'an old board may stay');
  assert.equal(await inMenu(), true);
  await page.evaluate(() => RESET());
  await call('demolish', { items: [old] });
  assert(!(await waiting()).includes(old), 'nobody fills a board that is taken down');
  assert.equal(await inMenu(), false);
  await page.evaluate(() => RESET());
  const twin = await place('electric_shield', 885, 300);
  await openWindow();
  const titles = await page.locator('#boards_tabs .boards_waiting').evaluateAll(all => all.map(({ dataset, textContent }) => [dataset.key, textContent]));
  assert.deepEqual(titles.map(([key]) => key), [symbol, garageSymbol, twin].map(id => 'symbol:' + id));
  assert.deepEqual(titles.slice(1).map(([, title]) => title.slice(-4)), [' (1)', ' (2)'], 'two boards of one kind are told apart');
  await field('symbol:' + twin).click();
  await page.waitForFunction(id => document.querySelector(`[data-key="symbol:${id}"]`).ariaPressed === 'true', twin);
  await page.evaluate(() => document.activeElement.blur());
  await call('get_overview');
  await call('delete_objects', { collection: 'items', ids: [twin] });
  await field('create').click(); // the tab is still open
  await page.waitForFunction(() => document.querySelector('.boards_message').textContent.includes('щита на плане уже нет'));
  assert.equal(await field('symbol:' + twin).count(), 0);
  assert.deepEqual(await report(), [], 'no board for a symbol that is gone');
  await closeWindow();
  await call('delete_objects', { collection: 'items', ids: [old] });
});

test('an agent fills a board in one step', async () => {
  main = (await call('set_board', { item: symbol, places: 12 })).board;
  const { devices } = await call('set_board_devices', { board: main, devices: [
    { key: 'inlet', kind: 'switch', poles: '2', current: 63 },
    { from: 'inlet', kind: 'spd', poles: '2', spd_type: '2' },
    { key: 'group', from: 'inlet', kind: 'rcd', poles: '2', current: 40, leakage: 30, rcd_type: 'A' },
    { from: 'group', kind: 'breaker', poles: '1', current: 16, curve: 'C', name: 'QF1' },
    { from: 'group', kind: 'breaker', poles: '1', current: 10, curve: 'B' },
  ] });
  const { lines } = await call('set_board_lines', { board: main, lines: [
    { name: 'Розетки', device: devices[3], cables: [feed] }, { name: 'Гараж', cables: [toGarage] },
  ] });
  garage = (await call('set_board', { name: 'Гараж', item: garageSymbol, fed_by: lines[1] })).board;
  const [board, other] = await report();
  assert.deepEqual([board.name, board.item, board.places, board.modules], ['ЩО-1', symbol, 12, { used: 8, unknown: 0, free: 4, missing: 0, unplaced: 0 }]);
  assert.deepEqual(board.devices.map(({ id, depth }) => [id, depth]), devices.map((id, i) => [id, [0, 1, 1, 2, 2][i]]));
  assert.equal(board.devices[3].title, 'Автомат «QF1» C16 · 1P');
  assert.equal(other.fed_by, lines[1]);
  // Board at 120 cm, socket at 30, wired along the floor: 1.2 + 0.3 of drops. The spare is 0.15 at the socket, 0.8 in a board of 12 places and 1.2 in one of unknown size.
  near(board.lines[0].length_with_lifting_m, await onPlan(feed) + 1.2 + 0.3 + 0.15 + 0.8);
  near(board.lines[1].length_with_lifting_m, await onPlan(toGarage) + 1.2 + 1.2 + 0.8 + 1.2);
  assert.deepEqual((await call('get_overview')).boards.map(({ name, devices, lines }) => [name, devices, lines]), [['ЩО-1', 5, 2], ['Гараж', 0, 0]]);
});

test('an agent rearranges devices without losing their lines', async () => {
  const before = await report();
  const [first, second] = before[0].devices.slice(3).map(({ id }) => id);
  await call('set_board_devices', { board: main, order: [second, first] });
  const [board] = await report();
  assert.deepEqual(board.devices.slice(3).map(({ id }) => id), [second, first]);
  assert.deepEqual(board.lines, before[0].lines);
  await assert.rejects(call('set_board_devices', { board: main }), /Give "devices"/);
  await call('set_board_devices', { board: main, order: [first, second] });
  assert.deepEqual(await report(), before);
});

test('what makes no sense is refused and changes nothing', async () => {
  const before = await report();
  const [board] = before, [inlet, spd, group] = board.devices;
  await assert.rejects(call('set_board', { id: main, fed_by: board.lines[1].id }), /cannot feed itself/);
  await assert.rejects(call('set_board', { item: box }), /not a board symbol/);
  await assert.rejects(call('set_board', { item: symbol }), /already belongs/);
  await assert.rejects(call('set_board_devices', { board: main, devices: [{ id: inlet.id, name: 'QS1' }, { id: inlet.id, from: group.id }] }), /cannot be fed from itself/);
  await assert.rejects(call('set_board_devices', { board: main, devices: [{ kind: 'breaker', from: spd.id }] }), /surge protection/);
  await assert.rejects(call('set_board_devices', { board: main, devices: [{ kind: 'breaker', poles: '7' }] }), /Invalid arguments/);
  await assert.rejects(call('set_board_lines', { board: main, lines: [{ cables: ['none'] }] }), /No "none" in cables_socket/);
  await assert.rejects(call('delete_from_boards', { ids: [group.id, 'none'] }), /No board, device or line/);
  assert.deepEqual(await report(), before);
});

test('cables behind a junction box count in the line, undo takes one step', async () => {
  const [board] = await report();
  const first = await cable('wire_3_15', symbol, box), second = await cable('wire_3_15', box, socketC);
  await call('set_board_lines', { board: main, lines: [{ name: 'Свет', device: board.devices[4].id, cables: [first] }] });
  const lighting = async () => (await report())[0].lines.find(({ name }) => name === 'Свет');
  const line = await lighting();
  assert.equal(line.number, 3);
  assert.deepEqual(line.cables.map(({ id, through_box }) => [id, through_box]), [[first, undefined], [second, true]]);
  const { lines } = await call('get_quantities');
  const all = lines.find(({ collection, type }) => collection === 'cables_socket' && type === 'wire_3_15').length_with_lifting_m;
  const [free] = (await call('get_boards')).cables_without_line;
  assert.equal(free.id, light);
  near(line.length_with_lifting_m, all - free.length_with_lifting_m);

  await call('delete_objects', { collection: 'cables_socket', ids: [first] });
  assert.deepEqual((await lighting()).cables, [], 'the line outlives its cable');
  assert.deepEqual((await call('get_boards')).cables_without_line.map(({ id }) => id).sort(), [light, second].sort());
  await undo();
  assert.deepEqual(await lighting(), line);

  // Deleting the symbol keeps the board too.
  await call('delete_objects', { collection: 'items', ids: [garageSymbol] });
  assert.match((await report())[1].item_note, /not on the plan/);
  await undo();
  assert.equal((await report())[1].item_note, undefined);

  await call('delete_from_boards', { ids: [line.id] });
  assert.equal(await lighting(), undefined);
  await undo();
  assert.deepEqual(await lighting(), line);
  await call('history', { direction: 'redo' });
  assert.equal(await lighting(), undefined);
  await undo();
});

test('the window edits the board and keeps its keys to itself', async () => {
  await call('get_overview');
  await openWindow();
  assert.equal(await field('tab:' + main).getAttribute('aria-pressed'), 'true');
  await page.evaluate(id => { selectedObject = 'item'; selected.item = ITEMS[id]; }, symbol);
  await field('name').click();
  await page.keyboard.press('Control+A');
  await page.keyboard.press('Delete');
  await page.keyboard.type('Квартира');
  await page.keyboard.press('Tab');
  await page.waitForFunction(id => document.querySelector(`[data-key="tab:${id}"]`).textContent === 'Квартира', main);
  assert.equal(await page.evaluate(() => document.activeElement.dataset.key), 'item', 'Tab goes on to the next field');
  assert.equal(await page.evaluate(id => id in ITEMS, symbol), true, 'Delete in a field must not reach the plan');

  // A click alone draws nothing anew: what is typed right after it would be lost.
  await field('name').evaluate(node => { node.dataset.same = '1'; });
  await field('name').click();
  await page.waitForTimeout(100);
  assert.equal(await field('name').getAttribute('data-same'), '1');

  // A new device opens its fields; a click that ends the editing of a field still counts.
  const group = (await report())[0].devices[2].id;
  await field('add:' + group).selectOption('voltage_relay');
  await field('current').fill('63');
  await field('poles').focus(); // as a click or Tab would: choosing alone does not take the focus
  await field('poles').selectOption('2');
  await page.locator('#boards_dialog', { hasText: 'без указанной ширины: 1' }).waitFor();
  await field('width').fill('3');
  await field('add_line').click();
  const [board] = await report();
  const relay = board.devices.at(-1);
  assert.deepEqual([relay.kind, relay.from, relay.current, relay.poles, relay.width], ['voltage_relay', group, 63, '2', 3]);
  assert.deepEqual(board.modules, { used: 11, unknown: 0, free: 1, missing: 0, unplaced: 0 });
  assert.equal(board.lines.length, 4);

  // Devices that would close a loop are not offered as a source.
  await field('device:' + group).click();
  await page.locator(`[data-key="device:${group}"][aria-expanded="true"]`).waitFor(); // the window draws itself anew after the click
  const sources = await field('from').locator('option').evaluateAll(options => options.map(({ value }) => value));
  assert.deepEqual(sources, ['', board.devices[0].id]);

  await field('number:' + board.lines[3].id).fill('-2');
  await field('add_line').focus();
  await page.locator('.boards_message', { hasText: 'не подходит' }).waitFor();
  assert.equal(await field('number:' + board.lines[3].id).inputValue(), '4');
  await field('breaker:' + board.lines[3].id).selectOption(relay.id);
  await page.locator('.boards_branch', { hasText: 'Л4' }).waitFor();
  await page.keyboard.press('Control+z');
  await page.locator('.boards_branch', { hasText: 'Л4' }).waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => document.getElementById('boards_dialog').open), true);
  await field('drop:' + board.lines[3].id).click();
  await field('device:' + relay.id).click();
  await field('remove').click();
  await closeWindow();
  assert.deepEqual((await report())[0].devices.map(({ id }) => id), board.devices.slice(0, 5).map(({ id }) => id));
  await call('get_overview');
});

test('what no drawing tells is asked at the top of the window, from the first minute of a board', async () => {
  await call('get_overview');
  const { board } = await call('set_board', { name: 'Дача' }), own = async () => (await report()).find(({ id }) => id === board);
  assert.deepEqual((await own()).undecided, ['earthing', 'phases', 'inlet', 'spd', 'rcd', 'afdd']);
  await openWindow();
  await field('tab:' + board).click();
  const section = page.locator('#boards_dialog .boards_inlet');
  await section.waitFor();
  const titles = await page.locator('#boards_dialog h3').allInnerTexts();
  assert.deepEqual(titles.filter(title => ['Ввод и защита', 'Аппараты'].includes(title)), ['Ввод и защита', 'Аппараты'], 'it stands above the devices');

  await field('earthing').selectOption('TN-S');
  await field('phases').selectOption('1');
  await field('inlet').fill('20');
  await field('inlet').press('Enter');
  await field('dwelling').selectOption('gas');
  await section.locator('p', { hasText: 'ток 23,6 А' }).waitFor(); // 5000 / (230 * 0.92), before any device is there
  const tooSmall = page.locator('.boards_checks li', { hasText: 'вводной автомат до щита меньше: 20' });
  await tooSmall.waitFor();
  await field('inlet').fill('32');
  await field('inlet').press('Enter');
  await tooSmall.waitFor({ state: 'detached' });
  assert.deepEqual((await own()).undecided, ['spd', 'rcd', 'afdd']);
  assert.equal(await field('protect:afdd').locator('option[value="lines"]').isDisabled(), true, 'there are no lines yet');

  // Each choice puts a device into its place and becomes a button that leads to it.
  await field('protect:rcd').focus();
  await field('protect:rcd').selectOption('300');
  await page.locator('button[data-key="protect:rcd"]', { hasText: '2P · 300 мА · S' }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement.dataset.key), 'protect:rcd', 'Tab goes on from here');
  await field('protect:breaker').click();
  await page.locator('button[data-key="protect:breaker"]', { hasText: 'QF1 32 А' }).waitFor();
  await field('protect:spd').selectOption('2');
  await field('protect:afdd').selectOption('no');
  await field('protect:breaker').click();
  await page.locator('.boards_editor').waitFor();
  assert.equal(await field('current').inputValue(), '32');
  assert.equal(await page.evaluate(() => { const { top, bottom } = document.querySelector('.boards_editor').getBoundingClientRect(), view = boards_content.getBoundingClientRect(); return top > view.top && bottom < view.bottom; }), true, 'its fields are in sight');

  // The next device goes behind all of it, not beside it.
  await field('add_behind').selectOption('breaker');
  await page.waitForFunction(id => boards.get(id).devices.length === 4, board);
  let now = await own();
  assert.deepEqual(now.devices.map(({ kind, depth }) => [kind, depth]), [['breaker', 0], ['spd', 1], ['rcd', 1], ['breaker', 2]]);
  assert.deepEqual([now.protection, now.undecided, now.inlet, now.phases], [{ breaker: [now.devices[0].id], spd: [now.devices[1].id], rcd: [now.devices[2].id], afdd: 'no' }, [], null, '1']);

  // Every answer is one undo step.
  await page.keyboard.press('Escape');
  await saved(page);
  await call('get_overview');
  for (let i = 0; i < 3; i++) await call('history', { direction: 'undo', users_step: true });
  now = await own();
  assert.deepEqual([now.devices.map(({ kind }) => kind), now.undecided], [['breaker', 'rcd'], ['spd', 'afdd']]);

  // One at the meter stays there when the board has its own, so there is a field for each.
  await openWindow();
  await field('tab:' + board).click();
  await section.locator('label', { hasText: 'Автомат до щита, А' }).waitFor();
  assert.equal(await field('inlet').inputValue(), '');
  await field('inlet').fill('25');
  await field('inlet').press('Tab');
  await page.waitForFunction(id => boards.get(id).inlet === 25, board);
  await page.keyboard.press('Escape');
  await saved(page);
  await call('get_overview');
  now = await own();
  assert.deepEqual([now.inlet, now.protection.breaker], [25, [now.devices[0].id]]);

  // A board behind another one has only its own loops and earthing.
  const { lines: [feeder] } = await call('set_board_lines', { board, lines: [{ device: now.devices[1].id }] });
  const { board: shed } = await call('set_board', { name: 'Сарай', phases: '3', allowed: 5 });
  await call('set_board', { id: shed, fed_by: feeder });
  const { phases, allowed, undecided } = (await report()).find(({ id }) => id === shed);
  assert.deepEqual([phases, allowed, undecided], [null, null, []], 'what it had alone is of no use any more');
  await openWindow();
  await field('tab:' + shed).click();
  await section.locator('p', { hasText: 'задаёт «Дача»' }).waitFor();
  assert.deepEqual(await section.locator('[data-key]').evaluateAll(fields => fields.map(({ dataset }) => dataset.key)), ['earthing', 'loop', 'loop_n']);
  assert.match(await field('earthing').locator('option').first().innerText(), /TN-S/);
  await closeWindow();
  for (const id of [shed, board]) await call('delete_from_boards', { ids: [id] });
});

test('an agent puts the protection of a board into its place', async () => {
  const { board } = await call('set_board', { name: 'Кухня', phases: '3', earthing: 'TN-C-S', inlet: 40, allowed: 15 });
  const { devices: [rcd, first, second] } = await call('set_board_devices', { board, devices: [{ key: 'rcd', kind: 'rcd', leakage: 30 }, { kind: 'breaker', from: 'rcd' }, { kind: 'breaker', from: 'rcd' }] });
  await call('set_board_lines', { board, lines: [{ device: first }, { device: second }] });
  const own = async () => (await report()).find(({ id }) => id === board);
  // The RCD of 30 mA stands before every line already, so it is the one at the inlet.
  assert.deepEqual([(await own()).protection, (await own()).undecided], [{ breaker: null, spd: null, rcd: [rcd], afdd: null }, ['spd', 'afdd']]);
  assert.equal((await own()).groups_from, rcd);
  await assert.rejects(call('set_board_protection', { board, rcd: '300' }), /has it already/);
  await assert.rejects(call('set_board_protection', { board }), /Give "breaker"/);
  await assert.rejects(call('set_board_protection', { board, spd: '4' }), /spd must be one of/);
  await call('get_overview');
  // A refusal in the middle of a call takes all of it back.
  await assert.rejects(call('set_board_protection', { board, breaker: 25, spd: '2', rcd: '100' }), /has it already/);
  await call('get_overview');
  assert.deepEqual((await own()).devices.map(({ id }) => id), [rcd, first, second]);
  const { devices } = await call('set_board_protection', { board, breaker: 25, spd: '1+2', afdd: 'lines' });
  const now = await own();
  assert.deepEqual(now.devices.map(({ id, kind, depth }) => [id, kind, depth]),
    [[devices.breaker[0], 'breaker', 0], [devices.spd[0], 'spd', 1], [rcd, 'rcd', 1], [first, 'breaker', 2], [devices.afdd[0], 'afdd', 3], [second, 'breaker', 2], [devices.afdd[1], 'afdd', 3]]);
  assert.deepEqual([now.lines.map(({ device }) => device), now.inlet, now.devices[0].current, now.undecided, now.groups_from], [devices.afdd, null, 25, [], rcd]);
  await undo();
  assert.deepEqual([(await own()).devices.length, (await own()).inlet], [3, 40], 'one step');
  await call('set_board_protection', { board, afdd: 'no' });
  assert.equal((await own()).protection.afdd, 'no');
  await call('set_board_protection', { board, afdd: null });
  assert.equal((await own()).protection.afdd, null);

  const { lines: [feeder] } = await call('set_board_lines', { board, lines: [{ name: 'Острів' }] }), { board: island } = await call('set_board', { name: 'Острів', fed_by: feeder });
  await assert.rejects(call('set_board_protection', { board: island, spd: '2' }), /fed by another one/);
  assert.equal((await report()).find(({ id }) => id === island).groups_from, null, 'an empty board has only its inlet');
  await call('get_overview');
  for (const id of [island, board]) await call('delete_from_boards', { ids: [id] });
});

test('the CSV file of a board', async () => {
  await call('set_cable_reserve', { percent: 10 });
  await openWindow();
  const [download] = await Promise.all([page.waitForEvent('download'), field('csv').click()]);
  assert.match(download.suggestedFilename(), /^Квартира .*\.csv$/);
  const text = await readFile(await download.path(), 'utf8');
  const rows = text.replace('\ufeff', '').split('\r\n').map(row => row.slice(1, -1).split('";"'));
  const [board] = await report();
  assert.equal(rows.length, 1 + board.devices.length + board.lines.length);
  const line = rows.find(row => row[0] === 'Линии' && row[1] === '1');
  const comma = value => value.toFixed(2).replace('.', ',');
  assert.deepEqual([line[2], line[4], line[6], line[7]], ['Розетки', 'Автомат «QF1» C16 · 1P', 'Кабель с сечением 3 x 2.5', comma(board.lines[0].length_with_lifting_m)]);
  near(Number(line[8].replace(',', '.')), board.lines[0].length_with_lifting_m * 1.1);
  await closeWindow();
});

test('menus of a cable and of a board symbol', async () => {
  await call('show_sheet', { sheet: 'cables' });
  assert.equal(await page.textContent('#wiring_free_count'), '1');
  const name = '<img src=x onerror=alert(1)>';
  const { points } = (await call('list_objects', { collection: 'cables_socket' })).objects.find(({ id }) => id === light);
  const middle = [(points[0].point.x + points[1].point.x) / 2, (points[0].point.y + points[1].point.y) / 2];
  await menuAt(...middle);
  const select = page.locator('#cm-tree--line select');
  await select.waitFor();
  assert.equal(await select.locator('optgroup').first().getAttribute('label'), 'Квартира', 'the board at the end of the cable comes first');
  await select.selectOption('board:' + main);
  await page.waitForFunction(() => document.getElementById('wiring_free').hidden);
  const line = (await report())[0].lines.find(({ cables }) => cables.some(({ id }) => id === light));
  assert.equal(line.number, 4);
  await call('get_overview');
  await call('set_board_lines', { board: main, lines: [{ id: line.id, name }] });
  await page.waitForTimeout(600); // the menu ignores the mouse for half a second after it was opened
  await page.evaluate(id => CABLES_SOCKET[id].showTooltip(), light);
  assert.match(await page.textContent('#item_name_tooltip'), /Квартира · Л4 <img src=x onerror=alert\(1\)>/);
  assert.equal(await page.locator('#item_name_tooltip img').count(), 0);
  await menuAt(...middle);
  await select.selectOption('');
  await page.waitForFunction(() => !document.getElementById('wiring_free').hidden);
  assert.deepEqual((await report())[0].lines.find(({ id }) => id === line.id).cables, []);

  await call('delete_from_boards', { ids: [garage] });
  await call('show_sheet', { sheet: 'sockets' });
  const corner = await page.evaluate(id => ITEMS[id].props.pc, garageSymbol);
  await menuAt(corner.x, corner.y + 11);
  await page.click('#cm-furniture--board');
  await field('create').click();
  await field('tab:' + main).waitFor();
  assert.equal(await field('item').inputValue(), garageSymbol);
  await closeWindow();
  assert.equal((await report())[1].item, garageSymbol);

  // Without the menu a new board takes the only free symbol by itself, and none when nothing is free.
  await call('delete_from_boards', { ids: [(await report())[1].id] });
  await openWindow();
  const tabs = count => page.waitForFunction(count => document.querySelectorAll('#boards_dialog [data-key^="tab:"]').length === count, count);
  await field('add').click();
  await tabs(2);
  assert.equal(await field('item').inputValue(), garageSymbol);
  await field('add').click();
  await tabs(3);
  assert.equal(await field('item').inputValue(), '');
  await closeWindow();
  await call('delete_from_boards', { ids: [(await report())[2].id] });
  await call('show_sheet', { sheet: 'cables' });
  await page.evaluate(id => ITEMS[id].contextmenu({ clientX: 300, clientY: 300 }), box);
  assert.equal(await page.evaluate(() => document.getElementById('cm-furniture--board').style.display), 'none');
  await page.evaluate(() => RESET());
});

test('boards survive a reload and a file, a cleared project has none', async () => {
  await call('show_sheet', { sheet: 'cables' });
  const { revision, ...before } = await call('get_boards');
  await saved(page);
  await page.reload();
  await connected(page);
  const { revision: reloaded, ...now } = await call('get_boards');
  assert.deepEqual(now, before);
  assert.equal(reloaded, revision);

  await call('export_plan', { name: 'boards.plan' });
  const file = join(editor.directory, 'plans', 'boards.plan');
  const document = JSON.parse(await readFile(file, 'utf8'));
  const plan = document.plan ?? document;
  assert.equal(Object.keys(plan.boards).length, 2);
  delete plan.boards;
  await writeFile(join(editor.directory, 'plans', 'before-boards.plan'), JSON.stringify(document));
  await call('import_plan', { name: 'before-boards.plan' });
  const old = await call('get_boards');
  assert.deepEqual([old.boards, old.cables_without_line.length], [[], 5]);
  await call('import_plan', { name: 'boards.plan' });
  assert.deepEqual((await call('get_boards')).boards, before.boards);

  await page.evaluate(() => { project.delete(); project.localSave(); });
  assert.deepEqual(await page.evaluate(() => [boards.all().length, wiringLayers.reserve]), [0, 0]);
});

test('a second supply is set by an agent and in the window', async () => {
  await call('get_overview');
  const { board: id } = await call('set_board', { name: 'Дача', places: 12 });
  const { devices: [, generator, guard, change, light] } = await call('set_board_devices', { board: id, devices: [
    { key: 'inlet', kind: 'breaker', poles: '2', current: 40, curve: 'C' }, { key: 'generator', kind: 'generator', current: 22 },
    { key: 'guard', from: 'generator', kind: 'breaker', poles: '2', current: 20, curve: 'C' },
    { key: 'change', from: 'inlet', reserve: 'guard', kind: 'changeover', poles: '2', current: 40, transfer: 'manual', width: 4 },
    { from: 'change', kind: 'breaker', poles: '1', current: 10, curve: 'B' },
  ] });
  await call('set_board_lines', { board: id, lines: [{ device: light, name: 'Свет' }] });
  const read = async () => (await report()).find(board => board.id === id);
  const { devices, lines, modules } = await read();
  assert.deepEqual([devices.find(device => device.id === change).reserve, lines[0].backup, modules.used], [guard, [generator], 9]);
  await assert.rejects(call('set_board_devices', { board: id, devices: [{ id: change, reserve: light }] }), /from itself or from what it feeds/);

  await page.evaluate(id => boardsUi.open(id), id);
  await field('device:' + change).click();
  assert.equal(await field('reserve').inputValue(), guard);
  assert.match(await page.locator('.boards_ratings', { hasText: 'I-0-II' }).textContent(), /II от QF\d$/);
  const values = key => field(key).locator('option').evaluateAll(options => options.map(({ value }) => value));
  const [inlet] = devices.map(device => device.id);
  assert.deepEqual([(await values('reserve')).sort(), (await values('from')).sort()], [['', generator, guard].sort(), ['', inlet, generator].sort()], 'never the same device twice');
  assert(!(await values('kind')).includes('generator') && !(await values('add:' + inlet)).includes('generator') && (await values('add:')).includes('generator'));
  await field('reserve').selectOption(generator);
  await page.waitForFunction(([id, generator]) => boards.get(id).devices.some(({ reserve }) => reserve === generator), [id, generator]);
  await page.locator('.boards_unknown', { hasText: 'своё заземление' }).waitFor();
  await field('device:' + change).click();
  await field('device:' + generator).click();
  await field('current').waitFor();
  assert.deepEqual([await field('from').count(), await field('width').count()], [0, 0], 'a generator has neither a feeder nor modules');
  assert.equal(await page.locator('.boards_width', { hasText: 'вне щита' }).count(), 1);
  await page.evaluate(() => document.getElementById('boards_dialog').close());
  await call('get_overview');
  await call('delete_from_boards', { ids: [id] });
});

test('on a phone the window fits the screen', async () => {
  await call('get_overview');
  await call('import_plan', { name: 'boards.plan' });
  await call('show_sheet', { sheet: 'cables' });
  const desktop = page.viewportSize();
  await page.setViewportSize({ width: 360, height: 740 });
  await page.click('#open_boards', { timeout: 3000 });
  await field('device:' + (await report())[0].devices[3].id).click();
  await field('width').waitFor();
  const [scroll, client] = await page.evaluate(() => [boards_content.scrollWidth, boards_content.clientWidth]);
  assert(scroll <= client, `${scroll} px of contents in ${client} px`);
  await page.click('#boards_close');
  await page.setViewportSize(desktop);
});

test('the way and the spare of a board and of a line are the same in every list, in the calculation and in the window', async () => {
  await call('get_overview');
  await call('import_plan', { name: 'boards.plan' });
  const [bMain, bGarage] = await report();
  assert.deepEqual([bMain, bGarage].map(({ direction, tail, tail_m, suggested_tail_m }) => [direction, tail, tail_m, suggested_tail_m]), [[null, null, 0.8, 0.8], [null, null, 1.2, 1.2]]);

  // Assign "light" cable (symbol -> socketB) to a second line of main so we can override its direction to floor.
  const lineA = bMain.lines[0], lineFeeder = bMain.lines[1];
  const { lines: [lineBId] } = await call('set_board_lines', { board: bMain.id, lines: [{ name: 'Кухня', direction: 'floor', cables: [light] }] });
  // main: 36 modules, ceiling default, 1.2 m tail; garage: 12 modules, floor default, 0.8 m tail.
  await call('set_board', { id: bMain.id, places: 36, direction: 'ceiling', tail: 1.2 });
  await call('set_board', { id: bGarage.id, places: 12, direction: 'floor', tail: 0.8 });

  const after = await report();
  const mainNow = after.find(({ id }) => id === bMain.id), garageNow = after.find(({ id }) => id === bGarage.id);
  assert.deepEqual([mainNow.direction, mainNow.tail_m, mainNow.suggested_tail_m], ['ceiling', 1.2, 1.2]);
  assert.deepEqual([garageNow.direction, garageNow.tail_m, garageNow.suggested_tail_m], ['floor', 0.8, 0.8]);

  const byId = id => mainNow.lines.find(line => line.id === id);
  // feed (wire_3_25): main ceiling (1.5 + 2.4) + main tail 1.2 + socketA 0.15 = +5.25 m
  near(byId(lineA.id).length_with_lifting_m, await onPlan(feed) + 1.2 + 0.15 + 1.5 + 2.4);
  // light (wire_3_15): line override floor (1.2 + 0.3) + main tail 1.2 + socketB 0.15 = +2.85 m
  near(byId(lineBId).length_with_lifting_m, await onPlan(light) + 1.2 + 0.15 + 1.2 + 0.3);
  // toGarage (wire_5_60): inherits main ceiling (1.5 + 1.5) + main tail 1.2 + garage tail 0.8 = +5.00 m
  near(byId(lineFeeder.id).length_with_lifting_m, await onPlan(toGarage) + 1.2 + 0.8 + 1.5 + 1.5);

  // get_quantities and get_line_calculations see the exact same updated lengths.
  const qty = (await call('get_quantities')).lines.find(({ collection, type }) => collection === 'cables_socket' && type === 'wire_5_60');
  near(qty.length_with_lifting_m, await onPlan(toGarage) + 1.2 + 0.8 + 1.5 + 1.5);
  const calc = (await call('get_line_calculations')).boards.find(({ id }) => id === bMain.id).lines.find(({ id }) => id === lineBId);
  near(calc.to_farthest_point_m, byId(lineBId).length_with_lifting_m);

  // UI controls: suggestion button adapts to places and saves on click, line direction dropdown works and survives reload.
  await openWindow();
  assert.equal(await field('direction').inputValue(), 'ceiling');
  assert.equal(await field('tail').inputValue(), '1.2');
  assert.equal(await field('direction:' + lineBId).inputValue(), 'floor');
  await field('places').fill('48');
  await field('places').dispatchEvent('change');
  await page.waitForFunction(() => document.querySelector('#boards_dialog [data-key="tail_suggest"]')?.textContent.includes('1,5'));
  await field('tail_suggest').click();
  await page.waitForFunction(() => document.querySelector('#boards_dialog [data-key="tail"]')?.placeholder === '1,5 по размеру');
  await closeWindow();

  await saved(page);
  await page.reload();
  await connected(page);
  const reloaded = (await report()).find(({ id }) => id === bMain.id);
  assert.deepEqual([reloaded.direction, reloaded.tail_m, reloaded.suggested_tail_m], ['ceiling', 1.5, 1.5]);
  assert.equal(reloaded.lines.find(({ id }) => id === lineBId).direction, 'floor');
  near(reloaded.lines.find(({ id }) => id === lineA.id).length_with_lifting_m, await onPlan(feed) + 1.5 + 0.15 + 1.5 + 2.4);
});
