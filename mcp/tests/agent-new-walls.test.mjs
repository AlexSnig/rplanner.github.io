// New walls next to those that are there: they do not lie on each other, cut nothing off, and tell which devices they cover.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, startEditor } from './harness.mjs';

const editor = await startEditor(), { call, refused } = editor;
after(editor.close);
let page, walls;
const place = async (name, x, y, more) => (await call('add_items', { items: [{ name, ...at(x, y), ...more }] })).ids[0];
const record = async (id, collection = 'items') => (await call('get_objects', { collection, ids: [id] })).objects[0];
const change = changes => call('update_objects', { collection: 'walls', changes: Object.entries(changes).map(([i, set]) => ({ id: walls[i] ?? i, set })) });
const erase = (collection, ...ids) => call('delete_objects', { collection, ids });
const back = async () => { await call('history', { direction: 'undo' }); await call('get_overview'); };

before(async () => {
  page = await editor.openPage();
  walls = await editor.addRoom(200, 200, 900, 700);
});

test('there is one wall in one place', async () => {
  const add = (stage, ...some) => call('add_walls', { stage, walls: some.map(([p1, p2]) => ({ p1: at(...p1), p2: at(...p2) })) }), one = [[300, 600], [500, 600]], back_to_front = [one[1], one[0]];
  const { ids: [old] } = await add('existing', one);
  for (const [stage, wall] of [['existing', one], ['new', one], ['new', back_to_front]]) await refused(() => add(stage, wall), new RegExp(`new wall 1 and wall "${old}" would lie on each other`));
  await refused(() => add('new', [[300, 500], [500, 500]], [[300, 500], [500, 500]]), /new wall 1 and new wall 2 would lie on each other for 200 cm. Pass one wall/);
  // A demolished wall can be built again, and so can a demolished part of one.
  await call('demolish', { walls: [old] });
  const { ids: [again] } = await add('new', one);
  await refused(() => add('new', one), new RegExp(`wall "${again}" would lie on each other for 200 cm`));
  await erase('walls', again);
  await call('demolish', { walls: [old], undo: true });
  await call('demolish', { section: { wall: old, from: 50, to: 120 } });
  await refused(() => add('new', one), new RegExp(`wall "${old}" would lie on each other for 130 cm`)); // what is left of it
  const { ids: [part] } = await add('new', [[350, 600], [420, 600]]);
  await erase('walls', part, old);
  // No matter in which order they come: the end on the centre line of a wall is moved to its face.
  const host = [[600, 300], [600, 650]], near = [[605, 450], [800, 450]], far = [[600, 450], [800, 450]];
  for (const some of [[near, far, host], [host, near, far], [far, host, near]]) await refused(() => add('new', ...some), /new wall \d and new wall \d would lie on each other for 195 cm/);
  const { ids } = await add('new', host, near);
  await refused(() => add('new', far), new RegExp(`wall "${ids[1]}" would lie on each other for 195 cm`));
  await refused(() => add('new', [[700, 450], [870, 450]]), /would lie on each other for 100 cm/);
  await refused(() => add('new', [[650, 450], [700, 450]]), /would lie on each other for 50 cm/);
  // Only the stretch where they are side by side counts, and the far end of the longer one is 2 cm away.
  const { ids: [short] } = await add('new', [[250, 560], [350, 560]]);
  await refused(() => add('new', [[250, 560], [580, 562]]), new RegExp(`wall "${short}" would lie on each other`));
  await erase('walls', short);
  // In one line the thickness of the thinner wall counts.
  const { ids: [wide] } = await call('add_walls', { stage: 'new', walls: [{ p1: at(300, 560), p2: at(500, 560), depth: 40 }] });
  await refused(() => add('new', [[470, 560], [600, 560]]), new RegExp(`wall "${wide}" would lie on each other for 30 cm`));
  await erase('walls', wide);
  // It does not matter which of the two comes first, also at the very limit.
  for (const [one, two] of [[[[250, 560], [350, 560]], [[250, 560], [750, 565]]], [[[250, 560], [350, 560]], [[250, 560], [750, 564.9]]]]) for (const [wall, other] of [[one, two], [two, one]]) {
    const { ids: [there] } = await add('new', wall);
    await refused(() => add('new', other), new RegExp(`wall "${there}" would lie on each other`));
    await erase('walls', there);
  }
  // Nor does a nearly parallel wall cut off a part of the one that is there.
  const { ids: [whole] } = await add('new', [[300, 560], [580, 560]]);
  await refused(() => add('new', [[290, 560], [350, 560.9]]), new RegExp(`wall "${whole}" would lie on each other`));
  await refused(() => add('new', [[290, 562], [308, 562.9]]), new RegExp(`The end of wall "${whole}" is inside new wall 1, and they meet at too sharp an angle`));
  await refused(() => add('new', [[290, 560], [570, 566]]), new RegExp(`wall "${whole}" would lie on each other for 2\\d\\d`));
  await refused(() => add('new', [[300, 561], [580, 561]]), new RegExp(`wall "${whole}" would lie on each other for 280 cm`)); // one centimetre aside
  assert.deepEqual((({ p1, p2 }) => [p1.x, p2.x])(await record(whole, 'walls')), [300, 580]);
  // A wall cannot be moved onto another one either.
  const { ids: [aside] } = await add('new', [[300, 600], [500, 600]]);
  await refused(() => change({ [aside]: { p1: at(300, 560), p2: at(500, 560) } }), new RegExp(`Wall "${aside}" would lie on wall "${whole}" for 200 cm`));
  await change({ [aside]: { p1: at(300, 580), p2: at(500, 580) } });
  await erase('walls', whole, aside);
  // Beside it, or where it ends, there is room.
  const { ids: more } = await add('new', [[800, 450], [870, 450]], [[650, 460], [750, 460]]);
  await erase('walls', ...more, ...ids);
});

