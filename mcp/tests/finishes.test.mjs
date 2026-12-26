// Partitions, demolition, regions of a room and their finishes.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, startEditor } from './harness.mjs';

const editor = await startEditor();
const { call } = editor;
after(editor.close);
await editor.openPage();
const walls = await editor.addRoom(200, 200, 600, 500);

test('finishes, regions, new partitions and demolition', async () => {
  const { ids: [partition] } = await call('add_walls', { stage: 'new', type: 'wall_create_glass', walls: [{ p1: at(400, 200), p2: at(400, 500) }] });
  const { objects } = await call('list_objects', { collection: 'walls' });
  const glass = objects.find(wall => wall.id === partition);
  assert.deepEqual([glass.sheet, glass.material, glass.p1.y, glass.p2.y], ['create_walls', 'glass', 205, 495], 'ends stop at the wall faces');
  const { rooms } = await call('get_overview');
  assert.equal(rooms.length, 2, 'a wall ending on another wall closes a room');
  const room = rooms.find(({ points }) => points.every(({ x }) => x > 390)).id;
  const state = async () => (await call('get_overview')).rooms.find(({ id }) => id === room).finishes;

  await assert.rejects(call('add_items', { items: [{ name: 'laminate', ...at(500, 350) }] }), /set_finish/);
  const { types } = await call('search_catalog', { query: 'ламинат', kind: 'finish' });
  assert(types.some(({ name, command }) => name === 'laminate' && command === 'set_finish'));
  const { regions, id: divider } = await call('divide_room', { room, sheet: 'floor', path: [at(410, 350), at(590, 350)] });
  assert.equal(regions.length, 2);
  await call('set_finish', { room, type: 'laminate' });
  await call('set_finish', { room, type: 'floor_tile', at: regions[0].at, width: 30, height: 30 });
  assert.deepEqual((await state()).floor.map(({ type }) => type).sort(), ['floor_tile', 'laminate']);
  await call('set_finish', { room, type: 'paint_wall' });
  await call('set_finish', { room, type: 'wall_tile', walls: [walls[1]] });
  const { walls_faces_m: faces } = await state();
  assert(faces.paint_wall > 0 && faces.wall_tile > 2);
  await assert.rejects(call('set_finish', { room, type: 'paint_wall', walls: [walls[3]] }), /no face in this room/);
  // Each region of a divided ceiling is judged by itself: one at the top wall, one at the bottom wall.
  const { regions: ceilings, id: ceilingDivider } = await call('divide_room', { room, sheet: 'ceiling', path: [at(410, 350), at(590, 350)] });
  const [top, bottom] = ceilings.map(region => region.at).sort((a, b) => a.y - b.y);
  for (const [plain, suspended, good, bad] of [[top, bottom, walls[2], walls[0]], [bottom, top, walls[0], walls[2]]]) {
    await call('set_finish', { room, type: 'stretch_ceiling', at: suspended });
    await assert.rejects(call('add_ceiling_niche', { room, wall: bad }), /set_finish first/);
    await call('add_ceiling_niche', { room, wall: good });
    await call('set_finish', { room, type: 'paint_ceiling', at: plain });
    await assert.rejects(call('add_ceiling_niche', { room, wall: bad }), /painted/);
    await call('remove_finish', { room, sheet: 'ceiling' });
  }
  await call('delete_objects', { collection: 'room_dividers', ids: [ceilingDivider] });
  await call('set_finish', { room, type: 'stretch_ceiling' });
  await call('add_ceiling_niche', { room, wall: walls[1] });
  const { id: beam } = await call('add_beam', { type: 'ceiling_rigel', p1: at(420, 300), p2: at(580, 300) });
  assert((await call('get_quantities')).finishes.some(entry => entry.room === room && entry.ceiling[0].area_m2 > 4));
  await call('delete_objects', { collection: 'ceiling_beams', ids: [beam] });
  await call('remove_finish', { room, sheet: 'walls', walls: [walls[1]] });
  assert.equal((await state()).walls_faces_m.wall_tile, undefined);
  await call('remove_finish', { room, sheet: 'floor' });
  assert.equal((await state()).floor, undefined);
  await call('delete_objects', { collection: 'room_dividers', ids: [divider] });

  await call('demolish', { section: { wall: walls[1], from: 200, to: 260 } });
  await assert.rejects(call('demolish', { section: { wall: walls[1], from: 250, to: 270 } }), /already marked/);
  await call('demolish', { section: { wall: walls[1], from: 200, to: 260 }, undo: true });
  await call('demolish', { walls: [walls[1]] });
  assert.equal((await call('list_objects', { collection: 'walls' })).objects.find(({ id }) => id === walls[1]).demolished, true);
  await call('demolish', { walls: [walls[1]], undo: true });
  await assert.rejects(call('demolish', { walls: [partition] }), /delete_objects/);
  await call('delete_objects', { collection: 'walls', ids: [partition] });
});
