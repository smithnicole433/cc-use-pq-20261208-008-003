import {createCommunity,pointInDay,entrances,categories} from '../domain/community.js';

const validFacilities=new Set(createCommunity().services.map(item=>item.id));

function bounded(value,min,max,field,integer=true) {
  if(!Number.isFinite(value)||value<min||value>max||(integer&&!Number.isInteger(value))) {
    throw new Error('无效工况 '+field);
  }
  return value;
}

export function scenario(raw) {
  if(!raw||!/^[-a-z0-9]{1,48}$/.test(raw.name)) throw new Error('无效工况名称');
  const service=raw.service??'care';
  const actions=raw.actions??['route','slots'];
  if(!validFacilities.has(service)||!Array.isArray(actions)||!actions.length||
      actions.some(action=>!['route','slots'].includes(action))||
      new Set(actions).size!==actions.length) throw new Error('无效功能轨迹');
  if(actions.includes('route')&&actions.includes('slots')&&actions[0]!=='route') {
    throw new Error('组合轨迹需先规划路线');
  }
  const day=raw.day??1, minutes=raw.minutes??600;
  pointInDay(day,minutes);
  const mode=raw.mode??'stepfree';
  if(!['walk','stepfree'].includes(mode)) throw new Error('无效路线模式');
  const from=raw.from??'gate';
  if(!entrances.some(item=>item.id===from)) throw new Error('未知入口');
  const category=raw.category??'';
  if(category&&!categories.includes(category)) throw new Error('未知服务类别');
  const closedEdges=raw.closedEdges??[];
  if(!Array.isArray(closedEdges)||new Set(closedEdges).size!==closedEdges.length) throw new Error('无效关闭通道');
  createCommunity({closedEdges});
  return {
    name:raw.name,service,actions:[...actions],day,minutes,mode,from,category,closedEdges:[...closedEdges],
    extra:bounded(raw.extra??0,0,500, 'extra'),
    people:bounded(raw.people??1,1,12,'people'),
    samples:bounded(raw.samples??1,1,5,'samples'),
    latency:bounded(raw.latency??15,0,2000,'latency'),
    throughput:bounded(raw.throughput??20000,64,1000000,'throughput'),
    cpu:bounded(raw.cpu??1,1,8,'cpu',false),
    servicesDelay:bounded(raw.servicesDelay??0,0,5000,'servicesDelay'),
    graphDelay:bounded(raw.graphDelay??0,0,5000,'graphDelay'),
    windowsDelay:bounded(raw.windowsDelay??0,0,5000,'windowsDelay'),
    width:bounded(raw.width??1100,320,1920,'width'),
    height:bounded(raw.height??800,400,1440,'height'),
    textScale:bounded(raw.textScale??1,1,1.6,'textScale',false),
  };
}

export function scenarioList(raw) {
  if(!Array.isArray(raw)||!raw.length||raw.length>10) throw new Error('工况数量无效');
  const list=raw.map(scenario);
  if(new Set(list.map(item=>item.name)).size!==list.length) throw new Error('重复工况');
  return list;
}

/*
 * 窄屏大字号可见布局稳定性矩阵：
 * 390px 宽、1.3–1.6 倍字号，覆盖常规工况与慢速弱网工况，
 * 以及单层/多层路线、不同时段数量和无台阶不可达反馈。
 */
export const stabilityScenarioRaw=[
  {name:'narrow-13-normal',service:'care',actions:['route','slots'],
    width:390,height:844,textScale:1.3,samples:1},
  {name:'narrow-16-normal',service:'care',actions:['route','slots'],
    width:390,height:844,textScale:1.6,samples:1},
  {name:'narrow-14-slow',service:'care',actions:['route','slots'],
    width:390,height:844,textScale:1.4,cpu:3,latency:70,throughput:3000,
    graphDelay:120,windowsDelay:160,samples:1},
  {name:'narrow-16-slow',service:'care',actions:['route','slots'],
    width:390,height:844,textScale:1.6,cpu:3,latency:70,throughput:3000,
    graphDelay:180,windowsDelay:220,samples:1},
  {name:'narrow-16-meal',service:'canteen',actions:['slots'],minutes:620,people:12,
    width:390,height:844,textScale:1.6,cpu:2,latency:65,throughput:3000,windowsDelay:150,samples:1},
  {name:'narrow-15-blocked',service:'care',actions:['route'],mode:'stepfree',closedEdges:['edge-8'],
    width:390,height:844,textScale:1.5,graphDelay:140,samples:1},
  {name:'narrow-15-meal-route',service:'canteen',actions:['route','slots'],minutes:620,
    width:390,height:844,textScale:1.5,cpu:2,latency:60,throughput:3000,
    graphDelay:130,windowsDelay:170,samples:1},
];

export const stabilityScenarios=scenarioList(stabilityScenarioRaw);

export const defaultScenarios=[
  {name:'desk-care',service:'care',mode:'stepfree',samples:1},
  {name:'small-meal',service:'canteen',actions:['slots'],width:390,height:844,textScale:1.3,
    cpu:3,latency:65,throughput:3000,windowsDelay:150,samples:1,minutes:620},
  {name:'stair-alternative',service:'care',mode:'stepfree',actions:['route'],closedEdges:['edge-8'],
    graphDelay:100,width:390,height:800,samples:1},
  ...stabilityScenarioRaw,
];