test('a new wall leaves the older ones and their openings where they are', async () => {
  const add = async (wall, depth = 10, stage = 'new') => call('add_walls', { stage, walls: [{ p1: at(...wall[0]), p2: at(...wall[1]), depth }] });
  const ends = async id => (({ p1, p2 }) => [p1, p2].map(p => [p.x, p.y].map(v => Math.round(v * 100) / 100)))(await record(id, 'walls'));
  const holeOf = async id => { const [hole] = Object.values((await record(id, 'walls')).holes); return [hole.p1d, hole.pc.x].map(v => Math.round(v * 100) / 100); };
  // The door stays when the first or the second end of its wall is cut at the face of the new one.
  for (const [wall, x, cut] of [[[[300, 450], [600, 450]], 300, [[305, 450], [600, 450]]], [[[600, 450], [300, 450]], 300, [[600, 450], [305, 450]]]]) {
    const { ids: [old] } = await add(wall);
    await call('add_opening', { wall: old, type: 'door', distance: 150, width: 80 });
    const [, centre] = await holeOf(old), { ids: [cross] } = await add([[x, 350], [x, 550]]);
    assert.deepEqual(await ends(old), cut);
    const [p1d, now] = await holeOf(old);
    assert.equal(now, centre);
    assert.equal(p1d, wall[0][0] === 300 ? 145 : 150);
    await erase('walls', cross, old);
  }
  // A door too close to that end has no room any more, and a wall hardly longer than the other one is thick would vanish.
  const { ids: [narrow] } = await add([[300, 450], [600, 450]]);
  await call('add_opening', { wall: narrow, type: 'door', distance: 42, width: 80 });
  await refused(() => add([[300, 350], [300, 550]]), /does not fit into its 295 cm wall/);
  await erase('walls', narrow);
  const { ids: [stub] } = await add([[300, 450], [322, 450]]);
  await refused(() => add([[300, 350], [300, 550]], 40), new RegExp(`Nothing would be left of wall "${stub}"`));
  assert.deepEqual(await ends(stub), [[300, 450], [322, 450]]);
  await erase('walls', stub);
  const { ids: [thick] } = await add([[300, 350], [300, 550]], 40);
  await refused(() => add([[300, 450], [322, 450]]), /Nothing would be left of new wall 1/);
  await erase('walls', thick);
  // What is demolished neither moves nor stops a new wall.
  const { ids: [gone] } = await add([[300, 450], [600, 450]], 10, 'existing');
  await call('demolish', { walls: [gone] });
  const { ids: free } = await add([[300, 350], [300, 550]]), { ids: [through] } = await add([[450, 450], [450, 600]]);
  assert.deepEqual([await ends(gone), await ends(through)], [[[300, 450], [600, 450]], [[450, 450], [450, 600]]]);
  await erase('walls', ...free, through);
  await call('demolish', { walls: [gone], undo: true });
  await call('demolish', { section: { wall: gone, from: 100, to: 200 } });
  const { ids: [inGap] } = await add([[450, 450], [450, 600]]), { ids: [onRest] } = await add([[350, 450], [350, 600]]);
  assert.deepEqual([await ends(inGap), await ends(onRest)], [[[450, 450], [450, 600]], [[350, 455], [350, 600]]]);
  await refused(() => add([[300, 350], [300, 550]]), new RegExp(`The end of wall "${gone}", which is demolished in part, would be inside new wall 1`));
  await erase('walls', inGap, onRest);
  // A moved wall is compared by what is left of it.
  const { ids: [beside] } = await add([[320, 500], [380, 500]]);
  await refused(() => change({ [gone]: { p1: at(300, 500), p2: at(600, 500) } }), new RegExp(`"${beside}" for 60 cm`));
  await erase('walls', beside, gone);
  // The place of a demolished door can be closed.
  const { ids: [doored] } = await add([[300, 450], [600, 450]], 10, 'existing'), { id: door } = await call('add_opening', { wall: doored, type: 'door', distance: 150, width: 80 });
  await call('demolish', { openings: [door] });
  const { ids: [closing] } = await add([[410, 450], [490, 450]]);
  await refused(() => add([[380, 450], [490, 450]]), /would lie on each other/);
  // Then neither can the door or the wall come back there, nor can the hole go elsewhere.
  const onIt = new RegExp(`"${closing}" for 80 cm`);
  await refused(() => call('demolish', { openings: [door], undo: true }), onIt);
  await refused(() => call('demolish', { walls: [doored], undo: true }), onIt);
  await refused(() => erase('openings', door), onIt);
  await refused(() => change({ [doored]: { holes: { [door]: { p1d: 240 } } } }), onIt);
  await erase('walls', closing);
  // Marks that lie on each other: the core keeps the piece between the middles of the two. Such a plan can only come from the user.
  await refused(() => call('demolish', { section: { wall: doored, from: 70, to: 140 } }), /as it is marked for demolition: 30 cm would stay or disappear/);
  await page.evaluate(id => {
    const document = agentBridge.copy();
    document.walls[id].sectors = { mark: { id: 'mark', p1d: 105, width: 70 } };
    agentBridge.restore(document);
    project.localSave();
  }, doored);
  await call('get_overview');
  await refused(() => add([[370, 450], [490, 450]]), new RegExp(`wall "${doored}" would lie on each other for 30 cm`));
  await erase('walls', doored);
  // The core would take out the whole wall for a very narrow mark, and the rest of the wall round a door that is not of the original plan.
  const { ids: [marked] } = await add([[300, 450], [600, 450]], 10, 'existing');
  await refused(() => call('demolish', { section: { wall: marked, from: 100, to: 101 } }), /as it is marked for demolition: 299 cm would stay or disappear/);
  await call('demolish', { section: { wall: marked, from: 100, to: 102 } });
  await erase('walls', marked);
  const { ids: [new_wall] } = await add([[300, 450], [600, 450]]), { id: newDoor } = await call('add_opening', { wall: new_wall, type: 'door', distance: 150, width: 80 });
  await refused(() => call('demolish', { openings: [newDoor] }), /is new. Use delete_objects/);
  await erase('walls', new_wall);
  // A thick wall does not come back over the thin one in its doorway.
  const { ids: [thickOne] } = await add([[300, 450], [600, 450]], 80, 'existing'), { id: wide } = await call('add_opening', { wall: thickOne, type: 'door', distance: 150, width: 80 });
  await call('demolish', { openings: [wide] });
  const { ids: [thin] } = await add([[410, 450], [490, 450]]);
  await refused(() => call('demolish', { openings: [wide], undo: true }), new RegExp(`"${thin}" for 80 cm`));
  await refused(() => erase('openings', wide), new RegExp(`"${thin}" for 80 cm`));
  await erase('walls', thin, thickOne);
  // An end that is demolished is not inside a new wall any more.
  const { ids: [short] } = await add([[300, 450], [600, 450]], 10, 'existing');
  await call('demolish', { section: { wall: short, from: 0, to: 100 } });
  const { ids: [instead] } = await add([[300, 350], [300, 550]]);
  assert.deepEqual([await ends(short), await ends(instead)], [[[300, 450], [600, 450]], [[300, 350], [300, 550]]]);
  await erase('walls', instead, short);
  // Nothing is cut where the face of the new wall ends before.
  const { ids: [slanting] } = await add([[300, 450], [600, 550]]);
  await refused(() => add([[250, 450], [325, 450]], 40), /too near its end to be joined/);
  assert.deepEqual(await ends(slanting), [[300, 450], [600, 550]]);
  // Nor when another wall makes the new one shorter afterwards.
  const { ids: [second] } = await add([[220, 400], [580, 520]], 20);
  for (const more of [[[250, 450], [370, 450]], [[370, 450], [250, 450]]]) await refused(() => add(more, 40), /to be joined|where .* does not reach|would lie on each other/);
  assert.deepEqual([await ends(slanting), await ends(second)], [[[300, 450], [600, 550]], [[220, 400], [580, 520]]]);
  await erase('walls', slanting, second);
  // A thicker wall reaches the one beside it. Walls that cross a little may stay so, but not come nearer.
  const { ids: [one, two] } = await call('add_walls', { stage: 'new', walls: [450, 465].map(y => ({ p1: at(300, y), p2: at(600, y) })) });
  await refused(() => change({ [one]: { depth: 40 } }), new RegExp(`"${one}" would lie on wall "${two}" for 300 cm`));
  await erase('walls', one, two);
});

