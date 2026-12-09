import {chromium} from 'playwright-core';
import {access} from 'node:fs/promises';
import {openGuide} from '../delivery/http.js';
import {listServices,timeLabel} from '../domain/community.js';
import {makeNetwork,eligibleJourney} from '../domain/journey.js';
import {availableWindows} from '../domain/appointments.js';
import {observationInit,readObservation,calculateTrace} from './trace.js';
import {stabilityInit,readStabilityData,analyzeStability} from './stability.js';

const executable='/ms-playwright/chromium-1194/chrome-linux/chrome';

function equal(received,expected,label) {
  if(JSON.stringify(received)!==JSON.stringify(expected)) {
    throw new Error(label+'：'+JSON.stringify(received)+' != '+JSON.stringify(expected));
  }
}

export async function startChromium() {
  await access(executable);
  return chromium.launch({executablePath:executable,headless:true,
    args:['--no-sandbox','--disable-dev-shm-usage','--disable-background-networking'],timeout:15000});
}

async function visualSettled(page) {
  await page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
}

async function samplePoint(page,label) {
  return page.evaluate(name=>window.__guideSample?.(name)??null,label);
}

async function reachability(page,selectors) {
  return page.evaluate(list=>{
    const previous={x:window.scrollX,y:window.scrollY};
    const report={};
    for (const selector of list) {
      report[selector]=[...document.querySelectorAll(selector)].map(el=>{
        el.scrollIntoView({block:'center',inline:'nearest'});
        const rect=el.getBoundingClientRect();
        return {
          present:true,tag:el.tagName,id:el.id||null,
          inViewport:rect.top>=-1&&rect.bottom<=innerHeight+1&&rect.left>=-1&&rect.right<=innerWidth+1,
          top:Math.round(rect.top),bottom:Math.round(rect.bottom),
          disabled:el.disabled===true,
        };
      });
    }
    window.scrollTo(previous.x,previous.y);
    return report;
  },selectors);
}

async function visibleList(page) {
  const ids=await page.locator('[data-facility]').evaluateAll(items=>items.map(item=>item.dataset.facility));
  const total=Number(await page.locator('#facility-count').getAttribute('data-total'));
  return {ids,total};
}

async function runSearch(page,spec,community) {
  await page.locator('#day').selectOption(String(spec.day));
  await page.locator('#clock').fill(timeLabel(spec.minutes));
  await page.locator('#category').selectOption(spec.category);
  await page.locator('#search').click();
  const expected=listServices(community.services,{day:spec.day,minutes:spec.minutes,category:spec.category});
  const result=await visibleList(page);
  equal(result.total,expected.length,'查询总数');
  equal(result.ids,expected.map(item=>item.id),'查询服务结果');
  if(!result.ids.includes(spec.service)) throw new Error('工况请求的服务已被过滤');
  await page.locator('[data-service="'+spec.service+'"]').click();
  await visualSettled(page);
  return result;
}

async function openFeature(page,kind) {
  await samplePoint(page,kind+'-entry-before');
  await page.locator('#'+kind+'-view').click();
  await page.waitForFunction(kind=>document.querySelector('#feature-panel').dataset.ready==='true'&&
    document.querySelector('[data-feature="'+kind+'"]')!==null,kind);
  await visualSettled(page);
  await samplePoint(page,kind+'-ready');
}

async function routeInteraction(page,spec,community,service) {
  await openFeature(page,'route');
  await samplePoint(page,'route-controls-ready');
  await page.locator('#origin').selectOption(spec.from);
  await page.locator('#mode').selectOption(spec.mode);
  await page.locator('#calculate-route').click();
  await visualSettled(page);
  await samplePoint(page,'route-calculated');
  const reach=await reachability(page,['#origin','#mode','#calculate-route']);
  const route=eligibleJourney(makeNetwork(community.graph),service,{...spec,from:spec.from});
  const result=page.locator('#route-result');
  equal(await result.getAttribute('data-route-status'),route.status,'路线资格');
  if(route.status==='reachable') {
    equal(Number(await result.getAttribute('data-seconds')),route.seconds,'路程秒数');
    equal(await result.getAttribute('data-path'),route.nodes.map(item=>item.id).join(','),'路线节点');
    const kinds=await result.locator('[data-kind]').evaluateAll(items=>items.map(item=>item.dataset.kind));
    if(spec.mode==='stepfree'&&kinds.includes('stairs')) throw new Error('无台阶路线包含楼梯');
    equal(await page.locator('[data-floor]').count(),new Set(route.nodes.map(item=>item.floor)).size,'路线楼层');
    if(route.serviceOpen) {
      if(!(await result.textContent()).includes('届时开放')) throw new Error('服务开放结果不符');
    }
  } else {
    equal(await page.locator('[data-floor]').count(),0,'不可达时路线清空');
  }
  return {
    status:route.status,
    seconds:route.seconds,
    path:route.nodes?.map(item=>item.id)??[],
    arrivalOpen:route.serviceOpen??false,
    reach,
  };
}

