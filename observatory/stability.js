import {phaseAt,phases} from './trace.js';

/*
 * 可见布局稳定性验收采集器（在页面主世界运行，必须自包含、不引用模块作用域）。
 * 记录：关键控件在各检查点/连续采样中的文档坐标、页面横向溢出、
 * 以及全部 layout-shift（含用户近期输入导致、会被 CLS 窗口排除的偏移）及其归因矩形。
 */
export function stabilityInit() {
  const KEYS=[
    '#filters','#search','#facility-list','#view-controls',
    '#route-view','#slots-view','#close-view','#feature-panel',
    '.route-feature .inline-form','#origin','#mode','#calculate-route',
    '#route-result','#route-map','.map-scroll','.floor-map',
    '.timetable-feature .inline-form','#people','#refresh-slots',
    '#slot-result','#slots','[data-choose]','.route-feedback',
  ];
  const round=(value)=>Math.round(value*10)/10;
  window.__guideStability={points:[],shifts:[]};

  function rectOf(selector) {
    const nodes=selector==='[data-choose]'
      ? [...document.querySelectorAll(selector)]
      : [document.querySelector(selector)].filter(Boolean);
    return nodes.map(el=>{
      const r=el.getBoundingClientRect();
      return {
        tag:el.tagName,id:el.id||'',cls:String(el.className||'').slice(0,60),
        x:round(r.x),y:round(r.y),w:round(r.width),h:round(r.height),
        top:round(r.top+window.scrollY),left:round(r.left+window.scrollX),
        visible:r.width>0&&r.height>0,disabled:el.disabled===true,
      };
    });
  }

  window.__guideSample=(label)=>{
    const point={
      t:Math.round(performance.now()),label,
      scrollY:Math.round(window.scrollY),scrollX:Math.round(window.scrollX),
      innerW:window.innerWidth,innerH:window.innerHeight,
      docW:document.documentElement.scrollWidth,
      docH:document.documentElement.scrollHeight,
      overflowElements:[],rects:{},
    };
    for (const key of KEYS) point.rects[key]=rectOf(key);
    // 页面级横向溢出的元素来源（地图自身滚动区内的节点不算页面溢出）。
    document.querySelectorAll('body *').forEach(el=>{
      if (el.closest('.map-scroll')) return;
      const r=el.getBoundingClientRect();
      if (r.width>0&&r.height>0&&(r.right>window.innerWidth+0.5||r.left<-0.5)) {
        point.overflowElements.push({tag:el.tagName,id:el.id||'',
          cls:String(el.className||'').slice(0,60),right:Math.round(r.right)});
      }
    });
    window.__guideStability.points.push(point);
    if (window.__guideStability.points.length>240) window.__guideStability.points.shift();
    return point;
  };

  new PerformanceObserver(list=>{
    for (const entry of list.getEntries()) {
      window.__guideStability.shifts.push({
        start:Math.round(entry.startTime*100)/100,
        value:entry.value,
        recent:entry.hadRecentInput===true,
        sources:(entry.sources||[]).map(source=>{
          const node=source.node;
          return {
            tag:node?.tagName||null,id:node?.id||'',
            cls:String(node?.className||'').slice(0,60),
            prev:source.previousRect?[Math.round(source.previousRect.x),Math.round(source.previousRect.y),
              Math.round(source.previousRect.width),Math.round(source.previousRect.height)]:null,
            cur:source.currentRect?[Math.round(source.currentRect.x),Math.round(source.currentRect.y),
              Math.round(source.currentRect.width),Math.round(source.currentRect.height)]:null,
          };
        }),
      });
    }
    if (window.__guideStability.shifts.length>200) {
      window.__guideStability.shifts.splice(0,window.__guideStability.shifts.length-200);
    }
  }).observe({type:'layout-shift',buffered:true});

  // 加载窗口内的连续轻量时间线，捕捉检查点之间的控件位置变化。
  window.__guideStability.timer=setInterval(()=>{
    try { window.__guideSample('tick'); } catch { /* 页面卸载时忽略 */ }
  },80);
}

export function readStabilityData() {
  return window.__guideStability;
}

const CHECKPOINT_PAIRS=[
  {control:'#route-view',from:'route-entry-before',to:'route-ready'},
  {control:'#slots-view',from:'slots-entry-before',to:'slots-ready'},
  {control:'#origin',from:'route-controls-ready',to:'route-calculated'},
  {control:'#mode',from:'route-controls-ready',to:'route-calculated'},
  {control:'#calculate-route',from:'route-controls-ready',to:'route-calculated'},
  {control:'#people',from:'slots-controls-ready',to:'slot-chosen'},
  {control:'#refresh-slots',from:'slots-controls-ready',to:'slot-chosen'},
  {control:'#slot-result',from:'slots-controls-ready',to:'slot-chosen'},
];

function firstRect(point,key) {
  const value=point?.rects?.[key];
  return Array.isArray(value)?value[0]??null:value??null;
}

