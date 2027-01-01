// Cables and junction boxes drawn with the mouse, in the order an electrician does it: the feed first, then the box over its
// end, then branches one by one. The core joins a cable only to a box that was there before it.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, startEditor } from './harness.mjs';

const editor = await startEditor(), { call } = editor;
after(editor.close);
const page = await editor.openPage();
page.setDefaultTimeout(3000);
await editor.addRoom(200, 200, 900, 700);

const place = async (name, x, y) => (await call('add_items', { items: [{ name, ...at(x, y) }] })).ids[0];
const feed = async (...path) => (await call('connect', { type: 'wire_3_25', path })).created.cables_socket[0];
const screen = point => page.evaluate(point => {
  const { x, y } = Object.assign(svg.node.createSVGPoint(), point).matrixTransform(svg.node.getScreenCTM());
  return [x, y];
}, point);
const idle = () => page.waitForTimeout(650); // the menu ignores the mouse for half a second after it was opened
// Draws one straight cable and returns its ID.
const draw = async (from, to) => {
  const known = await page.evaluate(() => Object.keys(CABLES_SOCKET));
  await page.evaluate(() => document.getElementById('plannertool_wire_3_25').click());
  await page.mouse.move(...await screen(from), { steps: 4 });
  await page.mouse.down();
  await page.mouse.move(...await screen(to), { steps: 8 });
  await page.mouse.up();
  await page.keyboard.press('Escape');
  const id = await (await page.waitForFunction(known => Object.keys(CABLES_SOCKET).find(id => !known.includes(id)), known)).jsonValue();
  await idle();
  await call('get_overview');
  return id;
};
const select = page.locator('#cm-tree--line select');
const openMenu = async id => {
  // The drawn line starts at the edge of the box, not at its centre.
  const [x, y] = await screen(await page.evaluate(id => {
    const { p1, p2 } = CABLES_SOCKET[id].lines[0].line;
    return { x: (p1.x + p2.x) / 2, y: (p1.y + p2.y) / 2 };
  }, id));
  await page.mouse.move(x - 30, y - 30);
  await page.mouse.move(x, y, { steps: 3 });
  await page.mouse.click(x, y, { button: 'right' });
  await select.waitFor();
};
const closeMenu = async () => {
  await page.evaluate(() => RESET());
  await idle();
};
const chosen = async id => {
  await openMenu(id);
  const text = await select.evaluate(node => node.selectedOptions[0].textContent);
  await closeMenu();
  return text;
};
const choose = async (id, option) => {
  await openMenu(id);
  await select.selectOption(option);
  await idle();
  await call('get_overview');
};
const hint = async id => {
  await page.evaluate(id => CABLES_SOCKET[id].showTooltip(), id);
  return page.locator('#item_name_tooltip em').last().textContent();
};
const cablesOf = async number => (await call('get_boards')).boards[0].lines.find(line => line.number === number).cables.map(({ id }) => id).sort();

const symbol = await place('electric_shield_internal', 215, 300);
const { board } = await call('set_board', { name: 'ЩО-1', item: symbol, places: 12 });
let main, box, first, second, third, sockets, light;

test('a box put over the end of a ready cable takes its line and its metres', async () => {
  main = await feed({ id: symbol }, at(500, 300), at(498, 447));
  await call('set_board_lines', { board, lines: [{ name: 'Розетки', cables: [main] }, { name: 'Світло' }] });
  [sockets, light] = (await call('get_boards')).boards[0].lines.map(({ id }) => id);
  const state = () => page.evaluate(([id, symbol]) => {
    const { length, length_cables, length_lifting } = CABLES_SOCKET[id];
    return { length, all: length_cables + length_lifting, height: ITEMS[symbol].props.over_floor.value / 100, room: params.total_height / 100 };
  }, [main, symbol]);
  const near = (actual, expected) => assert(Math.abs(actual - expected) < 0.015, `${actual} m instead of ${expected} m`);
  const shown = async () => (await page.textContent('#wiring_full_length')).replace(',', '.');
  await call('show_sheet', { sheet: 'cables' });
  await page.waitForTimeout(100); // the summary is written in the next frame
  const before = await state();
  near(before.all, before.length + 0.8 + before.height); // to nowhere: along the floor, with the spare in a board of 12 places
  near(await shown(), before.all);
  box = await place('electric_box', 503, 452);
  await page.waitForTimeout(100);
  const joined = await state();
  near(joined.all, joined.length + 0.8 + 0.15 + joined.room - joined.height); // to a box under the ceiling
  near(await shown(), joined.all);
  assert.equal(await page.evaluate(id => CABLES_SOCKET[id].vertexes.at(-1).type, main), 'node', 'the drawing itself stays as it was');
});

