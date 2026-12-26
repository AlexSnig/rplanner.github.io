// Every door, window and hole of the catalogue fits into a wall.
import { after, test } from 'node:test';
import { startEditor } from './harness.mjs';

const editor = await startEditor();
const { call } = editor;
after(editor.close);
await editor.openPage();
const walls = await editor.addRoom(200, 200, 600, 500);

test('every opening', async () => {
  const { types } = await call('search_catalog', { kind: 'opening', limit: 200 });
  for (const { name: type } of types) {
    const { id } = await call('add_opening', { wall: walls[3], type, distance: 150, width: type === 'ventilation_hole' ? 20 : 200 });
    await call('delete_objects', { collection: 'openings', ids: [id] });
  }
});
