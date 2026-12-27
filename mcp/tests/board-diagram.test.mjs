// The diagram and the DIN rail in the real editor: the window, the PDF file and the picture for agents.
// Columns, sheets and rails are tested without a browser in tests/board-diagram.test.mjs.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { at, startEditor } from './harness.mjs';

const editor = await startEditor();
const { call } = editor;
after(editor.close);
const page = await editor.openPage();
page.setDefaultTimeout(5000);
await editor.addRoom(200, 200, 700, 700);

const field = key => page.locator(`#boards_dialog [data-key="${key}"]`);
let board;

test('the window shows the sheets of a board', async () => {
  const [symbol, socket] = (await call('add_items', { items: [{ name: 'electric_shield_internal', ...at(215, 300) }, { name: 'socket', ...at(685, 300) }] })).ids;
  const { created } = await call('connect', { type: 'wire_3_25', path: [{ id: symbol }, { id: socket }] });
  ({ board } = await call('set_board', { item: symbol, name: 'ЩО-1/a', places: 24 }));
  await call('show_sheet', { sheet: 'cables' });
  await page.click('#open_boards');
  assert(await field('pdf').isDisabled(), 'an empty board has nothing to print');
  assert.equal(await field('sheets').count(), 0);

  const { devices } = await call('set_board_devices', { board, devices: [
    { key: 'inlet', kind: 'breaker', poles: '3N', current: 63, curve: 'C' }, { from: 'inlet', kind: 'spd', poles: '4', spd_type: '1+2' },
    { key: 'fire', from: 'inlet', kind: 'rcd', poles: '4', current: 100, leakage: 300, rcd_type: 'AC', selective: true, phase: 'L3' },
    ...['rcbo', 'afdd', 'voltage_relay', 'switch', 'contactor', 'meter', 'other'].map(kind => ({ from: 'fire', kind, poles: '3N', current: 125 })),
    ...Array.from({ length: 12 }, () => ({ from: 'fire', kind: 'breaker', poles: '1', current: 16, curve: 'B' })),
  ] });
  await call('set_board_lines', { board, lines: devices.slice(3).map((device, i) => ({
    device, name: ['Щитовая: ЖЖЖЖ ШШШШ ЩЩЩЩ №№№№', '<img src=x onerror="window.broken=1">', 'Світло їдальні, ґанок'][i % 3], laying: ['B1', 'C', 'A2'][i % 3], ...(!i && { cables: created.cables_socket }),
  })) });
  await field('sheets').click();
  await page.locator('.boards_sheet svg').first().waitFor(); // the window draws them a moment later
  // 20 columns, 11 to a sheet. 28 modules on three rails, all on one sheet.
  assert.equal(await page.locator('.boards_sheet svg').count(), 3);
  assert.equal(await page.locator('.boards_sheet img').count(), 0);
  // The window calls devices the way the diagram does.
  assert.equal(await page.locator('.boards_code').first().textContent(), 'QF1');
  assert.equal(await field('breaker:' + (await call('get_boards')).boards[0].lines[7].id).evaluate(select => select.selectedOptions[0].text), 'QF2 Автомат B16 · 1P');
  assert.equal(await page.evaluate(() => window.broken), undefined);
});

