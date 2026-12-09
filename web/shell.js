import {listServices,isOpen,parseClock,timeLabel} from '../domain/community.js';
import {make,button,getJson,alertText,marker,loadingBlock} from './dom.js';

const list=document.getElementById('facility-list');
const panel=document.getElementById('feature-panel');
const filter=document.getElementById('filters');
const status=document.getElementById('status');
const controls=document.getElementById('view-controls');
const count=document.getElementById('facility-count');
const title=document.getElementById('selected-title');

const day=document.getElementById('day');
const clock=document.getElementById('clock');
const category=document.getElementById('category');
const query=document.getElementById('query');
const openOnly=document.getElementById('open-only');
const accessibleOnly=document.getElementById('accessible-only');

const state={
  services:[],
  criteria:{day:Number(day.value),minutes:parseClock(clock.value),category:category.value,
    text:query.value,openOnly:openOnly.checked,accessibleOnly:accessibleOnly.checked},
  service:null,
  feature:null,
  route:null,
  generation:0,
};

function setStatus(text) {
  status.textContent=text;
}

function updateControls() {
  controls.replaceChildren();
  if (!state.service) return;
  controls.append(button('路线规划','route-view'),button('服务时段','slots-view'),button('返回列表','close-view'));
}

function drawCards() {
  const all=listServices(state.services,state.criteria);
  count.textContent=all.length+' 处服务';
  count.dataset.total=all.length;
  const fragment=document.createDocumentFragment();
  for (const service of all) {
    const card=make('article','',{class:'facility','data-facility':service.id});
    const open=isOpen(service,state.criteria.day,state.criteria.minutes);
    card.append(make('span',service.category,{class:'category'}),make('h2',service.title),
      make('p',service.description),make('p',timeLabel(service.opens)+'–'+timeLabel(service.closes)),
      make('span',open?'开放中':'未开放',{class:open?'badge open':'badge','data-open':open}),
      button('查看服务',undefined,{'data-service':service.id}));
    fragment.append(card);
  }
  if (!all.length) fragment.append(make('p','没有符合条件的服务'));
  list.replaceChildren(fragment);
  return all;
}

function closeFeature() {
  state.generation++;
  state.feature=null;
  state.service=null;
  state.route=null;
  panel.hidden=true;
  panel.dataset.ready='';
  panel.dataset.busy='';
  panel.replaceChildren();
  controls.replaceChildren();
  title.textContent='';
}

function selectService(id) {
  const service=state.services.find(item=>item.id===id);
  if (!service) return;
  state.generation++;
  state.feature=null;
  state.service=service;
  state.route=null;
  title.textContent=service.title;
  panel.hidden=false;
  panel.dataset.ready='false';
  panel.dataset.busy='';
  panel.replaceChildren(make('p','请选择路线规划或服务时段。'));
  updateControls();
  setStatus('已选择 '+service.title);
}

function isCurrentGeneration(generation) {
  return state.generation===generation;
}

async function displayFeature(feature) {
  const service=state.service;
  if (!service) return;
  const generation=++state.generation;
  state.feature=feature;
  panel.hidden=false;
  panel.dataset.ready='false';
  panel.dataset.busy='true';
  panel.replaceChildren(loadingBlock(feature==='route'?'正在加载路线功能…':'正在加载时段功能…'));
  marker(feature+'-load-begin');
  try {
    if (feature==='route') {
      // 脚本与数据并行获取；脚本就绪后立即挂载操作区，数据到达后只更新结果区域，
      // 出行模式与路线操作控件不会因异步内容出现而移位。
      const modulePromise=import('./features/wayfinding.js');
      const graphPromise=getJson('/data/graph');
      const module=await modulePromise;
      if (!isCurrentGeneration(generation)) return;
      const handle=module.mountWayfinding(panel,{
        service,criteria:state.criteria,graphPromise,
        isCurrent:()=>isCurrentGeneration(generation),
        onCalculated(result){ if (isCurrentGeneration(generation)) state.route=result; },
      });
      await handle.ready;
      if (!isCurrentGeneration(generation)) return;
    } else if (feature==='slots') {
      const modulePromise=import('./features/timetable.js');
      const windowsPromise=getJson('/data/windows/'+encodeURIComponent(service.id));
      const module=await modulePromise;
      if (!isCurrentGeneration(generation)) return;
      const handle=module.mountTimetable(panel,{
        service,criteria:state.criteria,windowsPromise,
        travelSeconds:state.route?.status==='reachable'?state.route.seconds:null,
        isCurrent:()=>isCurrentGeneration(generation),
      });
      await handle.ready;
      if (!isCurrentGeneration(generation)) return;
    } else throw new Error('未知服务功能');
    panel.dataset.ready='true';
    panel.dataset.busy='false';
    marker(feature+'-load-end');
  } catch(error) {
    if (!isCurrentGeneration(generation)) return;
    panel.dataset.ready='error';
    panel.dataset.busy='false';
    alertText(panel,error.message);
    setStatus('加载失败，可重新选择功能');
  }
}

filter.addEventListener('submit',event=>{
  event.preventDefault();
  marker('search-begin');
  try {
    state.criteria={day:Number(day.value),minutes:parseClock(clock.value),category:category.value,text:query.value,
      openOnly:openOnly.checked,accessibleOnly:accessibleOnly.checked};
    drawCards();
    closeFeature();
    setStatus('已更新查询结果');
    marker('search-end');
  } catch(error) {
    setStatus(error.message);
  }
});

list.addEventListener('click',event=>{
  const id=event.target.closest('[data-service]')?.dataset.service;
  if (id) selectService(id);
});

controls.addEventListener('click',event=>{
  const action=event.target.closest('button')?.id;
  if (action==='route-view') void displayFeature('route');
  else if (action==='slots-view') void displayFeature('slots');
  else if (action==='close-view') closeFeature();
});

async function boot() {
  marker('guide-begin');
  try {
    const data=await getJson('/data/services');
    state.services=data.services;
    drawCards();
    document.body.dataset.ready='true';
    setStatus('服务信息已载入');
    marker('guide-ready');
  } catch(error) {
    document.body.dataset.ready='error';
    alertText(list,error.message);
    setStatus('无法加载服务');
  }
}
void boot();
