// draw_wiring: boxes, cables, light groups and the lines of a board in one undo step.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, connected, saved, startEditor } from './harness.mjs';

const editor = await startEditor(), { call, refused } = editor;
after(editor.close);
let page, shield, sockets, users, usersCable, usersLight, usersSwitch, switches, lamps;
const place = async (name, x, y, more) => (await call('add_items', { items: [{ name, ...at(x, y), ...more }] })).ids[0];
const lines = async (collection = 'cables_socket') => (await call('list_objects', { collection })).objects;
const path = (...ends) => ends.map(end => typeof end === 'string' ? { id: end } : end);
const cable = (key, type, ...ends) => ({ key, type, path: path(...ends) });
// Reading a plan rounds places of devices in the thousandths, so they are compared by the revision, which knows that.
const records = () => page.evaluate(() => {
  const document = agentBridge.copy(), { cables, cables_socket, boards } = document;
  return { cables, cables_socket, boards, items: Object.keys(document.items), revision: agentBridge.revisionOf(document) };
});
const undo = () => call('history', { direction: 'undo' });

before(async () => {
  page = await editor.openPage();
  await editor.addRoom(200, 200, 900, 700);
  shield = await place('electric_shield_internal', 215, 400);
  sockets = [];
  for (const x of [300, 420, 540, 660]) sockets.push(await place('socket', x, 690));
  users = await place('socket', 885, 600);
  switches = [await place('light_switch_through', 300, 215), await place('light_switch_through', 885, 300)];
  lamps = [await place('chandelier', 400, 400), await place('chandelier', 600, 400), await place('chandelier', 800, 400)];
  usersSwitch = await place('light_switch_double', 700, 215);
  [usersCable] = (await call('connect', { type: 'wire_3_25', path: path(shield, users) })).created.cables_socket;
  [usersLight] = (await call('connect', { type: 'cable', path: path(usersSwitch, lamps[2]) })).created.cables;
});

const whole = () => ({
  boxes: [{ key: 'box', ...at(500, 215) }],
  cables: [
    cable('chain', 'wire_3_25', shield, at(230, 660), sockets[0], sockets[1]), cable('more', 'wire_3_25', sockets[1], sockets[2]),
    cable('star', 'wire_3_25', shield, sockets[3]),
    cable('light', 'wire_3_15', shield, 'box'), cable('switch 1', 'wire_3_15', 'box', switches[0]), cable('switch 2', 'wire_3_15', 'box', switches[1]),
    cable('lamps', 'wire_3_15', 'box', lamps[0], lamps[1]),
  ],
  lights: [{ switches, lamps: lamps.slice(0, 2), color: '#ff8800' }],
  board: { name: 'ЩО-1', item: shield },
  devices: [
    { key: 'main', kind: 'rcd', poles: '2', current: 40, leakage: 30, rcd_type: 'A' },
    { key: 'sockets', kind: 'breaker', from: 'main', poles: '1', current: 16, curve: 'C' }, { key: 'lamps', kind: 'breaker', from: 'main', poles: '1', current: 10, curve: 'B' },
  ],
  lines: [{ name: 'Розетки', device: 'sockets', cables: ['chain', 'more', 'star'] }, { name: 'Світло', device: 'lamps', cables: ['light'] }],
});

test('a preview tells the metres and the remarks, and leaves everything as it was', async () => {
  const was = await records(), steps = await page.evaluate(() => [plan, copy_counter, copy_counter_max_value, JSON.stringify(storage)]);
  const seen = await call('draw_wiring', { ...whole(), preview: true });
  assert.match(seen.preview, /^Nothing has been drawn/);
  assert.deepEqual(await records(), was);
  assert.deepEqual(await page.evaluate(() => [plan, copy_counter, copy_counter_max_value, JSON.stringify(storage)]), steps);
  assert.deepEqual(seen.cables.map(({ keys, id }) => [keys, id]), [[['chain', 'more'], undefined], [['star'], undefined], [['light'], undefined], [['switch 1'], undefined], [['switch 2'], undefined], [['lamps'], undefined]]);
  assert.equal(seen.created, undefined);

  const drawn = await call('draw_wiring', whole());
  assert.deepEqual(drawn.metres_by_type, seen.metres_by_type);
  const plain = ({ level, rule, text }) => [level, rule, text];
  assert.deepEqual(drawn.findings.map(plain), seen.findings.map(plain));
  await undo();
  assert.deepEqual(await records(), was, 'one step takes all of it away');
});

