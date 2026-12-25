/**
 * 自定义视图里的桥接脚本：排在模板的任何内容之前，给模板一个全局对象 dashboard，替它和页面收发消息
 * （消息格式和顺序见 shared/dashboard/bridge.ts）。模板写法：
 *   dashboard.onData(function (data, meta) { … })   第一次有数据、之后每次数据变化时调用；注册时已经有数据就马上（异步）调一次
 *   dashboard.data、dashboard.meta                   最近一次的数据；还没有时是 null
 *   dashboard.open({ project: 'id' })                请页面打开，键是 project、task、view、page、url 之一
 *   dashboard.esc(text)、dashboard.time(iso)         转义成能放进 innerHTML 的文字；北京时间的短写法
 *   <button data-open-task="id">                     点它（含里面的元素、回车键）等于调用 open，不用写脚本
 *
 * 它和模板在同一个沙箱里，模板想绕过它自己发消息也可以，所以隔离不靠它：发出去的每一条，页面都按不可信处理。
 *
 * 几处要紧的地方：
 * - 开头就记下 window.parent：模板顶层常有叫 parent 的变量，之后再取就不是页面了。
 * - ready 只发一次：注册过 onData 的，第一轮全部画完之后发（返回 Promise 的等它有结果，async 函数里抛的错才接得住）；
 *   load 之后还没注册的（纯 HTML）直接发。
 * - error 也只发一次，发了就不再发 ready：页面收到就换回默认视图。ready 之后只管 onData 执行期间的错，别的和画面无关，不报。
 * - 「ResizeObserver loop …」是浏览器的提示，报高度的脚本自己就会引出来，不算出错。
 * - 普通的外部链接也当成 open({ url }) 处理：沙箱里打不开新窗口，在原地跳转会被拦下，整个视图就没了。
 * - time 不写「3 分钟前」：数据没变就不会重画，写了会越放越不准。其余和界面上的写法（shared/dashboard/time.ts）一致。
 *
 * 这是放进 <script> 里的源码，不能出现 </script 和 <!--。
 */
import { BRIDGE_TYPE, type BridgeTarget } from '../../shared/dashboard/bridge';
import { scriptJson } from './document';

/** 能请页面打开的几种东西，也是 data-open-* 属性的后半截。 */
const OPEN_KINDS: readonly BridgeTarget['kind'][] = ['project', 'task', 'view', 'page', 'url'];

/** 带 data-open-* 属性的元素。 */
export const OPEN_SELECTOR = OPEN_KINDS.map((k) => `[data-open-${k}]`).join(',');

export const DASHBOARD_BRIDGE_SCRIPT = String.raw`(function(){
'use strict';
var TYPE=${scriptJson(BRIDGE_TYPE)},KINDS=${scriptJson(OPEN_KINDS)},OPEN=${scriptJson(OPEN_SELECTOR)};
var host=window.parent,fns=[],skew=0,running=0,ready=false,failed=false;
function post(m){m.type=TYPE;host.postMessage(m,'*')}
function done(){if(!ready&&!failed){ready=true;post({op:'ready'})}}
function fail(e){
  if(failed)return;
  failed=true;
  var s='';
  try{s=String(e)}catch(_){}
  post({op:'error',message:s.slice(0,1000).replace(/\s+/g,' ').trim().slice(0,300)||'没有说明的错误'});
}
function drawn(){running--;if(!running)done()}
function broken(e){running--;fail(e)}
function draw(list){
  running+=list.length;
  list.forEach(function(fn){
    var r;
    try{r=fn(api.data,api.meta)}catch(e){broken(e);return}
    if(r&&typeof r.then==='function')Promise.resolve(r).then(drawn,broken);
    else drawn();
  });
}
function open(target){
  for(var i=0;target&&i<KINDS.length;i++){
    var id=target[KINDS[i]];
    if(id!=null&&id!==''){post({op:'open',target:{kind:KINDS[i],id:String(id)}});return}
  }
  throw new TypeError('dashboard.open 要写成 {project: "id"}，键是 '+KINDS.join('、')+' 之一');
}
function follow(e){
  var el=e.defaultPrevented||!e.target||!e.target.closest?null:e.target.closest(OPEN+',a[href^="http"]');
  if(!el)return;
  var target={},found=false;
  KINDS.forEach(function(k){var id=el.getAttribute('data-open-'+k);if(id){target[k]=id;found=true}});
  if(!found)target.url=el.getAttribute('href');
  if(!found&&!target.url)return;
  e.preventDefault();
  open(target);
}
function beijing(ms){return new Date(ms+288e5).toISOString()}
var api={
  data:null,
  meta:null,
  onData:function(fn){
    if(typeof fn!=='function')throw new TypeError('dashboard.onData 要传一个函数');
    fns.push(fn);
    if(api.data)Promise.resolve().then(function(){draw([fn])});
  },
  open:open,
  esc:function(text){return text==null?'':String(text).replace(/[&<>"']/g,function(c){return '&#'+c.charCodeAt(0)+';'})},
  time:function(iso){
    var t=iso?Date.parse(iso):NaN;
    if(isNaN(t))return '—';
    var at=beijing(t),day=at.slice(0,10),today=beijing(Date.now()+skew).slice(0,10);
    var gap=Math.round((Date.parse(day)-Date.parse(today))/864e5);
    var word=gap===0?'今天':gap===-1?'昨天':gap===1?'明天':day.slice(0,4)===today.slice(0,4)?day.slice(5):day;
    return word+' '+at.slice(11,16);
  }
};
window.dashboard=api;
addEventListener('message',function(e){
  var m=e.data;
  if(e.source!==host||!m||m.type!==TYPE||m.op!=='data'||!m.data||!m.meta)return;
  api.data=m.data;
  api.meta=m.meta;
  skew=(Date.parse(m.meta.now)||Date.now())-Date.now();
  draw(fns.slice());
});
addEventListener('error',function(e){
  var text=String(e.message||'');
  if((ready&&!running)||text.indexOf('ResizeObserver loop')>=0)return;
  fail(e.error==null?text:e.error);
});
addEventListener('unhandledrejection',function(e){if(!ready||running)fail(e.reason)});
document.addEventListener('click',follow);
document.addEventListener('keydown',function(e){
  if(e.key!=='Enter'||e.repeat||!e.target||!e.target.closest)return;
  // 链接、按钮上按回车，浏览器自己会再触发一次点击；输入框里的回车是别的意思
  if(e.target.closest('a[href],button,summary,input,select,textarea,[contenteditable]'))return;
  follow(e);
});
document.addEventListener('DOMContentLoaded',function(){post({op:'hello'})});
// 等一轮再看：模板可能在自己的 load 里才注册
addEventListener('load',function(){setTimeout(function(){if(!fns.length)done()},0)});
})();`;
