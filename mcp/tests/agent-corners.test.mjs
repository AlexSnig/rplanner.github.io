// Sockets and boards in corners, on the ends of walls and beside boxes: which object holds them, and what may cover them.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, connected, saved, startEditor } from './harness.mjs';

const editor = await startEditor(), { call, refused } = editor;
after(editor.close);
let page, walls;
const add = async (stage, ...some) => (await call('add_walls', { stage, walls: some.map(([p1, p2, depth = 10]) => ({ p1: at(...p1), p2: at(...p2), depth })) })).ids;
const change = (id, set, collection = 'walls') => call('update_objects', { collection, changes: [{ id, set }] });
const record = async (id, collection = 'items') => (await call('get_objects', { collection, ids: [id] })).objects[0];
const erase = (...ids) => call('delete_objects', { collection: 'walls', ids });

before(async () => {
  page = await editor.openPage();
  walls = await editor.addRoom(200, 200, 900, 700);
});

test('a socket stays on the box that holds it when the box beside it is deleted', async () => {
  const box = async (x, y = 460) => (await call('add_pillar', { type: 'gypsum_box', point: at(x, y), width: 40, height: 40 })).id;
  const socketAt = async x => (await call('add_items', { items: [{ name: 'socket', ...at(x, 433) }] })).ids[0], drop = (...ids) => call('delete_objects', { collection: 'pillars', ids });
  const first = await box(560), second = await box(600), socket = await socketAt(580.4);
  // The editor takes the first box within half a centimetre, and the socket is on the second one.
  assert.equal((await record(socket)).id_pillar, first);
  assert.deepEqual((await drop(first)).deleted, { pillars: [first] });
  assert.equal((await record(socket)).id_pillar, second);
  await call('history', { direction: 'undo' });
  await call('get_overview');
  // One exactly between them stays as long as one of them does, and one on the first box goes with it.
  const between = await socketAt(580), own = await socketAt(579.6);
  assert.deepEqual((await drop(first)).deleted, { pillars: [first], items: [own] });
  await call('history', { direction: 'undo' });
  await call('get_overview');
  for (const order of [[second, first], [first, second]]) {
    const { deleted, notices } = await drop(...order);
    assert.deepEqual([deleted.items.sort(), notices], [[socket, between, own].sort(), undefined]);
    if (order[0] === first) break;
    await call('history', { direction: 'undo' });
    await call('get_overview');
  }
  // A board of the original plan does not hang on a box, although the box is as near as its wall.
  const [old] = await add('existing', [[300, 450], [540, 450], 20]), { ids: [board] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(539.8, 433) }] });
  const beside = await box(560);
  assert.deepEqual((await drop(beside)).deleted, { pillars: [beside] });
  assert.deepEqual((await erase(old)).deleted.items, [board]);
  // The same between a wall and a box: the socket goes with the wall and stays without the box.
  const [ending] = await add('new', [[300, 450], [580, 450], 20]), next = await box(600), end = await socketAt(579.6);
  assert.deepEqual((await drop(next)).deleted, { pillars: [next] });
  await call('history', { direction: 'undo' });
  await call('get_overview');
  assert.deepEqual((await erase(ending)).deleted.items, [end]);
  await drop(next);
  // The face of this box is 1 cm before the face of the wall, and the socket is on the box.
  const [behind] = await add('new', [[300, 450], [580, 450], 20]), ahead = await box(600, 459), { ids: [on] } = await call('add_items', { items: [{ name: 'socket', ...at(579.6, 432) }] });
  assert.equal(Math.round((await record(on)).projection.y - at(0, 0).y), 439);
  assert.deepEqual((await erase(behind)).deleted, { walls: [behind] });
  await call('history', { direction: 'undo' });
  await call('get_overview');
  assert.deepEqual((await drop(ahead)).deleted.items, [on]);
  await erase(behind);
  // A corner of this box draws the end of the wall to itself, and the socket is on the slanting end.
  const [slanting] = await add('new', [[550, 440], [550, 650], 60]), corner = await box(599, 459.7), { ids: [tilted] } = await call('add_items', { items: [{ name: 'socket', ...at(578.8, 432.7) }] });
  assert.equal(Math.round((await record(tilted)).angle * 100) / 100, 359.71);
  assert.deepEqual((await drop(corner)).deleted, { pillars: [corner] });
  await call('history', { direction: 'undo' });
  await call('get_overview');
  assert.deepEqual((await erase(slanting)).deleted.items, [tilted]);
  await drop(corner);
  // A box with its side in the face of the wall: whichever stays holds the socket. The editor draws only one face for both.
  const [long] = await add('new', [[300, 450], [700, 450], 20]), shared = await socketAt(500), inside = await box(500);
  assert.deepEqual((await drop(inside)).deleted, { pillars: [inside] });
  await call('history', { direction: 'undo' });
  await call('get_overview');
  assert.deepEqual((await erase(long)).deleted, { walls: [long] });
  assert.deepEqual((await drop(inside)).deleted.items, [shared]);
  // The same at a corner of the box, where a face that the editor does draw is only 4 mm away.
  for (const [end, x, place] of [[580, 580, 579.6], [700, 500, 480.4]]) {
    const [partly] = await add('new', [[300, 450], [end, 450], 20]), near = await socketAt(place), cornered = await box(x);
    assert.deepEqual((await drop(cornered)).deleted, { pillars: [cornered] });
    await call('history', { direction: 'undo' });
    await call('get_overview');
    assert.deepEqual((await erase(partly)).deleted, { walls: [partly] });
    assert.deepEqual((await drop(cornered)).deleted.items, [near]);
  }
  // The slanting end of the original plan. The editor has to be asked for it on every other sheet.
  const [ancient] = await add('existing', [[550, 440], [550, 650], 60]), { id: column } = await call('add_pillar', { point: at(599, 459.7), width: 40, height: 40 });
  const { ids: [leaning] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(578.8, 432.7) }] });
  assert.equal(Math.round((await record(leaning)).angle * 100) / 100, 359.71);
  for (const sheet of ['init', 'sockets']) {
    await call('show_sheet', { sheet });
    assert.deepEqual((await drop(column)).deleted, { pillars: [column] }, sheet);
    await call('history', { direction: 'undo' });
    await call('get_overview');
  }
  assert.deepEqual((await erase(ancient)).deleted.items, [leaning]);
  await drop(column);
  await call('show_sheet', { sheet: 'sockets' });
  // Two walls that meet have no square end there, and the socket on the box beside them is only on the box.
  const joined = await box(580, 430), { ids: [upon] } = await call('add_items', { items: [{ name: 'socket', ...at(607, 450.4) }] });
  const [level, upright] = await add('new', [[300, 470], [600, 470], 40], [[600, 470], [600, 650], 20]);
  assert.deepEqual((await erase(level)).deleted, { walls: [level] });
  await call('history', { direction: 'undo' });
  await call('get_overview');
  assert.deepEqual((await drop(joined)).deleted.items, [upon]);
  await erase(level, upright);
  // A socket that is a little off both of them, as after a small move of the box: the end of the wall is where it is drawn, and that is as near as the box.
  const [askew] = await add('new', [[300, 400], [368.47, 414.554], 40]), { id: turned } = await call('add_pillar', { type: 'gypsum_box', point: at(310.977, 442.869), width: 40, height: 40, angle: 192 });
  const { ids: [off] } = await call('add_items', { items: [{ name: 'socket', ...at(600, 212) }] });
  await page.evaluate(([id, projection]) => {
    const document = agentBridge.copy(), { x, y } = projection, turn = 282 * Math.PI / 180;
    Object.assign(document.items[id], { projection, pc: { x: x + 7 * Math.sin(turn), y: y - 7 * Math.cos(turn) }, angle: 282 });
    agentBridge.restore(document);
    agentBridge.drawWithRooms();
    project.localSave();
  }, [off, at(295.499, 419.49)]);
  await call('get_overview');
  assert.deepEqual((await drop(turned)).deleted, { pillars: [turned] });
  assert.deepEqual((await erase(askew)).deleted.items, [off]);
  // A box that moves over its socket holds it no longer, although its other side is there then.
  const only = await box(600), front = await socketAt(600), over = () => refused(() => change(only, { pc: at(600, 420) }, 'pillars'), new RegExp(`"${front}" .*would not be on a wall of a room any more`));
  await over();
  await erase(walls[1]);
  await over(); // in an open room as well
  assert.deepEqual((await drop(only)).deleted.items, [front]);
  await call('history', { direction: 'undo' });
  await call('history', { direction: 'undo' });
  await call('get_overview');
  await drop(only);
});