test('a preview right after the page has opened, before the core has worked out the outline of the flat', async () => {
  await page.evaluate(() => { window.drawings = []; });
  const was = await records();
  assert.match((await call('draw_wiring', { ...whole(), revision: was.revision, preview: true })).preview, /^Nothing has been drawn/);
  assert.deepEqual(await records(), was);
  assert(await page.evaluate(() => window.drawings.length) > 0, 'the preview has worked it out');
});

test('a preview counts the lines too, with the load that they are given', async () => {
  const { board, devices, lines: [sockets, light], ...rest } = whole(), rules = async load => (await call('draw_wiring', {
    ...rest, devices, board: { ...board, earthing: 'TN-S', loop: 0.4, loop_n: 0.4 }, lines: [{ ...sockets, load }, light], preview: true
  })).findings.map(({ level, rule }) => `${level}:${rule}`);
  assert(!(await rules(2300)).includes('must:load_breaker'));
  assert((await rules(4600)).includes('must:load_breaker'), '20 A for 16 A');
});

test('a preview without devices tells the breaker for every line, and what is drawn with them passes', async () => {
  const { devices, lines: [sockets, light], ...rest } = whole(), lines = [{ ...sockets, laying: 'C' }, { ...light, laying: 'C' }].map(({ device, ...line }) => line);
  const { breakers } = await call('draw_wiring', { ...rest, lines, preview: true });
  assert.deepEqual(breakers.map(({ name, current_a, curve, poles, rcd_ma, greatest_by_code_a, limits_a, missing }) => [name, current_a, curve, poles, rcd_ma, greatest_by_code_a, limits_a, missing]), [
    ['Розетки', 16, null, '1', 30, 20, { cable: 20, owner: 16, socket: 16 }, ['load', 'earthing', 'loop', 'loop_n']], ['Світло', 10, null, '1', null, 16, { cable: 16, owner: 10 }, ['load', 'earthing', 'loop', 'loop_n']],
  ]);
  assert(breakers.every(({ loop_up_to_ohm: { B, C } }) => B > C && C > 0));
  const board = { ...rest.board, earthing: 'TN-S', loop: 0.4, loop_n: 0.4 }, measured = (await call('draw_wiring', { ...rest, board, lines, preview: true })).breakers;
  assert.deepEqual(measured.map(({ curve, breaking_ka, loop_up_to_ohm, missing }) => [curve, breaking_ka, loop_up_to_ohm, missing]), [['C', 0.7, undefined, ['load']], ['C', 0.7, undefined, ['load']]]);
  const drawn = await call('draw_wiring', {
    ...rest, board, devices: [{ key: 'rcd', kind: 'rcd', poles: '2', current: 40, leakage: measured[0].rcd_ma, rcd_type: 'A' }, ...measured.map(({ current_a, curve, poles }, i) => ({ key: 'q' + i, kind: 'breaker', from: 'rcd', current: current_a, curve, poles, breaking: 6 }))],
    lines: lines.map((line, i) => ({ ...line, device: 'q' + i }))
  });
  assert.deepEqual(drawn.findings.filter(({ rule }) => /breaker|laying|owner|fault|loop|breaking|socket_rcd/.test(rule)), []);
  await undo();
});

test('a path into a cable of the user is refused with everything else', async () => {
  const into = { cables: [cable('good', 'wire_3_25', shield, sockets[0]), cable('bad', 'wire_3_25', shield, sockets[1], users)] };
  await refused(() => call('draw_wiring', into), new RegExp(`Cable "bad": this path would join "${usersCable}"`));
  await refused(() => call('draw_wiring', { ...into, preview: true }), /would join/);
  const lamp = { lights: [{ switches: [switches[0]], lamps: [lamps[0], lamps[2]] }] };
  await refused(() => call('draw_wiring', lamp), new RegExp(`lights\\[0\\]: .*"${usersLight}"`));
  const grown = await call('draw_wiring', { cables: [cable('on', 'wire_3_25', users, sockets[3])], may_extend: [usersCable] });
  assert.deepEqual([grown.cables[0].id, grown.updated.cables_socket], [usersCable, [usersCable]]);
  await undo();
});