function maxNumber(values) {
  return values.reduce((max,value)=>Number.isFinite(value)?Math.max(max,value):max,0);
}

/*
 * 将浏览器采集的原始时间线归约为验收指标。
 * segments 与 trace.calculateTrace 使用同一份操作标记，用于把偏移归入阶段。
 */
export function analyzeStability(raw,segments=[],reachability={}) {
  const points=Array.isArray(raw?.points)?raw.points:[];
  const shifts=Array.isArray(raw?.shifts)?raw.shifts:[];
  const labeled=new Map();
  for (const point of points) {
    if (point?.label&&point.label!=='tick') labeled.set(point.label,point);
  }

  let overflowMax=0;
  const overflowAt=[];
  let overflowElementMax=0;
  for (const point of points) {
    const overflow=Number(point.docW??point.innerW??0)-Number(point.innerW??0);
    if (overflow>overflowMax) overflowMax=overflow;
    if (overflow>0.5) overflowAt.push({label:point.label,t:point.t,overflow:Math.round(overflow*10)/10});
    overflowElementMax=Math.max(overflowElementMax,(point.overflowElements?.length??0));
  }

  const controlDeltas=CHECKPOINT_PAIRS.map(pair=>{
    const before=firstRect(labeled.get(pair.from),pair.control);
    const after=firstRect(labeled.get(pair.to),pair.control);
    const deltaTop=before&&after?Math.abs(after.top-before.top):null;
    const deltaLeft=before&&after?Math.abs(after.left-before.left):null;
    return {
      control:pair.control,from:pair.from,to:pair.to,
      presentBefore:Boolean(before),presentAfter:Boolean(after),
      deltaTop:deltaTop===null?null:Math.round(deltaTop*10)/10,
      deltaLeft:deltaLeft===null?null:Math.round(deltaLeft*10)/10,
    };
  });

  // 每个关键控件在首次出现后的连续采样中的文档坐标波动（含异步加载期间）。
  const controlRange={};
  const tracked=new Set(CHECKPOINT_PAIRS.map(pair=>pair.control));
  for (const key of tracked) {
    let first=null;
    let range=0;
    for (const point of points) {
      const rect=firstRect(point,key);
      if (!rect||!rect.visible) continue;
      if (!first) first=rect;
      range=Math.max(range,Math.abs(rect.top-first.top),Math.abs(rect.left-first.left));
    }
    if (first) controlRange[key]=Math.round(range*10)/10;
  }

  const phaseShifts=Object.fromEntries(phases.map(phase=>[phase,{
    count:0,allMax:0,allSum:0,recentMax:0,nonRecentMax:0,
  }]));
  let interactionShiftMax=0;
  for (const shift of shifts) {
    const phase=phaseAt(Number(shift.start)||0,segments);
    const bucket=phaseShifts[phase]??phaseShifts.home;
    const value=Number(shift.value)||0;
    bucket.count++;
    bucket.allMax=Math.max(bucket.allMax,value);
    bucket.allSum+=value;
    if (shift.recent) bucket.recentMax=Math.max(bucket.recentMax,value);
    else bucket.nonRecentMax=Math.max(bucket.nonRecentMax,value);
    if (phase==='route'||phase==='slots') interactionShiftMax=Math.max(interactionShiftMax,value);
  }
  for (const bucket of Object.values(phaseShifts)) {
    bucket.allSum=Math.round(bucket.allSum*10000)/10000;
    bucket.allMax=Math.round(bucket.allMax*10000)/10000;
    bucket.recentMax=Math.round(bucket.recentMax*10000)/10000;
    bucket.nonRecentMax=Math.round(bucket.nonRecentMax*10000)/10000;
  }
  interactionShiftMax=Math.round(interactionShiftMax*10000)/10000;

  const reachabilityFailures=[];
  const reachableControls={};
  for (const [selector,entries] of Object.entries(reachability)) {
    const list=Array.isArray(entries)?entries:[entries];
    reachableControls[selector]=list.map(entry=>({
      present:entry?.present!==false,
      inViewport:entry?.inViewport===true,
      disabled:entry?.disabled===true,
    }));
    for (const entry of list) {
      if (entry?.present!==false&&entry?.inViewport!==true) {
        reachabilityFailures.push({selector,id:entry.id??null,top:entry.top??null,bottom:entry.bottom??null});
      }
    }
  }

  const controlMoveMax=maxNumber([
    ...controlDeltas.flatMap(item=>[item.deltaTop??0,item.deltaLeft??0]),
    ...Object.values(controlRange),
  ]);

  return {
    overflowMax:Math.round(overflowMax*100)/100,
    overflowAt,
    overflowElementMax,
    controlDeltas,
    controlRange,
    controlMoveMax:Math.round(controlMoveMax*10)/10,
    phaseShifts,
    interactionShiftMax,
    reachability:reachableControls,
    reachabilityFailures,
    reachabilityFailCount:reachabilityFailures.length,
    pointCount:points.length,
    shiftCount:shifts.length,
  };
}
