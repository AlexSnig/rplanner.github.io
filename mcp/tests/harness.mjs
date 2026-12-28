// Runs the real editor in Chromium and drives it through the MCP server, the way an agent does.
// Every test file gets its own server, data directory and browser, so the files can run in parallel.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { chromium } from 'playwright';

export const root = fileURLToPath(new URL('../../', import.meta.url));
const commands = createRequire(import.meta.url)(join(root, 'files/js/v2/agent-commands.js'));

export const at = (x, y) => ({ x, y });
export const connected = page => page.waitForFunction(() =>
  window.project_loaded && document.getElementById('agent_access').getAttribute('aria-pressed') === 'true');
export const saved = page => page.waitForFunction(() =>
  document.getElementById('local_project').textContent === 'Сохранено локально').catch(async error => {
  // Tells what the editor waits for, or why it does not save any more.
  const state = await page.evaluate(() => [document.getElementById('local_project').textContent, window.drawing, window.undo_redo_process, document.getElementById('save_v2_plan').className]);
  throw new Error(`${error.message} The editor shows ${JSON.stringify(state)}.`);
});

export async function startEditor() {
  const pageErrors = [];
  let directory, server, browser, client;

  async function close() {
    await client?.close();
    await browser?.close();
    if (server && server.exitCode === null) { server.kill(); await once(server, 'exit'); }
    if (directory) await rm(directory, { recursive: true, force: true });
    assert.deepEqual(pageErrors, [], 'errors in the browser console');
  }

  try {
    directory = await mkdtemp(join(tmpdir(), 'rplanner-mcp-'));
    browser = await chromium.launch({ executablePath: process.env.RPLANNER_CHROMIUM || undefined });
    server = spawn(process.execPath, [join(root, 'tools/server.mjs')], {
      env: { ...process.env, RPLANNER_PORT: '0', RPLANNER_STATE_DIR: join(directory, 'state') },
    });
    const base = (await once(server.stderr, 'data')).toString().match(/http:\S+/)[0];
    client = new Client({ name: 'test', version: '1' });
    await client.connect(new StdioClientTransport({
      command: process.execPath, args: [join(root, 'mcp/server.mjs')],
      env: { ...process.env, RPLANNER_URL: base, RPLANNER_PLANS_DIR: join(directory, 'plans') },
    }));

    const editor = {
      base, browser, client, directory, close, revision: undefined,
      errors: pageErrors, // a test that causes an error on purpose takes it out of here

      async raw(name, args = {}) {
        const reply = await client.callTool({ name, arguments: args });
        const text = reply.content.find(part => part.type === 'text').text;
        if (reply.isError) throw new Error(text);
        return { ...JSON.parse(text), image: reply.content.find(part => part.type === 'image') };
      },

      // Passes the latest revision along, as the instructions tell agents to.
      async call(name, args = {}) {
        const needsRevision = name === 'import_plan' || commands.get(name)?.inputSchema.required.includes('revision');
        const result = await editor.raw(name, needsRevision ? { revision: editor.revision, ...args } : args);
        editor.revision = result.revision ?? editor.revision;
        return result;
      },

      async openPage() {
        const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
        page.on('pageerror', error => pageErrors.push(error.message));
        page.on('dialog', dialog => dialog.accept());
        // The help setting of the editor. Its welcome window would cover the page at a random moment.
        await page.context().addCookies([{ name: 'planner_show_help', value: 'off', url: base }]);
        await page.goto(base);
        await connected(page);
        editor.page = page;
        return page;
      },

      // The command fails with this message, and the plan, the open sheet and the history of the user stay as they were.
      async refused(work, message) {
        const state = async () => [(await editor.call('get_overview')).revision, ...await editor.page.evaluate(() => [plan, copy_counter, copy_counter_max_value, JSON.stringify(storage)])];
        const was = await state();
        await assert.rejects(work(), message);
        const now = await state();
        assert.deepEqual(now.map((value, i) => value === was[i]), [true, true, true, true, true], 'nothing has changed: revision, sheet, step, last step, history');
      },

      // A closed rectangular room. Returns its walls: top, right, bottom, left.
      async addRoom(x1, y1, x2, y2) {
        await editor.call('get_overview');
        const corners = [at(x1, y1), at(x2, y1), at(x2, y2), at(x1, y2)];
        return (await editor.call('add_walls', { walls: corners.map((p1, i) => ({ p1, p2: corners[(i + 1) % 4] })) })).ids;
      },
    };
    return editor;
  } catch (error) {
    await close();
    throw error;
  }
}