test('a cable that closes a gap makes one of two, and the line gets it once', async () => {
  const { board: other } = await call('set_board', { name: 'Старий' });
  await call('set_board_devices', { board: other, devices: [{ key: 'q', kind: 'breaker', poles: '1', current: 63, curve: 'C' }] });
  const [{ id: device }] = (await call('get_boards')).boards[0].devices;
  await call('set_board_lines', { board: other, lines: [{ name: 'Стара', device, cables: [usersCable] }] });
  const old = (await call('check_boards')).findings;
  assert(old.length > 0 && old.every(finding => finding.board === other));

  const drawn = await call('draw_wiring', {
    cables: [cable('near', 'wire_3_25', shield, sockets[0]), cable('far', 'wire_3_25', sockets[1], sockets[2]), cable('gap', 'wire_3_25', sockets[0], sockets[1])],
    board: { item: shield }, devices: [{ key: 'q', kind: 'breaker', poles: '1', current: 16, curve: 'C' }], lines: [{ name: 'Нова', device: 'q', cables: ['near', 'far', 'gap'] }],
  });
  assert.deepEqual(drawn.cables.map(({ keys }) => keys), [['near', 'far', 'gap']]);
  const { boards } = await call('get_boards');
  assert.deepEqual(boards.find(({ id }) => id === drawn.board).lines[0].cables.map(({ id }) => id), [drawn.cables[0].id]);
  const found = (await call('check_boards')).findings, texts = list => list.map(({ text }) => text).sort();
  assert.deepEqual(texts(drawn.findings), texts(found.filter(({ board }) => board === drawn.board)), 'only of this board');
  assert.deepEqual(texts(found.filter(({ board }) => board === other)), texts(old));
  await undo();
  await call('delete_from_boards', { ids: [other] });
});

test('cables in one chase stay apart, and a box does not take in a cable of the user', async () => {
  const shared = ['a', 'b', 'c'].map((key, i) => cable(key, 'wire_3_25', shield, at(240, 500), at(240, 660), at(270, 660), sockets[i]));
  const { cables } = await call('draw_wiring', { cables: shared });
  assert.deepEqual(cables.map(({ keys }) => keys), [['a'], ['b'], ['c']]);
  await undo();

  const [loose] = (await call('connect', { type: 'wire_3_25', path: [{ id: shield }, at(600, 300)] })).created.cables_socket;
  const metres = async () => (await call('get_boards')).cables_without_line.find(({ id }) => id === loose).length_with_lifting_m, was = await metres();
  const box = { boxes: [{ key: 'box', name: 'electric_box', ...at(600, 300) }], cables: [cable('on', 'wire_3_25', 'box', sockets[3])] };
  await refused(() => call('draw_wiring', box), new RegExp(`A new box would lie on the end of "${loose}"`));
  await call('draw_wiring', { ...box, may_extend: [loose] });
  assert(await metres() > was, 'it goes up or down to the box now');
  await undo();
  await undo();
});

test('a key of a switch that the user has given to other lamps stays theirs', async () => {
  const [group] = (await call('get_overview')).light_groups, [taken] = Object.values(group.keys), wanted = key => ({ lights: [{ switches: [usersSwitch], lamps: [lamps[0]], key }] });
  await refused(() => call('draw_wiring', wanted(taken)), new RegExp(`"${usersLight}" has this key of the switch already`));
  await call('draw_wiring', wanted(3 - taken));
  await undo();
  await call('draw_wiring', { ...wanted(taken), may_extend: [usersLight] });
  await undo();
});

test('devices and lines go to a board that exists', async () => {
  const { board } = await call('set_board', { name: 'ЩО-1', item: shield });
  const drawn = await call('draw_wiring', { board: { id: board }, devices: [{ key: 'q', kind: 'breaker', poles: '1' }], lines: [{ name: 'Кухня', device: 'q', cables: ['one'] }], cables: [cable('one', 'wire_3_25', shield, sockets[0])] });
  assert.equal(drawn.board, board);
  assert.deepEqual((await call('get_boards')).boards.map(({ id, name, lines }) => [id, name, lines[0].cables[0].id]), [[board, 'ЩО-1', drawn.cables[0].id]]);
  await undo();
  await call('delete_from_boards', { ids: [board] });
});