test('every text of the sheets fits into its place', async () => {
  const found = await page.evaluate(async () => {
    await document.fonts.load('3px Isocpeur', 'Щ');
    const sheets = [...document.querySelectorAll('.boards_sheet svg')];
    const texts = sheets.flatMap(svg => {
      const sheet = svg.getBoundingClientRect(), scale = sheet.width / 297;
      return [...svg.querySelectorAll('text')].map(node => {
        const { left, right, top, bottom } = node.getBoundingClientRect(), size = Number(node.getAttribute('font-size'));
        return { text: node.textContent, real: node.getComputedTextLength(), expected: boardDiagram.measure(node.textContent, size),
          inside: left >= sheet.left + 5 * scale && right <= sheet.right - 3 * scale && top >= sheet.top && bottom <= sheet.bottom };
      });
    });
    return { loaded: document.fonts.check('3px Isocpeur', 'Щ') && [...document.fonts].some(({ family, status }) => family === 'Isocpeur' && status === 'loaded'), texts };
  });
  assert(found.loaded, 'the drawing font is used');
  assert(found.texts.length > 200);
  for (const { text, real, expected, inside } of found.texts) {
    // The browser rounds letters to whole pixels, a quarter of a millimetre here.
    assert(real <= expected + text.length * 0.125, `"${text}" is ${real} wide, expected ${expected}`);
    assert(inside, `"${text}" leaves the sheet`);
  }
});

test('the PDF file has the same sheets', async () => {
  const [download] = await Promise.all([page.waitForEvent('download'), field('pdf').click()]);
  assert.match(download.suggestedFilename(), /^ЩО-1-a \d{4}-\d\d-\d\d\.pdf$/);
  const pdf = (await readFile(await download.path())).toString('latin1');
  assert(pdf.startsWith('%PDF-'));
  assert.equal(pdf.match(/\/Type \/Page\b(?!s)/g).length, 3);
  for (const [, width, height] of pdf.matchAll(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/g)) assert.deepEqual([Math.round(width), Math.round(height)], [842, 595], 'A4, lying');
  await page.waitForFunction(() => !document.querySelector('.boards_stage'));
  assert.equal(await page.locator('.boards_message').isVisible(), false);
});

test('stickers are printed at their real size', async () => {
  await field('labels').click();
  await field('label_height').fill('15');
  await field('label_height').press('Tab');
  await page.waitForFunction(() => boards.all()[0].label_height === 15);
  const [download] = await Promise.all([page.waitForEvent('download'), field('labels_pdf').click()]);
  assert.match(download.suggestedFilename(), /^ЩО-1-a наліпки \d{4}-\d\d-\d\d\.pdf$/);
  const pdf = (await readFile(await download.path())).toString('latin1');
  assert.match(pdf, /\/MediaBox \[0 0 841\.8\d* 595\.2\d*\]/, 'A4, lying');
  // Everything is drawn in millimetres: a point is 25.4 / 72 of them, and nothing else scales the sheet.
  const scales = [...pdf.matchAll(/([\d.]+) 0\. 0\. (-?[\d.]+) [\d.]+ [\d.]+ cm/g)].map(([, x]) => Number(x)).filter(x => x !== 1);
  assert(scales.length && scales.every(x => Math.abs(x - 72 / 25.4) < 1e-6), scales.join());
  assert.match(pdf, /\n0\. 0\. m\n100\. 0\. l/, 'the ruler is 100 mm long');
  assert.match(pdf, /\n0\. 4\. m\n[\d.]+ 4\. l\n[\d.]+ 19\. l/, 'a sticker is 15 mm high');
  await page.waitForFunction(() => !document.querySelector('.boards_stage'));

  const outside = await page.evaluate(() => document.querySelectorAll('.boards_sheets')[1].querySelectorAll('.boards_sheet svg').values().flatMap(svg => {
    const sheet = svg.getBoundingClientRect();
    return [...svg.querySelectorAll('text')].filter(node => { const { right, bottom } = node.getBoundingClientRect(); return right > sheet.right || bottom > sheet.bottom; }).map(node => node.textContent);
  }).toArray());
  assert.deepEqual(outside, []);

  const { image, sheets } = await call('get_board_diagram', { board, set: 'labels', pixels: 1000 });
  assert.deepEqual([...new Set(sheets)], ['Наліпки', 'Перелік ліній', 'Бирки кабелів']);
  assert.equal(Buffer.from(image.data, 'base64').toString('latin1', 1, 4), 'PNG');
  assert.equal((await call('get_boards')).boards[0].label_height, 15); // reads the project again after the edit in the window
  await call('set_board', { id: board, pitch: 18, label_height: null });
  assert.deepEqual((({ pitch, label_height }) => [pitch, label_height])((await call('get_boards')).boards[0]), [18, null]);
  await field('labels').click();
  await page.waitForFunction(() => document.querySelectorAll('.boards_sheets').length === 4 && !document.querySelector('[data-key="labels_pdf"]'));
});