async function timetableInteraction(page,spec,community,service,route) {
  await openFeature(page,'slots');
  await samplePoint(page,'slots-controls-ready');
  await page.locator('#people').fill(String(spec.people));
  await page.locator('#refresh-slots').click();
  const items=availableWindows(community.windows,service,{
    ...spec,travelSeconds:route?.status==='reachable'?route.seconds:0,
  });
  const rows=await page.locator('[data-slot]').evaluateAll(items=>items.map(item=>({
    id:item.dataset.slot,available:item.dataset.available==='true',disabled:item.querySelector('button').disabled,
  })));
  equal(rows,items.map(item=>({id:item.id,available:item.available,disabled:!item.available})),'预约时段');
  const expected=items.find(item=>item.available);
  if(expected) {
    await page.locator('[data-choose="'+expected.id+'"]').click();
    equal(await page.locator('#slot-result').getAttribute('data-selected'),expected.id,'已选时段');
  } else equal(await page.locator('#slot-result').getAttribute('data-selected'),'','不可办理时段');
  await visualSettled(page);
  await samplePoint(page,'slot-chosen');
  const reach=await reachability(page,['#people','#refresh-slots','#slot-result','#slots','[data-choose]']);
  return {rows,selected:expected?.id??null,reach};
}

async function configure(context,page,spec) {
  const session=await context.newCDPSession(page);
  await session.send('Network.enable');
  await session.send('Network.setCacheDisabled',{cacheDisabled:true});
  await session.send('Network.emulateNetworkConditions',{
    offline:false,latency:spec.latency,
    downloadThroughput:spec.throughput*125,uploadThroughput:spec.throughput*125,
  });
  await session.send('Emulation.setCPUThrottlingRate',{rate:spec.cpu});
  await page.addInitScript(observationInit);
  await page.addInitScript(stabilityInit);
  // 字号工况必须在首次布局前生效：注入脚本运行时 <html> 可能尚未创建，
  // 因此用 MutationObserver 在根元素/body 插入的同一解析阶段写入字号，
  // 避免先按 16px 布局再放大造成的人为 CLS 跳变。
  await page.addInitScript(scale=>{
    const apply=()=>{
      const root=document.documentElement;
      if(!root) return false;
      root.style.fontSize=(16*scale)+'px';
      if(document.body) document.body.style.fontSize=(16*scale)+'px';
      return true;
    };
    if(!apply()) {
      const observer=new MutationObserver(()=>{ if(apply()) observer.disconnect(); });
      observer.observe(document,{childList:true,subtree:true});
    }
    document.addEventListener('DOMContentLoaded',()=>{ apply(); },{once:true});
  },spec.textScale);
}

async function geometry(page) {
  return page.evaluate(()=>{
    const panel=document.getElementById('feature-panel');
    const box=panel.getBoundingClientRect();
    return {
      width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth,
      visibleCards:document.querySelectorAll('[data-facility]').length,
      panelHeight:box.height,
      controls:document.getElementById('view-controls').getBoundingClientRect().height,
      textSize:Number.parseFloat(getComputedStyle(document.body).fontSize),
    };
  });
}

export async function examinePage(browser,directory,spec,sample) {
  const server=await openGuide(directory,spec);
  let context;
  try {
    context=await browser.newContext({viewport:{width:spec.width,height:spec.height},serviceWorkers:'block'});
    await context.route('**/*',route=>new URL(route.request().url()).origin===server.url?route.continue():route.abort());
    const page=await context.newPage();
    page.setDefaultTimeout(15000);
    const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    page.on('requestfailed',request=>errors.push(request.url()+' '+request.failure()?.errorText));
    await configure(context,page,spec);
    const response=await page.goto(server.url,{waitUntil:'domcontentloaded'});
    equal(response.status(),200,'首页状态');
    equal(await response.headerValue('x-guide-identity'),server.manifest.identity,'页面版本');
    await page.waitForFunction(()=>document.body.dataset.ready==='true');
    await visualSettled(page);
    const initial=await visibleList(page);
    equal(initial.ids,server.community.services.map(item=>item.id),'首页服务');
    equal(initial.total,server.community.services.length,'首页数量');
    const firstGeometry=await geometry(page);
    await samplePoint(page,'home-ready');
    const search=await runSearch(page,spec,server.community);
    await samplePoint(page,'service-selected');
    const service=server.community.services.find(item=>item.id===spec.service);
    let route;
    let slots;
    const reachabilityReport={};
    const views={home:firstGeometry};
    for(const action of spec.actions) {
      if(action==='route') {
        route=await routeInteraction(page,spec,server.community,service);
        Object.assign(reachabilityReport,route.reach??{});
      }
      if(action==='slots') {
        slots=await timetableInteraction(page,spec,server.community,service,route);
        Object.assign(reachabilityReport,slots.reach??{});
      }
      views[action]=await geometry(page);
    }
    await visualSettled(page);
    const raw=await page.evaluate(readObservation);
    const stabilityRaw=await page.evaluate(readStabilityData);
    if(!stabilityRaw) throw new Error('布局稳定性采集器未初始化');
    if(errors.length) throw new Error('浏览器运行错误 '+errors.join(' / '));
    const trace=calculateTrace(raw,server.url,server.manifest,spec.actions);
    const stability=analyzeStability(stabilityRaw,trace.segments,reachabilityReport);
    return {
      schema:1,identity:server.manifest.identity,layout:server.manifest.layout,
      name:spec.name,sample,browser:browser.version(),origin:server.url,
      trace,
      observed:{initial,search,
        route:route?{status:route.status,seconds:route.seconds,path:route.path,arrivalOpen:route.arrivalOpen}:null,
        slots:slots?{rows:slots.rows,selected:slots.selected}:null},
      views,stability,
      requests:server.requests.map(item=>({
        path:item.path,status:item.status,length:item.length,elapsed:item.ended===null?null:item.ended-item.started,
      })),
    };
  } finally {
    try {
      if(context) await context.close();
    } finally {
      await server.stop();
    }
  }
}