test('a device does not stay in a corner where the face ends before it', async () => {
  const many = (...changes) => call('update_objects', { collection: 'walls', changes: changes.map(([id, set]) => ({ id, set })) }), lost = id => new RegExp(`"${id}" .*would not be on a wall of a room any more`);
  const undo = async () => { await call('history', { direction: 'undo' }); await call('get_overview'); };
  const [flat, thick] = await add('new', [[300, 450], [550, 450], 20], [[550, 450], [550, 250], 60]), { ids: [socket] } = await call('add_items', { items: [{ name: 'socket', ...at(500, 433) }] });
  const corner = x => many([flat, { p2: at(x, 450) }], [thick, { p1: at(x, 450), p2: at(x, 250) }]);
  await erase(walls[1]); // only closed rooms have outlines that would tell it
  await refused(() => corner(499.5), lost(socket)); // it would be inside of the thick wall
  await corner(540);
  await undo();
  await undo();
  await erase(flat, thick);
  // A free end is covered when another wall comes there.
  const [stub, moving] = await add('new', [[300, 450], [600, 450], 20], [[700, 350], [700, 550], 20]), { ids: [last, facing] } = await call('add_items', { items: [607, 293].map(x => ({ name: 'socket', ...at(x, 450) })) });
  await erase(walls[1]);
  await refused(() => change(moving, { p1: at(608, 350), p2: at(608, 550) }), lost(last));
  await change(moving, { p1: at(650, 350), p2: at(650, 550) });
  await undo();
  // The same with a box, which may stand there, but not in silence.
  const boxAt = x => call('add_pillar', { type: 'gypsum_box', point: at(x, 450), width: 40, height: 40 });
  assert.match((await boxAt(622)).notices.join(), new RegExp(`covers these devices or a part of them: ${last}\\.`));
  await undo();
  assert.equal((await boxAt(640)).notices, undefined);
  await undo();
  // Half a centimetre at its side is allowed, like in a closed room.
  for (const [y, isCovered] of [[476.2, true], [476.8, false]]) {
    assert.equal(Boolean((await call('add_pillar', { type: 'gypsum_box', point: at(622, y), width: 40, height: 40 })).notices), isCovered);
    await undo();
  }
  // Two that lie on each other cover a half of it, and side by side the whole of it. One centimetre at its corner counts as well.
  const { id: under } = await call('add_pillar', { type: 'pillar', point: at(612, 460), width: 20, height: 20 }), { id: above } = await call('add_pillar', { type: 'gypsum_box', point: at(622, 469), width: 40, height: 40 });
  await refused(() => change(above, { pc: at(622, 430) }, 'pillars'), lost(last));
  await undo();
  const { id: opposite } = await call('add_pillar', { type: 'gypsum_box', point: at(622, 430), width: 40, height: 40 });
  await change(opposite, { pc: at(622, 469) }, 'pillars');
  await undo();
  await undo();
  await undo();
  const { id: far } = await call('add_pillar', { type: 'gypsum_box', point: at(640, 476), width: 40, height: 40 });
  await refused(() => change(far, { pc: at(633, 476) }, 'pillars'), lost(last));
  await undo();
  // Another box that covers a part of it already does not hide that.
  await call('add_pillar', { type: 'gypsum_box', point: at(621, 432), width: 40, height: 40 });
  const { id: coming } = await call('add_pillar', { type: 'gypsum_box', point: at(640, 476), width: 40, height: 40 });
  await refused(() => change(coming, { pc: at(633, 476) }, 'pillars'), lost(last));
  await undo();
  await undo();
  // As much as before in another shape may stay, in either direction, and less as well.
  const { id: wandering } = await call('add_pillar', { type: 'gypsum_box', point: at(629, 426), width: 40, height: 40 });
  for (const [x, y] of [[626, 425], [629, 426], [626.005, 425]]) await change(wandering, { pc: at(x, y) }, 'pillars');
  for (let i = 0; i < 4; i++) await undo();
  // One millimetre more than is allowed is refused, whether the box has touched the space of the socket before or not.
  for (const x of [266.5, 266.4]) {
    const { id: touching } = await call('add_pillar', { type: 'gypsum_box', point: at(x, 423.6), width: 40, height: 40 });
    await refused(() => change(touching, { pc: at(266.6, 423.6) }, 'pillars'), lost(facing));
    await undo();
  }
  // One that covers a half of the socket may stay, but not bury it. It is the same from either side.
  for (const y of [430, 470]) {
    const { id: half } = await call('add_pillar', { type: 'gypsum_box', point: at(622, y), width: 40, height: 40 });
    for (const more of [1.8, 6, 20]) await refused(() => change(half, { pc: at(622, y < 450 ? y + more : y - more) }, 'pillars'), lost(last));
    await change(half, { pc: at(622, y < 450 ? 425 : 475) }, 'pillars');
    await undo();
    // What it covers anew on the other side is less than what becomes free.
    await change(half, { pc: at(622, y < 450 ? 475 : 425) }, 'pillars');
    await undo();
    // From one centimetre that is free to none, and back.
    await undo();
    const { id: nearly } = await call('add_pillar', { type: 'gypsum_box', point: at(622, y < 450 ? 436 : 464), width: 40, height: 40 });
    await refused(() => change(nearly, { pc: at(622, 450) }, 'pillars'), lost(last));
    await undo();
    const { id: whole } = await call('add_pillar', { type: 'gypsum_box', point: at(622, 450), width: 40, height: 40 });
    await change(whole, { pc: at(622, y < 450 ? 436 : 464) }, 'pillars');
    await undo();
    await undo();
  }
  await undo();
  await undo();
  await erase(stub, moving);
  // The same on the original plan, which the editor does not draw on the other sheets.
  const [low, side] = await add('existing', [[300, 450], [550, 450], 20], [[550, 450], [550, 650], 60]), { ids: [board] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(570, 433) }] });
  await call('demolish', { items: [board] });
  await call('show_sheet', { sheet: 'sockets' });
  await erase(walls[1]);
  await refused(() => many([low, { p1: at(300, 480), p2: at(550, 480) }], [side, { p1: at(550, 480), depth: 20 }]), lost(board));
  // The editor joins ends up to 2 cm apart, and the face ends where the lines of the faces meet.
  await refused(() => many([side, { p1: at(548, 450), p2: at(548, 650), depth: 40 }]), lost(board));
  await many([side, { p1: at(552, 450), p2: at(552, 650), depth: 36 }]);
  await undo();
  await many([low, { p1: at(300, 480), p2: at(550, 480) }], [side, { p1: at(550, 480), depth: 44 }]);
  await undo();
  await undo();
  // Another wall of the original plan may not come over the board, but a new partition is not in its way.
  const [other] = await add('existing', [[750, 400], [750, 300], 20]);
  await call('show_sheet', { sheet: 'sockets' });
  await erase(walls[1]);
  await refused(() => change(other, { p1: at(570, 435), p2: at(570, 300) }), lost(board));
  await undo();
  await erase(other);
  assert.equal((await add('new', [[570, 435], [570, 300], 20])).length, 1);
  await undo();
  await erase(low, side);
  // At a sharp corner the inner face ends early, so this board hangs on the thin wall only.
  const [wide, turned, thin] = await add('existing', [[300, 450], [550, 450], 60], [[550, 450], [400, 600], 40], [[580, 475], [800, 475], 10]);
  const { ids: [below] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(595, 487) }] });
  await call('demolish', { items: [below] });
  assert.deepEqual((await erase(thin)).deleted.items, [below]);
  await erase(wide, turned);
  const [upper, , beside] = await add('existing', [[300, 450], [550, 450], 20], [[552, 450], [562, 650], 40], [[571.8, 445], [800, 445], 10]);
  const { ids: [between] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(570.9, 433) }] });
  await call('demolish', { items: [between] });
  assert.equal((await erase(beside)).deleted.items, undefined);
  assert.deepEqual((await erase(upper)).deleted.items, [between]);
  await erase(...Object.keys((await page.evaluate(() => agentBridge.copy())).walls).filter(id => !walls.includes(id)));
  // The editor makes a wall longer when its neighbour is demolished. On the original plan it still ends where it did.
  const [stays, goes] = await add('existing', [[300, 450], [550, 450], 40], [[550, 450], [550, 650], 60]), { ids: [aside] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(587, 449.6) }] });
  await call('demolish', { walls: [goes], items: [aside] });
  await call('show_sheet', { sheet: 'sockets' });
  assert.equal((await record(stays, 'walls')).p2.x, at(580, 450).x);
  assert.equal((await erase(stays)).deleted.items, undefined);
  assert.deepEqual((await erase(goes)).deleted.items, [aside]);
  // While the editor deletes a wall, it draws the neighbours and looks anew for the wall of every device. The answer is the same on every sheet.
  const [holds, joined] = await add('existing', [[300, 450], [550, 450], 20], [[550, 450], [550, 650], 40]), { ids: boards } = await call('add_items', { sheet: 'init', items: [545, 565].map(x => ({ name: 'electric_shield_old', ...at(x, 433) })) });
  await call('demolish', { walls: [holds], items: boards });
  for (const sheet of ['init', 'sockets']) {
    await call('show_sheet', { sheet });
    assert.deepEqual((await erase(holds)).deleted.items.sort(), [...boards].sort(), sheet);
    if (sheet === 'init') await undo();
  }
  await erase(joined);
});

