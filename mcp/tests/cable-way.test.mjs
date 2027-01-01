// A board and a line with a way of their own, along the ceiling or the floor, and the spare in the board. What draw_wiring promises is what the editor counts
// afterwards. The rules alone are tested without a browser in tests/cable-geometry.test.mjs.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, connected, saved, startEditor } from './harness.mjs';

const editor = await startEditor(), { call, refused } = editor;
after(editor.close);
let page, shield, second, sockets, low, lamp;
const place = async (name, x, y, more) => (await call('add_items', { items: [{ name, ...at(x, y), ...more }] })).ids[0];
const undo = async (times = 1) => { for (let i = 0; i < times; i++) await call('history', { direction: 'undo' }); };
const near = (actual, expected) => assert(Math.abs(actual - expected) < 0.015, `${actual} m instead of ${expected} m`);
const boardOf = async id => (await call('get_boards')).boards.find(board => board.id === id);
const star = more => ({ key: 'a', type: 'wire_3_25', scheme: 'star', ...more });
const planWay = () => page.evaluate(id => ITEMS[id].props.electric_direction?.value, shield);
const wires = () => page.evaluate(() => {
  boards.survey(); // it brings the metres up to date
  return Object.values(CABLES_SOCKET).map(cable => ({ id: cable.id, ...cableGeometry.directionOf(cable), metres: LIB.round(cable.length_cables + cable.length_lifting, 2), board: undefined, line: undefined }));
});

before(async () => {
  page = await editor.openPage();
  page.setDefaultTimeout(5000);
  await editor.addRoom(100, 100, 900, 600);
  [shield, second] = [await place('electric_shield_internal', 105, 300), await place('electric_shield', 105, 500)];
  sockets = [];
  for (const [x, y] of [[400, 105], [700, 105], [895, 300], [600, 595], [800, 595]]) sockets.push(await place('socket', x, y));
  low = await place('electric_box_wall', 300, 595, { props: { over_floor: { value: 40 } } });
  lamp = await place('chandelier', 500, 350);
});

const isClean = async () => assert.deepEqual([await wires(), (await call('get_boards')).boards, (await call('list_objects', { collection: 'items' })).total], [[], [], 9]);

// Draws, compares the answer with the plan and takes it back. Returns where the routes lie.
async function drawn(args) {
  const { routes, cables } = await call('draw_wiring', args), all = await wires();
  for (const { id, keys, length_with_lifting_m: length } of cables) {
    const real = all.find(wire => wire.id === id);
    near(length, real.metres);
    for (const { key, way } of routes) if (keys.includes(key) && way !== 'both') assert.equal(real.direction, way, `the cable of "${key}"`);
  }
  await undo();
  return routes.map(({ way }) => way).join(', ');
}

test('a route lies where the editor will count its cable, whoever decides about it', async () => {
  const [s1, s2, s3, s4, s5] = sockets;
  const { board } = await call('set_board', { name: 'ЩО-1', item: shield, direction: 'ceiling' }), mine = { board: { id: board } };
  assert.equal(await planWay(), '1', 'the plan says: along the floor');
  assert.equal(await drawn({ ...mine, routes: [star({ to: [s1] })] }), 'ceiling');
  assert.equal(await drawn({ routes: [star({ from: shield, to: [s1] })] }), 'ceiling', 'the call does not name the board');
  assert.equal(await drawn({ ...mine, routes: [star({ from: low, to: [s4] })] }), 'floor', 'a box without a feed is not of this board');
  assert.equal(await drawn({ ...mine, routes: [star({ to: [low, s4], scheme: 'chain' })] }), 'ceiling', 'without a line too, the cable behind the box goes on as the board says');
  const [behind] = (await call('connect', { type: 'wire_3_25', path: [{ id: low }, { id: s4 }] })).created.cables_socket;
  await refused(() => call('draw_wiring', { ...mine, routes: [star({ to: [low] })] }), new RegExp(`"${behind}", which is on the plan already, would get another length: .* along the ceiling now, because this call changes the "direction" that it follows`));
  await undo();
  // The box gets a feed along the floor from a board that lies along the ceiling.
  const { lines: [kitchen] } = await call('draw_wiring', { ...mine, routes: [star({ to: [low] })], lines: [{ name: 'Кухня', direction: 'floor', cables: ['a'] }] });
  assert.equal(await drawn({ ...mine, routes: [star({ from: low, to: [s4] })] }), 'floor', 'behind the box');
  assert.equal(await drawn({ routes: [star({ from: low, to: [s5] })] }), 'floor');
  assert.equal(await drawn({ ...mine, lines: [{ id: kitchen, direction: 'ceiling' }], may_extend: [(await wires())[0].id], routes: [star({ from: low, to: [s4] })] }), 'ceiling', 'the line changes with this call');
  const { lines: [boiler] } = await call('set_board_lines', { board, lines: [{ name: 'Бойлер', direction: 'floor' }] });
  assert.equal(await drawn({ ...mine, routes: [star({ to: [s3] })], lines: [{ id: boiler, cables: ['a'] }] }), 'floor', 'a line that is there says it');
  assert.equal(await drawn({ ...mine, routes: [star({ to: [s3] }), star({ key: 'b', from: s3, to: [s2] })], lines: [{ id: boiler, cables: ['a', 'b'] }] }), 'floor, floor');
  assert.equal(await drawn({ ...mine, boxes: [{ key: 'box', ...at(895, 400), height: 50 }], routes: [star({ to: ['box'] }), star({ key: 'b', from: 'box', to: [s3] })], lines: [{ id: boiler, cables: ['a'] }] }), 'floor, floor', 'behind a box of this call');
  // Another board, and a cable between both.
  const { board: other } = await call('set_board', { name: 'ЩО-2', item: second, direction: 'floor' });
  assert.equal(await drawn({ ...mine, routes: [star({ from: second, to: [s5] })] }), 'floor', 'from another board than the one in the call');
  assert.equal(await drawn({ ...mine, routes: [star({ type: 'wire_3_60', to: [second] })] }), 'floor', 'two boards that say different things: as the plan');
  assert.equal(await drawn({ ...mine, routes: [star({ type: 'wire_3_60', to: [second] })], lines: [{ name: 'ЩО-2', cables: ['a'] }] }), 'ceiling', 'as the board of its line');
  assert((await boardOf(other)).direction);
  await undo(4);
  await isClean();
});