test('the list of what to buy is printed from the window, agents get it as data', async () => {
  await field('parts').click();
  const [download] = await Promise.all([page.waitForEvent('download'), field('parts_pdf').click()]);
  assert.match(download.suggestedFilename(), /^ЩО-1-a специфікація \d{4}-\d\d-\d\d\.pdf$/);
  await page.waitForFunction(() => !document.querySelector('.boards_stage'));
  const { texts, outside } = await page.evaluate(() => {
    const section = document.querySelector('[data-key="parts"]').closest('.boards_sheets');
    const texts = [...section.querySelectorAll('.boards_sheet svg')].flatMap(svg => [...svg.querySelectorAll('text')].map(node => ({ text: node.textContent, node: node.getBoundingClientRect(), sheet: svg.getBoundingClientRect() })));
    return { texts: texts.map(({ text }) => text), outside: texts.filter(({ node, sheet }) => node.right > sheet.right || node.bottom > sheet.bottom).map(({ text }) => text) };
  });
  assert.deepEqual(outside, []);
  assert(texts.includes('Hager MBN116 (6 кА)'), texts.join(' | '));

  const { devices, bars, revision } = await call('get_board_parts', { board });
  assert.equal(revision, (await call('get_overview')).revision);
  assert.deepEqual(devices.filter(({ hager }) => hager).map(({ count, hager }) => [count, hager]), [[1, 'SPA931'], [12, 'MBN116']]);
  // Inlet, SPD and RCD; feed, seven devices of 3P+N and twelve breakers; inlet, SPD and nineteen lines.
  assert.deepEqual(bars.map(({ kind, behind_rcd: of, conductors }) => [kind, of, conductors]), [['N', null, 1 + 1 + 1], ['N', 'QD1', 1 + 7 + 12], ['PE', undefined, 1 + 1 + 19]]);
  assert.deepEqual([...new Set((await call('get_board_diagram', { board, set: 'parts' })).sheets)], ['Специфікація']);
  await field('parts').click();
  await page.waitForFunction(() => !document.querySelector('[data-key="parts_pdf"]'));
});

test('the form for measurements is printed from the window', async () => {
  await field('protocol').click();
  const [download] = await Promise.all([page.waitForEvent('download'), field('protocol_pdf').click()]);
  assert.match(download.suggestedFilename(), /^ЩО-1-a вимірювання \d{4}-\d\d-\d\d\.pdf$/);
  await page.waitForFunction(() => !document.querySelector('.boards_stage'));
  const { rows, outside } = await page.evaluate(() => {
    const sheets = [...[...document.querySelectorAll('.boards_sheets')].at(-1).querySelectorAll('.boards_sheet svg')];
    const texts = sheets.flatMap(svg => [...svg.querySelectorAll('text')].map(node => ({ text: node.textContent, node: node.getBoundingClientRect(), sheet: svg.getBoundingClientRect() })));
    return { rows: texts.filter(({ text }) => /^Л\d+$/.test(text)).length, outside: texts.filter(({ node, sheet }) => node.right > sheet.right || node.bottom > sheet.bottom).map(({ text }) => text) };
  });
  assert.deepEqual([rows, outside], [(await call('get_boards')).boards[0].lines.length, []]);
  const { sheets } = await call('get_board_diagram', { board, set: 'protocol' });
  assert.deepEqual([...new Set(sheets)], ['Вимірювання']);
  await field('protocol').click();
  await page.waitForFunction(() => !document.querySelector('[data-key="protocol_pdf"]'));
});

