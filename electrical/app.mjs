import { CATALOG, STATUSES, COLLECTIONS, applyCommands, demoProject, newProject, validateProject, diagnostics } from './model.mjs';
import { renderPlan, escapeXml as esc } from './render.mjs';
const $ = (id) => document.getElementById(id);
const STORAGE_KEY = 'rplanner.electrical.v1';
const statusNames = { planned:'Заплановано', installed:'Встановлено', checked:'Перевірено' };
let state, local = false, past = [], future = [], selected = null, floorId, mode = 'plan', tool = 'select', pending = null, grid = true, zoom = 1, toastTimer, drag = null, suppressClick = false;
let inspectorKey=null, inspectorRevision=null, formDirty=false;
function toast(message) { clearTimeout(toastTimer); $('toast').textContent = message; $('toast').hidden = false; toastTimer = setTimeout(() => { $('toast').hidden = true; }, 5000); }
function showError(error) { toast(error.message); $('saved').textContent = 'Перевірте повідомлення'; }
function accept(next) {
  if (state && next.revision < state.revision) return;
  state = next;
  if (!state.project.floors.some((f) => f.id === floorId)) floorId = state.project.floors[0].id;
  if (selected && !state.project[selected.collection].some((x) => x.id === selected.id)) selected = null;
  paint();
}
async function request(path, body) {
  const response = await fetch(`/api/${path}`, { ...(body ? { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body) } : {}), signal:AbortSignal.timeout(10000) });
  const data = await response.json();
  if (!response.ok) { if (response.status === 409) accept(await request('state')); throw new Error(data.error || `HTTP ${response.status}`); }
  return data;
}
async function change(kind, payload, expectedRevision = state.revision) {
  $('saved').textContent = 'Збереження…';
  if (!local) { const next = await request(kind, { expectedRevision, ...payload }); accept(next); return structuredClone(next); }
  const commit = () => {
    const current = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (current && current.revision !== expectedRevision) { past=[];future=[];accept(current); throw new Error('Документ змінено в іншій вкладці. Повторіть дію.'); }
    let project, nextPast = [...past], nextFuture = [...future];
    if (kind === 'commands') { project = applyCommands(state.project, payload.commands); nextPast.push(state.project); nextFuture = []; }
    else if (kind === 'import') { project = validateProject(structuredClone(payload.project)); nextPast.push(state.project); nextFuture = []; }
    else if (payload.action === 'undo' && past.length) { project = nextPast.pop(); nextFuture.push(state.project); }
    else if (payload.action === 'redo' && future.length) { project = nextFuture.pop(); nextPast.push(state.project); }
    else throw new Error('Історія порожня');
    const next = { project, revision: expectedRevision+1 };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    past = nextPast.slice(-30); future = nextFuture.slice(-30);
    accept({ ...next, canUndo:!!past.length, canRedo:!!future.length });
    return structuredClone(state);
  };
  return navigator.locks ? navigator.locks.request(STORAGE_KEY, commit) : commit();
}
const execute = (commands, revision) => change('commands', { commands }, revision);
const run = (promise) => { promise.catch(showError); };
function setTool(value) {
  tool=value;pending=null;
  document.querySelectorAll('[data-tool]').forEach((button) => button.classList.toggle('active', button.dataset.tool === tool));
  $('hint').textContent = tool === 'select' ? 'Виберіть або перетягніть елемент · Delete — видалити' : tool === 'wall' ? 'Клацніть початок і кінець стіни · Esc — скасувати' : tool === 'cable' ? 'Клацніть два пристрої для прокладання кабелю' : 'Клацніть на плані, щоб додати обладнання';
}
function paint() {
  const p = state.project, f = p.floors.find((f) => f.id === floorId);
  $('project-title').textContent = p.name;
  $('floor').innerHTML = p.floors.map((f) => `<option value="${esc(f.id)}" ${f.id === floorId?'selected':''}>${esc(f.name)}</option>`).join('');
  $('drawing-label').textContent = `${f.name} / ${mode==='plan' ? 'План електрики' : 'Схема з’єднань'}`;
  $('stage').innerHTML = renderPlan(p,{floorId,mode,selectedId:selected?.id,grid});
  $('stage').style.width = `${zoom*100}%`;
  $('saved').textContent = local ? 'У цьому браузері' : 'Збережено на ПК';
  $('undo').disabled = !state.canUndo; $('redo').disabled = !state.canRedo;
  $('stats').textContent = `${p.devices.length} пристроїв  ·  ${p.cables.length} кабелів  ·  ${p.circuits.length} кіл`;
  $('circuits').innerHTML = p.circuits.map((c) => `<button class="circuit-row" data-circuit="${esc(c.id)}">${esc(c.name)}<small>${c.phase} · ${c.breakerAmps} A</small></button>`).join('') || '<span class="small">Ще немає кіл</span>';
  inspector();
}
const field = (name, label, value, type='text') => `<label>${label}<input name="${name}" type="${type}" value="${esc(value??'')}" ${type==='number'?'step="any"':''}></label>`;
const choice = (name, label, value, options) => `<label>${label}<select name="${name}">${options.map(([id,title]) => `<option value="${esc(id)}" ${id===value?'selected':''}>${esc(title)}</option>`).join('')}</select></label>`;
function inspector() {
  const p=state.project, f=p.floors.find((f)=>f.id===floorId), item=selected && p[selected.collection].find((x)=>x.id===selected.id);
  const target=$('inspector-content');
  const key=item?`${selected.collection}:${item.id}`:`floor:${floorId}`;
  if(formDirty&&inspectorKey===key){
    if(inspectorRevision!==state.revision&&!$('refresh-properties')){
      const refresh=document.createElement('button');refresh.id='refresh-properties';refresh.className='danger';refresh.textContent='Проєкт змінено. Оновити поля';
      refresh.onclick=()=>{formDirty=false;inspector();};target.prepend(refresh);
    }
    return;
  }
  formDirty=false;inspectorKey=key;inspectorRevision=state.revision;
  target.oninput=()=>{formDirty=true;};
  if (!item) {
    const warnings=diagnostics(p).warnings;
    target.innerHTML=`<div class="empty-icon">▧</div><h2>Ваш план електрики</h2><p class="subtitle">Розміщуйте обладнання, прокладайте кабелі та зберігайте деталі в одному місці.</p><form id="floor-form">${field('name','Назва поверху',f.name)}<div class="fields">${field('width','Ширина, мм',f.width,'number')}${field('height','Висота, мм',f.height,'number')}</div><button class="primary" type="submit">Застосувати</button></form><p class="small">Розміри підкладки відповідають розмірам поверху. Вкажіть фактичні розміри перед кресленням.</p><button id="background" style="width:100%">＋ План як підкладка</button>${f.background?'<button id="remove-background" class="text-button">Прибрати підкладку</button>':''}<div class="summary-cards"><div><strong>${p.devices.filter((d)=>d.floorId===floorId).length}</strong>ПРИСТРОЇВ</div><div><strong>${p.walls.filter((w)=>w.floorId===floorId).length}</strong>СТІН</div></div><hr><button id="inspector-add-circuit" class="text-button">＋ Додати електричне коло</button>${p.floors.length>1?'<p><button id="remove-floor" class="text-button danger">Видалити порожній поверх</button></p>':''}<p class="small">Демонстраційні номінали в прикладі — лише дані для показу редактора.</p>${warnings.length?`<details><summary class="small">Зауваження до документа: ${warnings.length}</summary><ul class="validation-list">${warnings.map((w)=>`<li>${esc(w.message)}</li>`).join('')}</ul><p class="small">${esc(diagnostics(p).scope)}</p></details>`:''}`;
    $('floor-form').onsubmit=(e)=>{e.preventDefault();const data=new FormData(e.target);run(execute([{op:'update',collection:'floors',id:f.id,value:{name:data.get('name'),width:Number(data.get('width')),height:Number(data.get('height'))}}],inspectorRevision).then(()=>{formDirty=false;inspector();}));};
    $('background').onclick=()=>$('background-file').click();
    if($('remove-background')) $('remove-background').onclick=()=>run(execute([{op:'update',collection:'floors',id:f.id,value:{background:null}}]));
    if($('remove-floor')) $('remove-floor').onclick=()=>run(execute([{op:'remove',collection:'floors',id:f.id}]));
    $('inspector-add-circuit').onclick=addCircuit;
    return;
  }
  let extra='';
  if(selected.collection==='devices') extra=`${choice('type','Тип обладнання',item.type,CATALOG.map((t)=>[t.id,t.name]))}<div class="fields">${field('x','X, мм',item.x,'number')}${field('y','Y, мм',item.y,'number')}${field('rotation','Поворот, °',item.rotation,'number')}</div>`;
  if(selected.collection==='walls') extra=`<div class="fields">${['x1','y1','x2','y2'].map((key)=>field(key,`${key.toUpperCase()}, мм`,item[key],'number')).join('')}${field('thickness','Товщина, мм',item.thickness,'number')}</div>`;
  if(selected.collection==='circuits') extra=`${choice('phase','Фаза',item.phase,['L1','L2','L3'].map((x)=>[x,x]))}${field('breakerAmps','Номінал автомата, A',item.breakerAmps,'number')}`;
  if(selected.collection==='cables') extra=`${choice('from','Звідки',item.from,p.devices.map((d)=>[d.id,d.name]))}${choice('to','Куди',item.to,p.devices.map((d)=>[d.id,d.name]))}${choice('circuitId','Електричне коло',item.circuitId??'',[['','Не призначено'],...p.circuits.map((c)=>[c.id,c.name])])}<div class="fields">${field('cores','Кількість жил',item.cores,'number')}${field('section','Переріз, мм²',item.section,'number')}</div>${field('conductors','Жили через кому',item.conductors.join(', '))}<label>Точки маршруту · x,y; x,y<textarea name="route">${esc(item.route.map((r)=>`${r.x},${r.y}`).join('; '))}</textarea></label>`;
  target.innerHTML=`<h2>${esc(item.name)}</h2><p class="subtitle">${selected.collection==='circuits'?'Електричне коло':'Властивості елемента'} · ${esc(item.id.slice(0,16))}</p><form id="item-form">${field('name','Назва',item.name)}${extra}${'status'in item?choice('status','Статус документації',item.status,STATUSES.map((s)=>[s,statusNames[s]])):''}<label>Нотатки<textarea name="notes">${esc(item.notes??'')}</textarea></label><button class="primary" type="submit">Застосувати зміни</button></form>${'photos'in item?`<hr><div class="section-label">ФОТОГРАФІЇ <span>${item.photos.length}/12</span></div><div class="photos">${item.photos.map((photo)=>`<img src="${esc(photo)}" alt="Фото елемента">`).join('')}</div><div class="photo-action"><button id="add-photo">＋ Фото</button><button id="clear-photos" ${item.photos.length?'':'disabled'}>Очистити</button></div>`:''}<hr><button id="delete-item" class="danger" style="width:100%">Видалити елемент</button>`;
  const captured={...selected}, revision=state.revision;
  $('item-form').onsubmit=(e)=>{
    e.preventDefault();const data=Object.fromEntries(new FormData(e.target));
    for(const key of ['x','y','rotation','x1','y1','x2','y2','thickness','cores','section','breakerAmps']) if(key in data)data[key]=Number(data[key]);
    if('circuitId'in data)data.circuitId=data.circuitId||null;
    if('conductors'in data)data.conductors=data.conductors.split(',').map((s)=>s.trim()).filter(Boolean);
    if('route'in data)data.route=data.route.trim()?data.route.split(';').map((pair)=>{const [x,y]=pair.split(',').map(Number);return{x,y};}):[];
    run(execute([{op:'update',...captured,value:data}],revision).then(()=>{formDirty=false;inspector();}));
  };
  $('delete-item').onclick=removeSelected;
  if($('add-photo'))$('add-photo').onclick=()=>$('photo-file').click();
  if($('clear-photos'))$('clear-photos').onclick=()=>run(execute([{op:'update',...captured,value:{photos:[]}}]));
}
function removeSelected(){
  if(!selected)return;
  const commands=[];
  if(selected.collection==='devices')for(const cable of state.project.cables.filter((c)=>c.from===selected.id||c.to===selected.id))commands.push({op:'remove',collection:'cables',id:cable.id});
  if(selected.collection==='circuits')for(const cable of state.project.cables.filter((c)=>c.circuitId===selected.id))commands.push({op:'update',collection:'cables',id:cable.id,value:{circuitId:null}});
  commands.push({op:'remove',...selected});run(execute(commands));
}
function coords(event){
  const svg=$('plan-svg'), point=new DOMPoint(event.clientX,event.clientY).matrixTransform(svg.getScreenCTM().inverse());
  const f=state.project.floors.find((f)=>f.id===floorId);
  return{x:Math.max(0,Math.min(f.width,Math.round(point.x/50)*50)),y:Math.max(0,Math.min(f.height,Math.round(point.y/50)*50))};
}
function addCircuit(){const name=prompt('Назва електричного кола','Нове коло');if(name)run(execute([{op:'add',collection:'circuits',value:{name}}]));}
function download(name,content,type){const url=URL.createObjectURL(new Blob([content],{type}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);}
async function readImage(file){
  if(!file||file.size>3_000_000||!['image/png','image/jpeg','image/webp'].includes(file.type))throw new Error('Оберіть PNG, JPEG або WebP до 3 МБ');
  return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(new Error('Не вдалося прочитати зображення'));r.readAsDataURL(file);});
}
function setMode(value){mode=value;pending=null;selected=null;setTool('select');$('plan-tab').classList.toggle('active',mode==='plan');$('wiring-tab').classList.toggle('active',mode==='wiring');paint();}
async function initialize(){
  try{
    const response=await fetch('/api/health',{signal:AbortSignal.timeout(2000)});
    local=!response.ok||(await response.json()).app!=='rplanner-electrical';
  }catch{local=true;}
  if(local){
    const saved=localStorage.getItem(STORAGE_KEY);
    const initial=saved?JSON.parse(saved):{project:demoProject(),revision:0};
    validateProject(initial.project);
    if(!saved)localStorage.setItem(STORAGE_KEY,JSON.stringify(initial));
    accept(initial);$('connection').textContent='Локально у браузері';$('connection-detail').textContent='MCP доступний через npm start';
    addEventListener('storage',(e)=>{if(e.key===STORAGE_KEY&&e.newValue){try{const next=JSON.parse(e.newValue);validateProject(next.project);past=[];future=[];accept(next);}catch(error){showError(error);}}});
  }else{
    accept(await request('state'));$('connection').textContent='Спільний стан · MCP';$('connection-detail').textContent='Збереження на цьому комп’ютері';
    const events=new EventSource('/api/events');
    events.onmessage=(event)=>{if(Number(event.data)>state.revision)run(request('state').then(accept));};
    events.onerror=()=>{$('connection').textContent='Перепідключення…';};
    events.onopen=()=>{$('connection').textContent='Спільний стан · MCP';};
  }
  $('catalog').innerHTML=CATALOG.map((t)=>`<button data-tool="${t.id}" title="${esc(t.name)}"><span class="symbol" style="color:${t.color}">${t.symbol}</span>${esc(t.name)}</button>`).join('');
  document.querySelectorAll('[data-tool]').forEach((b)=>b.onclick=()=>{if(mode!=='plan')setMode('plan');setTool(b.dataset.tool);});
  $('floor').onchange=(e)=>{floorId=e.target.value;selected=null;pending=null;paint();};
  $('add-floor').onclick=()=>{const name=prompt('Назва поверху','Новий поверх');if(name)run(execute([{op:'add',collection:'floors',value:{name}}]));};
  $('add-circuit').onclick=addCircuit;
  $('project-title').onclick=()=>{const name=prompt('Назва проєкту',state.project.name);if(name)run(execute([{op:'project.update',value:{name}}]));};
  $('circuits').onclick=(e)=>{const b=e.target.closest('[data-circuit]');if(b){selected={collection:'circuits',id:b.dataset.circuit};inspector();}};
  $('plan-tab').onclick=()=>setMode('plan');$('wiring-tab').onclick=()=>setMode('wiring');
  $('undo').onclick=()=>run(change('history',{action:'undo'}));$('redo').onclick=()=>run(change('history',{action:'redo'}));
  $('grid').onclick=()=>{grid=!grid;$('grid').classList.toggle('active',grid);paint();};
  const zoomBy=(delta)=>{zoom=Math.max(.5,Math.min(3,zoom+delta));$('zoom-value').textContent=`${Math.round(zoom*100)}%`;paint();};
  $('zoom-in').onclick=()=>zoomBy(.25);$('zoom-out').onclick=()=>zoomBy(-.25);
  $('export-json').onclick=()=>download('electrical-project.json',JSON.stringify(state.project,null,2),'application/json');
  $('export-svg').onclick=()=>download('electrical-plan.svg',renderPlan(state.project,{floorId,mode,grid:false}),'image/svg+xml');
  $('print').onclick=()=>window.print();$('import').onclick=()=>$('import-file').click();
  $('import-file').onchange=()=>run((async()=>{const file=$('import-file').files[0];if(!file)return;if(file.size>16_000_000)throw new Error('Файл перевищує 16 МБ');const project=JSON.parse(await file.text());validateProject(project);if(confirm('Відкрити цей проєкт замість поточного? Дію можна скасувати.'))await change('import',{project});$('import-file').value='';})());
  $('new-project').onclick=()=>{const name=prompt('Назва нового проєкту');if(name&&confirm('Замінити поточний проєкт новим? Дію можна скасувати.'))run(change('import',{project:newProject(name)}));};
  $('background-file').onchange=()=>{const targetFloor=floorId,revision=state.revision;run((async()=>{const dataUrl=await readImage($('background-file').files[0]);await execute([{op:'update',collection:'floors',id:targetFloor,value:{background:{dataUrl,opacity:.45}}}],revision);$('background-file').value='';})());};
  $('photo-file').onchange=()=>{const captured=selected&&{...selected},revision=state.revision;run((async()=>{if(!captured)return;const photo=await readImage($('photo-file').files[0]);const item=state.project[captured.collection].find((x)=>x.id===captured.id);await execute([{op:'update',...captured,value:{photos:[...item.photos,photo]}}],revision);$('photo-file').value='';})());};
  $('stage').onclick=(event)=>{
    if(suppressClick){suppressClick=false;return;}const hit=event.target.closest('[data-id]');
    if(tool==='select'||mode==='wiring'){selected=hit?{id:hit.dataset.id,collection:hit.dataset.collection}:null;paint();return;}
    const point=coords(event);
    if(tool==='wall'){
      if(!pending){pending=point;toast('Тепер клацніть кінець стіни');return;}
      const start=pending;pending=null;run(execute([{op:'add',collection:'walls',value:{floorId,name:`Стіна ${state.project.walls.length+1}`,x1:start.x,y1:start.y,x2:point.x,y2:point.y}}]));return;
    }
    if(tool==='cable'){
      if(!hit||hit.dataset.collection!=='devices'){toast('Оберіть пристрій на плані');return;}
      if(!pending){pending=hit.dataset.id;toast('Оберіть другий пристрій');return;}
      const from=pending;pending=null;run(execute([{op:'add',collection:'cables',value:{name:`Кабель ${state.project.cables.length+1}`,from,to:hit.dataset.id,circuitId:state.project.circuits[0]?.id??null}}]));return;
    }
    const type=CATALOG.find((t)=>t.id===tool);
    if(type)run(execute([{op:'add',collection:'devices',value:{floorId,type:tool,name:`${type.name} ${state.project.devices.length+1}`,...point}}]));
  };
  $('stage').onpointerdown=(event)=>{
    if(tool!=='select'||mode!=='plan'||event.button!==0)return;
    const hit=event.target.closest('[data-collection="devices"]');if(!hit)return;
    const device=state.project.devices.find((d)=>d.id===hit.dataset.id);drag={id:device.id,start:coords(event),x:device.x,y:device.y,revision:state.revision,moved:false};$('stage').setPointerCapture(event.pointerId);
  };
  $('stage').onpointermove=(event)=>{
    if(!drag)return;const p=coords(event);drag.moved ||= Math.hypot(p.x-drag.start.x,p.y-drag.start.y)>50;
    if(drag.moved){const floor=state.project.floors.find((f)=>f.id===floorId);drag.next={x:Math.max(0,Math.min(floor.width,drag.x+p.x-drag.start.x)),y:Math.max(0,Math.min(floor.height,drag.y+p.y-drag.start.y))};const node=[...$('stage').querySelectorAll('[data-id]')].find((n)=>n.dataset.id===drag.id);node?.setAttribute('transform',`translate(${drag.next.x} ${drag.next.y})`);}
  };
  $('stage').onpointerup=()=>{if(!drag)return;const done=drag;drag=null;suppressClick=true;selected={collection:'devices',id:done.id};if(done.moved)run(execute([{op:'update',collection:'devices',id:done.id,value:done.next}],done.revision));else paint();};
  $('stage').onpointercancel=()=>{drag=null;paint();};
  addEventListener('keydown',(e)=>{
    if(['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName))return;
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='z'){e.preventDefault();run(change('history',{action:e.shiftKey?'redo':'undo'}));}
    else if(e.key==='Escape'){setTool('select');selected=null;paint();}
    else if(e.key==='Delete')removeSelected();
    else if(e.key.toLowerCase()==='v')setTool('select');
    else if(e.key.toLowerCase()==='w')setTool('wall');
    else if(e.key.toLowerCase()==='c')setTool('cable');
  });
  window.rplanner=Object.freeze({
    getState:()=>structuredClone(state),
    apply:(commands,expectedRevision)=>execute(commands,expectedRevision),
    history:(action,expectedRevision)=>change('history',{action},expectedRevision),
    importProject:(project,expectedRevision)=>change('import',{project},expectedRevision),
    exportSVG:()=>renderPlan(state.project,{floorId,mode,grid:false}),
    setView:(options={})=>{if(options.floorId){if(!state.project.floors.some((f)=>f.id===options.floorId))throw new Error('Невідомий поверх');floorId=options.floorId;}if(options.mode&&!['plan','wiring'].includes(options.mode))throw new Error('Невідомий вигляд');setMode(options.mode??mode);return{floorId,mode};},
    catalog:()=>structuredClone(CATALOG),validate:()=>diagnostics(state.project),
  });
  setTool('select');
}
initialize().catch((error)=>{showError(error);$('connection').textContent='Не вдалося відкрити дані';$('saved').textContent='Помилка';$('hint').textContent='Збережені дані залишено без змін. '+error.message;});