test('"way" does not overrule a board or a line in silence, and two ways in one cable are refused', async () => {
  const [s1, s2, s3] = sockets, { board } = await call('set_board', { name: 'ЩО-1', item: shield, direction: 'ceiling' }), mine = { board: { id: board } };
  const { lines: [boiler] } = await call('set_board_lines', { board, lines: [{ name: 'Бойлер', direction: 'floor' }] });
  await refused(() => call('draw_wiring', { ...mine, way: 'floor', routes: [star({ to: [s3] })] }), /Route "a": "way" is only for routes that follow the plan\. This one follows the board "ЩО-1", which has "direction": "ceiling"/);
  await refused(() => call('draw_wiring', { ...mine, way: 'ceiling', routes: [star({ to: [s3] })], lines: [{ id: boiler, cables: ['a'] }] }), /This one follows line 1 of the board "ЩО-1", which has "direction": "floor"/);
  assert.equal(await drawn({ ...mine, way: 'floor', routes: [star({ to: [s3] })], lines: [{ id: boiler, direction: 'ceiling', cables: ['a'] }] }), 'ceiling', 'the call itself says both');
  await call('draw_wiring', { ...mine, way: 'ceiling', routes: [star({ to: [s3] })] });
  assert.equal(await planWay(), '1', 'where "way" decides about no route, it does not touch the plan');
  await undo();
  assert.equal(await drawn({ ...mine, way: 'ceiling', routes: [star({ to: [lamp] })], lines: [{ id: boiler, cables: ['a'] }] }), 'ceiling', 'a lamp takes its cable there in any case');
  assert.equal(await drawn({ ...mine, way: 'floor', routes: [star({ to: [lamp, s3] })], lines: [{ id: boiler, cables: ['a'] }] }), 'both', 'and that is no reason to refuse what the line says too');

  // A route without a line that meets the cable of a line is one with it.
  const meeting = { ...mine, routes: [star({ to: [s1] }), star({ key: 'b', from: s1, to: [s2] })], lines: [{ name: 'Розетки', cables: ['a'] }] };
  await refused(() => call('draw_wiring', meeting), /Route "b" was found along the floor, as the plan says, but it meets another cable, and both are one that runs along the ceiling, as the board "ЩО-1" says\. Name them in one entry of "lines"/);
  assert.equal(await drawn({ ...meeting, lines: [{ name: 'Розетки', cables: ['a', 'b'] }] }), 'ceiling, ceiling');
  await undo(2);
  await isClean();
});