test('what follows from a box or a new cable does not change cables of the user either', async () => {
  // The way down to the box is as much shorter as the new end is longer, so the metres alone would not show it.
  await call('set_ceiling_height', { height: 275 });
  await call('set_devices', { changes: [{ ids: [sockets[2]], height: 145 }] });
  const [loose] = (await call('connect', { type: 'wire_3_25', path: [{ id: sockets[2] }, at(600, 300)] })).created.cables_socket;
  await refused(() => call('draw_wiring', { boxes: [{ key: 'b', name: 'electric_box', ...at(600, 300) }] }), new RegExp(`on the end of "${loose}"`));
  const joined = await call('draw_wiring', { boxes: [{ key: 'b', name: 'electric_box', ...at(600, 300) }], may_extend: [loose] });
  assert.deepEqual(joined.cables.map(({ id }) => id), [loose], 'the reply has the cable that has changed');
  for (let i = 0; i < 4; i++) await undo();

  // Behind the box the cable belongs to the line of the first feed. A second feed would leave it without a line.
  const box = await place('electric_box_wall', 500, 215), feed = (await call('connect', { type: 'wire_3_15', path: path(shield, box) })).created.cables_socket[0];
  const behind = (await call('connect', { type: 'wire_3_15', path: path(box, lamps[0]) })).created.cables_socket[0];
  const { board } = await call('set_board', { name: 'ЩО-1', item: shield }), [line] = (await call('set_board_lines', { board, lines: [{ cables: [feed] }] })).lines;
  const second = { cables: [cable('second', 'wire_3_15', shield, box)], board: { id: board }, lines: [{ name: 'Друга', cables: ['second'] }] };
  await refused(() => call('draw_wiring', second), new RegExp(`"${behind}" belongs to line "${line}"`));
  await refused(() => call('draw_wiring', { ...second, cables: [{ ...second.cables[0], key: line }], lines: [{ name: 'Друга', cables: [line] }] }), new RegExp(`"${behind}" belongs to line "${line}"`));
  // Another name for the line is no leave to take its cables away.
  await refused(() => call('draw_wiring', { ...second, lines: [{ id: line, name: 'Інша назва' }, ...second.lines] }), new RegExp(`"${behind}" belongs to line "${line}"`));
  const ring = await call('draw_wiring', { cables: second.cables });
  assert(ring.notices.some(text => text.includes(`two ways between "${shield}" and "${box}"`) || text.includes(`two ways between "${box}" and "${shield}"`)), JSON.stringify(ring.notices));
  await undo();
  await call('delete_from_boards', { ids: [board] });
  // A cable that has hung on the box without a feed belongs to the line of the first feed. The user has to know.
  await call('delete_objects', { collection: 'cables_socket', ids: [feed] });
  const fed = await call('draw_wiring', { cables: second.cables, board: { name: 'ЩО-2', item: shield }, lines: second.lines });
  assert(fed.notices.some(text => text.includes(`"${behind}"`) && /belongs to line/.test(text)), JSON.stringify(fed.notices));
  assert(!fed.notices.some(text => /two ways/.test(text)));
  await undo();
  await call('delete_objects', { collection: 'cables_socket', ids: [behind] });
  await call('delete_objects', { collection: 'items', ids: [box] });
});

test('a cable that is made longer can close a ring, and that is told', async () => {
  const box = await place('electric_box_wall', 500, 215), [feed] = (await call('connect', { type: 'wire_3_25', path: path(shield, box) })).created.cables_socket, [other] = (await call('connect', { type: 'wire_3_25', path: path(shield, sockets[3]) })).created.cables_socket;
  const { notices = [] } = await call('draw_wiring', { cables: [cable('on', 'wire_3_25', sockets[3], box)], may_extend: [other] });
  assert(notices.some(text => /two ways between/.test(text)), JSON.stringify(notices));
  await undo();
  await call('delete_objects', { collection: 'cables_socket', ids: [feed, other] });
  await call('delete_objects', { collection: 'items', ids: [box] });
});

