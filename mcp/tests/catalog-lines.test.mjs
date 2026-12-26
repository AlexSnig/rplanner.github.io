// Every opening and every line type of the catalogue can be drawn.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, startEditor } from './harness.mjs';

const editor = await startEditor();
const { call } = editor;
after(editor.close);
await editor.openPage();
const walls = await editor.addRoom(200, 200, 600, 500);
const names = async kind => (await call('search_catalog', { kind, limit: 200 })).types.map(({ name }) => name);

test('every opening', async () => {
  for (const type of await names('opening')) {
    const { id } = await call('add_opening', { wall: walls[3], type, distance: 150, width: type === 'ventilation_hole' ? 20 : 200 });
    await call('delete_objects', { collection: 'openings', ids: [id] });
  }
});

test('every line', async () => {
  const types = (await names('line')).filter(type => type !== 'cable');
  assert.equal(types.filter(type => type.startsWith('wire_')).length, 24);
  for (const type of types) {
    const { created } = await call('connect', { type, path: [at(300, 280), at(420, 280)] });
    assert.equal(Object.values(created).flat().length, 1, type);
    await call('history', { direction: 'undo' });
  }
});
