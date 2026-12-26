// Every line type of the catalogue can be drawn.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, startEditor } from './harness.mjs';

const editor = await startEditor();
const { call } = editor;
after(editor.close);
await editor.openPage();
await editor.addRoom(200, 200, 600, 500);

test('every line', async () => {
  const { types: found } = await call('search_catalog', { kind: 'line', limit: 200 });
  const types = found.map(({ name }) => name).filter(type => type !== 'cable');
  assert.equal(types.filter(type => type.startsWith('wire_')).length, 24);
  for (const type of types) {
    const { created } = await call('connect', { type, path: [at(300, 280), at(420, 280)] });
    assert.equal(Object.values(created).flat().length, 1, type);
    await call('history', { direction: 'undo' });
  }
});
