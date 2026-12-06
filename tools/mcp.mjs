import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema, ListResourcesRequestSchema, ReadResourceRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { ROOT, WORKSPACE_ID } from './server.mjs';
import { CATALOG, COLLECTIONS } from '../electrical/model.mjs';
const port=Number(process.env.RPLANNER_PORT??4319);
if(!Number.isInteger(port)||port<1024||port>65535)throw new Error('RPLANNER_PORT must be 1024–65535');
const base=`http://127.0.0.1:${port}`;
let starting;
async function available(){
  try{
    const response=await fetch(`${base}/api/health`,{signal:AbortSignal.timeout(1500)});
    if(!response.ok)throw new Error(`Порт ${port} зайнятий іншим сервісом`);
    const health=await response.json();
    if(health.app!=='rplanner-electrical'||health.workspaceId!==WORKSPACE_ID)throw new Error(`Порт ${port} належить іншому робочому простору`);
    return true;
  }catch(error){if(error.cause?.code==='ECONNREFUSED')return false;throw error;}
}
async function ensureServer(){
  if(await available())return;
  if(!starting)starting=(async()=>{
    const child=spawn(process.execPath,[join(ROOT,'tools/server.mjs')],{cwd:ROOT,detached:true,stdio:'ignore',env:{...process.env,RPLANNER_PORT:String(port)}});
    let spawnError;child.once('error',(error)=>{spawnError=error;});child.unref();
    for(let i=0;i<40;i++){if(spawnError)throw spawnError;await new Promise((r)=>setTimeout(r,150));if(await available())return;}
    throw new Error('Не вдалося запустити Електроплан. Запустіть npm start у репозиторії, щоб побачити причину.');
  })().finally(()=>{starting=undefined;});
  await starting;
}
async function api(path,body){
  await ensureServer();
  const response=await fetch(`${base}/api/${path}`,{...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(15000)});
  const data=await response.json();if(!response.ok)throw new Error(`${response.status}: ${data.error}`);return data;
}
const revision={type:'integer',minimum:0,description:'Current revision returned by rplanner_get_project. Required to prevent overwriting user edits.'};
const object=(properties={},required=[])=>({type:'object',properties,required,additionalProperties:false});
const tools=[
  {name:'rplanner_get_project',description:'Read the exact active electrical project shared with the browser, current revision and undo/redo availability. All coordinates are millimetres. Call before mutations.',inputSchema:object(),annotations:{readOnlyHint:true}},
  {name:'rplanner_get_catalog',description:'List supported device types and editable collections. Project structure and examples are in the rplanner://guide resource.',inputSchema:object(),annotations:{readOnlyHint:true}},
  {name:'rplanner_apply_commands',description:'Apply 1–200 atomic commands to the visible project. Operations: add, update, remove, project.update. Collections: floors, walls, devices, circuits, cables. add.value contains fields and optional stable id; update uses id plus changed value fields; remove uses id. All references must remain valid. Moving a device updates cable endpoints. On conflict (409), reread and reconcile; never blindly retry.',inputSchema:object({expectedRevision:revision,commands:{type:'array',minItems:1,maxItems:200,items:object({op:{type:'string',enum:['add','update','remove','project.update']},collection:{type:'string',enum:COLLECTIONS},id:{type:'string'},value:{type:'object',additionalProperties:true}},['op'])}},['expectedRevision','commands'])},
  {name:'rplanner_history',description:'Undo or redo the last document change, including edits made by the user in the browser. History is shared, bounded to 30 entries, and cleared when the local server restarts.',inputSchema:object({expectedRevision:revision,action:{type:'string',enum:['undo','redo']}},['expectedRevision','action'])},
  {name:'rplanner_import_project',description:'Replace the active document with a validated version-1 project. The previous document is available via undo. Obtain the user’s intent before replacing their current work.',inputSchema:object({expectedRevision:revision,project:{type:'object',additionalProperties:true}},['expectedRevision','project'])},
  {name:'rplanner_validate',description:'Check document consistency and list unconnected devices and unassigned circuits. This is not an electrical engineering or electrical safety calculation.',inputSchema:object(),annotations:{readOnlyHint:true}},
  {name:'rplanner_get_view',description:'Render the current document as SVG, using the same renderer as the editor. Readable without opening a browser. Use rplanner_capture_view for a PNG image.',inputSchema:object({floorId:{type:'string'},mode:{type:'string',enum:['plan','wiring']}}),annotations:{readOnlyHint:true}},
  {name:'rplanner_capture_view',description:'Return a PNG of the real browser editor showing the shared project. Requires Playwright Chromium (npx playwright install chromium). Does not write screenshot files.',inputSchema:object({floorId:{type:'string'},mode:{type:'string',enum:['plan','wiring']}}),annotations:{readOnlyHint:true}},
];
const guide=`# RPlanner electrical commands\nOpen ${base}/electrical/ alongside your MCP client. The server stores the shared document in .rplanner/project.json (gitignored).\nRead the revision before every mutation. Batch dependent changes in one transaction. IDs are unique strings containing letters, digits, underscore or hyphen. Coordinates and dimensions are millimetres.\n\nAdd examples (each wrapped in {op:"add",collection:"...",value:{...}}):\nfloors: {id:"floor-2",name:"Другий поверх",width:10000,height:8000,background:null}\nwalls: {id:"w1",floorId:"floor-1",name:"Стіна",x1:1000,y1:1000,x2:5000,y2:1000,thickness:150}\ndevices: {id:"socket-new",floorId:"floor-1",type:"socket",name:"Розетка",x:2000,y:1500,rotation:0}\ncircuits: {id:"c1",name:"Коло",phase:"L1",breakerAmps:16}\ncables: {id:"wire-new",name:"Кабель",from:"panel-1",to:"socket-new",circuitId:"c1",cores:3,section:2.5,conductors:["L1","N","PE"],route:[{x:2000,y:2000}]}\n\nWalls/devices/cables have status (planned|installed|checked), notes and photos (up to 12 PNG/JPEG/WebP data URLs, max 3 MB each). Floors accept background:{dataUrl,opacity}. All endpoints must exist on the same floor. Removing referenced devices requires removing their cables in the same transaction. Removing circuits requires clearing/reassigning circuitId on cables. update.value only contains changed fields. project.update.value accepts name.\n\nDemo electrical ratings are examples, not engineering recommendations. No arbitrary shell or JavaScript tool is exposed. Every supported document property is available to both the browser and MCP. Native Android, panel-terminal internals and legacy RPlanner project migration are not implemented.\n`;
const server=new Server({name:'rplanner-electrical',version:'0.1.0'},{capabilities:{tools:{},resources:{}}});
server.setRequestHandler(ListToolsRequestSchema,async()=>({tools}));
server.setRequestHandler(ListResourcesRequestSchema,async()=>({resources:[{uri:'rplanner://guide',name:'Electrical project command guide',mimeType:'text/markdown'},{uri:'rplanner://project',name:'Active shared project',mimeType:'application/json'}]}));
server.setRequestHandler(ReadResourceRequestSchema,async({params})=>{
  if(params.uri==='rplanner://guide')return{contents:[{uri:params.uri,mimeType:'text/markdown',text:guide}]};
  if(params.uri==='rplanner://project')return{contents:[{uri:params.uri,mimeType:'application/json',text:JSON.stringify(await api('state'))}]};
  throw new Error('Unknown resource');
});
server.setRequestHandler(CallToolRequestSchema,async({params})=>{
  try{
    const args=params.arguments??{};let result;
    switch(params.name){
      case'rplanner_get_project':result=await api('state');break;
      case'rplanner_get_catalog':result={devices:CATALOG,collections:COLLECTIONS,units:'mm',guide:'rplanner://guide'};break;
      case'rplanner_apply_commands':result=await api('commands',args);break;
      case'rplanner_history':result=await api('history',args);break;
      case'rplanner_import_project':result=await api('import',args);break;
      case'rplanner_validate':result=await api('diagnostics');break;
      case'rplanner_get_view':{
        await ensureServer();const query=new URLSearchParams(args);
        const response=await fetch(`${base}/api/view?${query}`,{signal:AbortSignal.timeout(10000)});
        if(!response.ok)throw new Error(await response.text());
        return{content:[{type:'resource',resource:{uri:'rplanner://view.svg',mimeType:'image/svg+xml',text:await response.text()}}]};
      }
      case'rplanner_capture_view':{
        await ensureServer();const{chromium}=await import('@playwright/test');
        const browser=await chromium.launch({headless:true,...(process.env.RPLANNER_CHROMIUM?{executablePath:process.env.RPLANNER_CHROMIUM}:{})});
        try{
          const page=await browser.newPage({viewport:{width:1440,height:1000}});
          await page.goto(`${base}/electrical/`);await page.waitForFunction(()=>Boolean(window.rplanner));
          await page.evaluate((options)=>window.rplanner.setView(options),args);
          const png=await page.screenshot();
          return{content:[{type:'image',mimeType:'image/png',data:png.toString('base64')}]};
        }finally{await browser.close();}
      }
      default:throw new Error('Unknown tool');
    }
    return{content:[{type:'text',text:JSON.stringify(result)}]};
  }catch(error){return{isError:true,content:[{type:'text',text:error.message}]};}
});
await server.connect(new StdioServerTransport());