test('a cable that comes back to its box through a loose end is a ring too', async () => {
  const [loose] = (await call('connect', { type: 'wire_3_25', path: [{ id: sockets[3] }, at(500, 300), at(600, 300)] })).created.cables_socket;
  const ring = { boxes: [{ key: 'b', name: 'electric_box', ...at(600, 300) }], cables: [cable('back', 'wire_3_25', sockets[3], at(600, 450), 'b')], may_extend: [loose] };
  const { notices = [], boxes: { b } } = await call('draw_wiring', ring);
  assert(notices.some(text => text.includes(`leaves "${b}" and comes back to it`)), JSON.stringify(notices));
  await undo();
  await undo();
  const { notices: none = [] } = await call('draw_wiring', { boxes: [{ key: 'b', name: 'electric_box', ...at(600, 300) }], cables: [cable('through', 'wire_3_25', shield, 'b', sockets[3])], preview: true });
  assert(!none.some(text => /comes back/.test(text)), 'a cable that goes on behind the box is no ring');
});

test('another board does not take over the choice between floor and ceiling', async () => {
  await call('delete_objects', { collection: 'cables_socket', ids: [usersCable] });
  const other = await place('electric_shield', 885, 500);
  await call('set_devices', { changes: [{ ids: [shield], wiring: 'ceiling' }] });
  const [old] = (await call('connect', { type: 'wire_3_15', path: path(sockets[0], sockets[1]) })).created.cables_socket;
  const metres = async () => (await call('get_boards')).cables_without_line.find(({ id }) => id === old).length_with_lifting_m, was = await metres();
  const feed = { cables: [cable('new', 'wire_3_25', other, sockets[2])] };
  await refused(() => call('draw_wiring', feed), new RegExp(`"${old}", which is on the plan already, would get another length: .* Pass "way": "ceiling"`));
  await call('draw_wiring', { ...feed, way: 'ceiling' });
  assert.equal(await metres(), was);
  await undo();
  await call('delete_objects', { collection: 'cables_socket', ids: [old] });
  await call('delete_objects', { collection: 'items', ids: [other] });
  await call('set_devices', { changes: [{ ids: [shield], wiring: 'floor' }] });
  [usersCable] = (await call('connect', { type: 'wire_3_25', path: path(shield, users) })).created.cables_socket;
});

test('every key keeps its own cables when others join', async () => {
  const cables = [cable('a', 'wire_3_25', sockets[0], sockets[1]), cable('b', 'wire_3_25', sockets[2], sockets[3]), cable('link', 'wire_3_25', sockets[1], sockets[2])];
  const box = { boxes: [{ key: 'box', ...at(500, 215) }] }, through = cable('through', 'wire_3_25', sockets[3], 'box', shield);
  const drawn = await call('draw_wiring', { ...box, cables: [...cables, through] });
  assert.deepEqual(drawn.cables.map(({ keys }) => keys), [['a', 'b', 'link', 'through'], ['through']]);
  await undo();
  // One path that joins two cables and goes on behind a box: the second part belongs to that path alone.
  const both = await call('draw_wiring', { ...box, cables: [...cables.slice(0, 2), cable('on', 'wire_3_25', sockets[1], sockets[2], 'box', shield)] });
  assert.deepEqual(both.cables.map(({ keys }) => keys).sort((one, other) => other.length - one.length), [['a', 'b', 'on'], ['on']]);
  await undo();
});

test('a key follows its cable into a longer one, and boxes keep their keys', async () => {
  // The route starts beside the board and ends at a cable of this call that is longer than it, so that one gives the whole its ID.
  const drawn = await call('draw_wiring', { board: { name: 'ЩО-1', item: shield }, lines: [{ name: 'Розетки', cables: ['r'] }],
    cables: [cable('tail', 'wire_3_25', sockets[1], sockets[2], sockets[3])], routes: [{ key: 'r', type: 'wire_3_25', to: [sockets[0], sockets[1]], scheme: 'chain' }] });
  assert.deepEqual(drawn.cables.map(({ keys }) => keys), [['tail', 'r']]);
  await undo();
  const boxes = { boxes: [{ key: 'r: box 1', ...at(700, 215) }], cables: [cable('own', 'wire_3_25', shield, 'r: box 1')], routes: [{ key: 'r', type: 'wire_3_15', from: shield, to: [switches[0], lamps[0]], scheme: 'boxes' }] };
  const { boxes: placed } = await call('draw_wiring', boxes);
  assert.deepEqual(Object.keys(placed), ['r: box 1', 'r: box 2']);
  const { objects: [{ pc }] } = await call('get_objects', { collection: 'items', ids: [placed['r: box 1']] });
  assert(Math.abs(pc.x - at(700, 215).x) < 1);
  await undo();
});

