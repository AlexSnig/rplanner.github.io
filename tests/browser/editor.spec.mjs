import { test as base, expect } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, ROOT } from '../../tools/server.mjs';
const test=base.extend({
  app:async({},use)=>{
    const directory=await mkdtemp(join(tmpdir(),'rplanner-browser-'));
    const app=await startServer({port:0,directory});const port=app.server.address().port;
    const transport=new StdioClientTransport({command:process.execPath,args:[join(ROOT,'tools/mcp.mjs')],env:{...process.env,RPLANNER_PORT:String(port)},stderr:'pipe'});
    const client=new Client({name:'rplanner-browser-test',version:'1.0.0'});
    await client.connect(transport);
    try{await use({...app,client,url:`http://127.0.0.1:${port}/electrical/`});}
    finally{await client.close();await app.close();await rm(directory,{recursive:true,force:true});}
  },
});
async function open(page,app){await page.goto(app.url);await page.waitForFunction(()=>Boolean(window.rplanner));}
const result=(response)=>{expect(response.isError).not.toBe(true);return JSON.parse(response.content[0].text);};
test('MCP changes appear in the browser, browser changes are visible to MCP, and undo restores them',async({page,app})=>{
  const errors=[];page.on('pageerror',(error)=>errors.push(error.message));await open(page,app);
  const listed=await app.client.listTools();expect(listed.tools.length).toBe(8);
  const before=result(await app.client.callTool({name:'rplanner_get_project'}));
  const changed=result(await app.client.callTool({name:'rplanner_apply_commands',arguments:{expectedRevision:before.revision,commands:[{op:'add',collection:'devices',value:{id:'mcp-socket',floorId:'floor-1',name:'Розетка агента',type:'socket',x:7000,y:6000}}]}}));
  await expect(page.locator('[data-id="mcp-socket"]')).toBeVisible();
  await page.locator('[data-id="mcp-socket"] circle').first().click();
  await expect(page.locator('#item-form')).toBeVisible();
  await page.locator('#item-form input[name="name"]').fill('Розетка користувача');
  await page.getByRole('button',{name:'Застосувати зміни'}).click();
  await expect(page.locator('#inspector-content h2')).toHaveText('Розетка користувача');
  const latest=result(await app.client.callTool({name:'rplanner_get_project'}));expect(latest.project.devices.find((d)=>d.id==='mcp-socket').name).toBe('Розетка користувача');
  const rejected=await app.client.callTool({name:'rplanner_apply_commands',arguments:{expectedRevision:changed.revision,commands:[{op:'project.update',value:{name:'Lost edit'}}]}});expect(rejected.isError).toBe(true);expect(rejected.content[0].text).toContain('409');
  await page.getByRole('button',{name:'Скасувати',exact:true}).click();
  await expect(page.locator('#inspector-content h2')).toHaveText('Розетка агента');
  await page.reload();await page.waitForFunction(()=>Boolean(window.rplanner));await expect(page.locator('[data-id="mcp-socket"]')).toBeVisible();
  const svg=await app.client.callTool({name:'rplanner_get_view',arguments:{mode:'wiring'}});expect(svg.content[0].resource.text).toContain('Розетка агента');
  expect(errors).toEqual([]);
});
test('manual draw, add, cable, drag and export work through the shared document',async({page,app})=>{
  await open(page,app);
  const svg=page.locator('#plan-svg');const box=await svg.boundingBox();
  await page.locator('[data-tool="wall"]').click();await page.mouse.click(box.x+box.width*.65,box.y+box.height*.65);await page.mouse.click(box.x+box.width*.85,box.y+box.height*.65);
  await expect.poll(()=>app.store.get().project.walls.length).toBe(9);
  await page.locator('[data-tool="socket"]').click();await page.mouse.click(box.x+box.width*.75,box.y+box.height*.8);
  await expect.poll(()=>app.store.get().project.devices.length).toBe(8);
  const added=app.store.get().project.devices.at(-1);
  await page.locator('[data-tool="cable"]').click();await page.locator('[data-id="panel-1"] circle').first().click();await page.locator(`[data-id="${added.id}"] circle`).first().click();
  await expect.poll(()=>app.store.get().project.cables.length).toBe(3);
  await page.locator('[data-tool="select"]').click();const device=page.locator(`[data-id="${added.id}"] circle`).first();const d=await device.boundingBox();
  await page.mouse.move(d.x+d.width/2,d.y+d.height/2);await page.mouse.down();await page.mouse.move(d.x+d.width/2+35,d.y+d.height/2,{steps:4});await page.mouse.up();
  await expect.poll(()=>app.store.get().project.devices.at(-1).x).not.toBe(added.x);
  const download=page.waitForEvent('download');await page.locator('#export-json').click();expect((await download).suggestedFilename()).toBe('electrical-project.json');
  await page.getByRole('button',{name:'⌁ Схема з’єднань'}).click();await expect(page.locator('svg')).toHaveAttribute('aria-label','Схема з’єднань');
});
test('agent edits do not erase an unfinished property form',async({page,app})=>{
  await open(page,app);await page.locator('[data-id="socket-1"] circle').first().click();
  await page.locator('input[name="name"]').fill('Ще не збережено');
  await app.store.apply(app.store.get().revision,[{op:'project.update',value:{name:'Agent update'}}]);
  await page.evaluate(async()=>{const s=await fetch('/api/state').then((r)=>r.json());await window.rplanner.apply([{op:'project.update',value:{name:s.project.name}}],s.revision);});
  await expect(page.locator('#item-form input[name="name"]')).toHaveValue('Ще не збережено');
  await page.getByRole('button',{name:'Застосувати зміни'}).click();await expect(page.locator('#toast')).toContainText('Проєкт уже змінився');
  expect(app.store.get().project.devices.find((d)=>d.id==='socket-1').name).toBe('Розетка 01');
});
test('static-host mode preserves browser data and works on a phone-sized viewport',async({page,app})=>{
  await page.route('**/api/health',(route)=>route.fulfill({status:404,body:'{}'}));
  await page.setViewportSize({width:390,height:844});await open(page,app);
  await expect(page.locator('#connection')).toHaveText('Локально у браузері');
  await page.evaluate(()=>window.rplanner.apply([{op:'project.update',value:{name:'Мобільний проєкт'}}],window.rplanner.getState().revision));
  await page.reload();await page.waitForFunction(()=>Boolean(window.rplanner));
  expect(await page.evaluate(()=>window.rplanner.getState().project.name)).toBe('Мобільний проєкт');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(392);
  await expect(page.locator('#plan-svg')).toBeVisible();
});
test('MCP captures the real browser as an image',async({app})=>{
  const response=await app.client.callTool({name:'rplanner_capture_view',arguments:{mode:'plan'}});
  expect(response.isError).not.toBe(true);expect(response.content[0].mimeType).toBe('image/png');expect(Buffer.from(response.content[0].data,'base64').length).toBeGreaterThan(20000);
});

