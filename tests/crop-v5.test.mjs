import test from 'node:test';
import assert from 'node:assert/strict';
import { getCropRect, exportCrop, cropImage, cancelActiveCrop, CROP_SPECS, CROP_MAX_OUTPUT_BYTES } from '../web/crop.js';

// Small canvas/DOM adapter: exercises our crop math and resource lifecycle.
// This does not claim native browser canvas pixels or pointer layout testing.
class Node extends EventTarget {
  constructor(tag,doc){super();this.tagName=tag.toUpperCase();this.ownerDocument=doc;this.children=[];this.parentNode=null;this.style={};this.attributes={};this.className='';this.textContent='';this.hidden=false;this.disabled=false;this.tabIndex=-1;this.width=0;this.height=0;this.value='';this.isConnected=false;this.classList={add:name=>{this.className+=' '+name;},remove:name=>{this.className=this.className.split(' ').filter(v=>v!==name).join(' ');}};}
  setAttribute(k,v){this.attributes[k]=String(v);if(['type','value','min','max','step','id','role'].includes(k))this[k]=String(v);if(k==='tabindex')this.tabIndex=Number(v);}
  getAttribute(k){return this.attributes[k]??null;}
  append(...nodes){for(const n of nodes){n.parentNode=this;n.isConnected=this.isConnected;this.children.push(n);}}
  remove(){if(this.parentNode)this.parentNode.children=this.parentNode.children.filter(n=>n!==this);this.isConnected=false;}
  focus(){this.ownerDocument.activeElement=this;}
  querySelectorAll(selector){const descendants=[];const visit=n=>{for(const c of n.children){descendants.push(c);visit(c);}};visit(this);return descendants.filter(n=>selector.split(',').some(piece=>{const s=piece.trim();if(s.startsWith('.'))return n.className.split(' ').includes(s.slice(1));if(s==='[tabindex="0"]')return n.tabIndex===0;if(s.includes(':not([disabled])')&&n.disabled)return false;return n.tagName===s.split(':')[0].toUpperCase();}));}
  querySelector(selector){return this.querySelectorAll(selector)[0]||null;}
  getContext(){return this.tagName==='CANVAS'?this.ownerDocument.context:null;}
  toBlob(callback,type,quality){this.ownerDocument.encodes.push({width:this.width,height:this.height,type,quality});callback(this.ownerDocument.encode?.(type,quality)||new Blob(['cropped pixels'],{type}));}
  getBoundingClientRect(){return{width:300,height:300*this.height/this.width};}
  setPointerCapture(){}
}
function documentStub(bitmap={width:1200,height:800,close(){}}){
  const calls=[];const doc={context:{clearRect(){},fillRect(){},drawImage(...args){calls.push(args);}},draws:calls,encodes:[],activeElement:null,createElement(tag){return new Node(tag,this);},querySelector(s){return this.body.querySelector(s);}};
  doc.body=new Node('body',doc);doc.body.isConnected=true;doc.defaultView={File,createImageBitmap:async()=>bitmap,addEventListener(){},removeEventListener(){}};return doc;
}
const file=(type='image/png',size=10)=>new File([new Uint8Array(size)],'my-image.png',{type});
const tick=async()=>{await Promise.resolve();await Promise.resolve();await Promise.resolve();};
const button=(doc,label)=>doc.body.querySelectorAll('button').find(n=>n.textContent===label);
function key(node,value){const event=new Event('keydown',{cancelable:true});Object.assign(event,{key:value,shiftKey:false});node.dispatchEvent(event);}

test('crop geometry fills each aspect ratio without stretching or leaving the image',()=>{
  for(const [w,h]of [[1600,900],[900,1600],[512,512],[12000,600]])for(const spec of Object.values(CROP_SPECS))for(const zoom of [1,1.8,4])for(const x of [0,.5,1])for(const y of [0,.5,1]){
    const r=getCropRect(w,h,spec.width/spec.height,zoom,x,y);assert.ok(r.x>=0&&r.y>=0&&r.x+r.width<=w+.0001&&r.y+r.height<=h+.0001);assert.ok(Math.abs(r.width/r.height-spec.width/spec.height)<1e-8);
  }
  assert.deepEqual(getCropRect(1600,900,1),{x:350,y:0,width:900,height:900});
  assert.deepEqual(getCropRect(1600,900,3,1,1,1),{x:0,y:900-1600/3,width:1600,height:1600/3});
});

