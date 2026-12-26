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

test('a hidden sheet of furniture leaves the devices that stay on the elevation', async () => {
  await page.evaluate(() => {
    visibility.furniture = 0;
    layers.prs_dimensions.clear();
    Object.values(ROOMS2).find(({ polygon }) => polygon).prs_draw();
    visibility.furniture = 1;
  });
  assert.deepEqual((await drawn()).sort(), ['0', '0', '0', '395', '435', '95', '95']);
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