test('an edit far away does not touch a device that is covered in part', async () => {
  // The editor cuts all coordinates to 0.001 cm with every edit, and on a slanting wall that moves the device a little.
  const [slope] = await add('new', [[300, 650], [700, 250], 20]), far = (await call('add_pillar', { type: 'gypsum_box', point: at(750, 450), width: 40, height: 40 })).id;
  // One box covers a part of the shield, and one ends less than 0.001 cm before its space.
  const beside = ({ pc, deep }) => {
    const sum = Math.floor((pc.x + pc.y - Math.SQRT2 * (deep / 2 - 0.5 + 20)) * 1000 - 0.15) / 1000, x = Math.round((sum + pc.x - pc.y) * 500) / 1000;
    return { x, y: Math.round((sum - x) * 1000) / 1000 };
  };
  for (const placeOf of [() => at(475, 425), beside]) {
    const { ids: [shield] } = await call('add_items', { items: [{ name: 'electric_shield', ...at(489.0005, 438.9995) }] });
    const place = await page.evaluate(id => (({ props, height_k: k = 1 }) => ({ pc: props.pc, deep: props.height * k }))(ITEMS[id]), shield);
    const { id: over } = await call('add_pillar', { type: 'gypsum_box', point: placeOf(place), width: 40, height: 40, angle: -45 });
    for (const to of [800, 750]) await change(far, { pc: at(to, 450) }, 'pillars');
    await call('delete_objects', { collection: 'pillars', ids: [over] });
    await call('delete_objects', { collection: 'items', ids: [shield] });
  }
  await call('delete_objects', { collection: 'pillars', ids: [far] });
  await erase(slope);
});