test('crop controls clamp bad ranges, and invalid image dimensions are rejected',()=>{
  assert.deepEqual(getCropRect(800,400,1,-2,-1,9),{x:0,y:0,width:400,height:400});
  assert.deepEqual(getCropRect(800,400,1,999,1,1),{x:700,y:300,width:100,height:100});
  for(const args of [[0,400,1],[800,NaN,1],[800,400,0]])assert.throws(()=>getCropRect(...args),e=>e.code==='crop_dimensions');
});

test('export draws exactly the chosen source region at each fixed output size and releases canvas memory',async()=>{
  for(const [kind,spec]of Object.entries(CROP_SPECS)){
    const doc=documentStub(),image={width:1600,height:1200},r=getCropRect(1600,1200,spec.width/spec.height,2,.1,.8);
    const result=await exportCrop(image,r,{kind,document:doc});assert.equal(result.type,'image/webp');assert.ok(result.size<=CROP_MAX_OUTPUT_BYTES);
    assert.deepEqual(doc.draws[0],[image,r.x,r.y,r.width,r.height,0,0,spec.width,spec.height]);assert.equal(doc.encodes[0].width,spec.width);assert.equal(doc.encodes[0].height,spec.height);
  }
});

test('oversized encoder output has bounded retries and unsupported source rectangles never draw',async()=>{
  const doc=documentStub(),image={width:800,height:600},r=getCropRect(800,600,1);doc.encode=type=>new Blob([new Uint8Array(CROP_MAX_OUTPUT_BYTES+1)],{type});
  await assert.rejects(exportCrop(image,r,{document:doc}),e=>e.code==='crop_output_size');assert.equal(doc.encodes.length,6);
  assert.deepEqual(doc.encodes.map(x=>x.type),['image/webp','image/webp','image/webp','image/jpeg','image/jpeg','image/jpeg']);
  const invalid=documentStub();await assert.rejects(exportCrop(image,{x:700,y:0,width:400,height:400},{document:invalid}),e=>e.code==='crop_dimensions');assert.equal(invalid.draws.length,0);
  await assert.rejects(exportCrop(image,r,{kind:'__proto__',document:invalid}),e=>e.code==='crop_kind');
});

test('GIF, SVG, empty, and oversized sources are rejected before image decoding',async()=>{
  const doc=documentStub();let decodes=0;doc.defaultView.createImageBitmap=async()=>{decodes++;};
  for(const [input,code]of [[file('image/gif'),'crop_gif_unsupported'],[file('image/svg+xml'),'crop_type'],[file('image/png',0),'crop_source_size'],[file('image/png',20*1024*1024+1),'crop_source_size']])await assert.rejects(cropImage(input,{document:doc}),e=>e.code===code);
  assert.equal(decodes,0);assert.equal(doc.body.children.length,0);
});

test('cancelling while an image decodes releases its bitmap without opening a stale dialog',async()=>{
  let resolve,closed=0;const doc=documentStub(),controller=new AbortController();doc.defaultView.createImageBitmap=()=>new Promise(r=>{resolve=r;});
  const pending=cropImage(file(),{document:doc,signal:controller.signal});controller.abort();resolve({width:1200,height:800,close(){closed++;}});
  assert.equal(await pending,null);assert.equal(closed,1);assert.equal(doc.body.children.length,0);
});