test('cables on the plan keep their place, and only the spare of a new board comes to them', async () => {
  const [s1, s2, s3] = sockets, [old] = (await call('connect', { type: 'wire_3_25', path: [{ id: shield }, { id: s1 }] })).created.cables_socket, [{ metres: was }] = await wires();
  const args = { board: { name: 'ЩО-1', item: shield }, routes: [star({ to: [s3] })], lines: [{ name: 'Бойлер', cables: ['a'] }] };
  const { cables, metres_by_type: metres, notices, board } = await call('draw_wiring', args);
  assert.deepEqual([cables.length, metres.wire_3_25], [1, cables[0].length_with_lifting_m], 'the answer counts what has been drawn');
  const { metres: longer } = (await wires()).find(({ id }) => id === old);
  near(longer, was - 0.15 + 1.2);
  assert.deepEqual(notices, [`The spare in the board is another one now, so 1 of the cables that are on the plan already get another length, together 1.05 m more: "${old}" ${longer} m instead of ${was} m.`]);
  assert.equal((await boardOf(board)).tail_m, 1.2);
  await undo();
  const { cables: others, notices: alike } = await call('draw_wiring', { ...args, may_extend: [old] });
  assert.deepEqual([others.length, alike], [1, notices], 'also of a cable that may change');
  await undo();
  const { cables: [grown], notices: none = [] } = await call('draw_wiring', { board: args.board, may_extend: [old], routes: [star({ from: s1, to: [s2] })] });
  assert.deepEqual([grown.id, none], [old, []], 'the length of a cable that goes on is in "cables", and not only the spare has changed it');
  await undo();
  await refused(() => call('draw_wiring', { ...args, board: { ...args.board, direction: 'ceiling' } }), new RegExp(`"${old}", which is on the plan already, would get another length: .* because this call changes the "direction" that it follows`));
  const moved = await call('draw_wiring', { ...args, board: { ...args.board, direction: 'ceiling' }, may_extend: [old] });
  assert.deepEqual([moved.routes.map(({ way }) => way), moved.cables.some(({ id }) => id === old), moved.notices], [['ceiling'], true, undefined], 'the cable that has moved is in the answer');
  await undo(2);

  // Six cables are too many to name, so the answer counts them all.
  const { board: full } = await call('draw_wiring', { board: args.board, routes: [star({ to: [...sockets, low] })] });
  const { notices: [shorter] } = await call('draw_wiring', { board: { id: full, places: 12 }, routes: [star({ type: 'wire_3_15', to: [lamp] })] });
  assert.match(shorter, /so 6 of the cables that are on the plan already get another length, together 2\.4 m less: ("\S+" [\d.]+ m instead of [\d.]+ m, ){4}"\S+" [\d.]+ m instead of [\d.]+ m and so on\.$/);
  await undo(2);

  // Halfway up the wall both ways are nearly as long. It is another way all the same, and no matter of the spare.
  const middle = await place('socket', 895, 450, { props: { over_floor: { value: 149.5 } } }), { board: mine } = await call('set_board', { name: 'ЩО-1', item: shield, direction: 'floor' });
  const [half] = (await call('connect', { type: 'wire_3_25', path: [{ id: shield }, { id: middle }] })).created.cables_socket, [{ metres: alongFloor }] = await wires();
  await refused(() => call('draw_wiring', { board: { id: mine, direction: 'ceiling' }, routes: [star({ to: [s3] })] }), new RegExp(`"${half}".* ${alongFloor + 0.01} m instead of ${alongFloor} m, along the ceiling now`));
  await undo(3);
  await isClean();
});

test('a cable of the plan that grows stays in the line that the call names it for', async () => {
  const [s1, s2] = sockets, { board } = await call('set_board', { name: 'ЩО-1', item: shield }), [old] = (await call('connect', { type: 'wire_3_25', path: [{ id: shield }, { id: s1 }] })).created.cables_socket;
  const { lines: [line] } = await call('set_board_lines', { board, lines: [{ name: 'Розетки', direction: 'ceiling', cables: [old] }] });
  const more = { board: { id: board }, may_extend: [old], cables: [{ key: 'x', type: 'wire_3_25', path: [{ id: s2 }, at(680, 200), at(450, 200), { id: s1 }] }] };
  for (const cables of [[old], [old, 'x'], ['x'], undefined]) {
    const { cables: [told, ...others] } = await call('draw_wiring', { ...more, lines: [{ id: line, cables }] }), [cable, ...rest] = await wires();
    assert.deepEqual([cable.direction, cable.source, rest, others], ['ceiling', 'line', [], []], JSON.stringify(cables));
    assert.notEqual(cable.id, old, 'the core gives it another ID');
    assert.equal(told.id, cable.id);
    assert.deepEqual((await boardOf(board)).lines[0].cables.map(({ id }) => id), [cable.id]);
    await undo();
  }
  await refused(() => call('draw_wiring', { ...more, lines: [{ id: line, cables: [old] }, { name: 'Кухня', cables: ['x'] }] }), /lines\[0\] and lines\[1\] would share a cable/);
  await refused(() => call('draw_wiring', { ...more, lines: [{ id: line, cables: [old] }, { name: 'Кухня', cables: [old] }] }), new RegExp(`"${old}" is in two entries of "lines"`));
  assert.deepEqual((await boardOf(board)).lines.map(({ cables }) => cables.map(({ id }) => id)), [[old]]);
  await undo(3);
  await isClean();
});

