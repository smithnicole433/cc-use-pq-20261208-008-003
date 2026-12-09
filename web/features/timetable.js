import {make,button,field,marker,serviceHeader,loadingBlock} from '../dom.js';
import {availableWindows,chooseWindow,groupByPart,nextWindow} from '../../domain/appointments.js';

function renderList(parent,items,chosen) {
  parent.replaceChildren();
  for (const group of groupByPart(items)) {
    const section=make('section','',{class:'period'});
    section.append(make('h3',group.label));
    for (const item of group.items) {
      const row=make('div','',{class:'slot','data-slot':item.id,'data-available':item.available});
      const body=make('div');
      body.append(make('strong',item.label),make('p',item.period+' · 余量 '+item.remaining+' · '+item.reason));
      const control=button(chosen===item.id?'已选':'选择',undefined,{'data-choose':item.id,'aria-pressed':chosen===item.id});
      control.disabled=!item.available;
      row.append(body,control);
      section.append(row);
    }
    parent.append(section);
  }
  if (!items.length) parent.append(make('p','当天没有预约时段。'));
}

export function mountTimetable(container,{service,criteria,windowsPromise,travelSeconds,isCurrent}) {
  const root=make('section','',{class:'feature timetable-feature','data-feature':'slots'});
  root.append(serviceHeader(service));
  const people=make('input','',{type:'number',id:'people',min:1,max:12,value:1});
  const controls=make('div','',{class:'inline-form'});
  const refresh=button('查看可办理时段','refresh-slots',{disabled:true});
  controls.append(field('人数',people),refresh);
  const list=make('div','',{id:'slots','aria-live':'polite','aria-busy':'true'});
  const result=make('div','',{id:'slot-result',role:'status'});
  const info=make('p',travelSeconds===null?'尚未规划路线':('按已规划路程 '+Math.ceil(travelSeconds/60)+' 分钟估算到达'),
    {class:'travel-info'});
  list.append(loadingBlock('可办理时段数据加载中…'));
  root.append(info,controls,result,list);
  container.replaceChildren(root);

  let chosen=null;
  let items=[];
  let windows=null;
  function refreshList() {
    marker('slots-update-begin');
    try {
      items=availableWindows(windows,service,{...criteria,people:Number(people.value),travelSeconds:travelSeconds??0});
      if (!items.some(item=>item.id===chosen&&item.available)) chosen=null;
      result.textContent=nextWindow(items)?'最近可办理：'+nextWindow(items).period:'当前没有可办理时段';
      result.dataset.selected=chosen??'';
      renderList(list,items,chosen);
    } catch (error) {
      result.textContent=error.message;
      result.dataset.selected='';
      list.replaceChildren();
      items=[];
      chosen=null;
    }
    marker('slots-update-end');
  }
  refresh.addEventListener('click',refreshList);
  list.addEventListener('click',event=>{
    const id=event.target.closest('[data-choose]')?.dataset.choose;
    if (!id) return;
    try {
      const item=chooseWindow(items,id);
      chosen=item.id;
      result.textContent='已选择 '+item.label+' '+item.period+'（仅供出行参考）';
      result.dataset.selected=id;
      renderList(list,items,chosen);
    } catch(error) {
      result.textContent=error.message;
      result.dataset.selected='';
    }
  });

  // 人数与刷新操作区先就位；时段数据到达后填充列表，选择控件出现后不再整体移动操作区。
  const ready=(async()=>{
    windows=await windowsPromise;
    if (isCurrent&&!isCurrent()) return;
    list.setAttribute('aria-busy','false');
    refresh.disabled=false;
    refreshList();
  })();
  return {ready};
}
