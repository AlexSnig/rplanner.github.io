// Distances from the left corner on the wall elevations, see files/js/v2/wall-elevations.js.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, startEditor } from './harness.mjs';

const editor = await startEditor(), { call } = editor;
after(editor.close);
const page = await editor.openPage();

// The room is 700 x 500 by the axes of its walls, the walls are 10 thick: from inside it is 205–895 by 205–695.
await editor.addRoom(200, 200, 900, 700);
const add = async (name, x, y) => (await call('add_items', { items: [{ name, ...at(x, y) }] })).ids[0];
const placed = {
  east: await add('socket', 885, 300), south: await add('socket', 500, 690), west: await add('electric_shield', 215, 500),
  north: await add('light_switch', 300, 215), lamp: await add('bra', 600, 215), box: await add('electric_box_wall', 885, 640),
};
await call('update_objects', { collection: 'items', changes: [{ id: placed.box, set: { over_floor: { value: 240 } } }] });

const survey = async () => {
  const { rooms: [{ walls }] } = await call('get_wall_elevations');
  return Object.fromEntries(walls.flatMap(({ length, devices }) => devices.map(({ id, from_left, height }) => [id, [length, from_left, height]])));
};
// The numbers under the walls stand below everything else that is written on an elevation.
const drawn = () => page.evaluate(() => {
  const texts = [...layers.prs_dimensions.node.querySelectorAll('text')].map(node => ({ text: node.textContent, y: +node.getAttribute('y') || node.getBBox().y }));
  const lowest = Math.max(...texts.map(({ y }) => y));
  return texts.filter(({ y }) => lowest - y < 12).map(({ text }) => text);
});

test('every device is measured from the corner on the left of someone who faces the wall', async () => {
  assert.deepEqual(await survey(), {
    [placed.east]: [490, 95, 30], //    300 - 205: facing east, north is on the left
    [placed.box]: [490, 435, 240], //   640 - 205
    [placed.south]: [690, 395, 30], //  895 - 500: facing south, east is on the left. The right corner is nearer
    [placed.west]: [490, 195, 120], //  695 - 500
    [placed.north]: [690, 95, 90], //   300 - 205
    [placed.lamp]: [690, 395, 140], //  600 - 205
  });
});

test('reading the elevations changes nothing in the project', async () => {
  const { revision } = await call('get_overview');
  assert.equal((await call('get_wall_elevations')).revision, revision);
  assert.equal((await call('get_overview')).revision, revision);
});

test('an elevation shows the same numbers on the screen, with "0" at each corner', async () => {
  await call('show_sheet', { sheet: 'projections' });
  await page.evaluate(() => {
    const room = Object.values(ROOMS2).find(({ polygon }) => polygon);
    room.prs_get();
    room.prs_draw();
  });
  assert.deepEqual((await drawn()).sort(), ['0', '0', '0', '0', '195', '395', '395', '435', '95', '95']);
  assert.equal(await page.evaluate(() => layers.prs_sockets.node.querySelectorAll('circle').length), 1, 'the junction box');
});

test('boards and lamps stay when the furniture is hidden, and keep their numbers when the sockets are', async () => {
  const wardrobe = await add('ward', 700, 665);
  const seen = hidden => page.evaluate(hidden => {
    const room = Object.values(ROOMS2).find(({ polygon }) => polygon);
    for (const name of ['prs', 'prs_dimensions', 'prs_sockets']) layers[name].clear();
    if (hidden) visibility[hidden] = 0;
    room.prs_get();
    room.prs_draw();
    if (hidden) visibility[hidden] = 1;
    return [layers.prs.node.querySelectorAll('g').length, layers.prs_sockets.node.querySelectorAll('g, circle').length];
  }, hidden);
  await call('show_sheet', { sheet: 'projections' });
  const [everything, sockets] = await seen(), numbers = (await drawn()).sort();
  const [electric, same] = await seen('furniture');
  assert(electric < everything, 'the wardrobe is hidden');
  assert.equal(same, sockets);
  assert.deepEqual((await drawn()).sort(), numbers);
  assert.equal(electric, 2, 'the board and the lamp');
  assert.deepEqual(await seen('sockets'), [everything, 0]);
  assert.deepEqual((await drawn()).sort(), ['0', '0', '195', '395']);
  await call('delete_objects', { collection: 'items', ids: [wardrobe] });
});

test('the numbers are in the PDF of the plan', async () => {
  await page.evaluate(() => {
    window.printed = [];
    jsPDF.API.events.push(['initialized', function() { const write = this.text; this.text = function(...args) { printed.push(String(args[2])); return write.apply(this, args); }; }]);
  });
  await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.locator('#save_pdf').click()]);
  const printed = await page.evaluate(() => window.printed.slice(window.printed.findIndex(text => text.startsWith('Розгортки стін'))));
  for (const text of ['0', '95', '195', '395', '435']) assert(printed.includes(text), text);
});