test('a device that has nothing to lose does not stop an edit', async () => {
  // As after a careless drag in the editor.
  const put = (id, angle, x, y) => page.evaluate(([id, angle, x, y]) => {
    const doc = agentBridge.copy(), item = doc.items[id], out = { x: Math.sin(angle * Math.PI / 180), y: -Math.cos(angle * Math.PI / 180) }, away = Math.hypot(item.pc.x - item.projection.x, item.pc.y - item.projection.y);
    Object.assign(item, { angle, projection: { x, y }, pc: { x: x + away * out.x, y: y + away * out.y } });
    agentBridge.restore(doc);
    agentBridge.drawWithRooms();
    project.localSave();
  }, [id, angle, x, y]);
  const tryMoves = async (id, ...places) => {
    for (const [x, y] of places) {
      await change(id, { pc: at(x, y) }, 'pillars');
      await call('history', { direction: 'undo' });
      await call('get_overview');
    }
  };
  // The socket is a little beside every face, and the box that moves to it does not cover more of it.
  const { ids: [astray] } = await call('add_items', { items: [{ name: 'socket', ...at(600, 212) }] });
  const own = await add('new', [[380, 380], [490, 380], 40], [[380, 380], [380, 490], 20], [[380, 380], [270, 380], 20]);
  const { id: moving } = await call('add_pillar', { type: 'gypsum_box', point: at(410, 370), width: 40, height: 40 });
  await put(astray, 270, 380, 360);
  await call('get_overview');
  await tryMoves(moving, [400, 365], [400, 373], [405, 380]);
  await call('delete_objects', { collection: 'pillars', ids: [moving] });
  await erase(...own);
  // Half of the board is in a wall already, and that stays so.
  const old = await add('existing', [[650, 380], [540, 380], 40], [[540, 380], [540, 270], 20], [[540, 490], [540, 380], 20]), { ids: [board] } = await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(600, 212) }] });
  await call('show_sheet', { sheet: 'init' });
  // Where two of them meet the editor draws no end, and the copies of the original plan have none either.
  const ends = await page.evaluate(ids => {
    const list = lines => lines.map(({ p1, p2 }) => [p1.x, p1.y, p2.x, p2.y].map(value => Math.round(value * 100) / 100).join()).sort(), { walls } = agentBridge.originals();
    return ids.map(id => [list(walls.find(wall => wall.id === id).ends), list([...WALLS[id].edges.s, ...WALLS[id].edges.e])]);
  }, old);
  for (const [worked, drawn] of ends) assert.deepEqual(worked, drawn);
  const { id: column } = await call('add_pillar', { point: at(540, 370), width: 20, height: 40 });
  await put(board, 0, 530, 380);
  await call('show_sheet', { sheet: 'sockets' });
  await tryMoves(column, [540, 350], [541, 367], [560, 370]);
});

