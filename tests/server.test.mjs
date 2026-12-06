import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { startServer } from '../tools/server.mjs';
import { ProjectStore } from '../tools/store.mjs';
async function fixture(t){const directory=await mkdtemp(join(tmpdir(),'rplanner-test-'));const app=await startServer({port:0,directory});t.after(async()=>{await app.close();await rm(directory,{recursive:true,force:true});});return{...app,directory,base:`http://127.0.0.1:${app.server.address().port}`};}
const post=(base,path,body,headers={})=>fetch(`${base}/api/${path}`,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
test('HTTP commands persist, shared undo/redo works, and stale changes are refused',async(t)=>{
  const{base,store,directory}=await fixture(t);const initial=store.get();
  const commands=[{op:'project.update',value:{name:'Кухня'}}];
  assert.equal((await post(base,'commands',{expectedRevision:initial.revision,commands})).status,200);
  assert.equal((await post(base,'commands',{expectedRevision:initial.revision,commands})).status,409);
  assert.equal((await new ProjectStore(directory).open()).get().project.name,'Кухня');
  await post(base,'history',{expectedRevision:1,action:'undo'});assert.equal(store.get().project.name,initial.project.name);
  await post(base,'history',{expectedRevision:2,action:'redo'});assert.equal(store.get().project.name,'Кухня');
});
test('simultaneous writers cannot overwrite each other',async(t)=>{
  const{base,store}=await fixture(t);
  const statuses=await Promise.all(['One','Two'].map(async(name)=>(await post(base,'commands',{expectedRevision:0,commands:[{op:'project.update',value:{name}}]})).status));
  assert.deepEqual(statuses.sort(),[200,409]);assert.equal(store.get().revision,1);
});
test('cross-origin, DNS rebinding, private-file reads and invalid mutations are blocked',async(t)=>{
  const{base,store}=await fixture(t);const body={expectedRevision:0,commands:[{op:'project.update',value:{name:'Bad'}}]};
  assert.equal((await post(base,'commands',body,{Origin:'https://untrusted.example'})).status,403);
  const hostileHostStatus=await new Promise((resolve,reject)=>{const req=request(`${base}/api/state`,{headers:{Host:'attacker.example'}},(res)=>{res.resume();resolve(res.statusCode);});req.on('error',reject);req.end();});
  assert.equal(hostileHostStatus,403);
  assert.equal((await fetch(`${base}/.rplanner/project.json`)).status,404);
  assert.equal((await post(base,'commands',body,{'Content-Type':'text/plain'})).status,415);
  assert.equal((await post(base,'import',{expectedRevision:0,project:{}})).status,400);
  assert.equal(store.get().revision,0);
});
test('a corrupt saved document is not silently replaced',async()=>{
  const directory=await mkdtemp(join(tmpdir(),'rplanner-corrupt-'));
  try{const file=join(directory,'project.json');await writeFile(file,'{broken');await assert.rejects(new ProjectStore(directory).open(),/без змін/);assert.equal(await readFile(file,'utf8'),'{broken');}
  finally{await rm(directory,{recursive:true,force:true});}
});
