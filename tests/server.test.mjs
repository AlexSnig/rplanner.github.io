import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { request } from 'node:http';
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
  // Autosaves keep the version they replace, but not an empty canvas.
  assert.deepEqual(await readdir(join(dir, 'backups')), []);
  assert.equal((await save('2', JSON.stringify(plan))).status, 200);
  assert.equal((await save('3', empty.data)).status, 200);
  const [backup, ...others] = await readdir(join(dir, 'backups'));
  assert.deepEqual(others, []);
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'backups', backup))).plan, plan);
  const history = JSON.parse(await readFile(join(dir, 'history', 'project-1.plan')));
  assert.deepEqual(history.plan, plan);

  // A board filled in before anything is drawn is work to keep as well.
  const boards = {...JSON.parse(empty.data), boards: {b: {id: 'b', name: 'ЩО-1', devices: [], lines: []}}};
  assert.equal((await save('4', JSON.stringify(boards))).status, 200);
  assert.equal((await save('5', empty.data, {parent_id: 1})).status, 200);
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'history', 'project-5.plan'))).plan, boards);
});

test('agent relay: only the editor page is a tab, only local processes give commands', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'rplanner-test-'));
  const server = spawn(process.execPath, [fileURLToPath(new URL('../tools/server.mjs', import.meta.url))], {
    env: {...process.env, RPLANNER_PORT: '0', RPLANNER_STATE_DIR: dir},
  });
  t.after(async () => {
    if (server.exitCode === null) { server.kill(); await once(server, 'exit'); }
    await rm(dir, {recursive: true, force: true});
  });
  const base = (await once(server.stderr, 'data')).toString().match(/http:\S+/)[0] + 'agent/';
  // fetch() overwrites Sec-Fetch-* headers, so speak HTTP directly.
  const http = (method, path, headers = {}, body) => new Promise((resolve, reject) => {
    const req = request(base + path, {method, headers}, resolve);
    req.on('error', reject);
    req.end(body && JSON.stringify(body));
  });
  const read = async res => { let text = ''; for await (const chunk of res) text += chunk; return JSON.parse(text); };
  const json = {'Content-Type': 'application/json'}, editor = {'Sec-Fetch-Site': 'same-origin'};

  assert.equal((await http('POST', 'call', json, {command: 'x'})).statusCode, 503);
  for (const headers of [{...json, Origin: 'http://evil.example'}, {...json, ...editor}, {...json, 'Sec-Fetch-Site': 'same-site'}]) {
    assert.equal((await http('POST', 'call', headers, {command: 'x'})).statusCode, 403);
  }
  assert.equal((await http('GET', 'events')).statusCode, 403);
  assert.equal((await http('GET', 'events', {'Sec-Fetch-Site': 'cross-site'})).statusCode, 403);
  assert.equal((await http('POST', 'call', {'Content-Type': 'text/plain'}, {command: 'x'})).statusCode, 415);

  const events = await http('GET', 'events', editor);
  events.setEncoding('utf8');
  const next = async () => JSON.parse((await once(events, 'data'))[0].match(/data: (.*)/)[1]);
  const {id: tab} = await next();
  assert.deepEqual((await read(await http('GET', 'tabs'))).map(({id}) => id), [tab]);
  const reply = http('POST', 'call', json, {command: 'echo', args: {a: 1}});
  const {id, command, args} = await next();
  assert.deepEqual([command, args], ['echo', {a: 1}]);
  await http('POST', 'result', {...json, ...editor}, {tab, id, result: {ok: true}});
  assert.deepEqual(await read(await reply), {result: {ok: true}});
  const lost = http('POST', 'call', json, {command: 'echo'});
  await next();
  events.destroy();
  assert.equal((await lost).statusCode, 503);
});

test('only this computer and the editor page reach the project; private files are not served', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'rplanner-test-'));
  const server = spawn(process.execPath, [fileURLToPath(new URL('../tools/server.mjs', import.meta.url))], {
    env: {...process.env, RPLANNER_PORT: '0', RPLANNER_STATE_DIR: dir},
  });
  t.after(async () => {
    if (server.exitCode === null) { server.kill(); await once(server, 'exit'); }
    await rm(dir, {recursive: true, force: true});
  });
  const base = (await once(server.stderr, 'data')).toString().match(/http:\S+/)[0];
  const {port, origin} = new URL(base);
  // Speak HTTP directly: fetch() sets Host itself and normalizes "..".
  const status = (path, {method = 'GET', headers = {}, body} = {}) => new Promise((resolve, reject) => {
    const req = request({host: '127.0.0.1', port, path, method, headers}, res => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end(body);
  });
  assert.equal(await status('/api/health'), 200);
  assert.equal(await status('/setup/api/planner/', {headers: {Host: 'evil.example'}}), 403);

  const save = Origin => status('/setup/api/planner/save/', {
    method: 'POST', headers: {'Content-Type': 'application/json', Origin},
    body: JSON.stringify({save_id: '0', plan_data: '{"v":3,"walls":{},"items":{},"rooms2":{}}'}),
  });
  assert.equal(await save('http://evil.example'), 403);
  assert.equal(await save(origin), 200);

  assert.equal(await status('/README.md'), 200);
  for (const path of ['/.git/config', '/.mcp.json', '/.codex/config.toml', '/mcp/../.git/config', '/%2e%2e/%2e%2e/etc/passwd', '/..%2f..%2fetc/passwd']) {
    assert([403, 404].includes(await status(path)), path);
  }
});