test('a later selection wins over an earlier pending decoder',async()=>{
  let resolveOld,closedOld=0,closedNew=0;const old=documentStub(),fresh=documentStub({width:500,height:500,close(){closedNew++;}});old.defaultView.createImageBitmap=()=>new Promise(r=>{resolveOld=r;});
  const first=cropImage(file(),{document:old});const second=cropImage(file(),{document:fresh});await tick();assert.ok(button(fresh,'Cancel'));resolveOld({width:1000,height:600,close(){closedOld++;}});
  assert.equal(await first,null);assert.equal(closedOld,1);assert.equal(old.body.children.length,0);button(fresh,'Cancel').dispatchEvent(new Event('click'));assert.equal(await second,null);assert.equal(closedNew,1);
});

test('dialog cancellation restores focus and overflow and closes the image once',async()=>{
  let closed=0;const doc=documentStub({width:1200,height:800,close(){closed++;}}),opener=doc.createElement('button');doc.body.append(opener);opener.focus();doc.body.style.overflow='';
  const pending=cropImage(file(),{document:doc});await tick();assert.equal(doc.body.style.overflow,'hidden');button(doc,'Cancel').dispatchEvent(new Event('click'));
  assert.equal(await pending,null);assert.equal(closed,1);assert.equal(doc.body.style.overflow,'');assert.equal(doc.activeElement,opener);
});

test('keyboard crop changes affect the exported image and the returned File has a safe raster extension',async()=>{
  let closed=0;const doc=documentStub({width:1200,height:800,close(){closed++;}});const pending=cropImage(file(),{document:doc,kind:'profileBanner'});await tick();const canvas=doc.body.querySelector('canvas');
  key(canvas,'+');key(canvas,'ArrowRight');key(canvas,'ArrowDown');const preview=doc.draws.at(-1);button(doc,'Use this crop').dispatchEvent(new Event('click'));const result=await pending;
  assert.ok(result instanceof File);assert.equal(result.name,'my-image-cropped.webp');assert.equal(result.type,'image/webp');assert.equal(closed,1);
  const exported=doc.draws.at(-1);assert.deepEqual(exported.slice(1,5),preview.slice(1,5));assert.deepEqual(exported.slice(5),[0,0,1200,400]);
});

test('cancel during asynchronous encoding prevents returning a file or leaving the dialog open',async()=>{
  let resolveEncode,closed=0;const doc=documentStub({width:500,height:500,close(){closed++;}});const create=doc.createElement.bind(doc);doc.createElement=tag=>{const n=create(tag);if(tag==='canvas')n.toBlob=callback=>{resolveEncode=()=>callback(new Blob(['pixels'],{type:'image/webp'}));};return n;};
  const pending=cropImage(file(),{document:doc});await tick();button(doc,'Use this crop').dispatchEvent(new Event('click'));button(doc,'Cancel').dispatchEvent(new Event('click'));
  assert.equal(await pending,null);resolveEncode();await tick();assert.equal(closed,1);assert.equal(doc.body.children.length,0);
});

test('aborted entry does no decoding, and a decoding failure after abort remains a cancellation',async()=>{
  const controller=new AbortController();controller.abort();let calls=0;const doc=documentStub();doc.defaultView.createImageBitmap=async()=>{calls++;};assert.equal(await cropImage(file(),{document:doc,signal:controller.signal}),null);assert.equal(calls,0);
  let reject;const another=new AbortController();doc.defaultView.createImageBitmap=()=>new Promise((_,r)=>{reject=r;});const pending=cropImage(file(),{document:doc,signal:another.signal});another.abort();reject(new Error('cancelled image decode'));assert.equal(await pending,null);
});

test('parent teardown cancels both a visible editor and a pending image decoder',async()=>{
  let closed=0;const doc=documentStub({width:500,height:500,close(){closed++;}});
  const visible=cropImage(file(),{document:doc});await tick();assert.ok(doc.body.querySelector('.crop-overlay'));
  cancelActiveCrop();assert.equal(await visible,null);assert.equal(closed,1);assert.equal(doc.body.children.length,0);
  let decoded;doc.defaultView.createImageBitmap=()=>new Promise(resolve=>{decoded=resolve;});
  const pending=cropImage(file(),{document:doc});cancelActiveCrop();decoded({width:800,height:600,close(){closed++;}});
  assert.equal(await pending,null);assert.equal(closed,2);assert.equal(doc.body.children.length,0);
});
