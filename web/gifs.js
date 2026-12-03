import { TENOR_GIFS } from './tenor-gifs.js';

// Live discovery is supplied by GambCord's authenticated, cached backend. The
// retired Tenor API is not used; the small catalog remains an offline fallback.
const categories=Object.freeze([{id:'all',label:'All GIFs',query:'gaming'},{id:'gaming',label:'Gaming',query:'gaming'},{id:'reactions',label:'Reactions',query:'reaction'},{id:'celebrate',label:'Celebrate',query:'celebration'}]);
const normalise=value=>String(value||'').normalize('NFKC').toLowerCase().trim();
const wellFormed=value=>Array.from(value).map(character=>character.length===1&&/[\ud800-\udfff]/u.test(character)?'\ufffd':character).join('');
const byUrl=new Map(TENOR_GIFS.map(gif=>[gif.url,gif]));
const CACHE_TTL=15*60*1000,CACHE_LIMIT=32,RESULT_LIMIT=24;
function exactUrl(value,host){
  if(typeof value!=='string'||value.length>600||/[\s\\\u0000-\u001f\u007f]/u.test(value))return null;
  try{const url=new URL(value);return url.href===value&&url.protocol==='https:'&&url.hostname===host&&!url.port&&!url.username&&!url.password&&!url.search&&!url.hash?url:null;}catch{return null;}
}
function tenorMediaUrl(value){const url=exactUrl(value,'media.tenor.com');return url&&/^\/[A-Za-z0-9_-]+\/[A-Za-z0-9_.%~-]+\.gif$/i.test(url.pathname)?url.href:null;}
export function validateTenorGif(value){
  if(!value||typeof value!=='object'||typeof value.id!=='string'||!/^\d{1,30}$/.test(value.id))return null;
  const url=tenorMediaUrl(value.url),page=exactUrl(value.pageUrl,'tenor.com');
  if(!url||!page||!/^\/view\/[A-Za-z0-9_.%~-]+$/.test(page.pathname)||!(page.pathname.endsWith('-'+value.id)||page.pathname==='/view/'+value.id))return null;
  const title=typeof value.title==='string'?value.title.replace(/[\u0000-\u001f\u007f]/gu,' ').trim().slice(0,120):'';
  const dimension=input=>Number.isInteger(input)&&input>0&&input<=4096?input:240;
  return Object.freeze({id:value.id,title:title||'Tenor GIF',url,pageUrl:page.href,width:dimension(value.width),height:dimension(value.height)});
}
export function findTenorGif(url){
  if(typeof url!=='string')return null;
  const known=byUrl.get(url);if(known)return known;
  // Received messages only carry a media URL. Attribute the verified CDN host
  // without trusting arbitrary source links from message metadata.
  return tenorMediaUrl(url)?{url,title:'Tenor GIF',pageUrl:url,width:240,height:240}:null;
}
export function filterTenorGifs(query='',category='all'){
  const words=normalise(String(query||'').slice(0,80)).split(/\s+/u).filter(Boolean);
  return TENOR_GIFS.filter(gif=>(category==='all'||gif.category===category)&&words.every(word=>normalise([gif.title,...gif.tags].join(' ')).includes(word)));
}
export function tenorSearchUrl(query=''){
  const term=Array.from(String(query||'').normalize('NFKC').trim().slice(0,80))
    .map(character=>character.length===1&&/[\ud800-\udfff]/u.test(character)?'\ufffd':character).join('').replace(/\s+/gu,'-');
  return term?'https://tenor.com/search/'+encodeURIComponent(term)+'-gifs':'https://tenor.com/';
}
function element(doc,tag,attrs={},text=''){
  const node=doc.createElement(tag);
  for(const [key,value]of Object.entries(attrs)){if(key==='class')node.className=value;else node.setAttribute(key,String(value));}
  if(text)node.textContent=text;
  return node;
}