test('the save after an undo or a reload does not move the corners of a room', async () => {
  // The corner of this box draws the end of the wall to itself, and with it a corner of the room, from 780 to 779 cm.
  const [wall] = await add('existing', [[750, 440], [750, 650], 60]), { id: box } = await call('add_pillar', { type: 'gypsum_box', point: at(799, 459.7), width: 40, height: 40 });
  const revision = async () => (await call('get_overview')).revision, corners = () => page.evaluate(() => Object.values(ROOMS2).flatMap(({ edges }) => edges.map(({ p1 }) => Math.round(p1.x))));
  const save = async () => {
    await page.evaluate(() => localProject.schedule());
    await saved(page);
  };
  // A step remembers its sheet, and the editor builds the rooms only on the sheet of new walls.
  await call('add_items', { sheet: 'init', items: [{ name: 'electric_shield_old', ...at(300, 212) }] });
  const was = await revision();
  assert((await corners()).includes(779));
  await call('delete_objects', { collection: 'pillars', ids: [box] });
  const without = await revision();
  assert(!(await corners()).includes(779));
  for (const [direction, expected] of [['undo', was], ['redo', without], ['undo', was]]) {
    await call('history', { direction });
    assert.equal(await revision(), expected, direction);
    await save();
    assert.equal(await revision(), expected, `the save after ${direction}`);
  }
  for (const sheet of ['init', 'break_walls']) {
    await call('show_sheet', { sheet });
    await save();
    await page.reload();
    await connected(page);
    assert.equal((await call('get_overview')).sheet, sheet);
    assert.equal(await revision(), was, `a reload on ${sheet}`);
    await save();
    assert.equal(await revision(), was, `the save after a reload on ${sheet}`);
  }
  await erase(wall);
});