test('numbers of close devices do not overlap, and a column up to the ceiling starts a new wall', async () => {
  await call('add_pillar', { point: at(500, 675), width: 40, height: 40 }); // 480–520, the south wall is divided
  const [close, last, beyond] = [await add('socket', 885, 314), await add('socket', 893, 685), await add('socket', 300, 690)];
  const found = await survey();
  assert.deepEqual([found[close], found[last], found[beyond]], [[490, 109, 30], [490, 480, 30], [275, 180, 30]]); // 480 - 205 long, 480 - 300
  await call('show_sheet', { sheet: 'projections' });
  const places = await page.evaluate(() => {
    const room = Object.values(ROOMS2).find(({ polygon }) => polygon);
    room.prs_get();
    room.prs_draw();
    // On the screen, turned text included. The numbers start at the same height, under everything else.
    const texts = [...layers.prs_dimensions.node.querySelectorAll('text')].map(node => ({ text: node.textContent, ...node.getBoundingClientRect().toJSON() }));
    const zeros = texts.filter(({ text }) => text === '0'), line = Math.max(...zeros.map(({ top }) => top));
    return texts.filter(({ bottom, top }) => top > line - 3 && bottom > line).map(({ text, left, right }) => ({ text, left, right })).sort((a, b) => a.left - b.left);
  });
  // Walls from the east one: the socket that stood at 500 is inside the column now.
  assert.deepEqual(places.map(({ text }) => text), ['0', '95', '109', '435', '480', '0', '180', '0', '195', '0', '95', '395']);
  places.reduce((before, one) => { assert(one.left >= before.right, `${before.text} and ${one.text}`); return one; });
});

test('a box belongs to the face it is fixed to, and panels without a front view are measured too', async () => {
  // Two rooms with a partition of 6 cm between them: from inside the upper one is 205–895 by 1005–1497, the lower one by 1503–1995.
  await editor.addRoom(200, 1000, 900, 2000);
  await call('add_walls', { walls: [{ p1: at(200, 1500), p2: at(900, 1500), depth: 6 }] });
  const box = await add('electric_box_wall', 500, 1492), corner = await add('electric_box_wall', 209, 1492), bonding = await add('electric_kup', 600, 1508);
  const alarm = await add('alarm_panel', 500, 1015), leakage = await add('water_leakage_panel', 300, 1508);
  const { rooms } = await call('get_wall_elevations');
  const seen = id => rooms.flatMap(({ walls }) => walls).flatMap(({ length, devices }) => devices.filter(device => device.id === id).map(({ from_left, height }) => [length, from_left, height]));
  assert.deepEqual([box, corner, bonding, alarm, leakage].map(seen), [
    [[690, 395, 30]], //  895 - 500: the upper room faces the partition to the south
    [[492, 5, 30]], //    1497 - 1492: in the corner the editor fixed it to the west wall, so the partition does not show it
    [[690, 395, 120]], // 600 - 205: the lower room faces it to the north
    [[690, 295, 150]], // 500 - 205
    [[690, 95, 80]], //   300 - 205
  ]);
});

test('a short wall takes its numbers in several rows, and millimetres keep close devices apart', async () => {
  await call('add_pillar', { point: at(875, 1070), width: 40, height: 40 }); // leaves 45 cm of the east wall, 1005–1050: room for three numbers in a row
  for (const [i, name] of ['socket', 'light_switch', 'electric_box_wall', 'alarm_panel'].entries()) await add(name, 885, 1024 + 3 * i);
  await add('socket', 215, 1894.6);
  await add('light_switch', 215, 1894.9);
  await call('show_sheet', { sheet: 'projections' });
  const draw = unit => page.evaluate(unit => {
    const before = units, room = Object.values(ROOMS2).filter(({ polygon }) => polygon);
    units = unit;
    try {
      return room.map(room => {
        for (const name of ['prs', 'prs_signs', 'prs_dimensions', 'prs_sockets', 'prs_additions']) layers[name].clear();
        room.prs_get();
        room.prs_draw();
        return [...layers.prs_dimensions.node.querySelectorAll('text')].filter(node => !/matrix\(1,/.test(node.getAttribute('transform') || ''))
          .map(node => ({ text: node.textContent, ...node.getBoundingClientRect().toJSON() }));
      });
    } finally {
      units = before;
    }
  }, unit);
  const found = await draw('cm'), short = found.find(texts => texts.some(({ text }) => text === '19')), start = short.findIndex(({ text }, i) => text === '0' && short[i + 1]?.text === '19');
  const close = short.slice(start, start + 5);
  assert.deepEqual(close.map(({ text }) => text), ['0', '19', '22', '25', '28']);
  for (const [i, one] of close.entries()) {
    for (const other of close.slice(i + 1)) assert(one.right <= other.left || other.right <= one.left || one.bottom <= other.top || other.bottom <= one.top, `${one.text} and ${other.text}`);
  }
  const texts = (await draw('mm')).flat().map(({ text }) => text);
  assert(texts.includes('1001') && texts.includes('1004'), texts.join(' '));
});

test('a box on a casing of plasterboard is shown like the socket beside it, and a fan is measured', async () => {
  await editor.addRoom(1200, 200, 1900, 700);
  const { id } = await call('add_pillar', { type: 'gypsum_box', point: at(1550, 215), width: 100, height: 20 }); // 1500–1600 by 205–225
  await call('update_objects', { collection: 'pillars', changes: [{ id, set: { total_height: 120 } }] });
  assert.equal(await page.evaluate(id => PILLARS[id].role_, id), 'gypsum_sm');
  const [socket, box, fan] = [await add('socket', 1530, 232), await add('electric_box_wall', 1570, 230), await add('fan_wall', 1300, 215)];
  const { rooms } = await call('get_wall_elevations');
  const seen = id => rooms.flatMap(({ walls }) => walls).flatMap(({ length, devices }) => devices.filter(device => device.id === id).map(({ from_left }) => [length, from_left]));
  assert.deepEqual([socket, box, fan].map(seen), [[[690, 325]], [[690, 365]], [[690, 95]]]); // from 1205, facing north
});
