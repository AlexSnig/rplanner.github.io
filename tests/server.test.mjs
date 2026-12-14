import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

test('disk save, stale tab, bad data, old-client protection and project history', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'rplanner-test-'));
  const server = spawn(process.execPath, [fileURLToPath(new URL('../tools/server.mjs', import.meta.url))], {
    env: {...process.env, RPLANNER_PORT: '0', RPLANNER_STATE_DIR: dir},
  });
  t.after(async () => {
    if (server.exitCode === null) {
      server.kill();
      await once(server, 'exit');
    }
    await rm(dir, {recursive: true, force: true});
  });
  const [log] = await once(server.stderr, 'data');
  const base = log.toString().match(/http:\/\/127\.0\.0\.1:\d+\//)[0] + 'setup/api/planner/';
  const state = () => fetch(base).then(r => r.json());
  const save = (save_id, plan_data, extra = {}) => fetch(base + 'save/', {
    method: 'POST', body: new URLSearchParams({save_id, plan_data, ...extra}),
  });
  const empty = await state();
  assert.equal(empty.local, true);
  const plan = JSON.parse(empty.data);
  plan.items = {a: {id: 'a', name: 'lightspot'}};
  assert.equal((await save('0', JSON.stringify(plan))).status, 200);
  assert.equal((await save('0', empty.data)).status, 409);
  assert.equal((await save('1', 'not-json')).status, 400);
  assert.equal((await save('1', '{"walls":[],"items":[]}')).status, 422);
  assert.equal((await state()).save_id, '1');
  const saved = JSON.parse(await readFile(join(dir, 'remplanner-state.json')));
  assert.deepEqual(JSON.parse(saved.data), plan);
  assert.equal((await save('1', empty.data, {parent_id: 1})).status, 200);
  const history = JSON.parse(await readFile(join(dir, 'history', 'project-1.plan')));
  assert.deepEqual(history.plan, plan);
});