for (const isBroken of [false, true]) test(`a preview ${isBroken ? 'with a mistake ' : ''}that cannot be taken back is an error`, async () => {
  const { id: note } = await call('add_note', { text: 'x', point: at(300, 300) });
  await saved(page);
  await page.evaluate(note => { const { restore } = project; project.restore = function(plan) { project.restore = restore; delete plan.comments[note]; return restore.apply(this, arguments); }; }, note);
  const good = cable('x', 'wire_3_25', shield, sockets[0]);
  await assert.rejects(call('draw_wiring', { cables: isBroken ? [good, cable('y', 'wire_3_25', shield, 'none')] : [good], preview: true }), /could not take the change back completely .*not the same as before.*reload the page/);
  await page.reload();
  await connected(page);
  await call('get_overview');
  await call('delete_objects', { collection: 'comments', ids: [note] });
});

test('a change that the user makes during a preview is not taken for the one that was read', async () => {
  await call('show_sheet', { sheet: 'light' });
  await call('get_overview');
  await page.evaluate(() => {
    window.watched = setInterval(() => {
      if (plan !== 'light' || !window.seenCables) { window.seenCables ||= plan === 'cables'; return; }
      clearInterval(window.watched);
      wiringLayers.reserve = 33;
      project.need_saving = 1;
    }, 1);
  });
  const seen = await call('draw_wiring', { cables: [cable('x', 'wire_3_25', shield, sockets[0])], preview: true });
  await page.waitForFunction(() => wiringLayers.reserve === 33);
  await assert.rejects(call('add_note', { revision: seen.revision, text: 'x', point: at(300, 300) }), /The project has changed/);
  assert.equal(await page.evaluate(() => wiringLayers.reserve), 33);
  // The same while the sheet of the command opens.
  await call('get_overview');
  await call('show_sheet', { sheet: 'light' });
  await page.evaluate(() => {
    window.watched = setInterval(() => {
      if (plan !== 'cables') return;
      clearInterval(window.watched);
      wiringLayers.reserve = 34;
      project.need_saving = 1;
    }, 1);
  });
  await assert.rejects(call('draw_wiring', { cables: [cable('x', 'wire_3_25', shield, sockets[0])], preview: true }), /The project has changed/);
  assert.equal(await page.evaluate(() => wiringLayers.reserve), 34);
  await call('get_overview');
  await call('set_cable_reserve', { percent: 0 });
  await call('show_sheet', { sheet: 'cables' });
});

test('mistakes name the entry, and nothing of the call is drawn', async () => {
  const good = cable('good', 'wire_3_25', shield, sockets[0]);
  for (const [args, message] of [
    [{}, /Nothing to draw/],
    [{ lines: [{ name: 'x' }] }, /need "board"/],
    [{ cables: [good, good] }, /Two "cables" have the key "good"/],
    [{ cables: [{ ...good, key: usersCable }] }, /is an ID on the plan already/],
    [{ cables: [good, cable('gas', 'wire_9', shield, sockets[1])] }, /Cable "gas": "wire_9" is not a cable of the sheet/],
    [{ cables: [good, cable('light', 'cable', switches[0], lamps[0])] }, /Cable "light": "cable" is not a cable of the sheet/],
    [{ cables: [good, { type: 'wire_3_25', path: path(shield, 'nobox') }] }, /cables\[1\]: No object "nobox"/],
    [{ cables: [good, cable('thin', 'wire_3_15', sockets[0], sockets[1])] }, /Cable "thin": Cannot draw/],
    [{ cables: [good, cable('ring', 'wire_3_25', shield, sockets[1], sockets[0])] }, /loop/],
    [{ boxes: [{ key: 'b', ...at(3000, 3000) }], cables: [good] }, /Box "b":/],
    [{ boxes: [{ key: 'b', ...at(500, 215), height: 350 }] }, /Box "b": .* above the ceiling: .* Pass "height" of at most \d+/],
    [{ cables: [good, cable('next', 'wire_3_25', sockets[0], sockets[1])], board: { item: shield }, lines: [{ cables: ['good'] }, { cables: ['next'] }] }, /lines\[0\] and lines\[1\] would share a cable/],
    [{ lights: [{ switches: [switches[0]], lamps: [lamps[0]] }, { switches: [switches[1]], lamps: [lamps[1], lamps[0]] }] }, /lights\[\d\] has a lamp or a switch in common/],
    [{ cables: [good], may_extend: ['_none'] }, /No cable or light group "_none"/],
    [{ cables: [good], board: { item: shield }, lines: [{ name: 'x', device: 'none', cables: ['good'] }] }, /No device "none"/],
    [{ cables: [good], board: { item: shield }, lines: [{ name: 'x', cables: ['other'] }] }, /"other"/],
  ]) await refused(() => call('draw_wiring', args), message);
});

