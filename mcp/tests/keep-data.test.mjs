// Nothing the user has done gets lost or stuck: undo without walls, printing that fails, a revision that printing leaves alone.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { at, startEditor } from './harness.mjs';

const editor = await startEditor(), { call } = editor;
after(editor.close);
const page = await editor.openPage();
page.setDefaultTimeout(5000);

test('a board can be undone and redone before a single wall is drawn', async () => {
  const kinds = async () => (await call('get_boards')).boards.map(({ devices }) => devices.map(({ kind }) => kind));
  await call('get_overview');
  const { board } = await call('set_board', { name: 'ЩО-1' });
  await call('set_board_devices', { board, devices: [{ kind: 'switch', poles: '2', current: 40 }] });
  assert.deepEqual(await kinds(), [['switch']]);
  await call('history', { direction: 'undo' });
  assert.deepEqual(await kinds(), [[]]);
  await call('history', { direction: 'undo' });
  assert.deepEqual(await kinds(), []);
  await call('history', { direction: 'redo' });
  await call('history', { direction: 'redo' });
  assert.deepEqual(await kinds(), [['switch']]);
});

test('a PDF that cannot be saved leaves the editor ready for work', async () => {
  await editor.addRoom(200, 200, 900, 700);
  await editor.addRoom(1200, 200, 1500, 400);
  await call('show_sheet', { sheet: 'cables' });
  const state = () => page.evaluate(() => JSON.stringify([plan, project.print_mode || false, project.font || 'normal', $('#fog').is(':visible'), $('#fog_message').is(':visible'), layers.grid.visible(), svg.viewbox().width]));
  const before = await state(), { revision } = await call('get_overview');
  await page.evaluate(() => { window.realSave = saveAs; saveAs = () => { throw new Error('test: the disk is full'); }; });
  await page.click('#save_pdf');
  await page.waitForFunction(() => project.print_mode);
  await page.waitForFunction(() => !project.print_mode, null, { timeout: 30000 });
  assert.deepEqual(editor.errors.splice(0), ['test: the disk is full']);
  assert.equal(await state(), before);
  await page.evaluate(() => { saveAs = realSave; });
  assert.equal((await call('get_overview')).revision, revision, 'the PDF sorts the rooms, which is not an edit');
  await call('add_items', { items: [{ name: 'socket', ...at(885, 300) }] });

  // The print window of the browser.
  const hidden = await page.evaluate(() => {
    const real = window.printJS;
    let hidden;
    window.printJS = () => { hidden = document.getElementById('SvgjsG1012').style.display; throw new Error('test: no printer'); };
    try { clickEvent(); } catch { /* expected */ } finally { window.printJS = real; }
    return hidden;
  });
  assert.equal(hidden, 'none');
  assert.equal(await page.evaluate(() => layers.grid.visible() && pdfprint === 1), true);
});