test('the board tells where its cables lie in fact, and half a centimetre is rounded as before', async () => {
  const [s1, s2] = sockets, beside = [await place('socket', 300, 105, { props: { over_floor: { value: 30 } } }), await place('socket', 400.5, 105, { props: { over_floor: { value: 30 } } })];
  const { board } = await call('set_board', { name: 'ЩО-1', item: shield });
  const [inWall] = (await call('connect', { type: 'wire_3_25', path: [{ id: beside[0] }, at(350, 100), { id: beside[1] }] })).created.cables_socket;
  assert.deepEqual(await page.evaluate(id => [CABLES_SOCKET[id].length_cables, CABLES_SOCKET[id].length_lifting], inWall), [1.3, 0], '1.005 m and twice 0.15 m');
  await call('draw_wiring', { board: { id: board }, routes: [star({ type: 'wire_3_15', to: [lamp] }), star({ key: 'b', to: [s1] }), star({ key: 'c', to: [s2] })], lines: [
    { name: 'Світло', direction: 'floor', cables: ['a'] }, { name: 'Розетки', direction: 'ceiling', cables: ['b'] }, { name: 'Поруч', direction: 'floor', cables: [inWall] }, { name: 'Запас', direction: 'floor' }, { name: 'Бойлер', cables: ['c'] }, { name: 'Резерв' }] });
  const said = await page.evaluate(() => boards.csvRows(boards.all()[0]).filter(([part]) => part === 'Линии').map(row => row[3]));
  assert.deepEqual(said, ['По потолку', 'По потолку', 'В стене', 'По полу', 'По полу', ''], 'a lamp, a socket, two neighbours, a line without cables, one as the plan says, and one of which nothing is known');
  await undo(5);
  await isClean();
});

test('a new board has its spare by size, and a board of an older plan asks for it', async () => {
  const [s1, s2] = sockets, field = key => page.locator(`#boards_dialog [data-key="${key}"]`), shown = text => page.waitForFunction(text => document.querySelector('#boards_dialog [data-key="tail"]')?.placeholder === text, text);
  const type = async (key, value) => { await field(key).fill(value); await field(key).dispatchEvent('change'); };
  const openWindow = async () => { await call('show_sheet', { sheet: 'cables' }); await page.click('#open_boards'); };
  const only = async () => (await call('get_boards')).boards[0], of = ({ tail, tail_m, suggested_tail_m }) => [tail, tail_m, suggested_tail_m];
  await openWindow();
  await field('symbol:' + shield).click();
  await field('create').click();
  await shown('1,2 по размеру');
  assert.equal(await field('tail_suggest').count(), 0, 'nothing to press');
  await type('places', '12');
  await shown('0,8 по размеру');
  assert.deepEqual(of(await only()), [null, 0.8, 0.8]);
  await type('tail', '2');
  await field('tail_suggest').waitFor();
  assert.match(await field('tail_suggest').innerText(), /^По размеру \(0,8 м\)$/);
  assert.deepEqual(of(await only()), [2, 2, 0.8]);
  await field('tail_suggest').click();
  await shown('0,8 по размеру');
  await type('tail', '2');
  await field('tail_suggest').waitFor();
  await type('tail', '');
  await shown('0,8 по размеру');

  // Two cables to the board, then the plan as it was saved before the spare existed.
  await page.keyboard.press('Escape');
  const { id: board } = await only();
  await call('draw_wiring', { board: { id: board }, routes: [star({ to: [s1, s2] })], lines: [{ name: 'Розетки', cables: ['a'] }] });
  const now = (await only()).lines[0].length_with_lifting_m, remarks = async () => (await call('check_boards')).findings.filter(({ rule }) => rule === 'board_tail');
  assert.deepEqual(await remarks(), []);
  await page.evaluate(() => { delete boards.all()[0].tail; project.localSave(); });
  await saved(page);
  await page.reload();
  await connected(page);
  assert.deepEqual(of(await only()), [null, 0.15, 0.8]);
  near((await only()).lines[0].length_with_lifting_m, now - 2 * (0.8 - 0.15));
  const [remark, ...others] = await remarks();
  assert.deepEqual([remark.level, remark.clause, others.length], ['advice', 'ПУЕ:2026 п. 2.1.54', 0]);
  assert.match(remark.text, /на каждый кабель считается 0,15 м, как у розетки\. По размеру щита это 0,8 м: нажмите «По размеру»/);
  await openWindow();
  await shown('не указан: 0,15');
  assert.match(await page.innerText('.boards_checks'), /Запас кабеля в щите не указан/);
  await field('tail_suggest').click();
  await shown('0,8 по размеру');
  near((await only()).lines[0].length_with_lifting_m, now);
  assert.deepEqual(await remarks(), []);
  await page.keyboard.press('Escape');
});