test('marks of demolition stay what they are when the wall or another mark changes', async () => {
  const wall = async (p1, p2, depth = 10, stage = 'existing') => (await call('add_walls', { stage, walls: [{ p1: at(...p1), p2: at(...p2), depth }] })).ids[0];
  const door = async (id, distance) => (await call('add_opening', { wall: id, type: 'door', distance, width: 80 })).id, section = (id, from, to) => call('demolish', { section: { wall: id, from, to } });
  const differs = /as it is marked for demolition: [\d.]+ cm would stay or disappear/;
  // A narrow mark at the end is safe only next to the demolished door, another one only as long as the wall is not turned.
  const first = await wall([300, 450], [600, 450]), near = await door(first, 41);
  await call('demolish', { openings: [near] });
  await section(first, 0, 1);
  await refused(() => call('demolish', { openings: [near], undo: true }), differs);
  await erase('walls', first);
  const turned = await wall([300, 450], [600, 450]);
  await section(turned, 100, 101.2);
  await refused(() => change({ [turned]: { p2: at(512, 662) } }), differs);
  await erase('walls', turned);
  // A door that is moved onto a section, and a wall that ends inside of one.
  const marked = await wall([300, 450], [600, 450]), moved = await door(marked, 230);
  await call('demolish', { openings: [moved] });
  await section(marked, 70, 140);
  await refused(() => change({ [marked]: { holes: { [moved]: { p1d: 150 } } } }), differs);
  await erase('walls', marked);
  const long = await wall([300, 450], [600, 450]);
  await section(long, 170, 230);
  await refused(() => change({ [long]: { p2: at(490, 450) } }), /as it is marked|would delete demolished sections/);
  await erase('walls', long);
  // At its very end a wall may lose 2 cm.
  const short = await wall([300, 450], [600, 450]);
  await section(short, 0, 2);
  await erase('walls', short);
  // In a corner the core takes out what is left between the mark and the other wall.
  const { ids: corner } = await call('add_walls', { stage: 'existing', walls: [{ p1: at(300, 450), p2: at(600, 450), depth: 10 }, { p1: at(300, 450), p2: at(300, 650), depth: 40 }] });
  await refused(() => call('demolish', { walls: [corner[1]], section: { wall: corner[0], from: 20, to: 100 } }), differs);
  await call('demolish', { walls: [corner[1]], section: { wall: corner[0], from: 0, to: 100 } });
  await erase('walls', ...corner);
  // As long as the other wall stands, that end is inside of it and is not missed. What is marked may begin at its face.
  const { ids: standing } = await call('add_walls', { stage: 'existing', walls: [{ p1: at(300, 450), p2: at(600, 450), depth: 10 }, { p1: at(300, 450), p2: at(300, 650), depth: 40 }] });
  await section(standing[0], 20, 100);
  await erase('walls', ...standing);
  // What was built in the gap is in the way, however short or thin it is.
  const thick = await wall([300, 450], [600, 450], 40);
  await section(thick, 100, 130);
  const inside = await wall([400, 450], [430, 450], 30, 'new');
  await refused(() => call('demolish', { section: { wall: thick, from: 100, to: 130 }, undo: true }), new RegExp(`"${inside}" for 30 cm`));
  await erase('walls', inside, thick);
});