test('the number of places on a rail is set in the window', async () => {
  const rails = () => page.locator('.boards_sheet svg').last().evaluate(svg => [...svg.querySelectorAll('text')].filter(node => node.textContent.startsWith('Ряд ')).length);
  assert.equal(await field('per_row').getAttribute('placeholder'), '12');
  const before = await rails();
  await field('per_row').fill('36');
  await field('per_row').press('Tab');
  await page.waitForFunction(() => boards.all()[0].per_row === 36);
  await page.waitForFunction(before => [...document.querySelectorAll('.boards_sheet:last-child text')].filter(node => node.textContent.startsWith('Ряд ')).length < before, before);
  assert.equal((await call('get_boards')).boards[0].per_row, 36);
});

test('an agent gets a sheet as a picture', async () => {
  const { image, sheet, sheets } = await call('get_board_diagram', { board, sheet: 2, pixels: 1000 });
  assert.deepEqual([sheet, sheets], [2, ['Однолінійна схема', 'Однолінійна схема', 'DIN-рейка']]);
  const png = Buffer.from(image.data, 'base64');
  assert.deepEqual([png.toString('latin1', 1, 4), png.readUInt32BE(16), png.readUInt32BE(20)], ['PNG', 1000, 707]);
  await assert.rejects(call('get_board_diagram', { board, sheet: 9 }), /from 1 to 3/);
  await assert.rejects(call('get_board_diagram', { board: 'none' }), /No board/);
  const { board: empty } = await call('set_board', { name: 'Пустой' });
  await assert.rejects(call('get_board_diagram', { board: empty }), /neither devices nor lines/);
  assert.equal((await call('get_boards')).boards[0].devices[0].code, 'QF1');
});

test('devices are told apart in the window, and none can become a feeding surge protection device', async () => {
  const [inlet, spd] = (await call('get_boards')).boards[0].devices;
  const options = key => field(key).locator('option').evaluateAll(options => options.map(({ value, text }) => [value, text]));
  await field('device:' + inlet.id).click();
  assert(!(await options('kind')).some(([value]) => value === 'spd'));
  await field('device:' + spd.id).click();
  await page.waitForFunction(() => document.querySelector('#boards_dialog [data-key="kind"]')?.value === 'spd');
  const from = (await options('from')).map(([, text]) => text);
  assert(from.includes('QF1 Автомат C63 · 3P+N') && from.includes('QD1 УЗО 100 А · 4P · 300 мА · тип AC · S · L3'), from.join('; '));
  assert.equal(new Set(from).size, from.length);
  // 20 modules are known, three-phase inlet and switch take at least 3 each, the other six devices at least 1: 32 of 24.
  await page.locator('.boards_settings .boards_warning', { hasText: 'Не хватает мест: не меньше 8.' }).waitFor();
});

test('the window warns when the devices do not fit on the rails', async () => {
  const { board: small } = await call('set_board', { name: 'Малый', places: 12, per_row: 6 });
  await call('set_board_devices', { board: small, devices: Array.from({ length: 3 }, () => ({ kind: 'rcd', poles: '4' })) });
  await page.evaluate(id => boardsUi.open(id), small);
  await page.locator('.boards_settings .boards_warning', { hasText: 'В этом порядке на рейки не помещается: 4.' }).waitFor();
  await page.evaluate(id => boardsUi.open(id), board);
  await call('delete_from_boards', { ids: [small] });
});

test('on a phone the sheets scroll inside the window', async () => {
  await page.setViewportSize({ width: 360, height: 740 });
  const { content, sheet } = await page.evaluate(() => {
    const size = node => [node.scrollWidth, node.clientWidth];
    return { content: size(document.getElementById('boards_content')), sheet: size(document.querySelector('.boards_sheet')) };
  });
  assert.equal(content[0], content[1]);
  assert(sheet[0] > sheet[1]);
});
