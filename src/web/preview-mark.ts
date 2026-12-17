/**
 * @fileoverview Mark mode for previewed pages: the user clicks elements of the page and each one goes to
 * the agent with what it is (selector, box, text, a few computed styles, its HTML).
 *
 * The preview is sandboxed (opaque origin: html-view's CSP, the web-tab iframe's `sandbox`), so ConclaveHub
 * cannot reach into its DOM. This script is injected into the page instead and talks to ConclaveHub only by
 * `postMessage`: it stays idle until the parent frame sends `{ conclavehubMark: 'on' }`, answers only its
 * parent, and sends nothing but the picked element's description.
 */

export const MARK_SCRIPT = `<script>(function(){if(window.__conclavehubMark||window.parent===window)return;window.__conclavehubMark=1;
var on=false,box,tag,pins=[],layer;
function css(e,s){for(var k in s)e.style.setProperty(k,s[k],'important');return e}
function mk(){if(box)return;
box=css(document.createElement('div'),{position:'fixed','pointer-events':'none','z-index':'2147483646',border:'2px solid #0b7480',background:'rgba(11,116,128,.12)','border-radius':'3px',display:'none'});
tag=css(document.createElement('div'),{position:'fixed','pointer-events':'none','z-index':'2147483647',background:'#0b7480',color:'#fff',font:'600 11px/1.6 system-ui,sans-serif',padding:'0 6px','border-radius':'3px',display:'none'});
layer=css(document.createElement('div'),{position:'absolute',left:'0',top:'0','pointer-events':'none','z-index':'2147483645'});
document.documentElement.append(box,tag,layer)}
function sel(e){var p=[];while(e&&e.nodeType===1&&p.length<5){var s=e.tagName.toLowerCase();
if(e.id){p.unshift(s+'#'+CSS.escape(e.id));break}
var c=[].slice.call(e.classList).filter(function(x){return !/^(is-|has-)|:/.test(x)}).slice(0,2);if(c.length)s+='.'+c.map(CSS.escape).join('.');
var par=e.parentElement;if(par){var same=[].filter.call(par.children,function(x){return x.tagName===e.tagName});if(same.length>1)s+=':nth-of-type('+(same.indexOf(e)+1)+')'}
p.unshift(s);e=par;if(e===document.body)break}return p.join(' > ')}
function info(e){var r=e.getBoundingClientRect(),cs=getComputedStyle(e),st={};
['color','background-color','font-size','font-weight','line-height','padding','margin','display','gap','border-radius'].forEach(function(k){var v=cs.getPropertyValue(k);if(v&&v!=='normal'&&v!=='0px'&&v!=='rgba(0, 0, 0, 0)')st[k]=v});
var h=e.outerHTML;return{conclavehubMark:'pick',selector:sel(e),tag:e.tagName.toLowerCase(),
rect:{x:Math.round(r.left+scrollX),y:Math.round(r.top+scrollY),width:Math.round(r.width),height:Math.round(r.height)},
viewport:{width:innerWidth,height:innerHeight},text:(e.innerText||'').trim().replace(/\\s+/g,' ').slice(0,160),
html:h.length>1500?h.slice(0,1500)+'…':h,styles:st,page:location.pathname+location.search}}
function show(e){if(!e||e===document.documentElement){box.style.display=tag.style.display='none';return}
var r=e.getBoundingClientRect();css(box,{display:'block',left:r.left+'px',top:r.top+'px',width:r.width+'px',height:r.height+'px'});
tag.textContent=sel(e).split(' > ').pop();css(tag,{display:'block',left:Math.max(0,r.left)+'px',top:Math.max(0,r.top-18)+'px'})}
function draw(){if(!layer)return;layer.textContent='';pins.forEach(function(p){var e;try{e=document.querySelector(p.selector)}catch(x){}if(!e)return;var r=e.getBoundingClientRect();
var d=css(document.createElement('div'),{position:'absolute',left:(r.left+scrollX-8)+'px',top:(r.top+scrollY-8)+'px',width:'18px',height:'18px','border-radius':'50%',background:'#f0b44c',color:'#0e2a30',font:'700 11px/18px system-ui,sans-serif','text-align':'center','box-shadow':'0 1px 3px rgba(0,0,0,.35)'});
d.textContent=p.n;layer.append(d);
var o=css(document.createElement('div'),{position:'absolute',left:(r.left+scrollX)+'px',top:(r.top+scrollY)+'px',width:r.width+'px',height:r.height+'px',outline:'2px dashed #f0b44c','border-radius':'3px'});layer.append(o)})}
function move(ev){if(on)show(ev.target)}
function click(ev){if(!on)return;ev.preventDefault();ev.stopPropagation();parent.postMessage(info(ev.target),'*')}
function key(ev){if(on&&ev.key==='Escape'){parent.postMessage({conclavehubMark:'cancel'},'*')}}
addEventListener('message',function(ev){if(ev.source!==parent||!ev.data)return;var m=ev.data.conclavehubMark;
if(m==='on'||m==='off'){mk();on=m==='on';document.documentElement.style.cursor=on?'crosshair':'';if(!on)show(null)}
if(m==='pins'){mk();pins=ev.data.pins||[];draw()}});
addEventListener('mousemove',move,true);addEventListener('click',click,true);addEventListener('keydown',key,true);
addEventListener('scroll',function(){if(on)show(null)},true);addEventListener('resize',draw);
parent.postMessage({conclavehubMark:'ready'},'*')})();</script>`;

/** Inserts the Mark script at the end of the document's `<head>` (or its start, without one). */
export function injectMarkScript(html: string): string {
  const head = /<\/head\s*>/i.exec(html);
  if (head) return html.slice(0, head.index) + MARK_SCRIPT + html.slice(head.index);
  return MARK_SCRIPT + html;
}
