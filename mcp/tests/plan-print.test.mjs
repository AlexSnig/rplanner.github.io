// The plan as a PDF and on the printer, see files/js/v2/plan-print.js and print-language.js.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { at, startEditor } from './harness.mjs';

const editor = await startEditor(), { call } = editor;
after(editor.close);
const page = await editor.openPage();

test('an empty plan is not printed and the editor stays usable', async () => {
  await page.locator('#save_pdf').click();
  assert.equal(await page.evaluate(() => Boolean(project.print_mode)), false);
});

test('every name in the legends has a Ukrainian text, no wider than the core has room for', async () => {
  const found = await page.evaluate(() => {
    const names = new Set(plan_names.map(({ ru }) => ru)), legend = new Set();
    for (const { n } of plan_names) for (const key of Object.keys(FILES_SVG.plans[n] || {})) if (global_tools[key]?.title) legend.add(global_tools[key].title);
    const captions = Object.values(global_tools).flatMap(({ comment, legend }) => [comment, legend]).filter(text => typeof text === 'string' && /[а-я]/i.test(text));
    const known = text => printLanguage.say(text) !== text || Object.hasOwn(printLanguage.WORDS, text) || !/[а-я]/i.test(text);
    return {
      count: legend.size, unknown: [...names, ...legend, ...captions].filter(text => !known(text)),
      widest: [[...legend], [...legend].map(printLanguage.say)].map(list => Math.max(...list.map(text => boardDiagram.measure(text)))),
    };
  });
  assert(found.count > 200, String(found.count));
  assert.deepEqual(found.unknown, []);
  assert(found.widest[1] <= found.widest[0], String(found.widest));
});

test('all sheets are saved as one Ukrainian PDF, and the plan stays as it was', async () => {
  await editor.addRoom(200, 200, 900, 700);
  const { ids: [board, socket] } = await call('add_items', { items: [{ name: 'electric_shield_internal', ...at(215, 300) }, { name: 'socket', ...at(885, 300) }] });
  await call('connect', { type: 'wire_3_25', path: [{ id: board }, at(500, 400), { id: (await call('list_objects', { collection: 'items' })).objects.find(({ id }) => id === socket).posts[0].id }] });
  await page.evaluate(() => {
    window.printed = [];
    // The library goes through its events from the last one, so this sees what the PDF gets from plan-print.js.
    jsPDF.API.events.push(['initialized', function() { const write = this.text; this.text = function(...args) { printed.push(args[2]); return write.apply(this, args); }; }]);
  });
  await call('show_sheet', { sheet: 'sockets' });
  for (const [i, text] of ['Проект №1', 'Электропроводка'].entries()) await call('add_note', { text, point: at(400, 300 + 100 * i) });
  const drawing = () => page.evaluate(() => JSON.stringify([WALLS, ITEMS, CABLES_SOCKET].map(list => Object.keys(list))));
  const before = [await drawing(), await page.evaluate(() => plan)];
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.locator('#save_pdf').click()]);
  assert.match(download.suggestedFilename(), /^План \d{4}-\d\d-\d\d.*\.pdf$/);
  const file = await readFile(await download.path());
  assert.equal(file.subarray(0, 5).toString(), '%PDF-');
  const printed = await page.evaluate(() => window.printed);
  for (const text of ['Проєкт', 'Аркуш 1', 'Початковий план', 'Наявна стіна', 'Розетки', 'Електропроводка', 'Умовні позначення:', 'Стандартна розетка', 'Вбудований електрощиток', 'Електрощиток', 'Кабель 3×2,5 мм²', 'Розгортки стін. Приміщення без назви (1-4)']) {
    assert(printed.includes(text), text);
  }
  // What a person has typed is printed as it is, the sheet with the same name is translated.
  assert.deepEqual(printed.filter(text => /[ыъэё]/i.test(text)), ['Электропроводка']);
  assert(printed.includes('Проект №1'));
  assert(!printed.some(text => String(text).includes('\u2060')));
  assert.equal((file.toString('latin1').match(/\/Type \/Page\b/g) || []).length, printed.filter(text => /^Аркуш \d+$/.test(text)).length);

  await page.waitForFunction(() => !project.print_mode && $('#fog').is(':hidden'));
  assert.deepEqual([await drawing(), await page.evaluate(() => plan)], before);
  await call('get_overview');
  await call('add_items', { items: [{ name: 'socket', ...at(500, 690) }] });
});

test('the PDF follows the order of the tabs, with the elevations of walls behind their sheet', async () => {
  await call('show_sheet', { sheet: 'styazhka' }); // the last tab
  await call('add_note', { text: 'Примітка', point: at(400, 300) });
  await page.evaluate(() => {
    Object.values(COMMENTS).find(({ text }) => text === 'Примітка').url = 'https://example.com/note';
    window.texts = [];
    jsPDF.API.events.push(['initialized', function() {
      const { text: write, movePage } = this;
      this.text = function(...args) { texts.push({ page: this.internal.getCurrentPageInfo().pageNumber, text: args[2] }); return write.apply(this, args); };
      this.movePage = function(from, to) {
        for (const one of texts) one.page = one.page === from ? to : one.page >= to && one.page < from ? one.page + 1 : one.page;
        return movePage.call(this, from, to);
      };
    }]);
  });
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.locator('#save_pdf').click()]);
  const file = (await readFile(await download.path())).toString('latin1');
  const links = file.match(/\/Type \/Page\b[^]*?endobj/g).map(record => record.includes('https://example.com/note'));
  const { texts, tabs } = await page.evaluate(() => ({
    texts, tabs: [...new Set([...document.querySelectorAll('#groups_navi .groups_navi_item')].map(tab => printLanguage.say(tab.textContent.trim())))],
  }));
  const pages = links.map((_, i) => texts.filter(one => one.page === i + 1).map(({ text }) => text));
  const isElevation = text => String(text).startsWith('Розгортки стін. '), titles = pages.map(list => list.find(text => tabs.includes(text) || isElevation(text)));
  const sheets = titles.filter(title => !isElevation(title)), place = titles.indexOf('Розгортки стін'), count = titles.length - sheets.length;
  assert.deepEqual(sheets, tabs.filter(tab => sheets.includes(tab)));
  assert(count > 0 && place > 0 && place + count < titles.length - 1, 'there are elevations and sheets behind them: ' + titles);
  assert(titles.slice(place + 1, place + 1 + count).every(isElevation), String(titles));
  assert.deepEqual(pages.map(list => list.filter(text => /^Аркуш \d+$/.test(text))), pages.map((_, i) => [`Аркуш ${i + 1}`]));
  assert.deepEqual(titles.filter((_, i) => links[i]), [tabs.at(-1)]);
  await page.waitForFunction(() => !project.print_mode && $('#fog').is(':hidden'));
  await call('get_overview');
});

test('the sheet on the screen is printed in Ukrainian and shown in Russian', async () => {
  await call('show_sheet', { sheet: 'sockets' });
  const captions = () => page.evaluate(() => [...document.querySelectorAll('#main_svg text')].map(node => node.textContent).filter(text => /щиток/.test(text)));
  const before = await captions();
  assert(before.includes('Электрощиток'));
  await page.evaluate(() => { window.printJS = () => { window.copied = document.getElementById('main_svg').textContent; }; clickEvent(); });
  const copied = await page.evaluate(() => window.copied);
  assert(copied.includes('Електрощиток') && !copied.includes('Электрощиток') && copied.includes('Проект №1'));
  assert.deepEqual(await captions(), before);
});
