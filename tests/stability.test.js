import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {examine} from '../observatory/examine.js';
import {scenarioList,stabilityScenarioRaw} from '../observatory/scenarios.js';
import {analyzeStability} from '../observatory/stability.js';

let directory,report;
const matrix=scenarioList(stabilityScenarioRaw);

before(async()=>{
  directory=await fs.mkdtemp(path.join(os.tmpdir(),'guide-stability-'));
  const result=await examine({scenarios:stabilityScenarioRaw,layouts:['lazy'],output:directory});
  report=result.report;
});
after(async()=>{
  await fs.rm(directory,{recursive:true,force:true});
});

function scenarioCheck(gateResult,name,metric) {
  const scenario=gateResult.scenarios.find(item=>item.spec.name===name);
  assert.ok(scenario,'缺少工况 '+name);
  const check=scenario.checks.find(item=>item.metric===metric);
  assert.ok(check,'缺少验收指标 '+metric+' @ '+name);
  return check;
}

test('390px / 1.3–1.6 倍字号慢速与常规矩阵全部通过布局稳定性验收',()=>{
  assert.equal(report.results.length,1);
  const gateResult=report.results[0];
  assert.ok(report.passed,'验收报告应为通过：'+JSON.stringify(
    gateResult.scenarios.flatMap(s=>s.checks.filter(c=>!c.passed).map(c=>({name:s.spec.name,metric:c.metric,value:c.value,limit:c.limit}))),null,1));
  const samples=report.evidence[0].samples;
  assert.equal(samples.length,matrix.length);
  assert.deepEqual(samples.map(sample=>sample.name),matrix.map(spec=>spec.name));
  const byName=Object.fromEntries(samples.map(sample=>[sample.name,sample]));

  // 任务硬性指标：大字号常规加载首页 CLS ≤ 0.25。
  for (const name of ['narrow-13-normal','narrow-16-normal']) {
    const sample=byName[name];
    assert.equal(sample.views.home.width,390);
    const spec=matrix.find(item=>item.name===name);
    assert.ok(Math.abs(sample.views.home.textSize-16*spec.textScale)<.05,
      name+' 字号应为 '+(16*spec.textScale));
    assert.ok(sample.trace.stageShifts.home<=0.25,
      name+' 首页 CLS '+sample.trace.stageShifts.home+' 超过 0.25');
    const clsCheck=scenarioCheck(gateResult,name,'homeCls');
    assert.equal(clsCheck.limit,0.25);
    assert.ok(clsCheck.passed);
  }

  // 所有工况（含慢速弱网）：页面主内容零横向溢出，关键控件位置可预期、可滚动到达。
  for (const spec of matrix) {
    const sample=byName[spec.name];
    assert.equal(sample.views.home.scrollWidth,390,spec.name+' 首页横向溢出');
    for (const view of Object.values(sample.views)) {
      assert.equal(view.scrollWidth,390,spec.name+' 视图横向溢出');
    }
    assert.equal(sample.stability.overflowMax,0,spec.name+' 检查点横向溢出');
    assert.equal(sample.stability.overflowAt.length,0,spec.name+' 溢出检查点');
    assert.ok(sample.stability.controlMoveMax<=6,
      spec.name+' 关键控件位移 '+sample.stability.controlMoveMax+'px');
    assert.equal(sample.stability.reachabilityFailCount,0,
      spec.name+' 存在滚动后仍不可见的关键控件');
    // 功能阶段（含点击后的近期输入偏移）必须被单独记录核对。
    assert.ok(sample.stability.shiftCount>=0);
    const featureShifts=sample.stability.phaseShifts.route.count+sample.stability.phaseShifts.slots.count;
    assert.ok(Number.isFinite(sample.stability.interactionShiftMax));
    assert.ok(featureShifts>=0);
    for (const delta of sample.stability.controlDeltas) {
      if (delta.presentBefore&&delta.presentAfter) {
        assert.ok(delta.deltaTop<=6&&delta.deltaLeft<=6,
          spec.name+' '+delta.control+' 跨异步边界位移 '+JSON.stringify(delta));
      }
    }
  }

  // 慢速延迟工况下关键操作区在数据到达前后保持同一文档位置。
  for (const name of ['narrow-14-slow','narrow-16-slow']) {
    const sample=byName[name];
    const routeBtn=sample.stability.controlDeltas.find(item=>item.control==='#route-view');
    assert.equal(routeBtn.deltaTop,0,name+' 路线入口按钮位移');
    const mode=sample.stability.controlDeltas.find(item=>item.control==='#mode');
    assert.equal(mode.deltaTop,0,name+' 出行模式控件位移');
    const calc=sample.stability.controlDeltas.find(item=>item.control==='#calculate-route');
    assert.equal(calc.deltaTop,0,name+' 路线操作按钮位移');
    assert.ok(sample.trace.segments.find(item=>item.phase==='route').duration>=100,
      name+' 路线阶段应覆盖模拟延迟');
  }

  // 业务结果与资源预算保持不变。
  const normal=byName['narrow-16-normal'];
  assert.equal(normal.observed.route.status,'reachable');
  assert.ok(normal.observed.route.path.includes('lift2'));
  assert.ok(!normal.observed.route.path.includes('stairs2'));
  assert.equal(normal.observed.slots.selected,'care-am');
  const slow=byName['narrow-14-slow'];
  assert.equal(slow.observed.route.status,'reachable');
  assert.equal(slow.observed.slots.selected,'care-am');
  const blocked=byName['narrow-15-blocked'];
  assert.equal(blocked.observed.route.status,'unreachable');
  assert.deepEqual(blocked.observed.route.path,[]);
  assert.equal(blocked.views.route.scrollWidth,390);
  const meal=byName['narrow-16-meal'];
  assert.equal(meal.observed.slots.rows.length,3);
  assert.equal(meal.observed.slots.selected,null); // 12 人超出余量，无可选时段
  assert.ok(meal.stability.reachability['[data-choose]'].every(item=>item.disabled||item.present));

  // 短距离两层路线（南门→服务中心入口→一楼大厅→食堂）与食堂三段时段组合结果保持正确。
  const mealRoute=byName['narrow-15-meal-route'];
  assert.equal(mealRoute.observed.route.status,'reachable');
  assert.deepEqual(mealRoute.observed.route.path,['gate','lobby','hall','meal']);
  assert.equal(mealRoute.observed.route.seconds,84);
  assert.equal(mealRoute.observed.slots.rows.length,3);
  assert.equal(mealRoute.observed.slots.selected,'lunch-a');

  const manifest=report.evidence[0].manifest;
  assert.ok(normal.trace.groups.route.scriptNames.includes(manifest.features.route));
  assert.ok(normal.trace.groups.slots.scriptNames.includes(manifest.features.slots));

  for (const check of gateResult.assetChecks) assert.ok(check.passed,check.metric+' 资源预算');
  for (const scenario of gateResult.scenarios) {
    for (const metric of ['homeCls','overflowPx','controlMovePx','interactionShift','reachabilityFail']) {
      assert.ok(scenarioCheck(gateResult,scenario.spec.name,metric).passed,
        scenario.spec.name+' '+metric+' 未通过');
    }
  }
});