test('every cable from the box is marked, not only the first one', async () => {
  first = await draw(at(508, 457), at(650, 450));
  second = await draw(at(508, 457), at(500, 600));
  for (const id of [first, second]) {
    assert.equal(await hint(id), 'ЩО-1 · Л1 Розетки (через коробку)');
    assert.equal(await chosen(id), 'ЩО-1 · Л1 Розетки (через коробку)');
  }
  assert.equal(await hint(main), 'ЩО-1 · Л1 Розетки');
  assert.equal(await chosen(main), 'Л1 Розетки');
  assert.deepEqual(await cablesOf(1), [main, first, second].sort());
  assert.equal(await page.isVisible('#wiring_free'), false);

  // The same line chosen by hand is still the line of the box, and is not written down twice.
  await choose(first, sockets);
  assert.equal(await chosen(first), 'ЩО-1 · Л1 Розетки (через коробку)');
  assert.deepEqual(await page.evaluate(() => boards.all()[0].lines[0].cables), [main]);
});

test('with two lines in a box the menu offers both', async () => {
  await choose(first, light);
  assert.equal(await chosen(first), 'Л2 Світло');
  third = await draw(at(508, 457), at(400, 560));
  assert.equal(await hint(third), 'В коробке сходятся разные линии');
  assert.equal(await page.isVisible('#wiring_free'), true);
  assert.equal(await page.textContent('#wiring_free_count'), '2', 'this one and the one drawn before it');
  await openMenu(third);
  const group = select.locator('optgroup').first();
  assert.equal(await group.getAttribute('label'), 'Через коробку');
  assert.deepEqual(await group.locator('option').allTextContents(), ['ЩО-1 · Л1 Розетки (через коробку)', 'ЩО-1 · Л2 Світло (через коробку)']);
  await closeMenu();
  await choose(third, light);
  assert.equal(await chosen(third), 'ЩО-1 · Л2 Світло (через коробку)');
  assert.equal(await hint(third), 'ЩО-1 · Л2 Світло (через коробку)');
  assert.deepEqual(await cablesOf(2), [first, third].sort());

  // Back to one line: the choice «through the box» takes the note away.
  for (const id of [first, third]) await choose(id, '');
  assert.deepEqual(await cablesOf(1), [main, first, second, third].sort());
  assert.deepEqual(await page.evaluate(() => boards.all()[0].lines.map(({ cables }) => cables.length)), [1, 0]);
});

test('connectors are counted for the free end too, a box moved away takes nothing', async () => {
  // Four cables of three cores meet in the box.
  const { connectors } = await call('get_board_parts', { board });
  assert.deepEqual(connectors.map(({ wago, count }) => [wago, count]), [['221-415', 3]]);
  await call('update_objects', { collection: 'items', changes: [{ id: box, set: { pc: at(800, 600) } }] });
  assert.deepEqual(await cablesOf(1), [main]);
  await call('history', { direction: 'undo' });
  assert.deepEqual(await cablesOf(1), [main, first, second, third].sort());
});