test('two new walls do not cut the same end one after the other', async () => {
  const { ids: older } = await call('add_walls', { stage: 'new', walls: [{ p1: at(300, 450), p2: at(600, 550) }] });
  await call('add_walls', { stage: 'new', walls: [{ p1: at(220, 400), p2: at(580, 520), depth: 20 }] }).then(({ ids }) => older.push(...ids));
  const was = await record(older[0], 'walls');
  await refused(() => call('add_walls', { stage: 'new', walls: [{ p1: at(250, 450), p2: at(370, 450), depth: 40 }, { p1: at(360, 460), p2: at(360, 600) }] }), /cut the same end|does not reach|to be joined|lie on each other/);
  const now = await record(older[0], 'walls');
  assert.deepEqual([now.p1.x, now.p1.y], [was.p1.x, was.p1.y]);
  await erase('walls', ...older);
});

test('the way a room turns at its corners is no part of the revision', async () => {
  // Next to a slanting wall the core works it out in another way with every drawing.
  const [was, now] = await page.evaluate(() => {
    const document = agentBridge.copy(), [room] = Object.values(document.rooms2), was = agentBridge.revisionOf(document);
    room.corners = room.corners.map(side => side === 'l' ? 'r' : 'l').slice(1);
    return [was, agentBridge.revisionOf(document)];
  });
  assert.equal(now, was);
});

