// Every finish of the catalogue can be applied to a room.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { startEditor } from './harness.mjs';

const editor = await startEditor();
const { call } = editor;
after(editor.close);
await editor.openPage();
await editor.addRoom(200, 200, 600, 500);

test('every finish', async () => {
  await call('show_sheet', { sheet: 'create_walls' });
  const room = (await call('get_overview')).rooms[0].id;
  const { types } = await call('search_catalog', { kind: 'finish', limit: 200 });
  for (const { name } of types) await call('set_finish', { room, type: name });
  const { finishes } = (await call('get_overview')).rooms[0];
  assert(['floor', 'ceiling', 'styazhka', 'hydroisolation', 'shtukaturka', 'walls_faces_m', 'isolation_faces_m'].every(key => key in finishes));
});
