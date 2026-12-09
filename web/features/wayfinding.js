import {make,button,field,select,marker,serviceHeader,loadingBlock} from '../dom.js';
import {entrances,timeLabel} from '../../domain/community.js';
import {makeNetwork,eligibleJourney,groupSteps,edgeLabels} from '../../domain/journey.js';

function drawMap(container,network,route) {
  container.replaceChildren();
  const floors=[...new Set(route.nodes.map(node=>node.floor))];
  for (const floor of floors) {
    // 标题放在滚动区域之外作为图注；坐标画布内只保留节点针脚，避免大字号下标题与针脚重叠。
    const figure=make('figure','',{class:'map-figure'});
    const caption=make('figcaption',floor===0?'室外示意图':floor+'层示意图',{class:'floor-caption'});
    // 较宽的楼层示意图放入自身横向浏览区域，不撑开页面主内容；键盘可聚焦后方向键滚动。
    const viewport=make('div','',{class:'map-scroll',tabindex:'0',role:'region',
      'aria-label':floor===0?'室外示意图区域，可左右滚动查看':floor+'层示意图区域，可左右滚动查看'});
    const frame=make('div','',{class:'floor-map','data-floor':floor,role:'img',
      'aria-label':floor===0?'室外示意图':floor+'层示意图'});
    for (const node of network.nodes.values()) {
      if (node.floor!==floor) continue;
      const active=route.nodes.some(item=>item.id===node.id);
      const pin=make('span',node.label,{class:active?'pin active':'pin','data-node':node.id});
      pin.style.left=node.x+'%';
      pin.style.top=node.y+'%';
      frame.append(pin);
    }
    viewport.append(frame);
    figure.append(caption,viewport);
    container.append(figure);
  }
}

function routeFeedback(result,service) {
  const box=make('div','',{class:'route-feedback',role:'status'});
  if (result.status==='inaccessible') {
    box.append(make('strong','暂无无台阶路线'));
    box.append(make('p',service.title+'没有无台阶入口，只能经台阶到达。可把出行模式切换为「步行」查看台阶路线，或返回选择其他服务。'));
  } else {
    box.append(make('strong','当前条件没有可行路线'));
    box.append(make('p','所选出发入口、出行模式或时段内没有可用通道。可更换出发入口，或切换为「步行」模式后重新规划。'));
  }
  return box;
}

function presentRoute(result,map,output,network,service) {
  output.replaceChildren();
  map.replaceChildren();
  output.dataset.routeStatus=result.status;
  output.dataset.service=result.service;
  if (result.status!=='reachable') {
    output.dataset.seconds='';
    delete output.dataset.path;
    output.append(routeFeedback(result,service));
    return;
  }
  output.dataset.seconds=String(result.seconds);
  output.dataset.path=result.nodes.map(point=>point.id).join(',');
  const minutes=Math.max(1,Math.ceil(result.seconds/60));
  output.append(make('h3','预计步行 '+minutes+' 分钟'));
  const arrival=Math.floor(result.arrival/60);
  output.append(make('p','预计抵达 '+timeLabel(Math.min(1439,arrival))+
    (result.serviceOpen?' · 届时开放':result.waitMinutes!==null?' · 距开放约 '+result.waitMinutes+' 分钟':' · 届时关闭')));
  const list=make('ol','',{class:'directions'});
  for (const group of groupSteps(result)) {
    list.append(make('li',edgeLabels[group.kind]+' · '+group.stops.join(' → ')+'（'+group.seconds+'秒'+(group.waitSeconds?'，等待 '+group.waitSeconds+' 秒':'')+'）',
      {'data-kind':group.kind}));
  }
  if (!result.steps.length) list.append(make('li','已到达服务点'));
  output.append(list);
  drawMap(map,network,result);
}

export function mountWayfinding(container,{service,criteria,graphPromise,onCalculated,isCurrent}) {
  const root=make('section','',{class:'feature route-feature','data-feature':'route'});
  root.append(serviceHeader(service));
  const form=make('form','',{class:'inline-form'});
  const origin=select(entrances,'origin','gate');
  const mode=select([{value:'walk',label:'步行'},{value:'stepfree',label:'无台阶'}],'mode','walk');
  const submit=button('规划路线','calculate-route',{disabled:true});
  form.append(field('出发入口',origin),field('出行模式',mode),submit);
  const output=make('div','',{id:'route-result','aria-live':'polite','aria-busy':'true'});
  const map=make('div','',{id:'route-map',class:'map-stack'});
  output.append(loadingBlock('路线与楼层示意图数据加载中…'));
  root.append(form,output,map);
  container.replaceChildren(root);

  let network=null;
  function calculate() {
    if (!network) return;
    marker('route-calc-begin');
    const result=eligibleJourney(network,service,{...criteria,from:origin.value,mode:mode.value});
    presentRoute(result,map,output,network,service);
    output.setAttribute('aria-busy','false');
    onCalculated?.(result);
    marker('route-calc-end');
  }
  submit.addEventListener('click',event=>{event.preventDefault();calculate();});
  form.addEventListener('submit',event=>{event.preventDefault();calculate();});

  // 操作区已随脚本立即就位；图数据到达后再计算并填充结果区，控件本身不再重建或移位。
  const ready=(async()=>{
    const graph=await graphPromise;
    if (isCurrent&&!isCurrent()) return;
    network=makeNetwork(graph);
    submit.disabled=false;
    calculate();
  })();
  return {ready};
}
