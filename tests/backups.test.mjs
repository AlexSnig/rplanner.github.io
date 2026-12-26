import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackups } from '../tools/backups.mjs';

test('one copy in ten minutes, the newest 24 and then one a day for 30 days', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'rplanner-test-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  let time = new Date(2026, 0, 1, 9, 0, 0);
  const later = minutes => { time = new Date(time.getTime() + minutes * 60_000); };
  const files = async () => (await readdir(dir)).sort();
  let keep = createBackups(dir, () => time);

  await keep(() => null);
  assert.deepEqual(await files(), [], 'an empty project is not worth a copy');
  await keep(() => ({plan: 1}));
  later(9);
  await keep(() => ({plan: 2}));
  assert.deepEqual(await files(), ['2026-01-01 09-00-00.plan']);
  keep = createBackups(dir, () => time);
  await keep(() => ({plan: 2}));
  assert.equal((await files()).length, 1, 'a restart of the server does not reset the interval');
  later(1);
  await keep(() => ({plan: 3}));
  assert.deepEqual(JSON.parse(await readFile(join(dir, '2026-01-01 09-10-00.plan'))), {plan: 3});
  assert.equal((await stat(join(dir, '2026-01-01 09-10-00.plan'))).mode & 0o777, 0o600);

  await writeFile(join(dir, 'my.plan'), '{}');
  for (let day = 2; day <= 60; day++) {
    time = new Date(2026, 0, day, 9, 0, 0);
    for (let i = 0; i < 6; i++) { await keep(() => ({day, i})); later(10); }
  }
  const kept = (await files()).filter(name => name !== 'my.plan').reverse();
  assert.equal((await files()).includes('my.plan'), true, 'files of the user stay');
  assert.equal(kept.length, 24 + 30);
  assert(kept.slice(0, 24).every(name => name >= '2026-02-26'), 'the last four days in full');
  assert.deepEqual([kept[24], kept[53]], ['2026-02-25 09-50-00.plan', '2026-01-27 09-50-00.plan'], 'then the last copy of each day');
});