test('lines can mix ceiling and floor routes in one draw_wiring call without touching existing cables', async () => {
  const was = await records();
  const seen = await call('draw_wiring', {
    preview: true,
    board: { item: shield },
    routes: [
      { key: 'ceil', type: 'wire_3_25', to: [sockets[0]], scheme: 'star' },
      { key: 'flr', type: 'wire_3_25', to: [sockets[1]], scheme: 'star' },
    ],
    lines: [
      { name: 'По потолку', direction: 'ceiling', cables: ['ceil'] },
      { name: 'По полу', direction: 'floor', cables: ['flr'] },
    ],
  });
  assert.deepEqual(seen.routes.map(({ key, way }) => [key, way]), [['ceil', 'ceiling'], ['flr', 'floor']]);
  assert.deepEqual(await records(), was);
});

test('everything is drawn at once, and what the user has drawn stays', async () => {
  const was = await records();
  const drawn = await call('draw_wiring', whole()), now = await lines(), of = key => now.find(({ id }) => id === drawn.cables.find(({ keys }) => keys.includes(key)).id);
  assert.deepEqual([now.length, Object.keys(drawn.updated), drawn.deleted], [7, ['items'], {}]); // the devices know their cables
  assert.equal(of('chain').id, of('more').id, 'they meet at a socket');
  assert.deepEqual([of('chain').segments.length, of('star').segments.length, of('light').type], [4, 1, 'wire_3_15']);

  const { boards: [board], cables_without_line } = await call('get_boards'), measured = board.lines.flatMap(line => line.cables);
  assert.deepEqual(cables_without_line.map(({ id }) => id), [usersCable]);
  assert.deepEqual(drawn.cables.map(one => [one.id, one.length_with_lifting_m]).sort(), measured.map(one => [one.id, one.length_with_lifting_m]).sort());
  const sum = type => measured.filter(one => one.type === type).reduce((whole, one) => whole + one.length_with_lifting_m, 0);
  for (const type of ['wire_3_25', 'wire_3_15']) assert(Math.abs(drawn.metres_by_type[type] - sum(type)) < 0.03, type);
  assert.deepEqual([board.id, board.item, board.devices.map(({ depth }) => depth)], [drawn.board, shield, [0, 1, 1]]);
  assert.deepEqual(board.lines.map(({ name, device, cables }) => [name, device, cables.map(({ through_box }) => Boolean(through_box))]),
    [['Розетки', drawn.devices[1], [false, false]], ['Світло', drawn.devices[2], [false, true, true, true]]]);
  const group = (await call('get_overview')).light_groups.find(({ id }) => id === drawn.light_groups[0]);
  assert.deepEqual([group.color, Object.values(group.members).sort()], ['#ff8800', ['lamp', 'lamp', 'switch', 'switch']]);
  assert.equal((await call('get_objects', { collection: 'items', ids: [drawn.boxes.box] })).objects[0].name, 'electric_box_wall');

  const after = await records();
  for (const [name, id] of [['cables_socket', usersCable], ['cables', usersLight]]) assert.deepEqual(after[name][id], was[name][id]);
  await saved(page);
  await page.reload();
  await page.waitForFunction(() => window.project_loaded);
  await call('get_overview');
  assert.deepEqual(await records(), after, 'it is saved');
});
