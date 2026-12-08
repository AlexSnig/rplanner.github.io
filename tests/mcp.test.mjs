import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { startServer, ROOT, WORKSPACE_ID, CODE_VERSION } from '../tools/server.mjs';
const PHOTO='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jN1cAAAAASUVORK5CYII=';
async function fixture(t,options={}){
  const directory=await mkdtemp(join(tmpdir(),'rplanner-mcp-'));let closed=false;
  const app=await startServer({port:0,directory,...options});
  const close=async()=>{if(!closed){closed=true;await app.close();}};
  t.after(async()=>{await close();await rm(directory,{recursive:true,force:true});});
  return{...app,close,directory,port:app.server.address().port};
}
async function connect(t,port,env={}){
  const transport=new StdioClientTransport({command:process.execPath,args:[join(ROOT,'tools/mcp.mjs')],env:{...process.env,RPLANNER_PORT:String(port),...env},stderr:'pipe'});
  const client=new Client({name:'rplanner-mcp-test',version:'1.0.0'});
  await client.connect(transport);t.after(()=>client.close());return client;
}
const ok=(response)=>{assert.notEqual(response.isError,true,response.content?.[0]?.text);const value=JSON.parse(response.content[0].text);assert.deepEqual(response.structuredContent,value);return value;};
const failure=(response)=>{assert.equal(response.isError,true);return response.content[0].text;};
const health=(port)=>fetch(`http://127.0.0.1:${port}/api/health`).then((r)=>r.json());

test('tools are titled, annotated and reject invalid input with a clear message',async(t)=>{
  const app=await fixture(t);const client=await connect(t,app.port);
  const{tools}=await client.listTools();assert.equal(tools.length,8);
  for(const tool of tools){assert.ok(tool.title,tool.name);assert.equal(tool.annotations.openWorldHint,false,tool.name);assert.equal(tool.inputSchema.type,'object');}
  const readOnly=tools.filter((tool)=>tool.annotations.readOnlyHint).map((tool)=>tool.name).sort();
  assert.deepEqual(readOnly,['rplanner_capture_view','rplanner_get_catalog','rplanner_get_project','rplanner_get_view','rplanner_validate']);
  assert.equal(tools.find((tool)=>tool.name==='rplanner_apply_commands').annotations.destructiveHint,true);
  const{resourceTemplates}=await client.listResourceTemplates();assert.deepEqual(resourceTemplates.map((r)=>r.uriTemplate),['rplanner://view/{floorId}/{mode}']);
  const missing=failure(await client.callTool({name:'rplanner_apply_commands',arguments:{commands:[{op:'project.update',value:{name:'X'}}]}}));
  assert.match(missing,/Input validation error/);assert.match(missing,/expectedRevision/);assert.doesNotMatch(missing,/409/);
  assert.match(failure(await client.callTool({name:'rplanner_apply_commands',arguments:{expectedRevision:0,commands:[{op:'update',collection:'devices',value:{x:1}}]}})),/update потребує id/);
  assert.match(failure(await client.callTool({name:'rplanner_apply_commands',arguments:{expectedRevision:0,commands:[{op:'add',collection:'devices',value:{}}],extra:true}})),/extra/);
  assert.match(failure(await client.callTool({name:'rplanner_get_view',arguments:{mode:'garbage'}})),/mode/);
  assert.match(failure(await client.callTool({name:'rplanner_get_view',arguments:{floorId:'missing'}})),/Поверх не знайдений/);
  assert.match(failure(await client.callTool({name:'rplanner_no_such_tool'})),/not found/);
  assert.equal(app.store.get().revision,0);
});

test('mutations return a compact summary and reads omit photos unless asked',async(t)=>{
  const app=await fixture(t);const client=await connect(t,app.port);
  const changed=ok(await client.callTool({name:'rplanner_apply_commands',arguments:{expectedRevision:0,commands:[
    {op:'add',collection:'devices',value:{floorId:'floor-1',name:'Без ID',x:3000,y:3000}},
    {op:'update',collection:'devices',id:'socket-1',value:{photos:[PHOTO]}},
    {op:'project.update',value:{name:'Кухня'}},
  ]}}));
  assert.equal(changed.revision,1);assert.equal(changed.projectUpdated,true);assert.equal(changed.counts.devices,8);assert.equal('project' in changed,false);
  assert.deepEqual(changed.updated,['socket-1']);assert.deepEqual(changed.removed,[]);
  assert.match(changed.added[0],/^[0-9a-f-]{36}$/);assert.ok(app.store.get().project.devices.some((d)=>d.id===changed.added[0]));
  const light=ok(await client.callTool({name:'rplanner_get_project'}));
  const socket=light.project.devices.find((d)=>d.id==='socket-1');
  assert.equal(light.project.mediaOmitted,true);assert.equal(socket.photoCount,1);assert.equal('photos' in socket,false);
  const full=ok(await client.callTool({name:'rplanner_get_project',arguments:{includeMedia:true}}));
  assert.deepEqual(full.project.devices.find((d)=>d.id==='socket-1').photos,[PHOTO]);assert.deepEqual(full.project,app.store.get().project);
  assert.match(failure(await client.callTool({name:'rplanner_import_project',arguments:{expectedRevision:1,project:light.project}})),/mediaOmitted/);
  assert.equal(app.store.get().revision,1);
  const undone=ok(await client.callTool({name:'rplanner_history',arguments:{expectedRevision:1,action:'undo'}}));
  assert.deepEqual(undone,{revision:2,canUndo:false,canRedo:true,counts:{floors:1,walls:8,devices:7,circuits:1,cables:2}});
});

test('the SVG view links to a readable resource',async(t)=>{
  const app=await fixture(t);const client=await connect(t,app.port);
  const response=await client.callTool({name:'rplanner_get_view',arguments:{mode:'wiring'}});
  const{resource}=response.content[0];assert.equal(resource.uri,'rplanner://view/floor-1/wiring');assert.match(resource.text,/Схема з’єднань/);
  const read=await client.readResource({uri:resource.uri});assert.equal(read.contents[0].text,resource.text);
  await assert.rejects(client.readResource({uri:'rplanner://view/floor-1/garbage'}),/mode/);
});

test('a server started manually from other code is left alone with instructions',async(t)=>{
  const app=await fixture(t,{codeVersion:'older-code'});const client=await connect(t,app.port);
  assert.match(failure(await client.callTool({name:'rplanner_get_project'})),/Ctrl\+C/);
  assert.equal((await health(app.port)).codeVersion,'older-code');
});

test('a background server left from older code is restarted with the same document',async(t)=>{
  let app;
  app=await fixture(t,{codeVersion:'older-code',launchedBy:'mcp',onShutdown:()=>{void app.close();}});
  await app.store.apply(0,[{op:'project.update',value:{name:'Збережений проєкт'}}]);
  const client=await connect(t,app.port,{RPLANNER_DATA_DIR:app.directory});
  try{
    const state=ok(await client.callTool({name:'rplanner_get_project'}));
    assert.equal(state.project.name,'Збережений проєкт');assert.equal(state.revision,1);
    const restarted=await health(app.port);assert.equal(restarted.codeVersion,CODE_VERSION);assert.equal(restarted.launchedBy,'mcp');
  }finally{
    // Stop the detached server the MCP adapter started.
    await fetch(`http://127.0.0.1:${app.port}/api/shutdown`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({workspaceId:WORKSPACE_ID})}).catch(()=>{});
    for(let i=0;i<40;i++){try{await health(app.port);await sleep(100);}catch{break;}}
  }
});