test('fixtures/slow.json 固化 390px 与 1.3–1.6 字号的慢速/常规矩阵',async()=>{
  const config=JSON.parse(await fs.readFile(new URL('../fixtures/slow.json',import.meta.url),'utf8'));
  const specs=scenarioList(config.scenarios);
  assert.deepEqual(specs.map(item=>item.name),matrix.map(item=>item.name));
  const scales=specs.map(item=>item.textScale);
  assert.ok(Math.min(...scales)===1.3&&Math.max(...scales)===1.6);
  assert.ok(specs.some(item=>!item.graphDelay&&!item.windowsDelay&&item.cpu===1&&item.latency===15),
    '应包含常规工况');
  assert.ok(specs.some(item=>(item.graphDelay||item.windowsDelay)>0),
    '应包含慢速延迟工况');
  assert.ok(specs.every(item=>item.width===390));
});

test('analyzeStability 归约溢出、控件位移、阶段偏移与可达性',()=>{
  const segments=[
    {phase:'home',begin:0,end:100,duration:100},
    {phase:'search',begin:120,end:120,duration:0},
    {phase:'route',begin:200,end:400,duration:200},
    {phase:'slots',begin:500,end:700,duration:200},
  ];
  const raw={
    points:[
      {label:'route-entry-before',t:190,innerW:390,docW:390,rects:{
        '#route-view':{top:300,left:12,visible:true},
        '#mode':null,'#calculate-route':null,
      }},
      {label:'route-ready',t:410,innerW:390,docW:402,rects:{
        '#route-view':{top:304,left:12,visible:true},
        '#mode':{top:900,left:180,visible:true},'#calculate-route':{top:960,left:56,visible:true},
      }},
      {label:'route-controls-ready',t:420,innerW:390,docW:390,rects:{
        '#route-view':{top:304,left:12,visible:true},
        '#mode':{top:900,left:180,visible:true},'#calculate-route':{top:960,left:56,visible:true},
      }},
      {label:'route-calculated',t:460,innerW:390,docW:390,rects:{
        '#route-view':{top:304,left:12,visible:true},
        '#mode':{top:900,left:180,visible:true},'#calculate-route':{top:962,left:56,visible:true},
      }},
      {label:'tick',t:300,innerW:390,docW:390,rects:{
        '#mode':{top:901,left:180,visible:true},'#calculate-route':{top:960,left:56,visible:true},
      },overflowElements:[]},
    ],
    shifts:[
      {start:250,value:0.12,recent:true,sources:[]},
      {start:560,value:0.03,recent:false,sources:[]},
    ],
  };
  const reachability={'#mode':[{present:true,inViewport:true}],
    '#calculate-route':[{present:true,inViewport:false,top:900,bottom:950}]};
  const result=analyzeStability(raw,segments,reachability);
  assert.equal(result.overflowMax,12);
  assert.equal(result.overflowAt.length,1);
  const routeView=result.controlDeltas.find(item=>item.control==='#route-view');
  assert.equal(routeView.deltaTop,4);
  const calc=result.controlDeltas.find(item=>item.control==='#calculate-route');
  assert.equal(calc.deltaTop,2);
  assert.ok(result.controlMoveMax>=4);
  assert.equal(result.phaseShifts.route.count,1);
  assert.equal(result.phaseShifts.route.recentMax,0.12);
  assert.equal(result.phaseShifts.slots.nonRecentMax,0.03);
  assert.equal(result.interactionShiftMax,0.12);
  assert.equal(result.reachabilityFailCount,1);
  assert.equal(result.reachabilityFailures[0].selector,'#calculate-route');

  const empty=analyzeStability({points:[],shifts:[]},segments,{});
  assert.equal(empty.overflowMax,0);
  assert.equal(empty.controlMoveMax,0);
  assert.equal(empty.reachabilityFailCount,0);
  assert.equal(analyzeStability(null,[],{}).pointCount,0);
});