test('a step on another sheet is read as it was saved', async () => {
  // Of this wall two pieces stay, and only the sheets after the demolition have them. A new wall ends at one of them.
  const [wall] = await add('existing', [[250, 600], [500, 600]]), { id: note } = await call('add_note', { text: 'a', point: at(300, 300) });
  await call('demolish', { section: { wall, from: 100, to: 200 } });
  await add('new', [[320, 600], [320, 700]]);
  const state = () => page.evaluate(() => {
    const walls = Object.values(WALLS);
    return [plan, plans, walls.filter(({ child }) => child).length, walls.filter(({ archive }) => archive).length, agentBridge.revisionOf(agentBridge.copy())];
  });
  const pieces = new Set();
  for (const [from, to] of [['break_walls', 'sockets'], ['sockets', 'init'], ['init', 'create_walls'], ['light', 'break_walls']]) {
    const steps = [];
    for (const sheet of [from, to]) {
      await call('show_sheet', { sheet });
      await change(note, { text: `${from} ${to} ${sheet}` }, 'comments');
      steps.push(await state());
      pieces.add(steps.at(-1).slice(1, 4).join());
    }
    for (const [direction, expected] of [['undo', steps[0]], ['redo', steps[1]], ['undo', steps[0]]]) {
      await call('history', { direction });
      assert.deepEqual(await state(), expected, `${direction} between ${from} and ${to}`);
      await page.evaluate(() => agentBridge.drawWithRooms()); // what every save does
      assert.deepEqual(await state(), expected, `the save after ${direction} between ${from} and ${to}`);
    }
  }
  assert.deepEqual([...pieces].sort(), ['ab,0,0', 'cd,2,1']);
});
