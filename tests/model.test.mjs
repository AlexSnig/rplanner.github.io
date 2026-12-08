import test from 'node:test';
import assert from 'node:assert/strict';
import { applyCommands, demoProject, newProject, validateProject } from '../electrical/model.mjs';
import { renderPlan } from '../electrical/render.mjs';
test('a batch can create linked objects atomically without modifying its input',()=>{
  const before=newProject();
  const next=applyCommands(before,[
    {op:'add',collection:'devices',value:{id:'a',floorId:'floor-1',name:'A',x:100,y:100}},
    {op:'add',collection:'devices',value:{id:'b',floorId:'floor-1',name:'B',x:900,y:100}},
    {op:'add',collection:'cables',value:{id:'c',name:'C',from:'a',to:'b'}},
  ]);
  assert.equal(before.devices.length,0);assert.equal(next.cables[0].from,'a');assert.equal(next.devices[0].status,'planned');
  assert.throws(()=>applyCommands(next,[{op:'remove',collection:'devices',id:'a'}]),/потрібні два/);
  assert.equal(next.devices.length,2);
});
test('invalid batch does not partially apply and cannot inject unknown keys',()=>{
  const p=demoProject(),before=JSON.stringify(p);
  assert.throws(()=>applyCommands(p,[{op:'project.update',value:{name:'Changed'}},{op:'update',collection:'devices',id:'socket-1',value:{x:-1}}]),/число/);
  assert.equal(JSON.stringify(p),before);
  assert.throws(()=>applyCommands(p,[{op:'project.update',value:JSON.parse('{"__proto__":{}}')}]),/невідомі/);
});
test('imports reject invalid references, duplicate IDs and executable images',()=>{
  const p=demoProject();p.devices[1].id=p.devices[0].id;assert.throws(()=>validateProject(p),/повторний/);
  const q=demoProject();q.floors[0].background={dataUrl:'data:image/svg+xml;base64,AAAA',opacity:1};assert.throws(()=>validateProject(q),/PNG/);
  const r=demoProject();r.cables[0].circuitId='missing';assert.throws(()=>validateProject(r),/Невідоме/);
});
test('moving a device moves its rendered cable endpoint and labels are escaped',()=>{
  const p=applyCommands(demoProject(),[{op:'update',collection:'devices',id:'socket-1',value:{x:2222,name:'<script>alert(1)</script>'}}]);
  const svg=renderPlan(p);assert.match(svg,/2222,850/);assert.doesNotMatch(svg,/<script>/);assert.match(svg,/&lt;script&gt;/);
});