test('a new wall tells which devices it covers', async () => {
  const socket = await place('socket', 400, 212), far = await place('socket', 600, 212);
  for (const [x, isCovered] of [[409, true], [400, true], [420, false]]) {
    const { notices = [] } = await call('add_walls', { stage: 'new', walls: [{ p1: at(x, 200), p2: at(x, 695) }] });
    assert.deepEqual(notices.filter(text => text.includes('covers these devices')).map(text => [text.includes(socket), text.includes(far)]), isCovered ? [[true, false]] : [], `${x}: ${notices}`);
    await back(); // the room is whole again and keeps its name
  }
  // An older wall that comes nearer or gets thicker may not cover one, and a box tells it like a new wall.
  const { ids: [partition] } = await call('add_walls', { stage: 'new', walls: [{ p1: at(420, 205), p2: at(420, 695) }] });
  await refused(() => change({ [partition]: { depth: 30 } }), new RegExp(`"${socket}".*go through it`));
  await refused(() => change({ [partition]: { p1: at(409, 205), p2: at(409, 695) } }), new RegExp(`"${socket}".*go through it`));
  await back();
  const { notices = [] } = await call('add_pillar', { type: 'gypsum_box', point: at(425, 225), width: 40, height: 40 });
  assert.match(notices.join(), new RegExp(`covers these devices or a part of them: ${socket.replaceAll('|', '\\|')}\\.`));
  await back();
  await erase('items', socket, far);
});