export function createGifPicker({document:doc=globalThis.document,onSelect,onUpload,searchTenor=null,cache=new Map(),isAvailable=()=>true,debounceMs=550}={}){
  if(!doc?.createElement||typeof onSelect!=='function'||typeof onUpload!=='function')throw new TypeError('A document and GIF selection/upload callbacks are required.');
  const clock=doc.defaultView||globalThis,live=typeof searchTenor==='function';
  const root=element(doc,'section',{class:'tenor-picker','aria-label':'Tenor GIF selection'});
  const label=element(doc,'label',{class:'tenor-search-field'}),labelText=element(doc,'span',{class:'visually-hidden'},'Search Tenor GIFs');
  const search=element(doc,'input',{type:'search',placeholder:live?'Search Tenor…':'Search this demo selection…',maxlength:80,'aria-label':'Search Tenor GIFs',autocomplete:'off',spellcheck:'false'});
  label.append(labelText,search);
  const tabs=element(doc,'div',{class:'tenor-categories','aria-label':'GIF categories'}),grid=element(doc,'div',{class:'tenor-grid'}),status=element(doc,'p',{class:'tenor-results-status',role:'status','aria-live':'polite'});
  const footer=element(doc,'div',{class:'tenor-picker-footer'});
  const upload=element(doc,'button',{type:'button',class:'button small secondary'},'Upload a GIF');
  const browse=element(doc,'a',{class:'button small secondary',href:tenorSearchUrl(),target:'_blank',rel:'noopener noreferrer nofollow',referrerpolicy:'no-referrer'},'Browse more on Tenor');
  const note=element(doc,'p',{class:'tenor-selection-note'}),retry=element(doc,'button',{type:'button',class:'button small secondary tenor-retry',hidden:''},'Try live search again');
  const brand=element(doc,'a',{class:'tenor-attribution',href:'https://tenor.com/',target:'_blank',rel:'noopener noreferrer',referrerpolicy:'no-referrer'},'Via Tenor');
  let category='all',timer=null,retryTimer=null,controller=null,sequence=0,disposed=false,focusResults=false,displayedQuery=null;
  const active=()=>!disposed&&isAvailable();
  const stop=()=>{++sequence;if(timer!==null)clock.clearTimeout(timer);timer=null;controller?.abort();controller=null;};
  const dispose=()=>{if(disposed)return;disposed=true;stop();if(retryTimer!==null)clock.clearTimeout(retryTimer);retryTimer=null;};
  Object.defineProperty(root,'dispose',{value:dispose});
  const selectedQuery=()=>{const term=normalise(search.value.slice(0,80)).replace(/\s+/gu,' ');const extra=categories.find(item=>item.id===category).query;return wellFormed((term?(category==='all'?term:term+' '+extra):extra).slice(0,80));};
  const updateControls=()=>{for(const button of tabs.children)button.setAttribute('aria-pressed',String(button.dataset.category===category));browse.href=tenorSearchUrl(search.value||categories.find(item=>item.id===category).query);};
  const show=(matches,{fallback=false,demo=false,empty='No GIFs found. Try another search.'}={})=>{
    grid.replaceChildren();grid.setAttribute('aria-busy','false');
    if(!matches.length)grid.append(element(doc,'div',{class:'tenor-empty'},empty));
    for(const gif of matches){
      const button=element(doc,'button',{type:'button',class:'tenor-gif','aria-label':'Choose GIF: '+gif.title,'data-tenor-id':gif.id,title:gif.title});
      const picture=element(doc,'img',{src:gif.url,alt:gif.title,width:gif.width,height:gif.height,loading:'lazy',decoding:'async',referrerpolicy:'no-referrer'});
      const caption=element(doc,'span',{class:'tenor-gif-title',hidden:''});
      picture.addEventListener('error',()=>{button.disabled=true;button.classList.add('unavailable');picture.removeAttribute('src');caption.hidden=false;caption.textContent='GIF unavailable';});
      button.append(picture,caption);button.addEventListener('click',()=>{if(active()&&!button.disabled)onSelect(gif);});grid.append(button);
    }
    status.textContent=`${matches.length} ${fallback?'saved ':demo?'demo ':''}GIF${matches.length===1?'':'s'}${!fallback&&!demo?' from Tenor':''}`;
    root.dataset.mode=demo?'demo':fallback?'fallback':'live';grid.scrollTop=0;
    if(focusResults){grid.querySelector('button:not([disabled])')?.focus();focusResults=false;}
  };
  const fallback=(message,retryAfter=0)=>{
    let matches=filterTenorGifs(search.value,category);if(!matches.length)matches=filterTenorGifs('',category);
    show(matches,{fallback:true});note.textContent=message+' Showing saved GIFs.';retry.hidden=false;
    const seconds=Math.ceil(Math.max(0,Math.min(86400,retryAfter)));retry.disabled=seconds>0;
    if(retryTimer!==null)clock.clearTimeout(retryTimer);
    if(seconds){note.textContent+=` Try live search again in ${seconds} seconds.`;retryTimer=clock.setTimeout(()=>{retryTimer=null;if(active()){retry.disabled=false;note.textContent='Live search was unavailable. You can try again, or choose a saved GIF.';}},seconds*1000);}
  };
  const readCache=query=>{const key='q:'+query,entry=cache.get(key);if(!entry)return null;if(entry.expires<=Date.now()){cache.delete(key);return null;}cache.delete(key);cache.set(key,entry);return entry;};
  const writeCache=(query,results,stale=false)=>{const key='q:'+query;cache.delete(key);cache.set(key,{results,stale,expires:Date.now()+CACHE_TTL});while(cache.size>CACHE_LIMIT)cache.delete(cache.keys().next().value);};
  const run=async(query,generation)=>{
    if(!active()||generation!==sequence){if(!isAvailable())dispose();return;}
    const request=new (clock.AbortController||globalThis.AbortController)();controller=request;
    try{
      const response=await searchTenor(query,{signal:request.signal});
      if(!active()||generation!==sequence||request.signal.aborted){if(!isAvailable())dispose();return;}
      if(response?.provider!=='tenor'||!Array.isArray(response.results))throw new Error('Invalid GIF search response');
      const unique=new Map();for(const entry of response.results.slice(0,RESULT_LIMIT)){const gif=validateTenorGif(entry);if(gif&&!unique.has(gif.url))unique.set(gif.url,gif);}
      const matches=[...unique.values()];if(response.results.length&&!matches.length)throw new Error('Invalid GIF results');
      writeCache(query,matches,Boolean(response.stale));show(matches);displayedQuery=query;note.textContent=response.stale?'Showing recently saved Tenor results while live search is unavailable.':'Choose a GIF, add a caption, and send when you’re ready.';retry.hidden=true;
    }catch(error){
      if(!active()||generation!==sequence||request.signal.aborted||error?.name==='AbortError'||error?.code==='cancelled')return;
      const retryAfter=Math.max(3,Math.min(86400,Number(error?.retryAfter)||0));cache.retryAt=Date.now()+retryAfter*1000;
      fallback(error?.status===429?'Live GIF search needs a short break.':'Live GIF search is unavailable right now.',retryAfter);
    }finally{if(controller===request)controller=null;}
  };
  const schedule=(immediate=false)=>{
    stop();updateControls();if(!active()){dispose();return;}
    if(!live){show(filterTenorGifs(search.value,category),{demo:true,empty:'No GIFs in this selection match. Try another word or browse more on Tenor.'});note.textContent='Demo preview: this starter selection is local. Connect the backend to search Tenor automatically.';return;}
    if(retryTimer!==null){clock.clearTimeout(retryTimer);retryTimer=null;}retry.hidden=true;
    const term=normalise(search.value.slice(0,80)),query=selectedQuery();
    if(Array.from(term).length===1){show([],{empty:'Type at least two characters to search Tenor.'});status.textContent='Keep typing to search';note.textContent='Search for a game, a reaction, or a moment.';return;}
    const cached=readCache(query);if(cached){show(cached.results);displayedQuery=query;note.textContent=cached.stale?'Showing recently saved Tenor results while live search is unavailable.':'Choose a GIF, add a caption, and send when you’re ready.';return;}
    const remaining=((cache.retryAt||0)-Date.now())/1000;if(remaining>0){fallback('Live GIF search is resting for a moment.',remaining);return;}
    status.textContent='Searching Tenor…';note.textContent='Finding GIFs for '+query+'…';root.dataset.mode='loading';grid.setAttribute('aria-busy','true');grid.replaceChildren(element(doc,'div',{class:'tenor-empty tenor-loading'},'Finding GIFs…'));
    const generation=sequence;if(immediate)void run(query,generation);else timer=clock.setTimeout(()=>{timer=null;void run(query,generation);},Math.max(0,debounceMs));
  };
  for(const item of categories){const tab=element(doc,'button',{type:'button',class:'tenor-category','data-category':item.id,'aria-pressed':String(item.id==='all')},item.label);tab.addEventListener('click',()=>{category=item.id;schedule(true);});tabs.append(tab);}
  search.addEventListener('input',event=>{if(!event.isComposing)schedule();});
  search.addEventListener('compositionend',()=>schedule());
  search.addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.isComposing){event.preventDefault();focusResults=true;if(!live||displayedQuery===selectedQuery()){grid.querySelector('button:not([disabled])')?.focus();focusResults=false;}else schedule(true);}});
  retry.addEventListener('click',()=>{if(!retry.disabled)schedule(true);});upload.addEventListener('click',()=>{if(active())onUpload();});
  footer.append(brand,browse,upload);root.append(label,tabs,status,grid,note,retry,footer);schedule(true);return root;
}