test('a divided or joined cable keeps its line', async () => {
  const long = await feed(at(250, 640), at(400, 640), at(600, 640), at(750, 640));
  await call('set_board_lines', { board, lines: [{ id: light, cables: [long] }] });
  await call('show_sheet', { sheet: 'cables' });
  const erase = async point => {
    await page.click('#eraser');
    const [x, y] = await screen(point);
    await page.mouse.move(x - 5, y - 20);
    await page.mouse.move(x, y, { steps: 3 });
    await page.mouse.down();
    await page.mouse.up();
    await page.evaluate(() => tool_deactivate());
    await idle();
    await call('get_overview');
  };
  await erase(at(500, 640));
  const parts = await cablesOf(2);
  assert.equal(parts.length, 2);
  assert.equal(parts.includes(long), false, 'the core made two new cables');

  // Drawn from the end of one part to the end of the other, they are one cable again.
  const join = async (from, to) => {
    await page.evaluate(() => document.getElementById('plannertool_wire_3_25').click());
    await page.mouse.move(...await screen(from), { steps: 4 });
    await page.mouse.down();
    await page.mouse.move(...await screen(to), { steps: 8 });
    await page.mouse.up();
    await page.keyboard.press('Escape');
    await idle();
    await call('get_overview');
  };
  await join(at(400, 640), at(600, 640));
  assert.equal((await cablesOf(2)).length, 1);

  // A cable without a line that takes in one with a line gets it, whichever of the two IDs stays.
  await feed(at(800, 500), at(800, 640));
  await feed(at(200, 500), at(210, 640));
  await call('show_sheet', { sheet: 'cables' });
  await join(at(800, 640), at(750, 640));
  await join(at(250, 640), at(210, 640));
  const [whole, ...others] = await cablesOf(2);
  assert.deepEqual(others, []);
  assert.equal(await page.evaluate(id => CABLES_SOCKET[id].vertexes.length, whole), 8);
});

test('a bend dropped on a board or on a box takes no end away from it', async () => {
  // On the right wall: a board, a box and two sockets. The core keeps such a bend in the cable as one more point of the symbol.
  const item = await place('electric_shield_internal', 885, 260), joint = await place('electric_box_wall', 600, 215);
  const near = await place('socket', 885, 400), far = await place('socket', 885, 560), other = await place('socket', 700, 685);
  const chain = await feed({ id: item }, at(900, 300), at(900, 340), { id: near }, at(900, 480), { id: far });
  const branches = [await feed({ id: item }, at(750, 260), { id: joint }), await feed({ id: joint }, at(640, 300), { id: other }), await feed({ id: joint }, at(560, 300))];
  const { board: second } = await call('set_board', { name: 'ЩО-2', item });
  const { devices } = await call('set_board_devices', { board: second, devices: [{ kind: 'breaker', poles: '1', current: 16, curve: 'C' }] });
  const { lines } = await call('set_board_lines', { board: second, lines: [{ name: 'Шлейф', device: devices[0], cables: [chain] }, { name: 'Коробка', device: devices[0], cables: branches }] });
  const state = async () => ({
    connectors: (await call('get_board_parts', { board: second })).connectors.map(({ wago, count, lines, earth_in_sockets }) => [wago, count, lines, earth_in_sockets]),
    ...await page.evaluate(([chain, lines]) => {
      const reach = circuitCalc.reaches(boards.survey()), { length_lifting } = CABLES_SOCKET[chain];
      return { inWall: wiringLayers.staysInWall(CABLES_SOCKET[chain]), lifting: length_lifting.toFixed(2), isClear: lines.map(id => !reach.get(id).whole) };
    }, [chain, lines]),
  });
  const before = await state();
  assert.deepEqual([before.connectors, before.inWall, before.isClear], [[['221-413', 4, { 2: 3 }, { 1: 1 }]], true, [true, true]]);

  await call('show_sheet', { sheet: 'cables' });
  // Moves the bend of a cable that is nearest to the symbol onto it.
  const drop = async (cable, symbol) => {
    const [from, to] = await page.evaluate(([cable, symbol]) => {
      const { pc } = ITEMS[symbol].props, bends = CABLES_SOCKET[cable].vertexes.filter(({ type }) => type === 'node').map(({ point }) => point);
      return [bends.sort((a, b) => LIB.distance(a, pc) - LIB.distance(b, pc))[0], pc].map(({ x, y }) => ({ x, y }));
    }, [cable, symbol]);
    const [x, y] = await screen(from);
    await page.mouse.move(x - 30, y + 30);
    await page.mouse.move(x, y, { steps: 5 });
    await page.mouse.down();
    await page.mouse.move(...await screen(to), { steps: 10 });
    await page.mouse.up();
    await idle();
    await call('get_overview');
    assert.equal(await page.evaluate(([cable, symbol]) => CABLES_SOCKET[cable].vertexes.filter(({ id }) => id === symbol).length, [cable, symbol]), 2);
  };
  await drop(chain, item);
  await drop(branches[0], item);
  await drop(branches[1], joint);
  assert.deepEqual(await state(), before);
});