test('phone users can rename the project and edit existing circuits',async({page,app})=>{
  await page.setViewportSize({width:390,height:844});await open(page,app);
  await expect(page.locator('#project-title')).toBeVisible();
  page.once('dialog',(dialog)=>dialog.accept('Проєкт із телефона'));
  await page.locator('#project-title').click();
  await expect(page.locator('#project-title')).toHaveText('Проєкт із телефона');
  await page.locator('[data-circuit="circuit-1"]').click();
  await page.locator('#item-form input[name="name"]').fill('Розетки кухні');
  await page.getByRole('button',{name:'Застосувати зміни'}).click();
  await expect(page.locator('[data-circuit="circuit-1"]')).toContainText('Розетки кухні');
  const saved=result(await app.client.callTool({name:'rplanner_get_project'}));
  expect(saved.project.name).toBe('Проєкт із телефона');
  expect(saved.project.circuits[0].name).toBe('Розетки кухні');
  for(const width of [320,390,768]){
    await page.setViewportSize({width,height:844});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});

test('JSON export and import preserve the document, photos and shared undo',async({page,app})=>{
  await open(page,app);
  const photo='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN1cAAAAASUVORK5CYII=';
  const before=result(await app.client.callTool({name:'rplanner_get_project'}));
  const changed=result(await app.client.callTool({name:'rplanner_apply_commands',arguments:{expectedRevision:before.revision,commands:[{op:'update',collection:'devices',id:'socket-1',value:{notes:'Фото розетки',photos:[photo]}}]}}));
  expect(changed.updated).toEqual(['socket-1']);expect(changed).not.toHaveProperty('project');
  const source=result(await app.client.callTool({name:'rplanner_get_project',arguments:{includeMedia:true}}));
  await expect.poll(()=>page.evaluate(()=>window.rplanner.getState().revision)).toBe(source.revision);
  const downloaded=page.waitForEvent('download');await page.locator('#export-json').click();
  const stream=await(await downloaded).createReadStream();const chunks=[];
  for await(const chunk of stream)chunks.push(chunk);
  const buffer=Buffer.concat(chunks);expect(JSON.parse(buffer.toString())).toEqual(source.project);
  await page.evaluate(()=>window.rplanner.apply([{op:'project.update',value:{name:'Тимчасова назва'}}],window.rplanner.getState().revision));
  page.once('dialog',(dialog)=>dialog.accept());
  await page.locator('#import-file').setInputFiles({name:'saved-project.json',mimeType:'application/json',buffer});
  await expect(page.locator('#project-title')).toHaveText(source.project.name);
  const imported=result(await app.client.callTool({name:'rplanner_get_project',arguments:{includeMedia:true}}));expect(imported.project).toEqual(source.project);
  await page.getByRole('button',{name:'Скасувати',exact:true}).click();
  await expect(page.locator('#project-title')).toHaveText('Тимчасова назва');
});
