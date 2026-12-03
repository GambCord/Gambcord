import config from './config.js';
import { VoiceSession, getVoiceCapabilities } from './voice.js';
import { createUploadClient, UPLOAD_MAX_BYTES } from './uploads.js';
import { EFFECT_CATALOG, PROFILE_EFFECT_IDS, normalizeEffect, getEffect, createEffectScene, decorateAvatar } from './effects.js';
import { cropImage, cancelActiveCrop } from './crop.js';
import { MinecraftQueue } from './queue.js';
import { createGifPicker, findTenorGif, validateTenorGif } from './gifs.js';
import { createEmojiPicker } from './emojis.js';
import { EMOJI_VALUES } from './emoji-data.js';

const APP_VERSION = '5.3.0';
const SDK_VERSION = '13.4.0';
const MAX_MESSAGE = 2000;
const REACTION_EMOJI = new Set(EMOJI_VALUES);
const AVATAR_COLORS = ['#8b7cf6', '#59bbaa', '#dd91b9', '#6f9ce0', '#d8a763', '#ad8bdd'];
const PERMISSIONS = {
  viewChannel:'View channel',sendMessages:'Send messages',react:'Add reactions',embedLinks:'Embed media',
  manageMessages:'Manage messages',manageChannels:'Manage channels',manageRoles:'Manage roles',
  kickMembers:'Kick members',banMembers:'Ban members',timeoutMembers:'Time out members',
  manageServer:'Manage server',createInvites:'Create invites'
};
const PROFILE_EFFECTS = PROFILE_EFFECT_IDS;
const EFFECT_LABELS = Object.fromEntries(EFFECT_CATALOG.map(item=>[item.id,item.label]));
const ICON_PATHS = {
  camera:'<rect x="2" y="5" width="14" height="14" rx="3"/><path d="m16 10 6-4v12l-6-4"/>',
  cameraOff:'<path d="m3 3 18 18M16 9l6-3v12l-3-2M12 5h1a3 3 0 0 1 3 3v4M16 17a2 2 0 0 1-2 2H5a3 3 0 0 1-3-3V8a3 3 0 0 1 1-2"/>',
  mic:'<rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"/>',
  micOff:'<path d="m3 3 18 18M9 9v3a3 3 0 0 0 5.1 2.1M9 4a3 3 0 0 1 6 0v6M5 10v2a7 7 0 0 0 12 5M19 10v2M12 19v3M8 22h8"/>',
  headphones:'<path d="M4 14v-3a8 8 0 0 1 16 0v3"/><rect x="3" y="12" width="4" height="9" rx="2"/><rect x="17" y="12" width="4" height="9" rx="2"/>',
  screen:'<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4m-4-11 4-4 4 4M12 6v7"/>',
  phoneOff:'<path d="M3 16v-4a14 14 0 0 1 18 0v4l-5 1-1-4a10 10 0 0 0-6 0l-1 4-5-1ZM3 3l18 18"/>',
  expand:'<path d="M8 3H3v5M16 3h5v5M3 16v5h5M21 16v5h-5"/>',
  gamepad:'<path d="M8 6h8a5 5 0 0 1 5 4l1 7a3 3 0 0 1-5 2l-3-3h-4l-3 3a3 3 0 0 1-5-2l1-7a5 5 0 0 1 5-4Z"/><path d="M6 10v4M4 12h4M16 11h.01M19 13h.01"/>',
  hash: '<path d="M5 9h14M4 15h14M11 3 7 21M17 3l-4 18"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  chevron: '<path d="m9 5 7 7-7 7"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  settings: '<path d="m9 3-1 3-3 1-2 4 2 3 1 3 4 2 3-2 3-1 2-4-2-3-1-3-4-2Z"/><circle cx="10.5" cy="11" r="3"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  users: '<circle cx="9" cy="8" r="3"/><path d="M3 20v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6M17 14a5 5 0 0 1 4 5v1"/>',
  userPlus: '<circle cx="8.5" cy="8" r="3.5"/><path d="M2 21v-3a6.5 6.5 0 0 1 13 0v3M19 7v6M16 10h6"/>',
  chat: '<path d="M21 11a8 8 0 0 1-8 8H8l-5 3 1.5-6A8 8 0 1 1 21 11Z"/><path d="M8 10h.01M12 10h.01M16 10h.01"/>',
  send: '<path d="m21 3-6.5 18-4-7.5L3 9.5 21 3ZM10.5 13.5 21 3"/>',
  smile: '<circle cx="12" cy="12" r="9"/><path d="M8 14s1 3 4 3 4-3 4-3M8 8h.01M16 8h.01"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m3 7 9 6 9-6"/>',
  shield: '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z"/><path d="m8 12 3 3 5-6"/>',
  cloud: '<path d="M7 18a5 5 0 1 1 1-10 7 7 0 0 1 13 3 4 4 0 0 1-1 7H7Z"/>',
  bolt: '<path d="m13 2-9 12h7l-1 8 10-13h-7l1-7Z"/>',
  edit: '<path d="m15 4 5 5M4 20l5-1L21 7a3.5 3.5 0 0 0-5-5L4 14v6Z"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7M14 10v7"/>',
  copy: '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V3H3v13h5"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  crown: '<path d="m3 7 5 4 4-7 4 7 5-4-2 13H5L3 7ZM5 16h14"/>',
  logout: '<path d="M10 3H4v18h6M8 12h13m-5-5 5 5-5 5"/>',
  moon: '<path d="M21 13A9 9 0 0 1 11 3a9 9 0 1 0 10 10Z"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5 19 19M5 19l1.5-1.5M17.5 6.5 19 5"/>',
  arrow: '<path d="M4 12h16m-6-6 6 6-6 6"/>',
  refresh: '<path d="M20 7v5h-5M4 17v-5h5M5 7a8 8 0 0 1 14-1l1 6M4 12l1 6a8 8 0 0 0 14-1"/>',
  link: '<path d="m9 15 6-6M8 16l-2 2a4 4 0 0 1-6-6l5-5a4 4 0 0 1 6 0M16 8l2-2a4 4 0 0 1 6 6l-5 5a4 4 0 0 1-6 0" transform="translate(1 0) scale(.9)"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7h.01"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="3"/><path d="M8 10V6a4 4 0 0 1 8 0v4M12 14v3"/>',
  more:'<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  film:'<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m10 8 6 4-6 4V8ZM7 4v16M17 4v16"/>',
  image:'<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.5"/><path d="m3 17 6-6 4 4 3-3 5 5"/>',
  heart:'<path d="M20.5 5.6a5 5 0 0 0-7.1 0L12 7l-1.4-1.4a5 5 0 0 0-7.1 7.1L12 21l8.5-8.3a5 5 0 0 0 0-7.1Z"/>',
  palette:'<path d="M12 3a9 9 0 1 0 0 18h2a2 2 0 0 0 1-3.7c-.8-.5-.5-1.7.5-1.7H18c3 0 4-3.5 3-6A9 9 0 0 0 12 3Z"/><path d="M7 8h.01M11 6h.01M16 8h.01M6 13h.01"/>',
  star:'<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  ban:'<circle cx="12" cy="12" r="9"/><path d="m5.6 5.6 12.8 12.8"/>',
  download:'<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  upload:'<path d="M12 16V4m-5 5 5-5 5 5M4 16v5h16v-5"/>',
};

function icon(name, size = 19) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  el.setAttribute('viewBox', '0 0 24 24');
  el.setAttribute('width', size);
  el.setAttribute('height', size);
  el.setAttribute('fill', 'none');
  el.setAttribute('stroke', 'currentColor');
  el.setAttribute('stroke-width', '1.65');
  el.setAttribute('stroke-linecap', 'round');
  el.setAttribute('stroke-linejoin', 'round');
  el.setAttribute('aria-hidden', 'true');
  el.innerHTML = ICON_PATHS[name] || ICON_PATHS.chat;
  return el;
}

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'style') {for(const [property,setting] of Object.entries(value))property.startsWith('--')?el.style.setProperty(property,setting):el.style[property]=setting;}
    else if (key === 'value') el.value = value;
    else if (key === 'disabled' || key === 'checked') el[key] = Boolean(value);
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) if (child !== null && child !== undefined && child !== false) el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  return el;
}

const $ = (selector, parent = document) => parent.querySelector(selector);
const app = $('#app');
const modalRoot = $('#modal-root');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const safeColor = color => /^#[0-9a-f]{6}$/i.test(color || '') ? color : AVATAR_COLORS[0];
const initials = name => (name || '?').trim().split(/\s+/).slice(0, 2).map(part => part[0]).join('').toUpperCase();
const fmtNumber = value => Number(value || 0).toLocaleString();
const uuid = () => crypto.randomUUID ? crypto.randomUUID() : ([1e7]+-1e3+-4e3+-8e3+-1e11).replace(/[018]/g,c=>(c^crypto.getRandomValues(new Uint8Array(1))[0]&15>>c/4).toString(16));
function loadPreference(key, fallback) { try { return localStorage.getItem(key) || fallback; } catch { return fallback; } }
function savePreference(key, value) { try { localStorage.setItem(key, value); } catch { /* Preferences are optional. */ } }
function safeUrl(value){
  if(typeof value!=='string'||value.length>2048||/[\u0000-\u0020\u007f\\]/.test(value))return '';
  try{const u=new URL(value),host=u.hostname.toLowerCase().replace(/\.$/,'');if(u.protocol!=='https:'||u.username||u.password||u.port||!host.includes('.')||host.includes(':')||/^\d+(?:\.\d+){3}$/.test(host)||host.split('.').some(label=>!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))||/(?:^|\.)(?:localhost|local|internal|lan|home|test|invalid|onion)$/.test(host)||/%(?:0[0-9a-f]|1[0-9a-f]|7f)/i.test(value))return '';u.hostname=host;u.hash='';return u.href;}catch{return '';}
}
function safeImageUrl(value){const safe=safeUrl(value);if(!safe)return '';const url=new URL(safe),cdns=['images.unsplash.com','images.pexels.com','avatars.githubusercontent.com','i.imgur.com','cdn.discordapp.com','media.discordapp.net','media.giphy.com','i.giphy.com','media0.giphy.com','media1.giphy.com','media2.giphy.com','media3.giphy.com','media4.giphy.com','media.tenor.com','c.tenor.com'];return !/\.(svg|svgz|html?|xhtml|xml|js|mjs|mp4|webm)$/i.test(url.pathname)&&(/\.(png|jpe?g|webp|gif)$/i.test(url.pathname)||cdns.includes(url.hostname))?safe:'';}

function avatar(user, size = '', {current=true} = {}) {
  // Voice and queue snapshots can outlive a profile edit. Our own picture is
  // always taken from the current account; editor previews opt out explicitly.
  const person=current&&user?.id===state.user?.id?{...user,...state.user}:user;
  const effect=normalizeEffect(person?.effect);
  const node=h('span',{class:`avatar ${size} effect-${effect}`,style:{background:safeColor(person?.color),'--avatar-color':safeColor(person?.color)},'aria-hidden':'true'},h('span',{class:'avatar-initials'},initials(person?.displayName)));
  const img=artworkImage(person?.avatarAssetId,{legacy:person?.avatarUrl,visibilityTarget:node,className:'profile-picture'});
  if(img){img.addEventListener('load',()=>node.classList.add('has-profile-picture'));img.addEventListener('error',()=>node.classList.remove('has-profile-picture'));node.append(img);}
  decorateAvatar(node,effect);
  return node;
}
function serverIcon(server,className=''){
  const node=h('span',{class:`server-art-icon ${className}`},h('span',{class:'server-icon-fallback'},server.icon||initials(server.name)));const img=artworkImage(server.iconAssetId,{visibilityTarget:node});if(img){img.addEventListener('load',()=>node.classList.add('has-server-picture'));img.addEventListener('error',()=>node.classList.remove('has-server-picture'));node.append(img);}return node;
}

function profileAvatar(user,size=''){return h('button',{class:'avatar-button',type:'button','data-profile-id':user?.id,title:`View ${user?.displayName||'member'}’s profile`,'aria-label':`View ${user?.displayName||'member'}’s profile`,onclick:event=>showProfile(user,true,event.currentTarget),oncontextmenu:event=>{event.preventDefault();userMenu(event,user);}},avatar(user,size));}
function iconButton(name, label, handler, extraClass = '') { return h('button', {class:`icon-button ${extraClass}`,type:'button',title:label,'aria-label':label,onclick:handler}, icon(name)); }
function button(text, handler, type = '', iconName = '') { return h('button', {class:`button ${type}`,type:'button',onclick:handler}, iconName && icon(iconName,16), text); }
function toast(message, error = false) {
  const node = h('div',{class:`toast ${error?'error':''}`},message);
  $('#toast-root').append(node);
  setTimeout(()=>node.remove(), error ? 6500 : 3800);
}
function setBusy(buttonEl, busy, label) { buttonEl.disabled = busy; buttonEl.replaceChildren(...(busy ? [h('span',{class:'spinner'}),document.createTextNode(' Please wait…')] : [document.createTextNode(label)])); }

const state = {
  mode:'setup', user:null, capabilities:{appAdmin:false}, pendingRegistration:null, servers:[], channels:[], dms:[], groups:[], blocked:[], privacyRevision:0, members:new Map(), views:new Map(),
  serverId:null, channelId:null, status:null, drafts:new Map(), sendPending:new Map(), sending:false,
  lastSentAt:0, lastActivity:Date.now(), pollTimer:null, polling:false, backoff:0,nextPollAt:0,
  session:0, navigation:0, showMembers:true, sidebarOpen:false, search:'',metadataLoading:false,activeRequests:new Set(),
  theme:loadPreference('gambcord-theme','cyber'), auth:null, authSdk:null, firebaseUser:null,
  authMode:'login', authBusy:false, verificationSentAt:0, invite:new URL(location.href).searchParams.get('invite') || '',
  demoMessages:new Map(), demoRevisions:new Map(), demoUsers:[], demoInvites:new Map(),
  roles:new Map(),serverPermissions:new Map(),overrides:new Map(),demoBans:new Map(),
  friends:[],incoming:[],outgoing:[],friendsLoaded:false,friendsTab:'all',homeView:'friends',
  mediaDrafts:new Map(),profileCache:new Map(),gifSearchCache:new Map(),customTheme:null,uploading:new Set(),demoUploads:new Map(),demoArtwork:new Map(),recoveryComplete:false,
  reducedMotion:loadPreference('gambcord-reduced-motion','false')==='true',
  voicePresence:new Map(), voicePresenceServer:null, voicePresenceUpdatedAt:0, voicePresenceLoaded:false,
  voicePresenceError:'', voicePresenceTimer:null, voicePresenceRequest:null, voicePresenceGeneration:0, voicePresencePollAfterMs:30000,voicePresenceNextAt:0,
};

const configured = Boolean(config?.apiBaseUrl && !/YOUR_|REPLACE|\.X\./i.test(config.apiBaseUrl) && config?.firebase?.apiKey && config?.firebase?.projectId);
const API_BASE = String(config?.apiBaseUrl || '').replace(/\/+$/, '');

function isAppAdmin(){return Boolean(state.user&&state.capabilities?.appAdmin===true);}
function applyStatus(status){
  if(!status)return;
  state.status=isAppAdmin()?status:{mode:status.mode||'online',reason:status.mode==='backup'?'Chat is using backup storage.':''};
}

function registrationDraft(user=state.firebaseUser){
  if(!user?.uid)return null;
  let draft=state.pendingRegistration?.uid===user.uid?state.pendingRegistration:null;
  if(!draft)try{draft=JSON.parse(sessionStorage.getItem('gambcord-registration:'+user.uid)||'null');}catch{/* The form also works without browser storage. */}
  if(!draft||draft.uid!==user.uid||typeof draft.handle!=='string'||typeof draft.displayName!=='string')return null;
  return {uid:user.uid,handle:draft.handle.slice(0,24),displayName:draft.displayName.slice(0,40)};
}
function saveRegistrationDraft(user,values){
  if(!user?.uid)return;
  const draft={uid:user.uid,handle:values.handle,displayName:values.displayName};
  state.pendingRegistration=draft;
  try{sessionStorage.setItem('gambcord-registration:'+user.uid,JSON.stringify(draft));}catch{/* Keep this account's draft in memory when storage is unavailable. */}
}
function clearRegistrationDraft(user=state.firebaseUser){
  if(!user?.uid)return;
  if(state.pendingRegistration?.uid===user.uid)state.pendingRegistration=null;
  try{sessionStorage.removeItem('gambcord-registration:'+user.uid);}catch{/* Storage is optional. */}
}

class ApiError extends Error {
  constructor(message, code = 'unknown', status = 0, retryAfter = 0) { super(message);this.code=code;this.status=status;this.retryAfter=Number(retryAfter)||0; }
}

async function api(path, options = {}) {
  if (!navigator.onLine) throw new ApiError('You are offline. Your unsent message is still here.','offline');
  if (!state.firebaseUser) throw new ApiError('Please sign in again.','signed_out',401);
  const requestSession=state.session,requestUser=state.firebaseUser;
  const method = options.method || 'GET';
  const body = options.body === undefined ? undefined : JSON.stringify(options.body);
  const controller = new AbortController();
  const abortExternal=()=>controller.abort();
  if(options.signal?.aborted)controller.abort();else options.signal?.addEventListener('abort',abortExternal,{once:true});
  state.activeRequests.add(controller);
  const timer = setTimeout(()=>controller.abort(),20000);
  try {
    if(controller.signal.aborted)throw new ApiError('The request was cancelled.','cancelled');
    let token = await requestUser.getIdToken();
    if(controller.signal.aborted)throw new ApiError('The request was cancelled.','cancelled');
    if(state.session!==requestSession||state.firebaseUser!==requestUser)throw new ApiError('Your account session changed. Please try again.','session_changed',401);
    let response = await fetch(API_BASE+path,{method,headers:{Authorization:`Bearer ${token}`,...(body?{'Content-Type':'application/json'}:{})},body,signal:controller.signal,credentials:'omit',cache:'no-store'});
    if(response.status===401){
      if(state.session!==requestSession||state.firebaseUser!==requestUser)throw new ApiError('Your account session changed. Please try again.','session_changed',401);
      token = await requestUser.getIdToken(true);
      if(controller.signal.aborted)throw new ApiError('The request was cancelled.','cancelled');
      if(state.session!==requestSession||state.firebaseUser!==requestUser)throw new ApiError('Your account session changed. Please try again.','session_changed',401);
      response = await fetch(API_BASE+path,{method,headers:{Authorization:`Bearer ${token}`,...(body?{'Content-Type':'application/json'}:{})},body,signal:controller.signal,credentials:'omit',cache:'no-store'});
    }
    let data;
    try { data = await response.json(); } catch { throw new ApiError('The server returned an unexpected response. Check the backend URL and deployment.','invalid_response',response.status); }
    if(state.session!==requestSession||state.firebaseUser!==requestUser)throw new ApiError('Your account session changed. Please try again.','session_changed',401);
    if(!response.ok){const error=data.error||{};throw new ApiError(error.message||'That action could not be completed.',error.code||'request_failed',response.status,error.retryAfter||response.headers.get('Retry-After'));}
    if(typeof data.voiceWarning==='string'&&data.voiceWarning)toast(data.voiceWarning,true);
    return data;
  } catch(error){
    if(error instanceof ApiError) throw error;
    if(error.name==='AbortError'&&options.signal?.aborted)throw new ApiError('The request was cancelled.','cancelled');
    if(error.name==='AbortError') throw new ApiError('The request timed out. If you were sending, retrying the same message is safe.','timeout');
    throw new ApiError('Could not reach GambCord. Check your connection and backend settings, then try again.','network');
  } finally {clearTimeout(timer);options.signal?.removeEventListener('abort',abortExternal);state.activeRequests.delete(controller);}
}

/* Voice media elements live outside the chat renderer so navigation never restarts audio. */
let voiceSession=null;
let voiceSnapshot={status:'idle',channelId:null,channelName:'',participants:[],muted:true,deafened:false,sharing:false,permissions:{speak:false,share:false,camera:false,serverMuted:false},cameraOn:false,maxPeers:6,error:null};
const voiceUi={root:null,dock:null,stage:null,mediaBin:null,expanded:false,audioBlocked:false,media:new Map(),videoCards:new Map()};
function getVoiceSession(){
  if(!voiceSession){voiceSession=new VoiceSession({api,onChange:snapshot=>{const previous=voiceSnapshot;voiceSnapshot=snapshot;rememberLiveVoicePresence(previous);renderVoice();},onError:error=>toast(error.message||String(error),true)});voiceSession.setBlockedUsers?.(state.blocked.map(user=>user.id));}
  return voiceSession;
}

/* One foreground read covers the visible server. Inspecting voice never joins a
   room, opens a microphone, or starts a separate request for every channel. */
function voicePresenceActive(){return state.mode==='live'&&Boolean(state.serverId)&&!document.hidden&&navigator.onLine&&state.channels.some(channel=>channel.serverId===state.serverId&&channel.kind==='voice'&&can('viewChannel',channel));}
function stopVoicePresencePolling(clear=false){
  if(state.voicePresenceTimer)clearTimeout(state.voicePresenceTimer);
  state.voicePresenceTimer=null;++state.voicePresenceGeneration;
  state.voicePresenceRequest?.controller.abort();state.voicePresenceRequest=null;
  if(clear){state.voicePresence.clear();state.voicePresenceServer=null;state.voicePresenceUpdatedAt=0;state.voicePresenceLoaded=false;state.voicePresenceError='';state.voicePresenceNextAt=0;state.voicePresencePollAfterMs=30000;}
}
function scheduleVoicePresencePoll(delay){
  if(state.voicePresenceTimer)clearTimeout(state.voicePresenceTimer);state.voicePresenceTimer=null;
  if(!voicePresenceActive()||state.voicePresenceServer!==state.serverId)return;
  const idle=Date.now()-state.lastActivity>60000;
  const interval=delay===undefined?Math.max(state.voicePresencePollAfterMs,idle?60000:30000,state.voicePresenceNextAt-Date.now()):Math.max(0,delay);
  state.voicePresenceTimer=setTimeout(()=>{state.voicePresenceTimer=null;loadVoicePresence();},interval);
}
function syncVoicePresenceWatch(){
  if(state.voicePresenceServer!==state.serverId){stopVoicePresencePolling(true);state.voicePresenceServer=state.serverId;}
  if(!voicePresenceActive()){stopVoicePresencePolling(!state.serverId||state.mode!=='live');return;}
  if(!state.voicePresenceRequest&&!state.voicePresenceTimer)loadVoicePresence();
}
async function loadVoicePresence(){
  if(!voicePresenceActive()||state.voicePresenceServer!==state.serverId||state.voicePresenceRequest)return;
  if(state.voicePresenceNextAt>Date.now()){scheduleVoicePresencePoll(state.voicePresenceNextAt-Date.now());return;}
  const serverId=state.serverId,session=state.session,generation=state.voicePresenceGeneration,controller=new AbortController();
  const request={serverId,controller};state.voicePresenceRequest=request;
  const current=()=>state.mode==='live'&&state.session===session&&state.serverId===serverId&&state.voicePresenceGeneration===generation&&!controller.signal.aborted&&!document.hidden;
  try{
    const data=await api('/v1/servers/'+encodeURIComponent(serverId)+'/voice-presence',{signal:controller.signal});
    if(!current()||data.serverId!==serverId)return;
    const allowed=new Set(state.channels.filter(channel=>channel.serverId===serverId&&channel.kind==='voice'&&can('viewChannel',channel)).map(channel=>channel.id));
    const presence=new Map();
    for(const room of (Array.isArray(data.channels)?data.channels:[]).slice(0,20)){
      if(!allowed.has(room.channelId))continue;
      const seen=new Set(),participants=[];
      for(const peer of (Array.isArray(room.participants)?room.participants:[]).slice(0,6)){
        if(typeof peer?.id!=='string'||seen.has(peer.id)||isBlocked(peer.profile?.id||peer.id))continue;
        seen.add(peer.id);participants.push(peer);
      }
      presence.set(room.channelId,participants);
    }
    state.voicePresence=presence;state.voicePresenceLoaded=true;state.voicePresenceError='';state.voicePresenceUpdatedAt=Date.now();
    const suggested=Number(data.pollAfterMs);state.voicePresencePollAfterMs=Number.isFinite(suggested)?Math.max(30000,Math.min(300000,suggested)):30000;
    state.voicePresenceNextAt=Date.now()+state.voicePresencePollAfterMs;rememberLiveVoicePresence();renderVoicePresenceViews();
  }catch(error){
    if(!current())return;
    // Failed or stale snapshots never keep presenting someone as currently in a call.
    state.voicePresence.clear();state.voicePresenceLoaded=false;state.voicePresenceError=error.status===403?'Voice participants are not available for this server.':'Voice participants are temporarily unavailable.';
    const retry=Math.max(error.code==='voice_not_configured'?120000:60000,Math.min(86400000,Number(error.retryAfter||0)*1000));
    state.voicePresenceNextAt=Date.now()+retry;rememberLiveVoicePresence();renderVoicePresenceViews();
  }finally{
    if(state.voicePresenceRequest===request)state.voicePresenceRequest=null;
    if(current())scheduleVoicePresencePoll();
  }
}
function rememberLiveVoicePresence(previous){
  if(previous?.channelId&&previous.status==='connected'&&(voiceSnapshot.channelId!==previous.channelId||voiceSnapshot.status!=='connected')){
    const remaining=(state.voicePresence.get(previous.channelId)||previous.participants||[]).filter(peer=>!peer.isSelf&&peer.id!==state.user?.id&&peer.id!==previous.selfId);
    state.voicePresence.set(previous.channelId,remaining);
  }
  const channel=state.channels.find(item=>item.id===voiceSnapshot.channelId);
  if(voiceSnapshot.status==='connected'&&channel?.kind==='voice'&&channel.serverId===state.serverId){
    state.voicePresence.set(channel.id,(voiceSnapshot.participants||[]).map(peer=>({id:peer.id,profile:peer.profile,muted:peer.muted,deafened:peer.deafened,sharing:peer.sharing,cameraOn:peer.cameraOn,permissions:peer.permissions,isSelf:peer.isSelf})));
  }
}
function peopleInVoice(channelId){
  const channel=state.channels.find(item=>item.id===channelId);
  if(!channel||channel.kind!=='voice'||channel.serverId!==state.serverId||!can('viewChannel',channel))return [];
  const peers=voiceSnapshot.channelId===channelId&&voiceSnapshot.status==='connected'?voiceSnapshot.participants:state.voicePresence.get(channelId);
  return (peers||[]).filter(peer=>!isBlocked(peer.profile?.id||peer.id)).slice(0,6);
}
function voicePresencePerson(peer,compact){
  const person=profileForPeer(peer),self=person.id===state.user?.id;
  const label=peer.permissions?.serverMuted?'Server muted':peer.deafened?'Deafened':peer.muted?'Microphone off':'In voice';
  return h('div',{class:'voice-presence-person'+(compact?' compact':''),'data-voice-user':person.id},profileAvatar(person,'small'),h('button',{class:'voice-presence-name',type:'button',onclick:event=>showProfile(person,true,event.currentTarget)},h('strong',{},person.displayName,self?' (you)':''),!compact&&h('small',{},label)),h('span',{class:'voice-presence-state',title:label,'aria-label':label},icon(peer.deafened?'headphones':peer.muted||peer.permissions?.serverMuted?'micOff':'mic',13)),peer.cameraOn&&h('span',{class:'voice-presence-state',title:'Camera on','aria-label':'Camera on'},icon('camera',13)),peer.sharing&&h('span',{class:'voice-presence-state',title:'Sharing a screen','aria-label':'Sharing a screen'},icon('screen',13)));
}
function renderVoicePresenceViews(){
  for(const node of document.querySelectorAll('[data-presence-channel]')){
    const id=node.dataset.presenceChannel,people=peopleInVoice(id),compact=node.dataset.presenceView==='sidebar';
    node.replaceChildren(...people.map(peer=>voicePresencePerson(peer,compact)));node.hidden=compact&&!people.length;
    if(!compact&&!people.length){const local=voiceSnapshot.channelId===id&&voiceSnapshot.status==='connected',known=local||state.mode==='demo'||state.voicePresenceLoaded;
      node.append(h('p',{class:'voice-presence-empty',role:'status'},known?'No one is in this voice channel yet.':state.voicePresenceError||'Checking who is in voice…'));
    }
  }
  for(const node of document.querySelectorAll('[data-voice-count]')){
    const id=node.dataset.voiceCount,people=peopleInVoice(id),known=state.mode==='demo'||state.voicePresenceLoaded||voiceSnapshot.channelId===id&&voiceSnapshot.status==='connected';
    node.textContent=known?String(people.length):'…';node.setAttribute('aria-label',known?people.length+' people in voice':'Checking voice participants');
  }
}
function voiceJoinButton(channel){
  const active=voiceSnapshot.channelId===channel.id&&['joining','connected'].includes(voiceSnapshot.status);
  const privateCall=isPrivateChannel(channel);
  const node=button(active?(voiceSnapshot.status==='joining'?'Joining…':'In voice'):(privateCall?'Call':'Join voice'),event=>{
    if(voiceSnapshot.channelId===channel.id&&['joining','connected'].includes(voiceSnapshot.status)){voiceUi.expanded=!voiceUi.expanded;renderVoice();return;}
    joinVoice(channel,event.currentTarget);
  },`small voice-join ${active?'active':''}`,'headphones');
  node.disabled=Boolean(channel.kind==='dm'&&isBlocked(state.dms.find(dm=>dm.id===channel.id)?.other?.id));
  if(node.disabled)node.title='Unblock this person before calling.';
  node.dataset.voiceChannel=channel.id;node.setAttribute('aria-label',active?'Show voice room':privateCall?'Start call':'Join voice');
  return node;
}
function showVoiceSetup(){
  const dialog=openModal('Ready to squad up?','Voice chat, camera, and screen sharing are available after connecting the included GambCord backend.');
  dialog.body.append(h('div',{class:'voice-feature-preview'},icon('headphones',26),h('div',{},h('strong',{},'Dedicated voice rooms and private calls'),h('p',{},'Up to 6 people in a server voice channel or group call, or 2 in a direct message.'))),h('div',{class:'voice-feature-preview'},icon('screen',26),h('div',{},h('strong',{},'Share your game, app, or screen'),h('p',{},'You choose what to share in your browser. Screen sharing depends on browser support.'))),h('div',{class:'notice neutral'},'This local demo does not connect a microphone, start a call, or share a screen. After setup, join muted and turn on your mic when you’re ready.'));
  dialog.footer.append(button('Setup checklist',showSetupGuide,'secondary'),button('Got it',closeModal));
}
async function joinVoice(channel){
  if(voiceSnapshot.channelId===channel.id&&['joining','connected'].includes(voiceSnapshot.status)){voiceUi.expanded=true;renderVoice();return;}
  if(state.mode!=='live'){showVoiceSetup();return;}
  if(channel.kind==='text')return;
  if(channel.kind==='dm'&&isBlocked(state.dms.find(dm=>dm.id===channel.id)?.other?.id)){toast('Unblock this person before calling.',true);return;}
  const capabilities=getVoiceCapabilities();
  if(!capabilities.voice){toast(capabilities.reason||'Voice chat is not supported by this browser. Open GambCord over HTTPS in a current browser.',true);return;}
  if(channel.serverId&&isTimedOut(state.user.id,channel.serverId)){toast('Your server timeout also blocks voice chat.',true);return;}
  const session=state.session;
  voiceUi.expanded=true;
  try{await getVoiceSession().join({channelId:channel.id,channelName:isPrivateChannel(channel)?channel.name:`${channel.name}`,user:{...state.user,uid:state.user.id},muted:true});if(session!==state.session)voiceSession?.leave();}
  catch{/* VoiceSession reports a useful error through onError. */}
}
function ensureVoiceUi(){
  if(voiceUi.root?.isConnected)return;
  voiceUi.mediaBin=h('div',{class:'voice-media-bin','aria-hidden':'true'});
  voiceUi.dock=h('section',{class:'voice-dock','aria-label':'Voice call controls'});
  voiceUi.stage=h('section',{class:'voice-stage','aria-label':'Voice room and screen shares'});
  voiceUi.root=h('div',{id:'voice-root',class:'voice-root'},voiceUi.mediaBin,voiceUi.stage,voiceUi.dock);
  document.body.append(voiceUi.root);
}
function voiceControl(name,label,handler,{active=false,disabled=false,danger=false}={}){
  const node=iconButton(name,label,handler,`voice-control ${active?'active':''} ${danger?'danger':''}`);
  node.disabled=disabled;node.setAttribute('aria-pressed',String(active));return node;
}
function describePeer(peer){
  if(peer.permissions?.serverMuted)return 'Server muted';
  if(peer.isSelf)return voiceSnapshot.muted?'Mic off':'Mic on';
  if(!peer.connectionState||['new','connecting','checking'].includes(peer.connectionState))return 'Connecting…';
  if(['failed','disconnected','closed'].includes(peer.connectionState))return 'Connection interrupted';
  if(peer.deafened)return 'Deafened';
  return peer.muted?'Mic off':'Mic on';
}
function profileForPeer(peer){const id=peer.profile?.id||peer.profile?.uid||peer.id,profile=peer.isSelf&&id===state.user?.id?{...peer.profile,...state.user}:{...peer.profile,...(state.profileCache.get(id)||{})};return {...profile,id,displayName:profile.displayName||'Player',handle:profile.handle||'player'};}
function tryVoicePlay(element){
  if(voiceSnapshot.deafened||element.dataset.self==='true')return;
  try{const result=element.play();if(result?.catch)result.catch(()=>{if(!element.isConnected)return;voiceUi.audioBlocked=true;renderVoiceDock();});}catch{voiceUi.audioBlocked=true;}
}
function syncVoiceMedia(){
  const keep=new Set();
  for(const peer of voiceSnapshot.participants||[]){
    const profile=profileForPeer(peer);
    if(!peer.isSelf&&peer.stream){
      const key=`mic:${peer.id}`;keep.add(key);let element=voiceUi.media.get(key);
      if(!element){element=h('audio',{autoplay:true,playsinline:true});voiceUi.media.set(key,element);voiceUi.mediaBin.append(element);}
      element.muted=Boolean(voiceSnapshot.deafened);
      if(element.srcObject!==peer.stream){element.srcObject=peer.stream;tryVoicePlay(element);}
    }
    if(peer.cameraStream&&peer.cameraOn){
      const key=`camera:${peer.id}`;keep.add(key);let element=voiceUi.media.get(key),card=voiceUi.videoCards.get(key);
      if(!element){element=h('video',{autoplay:true,playsinline:true,muted:true,'aria-label':`${profile.displayName}’s camera`,'data-self':String(Boolean(peer.isSelf))});card=h('div',{class:'voice-screen-card voice-camera-card'},h('div',{class:'voice-screen-title'},icon('camera',13),h('strong',{},`${profile.displayName}${peer.isSelf?' (you)':''}`),h('span',{},'CAMERA')),element);voiceUi.media.set(key,element);voiceUi.videoCards.set(key,card);}
      element.muted=true;if(element.srcObject!==peer.cameraStream){element.srcObject=peer.cameraStream;try{element.play()?.catch?.(()=>{});}catch{}}
    }
    if(peer.screenStream&&peer.sharing){
      const key=`screen:${peer.id}`;keep.add(key);let element=voiceUi.media.get(key),card=voiceUi.videoCards.get(key);
      if(!element){
        element=h('video',{autoplay:true,playsinline:true,controls:true,'aria-label':`${profile.displayName}’s shared screen`,'data-self':String(Boolean(peer.isSelf))});
        const expand=iconButton('expand','Fullscreen shared screen',()=>{if(element.requestFullscreen)element.requestFullscreen().catch(()=>toast('Fullscreen is not available in this browser.'));else toast('Use the video controls to expand the screen.');});
        card=h('div',{class:'voice-screen-card'},h('div',{class:'voice-screen-title'},icon('screen',13),h('strong',{},`${profile.displayName}${peer.isSelf?' (you)':''}`),h('span',{},'SCREEN SHARE'),expand),element);
        voiceUi.media.set(key,element);voiceUi.videoCards.set(key,card);
      }
      element.muted=Boolean(peer.isSelf||voiceSnapshot.deafened);
      if(element.srcObject!==peer.screenStream){element.srcObject=peer.screenStream;if(peer.isSelf){try{element.play()?.catch?.(()=>{});}catch{/* The local preview does not need audio. */}}else tryVoicePlay(element);}
    }
  }
  for(const [key,element]of voiceUi.media){if(keep.has(key))continue;try{element.pause();}catch{/* Nothing to pause in unsupported media environments. */}element.srcObject=null;element.remove();voiceUi.media.delete(key);voiceUi.videoCards.get(key)?.remove();voiceUi.videoCards.delete(key);}
}
function renderVoiceDock(){
  if(!voiceUi.dock)return;
  const connected=voiceSnapshot.status==='connected',joining=voiceSnapshot.status==='joining',failed=voiceSnapshot.status==='error';
  const permission=voiceSnapshot.permissions||{},capabilities=voiceSnapshot.capabilities||getVoiceCapabilities();
  const title=failed?'Voice disconnected':joining?'Connecting to voice…':voiceSnapshot.deafened?'Voice · deafened':voiceSnapshot.muted?'Voice connected · mic off':'Voice connected';
  const titleButton=h('button',{class:'voice-room-toggle',type:'button','aria-expanded':String(voiceUi.expanded),onclick:()=>{voiceUi.expanded=!voiceUi.expanded;renderVoice();}},h('span',{class:`voice-link-indicator ${connected?'connected':''}`},icon('headphones',20)),h('span',{},h('strong',{},title),h('small',{},voiceSnapshot.channelName||'Voice room',connected?` · ${(voiceSnapshot.participants||[]).length}/${voiceSnapshot.maxPeers||6}`:'')),icon(voiceUi.expanded?'down':'chevron',16));
  const controls=h('div',{class:'voice-controls'},
    voiceControl(voiceSnapshot.muted?'micOff':'mic',voiceSnapshot.muted?'Turn on microphone':'Mute microphone',()=>{getVoiceSession().setMuted(!voiceSnapshot.muted).catch(()=>{});},{active:!voiceSnapshot.muted,disabled:!connected||(!permission.speak&&voiceSnapshot.muted)}),
    voiceControl(voiceSnapshot.cameraOn?'camera':'cameraOff',voiceSnapshot.cameraOn?'Turn off camera':'Turn on camera',()=>{if(voiceSnapshot.cameraOn)getVoiceSession().stopCamera().catch(()=>{});else{voiceUi.expanded=true;getVoiceSession().startCamera().catch(()=>{});}},{active:voiceSnapshot.cameraOn,disabled:!connected||(!voiceSnapshot.cameraOn&&(!permission.camera||!capabilities.camera))}),
    voiceControl('headphones',voiceSnapshot.deafened?'Undeafen':'Deafen',()=>getVoiceSession().setDeafened(!voiceSnapshot.deafened),{active:voiceSnapshot.deafened,disabled:!connected}),
    voiceControl('screen',voiceSnapshot.sharing?'Stop screen sharing':'Share screen',()=>{if(voiceSnapshot.sharing)getVoiceSession().stopScreenShare().catch(()=>{});else{voiceUi.expanded=true;getVoiceSession().startScreenShare().catch(()=>{});}},{active:voiceSnapshot.sharing,disabled:!connected||(!voiceSnapshot.sharing&&(!permission.share||!capabilities.screenShare))}),
    voiceControl('phoneOff',failed?'Dismiss voice error':'Leave voice',()=>{getVoiceSession().leave();voiceUi.expanded=false;renderVoice();},{danger:true})
  );
  voiceUi.dock.replaceChildren(h('div',{class:'voice-dock-main'},titleButton,controls));
  if(voiceUi.audioBlocked&&!voiceSnapshot.deafened){voiceUi.dock.append(button('Enable call audio',()=>{voiceUi.audioBlocked=false;for(const [key,element]of voiceUi.media)if(!key.endsWith(`:${voiceSnapshot.selfId}`))tryVoicePlay(element);renderVoiceDock();},'small voice-enable-audio','headphones'));}
  const note=failed?voiceSnapshot.error:voiceSnapshot.notice||(permission.serverMuted&&connected?'A moderator muted you in this server. Your microphone and shared audio are off.':!permission.speak&&connected?'Your channel role allows listening only.':!capabilities.screenShare&&connected?'Screen sharing is not supported in this browser.':null);
  if(note)voiceUi.dock.append(h('p',{class:`voice-dock-note ${failed?'error':''}`,role:'status'},note));
}
function renderVoice(){
  renderVoicePresenceViews();
  const active=voiceSnapshot.status!=='idle';
  for(const buttonEl of document.querySelectorAll('[data-voice-channel]')){const here=buttonEl.dataset.voiceChannel===voiceSnapshot.channelId&&['joining','connected'].includes(voiceSnapshot.status);buttonEl.classList.toggle('active',here);const privateCall=isPrivateChannel(state.channels.find(channel=>channel.id===buttonEl.dataset.voiceChannel));buttonEl.setAttribute('aria-label',here?'Show voice room':privateCall?'Start call':'Join voice');buttonEl.replaceChildren(icon('headphones',16),document.createTextNode(here?(voiceSnapshot.status==='joining'?'Joining…':'In voice'):(privateCall?'Call':'Join voice')));}
  $('#workspace')?.classList.toggle('has-voice',active);
  if(!active&&!voiceUi.root)return;
  ensureVoiceUi();voiceUi.root.hidden=!active;
  if(!active){syncVoiceMedia();voiceUi.stage.replaceChildren();voiceUi.dock.replaceChildren();voiceUi.audioBlocked=false;return;}
  syncVoiceMedia();renderVoiceDock();
  voiceUi.stage.hidden=!voiceUi.expanded;
  if(!voiceUi.stage.firstElementChild)voiceUi.stage.append(h('header',{class:'voice-stage-header'}),h('div',{class:'voice-roster'}),h('div',{class:'voice-screens'}),h('p',{class:'voice-room-hint'}));
  const title=$('.voice-stage-header',voiceUi.stage),roster=$('.voice-roster',voiceUi.stage),screens=$('.voice-screens',voiceUi.stage),help=$('.voice-room-hint',voiceUi.stage);
  title.replaceChildren(h('div',{},h('span',{class:'eyebrow'},'PARTY VOICE'),h('h2',{},voiceSnapshot.channelName||'Joining room…')),iconButton('down','Minimise voice room',()=>{voiceUi.expanded=false;renderVoice();}));
  const people=[];
  for(const peer of voiceSnapshot.participants||[]){const profile=profileForPeer(peer);people.push(h('div',{class:`voice-peer ${peer.isSelf?'self':''} ${peer.connectionState==='connected'?'linked':''}`},profileAvatar(profile),h('div',{class:'voice-peer-info'},h('strong',{},profile.displayName,peer.isSelf?' (you)':''),h('span',{},describePeer(peer))),peer.sharing&&h('span',{class:'voice-sharing-badge',title:'Sharing a screen'},icon('screen',13)),icon(peer.muted?'micOff':'mic',14)));}
  roster.replaceChildren(...people);
  if(!people.length)roster.append(h('p',{class:'caption'},voiceSnapshot.status==='error'?'The call has ended. Rejoin from the conversation when you’re ready.':'Connecting to the room. Your microphone is off.'));
  // Keep live video nodes attached between state updates to preserve playback.
  for(const card of voiceUi.videoCards.values())if(card.parentElement!==screens)screens.append(card);
  screens.hidden=!voiceUi.videoCards.size;
  help.textContent=voiceSnapshot.status==='connected'?'Only people who join this conversation’s voice room appear here. Your mic starts off.':'Voice uses a separate connection from text chat.';
}

/* Queue membership persists while browsing; only matching, Skip, and Leave change it. */
let minecraftQueue=null;
const emptyMinecraftState=()=>({status:'idle',connectionId:null,match:null,messages:[],error:null,retryAfter:0,waitingCount:0});
let minecraftSnapshot=emptyMinecraftState(),minecraftVoiceMatchId=null,minecraftDraft='';
let minecraftEdition=loadPreference('gambcord-minecraft-edition','either');
if(!['either','java','bedrock'].includes(minecraftEdition))minecraftEdition='either';
const editionLabel=value=>value==='java'?'Java Edition':value==='bedrock'?'Bedrock Edition':'Either edition';
function queueVisible(){return state.homeView==='queue'&&!state.serverId&&!state.channelId;}
function queueActive(){return ['connecting','waiting','matched'].includes(minecraftSnapshot.status);}
function queueNavigationButton(){return h('button',{class:`channel-button minecraft-nav ${queueVisible()?'active':''}`,onclick:selectMinecraftQueue,'aria-label':'Minecraft queue'},icon('gamepad',18),h('span',{class:'channel-label'},'Minecraft queue'),queueActive()&&h('span',{class:'queue-nav-status'},minecraftSnapshot.status==='matched'?'In party':'Searching'));}
function selectMinecraftQueue(){
  dismissGifPicker();
  closeProfile(false);closeContextMenu();stopPolling();++state.navigation;state.metadataLoading=false;state.serverId=null;state.channelId=null;state.homeView='queue';state.search='';renderRail();renderSidebar();renderMain();toggleSidebar(false);
}
function leaveQueueVoice(channelId=minecraftSnapshot.match?.channelId){
  if(channelId&&voiceSnapshot.channelId===channelId){voiceSession?.leave();voiceUi.expanded=false;renderVoice();}
}
function applyMinecraftSnapshot(snapshot){
  const previous=minecraftSnapshot,previousId=previous.match?.matchId,nextId=snapshot.match?.matchId;
  if(previousId!==nextId){leaveQueueVoice(previous.match?.channelId);minecraftDraft='';minecraftVoiceMatchId=null;}
  minecraftSnapshot=snapshot;
  if(snapshot.match){
    state.profileCache.set(snapshot.match.peer.id,snapshot.match.peer);
    if(isBlocked(snapshot.match.peer.id)){stopMinecraftQueue();toast('That match ended because the account is blocked.');return;}
    if(minecraftVoiceMatchId!==nextId){minecraftVoiceMatchId=nextId;if(!['joining','connected'].includes(voiceSnapshot.status)||voiceSnapshot.channelId?.startsWith('queue_'))joinVoice({id:snapshot.match.channelId,kind:'queue',name:`Minecraft · ${snapshot.match.peer.displayName}`});else toast('Your Minecraft teammate is ready. Open Minecraft queue to join their voice room.');}
  }
  if(previous.status!==snapshot.status||previousId!==nextId){renderRail();renderSidebar();}
  if(queueVisible())renderMinecraftQueue();
}
function getMinecraftQueue(){
  if(!minecraftQueue){const session=state.session;const client=new MinecraftQueue({api,onChange:snapshot=>{if(minecraftQueue===client&&session===state.session&&state.mode==='live')applyMinecraftSnapshot(snapshot);},onError:error=>{if(minecraftQueue===client&&session===state.session&&!queueVisible())toast(error.message,true);}});minecraftQueue=client;}
  return minecraftQueue;
}
function stopMinecraftQueue(){
  const client=minecraftQueue; minecraftQueue=null;leaveQueueVoice();minecraftSnapshot=emptyMinecraftState();minecraftVoiceMatchId=null;minecraftDraft='';client?.leave();
}
async function findMinecraftPlayer(){
  if(state.mode!=='live'){
    minecraftSnapshot={...emptyMinecraftState(),status:'demo',error:'This is a local preview. Connect your backend and sign in to meet real players from your GambCord community. No one is being matched in the demo.'};renderMinecraftQueue();return;
  }
  if(typeof WebSocket!=='function'){toast('This browser does not support the queue connection.',true);return;}
  if(voiceSnapshot.status!=='idle'&&!voiceSnapshot.channelId?.startsWith('queue_'))voiceSession?.leave();
  try{await getMinecraftQueue().find({edition:minecraftEdition});}catch(error){toast(error.message,true);}
}
function leaveMinecraftQueue(){stopMinecraftQueue();renderRail();renderSidebar();if(queueVisible())renderMinecraftQueue();}
function skipMinecraftPlayer(){
  if(!minecraftQueue||!minecraftSnapshot.match)return;
  try{minecraftQueue.skip();leaveQueueVoice();minecraftDraft='';if(queueVisible())renderMinecraftQueue();}catch(error){toast(error.message,true);}
}
function queueFriendButton(peer){
  const relationship=relationshipTo(peer.id),label=relationship==='friends'?'Already friends':relationship==='outgoing'?'Request sent':relationship==='incoming'?'Accept friend request':'Add friend';
  const node=button(label,async event=>{
    const control=event.currentTarget;control.disabled=true;
    try{if(relationship==='incoming')await friendAction(peer,'accept');else{const result=await requestFriend(peer.handle,peer.id);toast(result.relationship==='incoming'?'They already sent you a request. Accept it to become friends.':result.relationship==='friends'?'You are already friends.':'Friend request sent.');}renderSidebar();if(queueVisible())renderMinecraftQueue();}
    catch(error){toast(error.message,true);if(control.isConnected)control.disabled=false;}
  },'small secondary','userPlus');node.disabled=['friends','outgoing','blocked'].includes(relationship);return node;
}
function queueLandscape(){return h('div',{class:'queue-landscape','aria-hidden':'true'},h('div',{class:'queue-grid-sky'}),h('div',{class:'queue-voxel-cloud cloud-one'}),h('div',{class:'queue-voxel-cloud cloud-two'}),h('div',{class:'queue-terrain terrain-back'}),h('div',{class:'queue-terrain terrain-front'}),h('div',{class:'queue-portal'},h('span'),h('i'),h('b')),h('div',{class:'queue-block block-one'}),h('div',{class:'queue-block block-two'}),h('div',{class:'queue-stars'}));}
function renderMinecraftQueue(){
  const main=$('#main-region');if(!main||!queueVisible())return;
  const oldInput=$('#queue-message-input'),hadFocus=oldInput===document.activeElement,selection=hadFocus?[oldInput.selectionStart,oldInput.selectionEnd]:null;
  const oldLog=$('.queue-transcript'),nearBottom=!oldLog||oldLog.scrollHeight-oldLog.scrollTop-oldLog.clientHeight<80,oldScroll=oldLog?.scrollTop||0;
  const snapshot=minecraftSnapshot,matched=snapshot.status==='matched'&&snapshot.match,waiting=['connecting','waiting'].includes(snapshot.status),active=queueActive();
  const header=h('header',{class:'channel-header'},iconButton('menu','Open navigation',()=>toggleSidebar(true),'mobile-menu'),icon('gamepad',22),h('h2',{},'Minecraft queue'),h('span',{class:'header-separator'}),h('span',{class:'channel-description'},'One new teammate. Endless possibilities.'),h('div',{class:'header-actions'},(active||snapshot.connectionId)&&button('Leave queue',leaveMinecraftQueue,'small secondary','phoneOff')));
  const content=h('section',{class:`minecraft-main ${matched?'has-match':''}`,'aria-label':'Minecraft matchmaking'});
  const hero=h('div',{class:'queue-hero'},queueLandscape(),h('div',{class:'queue-hero-copy'},h('span',{class:'queue-eyebrow'},h('span',{class:'queue-pixel'}),'MINECRAFT · FIND YOUR DUO'),h('h1',{},'A new world.',h('br'),'A new teammate.'),h('p',{},'Meet another player, get in voice, and plan your next build. Your next adventure starts with a hello.')));
  if(!matched)content.append(hero);
  if(matched){
    const match=snapshot.match,peer=match.peer;
    const peerCard=h('section',{class:'queue-partner-card'},h('div',{class:'queue-partner-top'},h('span',{class:'queue-match-badge'},h('span',{class:'status-dot'}),'PLAYER FOUND'),h('span',{class:'queue-edition-tag'},editionLabel(match.edition))),h('div',{class:'queue-partner'},profileAvatar(peer,'large'),h('div',{},h('h2',{},peer.displayName),h('p',{},`@${peer.handle||'player'}`),h('small',{},peer.bio||'Say hello and decide what to play together.'))),h('div',{class:'queue-partner-actions'},queueFriendButton(peer),button('View profile',event=>showProfile(peer,true,event.currentTarget),'small ghost','star'),voiceJoinButton({id:match.channelId,name:`Minecraft · ${peer.displayName}`,kind:'queue'})),h('div',{class:'queue-match-tools'},button('Skip & find next',skipMinecraftPlayer,'small','arrow'),button('Block player',()=>showBlockConfirmation(peer),'small ghost','ban')),h('p',{class:'queue-private-note'},icon('lock',13),'This text room and call are private to the two matched players.'));
    const transcript=h('div',{class:'queue-transcript',role:'log','aria-label':'Private queue messages','aria-live':'polite'});
    if(!snapshot.messages.length)transcript.append(h('div',{class:'queue-chat-empty'},icon('chat',29),h('strong',{},'Start with a hello.'),h('p',{},'Trade Minecraft names, pick a world, and make a plan.')));
    for(const message of snapshot.messages){const body=h('p',{class:'queue-message-body'},message.body);transcript.append(h('article',{class:`queue-message ${message.author.id===state.user?.id?'self':''}`},avatar(message.author,'small'),h('div',{},h('div',{class:'queue-message-heading'},h('strong',{},message.author.displayName),h('time',{datetime:new Date(message.createdAt).toISOString()},new Date(message.createdAt).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'}))),body)));}
    const input=h('textarea',{id:'queue-message-input',rows:1,maxlength:500,placeholder:`Message ${peer.displayName}…`,'aria-label':'Message your Minecraft partner',value:minecraftDraft,oninput:event=>{minecraftDraft=event.target.value;const counter=$('.queue-compose-count');if(counter)counter.textContent=`${minecraftDraft.length}/500`;},onkeydown:event=>{if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();form.requestSubmit();}}});
    const submit=h('button',{type:'submit',class:'queue-send','aria-label':'Send queue message'},icon('send',18));
    const form=h('form',{class:'queue-compose'},input,submit);form.addEventListener('submit',event=>{event.preventDefault();if(minecraftSnapshot.match?.matchId!==match.matchId)return;try{minecraftQueue.sendText(input.value);minecraftDraft='';input.value='';$('.queue-compose-count').textContent='0/500';input.focus();}catch(error){toast(error.message,true);}});
    const chat=h('section',{class:'queue-chat'},h('div',{class:'queue-chat-header'},icon('chat',17),h('strong',{},'Your party chat'),h('span',{},'SESSION ONLY')),transcript,form,h('div',{class:'queue-compose-hint'},h('span',{},'Text clears when either player leaves or skips.'),h('span',{class:'queue-compose-count'},`${minecraftDraft.length}/500`)));
    content.append(h('div',{class:'queue-match-layout'},peerCard,chat),h('p',{class:'queue-call-note'},icon('micOff',14),'Your microphone starts off. Use the call dock to turn on your mic, camera, or screen sharing.'));
  }else{
    const edition=h('select',{id:'minecraft-edition','aria-label':'Minecraft edition preference',disabled:waiting,onchange:event=>{minecraftEdition=event.target.value;savePreference('gambcord-minecraft-edition',minecraftEdition);}},h('option',{value:'either'},'Either edition'),h('option',{value:'java'},'Java Edition'),h('option',{value:'bedrock'},'Bedrock Edition'));edition.value=minecraftEdition;
    const statusTitle=waiting?(snapshot.status==='connecting'?'Opening the portal…':'Looking for your next teammate…'):snapshot.status==='ended'?'Ready for another adventure?':snapshot.status==='error'?'The connection has ended.':'Find someone to play with.';
    const statusText=waiting?'Waiting for another compatible player in this GambCord queue. A match starts only when someone else joins.':'Choose your edition and join the global queue for this GambCord community.';
    const card=h('section',{class:`queue-search-card ${waiting?'searching':''}`,'aria-live':'polite'},h('div',{class:'queue-search-mark'},waiting?h('span',{class:'queue-search-rings'},icon('search',26)):icon('users',28)),h('div',{class:'queue-search-copy'},h('h2',{},statusTitle),h('p',{},statusText)),h('div',{class:'queue-search-controls'},h('div',{class:'queue-edition-field'},h('label',{for:'minecraft-edition'},'Minecraft edition'),edition),waiting?button('Cancel search',leaveMinecraftQueue,'secondary','close'):button(snapshot.status==='ended'?'Find next player':'Find a player',findMinecraftPlayer,'queue-find','arrow')));
    content.append(card);
    if(waiting)content.append(h('p',{class:'queue-wait-note'},'Stay here or browse your servers. You can return from Minecraft queue in the navigation. Search stops after 10 minutes without a match.'));
    else content.append(h('div',{class:'queue-feature-grid'},h('div',{},icon('headphones',22),h('h3',{},'Meet in voice'),h('p',{},'Join muted. Switch on your microphone when you’re ready to talk.')),h('div',{},icon('gamepad',22),h('h3',{},'Make a game plan'),h('p',{},'Use private text to exchange Minecraft names and choose a world.')),h('div',{},icon('userPlus',22),h('h3',{},'Build your squad'),h('p',{},'Add a friend, skip to someone new, or leave whenever you like.'))));
  }
  if(snapshot.error)content.append(h('div',{class:`notice ${snapshot.status==='error'?'':'neutral'} queue-status-notice`,role:'status'},snapshot.error,snapshot.retryAfter?` Try again in about ${snapshot.retryAfter} seconds.`:''));
  content.append(h('div',{class:'queue-footnote'},h('span',{},icon('shield',13),'Queue controls and text are rate limited.'),h('p',{},state.mode==='demo'?'Local preview only. Sample members elsewhere in the demo are not online or in this queue.':'You match with other signed-in players using this GambCord site. GambCord does not open Minecraft or join a game server for you.')));
  main.replaceChildren(header);if(state.mode==='demo')main.append(demoBanner());main.append(content);
  if(matched){const log=$('.queue-transcript');if(log)log.scrollTop=nearBottom?log.scrollHeight:oldScroll;if(hadFocus){const next=$('#queue-message-input');next?.focus({preventScroll:true});next?.setSelectionRange(...selection);}}
  renderVoice();
}

function friendlyAuthError(error) {
  const messages={
    'auth/invalid-credential':'That email or password does not match. Please try again.',
    'auth/invalid-email':'Please enter a valid email address.',
    'auth/email-already-in-use':'An account already uses that email. Sign in or reset your password.',
    'auth/weak-password':'Please choose a stronger password, with at least 8 characters.',
    'auth/too-many-requests':'Too many attempts. Please wait before trying again.',
    'auth/network-request-failed':'Could not connect to Firebase. Check your internet connection.',
    'auth/operation-not-allowed':'Email/password sign-in is not enabled in Firebase yet.',
    'auth/unauthorized-domain':'Add this website domain to Firebase Authentication’s authorised domains.',
    'auth/invalid-api-key':'The Firebase API key in config.js is not valid.',
    'auth/invalid-continue-uri':'Check the email action URL in your Firebase Authentication settings.',
  };
  return messages[error.code] || error.message || 'Something went wrong. Please try again.';
}

async function initFirebase() {
  if(state.auth)return;
  const [appSdk,authSdk] = await Promise.all([
    import(`https://www.gstatic.com/firebasejs/${SDK_VERSION}/firebase-app.js`),
    import(`https://www.gstatic.com/firebasejs/${SDK_VERSION}/firebase-auth.js`),
  ]);
  const firebaseApp = appSdk.initializeApp(config.firebase);
  state.authSdk=authSdk;
  state.auth=authSdk.getAuth(firebaseApp);
  // Session persistence avoids leaving a signed-in account on a shared computer.
  await authSdk.setPersistence(state.auth,authSdk.browserSessionPersistence);
  const recovering=authSdk.isSignInWithEmailLink?.(state.auth,location.href);
  if(recovering)showEmailLinkRecovery();
  authSdk.onAuthStateChanged(state.auth,async user=>{
    const previousUser=state.firebaseUser;
    state.firebaseUser=user;
    if(!user){
      // An initial signed-out callback must not interrupt an unrelated local demo.
      if(state.mode==='demo'&&!previousUser)return;
      clearLocalSession();
      if(!state.authBusy){if(recovering&&authSdk.isSignInWithEmailLink?.(state.auth,location.href))showEmailLinkRecovery();else renderLanding();}
      return;
    }
    if(previousUser&&previousUser.uid!==user.uid)clearLocalSession();
    if(state.mode==='demo')return;
    if(state.authBusy||recovering&&authSdk.isSignInWithEmailLink?.(state.auth,location.href))return;
    if(!user.emailVerified){renderVerification();return;}
    await bootLive();
  });
}

function brand(){return h('div',{class:'brand'},h('img',{src:'./assets/gambcord.svg',alt:''}),h('div',{},'Gamb',h('span',{},'Cord')));}

function landingLayout(card){
  const copy=h('div',{class:'landing-copy'},
    h('div',{class:'eyebrow'},h('span',{class:'status-dot'}),'YOUR SQUAD. YOUR SERVER. YOUR GAME.'),
    h('h1',{},'Squad up.',h('br'),h('span',{},'Stay connected.')),
    h('p',{},'The lobby before the match. The highlights after it. Bring your squad together with chat, voice, camera, and screen sharing in a space you make your own.'),
    h('div',{class:'landing-features'},h('span',{class:'pill'},icon('chat',13),'Community channels'),h('span',{class:'pill'},icon('users',13),'Voice & screen sharing'),h('span',{class:'pill'},icon('shield',13),'Your community, your rules')),
    h('div',{class:'mini-chat'},avatar({displayName:'Milo',color:'#59bbaa',effect:'orbit'}),h('div',{},h('div',{class:'mini-title'},'Milo',h('span',{style:{color:'var(--muted)',fontWeight:'400',marginLeft:'9px'}},'Today')),h('p',{},'party’s here. ready for one more round? 🎮')),h('span',{class:'orbit-spark'},'✦'))
  );
  app.replaceChildren(h('main',{class:'landing'},
    h('nav',{class:'landing-nav'},brand(),h('span',{class:'caption'},'Built for the next GG.')),
    h('section',{class:'landing-content'},copy,card),
    h('footer',{class:'landing-bottom'},h('span',{},'Good games start with good company.'),h('span',{},`GambCord v${APP_VERSION} · Independent community software`))
  ));
}

function renderLanding() {
  stopVoicePresencePolling(true);closeEmojiPicker(false);
  stopPolling();
  state.mode='setup';
  const card=h('section',{class:'auth-card','aria-label':configured?'Account sign-in':'Set up GambCord'});
  if(!configured){
    card.append(h('h2',{},'Your next lobby starts here.'),h('p',{},'GambCord is ready to make your own. Connect your free backend to invite friends, or take a look around first.'),
      h('div',{class:'setup-step'},h('span',{class:'step-number'},'1'),'Set up Firebase email sign-in'),
      h('div',{class:'setup-step'},h('span',{class:'step-number'},'2'),'Deploy the included quota-protected backend'),
      h('div',{class:'setup-step'},h('span',{class:'step-number'},'3'),'Add your settings and upload to GitHub Pages'),
      button('Explore the demo',startDemo,'full','arrow'),h('div',{class:'divider'},'WHEN YOU’RE READY'),
      button('View the setup checklist',showSetupGuide,'full secondary','settings'),
      h('div',{class:'auth-footer'},'The demo runs only in this tab. No account, email, or cloud usage.'));
    landingLayout(card);return;
  }
  const isSignup=state.authMode==='signup';
  card.append(h('h2',{},isSignup?'Find your people.':'Welcome back.'),h('p',{},isSignup?'Your next great conversation starts here.':'Grab a seat. Your conversations are waiting.'));
  const tabs=h('div',{class:'auth-tabs',role:'tablist','aria-label':'Account action'});
  for(const [mode,label]of[['login','Sign in'],['signup','Create account']])tabs.append(h('button',{type:'button',class:state.authMode===mode?'active':'',role:'tab','aria-selected':String(state.authMode===mode),onclick:()=>{state.authMode=mode;renderLanding();}},label));
  card.append(tabs);
  const form=h('form',{novalidate:false});
  const handle=isSignup?inputField('signup-handle','Username','your_username',{maxLength:24,minLength:3,pattern:'[a-z0-9_]{3,24}',autocomplete:'username',autocapitalize:'none',spellcheck:'false',required:true}):null;
  if(handle){handle.input.addEventListener('input',()=>{handle.input.value=handle.input.value.toLowerCase();});handle.wrap.append(h('small',{class:'form-hint'},'Choose your own unique username: 3–24 lowercase letters, numbers, or underscores.'));
  }
  const name=isSignup?inputField('displayName','Display name (optional)','What should we call you?',{maxLength:40,autocomplete:'nickname'}):null;
  const email=inputField('email','Email address','you@example.com',{type:'email',autocomplete:'email',maxLength:254,required:true});
  const password=inputField('password','Password',isSignup?'At least 8 characters':'Your password',{type:'password',autocomplete:isSignup?'new-password':'current-password',minLength:isSignup?8:1,maxLength:128,required:true});
  if(handle)form.append(handle.wrap);if(name)form.append(name.wrap);form.append(email.wrap,password.wrap);
  const error=h('div',{class:'auth-error hidden',role:'alert'});
  const submit=h('button',{type:'submit',class:'button full'},isSignup?'Create your account':'Sign in',icon('arrow',16));
  form.append(error,submit);
  if(!isSignup)form.append(h('div',{class:'recovery-links'},h('button',{class:'text-button',type:'button',onclick:()=>showResetPassword(email.input.value)},'Forgot password?'),h('button',{class:'text-button',type:'button',onclick:()=>showAccountRecovery('username',email.input.value)},'Forgot username?')));
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(state.authBusy||!form.reportValidity())return;
    state.authBusy=true;error.classList.add('hidden');setBusy(submit,true,'');
    try{
      await initFirebase();
      let credential;
      if(isSignup){
        const profile={handle:handle.input.value.trim().toLowerCase(),displayName:name.input.value.trim()||handle.input.value.trim().toLowerCase()};
        credential=await state.authSdk.createUserWithEmailAndPassword(state.auth,email.input.value.trim(),password.input.value);
        state.firebaseUser=credential.user;
        saveRegistrationDraft(credential.user,profile);
        try{await state.authSdk.updateProfile(credential.user,{displayName:profile.displayName});}catch{/* The selected name is also submitted to GambCord after verification. */}
        try{await state.authSdk.sendEmailVerification(credential.user);state.verificationSentAt=Date.now();}catch(mailError){toast(friendlyAuthError(mailError),true);}
        state.authBusy=false;renderVerification();
      }else{
        credential=await state.authSdk.signInWithEmailAndPassword(state.auth,email.input.value.trim(),password.input.value);
        state.firebaseUser=credential.user;state.authBusy=false;
        if(credential.user.emailVerified)await bootLive();else renderVerification();
      }
    }catch(err){state.authBusy=false;error.textContent=friendlyAuthError(err);error.classList.remove('hidden');setBusy(submit,false,isSignup?'Create your account':'Sign in');}
  });
  card.append(form,h('div',{class:'auth-footer'},isSignup?'We’ll send you an email to verify your account.':'Your password stays with Firebase Authentication.'));
  card.append(h('div',{class:'divider'},'JUST LOOKING?'),button('Explore the local demo',startDemo,'full ghost'));
  landingLayout(card);
}


function inputField(id,label,placeholder,options={}){
  const input=h(options.multiline?'textarea':'input',{id,placeholder,...options});
  const wrap=h('div',{class:'field'},h('label',{for:id},label),input);
  const maximum=Number(options.maxLength||options.maxlength);
  if(maximum&&['password','displayName','signup-handle','registration-handle','registration-name','profile-name','profile-handle','profile-bio','group-name'].includes(id)){
    const count=h('small',{class:'field-counter'},`${input.value.length} / ${maximum}`);
    input.addEventListener('input',()=>{count.textContent=`${input.value.length} / ${maximum}`;});wrap.append(count);
    if(id==='password')wrap.append(h('small',{class:'form-hint'},state.authMode==='signup'?'Use 8–128 characters. Passwords are handled by Firebase.':'Up to 128 characters. Sign in with your email address.'));
  }
  return {wrap,input};
}

function renderVerification(){
  stopVoicePresencePolling(true);closeEmojiPicker(false);
  stopPolling();state.mode='verify';
  const card=h('section',{class:'auth-card'},h('div',{class:'verify-icon'},icon('mail',28)),h('h2',{},'Check your inbox.'),h('p',{},'Verify your email before entering GambCord. Open the verification link sent to ',h('span',{class:'verify-email'},state.firebaseUser?.email||'your email'),'. If it hasn’t arrived, check your spam folder or resend it below.'));
  const error=h('div',{class:'auth-error hidden',role:'alert'});
  const refresh=button('I’ve verified my email',async()=>{
    setBusy(refresh,true,'');error.classList.add('hidden');
    try{await state.authSdk.reload(state.firebaseUser);if(!state.firebaseUser.emailVerified)throw new Error('Your email is not verified yet. Open the email link, then try again.');await state.firebaseUser.getIdToken(true);await bootLive();}catch(err){error.textContent=friendlyAuthError(err);error.classList.remove('hidden');setBusy(refresh,false,'I’ve verified my email');}
  },'full','check');
  const resend=button('Resend verification email',async()=>{
    const left=Math.ceil((60000-(Date.now()-state.verificationSentAt))/1000);
    if(left>0){toast(`Please wait ${left} seconds before requesting another email.`);return;}
    setBusy(resend,true,'');
    try{await state.authSdk.sendEmailVerification(state.firebaseUser);state.verificationSentAt=Date.now();toast('Verification email sent. Check your inbox.');}catch(err){toast(friendlyAuthError(err),true);}finally{setBusy(resend,false,'Resend verification email');}
  },'full secondary');
  card.append(error,refresh,h('div',{class:'auth-spacer'}),resend,h('div',{class:'auth-footer'},h('button',{class:'text-button',onclick:signOut},'Use another account')));
  landingLayout(card);
}


function showResetPassword(initialEmail=''){showAccountRecovery('password',initialEmail);}
async function recoveryRequest(kind,email){
  const key=`gambcord-recovery-${kind}-${email.toLowerCase()}`,until=Number(loadPreference(key,'0'));
  if(until>Date.now())throw new Error(`Please wait ${Math.ceil((until-Date.now())/1000)} seconds before requesting another recovery email.`);
  savePreference(key,String(Date.now()+60000));
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),20000);
  try{
    const response=await fetch(`${API_BASE}/v1/recovery/${kind}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email}),credentials:'omit',cache:'no-store',signal:controller.signal});
    const data=await response.json();const retry=Number(data.retryAfter||data.error?.retryAfter||response.headers.get('Retry-After')||60);
    savePreference(key,String(Date.now()+Math.max(60,Math.min(86400,retry))*1000));
    if(!response.ok)throw new ApiError(data.error?.message||'Recovery is temporarily unavailable. Please try again later.',data.error?.code,response.status,retry);
    return data;
  }catch(error){if(error.name==='AbortError')throw new Error('The recovery request timed out. Wait a minute before trying again.');throw error;}
  finally{clearTimeout(timer);}
}
function showAccountRecovery(kind='password',initialEmail=''){
  const username=kind==='username';
  const dialog=openModal(username?'Recover your username':'Reset your password',username?'Sign in securely through an email link to see your own username. You can always sign in normally with your email address.':'We’ll email you a link to choose a new password.');
  const email=inputField('reset-email','Email address','you@example.com',{type:'email',value:initialEmail,autocomplete:'email',maxlength:254,required:true});
  dialog.body.append(email.wrap,h('p',{class:'form-hint'},'Recovery requests have a cooldown and shared daily limits. This form does not disclose whether an email has an account.'));
  dialog.submit(username?'Send username recovery link':'Send reset link',async()=>{
    if(!email.input.reportValidity())return false;
    const value=email.input.value.trim();
    if(username)try{sessionStorage.setItem('gambcord-recovery-email',value);}catch{}
    const result=await recoveryRequest(kind,value);toast(result.message||'If a matching account exists, recovery instructions will be emailed.');
  });
}
function showEmailLinkRecovery(){
  const card=h('section',{class:'auth-card'},h('h2',{},'Recover your username'),h('p',{},'Confirm the email address that received this link. Your username is shown only after sign-in succeeds.'));
  let saved='';try{saved=sessionStorage.getItem('gambcord-recovery-email')||'';}catch{}
  const email=inputField('recovery-email','Email address','you@example.com',{type:'email',value:saved,maxlength:254,required:true,autocomplete:'email'});
  const error=h('p',{class:'auth-error',role:'alert'}),form=h('form',{},email.wrap,error);
  const submit=h('button',{class:'button full',type:'submit'},'Verify email and show username');form.append(submit);
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(state.authBusy||!email.input.reportValidity())return;state.authBusy=true;setBusy(submit,true,'');error.textContent='';
    try{
      const result=await state.authSdk.signInWithEmailLink(state.auth,email.input.value.trim(),location.href);
      state.firebaseUser=result.user;state.recoveryComplete=true;state.authBusy=false;
      try{sessionStorage.removeItem('gambcord-recovery-email');}catch{}
      history.replaceState(null,'',location.pathname+location.hash);await bootLive();
    }catch(failure){state.authBusy=false;error.textContent=friendlyAuthError(failure);setBusy(submit,false,'Verify email and show username');}
  });
  card.append(form,button('Back to sign in',()=>{history.replaceState(null,'',location.pathname+location.hash);renderLanding();},'full ghost'));landingLayout(card);
}

function renderRegistration(draft=registrationDraft(),message=''){
  stopPolling();stopVoicePresencePolling();closeEmojiPicker(false);state.mode='register';state.capabilities={appAdmin:false};
  const card=h('section',{class:'auth-card'},h('h2',{},'Choose your username.'),h('p',{},'Your email is verified. Choose the unique username friends will use to find you.'));
  const handle=inputField('registration-handle','Username','your_username',{value:draft?.handle||'',required:true,minlength:3,maxlength:24,pattern:'[a-z0-9_]{3,24}',autocomplete:'username',autocapitalize:'none',spellcheck:'false'});
  handle.input.addEventListener('input',()=>{handle.input.value=handle.input.value.toLowerCase();});
  const name=inputField('registration-name','Display name (optional)','What should we call you?',{value:draft?.displayName||'',maxlength:40,autocomplete:'nickname'});
  const error=h('div',{class:'auth-error'+(message?'':' hidden'),role:'alert'},message);
  const submit=h('button',{class:'button full',type:'submit'},'Save username and continue');
  const form=h('form',{},handle.wrap,h('p',{class:'form-hint'},'Use 3–24 lowercase letters, numbers, or underscores. If a username is taken, you can choose another one here.'),name.wrap,error,submit);
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(state.authBusy||!form.reportValidity())return;
    const user=state.firebaseUser,session=state.session;if(!user?.uid)return;
    const values={handle:handle.input.value.trim().toLowerCase(),displayName:name.input.value.trim()||handle.input.value.trim().toLowerCase()};
    saveRegistrationDraft(user,values);state.authBusy=true;error.classList.add('hidden');setBusy(submit,true,'');
    try{
      await api('/v1/register',{method:'POST',body:values});
      if(state.session!==session||state.firebaseUser?.uid!==user.uid)return;
      clearRegistrationDraft(user);state.authBusy=false;await bootLive();
    }catch(failure){
      if(state.session!==session||state.firebaseUser?.uid!==user.uid)return;
      state.authBusy=false;error.textContent=friendlyAuthError(failure);error.classList.remove('hidden');setBusy(submit,false,'Save username and continue');handle.input.focus();
    }
  });
  card.append(form,h('div',{class:'auth-footer'},h('button',{class:'text-button',type:'button',onclick:signOut},'Use another account')));landingLayout(card);handle.input.focus();
}

async function bootLive(){
  const session=++state.session;state.mode='loading';stopPolling();stopVoicePresencePolling();closeEmojiPicker(false);
  const draft=registrationDraft();let claiming=false;
  app.replaceChildren(h('div',{class:'boot-loading'},h('span',{class:'orbit-mark'}),h('p',{},'Opening your conversations…')));
  try{
    if(draft){claiming=true;await api('/v1/register',{method:'POST',body:{handle:draft.handle,displayName:draft.displayName}});if(state.session!==session)return;claiming=false;clearRegistrationDraft();}
    const data=await api('/v1/bootstrap');if(state.session!==session)return;
    state.mode='live';applyBootstrapMetadata(data);
    state.serverId=state.servers[0]?.id||null;state.channelId=null;state.search='';state.backoff=0;state.nextPollAt=0;
    renderShell();
    if(state.invite){const code=state.invite;state.invite='';showJoinInvite(code);}
    if(state.serverId)await selectServer(state.serverId);else await selectHome();
    if(state.recoveryComplete){state.recoveryComplete=false;const dialog=openModal('Your username', 'You are securely signed in. Use your email address for future sign-ins.');dialog.body.append(h('p',{class:'recovered-handle'},`@${state.user.handle}`));dialog.footer.append(button('Continue',closeModal));}
  }catch(err){if(state.session!==session)return;if(claiming||err.code==='profile_required'){renderRegistration(draft,err.code==='profile_required'?'':err.message);return;}state.mode='error';const card=h('section',{class:'auth-card'},h('h2',{},'One more connection.'),h('p',{},err.message),h('div',{class:'notice'},'Your Firebase account is signed in. Check that the Worker URL, Firebase project ID, database, secrets, and allowed website origin are configured correctly.'),button('Try again',bootLive,'full','refresh'),h('div',{class:'auth-spacer'}),button('Sign out',signOut,'full secondary'));landingLayout(card);}
}

function applyBootstrapMetadata(data){
  state.capabilities={appAdmin:data.capabilities?.appAdmin===true};
  if(!state.capabilities.appAdmin&&modalRoot.querySelector('[data-admin-only="quota"]'))closeModal();
  if(data.privacyRevision!==undefined&&Number(data.privacyRevision)!==state.privacyRevision){state.views.clear();clearImageResources(false);}
  state.user=data.user;state.servers=data.servers||[];state.channels=[...(data.channels||[])];state.dms=data.dms||[];state.groups=data.groups||[];if(data.blocked)state.blocked=data.blocked;state.privacyRevision=data.privacyRevision??state.privacyRevision;voiceSession?.setBlockedUsers?.(state.blocked.map(user=>user.id));applyStatus(data.status||state.status);state.profileCache.set(data.user.id,data.user);for(const server of state.servers)if(server.myPermissions)state.serverPermissions.set(server.id,server.myPermissions);for(const dm of state.dms)state.profileCache.set(dm.other.id,dm.other);
  for(const dm of state.dms)if(!state.channels.some(channel=>channel.id===dm.id))state.channels.push({id:dm.id,serverId:null,name:dm.other.displayName,description:`Your conversation with ${dm.other.displayName}.`,kind:'dm'});
  for(const group of state.groups){for(const user of group.members||[])state.profileCache.set(user.id,user);if(!state.channels.some(channel=>channel.id===group.id))state.channels.push({id:group.id,serverId:null,name:group.name,kind:'group'});}
  const allowedChannels=new Set(state.channels.map(channel=>channel.id)),allowedServers=new Set(state.servers.map(server=>server.id));
  for(const cache of [state.views,state.drafts,state.mediaDrafts,state.sendPending])for(const id of cache.keys())if(!allowedChannels.has(id))cache.delete(id);
  for(const id of state.members.keys())if(!allowedServers.has(id))state.members.delete(id);
}

function clearLocalSession(){
  stopVoicePresencePolling(true);closeEmojiPicker(false);state.capabilities={appAdmin:false};state.pendingRegistration=null;
  stopMinecraftQueue();
  voiceSession?.leave();voiceSession?.setBlockedUsers?.([]);closeProfile(false);
  stopPolling();++state.session;++state.navigation;
  for(const controller of state.activeRequests)controller.abort();state.activeRequests.clear();
  state.friends=[];state.incoming=[];state.outgoing=[];state.groups=[];state.blocked=[];state.privacyRevision=0;state.uploading.clear();clearImageResources();state.friendsLoaded=false;state.roles.clear();state.serverPermissions.clear();state.overrides.clear();state.demoBans.clear();state.mediaDrafts.clear();state.profileCache.clear();state.gifSearchCache.clear();delete state.gifSearchCache.retryAt;state.homeView='friends';closeContextMenu();state.user=null;state.servers=[];state.channels=[];state.dms=[];state.views.clear();state.drafts.clear();state.sendPending.clear();state.members.clear();state.channelId=null;state.serverId=null;state.demoMessages.clear();state.demoInvites.clear();state.demoRevisions.clear();state.demoUsers=[];state.mode='setup';state.sending=false;state.search='';state.status=null;state.metadataLoading=false;state.nextPollAt=0;state.backoff=0;state.lastSentAt=0;state.sidebarOpen=false;closeModal();
}

async function signOut(){
  clearRegistrationDraft();
  const shouldSignOut=Boolean(state.auth&&state.firebaseUser);
  clearLocalSession();state.firebaseUser=null;state.authBusy=false;
  if(shouldSignOut){try{await state.authSdk.signOut(state.auth);}catch(error){toast(friendlyAuthError(error),true);}}
  state.firebaseUser=null;renderLanding();
}

function demoRoles(serverId){
  return [
    {id:serverId+'-everyone',serverId,name:'@everyone',color:'#8d899f',position:0,isEveryone:true,permissions:{viewChannel:true,sendMessages:true,react:true,embedLinks:true,createInvites:true}},
    {id:serverId+'-member',serverId,name:'Orbit member',color:'#69d5bd',position:10,isEveryone:false,permissions:{}},
    {id:serverId+'-mod',serverId,name:'Moderator',color:'#a594ff',position:50,isEveryone:false,permissions:{manageMessages:true,kickMembers:true,banMembers:true,timeoutMembers:true,createInvites:true}},
  ];
}

function seedDemo(){
  state.capabilities={appAdmin:false};
  const createdAt=Date.now()-140*86400000;
  const me={id:'demo-you',handle:'you',displayName:'You',color:'#8b7cf6',bio:'Making a little space for my favourite people. ✦',avatarUrl:'',bannerUrl:'',effect:'orbit',createdAt};
  const sam={id:'demo-sam',handle:'sam',displayName:'Sam Chen',color:'#6f9ce0',bio:'Building things, collecting ideas, and keeping the good conversations going.',avatarUrl:'',bannerUrl:'',effect:'none',createdAt};
  const ivy={id:'demo-ivy',handle:'ivy',displayName:'Ivy Park',color:'#dd91b9',bio:'Designer by day. Pixel gardener by night. ✨',avatarUrl:'',bannerUrl:'',effect:'sparkle',createdAt};
  const milo={id:'demo-milo',handle:'milo',displayName:'Milo James',color:'#59bbaa',bio:'One more game? Always one more game.',avatarUrl:'',bannerUrl:'',effect:'none',createdAt};
  const alex={id:'demo-alex',handle:'alex',displayName:'Alex Morgan',color:'#d8a763',bio:'Here for the side quests and good company.',avatarUrl:'',bannerUrl:'',effect:'glow',createdAt};
  state.user=me;state.demoUsers=[me,sam,ivy,milo,alex];state.profileCache=new Map(state.demoUsers.map(u=>[u.id,u]));
  state.servers=[{id:'demo-club',name:'Gambit HQ',icon:'✦',color:'#7967b9',ownerId:me.id,bannerUrl:'',memberCount:5},{id:'demo-pixel',name:'Pixel Collective',icon:'◈',color:'#4c8d86',ownerId:me.id,bannerUrl:'',memberCount:5},{id:'demo-night',name:'After Hours',icon:'☾',color:'#76608d',ownerId:me.id,bannerUrl:'',memberCount:5}];
  state.channels=[
    {id:'demo-general',serverId:'demo-club',name:'general',description:'Squad chat, game plans, and the next GG.',kind:'text'},
    {id:'demo-introductions',serverId:'demo-club',name:'introductions',description:'New to the orbit? We’d love to meet you.',kind:'text'},
    {id:'demo-gaming',serverId:'demo-club',name:'game-night',description:'Find your party. Plan the next adventure.',kind:'text'},
    {id:'demo-creations',serverId:'demo-club',name:'show-and-tell',description:'A little corner for the things you’re making.',kind:'text'},
    {id:'demo-random',serverId:'demo-club',name:'off-topic',description:'Side quests and wandering thoughts welcome.',kind:'text'},
    {id:'demo-staff',serverId:'demo-club',name:'mod-lounge',description:'A private channel for the moderation team.',kind:'text'},
    {id:'demo-pixel-general',serverId:'demo-pixel',name:'general',description:'Small pixels. Big ideas.',kind:'text'},
    {id:'demo-night-general',serverId:'demo-night',name:'late-night-chat',description:'For ideas that arrive after dark.',kind:'text'},
  ];
  state.roles.clear();state.serverPermissions.clear();state.overrides.clear();state.demoBans.clear();
  for(const server of state.servers){const roles=demoRoles(server.id);state.roles.set(server.id,roles);state.members.set(server.id,state.demoUsers.map(u=>({...u,roleIds:u.id===sam.id?[roles[2].id]:u.id===ivy.id?[roles[1].id]:[],highestRolePosition:u.id===sam.id?50:u.id===ivy.id?10:0,timeoutUntil:0})));state.demoBans.set(server.id,[]);}
  state.overrides.set('demo-staff',[{roleId:'demo-club-everyone',allow:[],deny:['viewChannel']},{roleId:'demo-club-mod',allow:['viewChannel'],deny:[]}]);
  state.dms=[{id:'demo-dm-milo',other:milo},{id:'demo-dm-ivy',other:ivy}];
  state.channels.push(...state.dms.map(dm=>({id:dm.id,serverId:null,name:dm.other.displayName,description:`Your conversation with ${dm.other.displayName}`,kind:'dm'})));
  state.groups=[];state.blocked=[];state.privacyRevision=0;state.channels.push({id:'demo-voice',serverId:'demo-club',name:'squad-lounge',description:'Jump in, turn on your mic, and regroup.',kind:'voice'});state.friends=[milo,ivy];state.incoming=[alex];state.outgoing=[];state.friendsLoaded=true;state.friendsTab='all';state.homeView='friends';
  const now=Date.now();
  const msg=(id,channelId,author,body,minutes,reactions=[])=>({id,channelId,author,body,createdAt:now-minutes*60000,editedAt:null,deleted:false,media:null,reactions});
  state.demoMessages=new Map([
    ['demo-general',[
      msg('d1','demo-general',sam,'Welcome to Gambit HQ. Drop your main game and find your squad. 🎮',48,[{emoji:'❤️',count:3,me:false},{emoji:'🎉',count:2,me:true}]),
      msg('d2','demo-general',ivy,'New lobby, new loadout. The pixel effects go hard ✨',44),
      msg('d3','demo-general',milo,'headset charged. snacks secured. who’s queueing?',41,[{emoji:'😂',count:2,me:false}]),
      msg('d4','demo-general',me,'Lobby is open! Share your clips, build a party, and make yourself at home. 👀',37),
      msg('d5','demo-general',alex,'Currently trying to build a tiny city that doesn’t immediately fall apart. Mixed results.',32,[{emoji:'🔥',count:1,me:false}]),
      msg('d6','demo-general',ivy,'Working on something for #show-and-tell. It may or may not involve too many gradients ✨',28),
      msg('d7','demo-general',sam,'Game night at 8? React if you’re in. All skill levels welcome. GG starts here.',25,[{emoji:'👍',count:4,me:true}]),
    ]],
    ['demo-introductions',[msg('i1','demo-introductions',sam,'Hey, I’m Sam! I make things, break things, and usually have too many tabs open. Your turn 👋',30)]],
    ['demo-gaming',[msg('g1','demo-gaming',alex,'The only rule: have a good time. What’s everyone playing this week?',20)]],
    ['demo-creations',[msg('c1','demo-creations',ivy,'Finished projects, works in progress, wildly ambitious ideas. Show us what you’re making! ✨',20)]],
    ['demo-random',[msg('r1','demo-random',milo,'A very important question: is cereal soup? I will be accepting extremely detailed arguments.',16)]],
    ['demo-staff',[msg('s1','demo-staff',sam,'A quiet place for the moderation team. Channel access is controlled in channel permissions.',12)]],
    ['demo-dm-milo',[msg('dm1','demo-dm-milo',milo,'Welcome to GambCord! Try the GIF or video buttons, click an avatar, or right-click a message. This is a local demo — nothing is sent to a real person. ✦',5)]],
  ]);
  for(const channel of state.channels){if(!state.demoMessages.has(channel.id))state.demoMessages.set(channel.id,[]);state.demoRevisions.set(channel.id,1);}
  state.status={mode:'demo',reason:'Local demo. No cloud requests.',readsReserved:0,writesReserved:0,readLimit:40000,writeLimit:15000,resetsAt:null};
}

function startDemo(){
  stopVoicePresencePolling(true);closeEmojiPicker(false);
  stopMinecraftQueue();
  voiceSession?.leave();voiceSession?.setBlockedUsers?.([]);closeProfile(false);
  clearImageResources();state.uploading.clear();
  stopPolling();closeModal();++state.session;state.mode='demo';state.views.clear();state.drafts.clear();state.mediaDrafts.clear();state.sendPending.clear();state.members.clear();state.search='';state.sending=false;state.lastSentAt=0;state.metadataLoading=false;seedDemo();state.serverId='demo-club';state.channelId='demo-general';renderShell();loadMessages();
}
function currentChannel(){return state.channels.find(channel=>channel.id===state.channelId)||null;}
function isPrivateChannel(channel=currentChannel()){return ['dm','group'].includes(channel?.kind);}
function isBlocked(userId){return state.blocked.some(user=>user.id===userId);}
function currentGroup(id=state.channelId){return state.groups.find(group=>group.id===id)||null;}
function currentServer(){return state.servers.find(server=>server.id===state.serverId)||null;}
function viewFor(id=state.channelId){if(!state.views.has(id))state.views.set(id,{messages:[],revision:-1,privacyRevision:-1,nextCursor:null,loaded:false,loading:false,loadedOlder:false,error:''});return state.views.get(id);}
function memberFor(userId,serverId=state.serverId){return (state.members.get(serverId)||[]).find(m=>m.id===userId);}
function rolesFor(user,serverId=state.serverId){const member=memberFor(user?.id,serverId)||user;return (state.roles.get(serverId)||[]).filter(role=>!role.isEveryone&&(member?.roleIds||[]).includes(role.id)).sort((a,b)=>b.position-a.position);}
function highestRole(userId,serverId=state.serverId){const server=state.servers.find(s=>s.id===serverId);if(userId===server?.ownerId)return Infinity;const m=memberFor(userId,serverId);return Math.max(0,m?.highestRolePosition||0,...rolesFor(m,serverId).map(r=>r.position));}
function isTimedOut(userId=state.user?.id,serverId=state.serverId){return Number(memberFor(userId,serverId)?.timeoutUntil||0)>Date.now();}
function permissionsFor(channel=currentChannel(),serverId=channel?.serverId||state.serverId){
  if(channel?.kind==='dm'||channel?.kind==='group'){const blocked=channel.kind==='dm'&&isBlocked(state.dms.find(dm=>dm.id===channel.id)?.other?.id);return {viewChannel:true,sendMessages:true,react:true,embedLinks:true,...(channel.permissions||{}),...(blocked?{sendMessages:false,react:false,embedLinks:false}:{})};}
  const server=state.servers.find(s=>s.id===serverId);if(!server)return {};
  if(server.ownerId===state.user?.id)return Object.fromEntries(Object.keys(PERMISSIONS).map(key=>[key,true]));
  let permissions={};
  if(state.mode==='live')permissions={...(state.serverPermissions.get(serverId)||server.myPermissions||{}),...(channel?.permissions||{})};
  else{
    const member=memberFor(state.user?.id,serverId);const roles=(state.roles.get(serverId)||[]).filter(r=>r.isEveryone||(member?.roleIds||[]).includes(r.id));
    for(const role of roles)for(const [key,value]of Object.entries(role.permissions||{}))if(value)permissions[key]=true;
    const overrides=state.overrides.get(channel?.id)||[];const everyone=overrides.find(o=>roles.some(r=>r.isEveryone&&r.id===o.roleId));
    if(everyone){for(const key of everyone.deny||[])permissions[key]=false;for(const key of everyone.allow||[])permissions[key]=true;}
    const others=overrides.filter(o=>roles.some(r=>!r.isEveryone&&r.id===o.roleId));
    for(const item of others)for(const key of item.deny||[])permissions[key]=false;
    for(const item of others)for(const key of item.allow||[])permissions[key]=true;
  }
  if(isTimedOut(state.user?.id,serverId))permissions={viewChannel:Boolean(permissions.viewChannel)};
  return permissions;
}
function can(permission,channel=currentChannel(),serverId=channel?.serverId||state.serverId){return Boolean(permissionsFor(channel,serverId)[permission]);}
function canManageMember(user,permission,serverId=state.serverId){return Boolean(user&&user.id!==state.user?.id&&user.id!==state.servers.find(s=>s.id===serverId)?.ownerId&&can(permission,null,serverId)&&highestRole(state.user?.id,serverId)>highestRole(user.id,serverId));}
function roleChip(role){return h('span',{class:'role-chip'},h('span',{class:'role-dot',style:{background:safeColor(role.color)}}),role.name);}
function applyServerData(data){
  const id=data.server.id;state.servers=state.servers.map(server=>server.id===id?{...server,...data.server}:server);
  state.channels=state.channels.filter(c=>c.serverId!==id).concat(data.channels||[]);state.members.set(id,data.members||[]);state.roles.set(id,data.roles||[]);state.serverPermissions.set(id,data.myPermissions||data.server.myPermissions||{});
  for(const member of data.members||[])state.profileCache.set(member.id,member);
  const allowed=new Set((data.channels||[]).map(c=>c.id));for(const [channelId]of state.views)if(!state.channels.some(c=>c.id===channelId))state.views.delete(channelId);
  if(state.serverId===id&&state.channelId&&!allowed.has(state.channelId))state.channelId=data.channels?.[0]?.id||null;
}
async function refreshServer(serverId=state.serverId){if(!serverId)return;if(state.mode==='live'){const data=await api(`/v1/servers/${encodeURIComponent(serverId)}`);applyServerData(data);}renderRail();renderSidebar();renderMain();}

function renderShell(){
  closeProfile(false);
  app.replaceChildren(h('div',{class:`workspace ${state.sidebarOpen?'sidebar-open':''}`,id:'workspace'},
    h('button',{class:'mobile-scrim','aria-label':'Close navigation',onclick:()=>toggleSidebar(false)}),
    h('nav',{class:'server-rail','aria-label':'Servers',id:'server-rail'}),
    h('aside',{class:'sidebar',id:'sidebar','aria-label':'Channels and conversations'}),
    h('main',{class:'main-region',id:'main-region'})
  ));renderRail();renderSidebar();renderMain();renderVoice();
}
function renderRail(){
  const rail=$('#server-rail');if(!rail)return;const list=h('div',{class:'server-list'});
  for(const server of state.servers)list.append(h('button',{class:`server-button ${state.serverId===server.id?'active':''}`,style:{background:safeColor(server.color)},title:server.name,'aria-label':server.name,'aria-current':state.serverId===server.id?'page':undefined,onclick:()=>selectServer(server.id),oncontextmenu:event=>{event.preventDefault();serverMenu(event,server);}},serverIcon(server)));
  rail.replaceChildren(h('button',{class:`rail-home ${!state.serverId&&state.homeView!=='queue'?'active':''}`,title:'Friends and direct messages','aria-label':'GambCord home',onclick:selectHome,oncontextmenu:event=>{event.preventDefault();openContextMenu(event,[{label:'Friends',icon:'users',action:selectHome},{label:'Your profile',icon:'star',action:()=>showProfile(state.user)},{label:'Appearance',icon:'palette',action:showThemes}]);}},h('img',{src:'./assets/gambcord.svg',alt:''})),h('button',{class:`server-button rail-minecraft ${queueVisible()?'active':''} ${queueActive()?'queue-running':''}`,title:queueActive()?'Minecraft queue · '+(minecraftSnapshot.status==='matched'?'In party':'Searching'):'Minecraft queue','aria-label':'Open Minecraft queue',onclick:selectMinecraftQueue},icon('gamepad',23)),h('div',{class:'rail-divider'}),list,h('button',{class:'server-button add',title:'Add a server','aria-label':'Create or join a server',onclick:showAddServer},icon('plus',22)),h('div',{class:'rail-bottom'},iconButton('palette','Custom themes',showThemes),isAppAdmin()&&iconButton('shield','Usage and quota protection',showUsage),iconButton('info','About GambCord',showAbout)));
}
function renderSidebar(){
  const sidebar=$('#sidebar');if(!sidebar)return;const server=currentServer();
  const title=h('header',{class:'server-header'},server?serverIcon(server,'server-symbol'):icon('chat',20),h('span',{class:'server-header-title'},server?.name||'Your squad'),iconButton(server?'down':'plus',server?'Server menu':'New direct message',server?event=>serverMenu(event,server):showNewDm));
  const scroll=h('div',{class:'sidebar-scroll'});
  if(server){
    const cover=h('div',{class:'server-cover'},artworkImage(server.bannerAssetId,{legacy:server.bannerUrl,alt:''}),h('div',{class:'server-cover-inner'},h('div',{class:'eyebrow'},'SQUAD HEADQUARTERS'),h('h3',{},server.name),h('p',{},icon('users',11),`${server.memberCount??(state.members.get(server.id)||[]).length} members`,h('span',{style:{marginLeft:'auto',color:'#bdb4dc'}},'GLHF ✦'))));
    cover.append(iconButton('more','Server options',event=>serverMenu(event,server),'cover-menu'));scroll.append(cover);
    const titleRow=h('div',{class:'channel-section-title'},h('span',{},'Text channels'));
    if(can('manageChannels',null,server.id))titleRow.append(iconButton('plus','Create a channel',showCreateChannel));scroll.append(titleRow);
    for(const channel of state.channels.filter(c=>c.serverId===server.id&&c.kind!=='voice'&&can('viewChannel',c)))scroll.append(channelButton(channel));
    const voiceTitle=h('div',{class:'channel-section-title',style:{marginTop:'22px'}},h('span',{},'Voice channels'));
    if(can('manageChannels',null,server.id))voiceTitle.append(iconButton('plus','Create a voice channel',()=>showCreateChannel('voice')));scroll.append(voiceTitle);
    const voiceChannels=state.channels.filter(c=>c.serverId===server.id&&c.kind==='voice'&&can('viewChannel',c));
    if(!voiceChannels.length)scroll.append(h('p',{class:'sidebar-empty'},'Create a voice channel for your squad.'));
    for(const channel of voiceChannels)scroll.append(h('div',{class:'voice-channel-entry'},channelButton(channel),h('div',{class:'voice-presence-list','data-presence-channel':channel.id,'data-presence-view':'sidebar','aria-label':'People in '+channel.name})));
    scroll.append(h('div',{class:'channel-section-title',style:{marginTop:'24px'}},h('span',{},'YOUR PEOPLE')),h('button',{class:'channel-button',onclick:selectHome},icon('users',18),h('span',{class:'channel-label'},'Friends & messages'),state.incoming.length>0&&h('span',{class:'badge'},state.incoming.length)));
    scroll.append(queueNavigationButton());
    if(can('manageServer',null,server.id)||can('manageRoles',null,server.id)||can('banMembers',null,server.id)||can('manageChannels',null,server.id)||can('timeoutMembers',null,server.id)||can('kickMembers',null,server.id))scroll.append(h('button',{class:'channel-button',onclick:()=>showServerSettings()},icon('shield',18),h('span',{class:'channel-label'},'Server settings')));
  }else{
    const refresh=iconButton('refresh','Refresh conversations',selectHome);refresh.disabled=state.metadataLoading;
    scroll.append(h('div',{class:'sidebar-home-nav'},h('button',{class:`channel-button ${!state.channelId&&state.homeView==='friends'?'active':''}`,onclick:()=>{state.homeView='friends';state.channelId=null;stopPolling();renderSidebar();renderMain();}},icon('users',19),h('span',{class:'channel-label'},'Friends'),state.incoming.length>0&&h('span',{class:'badge'},state.incoming.length))),queueNavigationButton(),h('div',{class:'channel-section-title'},h('span',{},'Direct messages'),h('span',{style:{display:'flex',gap:'2px'}},refresh,iconButton('plus','New direct message',showNewDm))));
    if(!state.dms.length)scroll.append(h('p',{class:'sidebar-empty'},'Find a familiar face. Start a conversation with their exact handle.'));
    for(const dm of state.dms)scroll.append(h('button',{class:`channel-button ${state.channelId===dm.id?'active':''}`,onclick:()=>selectChannel(dm.id),oncontextmenu:event=>{event.preventDefault();userMenu(event,dm.other);},'aria-current':state.channelId===dm.id?'page':undefined},avatar(dm.other,'small'),h('span',{class:'dm-text'},h('strong',{},dm.other.displayName),h('span',{},`@${dm.other.handle}`))));
    scroll.append(h('div',{class:'channel-section-title',style:{marginTop:'23px'}},h('span',{},'Group chats'),iconButton('plus','Create a group chat',showCreateGroup)));
    for(const group of state.groups)scroll.append(h('button',{class:`channel-button ${state.channelId===group.id?'active':''}`,onclick:()=>selectChannel(group.id)},h('span',{class:'group-avatar'},icon('users',18)),h('span',{class:'dm-text'},h('strong',{},group.name),h('span',{},`${group.memberCount||group.members?.length||1} members`))));
    if(!state.groups.length)scroll.append(h('p',{class:'sidebar-empty'},'Create a group and invite your friends.'));
    scroll.append(h('p',{class:'caption',style:{fontSize:'9px',padding:'13px 9px',lineHeight:'1.8'}},state.metadataLoading?'Refreshing your orbit…':'Open Home or refresh to discover new friends and conversations.'));
  }
  const status=isAppAdmin()?h('button',{class:'sidebar-status',id:'sidebar-status',onclick:showUsage}):null;
  const userPanel=h('div',{class:'user-panel'},profileAvatar(state.user,'small'),h('div',{class:'user-details'},h('strong',{},state.user.displayName),h('span',{},`@${state.user.handle}`)),iconButton('settings','User settings',showSettings));
  sidebar.replaceChildren(...[title,scroll,status,userPanel].filter(Boolean));renderStatus();syncVoicePresenceWatch();renderVoicePresenceViews();
}
function channelButton(channel){
  const locked=(state.overrides.get(channel.id)||[]).some(o=>(o.deny||[]).includes('viewChannel'))||channel.permissions?.sendMessages===false;
  return h('div',{class:'channel-row'},h('button',{class:`channel-button ${state.channelId===channel.id?'active':''}`,onclick:()=>selectChannel(channel.id),oncontextmenu:event=>{event.preventDefault();channelMenu(event,channel);},'aria-current':state.channelId===channel.id?'page':undefined},icon(channel.kind==='voice'?'headphones':locked?'lock':'hash',18),h('span',{class:'channel-label'},channel.name),channel.kind==='voice'&&h('span',{class:'voice-channel-count','data-voice-count':channel.id,'aria-label':'Checking voice participants'},'…')),iconButton('more',`Options for ${channel.kind==='voice'?'':'#'}${channel.name}`,event=>channelMenu(event,channel)));
}
function renderStatus(){
  const node=$('#sidebar-status');if(!node)return;if(!isAppAdmin()){node.remove();return;}const status=state.status||{};
  const mode=state.mode==='demo'?'Local demo':status.mode==='backup'?'Backup active':'Quota guard active';const detail=state.mode==='demo'?'Explore freely · no cloud usage':status.mode==='backup'?'Cloudflare D1 is carrying the chat':'Firebase + D1 · protected together';
  node.replaceChildren(h('span',{class:`status-dot ${state.mode==='demo'?'gray':status.mode==='backup'?'amber':''}`}),h('span',{},h('strong',{},mode),h('br'),detail),icon('chevron',12));
}
function demoBanner(){return h('div',{class:'demo-banner'},h('strong',{},'LOCAL DEMO'),h('span',{class:'demo-detail'},'Sample people · changes stay in this tab'),h('button',{class:'text-button',onclick:exitDemo},configured?'Sign in':'Set up your own'));}
function renderMain(){
  closeEmojiPicker(false);
  const main=$('#main-region');if(!main)return;const channel=currentChannel();
  if(!channel){if(!state.serverId&&state.homeView==='queue')renderMinecraftQueue();else if(!state.serverId)renderFriends();else renderEmptyWorkspace();return;}
  if(channel.kind==='voice'){renderVoiceChannel(channel,main);return;}
  const dm=state.dms.find(d=>d.id===channel.id);
  const search=h('input',{type:'search',placeholder:'Search this chat',value:state.search,'aria-label':'Search loaded messages',oninput:event=>{state.search=event.target.value;renderMessages(false);}});
  const header=h('header',{class:'channel-header'},iconButton('menu','Open navigation',()=>toggleSidebar(true),'mobile-menu'),h('span',{class:'hash-icon'},channel.kind==='dm'?profileAvatar(dm?.other,'small'):icon(channel.kind==='group'?'users':'hash',23)),h('h2',{},channel.kind==='dm'?(dm?.other.displayName||channel.name):channel.name),h('span',{class:'header-separator'}),h('span',{class:'channel-description'},channel.description||'Make room for a good conversation.'),h('div',{class:'header-actions'},isPrivateChannel(channel)&&voiceJoinButton(channel),Boolean(channel.serverId)&&can('createInvites')&&iconButton('userPlus','Invite someone',showInvite,'invite-header'),channel.kind!=='dm'&&iconButton('users','Toggle member list',()=>{state.showMembers=!state.showMembers;renderMembers();},`members-toggle ${state.showMembers?'active':''}`),channel.kind==='dm'&&iconButton('info','View conversation profile',event=>showProfile(dm.other,true,event.currentTarget)),h('div',{class:'header-search'},search,icon('search',13)),iconButton('more','Conversation options',event=>channel.kind==='dm'?userMenu(event,dm.other):channel.kind==='group'?showGroupSettings():channelMenu(event,channel))));
  const pane=h('section',{class:'chat-pane','aria-label':'Conversation'},h('div',{class:'messages-scroll',id:'messages-scroll','aria-live':'off'}),h('div',{class:'composer-wrap',id:'composer-wrap'}));
  const layout=h('div',{class:'chat-layout'},pane,h('aside',{class:'members-panel',id:'members-panel','aria-label':'Server members'}));
  main.replaceChildren(header);if(state.mode==='demo')main.append(demoBanner());if(!navigator.onLine&&state.mode==='live')main.append(h('div',{class:'connection-banner'},'You’re offline. Your loaded messages and unsent draft are still here.'));
  main.append(layout);renderMembers();renderMessages(true);renderComposer();
}
function renderEmptyWorkspace(){
  const main=$('#main-region');if(!main)return;
  main.replaceChildren(h('header',{class:'channel-header'},iconButton('menu','Open navigation',()=>toggleSidebar(true),'mobile-menu'),icon('chat',21),h('h2',{},currentServer()?.name||'Your orbit')),h('section',{class:'empty-workspace'},h('div',{class:'empty-workspace-inner'},h('div',{class:'orbit-emblem'}),h('div',{class:'eyebrow',style:{marginBottom:'15px'}},'SOMETHING GOOD STARTS HERE'),h('h1',{},state.serverId?'No accessible channels yet.':'Your people, your orbit.'),h('p',{},state.serverId?'A server administrator can create a channel or adjust your role’s access.':'Create a server, join with an invite, or start a conversation with someone you know.'),h('div',{class:'empty-actions'},state.serverId&&can('manageChannels',null,state.serverId)?button('Create a channel',showCreateChannel,'','plus'):button('Create a server',showCreateServer,'','plus'),button('Join with an invite',()=>showJoinInvite(),'secondary','link')),h('div',{style:{marginTop:'22px'}},h('button',{class:'text-button',onclick:selectHome},'Find your friends')))));
  if(state.mode==='demo')main.prepend(demoBanner());
}
function renderMembers(){
  const panel=$('#members-panel');if(!panel)return;const channel=currentChannel();
  if(!state.showMembers||channel?.kind==='dm'){panel.classList.add('hidden');return;}panel.classList.remove('hidden');
  const group=currentGroup(),members=group?.members||state.members.get(state.serverId)||[],server=currentServer();
  panel.replaceChildren(h('div',{class:'eyebrow'},group?'GROUP MEMBERS':'SERVER ROSTER',h('span',{class:'member-count'},group?.memberCount??server?.memberCount??members.length)));
  if(!members.length)panel.append(h('p',{class:'caption'},'Loading members…'));
  const sorted=[...members].sort((a,b)=>highestRole(b.id)-highestRole(a.id)||a.displayName.localeCompare(b.displayName));
  for(const member of sorted){const top=rolesFor(member)[0];panel.append(h('div',{class:'member',oncontextmenu:event=>{event.preventDefault();userMenu(event,member);}},profileAvatar(member,'small'),h('button',{class:'member-detail',type:'button',onclick:event=>showProfile(member,true,event.currentTarget)},h('span',{class:'member-name',style:top?{color:safeColor(top.color)}:{}},member.displayName,member.id===state.user.id?' (you)':''),h('span',{class:'member-handle'},isTimedOut(member.id)?'Timed out':member.voiceMuted?'Server muted in voice':group&&member.id===group.ownerId?'Group owner':top?.name||`@${member.handle}`)),member.id===server?.ownerId&&h('span',{class:'member-owner',title:'Server owner'},icon('crown',12)),iconButton('more',`Options for ${member.displayName}`,event=>userMenu(event,member))));}
  panel.append(h('div',{class:'member-note'},icon('star',21),h('strong',{},'Play together. Level up.'),'Find a party, share a highlight, and keep the lobby welcoming.',h('p',{style:{marginTop:'13px',fontSize:'8px'}},state.mode==='demo'?'Sample members for this local demo.':group?'Group membership is shown here. Online presence is not tracked.':'Server membership is shown here. Online presence is not tracked.')));
}
function toggleSidebar(open){state.sidebarOpen=open;$('#workspace')?.classList.toggle('sidebar-open',open);}
async function selectServer(id){
  dismissGifPicker();closeProfile(false);closeContextMenu();stopPolling();const navigation=++state.navigation;state.serverId=id;state.search='';state.metadataLoading=false;state.homeView='friends';
  const first=state.channels.find(c=>c.serverId===id&&can('viewChannel',c));state.channelId=first?.id||null;renderRail();renderSidebar();renderMain();
  if(state.mode==='demo'){if(first&&first.kind!=='voice')await loadMessages();toggleSidebar(false);return;}
  try{const data=await api(`/v1/servers/${encodeURIComponent(id)}`);if(state.navigation!==navigation||state.mode!=='live')return;applyServerData(data);if(!state.channelId)state.channelId=data.channels?.[0]?.id||null;renderRail();renderSidebar();renderMain();if(state.channelId&&currentChannel()?.kind!=='voice')await loadMessages();toggleSidebar(false);}
  catch(error){if(state.navigation!==navigation)return;toast(error.message,true);if(first&&first.kind!=='voice')await loadMessages();}
}
async function selectHome(){
  if(state.mode==='live'&&!state.serverId&&state.metadataLoading)return;
  dismissGifPicker();closeProfile(false);closeContextMenu();stopPolling();const session=state.session,navigation=++state.navigation;state.serverId=null;state.channelId=null;state.homeView='friends';state.search='';state.metadataLoading=state.mode==='live';renderRail();renderSidebar();renderMain();toggleSidebar(false);
  if(state.mode!=='live')return;
  try{const [data,social]=await Promise.all([api('/v1/bootstrap'),api('/v1/friends')]);if(state.session!==session||state.navigation!==navigation||state.mode!=='live')return;applyBootstrapMetadata(data);applyFriends(social);state.serverId=null;state.channelId=null;state.metadataLoading=false;renderRail();renderSidebar();renderMain();}
  catch(error){if(state.session!==session||state.navigation!==navigation||state.mode!=='live')return;toast(`Could not refresh your orbit: ${error.message}`,true);}
  finally{if(state.session===session&&state.navigation===navigation){state.metadataLoading=false;renderSidebar();renderMain();}}
}

async function selectChannel(id){
  const target=state.channels.find(c=>c.id===id);if(!target)return;
  if(!can('viewChannel',target)){toast('Your roles do not grant access to this channel.',true);return;}
  dismissGifPicker();closeProfile(false);closeContextMenu();stopPolling();const navigation=++state.navigation;state.channelId=id;state.homeView='dm';state.search='';state.metadataLoading=false;state.serverId=target.serverId||null;
  renderRail();renderSidebar();renderMain();toggleSidebar(false);
  if(target.kind==='voice'){await joinVoice(target);return;}
  if(target.kind==='group'&&state.mode==='live')try{const data=await api(`/v1/groups/${encodeURIComponent(id)}`);if(state.navigation!==navigation)return;applyGroup(data);renderSidebar();renderMain();}catch(error){if(state.navigation!==navigation)return;toast(error.message,true);return;}
  await loadMessages();
}

function stopPolling(){if(state.pollTimer)clearTimeout(state.pollTimer);state.pollTimer=null;}
function schedulePoll(){
  stopPolling();if(state.mode!=='live'||!state.channelId||currentChannel()?.kind==='voice'||document.hidden)return;
  const idle=Date.now()-state.lastActivity>60000;
  const interval=Math.max(8000,Number(idle?config.idlePollIntervalMs:config.pollIntervalMs)||(idle?30000:10000),state.backoff,state.nextPollAt-Date.now());
  state.pollTimer=setTimeout(()=>loadMessages(),interval);
}

async function loadMessages(older=false){
  if(!state.channelId||currentChannel()?.kind==='voice')return;
  const channelId=state.channelId,session=state.session,view=viewFor(channelId);
  if(state.mode==='live'&&state.nextPollAt>Date.now()){
    if(!view.loaded){view.error=`Refreshing is paused until ${new Date(state.nextPollAt).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})} to respect the server’s limit.`;renderMessages(false);}
    schedulePoll();return;
  }
  if(!older&&$('.message-edit-form')){schedulePoll();return;}
  if(view.loading){schedulePoll();return;}
  if(older&&!view.nextCursor)return;
  stopPolling();
  const wasLoaded=view.loaded,previousPrivacy=view.privacyRevision;view.loading=true;
  let reloadLatest=false;
  if(!wasLoaded)renderMessages(false);
  try{
    let data;
    if(state.mode==='demo')data={messages:(state.demoMessages.get(channelId)||[]).map(message=>isBlocked(message.author?.id)?{...message,blocked:true,body:'',media:null,reactions:[]}:message),revision:state.demoRevisions.get(channelId)||0,nextCursor:null,status:state.status};
    else{
      const params=new URLSearchParams();
      if(older)params.set('before',view.nextCursor);else if(view.loaded&&view.revision>=0){params.set('knownRevision',String(view.revision));params.set('knownPrivacyRevision',String(view.privacyRevision??-1));}
      data=await api(`/v1/channels/${encodeURIComponent(channelId)}/messages${params.size?'?'+params:''}`);
    }
    if(state.session!==session)return;
    const hadError=Boolean(view.error);view.error='';state.backoff=0;state.nextPollAt=0;
    if(data.permissions){const target=state.channels.find(c=>c.id===channelId);if(target){const changed=JSON.stringify(target.permissions)!==JSON.stringify(data.permissions);target.permissions=data.permissions;if(changed&&state.channelId===channelId){renderComposer();if(data.unchanged)renderMessages(false);}}}
    if(data.privacyRevision!==undefined){if(Number(data.privacyRevision)!==state.privacyRevision){for(const id of state.views.keys())if(id!==channelId)state.views.delete(id);clearImageResources(false);}state.privacyRevision=data.privacyRevision;view.privacyRevision=data.privacyRevision;}
    if(data.status){applyStatus(data.status);renderStatus();}
    if(!data.unchanged){
      const incoming=data.messages||[];
      // A channel revision covers edits and deletions anywhere in its history.
      // Never keep older cached pages after a changed latest snapshot.
      if(older&&view.revision>=0&&(data.revision!==view.revision||data.privacyRevision!==undefined&&data.privacyRevision!==previousPrivacy)){
        view.messages=[];view.revision=-1;view.nextCursor=null;view.loaded=false;view.loadedOlder=false;reloadLatest=true;
        if(state.channelId===channelId)toast('This conversation changed. Refreshing before loading older history.');
        return;
      }
      const combined=new Map((older?view.messages:[]).map(m=>[m.id,m]));
      incoming.forEach(m=>combined.set(m.id,m));
      if(!older&&view.loadedOlder&&state.channelId===channelId)toast('New activity refreshed this view. Use “Load older messages” to reopen history.');
      view.messages=[...combined.values()].sort((a,b)=>a.createdAt-b.createdAt||a.id.localeCompare(b.id));
      view.loadedOlder=older;
      if(!older)view.revision=data.revision??view.revision;
      view.nextCursor=data.nextCursor||null;
      view.loaded=true;view.loading=false;
      if(state.channelId===channelId){
        const scroll=$('#messages-scroll');const previousHeight=scroll?.scrollHeight||0;const previousTop=scroll?.scrollTop||0;
        renderMessages(!wasLoaded||(!older&&isNearBottom(scroll)));
        if(older&&scroll)scroll.scrollTop=scroll.scrollHeight-previousHeight+previousTop;
      }
    }
    view.loaded=true;
    if(data.unchanged&&hadError&&state.channelId===channelId)renderMessages(false);
  }catch(error){
    if(state.session!==session)return;
    if(error.status===403||error.status===404){view.messages=[];view.loaded=false;view.revision=-1;clearImageResources(false);state.drafts.delete(channelId);state.mediaDrafts.delete(channelId);state.sendPending.delete(channelId);const target=state.channels.find(c=>c.id===channelId);if(target)target.permissions={viewChannel:false,sendMessages:false,react:false,embedLinks:false};if(state.channelId===channelId)renderComposer();}
    view.error=error.message;state.backoff=error.retryAfter?Math.min(86400000,Math.max(10000,error.retryAfter*1000)):Math.min(120000,Math.max(15000,state.backoff*2));
    state.nextPollAt=Date.now()+state.backoff;
    if(state.channelId===channelId&&!view.loaded)renderMessages(false);
  }finally{
    view.loading=false;
    if(state.session===session){if(state.channelId===channelId&&(!view.loaded||view.error))renderMessages(false);if(reloadLatest&&state.channelId===channelId)queueMicrotask(()=>loadMessages(false));else schedulePoll();}
  }
}

function isNearBottom(scroll){return !scroll||scroll.scrollHeight-scroll.scrollTop-scroll.clientHeight<160;}

function renderMessages(scrollBottom=false){
  const scroll=$('#messages-scroll');if(!scroll)return;
  const view=viewFor(),channel=currentChannel();if(!channel)return;
  const previousTop=scroll.scrollTop;
  const previousMessages=new Set([...scroll.querySelectorAll('[data-message-id]')].map(node=>node.dataset.messageId));
  const fragments=[];
  if(view.nextCursor&&!state.search)fragments.push(h('div',{class:'load-older'},h('button',{onclick:()=>loadMessages(true),disabled:view.loading},view.loading?'Loading…':'Load older messages')));
  if(!view.nextCursor&&!state.search){
    const dm=state.dms.find(d=>d.id===channel.id);
    const intro=h('div',{class:'channel-intro'},h('div',{class:'intro-icon'},icon(channel.kind==='dm'?'chat':channel.kind==='group'?'users':'hash',29)),h('div',{class:'eyebrow'},channel.kind==='dm'?'JUST BETWEEN YOU':channel.kind==='group'?'YOUR PRIVATE PARTY':'GOOD CONVERSATIONS START HERE'),h('h1',{},channel.kind==='dm'?`You and ${dm?.other.displayName||channel.name}`:channel.kind==='group'?channel.name:`Welcome to #${channel.name}`),h('p',{},channel.description||'This is the start of something good. Say hello and make yourself at home.'));
    if(channel.kind!=='dm'&&can('createInvites'))intro.append(h('div',{class:'intro-actions'},button('Invite a friend',showInvite,'small','userPlus'),state.mode==='demo'&&button('Take a look around',showDemoTips,'small','info')));
    fragments.push(intro);
  }
  if(!view.loaded&&view.loading){fragments.push(h('div',{class:'message-empty'},h('span',{class:'spinner'}),h('p',{},'Loading your conversation…')));}
  else if(!view.loaded&&view.error){fragments.push(h('div',{class:'message-empty'},icon('cloud',30),h('h3',{},'Couldn’t load messages'),h('p',{},view.error),button('Try again',()=>loadMessages(),'secondary small','refresh')));}
  else{
    const term=state.search.trim().toLowerCase();
    const messages=view.messages.filter(m=>!term||(!m.deleted&&(`${m.body} ${m.author?.displayName} ${m.author?.handle}`).toLowerCase().includes(term)));
    if(term)fragments.push(h('div',{class:'search-results'},`${messages.length} match${messages.length===1?'':'es'} in loaded messages. Search does not fetch older history.`));
    if(!messages.length)fragments.push(h('div',{class:'message-empty'},icon(term?'search':'chat',28),h('h3',{},term?'No matches yet.':'Be the first to say hello.'),h('p',{},term?'Try a different word, or load older messages before searching.':'A great conversation starts with a small message.')));
    let lastDay='';
    for(const message of messages){const day=new Date(message.createdAt).toLocaleDateString(undefined,{month:'long',day:'numeric',year:'numeric'});if(day!==lastDay){fragments.push(h('div',{class:'date-divider'},day));lastDay=day;}const row=renderMessage(message);if(!previousMessages.has(message.id))row.classList.add('message-enter');fragments.push(row);}
    if(view.error)fragments.push(h('div',{class:'message system'},h('span',{},`${view.error} ${state.nextPollAt>Date.now()+60000?`Refresh paused until ${new Date(state.nextPollAt).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'})}.`:'Retrying shortly.'}`)));
  }
  scroll.replaceChildren(...fragments);for(const target of pendingImageLoads.keys())if(!target.isConnected){imageObserver?.unobserve(target);pendingImageLoads.delete(target);}
  if(scrollBottom)requestAnimationFrame(()=>{if(scroll.isConnected)scroll.scrollTop=scroll.scrollHeight;});else scroll.scrollTop=previousTop;
}

function renderMessage(message){
  if(message.blocked||isBlocked(message.author?.id))return h('article',{class:'message blocked-message','data-message-id':message.id},icon('ban',17),h('span',{},'Message hidden — blocked account'));
  const author=message.author||{id:'unknown',displayName:'Former member',handle:'unknown',color:AVATAR_COLORS[0]};
  const article=h('article',{class:`message ${message.editedAt?'edited':''}`,'data-message-id':message.id,oncontextmenu:event=>{if(event.target.closest('a,input,textarea'))return;event.preventDefault();messageMenu(event,message);}},profileAvatar(author));
  const role=rolesFor(author)[0];
  const content=h('div',{class:'message-content'},h('div',{class:'message-meta'},h('button',{class:'message-author',type:'button',style:{color:safeColor(role?.color||author.color)},onclick:event=>showProfile(author,true,event.currentTarget)},author.displayName),role&&roleChip(role),author.id===currentServer()?.ownerId&&h('span',{class:'member-owner',title:'Server owner'},icon('crown',10)),h('time',{class:'message-time',datetime:new Date(message.createdAt).toISOString(),title:new Date(message.createdAt).toLocaleString()},new Date(message.createdAt).toLocaleTimeString(undefined,{hour:'numeric',minute:'2-digit'}))));
  const body=h('div',{class:`message-body ${message.deleted?'deleted':''}`});if(message.deleted)body.textContent='This message was deleted.';else appendSafeText(body,message.body||'');content.append(body);
  if(!message.deleted&&message.media){const media=renderMedia(message.media);if(media)content.append(media);}
  if(!message.deleted){
    const reactions=h('div',{class:'reaction-row'});
    for(const reaction of message.reactions||[]){if(!REACTION_EMOJI.has(reaction.emoji)||reaction.count<1)continue;reactions.append(h('button',{class:`reaction ${reaction.me?'active':''}`,type:'button',disabled:!can('react'),'aria-label':`${reaction.me?'Remove':'Add'} ${reaction.emoji} reaction, ${reaction.count} ${reaction.count===1?'person':'people'}`,'aria-pressed':String(Boolean(reaction.me)),onclick:()=>reactToMessage(message,reaction.emoji,!reaction.me)},reaction.emoji,h('span',{},reaction.count)));}
    if((message.reactions||[]).length&&can('react'))reactions.append(h('button',{class:'reaction add',type:'button','aria-label':'Add another reaction',onclick:event=>showReactionPicker(message,event.currentTarget)},icon('smile',13)));
    if(reactions.children.length)content.append(reactions);
    const actions=h('div',{class:'message-actions'});
    if(can('react'))actions.append(iconButton('smile','React to message',event=>showReactionPicker(message,event.currentTarget)));
    if(author.id===state.user.id&&can('sendMessages'))actions.append(iconButton('edit','Edit message',()=>editMessage(message,content)));
    actions.append(iconButton('more','Message options',event=>messageMenu(event,message)));article.append(actions);
  }
  article.insertBefore(content,article.children[1]||null);return article;
}

function appendSafeText(container,text){
  // User content never reaches innerHTML. Only explicit http(s) links become anchors.
  const regex=/https?:\/\/[^\s<>]+/g;let index=0;
  for(const match of text.matchAll(regex)){container.append(document.createTextNode(text.slice(index,match.index)));const url=match[0];container.append(h('a',{href:url,target:'_blank',rel:'noopener noreferrer nofollow',referrerpolicy:'no-referrer'},url));index=match.index+url.length;}
  container.append(document.createTextNode(text.slice(index)));
}


let artworkLoadGeneration=0,artworkLoadActive=0;
const artworkLoadQueue=[];
function drainArtworkLoads(){
  while(artworkLoadActive<4&&artworkLoadQueue.length){const task=artworkLoadQueue.shift();if(task.generation!==artworkLoadGeneration||!task.node.isConnected)continue;artworkLoadActive++;Promise.resolve(task.load()).finally(()=>{artworkLoadActive--;drainArtworkLoads();});}
}
function pruneImageLoads(){for(const target of pendingImageLoads.keys())if(!target.isConnected){imageObserver?.unobserve(target);pendingImageLoads.delete(target);}}
function artworkImage(id,{legacy='',alt='',className='',visibilityTarget=null}={}){
  const fallback=safeImageUrl(legacy);if(!id&&!fallback)return null;
  const img=h('img',{alt,class:className,loading:'lazy',referrerpolicy:'no-referrer'});
  img.addEventListener('error',()=>{img.removeAttribute('src');img.classList.add('artwork-unavailable');});
  if(!id){img.src=fallback;return img;}
  const session=state.session,generation=artworkLoadGeneration;
  const load=async()=>{try{const entry=state.demoArtwork.get(id);const url=entry?(entry.url||(entry.url=URL.createObjectURL(entry.file))):await uploadClient().getArtworkUrl(id);if(session===state.session&&generation===artworkLoadGeneration&&img.isConnected)img.src=url;}catch{if(img.isConnected)img.classList.add('artwork-unavailable');}};
  const enqueue=()=>{artworkLoadQueue.push({node:img,generation,load});drainArtworkLoads();};
  // An unloaded avatar image is display:none. Observing that image would never
  // start its download, so watch its visible, sized container instead. Banner
  // containers also have their final dimensions before the bytes arrive.
  queueMicrotask(()=>{pruneImageLoads();if(!img.isConnected)return;const target=visibilityTarget||img.parentElement||img;if(typeof IntersectionObserver==='function'){if(!imageObserver)imageObserver=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){const action=pendingImageLoads.get(entry.target);pendingImageLoads.delete(entry.target);imageObserver.unobserve(entry.target);action?.();}},{rootMargin:'300px'});pendingImageLoads.set(target,enqueue);imageObserver.observe(target);}else enqueue();});
  return img;
}
function makeArtworkPicker({dialog,title,kind,serverId=null,initialId=null,initialUrl='',onChange=()=>{}}){
  const session=state.session,pending=new Set();let selected=undefined,legacy=initialUrl,sourceFile=null,busy=false,operation=0,disposed=false;
  const cropKind=kind==='avatar'||kind==='icon'?'avatar':serverId?'serverBanner':'profileBanner';
  const control=h('section',{class:`artwork-picker ${cropKind==='avatar'?'square':'banner'}`,'data-artwork-kind':kind});
  const preview=h('div',{class:'artwork-picker-preview'}),status=h('p',{class:'artwork-picker-status',role:'status'});
  const input=h('input',{type:'file',accept:'.png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp','aria-label':`Choose ${title.toLowerCase()} file`,class:'visually-hidden'});
  const current=()=>selected===undefined?initialId:selected;
  const deletePending=id=>{if(!id)return;if(state.demoArtwork.has(id)){const item=state.demoArtwork.get(id);if(item.url)URL.revokeObjectURL(item.url);state.demoArtwork.delete(id);}else if(state.session===session)uploadClient().deletePendingArtwork(id).catch(()=>{});pending.delete(id);};
  const refresh=()=>{const image=artworkImage(current(),{legacy,alt:`${title} preview`});preview.replaceChildren(...(image?[image]:[icon(kind==='avatar'||kind==='icon'?'users':'image',28)]));choose.disabled=busy;recrop.disabled=busy||!sourceFile;remove.disabled=busy||(!current()&&!legacy);status.textContent=busy?'Preparing your image…':selected!==undefined?'Ready to save.':(current()||legacy)?'Current image':'Choose an image, then position your crop.';onChange();};
  const choose=button(`Upload ${title.toLowerCase()}`,()=>input.click(),'small secondary','upload');
  const recrop=button('Adjust crop',()=>prepare(sourceFile),'small ghost');
  const remove=button(`Remove ${title.toLowerCase()}`,()=>{operation++;if(selected&&pending.has(selected))deletePending(selected);selected=null;legacy='';sourceFile=null;refresh();},'small ghost');
  const prepare=async file=>{
    if(!file||busy||disposed)return;const op=++operation;busy=true;refresh();
    try{
      const cropped=await cropImage(file,{kind:cropKind,document});
      if(!cropped||disposed||op!==operation||session!==state.session||!control.isConnected)return;
      status.textContent='Uploading cropped image…';let artwork;
      if(state.mode==='demo'){const id='demo-art-'+uuid();state.demoArtwork.set(id,{file:cropped,url:URL.createObjectURL(cropped)});artwork={id};}
      else {const result=await uploadClient().uploadArtwork(cropped,{kind,serverId});artwork=result.artwork||result;}
      if(!artwork?.id)throw new Error('The image upload did not return a file identifier.');
      pending.add(artwork.id);
      if(disposed||op!==operation||session!==state.session||!control.isConnected){deletePending(artwork.id);return;}
      if(selected&&pending.has(selected))deletePending(selected);selected=artwork.id;legacy='';sourceFile=file;refresh();
    }catch(error){if(!disposed&&session===state.session&&control.isConnected){status.textContent=error.message||'This image could not be prepared.';toast(status.textContent,true);}}
    finally{if(op===operation){busy=false;if(!disposed&&session===state.session&&control.isConnected)refresh();}}
  };
  input.addEventListener('change',()=>{const file=input.files?.[0];input.value='';if(file)prepare(file);});
  control.append(h('div',{class:'artwork-picker-label'},h('strong',{},title),h('span',{},cropKind==='avatar'?'Square crop':cropKind==='profileBanner'?'3:1 crop':'16:9 crop')),preview,input,h('div',{class:'artwork-picker-actions'},choose,recrop,remove),status);
  dialog.modal.addEventListener('gambcord-modal-close',()=>{disposed=true;operation++;sourceFile=null;for(const id of [...pending])deletePending(id);},{once:true});
  refresh();
  return{node:control,get busy(){return busy;},get selected(){return selected;},get id(){return current();},get legacy(){return legacy;},commit(){pending.clear();sourceFile=null;},prepare};
}

let imageClient=null,imageObserver=null;
const pendingImageLoads=new Map();
function uploadClient(){
  if(!imageClient)imageClient=createUploadClient({apiBaseUrl:API_BASE,getToken:async(force=false)=>{if(!state.firebaseUser)throw new Error('Sign in before uploading images.');return state.firebaseUser.getIdToken(force);},getSession:()=>state.session});
  return imageClient;
}
function clearImageResources(clearDemo=true){
  artworkLoadGeneration++;artworkLoadQueue.length=0;
  imageClient?.clear();imageObserver?.disconnect();pendingImageLoads.clear();
  for(const entry of state.demoUploads.values()){if(entry.url)URL.revokeObjectURL(entry.url);entry.url=null;}
  for(const entry of state.demoArtwork.values()){if(entry.url)URL.revokeObjectURL(entry.url);entry.url=null;}
  if(clearDemo){state.demoUploads.clear();state.demoArtwork.clear();}
}
function uploadedImageUrl(id){
  const entry=state.demoUploads.get(id);if(entry){if(!entry.url)entry.url=URL.createObjectURL(entry.file);return Promise.resolve(entry.url);}
  return uploadClient().getUrl(id);
}
function removeDraftAttachment(channelId){
  const media=state.mediaDrafts.get(channelId);state.mediaDrafts.delete(channelId);state.sendPending.delete(channelId);
  if(media?.kind==='upload'){
    if(state.mode==='demo'){const entry=state.demoUploads.get(media.attachmentId);if(entry?.url)URL.revokeObjectURL(entry.url);state.demoUploads.delete(media.attachmentId);}
    else uploadClient().deletePending(media.attachmentId).catch(error=>toast(error.message,true));
  }
  if(state.channelId===channelId)renderComposer();
}
function chooseImage(gifOnly=false){
  if(!can('embedLinks')){toast('Your roles do not allow media here.',true);return;}
  const channelId=state.channelId;
  const input=h('input',{type:'file',accept:gifOnly?'image/gif':'.png,.jpg,.jpeg,.webp,.gif,image/png,image/jpeg,image/webp,image/gif',style:{display:'none'},'aria-label':gifOnly?'Choose GIF file':'Choose image or GIF file'});
  input.addEventListener('change',()=>{const file=input.files?.[0];input.remove();if(file)attachImage(file,channelId);},{once:true});input.addEventListener('cancel',()=>input.remove(),{once:true});document.body.append(input);input.click();
}
async function attachImage(file,channelId=state.channelId){
  const channel=state.channels.find(item=>item.id===channelId),session=state.session;
  if(!channel||channel.kind==='voice'||!can('embedLinks',channel)||!can('sendMessages',channel)){toast('You cannot upload images in this conversation.',true);return;}
  if(state.uploading.has(channelId)){toast('Wait for the current upload to finish.');return;}
  state.uploading.add(channelId);if(state.channelId===channelId)renderComposer();
  try{
    let media;
    if(state.mode==='demo'){
      if(!['image/png','image/jpeg','image/webp','image/gif'].includes(file.type))throw new Error('Choose a PNG, JPEG, WebP, or GIF file. Videos must be sent as links.');
      if(file.size>UPLOAD_MAX_BYTES)throw new Error('Demo uploads support files up to 1 MiB. The live app can resize larger static images. Animated GIFs must be 1 MiB or smaller.');
      const id='demo-upload-'+uuid();state.demoUploads.set(id,{file,url:URL.createObjectURL(file)});media={kind:'upload',attachmentId:id,mime:file.type,name:file.name,size:file.size};
    }else media=await uploadClient().uploadImage(file,{channelId});
    if(state.session!==session){if(state.mode==='live')uploadClient().deletePending(media.attachmentId).catch(()=>{});return;}
    if(state.mediaDrafts.has(channelId))removeDraftAttachment(channelId);
    state.mediaDrafts.set(channelId,media);toast(file.type==='image/gif'?'GIF uploaded and ready to send.':'Image uploaded and ready to send.');
  }catch(error){if(state.session===session)toast(error.message||'The image could not be uploaded.',true);}
  finally{if(state.session===session){state.uploading.delete(channelId);if(state.channelId===channelId)renderComposer();}}
}
function uploadMedia(metadata){
  const id=metadata.attachmentId;if(typeof id!=='string'||!/^[A-Za-z0-9_-]{1,150}$/.test(id))return null;
  const isGif=metadata.mime==='image/gif';
  const container=h('div',{class:'message-media uploaded-media '+(isGif?'message-media-gif':'message-media-image')}),status=h('p',{class:'upload-status',role:'status'},'Loading image…'),image=h('img',{alt:metadata.name||(isGif?'Uploaded GIF':'Uploaded image'),loading:'lazy'});
  const original=h('a',{class:'message-media-link',target:'_blank',rel:'noopener noreferrer','aria-label':isGif?'Open GIF':'Open image'},image);
  const session=state.session;
  const load=async()=>{
    try{const url=await uploadedImageUrl(id);if(state.session!==session||!container.isConnected)return;image.src=url;original.href=url;status.remove();}
    catch(error){if(state.session!==session||!container.isConnected)return;status.replaceChildren(document.createTextNode(error.message||'Image unavailable.'),button('Retry image',load,'small ghost'));}
  };
  const download=iconButton('download',isGif?'Download GIF':'Download image',async()=>{try{const url=await uploadedImageUrl(id);if(state.session!==session)return;const link=h('a',{href:url,download:metadata.name||'gambcord-image'});document.body.append(link);link.click();link.remove();}catch(error){toast(error.message,true);}},'media-action');
  image.addEventListener('error',()=>{if(image.src){status.textContent='This image could not be displayed.';container.prepend(status);}});
  container.append(status,original,download);
  queueMicrotask(()=>{if(!container.isConnected)return;if(typeof IntersectionObserver==='function'){if(!imageObserver)imageObserver=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){const action=pendingImageLoads.get(entry.target);pendingImageLoads.delete(entry.target);imageObserver.unobserve(entry.target);action?.();}},{rootMargin:'300px'});pendingImageLoads.set(container,load);imageObserver.observe(container);}else load();});
  return container;
}

function renderComposer(){
  if(activeEmojiPicker?.mode==='message')closeEmojiPicker(false);
  const wrap=$('#composer-wrap'),channel=currentChannel();if(!wrap||!channel||channel.kind==='voice')return;
  if(channel.kind==='dm'&&isBlocked(state.dms.find(dm=>dm.id===channel.id)?.other?.id)){wrap.replaceChildren(h('div',{class:'composer-lock'},icon('ban',17),'You blocked this person. Unblock them from Friends to continue.'));return;}
  if(!can('sendMessages')){wrap.replaceChildren(h('div',{class:'composer-lock'},icon(isTimedOut()?'clock':'lock',17),isTimedOut()?`You are timed out until ${new Date(memberFor(state.user.id)?.timeoutUntil).toLocaleString()}.`:'Your roles do not allow you to send messages in this channel.'));return;}
  const textarea=h('textarea',{id:'message-input',rows:1,maxlength:MAX_MESSAGE,placeholder:isPrivateChannel(channel)?`Message ${channel.name}`:`Message #${channel.name}`,'aria-label':isPrivateChannel(channel)?`Message ${channel.name}`:`Message #${channel.name}`,value:state.drafts.get(channel.id)||'',disabled:state.mode==='live'&&!navigator.onLine});
  const send=h('button',{class:'send-button',type:'submit',title:'Send message','aria-label':'Send message',disabled:state.sending},icon('send',17));
  const attach=iconButton('image','Upload an image or GIF',()=>chooseImage());attach.disabled=!can('embedLinks');if(attach.disabled)attach.title='Your roles do not allow media embeds';
  const gif=h('button',{class:'icon-button gif-button',type:'button',title:'Choose a GIF','aria-label':'Send a GIF',disabled:!can('embedLinks')||state.uploading.has(channel.id),onclick:showGifPicker},'GIF');
  const video=iconButton('film','Attach a video link',()=>showMediaPicker('video'));video.disabled=!can('embedLinks');
  const form=h('form',{class:'composer'},attach,textarea,gif,video,iconButton('smile','Add an emoji',event=>toggleEmojiPicker(textarea,event.currentTarget)),send);
  const counter=h('span',{class:'composer-counter',id:'composer-counter'},`${textarea.value.length} / ${MAX_MESSAGE}`);
  const footer=h('div',{class:'composer-footer'},h('span',{class:'composer-tip'},h('strong',{},'Enter'),' to send · ',h('strong',{},'Shift + Enter'),' for a new line'),h('span',{},'Good games start with good company.'),counter);
  form.addEventListener('submit',event=>{event.preventDefault();sendMessage();});
  textarea.addEventListener('input',()=>{state.drafts.set(channel.id,textarea.value);state.lastActivity=Date.now();counter.textContent=`${textarea.value.length} / ${MAX_MESSAGE}`;counter.classList.toggle('warning',textarea.value.length>1900);textarea.style.height='34px';textarea.style.height=`${Math.min(148,textarea.scrollHeight)}px`;});
  textarea.addEventListener('keydown',event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();sendMessage();}});
  const acceptFiles=event=>{const files=[...(event.dataTransfer?.files||event.clipboardData?.files||[])];if(!files.length)return;event.preventDefault();if(files.length>1)toast('Attach one image or GIF per message.');attachImage(files[0],channel.id);};
  form.addEventListener('dragover',event=>{if(event.dataTransfer?.types?.includes('Files')){event.preventDefault();form.classList.add('upload-drag');}});form.addEventListener('dragleave',()=>form.classList.remove('upload-drag'));form.addEventListener('drop',event=>{form.classList.remove('upload-drag');acceptFiles(event);});textarea.addEventListener('paste',acceptFiles);
  const attachment=state.mediaDrafts.get(channel.id),tenor=attachment?.kind==='gif'?findTenorGif(attachment.url):null;
  const attachmentLabel=attachment?.kind==='gif'||attachment?.mime==='image/gif'?'GIF ready to send':attachment?.kind==='upload'?'Image ready to send':'Video ready to embed';
  const draft=state.uploading.has(channel.id)?h('div',{class:'attachment-draft'},h('span',{class:'spinner'}),h('strong',{},'Uploading image…')):attachment?h('div',{class:'attachment-draft'},tenor?h('img',{class:'gif-draft-preview',src:tenor.url,alt:tenor.title,referrerpolicy:'no-referrer'}):icon(['upload','gif','image'].includes(attachment.kind)?'image':'film',23),h('div',{},h('strong',{},attachmentLabel),h('p',{},tenor?tenor.title:attachment.name||attachment.url)),iconButton('close','Remove attachment',()=>removeDraftAttachment(channel.id))):null;
  wrap.replaceChildren(...[draft,form,footer,h('div',{class:'composer-error',id:'composer-error',role:'alert'})].filter(Boolean));
}
async function sendMessage(){
  const textarea=$('#message-input');if(!textarea||state.sending||!state.channelId)return;if(state.uploading.has(state.channelId)){showComposerError('Wait for the image upload to finish.');return;}
  if(!can('sendMessages')){showComposerError('You do not have permission to send here.');return;}
  const body=textarea.value.trim(),media=state.mediaDrafts.get(state.channelId)||null;if(!body&&!media)return;
  if(media&&!can('embedLinks')){showComposerError('Your roles do not allow media embeds. Remove the attachment to send text.');return;}
  if(body.length>MAX_MESSAGE){showComposerError(`Messages can be up to ${MAX_MESSAGE} characters.`);return;}
  const gap=2000-(Date.now()-state.lastSentAt);if(gap>0){showComposerError('Give it a moment — message actions are spaced at least 2 seconds apart.');return;}
  const channelId=state.channelId,session=state.session;let pending=state.sendPending.get(channelId);
  if(!pending||pending.body!==body||JSON.stringify(pending.media||null)!==JSON.stringify(media)){pending={id:uuid(),body,...(media?{media}: {})};state.sendPending.set(channelId,pending);}
  state.sending=true;showComposerError('');$('.send-button').disabled=true;
  try{
    let data;
    if(state.mode==='demo'){
      const message={id:pending.id,channelId,author:{...state.user},body,media:media?mediaDescriptor(media):null,reactions:[],createdAt:Date.now(),editedAt:null,deleted:false};
      const messages=state.demoMessages.get(channelId)||[];if(!messages.some(m=>m.id===message.id))messages.push(message);state.demoMessages.set(channelId,messages);state.demoRevisions.set(channelId,(state.demoRevisions.get(channelId)||0)+1);data={message,status:state.status};
    }else data=await api(`/v1/channels/${encodeURIComponent(channelId)}/messages`,{method:'POST',body:pending});
    if(state.session!==session)return;state.lastSentAt=Date.now();state.sendPending.delete(channelId);
    if(data.status){applyStatus(data.status);renderStatus();}
    const view=viewFor(channelId),existing=view.messages.findIndex(m=>m.id===data.message.id);if(existing>=0)view.messages[existing]=data.message;else view.messages.push(data.message);view.loaded=true;view.revision=-1;
    if(state.drafts.get(channelId)?.trim()===body||state.channelId===channelId&&textarea.value.trim()===body)state.drafts.set(channelId,'');
    if(JSON.stringify(state.mediaDrafts.get(channelId)||null)===JSON.stringify(media))state.mediaDrafts.delete(channelId);
    if(state.channelId===channelId){if(textarea.value.trim()===body){textarea.value='';textarea.style.height='34px';$('#composer-counter').textContent=`0 / ${MAX_MESSAGE}`;}renderMessages(true);renderComposer();$('#message-input')?.focus();}
  }catch(error){if(state.session===session&&state.channelId===channelId)showComposerError(`${error.message}${error.retryAfter?` Try again in ${Math.ceil(error.retryAfter)} seconds.`:''}`);}
  finally{if(state.session===session){state.sending=false;const send=$('.send-button');if(send)send.disabled=!can('sendMessages');schedulePoll();}}
}

function showComposerError(message){const node=$('#composer-error');if(node)node.textContent=message;}

let activeEmojiPicker=null;
function closeEmojiPicker(restoreFocus=true){
  const active=activeEmojiPicker;if(!active)return;activeEmojiPicker=null;
  active.picker.dispose();active.node.remove();
  active.anchor?.setAttribute?.('aria-expanded','false');
  if(restoreFocus&&active.returnFocus?.isConnected)active.returnFocus.focus({preventScroll:true});
}
function positionEmojiPicker(){
  const active=activeEmojiPicker;if(!active)return;
  if(!active.isAvailable()||!active.anchor?.isConnected){closeEmojiPicker(false);return;}
  const viewport=window.visualViewport,width=viewport?.width||window.innerWidth,height=viewport?.height||window.innerHeight;
  const offsetLeft=viewport?.offsetLeft||0,offsetTop=viewport?.offsetTop||0,gap=12;
  active.node.style.maxHeight=Math.max(160,height-gap*2)+'px';
  const rect=active.anchor.getBoundingClientRect(),panelWidth=active.node.offsetWidth||Math.min(372,width-gap*2),panelHeight=active.node.offsetHeight||Math.min(490,height-gap*2);
  const left=Math.max(offsetLeft+gap,Math.min(rect.right-panelWidth,offsetLeft+width-panelWidth-gap));
  const above=rect.top-panelHeight-8;
  const top=above>=offsetTop+gap?above:Math.max(offsetTop+gap,Math.min(rect.bottom+8,offsetTop+height-panelHeight-gap));
  active.node.style.left=left+'px';active.node.style.top=top+'px';
}
function openEmojiPicker(anchor,{mode='message',isAvailable=()=>true,onSelect}={}){
  if(!anchor?.isConnected||!isAvailable())return;
  if(activeEmojiPicker?.anchor===anchor){closeEmojiPicker();return;}
  closeEmojiPicker(false);closeProfile(false);closeContextMenu();
  const node=h('div',{class:'emoji-popover',role:'dialog','aria-modal':'false','aria-label':mode==='reaction'?'Choose a reaction':'Choose an emoji'});
  const picker=createEmojiPicker({document,mode,storageKey:'gambcord.emoji.recents.v1:'+state.user?.id,
    isAvailable:()=>activeEmojiPicker?.node===node&&node.isConnected&&isAvailable(),
    onClose:()=>closeEmojiPicker(),
    onSelect:(emoji,entry)=>{if(activeEmojiPicker?.node!==node||!isAvailable()){closeEmojiPicker(false);return;}onSelect(emoji,entry);}
  });
  node.append(picker);document.body.append(node);anchor.setAttribute('aria-expanded','true');anchor.setAttribute('aria-haspopup','dialog');
  activeEmojiPicker={node,picker,anchor,returnFocus:anchor,mode,isAvailable};
  node.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closeEmojiPicker();}});
  positionEmojiPicker();picker.focusSearch();
}
function toggleEmojiPicker(textarea,anchor=document.activeElement){
  const channelId=state.channelId,session=state.session;
  if(!textarea?.isConnected||!channelId||!can('sendMessages'))return;
  const start=textarea.selectionStart??textarea.value.length,end=textarea.selectionEnd??start;
  openEmojiPicker(anchor,{mode:'message',isAvailable:()=>state.session===session&&state.channelId===channelId&&textarea.isConnected&&can('sendMessages')&&!textarea.disabled,
    onSelect:emoji=>{
      const next=textarea.value.slice(0,start)+emoji+textarea.value.slice(end);
      if(next.length>MAX_MESSAGE){toast('There is no room for that emoji in this message.',true);return;}
      textarea.value=next;textarea.dispatchEvent(new Event('input',{bubbles:true}));closeEmojiPicker(false);textarea.focus();textarea.setSelectionRange(start+emoji.length,start+emoji.length);
    }
  });
}

function editMessage(message,container){
  if(message.author?.id!==state.user?.id||!can('sendMessages')||$('.message-edit-form',container))return;const session=state.session;
  const body=$('.message-body',container);body.classList.add('hidden');
  const input=h('textarea',{value:message.body,maxlength:MAX_MESSAGE,'aria-label':'Edit message'});
  const form=h('form',{class:'message-edit-form'},input);
  const save=h('button',{type:'submit',class:'button small'},'Save changes');
  const cancel=button('Cancel',()=>{form.remove();body.classList.remove('hidden');},'small secondary');
  const error=h('p',{class:'composer-error',role:'alert'});
  form.append(h('div',{class:'message-edit-actions'},save,cancel),error);container.append(form);input.focus();
  form.addEventListener('submit',async event=>{
    event.preventDefault();const text=input.value.trim();if(!text&&!message.media){error.textContent='A message needs text or media. Delete it instead.';return;}if(Date.now()-state.lastSentAt<2000){error.textContent='Give it a moment — message actions are spaced at least 2 seconds apart.';return;}
    save.disabled=true;
    try{
      let updated;
      if(state.mode==='demo'){updated={...message,body:text,editedAt:Date.now()};const items=state.demoMessages.get(message.channelId)||[];const index=items.findIndex(m=>m.id===message.id);if(index>=0)items[index]=updated;state.demoRevisions.set(message.channelId,(state.demoRevisions.get(message.channelId)||0)+1);}
      else{const data=await api(`/v1/channels/${encodeURIComponent(message.channelId)}/messages/${encodeURIComponent(message.id)}`,{method:'PATCH',body:{body:text}});updated=data.message;if(data.status){applyStatus(data.status);renderStatus();}}
      if(state.session!==session)return;state.lastSentAt=Date.now();const view=viewFor(message.channelId);view.messages=view.messages.map(m=>m.id===message.id?updated:m);view.revision=-1;if(state.channelId===message.channelId)renderMessages(false);
    }catch(err){error.textContent=err.message;save.disabled=false;}
  });
  input.addEventListener('keydown',event=>{if(event.key==='Escape'){event.preventDefault();cancel.click();}if(event.key==='Enter'&&(event.ctrlKey||event.metaKey)){event.preventDefault();form.requestSubmit();}});
}

function deleteMessage(message){
  if(message.author?.id!==state.user?.id&&!can('manageMessages'))return;const session=state.session;
  const dialog=openModal('Delete this message?','The text and attached media will be removed from the conversation. This cannot be undone.');
  dialog.body.append(h('div',{class:'notice neutral'},(message.body||message.media?.url||'Message').length>180?(message.body||message.media?.url||'Message').slice(0,180)+'…':message.body||message.media?.url||'Message'));
  dialog.submit('Delete message',async()=>{
    if(Date.now()-state.lastSentAt<2000)throw new Error('Give it a moment — message actions are spaced at least 2 seconds apart.');
    if(state.mode==='demo'){const items=state.demoMessages.get(message.channelId)||[];const index=items.findIndex(m=>m.id===message.id);if(index>=0)items[index]={...items[index],body:'',deleted:true,editedAt:Date.now()};state.demoRevisions.set(message.channelId,(state.demoRevisions.get(message.channelId)||0)+1);}
    else{const data=await api(`/v1/channels/${encodeURIComponent(message.channelId)}/messages/${encodeURIComponent(message.id)}`,{method:'DELETE'});if(data.status){applyStatus(data.status);renderStatus();}}
    if(state.session!==session)return;state.lastSentAt=Date.now();const view=viewFor(message.channelId);view.messages=view.messages.map(m=>m.id===message.id?{...m,body:'',media:null,reactions:[],deleted:true,editedAt:Date.now()}:m);view.revision=-1;if(state.channelId===message.channelId)renderMessages(false);toast('Message deleted.');
  },undefined,true);
}

let previousModalFocus=null;
function closeModal(){
  cancelActiveCrop();
  closeContextMenu();if(!modalRoot.children.length)return;
  for(const modal of modalRoot.querySelectorAll('.modal'))modal.dispatchEvent(new Event('gambcord-modal-close'));
  modalRoot.replaceChildren();document.body.style.overflow='';
  if(previousModalFocus?.isConnected)previousModalFocus.focus();previousModalFocus=null;
}

function openModal(title,subtitle='',wide=false){
  closeEmojiPicker(false);
  closeProfile(false);closeModal();previousModalFocus=document.activeElement;
  const overlay=h('div',{class:'modal-overlay'});
  const titleId=`dialog-title-${uuid()}`;
  const modal=h('section',{class:`modal ${wide?'wide':''}`,role:'dialog','aria-modal':'true','aria-labelledby':titleId,tabindex:-1});
  const body=h('div',{class:'modal-body'}),footer=h('div',{class:'modal-footer'}),error=h('p',{class:'modal-error hidden',role:'alert'}),form=h('form',{},body,error,footer);form.addEventListener('submit',event=>event.preventDefault());
  modal.append(h('div',{class:'modal-header'},h('h2',{id:titleId},title),iconButton('close','Close dialog',closeModal)),subtitle&&h('p',{class:'modal-subtitle'},subtitle),form);overlay.append(modal);modalRoot.append(overlay);document.body.style.overflow='hidden';
  overlay.addEventListener('click',event=>{if(event.target===overlay)closeModal();});
  setTimeout(()=>{if(modal.isConnected)(modal.querySelector('input,textarea')||modal).focus();},30);
  modal.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&!document.querySelector('.crop-overlay')){event.preventDefault();closeModal();}
    if(event.key!=='Tab')return;
    const focusable=[...modal.querySelectorAll('button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select,a[href],[tabindex="0"]')].filter(el=>el.offsetParent!==null);
    if(!focusable.length){event.preventDefault();return;}
    const first=focusable[0],last=focusable[focusable.length-1];
    if(event.shiftKey&&(document.activeElement===first||document.activeElement===modal)){event.preventDefault();last.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
  });
  return {body,footer,error,modal,submit(label,callback,errorFormatter=err=>err.message,danger=false){
    const submit=h('button',{class:`button ${danger?'danger':''}`,type:'submit'},label);footer.append(button('Cancel',closeModal,'secondary'),submit);
    let busy=false;
    form.addEventListener('submit',async event=>{event.preventDefault();if(busy)return;busy=true;error.classList.add('hidden');setBusy(submit,true,label);
      try{const result=await callback();if(result!==false&&overlay.isConnected)closeModal();}
      catch(err){if(overlay.isConnected){error.textContent=errorFormatter(err);error.classList.remove('hidden');}}
      finally{busy=false;if(overlay.isConnected)setBusy(submit,false,label);}
    });
  }};
}

function showAddServer(){
  const dialog=openModal('Your next favourite place.','Start something new, or join people you already know.');
  const choice=(title,description,iconName,action)=>h('button',{class:'dialog-choice',type:'button',onclick:action},h('span',{class:'choice-icon'},icon(iconName,22)),h('div',{},h('strong',{},title),h('span',{},description)),icon('chevron',18));
  dialog.body.append(choice('Create a server','Make a home for your group.','plus',showCreateServer),choice('Join a server','Have an invite? Come on in.','link',()=>showJoinInvite()));
}

function showCreateServer(){
  const dialog=openModal('Make it your own.','Name your server. Start a conversation. Make room for your people.');
  const name=inputField('server-name','Server name','Your Squad HQ',{minlength:2,maxlength:48,required:true});
  const emoji=inputField('server-icon','Server icon','✦',{maxlength:8,value:'✦',required:true});
  const colors=colorPicker(AVATAR_COLORS[2]);
  dialog.body.append(name.wrap,emoji.wrap,colors.wrap);
  dialog.submit('Create server',async()=>{
    let data;const values={name:name.input.value.trim(),icon:emoji.input.value.trim()||'✦',color:colors.value()};
    if(values.name.length<2)throw new Error('Please enter a name with at least 2 characters.');
    if(state.mode==='demo'){
      if(state.servers.length>=5)throw new Error('The demo supports up to 5 servers.');
      const server={...values,id:'demo-'+uuid(),ownerId:state.user.id,bannerUrl:'',memberCount:1};state.roles.set(server.id,demoRoles(server.id));state.demoBans.set(server.id,[]);const channel={id:'demo-'+uuid(),serverId:server.id,name:'general',description:'Your new community starts here.',kind:'text'};data={server,channels:[channel]};state.demoMessages.set(channel.id,[]);state.demoRevisions.set(channel.id,0);state.members.set(server.id,[{...state.user,roleIds:[],highestRolePosition:0,timeoutUntil:0}]);
    }else data=await api('/v1/servers',{method:'POST',body:values});
    state.servers.push(data.server);state.channels.push(...(data.channels||[]));closeModal();await selectServer(data.server.id);toast('Your server is ready. Bring your people.');
  });
}


function showCreateChannel(defaultKind='text'){
  const server=currentServer();if(!server||!can('manageChannels',null,server.id))return;
  const dialog=openModal('Create a channel','Choose a text channel or a dedicated voice room.');
  const name=inputField('channel-name','Channel name','your-next-great-idea',{minlength:1,maxlength:32,pattern:'[a-z0-9][a-z0-9_-]*',required:true});
  name.input.addEventListener('input',()=>{name.input.value=name.input.value.toLowerCase().replace(/\s+/g,'-').replace(/[^a-z0-9_-]/g,'');});
  const kind=h('select',{id:'channel-kind','aria-label':'Channel type'},h('option',{value:'text'},'Text channel — messages and uploads'),h('option',{value:'voice'},'Voice channel — microphone, camera and sharing'));
  kind.value=defaultKind==='voice'?'voice':'text';
  const description=inputField('channel-description','Description (optional)','What’s this channel for?',{maxlength:160});
  dialog.body.append(h('div',{class:'field'},h('label',{for:'channel-kind'},'Channel type'),kind),name.wrap,description.wrap);
  dialog.submit('Create channel',async()=>{
    if(!name.input.reportValidity())return false;
    const values={name:name.input.value.trim(),description:description.input.value.trim(),kind:kind.value};let channel;
    if(state.mode==='demo'){
      if(state.channels.filter(c=>c.serverId===server.id).length>=20)throw new Error('This community has reached its 20-channel limit.');
      if(state.channels.some(c=>c.serverId===server.id&&c.name===values.name))throw new Error('A channel already uses that name.');
      channel={id:'demo-'+uuid(),serverId:server.id,...values};state.demoMessages.set(channel.id,[]);state.demoRevisions.set(channel.id,0);
    }else channel=(await api(`/v1/servers/${encodeURIComponent(server.id)}/channels`,{method:'POST',body:values})).channel;
    state.channels.push(channel);closeModal();await selectChannel(channel.id);toast(`${channel.name} is ready.`);
  });
}

function parseInvite(value){
  const trimmed=value.trim();
  if(/^https?:\/\//i.test(trimmed)){try{return new URL(trimmed).searchParams.get('invite')||trimmed;}catch{return trimmed;}}
  return trimmed;
}

function showJoinInvite(initial=''){
  const dialog=openModal('There’s a place for you.','Paste the invite link or code someone shared with you.');
  const invite=inputField('invite-code','Invite link or code','Paste your invite here',{value:initial,required:true,maxlength:600});
  dialog.body.append(invite.wrap);
  if(state.mode==='demo')dialog.body.append(h('p',{class:'form-hint'},'Demo invites work only inside this tab. Real community invites require sign-in.'));
  dialog.submit('Join server',async()=>{
    const code=parseInvite(invite.input.value);let data;
    if(state.mode==='demo'){
      const serverId=state.demoInvites.get(code);if(!serverId)throw new Error('That demo invite was not created in this tab. Try creating an invite from a demo community.');
      data={server:state.servers.find(s=>s.id===serverId),channels:state.channels.filter(c=>c.serverId===serverId)};
    }else data=await api('/v1/invites/join',{method:'POST',body:{code}});
    if(!state.servers.some(s=>s.id===data.server.id))state.servers.push(data.server);
    for(const channel of data.channels||[])if(!state.channels.some(c=>c.id===channel.id))state.channels.push(channel);
    const url=new URL(location.href);url.searchParams.delete('invite');history.replaceState({},'',url);
    closeModal();await selectServer(data.server.id);toast(`Welcome to ${data.server.name}.`);
  });
}

async function showInvite(){
  const server=currentServer();if(!server){showAddServer();return;}if(!can('createInvites',null,server.id)){toast('You need Create invites permission for this server.',true);return;}
  const dialog=openModal('Good company is better shared.',`Invite someone to ${server.name}.`);
  const container=h('div',{},h('p',{class:'caption'},'Creating an invite…'));dialog.body.append(container);
  try{
    let code;
    if(state.mode==='demo'){code='DEMO-'+uuid().slice(0,8);state.demoInvites.set(code,server.id);}
    else code=(await api(`/v1/servers/${encodeURIComponent(server.id)}/invites`,{method:'POST',body:{}})).code;
    if(!dialog.modal.isConnected)return;
    const url=new URL(location.href);url.search='';url.hash='';url.searchParams.set('invite',code);
    const link=state.mode==='demo'?code:url.href;
    const input=h('input',{value:link,readonly:true,'aria-label':'Invite link',onclick:event=>event.target.select()});
    container.replaceChildren(h('div',{class:'copy-field'},input,button('Copy invite',()=>copyText(link),'','copy')),h('div',{class:'notice'},state.mode==='demo'?'This is a local demo invite. It works only in this tab and will not invite a real person.':'Invites expire after 7 days or 50 uses. Anyone with this link can join the community. Share it only with people you want here.'));
    dialog.footer.append(button('Done',closeModal,'secondary'));
  }catch(error){if(dialog.modal.isConnected)container.replaceChildren(h('p',{class:'modal-error'},error.message),button('Try again',showInvite,'secondary small'));}
}

function showNewDm(){
  const dialog=openModal('Say hello.','Enter someone’s exact handle to start a private conversation.');
  const handle=inputField('dm-handle','Their handle','e.g. milo',{required:true,minlength:3,maxlength:24,autocomplete:'off'});
  dialog.body.append(handle.wrap,h('p',{class:'form-hint'},state.mode==='demo'?'Try @milo, @ivy, @sam, or @alex in the demo.':'Ask your friend for the handle shown in their GambCord settings.'));
  dialog.submit('Start conversation',async()=>{
    const value=handle.input.value.trim().replace(/^@/,'').toLowerCase();let data;
    if(state.mode==='demo'){
      const other=state.demoUsers.find(u=>u.handle===value&&u.id!==state.user.id);if(!other)throw new Error('No demo user has that handle. Try milo, ivy, sam, or alex.');
      const existing=state.dms.find(dm=>dm.other.id===other.id);const channel=existing?state.channels.find(c=>c.id===existing.id):{id:'demo-dm-'+uuid(),serverId:null,name:other.displayName,description:'A private local demo conversation.',kind:'dm'};
      data={channel,other};if(!state.demoMessages.has(channel.id)){state.demoMessages.set(channel.id,[]);state.demoRevisions.set(channel.id,0);}
    }else data=await api('/v1/dms',{method:'POST',body:{handle:value}});
    if(!state.dms.some(dm=>dm.id===data.channel.id))state.dms.push({id:data.channel.id,other:data.other});
    if(!state.channels.some(c=>c.id===data.channel.id))state.channels.push(data.channel);
    state.serverId=null;closeModal();await selectChannel(data.channel.id);
  });
}

function colorPicker(initial){
  let value=safeColor(initial);const choices=h('div',{class:'color-options',role:'group','aria-label':'Profile colour'});
  const colors=[...new Set([...AVATAR_COLORS,value])];
  for(const color of colors)choices.append(h('button',{class:`color-choice ${color===value?'selected':''}`,style:{background:color},type:'button','aria-label':`Use colour ${color}`,'aria-pressed':String(color===value),onclick:event=>{value=color;for(const node of choices.children){node.classList.toggle('selected',node===event.currentTarget);node.setAttribute('aria-pressed',String(node===event.currentTarget));}}}));
  return {wrap:h('div',{class:'field'},h('label',{},'Colour'),choices),value:()=>value};
}

function showBlockedUsers(){closeModal();state.friendsTab='blocked';selectHome();}
function showSettings(){
  const dialog=openModal('Make this space yours.','Your profile, your appearance, your orbit.');
  const profile=h('div',{class:'settings-profile'},profileAvatar(state.user,'large'),h('div',{},h('strong',{},state.user.displayName),h('p',{},`@${state.user.handle}`),h('p',{},state.mode==='demo'?'Local demo profile':state.firebaseUser?.email||'')));
  dialog.body.append(profile,h('div',{class:'settings-row'},h('div',{},h('strong',{},'Blocked accounts'),h('p',{},'Manage people you have blocked.')),button('View blocked',showBlockedUsers,'small secondary','ban')),h('div',{class:'settings-row'},h('div',{},h('strong',{},'Your profile'),h('p',{},'Name, bio, avatar, banner, and profile effects.')),button('Edit profile',showEditProfile,'small secondary')),h('div',{class:'settings-row'},h('div',{},h('strong',{},'Custom themes'),h('p',{},'Pick a palette or create and share your own.')),button('Appearance',showThemes,'small secondary','palette')),isAppAdmin()&&h('div',{class:'settings-row'},h('div',{},h('strong',{},'Usage & protection'),h('p',{},'View the shared database budget and fallback.')),button('View',showUsage,'small secondary')),h('div',{class:'settings-row'},h('div',{},h('strong',{},state.mode==='demo'?'Finish exploring':'Sign out'),h('p',{},'Loaded messages and unsent drafts will be cleared.')),button(state.mode==='demo'?'Exit demo':'Sign out',state.mode==='demo'?exitDemo:signOut,'small secondary','logout')));
  dialog.footer.append(h('span',{class:'caption'},`GambCord v${APP_VERSION}`),button('Done',closeModal,'secondary'));
}

function showEditProfile(){
  const userId=state.user.id,session=state.session,original={...state.user};
  const dialog=openModal('Customise your player card.','Upload your own artwork and choose a cinematic gaming scene.',true);
  const name=inputField('profile-name','Display name','Your name',{value:original.displayName,required:true,minlength:1,maxlength:40,autocomplete:'nickname'});
  const handle=inputField('profile-handle','Handle','your_handle',{value:original.handle,required:true,minlength:3,maxlength:24,pattern:'[a-z0-9_]{3,24}',autocomplete:'off'});
  handle.input.addEventListener('input',()=>{handle.input.value=handle.input.value.toLowerCase().replace(/[^a-z0-9_]/g,'');});
  const bio=inputField('profile-bio','About you','Your main game. Your next adventure.',{value:original.bio||'',multiline:true,maxlength:300});
  const colors=colorPicker(original.color);let effect=normalizeEffect(original.effect),avatarPicker,bannerPicker;
  const preview=h('div',{class:'profile-editor-preview'});
  const renderPreview=()=>{if(!avatarPicker||!bannerPicker)return;const person={...original,displayName:name.input.value||'You',avatarAssetId:avatarPicker.id,avatarUrl:avatarPicker.legacy,effect,color:colors.value()};preview.replaceChildren(h('div',{class:`profile-editor-banner profile-style-${effect}`},artworkImage(bannerPicker.id,{legacy:bannerPicker.legacy,alt:'Profile banner preview'}),createEffectScene(effect,{document,variant:'banner',hasImage:Boolean(bannerPicker.id||bannerPicker.legacy)})),h('div',{class:'profile-preview'},avatar(person,'large',{current:false}),h('div',{},h('strong',{},person.displayName),h('p',{},`@${handle.input.value||'your_handle'}`),h('small',{},getEffect(effect).label))));};
  avatarPicker=makeArtworkPicker({dialog,title:'Profile picture',kind:'avatar',initialId:original.avatarAssetId,initialUrl:original.avatarUrl,onChange:renderPreview});
  bannerPicker=makeArtworkPicker({dialog,title:'Profile banner',kind:'banner',initialId:original.bannerAssetId,initialUrl:original.bannerUrl,onChange:renderPreview});
  renderPreview();for(const field of [name,handle])field.input.addEventListener('input',renderPreview);colors.wrap.addEventListener('click',renderPreview);
  const effects=h('div',{class:'effect-gallery gcfx-picker',role:'group','aria-label':'Profile effect'});
  for(const entry of EFFECT_CATALOG)effects.append(h('button',{type:'button','aria-label':entry.label,class:`effect-scene-choice gcfx-choice ${effect===entry.id?'active':''}`,style:{'--gcfx-accent':entry.accent},'aria-pressed':String(effect===entry.id),onclick:event=>{effect=entry.id;for(const node of effects.children){node.classList.toggle('active',node===event.currentTarget);node.setAttribute('aria-pressed',String(node===event.currentTarget));}renderPreview();}},h('span',{class:'effect-scene-thumbnail'},createEffectScene(entry.id,{document,variant:'preview'})),h('span',{class:'effect-scene-copy gcfx-choice-copy'},h('strong',{},entry.label),h('small',{},entry.inspiration||'Your original look'),h('span',{},entry.description))));
  dialog.body.append(preview,h('div',{class:'field-grid'},name.wrap,handle.wrap),h('p',{class:'form-hint'},'Handles use 3–24 lowercase letters, numbers, or underscores.'),bio.wrap,h('div',{class:'artwork-editor-grid'},avatarPicker.node,bannerPicker.node),h('p',{class:'form-hint'},'Upload PNG, JPEG, or WebP. Drag and zoom in the crop editor. Your original image stays unchanged.'),colors.wrap,h('div',{class:'effect-gallery-heading'},h('h3',{},'Choose your world'),h('p',{},'Layered scenery, animated details, and a matching avatar frame.')),effects,h('p',{class:'caption'},'Original gaming-inspired scenes. Decorative motion respects reduced-motion preferences.'));
  dialog.submit('Save profile',async()=>{
    if(avatarPicker.busy||bannerPicker.busy)throw new Error('Wait for your artwork to finish uploading.');
    if(![name,handle,bio].every(field=>field.input.reportValidity()))return false;
    const values={displayName:name.input.value.trim(),handle:handle.input.value.trim(),bio:bio.input.value.trim(),effect,color:colors.value()};
    if(avatarPicker.selected!==undefined){values.avatarAssetId=avatarPicker.selected;values.avatarUrl='';}
    if(bannerPicker.selected!==undefined){values.bannerAssetId=bannerPicker.selected;values.bannerUrl='';}
    let user;
    if(state.mode==='demo'){if(state.demoUsers.some(u=>u.handle===values.handle&&u.id!==userId))throw new Error('That handle is already taken.');user={...original,...values};state.demoUsers=state.demoUsers.map(u=>u.id===user.id?user:u);for(const [channelId,messages]of state.demoMessages)state.demoMessages.set(channelId,messages.map(m=>m.author.id===user.id?{...m,author:user}:m));}
    else user=(await api('/v1/profile',{method:'POST',body:values})).user;
    if(session!==state.session||state.user?.id!==userId)return;avatarPicker.commit();bannerPicker.commit();state.user=user;state.profileCache.set(user.id,user);
    for(const [id,members]of state.members)state.members.set(id,members.map(member=>member.id===user.id?{...member,...user}:member));
    for(const group of state.groups)group.members=(group.members||[]).map(member=>member.id===user.id?{...member,...user}:member);
    for(const view of state.views.values())view.messages=view.messages.map(message=>message.author?.id===user.id?{...message,author:user}:message);
    renderSidebar();renderMembers();renderMessages(false);renderVoice();if(queueVisible())renderMinecraftQueue();toast('Your player card is ready.');
  });
}

async function showUsage(){
  if(!isAppAdmin())return;
  const dialog=openModal('Room for more conversation.','A shared guard helps keep the project within its free database allowance.',true);dialog.modal.setAttribute('data-admin-only','quota');
  const body=h('div');dialog.body.append(body);
  const render=()=>{
    const status=state.status||{};const demo=state.mode==='demo';const backup=status.mode==='backup';
    const stat=(title,value,total)=>h('div',{class:'stat-card'},h('div',{class:'stat-label'},title),h('div',{class:'stat-number'},fmtNumber(value)),h('div',{class:'stat-total'},`of ${fmtNumber(total)} app budget`),h('div',{class:'stat-bar'},h('div',{class:'stat-bar-fill',style:{width:`${Math.min(100,Number(value||0)/Math.max(1,Number(total||1))*100)}%`}})));
    body.replaceChildren(h('span',{class:'pill'},h('span',{class:`status-dot ${demo?'gray':backup?'amber':''}`}),demo?'Local demo · no cloud usage':backup?'Cloudflare backup active':'Firestore available'),
      h('div',{class:'stat-grid'},stat('Firestore reads reserved today',status.readsReserved,status.readLimit||40000),stat('Firestore writes reserved today',status.writesReserved,status.writeLimit||15000)),
      h('p',{class:'caption'},'These are conservative reservations made by GambCord’s backend, not a live Firebase billing meter. Other apps or console activity are not counted here.'),
      h('div',{class:'notice'},demo?'The demo does not call Firebase or the backend. The numbers above illustrate the configured protection.':status.reason||'When the Firestore budget or service becomes unavailable, your messages stay accessible through the D1 backup.'),
      h('div',{class:'settings-row'},h('div',{},h('strong',{},'Gentle pacing'),h('p',{},'At least 2 seconds between messages; 10 message actions per minute and 150 per day per account. Sending, editing, deleting, and reacting share this allowance.'))),
      h('div',{class:'settings-row'},h('div',{},h('strong',{},'Only the conversation you’re viewing'),h('p',{},'One channel refreshes at a time. Hidden tabs pause; idle tabs slow down.'))),
      h('div',{class:'settings-row'},h('div',{},h('strong',{},'Small uploads, protected storage'),h('p',{},'PNG, JPEG, WebP, and GIF uploads are capped at 1 MiB each. Larger static images can be resized; animated GIFs stay intact. Default limits are 20 uploads per account per day, 100 per app per day, and 64 MiB of shared upload storage.'))),
      h('div',{class:'settings-row'},h('div',{},h('strong',{},'Same conversations, backup storage'),h('p',{},'Messages are saved in D1 before being acknowledged. If both services reach their limits, sending stops and loaded messages remain visible.'))),
      h('p',{class:'form-hint'},status.resetsAt?`Firestore budget resets around ${new Date(status.resetsAt).toLocaleString()}. Cloudflare has its own daily and storage limits.`:'Firestore’s daily quota resets around midnight Pacific time. Cloudflare has separate limits. Firebase sign-in and email delivery still depend on Firebase.')
    );
  };
  render();dialog.footer.append(button('Got it',closeModal,'secondary'));
  if(state.mode==='live')try{const data=await api('/v1/status');if(dialog.modal.isConnected&&isAppAdmin()){applyStatus(data.status);render();renderStatus();}}catch(error){if(error.code==='app_admin_required'){state.capabilities={appAdmin:false};applyStatus(state.status);if(dialog.modal.isConnected)closeModal();renderRail();renderSidebar();return;}if(dialog.modal.isConnected)body.append(h('p',{class:'modal-error'},`Could not refresh usage: ${error.message}`));}
}

function showSetupGuide(){
  const dialog=openModal('From your tab to your people.','The download includes a complete step-by-step setup guide. Here’s the route.',true);
  const step=(number,title,text)=>h('div',{class:'guide-step'},h('span',{class:'step-number'},number),h('div',{},h('strong',{},title),h('p',{},text)));
  dialog.body.append(h('div',{class:'guide-steps'},
    step('1','Create your Firebase project','Keep the Spark plan. Enable Email/Password and Email link in Authentication, set the password policy, add your GitHub Pages domain, and create a Standard Firestore database.'),
    step('2','Deploy the Cloudflare Worker and D1 database','The included backend checks account tokens, protects private channels, enforces shared quotas, and keeps the fallback message copy. Follow the commands in the supplied setup guide.'),
    step('3','Add your public settings','Put your Firebase web configuration and deployed Worker URL in web/config.js. Set the Worker’s PUBLIC_APP_URL to your full Pages address for recovery links. Service-account private keys belong only in Worker secrets.'),
    step('4','Upload the web folder to GitHub Pages','Upload the contents of web to your Pages publishing folder. Open the site, create your account, verify your email, and invite your friends.')
  ),h('div',{class:'notice'},'GitHub Pages serves the app’s files. Firebase provides accounts and the Firestore message mirror. Cloudflare provides the trusted quota guard and backup. All have finite free allowances.'));
  dialog.footer.append(button('Explore the demo',()=>{closeModal();startDemo();},'','arrow'));
}

function showDemoTips(){
  const dialog=openModal('Welcome to your orbit.','Everything here runs locally in this tab. Try the full feature set.');
  const steps=h('div',{class:'guide-steps'});
  for(const [number,title,text]of [
    ['1','Make a conversation','Send a message, upload an image or GIF, or attach a video link. React, edit, or right-click for more actions.'],
    ['2','Find your people','Open the G icon for friends, direct messages, and group chats. Accept Alex’s request, send one to @sam, or create a group.'],
    ['3','Shape your server','Open the server menu for banners, roles, channel permissions, moderation, and the ban list.'],
    ['4','Make it yours','Click an avatar to open a profile. In your settings, add a banner, choose a profile effect, or build a custom theme.'],
  ])steps.append(h('div',{class:'guide-step'},h('span',{class:'step-number'},number),h('div',{},h('strong',{},title),h('p',{},text))));
  dialog.body.append(steps,h('div',{class:'notice'},'Sample members are not real people. Demo messages, friends, invites, roles, and profile changes disappear on reload. Your chosen theme is saved on this device.'));dialog.footer.append(button('Let’s explore',closeModal));
}
function showAbout(){
  const dialog=openModal('Your squad’s new home base.','GambCord is independent community chat software.');
  dialog.body.append(h('div',{style:{display:'flex',alignItems:'center',gap:'15px',marginBottom:'22px'}},h('img',{src:'./assets/gambcord.svg',width:50,height:50,alt:''}),h('div',{},h('strong',{},'GambCord'),h('p',{class:'caption',style:{margin:'3px 0 0'}},`Version ${APP_VERSION}`))),h('p',{class:'caption',style:{lineHeight:'1.9'}},'Community channels, friends, private group chats, image and GIF uploads, linked video embeds, reactions, custom themes, and expressive player profiles. Click a dedicated server voice channel to join, or use Call in a DM or group. Turn on your microphone, camera, or screen sharing when you’re ready. Calls support up to 6 people in a server or group, or 2 in a direct message. Group chats support 10 members. Block or unfriend from a profile’s actions; moderators can mute server voice, time out, kick, or ban members according to their role hierarchy. Use Home’s refresh button to discover new conversations and requests. Online presence is not tracked.'),h('div',{class:'notice neutral'},'Messages are encrypted in transit. They are not end-to-end encrypted; the operator of your GambCord backend can access stored messages. GambCord is not affiliated with Discord.'));dialog.footer.append(button('Done',closeModal,'secondary'));
}

async function copyText(text){
  try{await navigator.clipboard.writeText(text);toast('Copied to clipboard.');}
  catch{
    const dialog=openModal('Copy this text.','Your browser did not allow automatic clipboard access.');
    const field=h('textarea',{value:text,readonly:true,style:{width:'100%',minHeight:'100px',background:'var(--rail)',color:'var(--text)',border:'1px solid var(--border)',borderRadius:'8px',padding:'12px'}});
    dialog.body.append(field);dialog.footer.append(button('Done',closeModal,'secondary'));field.focus();field.select();
  }
}

function exitDemo(){
  clearLocalSession();if(configured&&state.firebaseUser){if(state.firebaseUser.emailVerified)bootLive();else renderVerification();}else renderLanding();
}


/* Social features refresh on explicit navigation, never on a background timer. */
function applyFriends(data){state.friends=data.friends||[];state.incoming=data.incoming||[];state.outgoing=data.outgoing||[];state.friendsLoaded=true;for(const user of [...state.friends,...state.incoming,...state.outgoing])state.profileCache.set(user.id,user);}
function relationshipTo(userId){if(userId===state.user?.id)return 'self';if(isBlocked(userId))return 'blocked';if(state.friends.some(u=>u.id===userId))return 'friends';if(state.incoming.some(u=>u.id===userId))return 'incoming';if(state.outgoing.some(u=>u.id===userId))return 'outgoing';return 'none';}
function renderFriends(){
  const main=$('#main-region');if(!main)return;
  const header=h('header',{class:'channel-header'},iconButton('menu','Open navigation',()=>toggleSidebar(true),'mobile-menu'),icon('users',21),h('h2',{},'Friends'),h('span',{class:'header-separator'}),h('span',{class:'channel-description'},'Good teammates are one message away.'),h('div',{class:'header-actions'},iconButton('refresh','Refresh friends and conversations',selectHome),iconButton('users','Create a group chat',showCreateGroup),iconButton('plus','New direct message',showNewDm)));
  const content=h('section',{class:'friends-main','aria-label':'Friends'}),welcome=h('div',{class:'friends-welcome'},h('div',{},h('div',{class:'eyebrow'},'YOUR PARTY STARTS HERE'),h('h1',{},'Your squad, on standby.'),h('p',{},'Send a message, regroup after a match, or get everyone in voice.')),h('div',{class:'friend-orbit'},h('img',{src:'./assets/gambcord.svg',alt:''})));
  const tabs=h('div',{class:'tab-bar',role:'tablist','aria-label':'Friends filters'});for(const [tab,label,count]of[['all','All friends',state.friends.length],['pending','Pending',state.incoming.length+state.outgoing.length],['blocked','Blocked',state.blocked.length],['add','Add friend',0]])tabs.append(h('button',{class:`tab-button ${state.friendsTab===tab?'active':''}`,type:'button',role:'tab','aria-selected':String(state.friendsTab===tab),onclick:()=>{state.friendsTab=tab;renderFriends();}},tab==='add'&&icon('userPlus',13),label,count>0&&h('span',{class:'badge'},count)));
  content.append(welcome,h('button',{class:'queue-home-promo',onclick:selectMinecraftQueue},h('span',{class:'queue-home-icon'},icon('gamepad',23)),h('span',{},h('strong',{},'Your next Minecraft teammate is out there.'),h('small',{},'Join the queue · Voice, text, and a fresh adventure')),h('span',{class:'queue-home-action'},'Find your duo',icon('arrow',16))),h('div',{class:'friends-toolbar'},tabs,button('Start a message',showNewDm,'small secondary','chat')));
  if(state.metadataLoading)content.append(h('p',{class:'caption',style:{marginTop:'17px'}},'Refreshing your orbit…'));
  if(state.friendsTab==='blocked'){if(!state.blocked.length)content.append(friendsEmpty('No blocked accounts','People you block will appear here.','ban'));else for(const user of state.blocked)content.append(friendRow(user,'blocked'));}
  else if(state.friendsTab==='add')content.append(friendAddPanel());
  else if(state.friendsTab==='pending'){
    if(!state.incoming.length&&!state.outgoing.length)content.append(friendsEmpty('All caught up.','When a friend sends a request, you’ll find it here.','check'));
    if(state.incoming.length){content.append(h('div',{class:'friends-section-label'},`Incoming requests — ${state.incoming.length}`));for(const user of state.incoming)content.append(friendRow(user,'incoming'));}
    if(state.outgoing.length){content.append(h('div',{class:'friends-section-label'},`Sent requests — ${state.outgoing.length}`));for(const user of state.outgoing)content.append(friendRow(user,'outgoing'));}
  }else{content.append(h('div',{class:'friends-section-label'},`Your friends — ${state.friends.length}`,h('span',{},'Membership, not live presence')));if(!state.friends.length)content.append(friendsEmpty('Your orbit starts with a hello.','Add a friend with their exact handle, or invite someone to your server.','users'));for(const user of state.friends)content.append(friendRow(user,'friends'));}
  main.replaceChildren(header);if(state.mode==='demo')main.append(demoBanner());main.append(content);
}
function friendsEmpty(title,text,iconName){return h('div',{class:'friends-empty'},icon(iconName,34),h('h3',{},title),h('p',{},text));}
function friendRow(user,relationship){
  const actions=h('div',{class:'friend-actions'});
  if(relationship==='incoming')actions.append(iconButton('check',`Accept ${user.displayName}’s friend request`,()=>friendAction(user,'accept')),iconButton('close',`Decline ${user.displayName}’s friend request`,()=>friendAction(user,'decline')));
  else if(relationship==='blocked')actions.append(button('Unblock',()=>setBlocked(user,false),'small secondary'));
  else if(relationship==='outgoing')actions.append(button('Cancel request',()=>friendAction(user,'cancel'),'small secondary'));
  else actions.append(iconButton('chat',`Message ${user.displayName}`,()=>openDmWith(user)));
  actions.append(iconButton('more',`Friend options for ${user.displayName}`,event=>userMenu(event,user)));
  return h('div',{class:'friend-row',oncontextmenu:event=>{event.preventDefault();userMenu(event,user);}},profileAvatar(user),h('div',{class:'friend-info'},h('strong',{},user.displayName),h('p',{},`@${user.handle} · ${relationship==='incoming'?'Wants to join your orbit':relationship==='outgoing'?'Waiting for a response':relationship==='blocked'?'Blocked account':user.bio||'In your orbit'}`)),actions);
}
function friendAddPanel(){
  const input=h('input',{id:'friend-handle',placeholder:'Enter an exact handle, e.g. sam',required:true,minlength:3,maxlength:25,autocomplete:'off','aria-label':'Friend’s handle'}),submit=h('button',{class:'button small',type:'submit'},'Send friend request');
  const form=h('form',{class:'friend-add-panel'},h('h3',{},'Make a new connection.'),h('p',{},'Add a friend with their exact GambCord handle. They’ll need to accept before appearing in your friends list.'),h('div',{class:'friend-add-field'},input,submit),h('p',{class:'form-hint'},state.mode==='demo'?'Try @sam in the demo. @alex has already sent you a request.':'Ask your friend for the handle shown on their profile.'));
  const status=h('p',{class:'caption',role:'status'});form.append(status);
  form.addEventListener('submit',async event=>{event.preventDefault();submit.disabled=true;status.textContent='';try{const data=await requestFriend(input.value);status.className='inline-success';status.textContent=data.relationship==='incoming'?'This person already sent you a request. Open Pending to accept it.':data.relationship==='friends'?'You’re already friends.':'Friend request sent. A good conversation is one step closer.';input.value='';renderSidebar();}catch(error){status.className='modal-error';status.textContent=error.message;}finally{submit.disabled=false;}});return form;
}
async function requestFriend(handle,userId=null){
  const value=handle.trim().replace(/^@/,'').toLowerCase();let data;
  if(state.mode==='demo'){const profile=state.demoUsers.find(u=>userId?u.id===userId:u.handle===value);if(!profile)throw new Error('No demo user has that handle. Try sam, alex, milo, or ivy.');if(profile.id===state.user.id)throw new Error('Your orbit needs someone other than yourself.');const relationship=relationshipTo(profile.id);if(relationship==='blocked')throw new Error('Unblock this person before adding them as a friend.');if(relationship==='none')state.outgoing.push(profile);data={profile,relationship:relationship==='none'?'outgoing':relationship};}
  else{data=await api('/v1/friends',{method:'POST',body:userId?{userId}:{handle:value}});if(data.relationship==='outgoing'&&!state.outgoing.some(u=>u.id===data.profile.id))state.outgoing.push(data.profile);if(data.relationship==='incoming'&&!state.incoming.some(u=>u.id===data.profile.id))state.incoming.push(data.profile);if(data.relationship==='friends'&&!state.friends.some(u=>u.id===data.profile.id))state.friends.push(data.profile);}
  state.profileCache.set(data.profile.id,data.profile);return data;
}
async function friendAction(user,action){
  try{if(state.mode==='live')await api(`/v1/friends/${encodeURIComponent(user.id)}`,{method:'POST',body:{action}});
    state.incoming=state.incoming.filter(u=>u.id!==user.id);state.outgoing=state.outgoing.filter(u=>u.id!==user.id);if(action==='accept'){if(!state.friends.some(u=>u.id===user.id))state.friends.push(user);}else if(action==='remove')state.friends=state.friends.filter(u=>u.id!==user.id);
    renderSidebar();if(!state.serverId&&!state.channelId)renderMain();toast(action==='accept'?`${user.displayName} is now in your orbit.`:action==='remove'?'Friend removed.':action==='cancel'?'Friend request cancelled.':'Friend request declined.');
    if(activeProfile?.userId===user.id)showProfile(user,false,activeProfile.anchor);
  }catch(error){toast(error.message,true);}
}
async function openDmWith(user){
  if(isBlocked(user.id)){toast('Unblock this person before starting a direct conversation.',true);return;}
  try{let data;
    if(state.mode==='demo'){const existing=state.dms.find(dm=>dm.other.id===user.id),channel=existing?state.channels.find(c=>c.id===existing.id):{id:'demo-dm-'+uuid(),serverId:null,name:user.displayName,description:`Your conversation with ${user.displayName}`,kind:'dm'};data={channel,other:user};if(!state.demoMessages.has(channel.id)){state.demoMessages.set(channel.id,[]);state.demoRevisions.set(channel.id,0);}}
    else data=await api('/v1/dms',{method:'POST',body:{handle:user.handle}});
    if(!state.dms.some(dm=>dm.id===data.channel.id))state.dms.push({id:data.channel.id,other:data.other});if(!state.channels.some(c=>c.id===data.channel.id))state.channels.push(data.channel);closeProfile(false);closeModal();await selectChannel(data.channel.id);
  }catch(error){toast(error.message,true);}
}

function applyGroup(data){
  const group=data.group||data;if(!group?.id)return;
  const value={...group,members:data.members||group.members||[]};value.memberCount=group.memberCount??value.members.length;
  const index=state.groups.findIndex(item=>item.id===value.id);if(index<0)state.groups.push(value);else state.groups[index]=value;
  const channel=data.channel||{id:value.id,serverId:null,kind:'group',name:value.name,description:'Your private group chat.'};
  const ci=state.channels.findIndex(item=>item.id===channel.id);if(ci<0)state.channels.push(channel);else state.channels[ci]={...state.channels[ci],...channel};
  for(const member of value.members)state.profileCache.set(member.id,member);
}
async function ensureFriends(){if(state.mode==='live'&&!state.friendsLoaded)applyFriends(await api('/v1/friends'));}
function friendChecklist(parent,excluded=[]){
  const picks=new Set(),available=state.friends.filter(user=>!excluded.includes(user.id)&&!isBlocked(user.id));
  const list=h('div',{class:'friend-checklist'});
  if(!available.length)list.append(h('p',{class:'caption'},'No eligible friends to add. Accept a friend request first.'));
  for(const user of available){const check=h('input',{type:'checkbox','aria-label':`Add ${user.displayName}`,onchange:event=>{if(event.target.checked)picks.add(user.id);else picks.delete(user.id);}});list.append(h('label',{class:'friend-check-row'},check,avatar(user,'small'),h('span',{},h('strong',{},user.displayName),h('small',{},`@${user.handle}`))));}
  parent.append(list);return picks;
}
async function showCreateGroup(){
  try{await ensureFriends();}catch(error){toast(error.message,true);return;}
  const dialog=openModal('Create a group chat','Choose friends for a private conversation. Groups support up to 10 members, including you.');
  const name=inputField('group-name','Group name','The squad',{minlength:1,maxlength:48,required:true});dialog.body.append(name.wrap);
  const picks=friendChecklist(dialog.body);
  dialog.submit('Create group',async()=>{
    if(!name.input.reportValidity())return false;if(!picks.size)throw new Error('Choose at least one friend.');if(picks.size>9)throw new Error('Choose up to 9 friends.');
    let data;
    if(state.mode==='demo'){
      if(state.groups.length>=20||state.groups.filter(group=>group.ownerId===state.user.id).length>=5)throw new Error('You reached the group limit.');
      const id='demo-group-'+uuid(),members=[state.user,...state.friends.filter(user=>picks.has(user.id))];data={group:{id,name:name.input.value.trim(),ownerId:state.user.id,members,memberCount:members.length}};state.demoMessages.set(id,[]);state.demoRevisions.set(id,0);
    }else data=await api('/v1/groups',{method:'POST',body:{name:name.input.value.trim(),friendIds:[...picks]}});
    applyGroup(data);closeModal();await selectChannel((data.group||data).id);toast('Your group is ready.');
  });
}
async function showGroupSettings(){
  let group=currentGroup();if(!group)return;const id=group.id;
  if(state.mode==='live')try{applyGroup(await api(`/v1/groups/${encodeURIComponent(id)}`));group=currentGroup(id);}catch(error){toast(error.message,true);return;}
  const owner=group.ownerId===state.user.id,dialog=openModal(group.name,`${group.memberCount||group.members.length}/10 members · ${owner?'You manage this group':'Private group conversation'}`);
  if(owner){const name=inputField('group-name','Group name','The squad',{value:group.name,maxlength:48,minlength:1,required:true});dialog.body.append(name.wrap,button('Save name',async()=>{try{if(!name.input.reportValidity())return;if(state.mode==='demo'){group.name=name.input.value.trim();const channel=state.channels.find(c=>c.id===id);if(channel)channel.name=group.name;}else applyGroup(await api(`/v1/groups/${encodeURIComponent(id)}`,{method:'PATCH',body:{name:name.input.value.trim()}}));renderSidebar();renderMain();toast('Group name saved.');}catch(error){toast(error.message,true);}},'small secondary'));
    dialog.body.append(button('Add friends',()=>showAddGroupFriends(id),'small','userPlus'));}
  const roster=h('div',{class:'group-manage-roster'});
  for(const member of group.members||[])roster.append(h('div',{class:'group-manage-member'},profileAvatar(member,'small'),h('div',{},h('strong',{},member.displayName),h('small',{},member.id===group.ownerId?'Group owner':`@${member.handle}`)),owner&&member.id!==state.user.id&&button('Remove',()=>removeGroupMember(id,member.id),'small ghost')));
  dialog.body.append(roster,h('p',{class:'caption'},'The group owner can add accepted friends or remove members. Leaving as owner transfers ownership to a remaining member.'));
  dialog.footer.append(button('Leave group',()=>removeGroupMember(id,state.user.id),'danger'),button('Done',closeModal,'secondary'));
}
async function showAddGroupFriends(id){
  try{await ensureFriends();}catch(error){toast(error.message,true);return;}const group=currentGroup(id);if(!group||group.ownerId!==state.user.id)return;
  const dialog=openModal('Add friends to group',`${group.name} · ${10-group.members.length} places available`),picks=friendChecklist(dialog.body,group.members.map(user=>user.id));
  dialog.submit('Add selected friends',async()=>{
    if(!picks.size)throw new Error('Choose at least one friend.');if(group.members.length+picks.size>10)throw new Error('A group can have at most 10 members.');
    if(state.mode==='demo'){group.members.push(...state.friends.filter(user=>picks.has(user.id)));group.memberCount=group.members.length;}
    else applyGroup(await api(`/v1/groups/${encodeURIComponent(id)}/members`,{method:'POST',body:{userIds:[...picks]}}));
    renderSidebar();renderMain();toast('Friends added to the group.');
  });
}
async function removeGroupMember(id,userId){
  const group=currentGroup(id);if(!group)return;
  try{
    if(state.mode==='live'){const result=await api(`/v1/groups/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`,{method:'DELETE'});if(userId!==state.user.id&&result.group)applyGroup(result);else if(userId!==state.user.id)applyGroup(await api(`/v1/groups/${encodeURIComponent(id)}`));}
    else{group.members=group.members.filter(user=>user.id!==userId);group.memberCount=group.members.length;if(userId===group.ownerId)group.ownerId=group.members[0]?.id;}
    if(userId===state.user.id){if(voiceSnapshot.channelId===id)voiceSession?.leave();state.groups=state.groups.filter(item=>item.id!==id);state.channels=state.channels.filter(item=>item.id!==id);state.views.delete(id);state.drafts.delete(id);state.mediaDrafts.delete(id);clearImageResources(false);closeModal();await selectHome();toast('You left the group.');}
    else{renderSidebar();renderMain();closeModal();showGroupSettings();toast('Member removed.');}
  }catch(error){toast(error.message,true);}
}
function showBlockConfirmation(user){
  const dialog=openModal(`Block ${user.displayName}?`,'This removes your friendship, stops direct contact and group invitations, and hides their messages from your view. Shared servers are not removed.');
  dialog.body.append(h('p',{class:'caption'},'Their media connection is also suppressed in your call. You can unblock them from Friends → Blocked; unblocking does not restore the friendship.'));
  dialog.submit('Block person',()=>setBlocked(user,true),undefined,true);
}
async function setBlocked(user,blocked){
  try{
    if(state.mode==='demo'){state.blocked=state.blocked.filter(item=>item.id!==user.id);if(blocked)state.blocked.push(user);state.privacyRevision++;}
    else{const data=await api(blocked?'/v1/blocks':`/v1/blocks/${encodeURIComponent(user.id)}`,{method:blocked?'POST':'DELETE',...(blocked?{body:{userId:user.id}}:{})});state.blocked=data.blocked||[];state.privacyRevision=data.privacyRevision??state.privacyRevision+1;}
    if(blocked){state.friends=state.friends.filter(item=>item.id!==user.id);state.incoming=state.incoming.filter(item=>item.id!==user.id);state.outgoing=state.outgoing.filter(item=>item.id!==user.id);}
    voiceSession?.setBlockedUsers?.(state.blocked.map(item=>item.id));
    if(blocked&&state.dms.some(dm=>dm.id===voiceSnapshot.channelId&&dm.other.id===user.id))voiceSession?.leave();
    if(blocked&&minecraftSnapshot.match?.peer.id===user.id){stopMinecraftQueue();state.homeView='queue';}
    state.views.clear();clearImageResources(false);
    for(const dm of state.dms)if(dm.other.id===user.id){state.drafts.delete(dm.id);removeDraftAttachment(dm.id);state.sendPending.delete(dm.id);}
    closeProfile(false);renderSidebar();renderMain();if(state.channelId&&currentChannel()?.kind!=='voice')await loadMessages();
    toast(blocked?'Person blocked. You can manage blocked accounts in Friends.':'Person unblocked. Rejoin an active call to refresh peer connections.');
  }catch(error){toast(error.message,true);return false;}
}
function renderVoiceChannel(channel,main){
  const joined=voiceSnapshot.channelId===channel.id&&['joining','connected'].includes(voiceSnapshot.status);
  main.replaceChildren(h('header',{class:'channel-header'},iconButton('menu','Open navigation',()=>toggleSidebar(true),'mobile-menu'),icon('headphones',23),h('h2',{},channel.name),h('span',{class:'channel-description'},channel.description||'A dedicated room for your squad'),h('div',{class:'header-actions'},iconButton('more','Voice channel options',event=>channelMenu(event,channel)))));
  if(state.mode==='demo')main.append(demoBanner());
  main.append(h('section',{class:'voice-channel-home'},h('div',{class:'voice-channel-mark'},icon('headphones',44)),h('span',{class:'eyebrow'},'VOICE CHANNEL'),h('h1',{},channel.name),h('p',{},channel.description||'Join your squad for microphone chat, camera, and screen sharing.'),h('div',{class:'voice-channel-features'},h('span',{},icon('mic',15),'Voice'),h('span',{},icon('camera',15),'Camera'),h('span',{},icon('screen',15),'Screen share')),voiceJoinButton(channel),h('p',{class:'caption'},state.mode==='demo'?'The local demo does not connect calls. Configure the backend to use this channel.':joined?'Your live call controls are in the dock. Your microphone starts muted.':'Up to 6 people. Your microphone and camera start off.')));
  const people=h('section',{class:'voice-channel-people','aria-label':'People in this voice channel'},h('h2',{},'In voice',h('span',{class:'voice-channel-count','data-voice-count':channel.id},'…')),h('div',{'data-presence-channel':channel.id,'data-presence-view':'room'}));
  $('.voice-channel-home',main)?.append(people);renderVoicePresenceViews();
}

/* Compact, nonmodal profile cards. Dismissal invalidates pending profile reads. */
let activeProfile=null;
function profileFocusTarget(userId,...candidates){
  const focusable='button:not([disabled]),a[href],input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';
  const avatars=[...document.querySelectorAll('[data-profile-id]')].filter(node=>node.dataset.profileId===userId);
  for(const candidate of [...candidates,...avatars,$('#message-input'),$('.friends-toolbar [aria-selected="true"]'),$('.channel-header button'),$('.rail-home')]){
    if(!candidate?.isConnected||candidate===document.body||candidate===document.documentElement||candidate.closest?.('.profile-popout,.context-menu,.modal'))continue;
    const target=candidate.matches?.(focusable)?candidate:candidate.querySelector?.(focusable);
    if(target)return target;
  }
  return null;
}
function profileFocusedAction(node){const focused=document.activeElement;return {inside:node.contains(focused),key:focused?.dataset?.profileFocus||null};}
function focusProfileAction(node,key){const target=key?[...node.querySelectorAll('[data-profile-focus]')].find(item=>item.dataset.profileFocus===key):null;(target||node).focus({preventScroll:true});}
function closeProfile(restoreFocus=true){
  if(!activeProfile)return;
  const {node,returnFocus,userId}=activeProfile;activeProfile=null;node.remove();
  if(restoreFocus)profileFocusTarget(userId,returnFocus)?.focus({preventScroll:true});
}
function positionProfile(){
  if(!activeProfile)return;
  const {node,anchor,anchorRect}=activeProfile;
  const rect=anchor?.isConnected?anchor.getBoundingClientRect():anchorRect;
  if(anchor?.isConnected)activeProfile.anchorRect={left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom};
  const viewportWidth=window.visualViewport?.width||window.innerWidth;
  const viewportHeight=window.visualViewport?.height||window.innerHeight;
  const width=Math.min(326,Math.max(0,viewportWidth-24));
  node.style.width=`${width}px`;node.style.maxHeight=`${Math.max(80,viewportHeight-24)}px`;
  const height=Math.min(node.offsetHeight||460,viewportHeight-24);
  const spaceRight=viewportWidth-rect.right,spaceLeft=rect.left;
  const right=spaceRight>=width+20||spaceRight>spaceLeft;
  const left=Math.max(12,Math.min(right?rect.right+12:rect.left-width-12,viewportWidth-width-12));
  const top=Math.max(12,Math.min(rect.top-16,viewportHeight-height-12));
  node.style.left=`${left}px`;node.style.top=`${top}px`;node.dataset.side=right?'right':'left';
}
async function showProfile(user,fetchFresh=true,anchor=null){
  if(!user?.id)return;
  const previous=activeProfile,sameProfile=previous?.userId===user.id;
  const carriedFocus=previous?profileFocusedAction(previous.node):{inside:false,key:null};
  let chosenAnchor=anchor||contextMenuActionOrigin||contextMenuOrigin||previous?.anchor||document.activeElement;
  if(chosenAnchor?.closest?.('.context-menu'))chosenAnchor=contextMenuActionOrigin||contextMenuOrigin||contextMenuReturn||previous?.anchor||document.activeElement;
  if(previous&&(previous.node.contains(chosenAnchor)||(!chosenAnchor?.isConnected&&sameProfile)))chosenAnchor=previous.anchor;
  const measured=chosenAnchor?.isConnected?chosenAnchor.getBoundingClientRect?.():null;
  const anchorRect=measured?{left:measured.left,right:measured.right,top:measured.top,bottom:measured.bottom}:previous?.anchorRect||{left:window.innerWidth-24,right:window.innerWidth-24,top:90,bottom:90};
  const previousFocus=profileFocusTarget(user.id,chosenAnchor,previous?.returnFocus,contextMenuActionOrigin,contextMenuOrigin,contextMenuReturn,previousModalFocus,document.activeElement);
  closeContextMenu();closeProfile(false);closeModal();
  const profile={...user,...(state.profileCache.get(user.id)||{})},serverId=state.serverId,session=state.session;
  const titleId=`profile-title-${uuid()}`;
  const node=h('section',{class:'profile-popout',role:'dialog','aria-modal':'false','aria-labelledby':titleId,tabindex:-1});
  const token={node,anchor:chosenAnchor,anchorRect,returnFocus:previousFocus,userId:user.id};activeProfile=token;
  document.body.append(node);
  const render=(person,relationship)=>{
    if(activeProfile!==token||!node.isConnected)return;
    const focusedAction=profileFocusedAction(node);
    const actions=h('div',{class:'profile-actions'});
    if(relationship==='self')actions.append(button('Edit profile',showEditProfile,'small','edit'),button('Custom themes',showThemes,'small secondary','palette'));
    else{
      if(relationship!=='blocked')actions.append(button('Message',()=>openDmWith(person),'small','chat'));
      if(relationship==='blocked')actions.append(button('Unblock',()=>setBlocked(person,false),'small secondary','ban'));
      else actions.append(button('Block',()=>showBlockConfirmation(person),'small ghost','ban'));
      if(relationship==='friends')actions.append(button('Unfriend',()=>friendAction(person,'remove'),'small secondary','users'));
      else if(relationship==='incoming')actions.append(button('Accept request',()=>friendAction(person,'accept'),'small secondary','check'),button('Decline',()=>friendAction(person,'decline'),'small secondary'));
      else if(relationship==='outgoing')actions.append(button('Cancel request',()=>friendAction(person,'cancel'),'small secondary'));
      else if(relationship!=='blocked')actions.append(button('Add friend',async event=>{
        const target=event.currentTarget;target.disabled=true;
        try{const result=await requestFriend(person.handle);if(activeProfile===token)render(person,result.relationship);renderSidebar();toast(result.relationship==='incoming'?'This person already sent you a request.':'Friend request sent.');}
        catch(error){toast(error.message,true);if(target.isConnected)target.disabled=false;}
      },'small secondary','userPlus'));
    }
    for(const [index,action]of [...actions.children].entries())action.dataset.profileFocus=`action-${index}`;
    const roles=rolesFor(person,serverId),member=memberFor(person.id,serverId),server=state.servers.find(s=>s.id===serverId);
    const effect=normalizeEffect(person.effect);
    const decoration=createEffectScene(effect,{document,variant:'banner',hasImage:Boolean(person.bannerAssetId||safeImageUrl(person.bannerUrl))});
    const card=h('div',{class:`profile-card profile-style-${effect}`,style:{'--profile-accent':safeColor(person.color)}},
      h('div',{class:'profile-banner'},artworkImage(person.bannerAssetId,{legacy:person.bannerUrl,alt:'Profile banner'}),decoration,h('span',{class:'profile-card-tag'},icon('gamepad',11),'PLAYER CARD')),
      iconButton('close','Close profile',()=>closeProfile(),'profile-close'),
      h('div',{class:'profile-top'},avatar(person,'large',{current:false}),relationship!=='self'&&iconButton('more','Profile actions',event=>userMenu(event,{...person,...member}))),
      h('div',{class:'profile-main'},h('h2',{id:titleId},person.displayName),h('p',{class:'profile-handle'},`@${person.handle}`),
        h('div',{class:'role-chips'},person.id===server?.ownerId&&roleChip({name:'Server owner',color:'#e9be72'}),roles.map(roleChip)),
        h('p',{class:'profile-about'},person.bio||'Ready for the next round.'),actions,
        h('div',{class:'profile-details'},h('div',{class:'eyebrow'},'GAMBCORD MEMBER SINCE'),h('p',{},person.createdAt?new Date(person.createdAt).toLocaleDateString(undefined,{month:'long',year:'numeric'}):'Just joined'),member?.timeoutUntil>Date.now()&&h('p',{class:'timeout-pill'},icon('clock',12),`Timed out until ${new Date(member.timeoutUntil).toLocaleString()}`))
      )
    );
    $('.profile-close',card).dataset.profileFocus='close';const more=$('[aria-label="Profile actions"]',card);if(more)more.dataset.profileFocus='more';
    node.replaceChildren(card);positionProfile();
    if(focusedAction.inside&&focusedAction.key)focusProfileAction(node,focusedAction.key);
  };
  render(profile,relationshipTo(profile.id));
  if(!sameProfile||carriedFocus.inside)focusProfileAction(node,sameProfile?carriedFocus.key:null);
  if(state.mode==='live'&&fetchFresh)try{
    const data=await api(`/v1/profiles/${encodeURIComponent(user.id)}`);
    if(state.session!==session||activeProfile!==token||!node.isConnected)return;
    state.profileCache.set(user.id,data.profile);render(data.profile,data.relationship);
  }catch(error){if(activeProfile===token&&node.isConnected){node.append(h('p',{class:'profile-refresh-error',role:'status'},`Could not refresh profile: ${error.message}`));positionProfile();}}
}
document.addEventListener('pointerdown',event=>{if(activeProfile&&!activeProfile.node.contains(event.target)&&!activeProfile.anchor?.contains?.(event.target)&&!contextMenu?.contains(event.target))closeProfile(false);},true);
document.addEventListener('click',event=>{if(activeProfile&&!activeProfile.node.contains(event.target)&&!activeProfile.anchor?.contains?.(event.target)&&!contextMenu?.contains(event.target))closeProfile(false);},true);
window.addEventListener('resize',positionProfile);
window.visualViewport?.addEventListener('resize',positionProfile);

function validatedImageInput(value){const trimmed=value.trim();if(!trimmed)return '';const url=safeImageUrl(trimmed);if(!url)throw new Error('Use a direct public HTTPS PNG, JPEG, WebP, or GIF image URL. Common image CDN links are also supported.');if(url.length>600)throw new Error('Image links can be up to 600 characters.');return url;}


const THEME_PRESETS={
  cyber:{name:'Cyber Arena',colors:{background:'#0d1421',rail:'#080d16',sidebar:'#101927',panel:'#121e30',accent:'#6ee7f5',text:'#edf4ff',muted:'#94a5bf'}},
  nebula:{name:'Nebula',colors:{background:'#191823',rail:'#111019',sidebar:'#15141f',panel:'#171621',accent:'#a594ff',text:'#eeedf6',muted:'#8d899f'}},
  tide:{name:'Low tide',colors:{background:'#152025',rail:'#0d161b',sidebar:'#101b20',panel:'#131d22',accent:'#69d5bd',text:'#e8f3f1',muted:'#8ba2a3'}},
  rose:{name:'Rosewood',colors:{background:'#231a21',rail:'#180f17',sidebar:'#1d141c',panel:'#20171e',accent:'#eda7bc',text:'#f5eaf0',muted:'#aa8d9e'}},
  midnight:{name:'Midnight',colors:{background:'#11141c',rail:'#090c13',sidebar:'#0d1018',panel:'#10131b',accent:'#8dafff',text:'#e8eefc',muted:'#8794af'}},
  ember:{name:'Soft ember',colors:{background:'#241e1c',rail:'#171210',sidebar:'#1c1614',panel:'#211a18',accent:'#eeb384',text:'#f5eee8',muted:'#a8998e'}},
  daylight:{name:'Daylight',colors:{background:'#f5f3f9',rail:'#e8e4f0',sidebar:'#eeebf5',panel:'#f1eef7',accent:'#7355c4',text:'#272132',muted:'#776e85'}}
};
function mixHex(a,b,weight){const x=parseInt(a.slice(1),16),y=parseInt(b.slice(1),16);let out='#';for(const shift of [16,8,0])out+=Math.round(((x>>shift)&255)*(1-weight)+((y>>shift)&255)*weight).toString(16).padStart(2,'0');return out;}
function validateTheme(data){
  if(!data||typeof data!=='object'||Array.isArray(data)||data.version!==1||!data.colors||typeof data.colors!=='object'||Array.isArray(data.colors))throw new Error('Choose a GambCord theme JSON file with version 1 and a colors object.');
  const keys=['background','rail','sidebar','panel','accent','text','muted'];if(Object.keys(data.colors).some(key=>!keys.includes(key)))throw new Error('Theme files accept only the seven supported colour fields.');
  const colors={};for(const key of keys){if(!/^#[0-9a-f]{6}$/i.test(data.colors[key]||''))throw new Error(`The ${key} colour must be a six-digit hex colour, like #a594ff.`);colors[key]=data.colors[key].toLowerCase();}
  return {version:1,name:typeof data.name==='string'?data.name.slice(0,40):'Custom theme',colors};
}
function applyTheme(themeId=state.theme,custom=state.customTheme,persist=false){
  const theme=themeId==='custom'&&custom?custom:THEME_PRESETS[themeId]||THEME_PRESETS.cyber,c=theme.colors,root=document.documentElement;
  state.theme=themeId==='custom'&&custom?'custom':Object.keys(THEME_PRESETS).find(key=>THEME_PRESETS[key]===theme)||'cyber';
  const light=parseInt(c.background.slice(1,3),16)>180;
  const variables={bg:c.background,rail:c.rail,sidebar:c.sidebar,panel:c.panel,accent:c.accent,text:c.text,muted:c.muted,soft:mixHex(c.text,c.muted,.27),card:mixHex(c.panel,c.text,light?.035:.045),hover:mixHex(c.panel,c.text,light?.07:.08),input:mixHex(c.background,c.text,light?.04:.055),border:mixHex(c.background,c.text,light?.12:.11),'accent-bright':light?c.accent:mixHex(c.accent,c.text,.18),'accent-ink':light?'#ffffff':'#171125','accent-wash':mixHex(c.panel,c.accent,light?.13:.17)};
  for(const [key,value]of Object.entries(variables))root.style.setProperty('--'+key,value);root.style.colorScheme=light?'light':'dark';
  if(persist){savePreference('gambcord-theme',state.theme);if(state.customTheme)savePreference('gambcord-custom-theme',JSON.stringify(state.customTheme));}
}
function showThemes(){
  const dialog=openModal('Build your loadout.','Choose a gaming palette, tune your colours, and control the motion. Appearance is saved on this device.',true),presets=h('div',{class:'theme-presets'});
  const source=state.theme==='custom'&&state.customTheme?state.customTheme:THEME_PRESETS[state.theme]||THEME_PRESETS.cyber;let draft={version:1,name:'My GambCord theme',colors:{...source.colors}};
  const fields=h('div',{class:'field-grid'}),inputs=new Map();
  const markPreset=()=>{for(const item of presets.children)item.classList.toggle('active',item.dataset.theme===state.theme);};
  const updateFields=()=>{for(const [key,pair]of inputs){pair.color.value=draft.colors[key];pair.text.value=draft.colors[key];}};
  for(const [id,preset]of Object.entries(THEME_PRESETS)){const node=h('button',{class:`theme-preset ${state.theme===id?'active':''}`,type:'button','data-theme':id,onclick:()=>{draft={version:1,name:preset.name,colors:{...preset.colors}};applyTheme(id,null,true);updateFields();markPreset();}},h('div',{class:'theme-swatches'},['background','sidebar','accent'].map(key=>h('span',{style:{background:preset.colors[key]}}))),preset.name);presets.append(node);}
  for(const [key,label]of [['background','Chat background'],['accent','Accent colour'],['sidebar','Channel sidebar'],['rail','Server rail'],['panel','Panels & profiles'],['text','Primary text'],['muted','Secondary text']]){
    const color=h('input',{type:'color',value:draft.colors[key],'aria-label':label}),textInput=h('input',{type:'text',value:draft.colors[key],maxlength:7,pattern:'#[0-9a-fA-F]{6}','aria-label':`${label} hex value`});inputs.set(key,{color,text:textInput});
    const change=value=>{if(!/^#[0-9a-f]{6}$/i.test(value))return;draft.colors[key]=value.toLowerCase();state.customTheme=validateTheme(draft);applyTheme('custom',state.customTheme,true);color.value=value;textInput.value=value;markPreset();};color.addEventListener('input',()=>change(color.value));textInput.addEventListener('input',()=>change(textInput.value));
    fields.append(h('div',{class:'field'},h('label',{},label),h('div',{class:'color-input-wrap'},color,textInput)));
  }
  const file=h('input',{type:'file',accept:'.json,application/json',class:'sr-only','aria-label':'Import theme JSON'});
  file.addEventListener('change',async()=>{const selected=file.files?.[0];if(!selected)return;try{if(selected.size>16384)throw new Error('Choose a theme file smaller than 16 KB.');const parsed=validateTheme(JSON.parse(await selected.text()));draft=parsed;state.customTheme=parsed;applyTheme('custom',parsed,true);updateFields();markPreset();toast(`Applied ${parsed.name}.`);}catch(error){toast(error instanceof SyntaxError?'This file is not valid JSON.':error.message,true);}file.value='';});
  dialog.body.append(presets,h('h3',{style:{fontSize:'13px',marginBottom:'15px'}},'Fine-tune your theme'),fields,h('div',{class:'theme-export'},button('Export theme',()=>{const active=state.theme==='custom'?state.customTheme:{version:1,...THEME_PRESETS[state.theme]};downloadText('gambcord-theme.json',JSON.stringify(active,null,2),'application/json');},'small secondary','download'),button('Import theme',()=>file.click(),'small secondary','upload'),button('Reset to Cyber Arena',()=>{state.customTheme=null;draft={version:1,name:'Cyber Arena',colors:{...THEME_PRESETS.cyber.colors}};applyTheme('cyber',null,true);updateFields();markPreset();},'small ghost'),file),h('p',{class:'form-hint'},'Theme files contain only validated hex colours. No scripts, HTML, or custom CSS are imported. Profile effects can be changed in Edit profile.'));
  const motion=h('input',{type:'checkbox',checked:state.reducedMotion,onchange:event=>{state.reducedMotion=event.target.checked;applyMotion();savePreference('gambcord-reduced-motion',String(state.reducedMotion));}});dialog.body.append(h('label',{class:'motion-control'},motion,h('span',{},h('strong',{},'Reduce animations'),h('small',{},'Keep the gaming look with quieter motion. Your device’s reduced-motion preference is always respected.'))));
  dialog.footer.append(button('Done',closeModal));
}
function applyMotion(){document.documentElement.classList.toggle('reduce-motion',state.reducedMotion);}
function downloadText(filename,text,type){const url=URL.createObjectURL(new Blob([text],{type})),link=h('a',{href:url,download:filename});document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}

/* Media metadata is opt-in and permission checked. Plain text links never embed automatically. */
function mediaDescriptor(media){
  if(!media||typeof media!=='object')return null;if(media.kind==='upload'&&typeof media.attachmentId==='string')return {...media};const safe=safeUrl(media.url);if(!safe)return null;const url=new URL(safe),host=url.hostname,path=url.pathname;
  if(media.kind==='gif')return /\.gif$/i.test(path)?{kind:'gif',url:safe}:null;
  if(media.kind==='image')return safeImageUrl(safe)?{kind:'image',url:safeImageUrl(safe)}:null;
  if(!['video','youtube','vimeo'].includes(media.kind))return null;
  if(['youtube.com','www.youtube.com','m.youtube.com','youtu.be','www.youtu.be','www.youtube-nocookie.com','youtube-nocookie.com'].includes(host)){
    const id=host==='youtu.be'||host==='www.youtu.be'?path.match(/^\/([A-Za-z0-9_-]{11})\/?$/)?.[1]:path==='/watch'?url.searchParams.get('v'):path.match(/^\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{11})\/?$/)?.[1];
    if(/^[a-zA-Z0-9_-]{11}$/.test(id||''))return {kind:'youtube',url:`https://www.youtube.com/watch?v=${id}`,embedUrl:`https://www.youtube-nocookie.com/embed/${id}`};return null;
  }
  if(['vimeo.com','www.vimeo.com','player.vimeo.com'].includes(host)){const match=host==='player.vimeo.com'?path.match(/^\/video\/(\d{1,12})\/?$/):path.match(/^\/(\d{1,12})(?:\/([A-Za-z0-9]{6,64}))?\/?$/);if(!match||!/[1-9]/.test(match[1]))return null;const id=match[1],hash=match[2]||url.searchParams.get('h')||'';if(hash&&!/^[A-Za-z0-9]{6,64}$/.test(hash))return null;return {kind:'vimeo',url:`https://vimeo.com/${id}${hash?'/'+hash:''}`,embedUrl:`https://player.vimeo.com/video/${id}${hash?'?h='+hash:''}`};}
  return /\.(mp4|webm)$/i.test(path)?{kind:'video',url:safe}:null;
}
function renderMedia(metadata){
  if(metadata?.kind==='upload')return uploadMedia(metadata);
  const media=mediaDescriptor(metadata);if(!media)return null;
  const kind=media.kind,tenor=kind==='gif'?findTenorGif(media.url):null,container=h('div',{class:'message-media '+(kind==='gif'?'message-media-gif':kind==='image'?'message-media-image':'message-media-video')});
  if(kind==='gif'||kind==='image'){
    const img=h('img',{src:media.url,alt:tenor?.title||(kind==='gif'?'Shared GIF':'Shared image'),loading:'lazy',referrerpolicy:'no-referrer'});
    img.addEventListener('error',()=>{img.replaceWith(h('span',{class:'media-load-error'},'This image could not be loaded. Open the original.'));});container.append(h('a',{class:'message-media-link',href:media.url,target:'_blank',rel:'noopener noreferrer nofollow',referrerpolicy:'no-referrer',title:tenor?'Open GIF · Tenor':kind==='gif'?'Open GIF':'Open image','aria-label':tenor?'Open '+tenor.title+' from Tenor':kind==='gif'?'Open GIF':'Open image'},img));
  }else if(kind==='video')container.append(h('video',{src:media.url,controls:true,preload:'none',playsinline:true,'aria-label':'Shared video'}));
  else{
    const play=h('button',{class:'embed-load',type:'button','aria-label':`Play ${kind==='youtube'?'YouTube':'Vimeo'} video`,onclick:()=>{const frame=h('iframe',{src:media.embedUrl,title:`${kind==='youtube'?'YouTube':'Vimeo'} video embed`,loading:'lazy',allow:'fullscreen; picture-in-picture',allowfullscreen:true,referrerpolicy:'strict-origin-when-cross-origin',sandbox:'allow-scripts allow-same-origin allow-presentation'});play.replaceWith(frame);}},icon('film',31),h('strong',{},`${kind==='youtube'?'YouTube':'Vimeo'} video`),h('span',{},'Click to load this external video'));container.append(play);
  }
  if(kind!=='gif'&&kind!=='image')container.append(h('div',{class:'media-caption'},icon('film',12),'VIDEO',h('a',{href:media.url,target:'_blank',rel:'noopener noreferrer nofollow',referrerpolicy:'no-referrer'},'Open original',icon('arrow',11))));return container;
}
let activeGifPicker=null;
function dismissGifPicker(){closeEmojiPicker(false);if(activeGifPicker)closeModal();}
function showGifPicker(){
  const channelId=state.channelId,session=state.session;
  const available=()=>state.session===session&&state.channelId===channelId&&currentChannel()?.kind!=='voice'&&can('sendMessages')&&can('embedLinks')&&!state.uploading.has(channelId)&&!(currentChannel()?.kind==='dm'&&isBlocked(state.dms.find(dm=>dm.id===channelId)?.other?.id));
  if(!channelId||!available()){toast('Choose a text conversation with media permission and finish any current upload first.',true);return;}
  const dialog=openModal('Choose a GIF','Pick a Tenor GIF, add a caption if you like, then send it to your conversation.',true);
  const picker=createGifPicker({document,cache:state.gifSearchCache,isAvailable:()=>dialog.modal.isConnected&&available(),
    searchTenor:state.mode==='live'?(query,{signal})=>api(`/v1/gifs/tenor?q=${encodeURIComponent(query)}`,{signal}):null,
    onSelect:gif=>{
      if(!dialog.modal.isConnected||!available()){toast('This conversation or account changed. Reopen the GIF picker.',true);return;}
      const known=validateTenorGif(gif);if(!known)return;
      if(state.mediaDrafts.has(channelId))removeDraftAttachment(channelId);
      state.mediaDrafts.set(channelId,{kind:'gif',url:known.url});state.sendPending.delete(channelId);
      closeModal();renderComposer();$('#message-input')?.focus();
    },
    onUpload:()=>{if(!dialog.modal.isConnected||!available()){toast('Reopen the GIF picker in the conversation where you want to send it.',true);return;}closeModal();chooseImage(true);}
  });
  activeGifPicker=picker;dialog.modal.addEventListener('gambcord-modal-close',()=>{picker.dispose();if(activeGifPicker===picker)activeGifPicker=null;},{once:true});
  dialog.body.append(picker);dialog.footer.append(button('Cancel',closeModal,'secondary'));
}
function showMediaPicker(){
  if(!can('embedLinks')){toast('Your roles do not allow media here.',true);return;}const channelId=state.channelId;
  const dialog=openModal('Share a video','Videos use links. The image button uploads files; the GIF button searches Tenor and also supports GIF uploads.');
  const url=inputField('media-url','Video URL','https://www.youtube.com/watch?v=…',{type:'url',required:true,maxlength:600});
  const preview=h('div',{class:'media-preview hidden'});
  const previewButton=button('Preview link',()=>{const media=mediaDescriptor({kind:'video',url:url.input.value.trim()});if(!media){toast('Use a YouTube, Vimeo, MP4, or WebM video link.',true);return;}preview.replaceChildren(renderMedia(media));preview.classList.remove('hidden');},'small secondary','film');
  dialog.body.append(url.wrap,h('p',{class:'form-hint'},'YouTube, Vimeo, and direct HTTPS .mp4 or .webm links are supported.'),previewButton,preview);
  dialog.submit('Attach to message',async()=>{if(state.channelId!==channelId)throw new Error('This conversation changed. Reopen the video picker.');const media=mediaDescriptor({kind:'video',url:url.input.value.trim()});if(!media)throw new Error('Use a supported HTTPS video link. Images and GIFs must use the upload picker.');if(state.mediaDrafts.has(channelId))removeDraftAttachment(channelId);state.mediaDrafts.set(channelId,media);renderComposer();setTimeout(()=>$('#message-input')?.focus(),50);});
}

function showReactionPicker(message,anchor=contextMenuActionOrigin||document.activeElement){
  if(!can('react')||message.deleted||message.channelId!==state.channelId)return;
  const channelId=state.channelId,session=state.session;
  openEmojiPicker(anchor,{mode:'reaction',isAvailable:()=>state.session===session&&state.channelId===channelId&&can('react')&&viewFor(channelId).messages.some(item=>item.id===message.id&&!item.deleted),
    onSelect:emoji=>{
      const current=viewFor(channelId).messages.find(item=>item.id===message.id);if(!current||current.deleted){closeEmojiPicker();return;}
      const existing=(current.reactions||[]).find(reaction=>reaction.emoji===emoji);
      if(!existing&&(current.reactions||[]).length>=8){toast('This message already has 8 reaction types. Choose an existing reaction.',true);return;}
      closeEmojiPicker();reactToMessage(current,emoji,!existing?.me);
    }
  });
}

async function reactToMessage(message,emoji,active){
  if(!can('react')||message.deleted)return;if(Date.now()-state.lastSentAt<2000){toast('Give it a moment — message actions are spaced at least 2 seconds apart.');return;}
  const session=state.session;try{let data;
    if(state.mode==='demo'){const reactions=(message.reactions||[]).map(r=>({...r}));if(active&&!reactions.some(r=>r.emoji===emoji)&&reactions.length>=8)throw new Error('A message can have up to 8 different reaction types. Choose an existing one.');let reaction=reactions.find(r=>r.emoji===emoji);if(!reaction){reaction={emoji,count:0,me:false};reactions.push(reaction);}if(Boolean(reaction.me)!==active){reaction.count=Math.max(0,reaction.count+(active?1:-1));reaction.me=active;}data={reactions:reactions.filter(r=>r.count>0),status:state.status};const items=state.demoMessages.get(message.channelId)||[];const saved=items.find(m=>m.id===message.id);if(saved)saved.reactions=data.reactions;state.demoRevisions.set(message.channelId,(state.demoRevisions.get(message.channelId)||0)+1);}
    else data=await api(`/v1/channels/${encodeURIComponent(message.channelId)}/messages/${encodeURIComponent(message.id)}/reactions`,{method:'POST',body:{emoji,active}});
    if(session!==state.session)return;state.lastSentAt=Date.now();const view=viewFor(message.channelId);view.messages=view.messages.map(m=>m.id===message.id?{...m,reactions:data.reactions}:m);view.revision=-1;if(data.status){applyStatus(data.status);renderStatus();}if(state.channelId===message.channelId)renderMessages(false);
  }catch(error){toast(`${error.message}${error.retryAfter?` Try again in ${Math.ceil(error.retryAfter)} seconds.`:''}`,true);}
}

/* Every context menu also has an explicit button for touch and keyboard use. */
let contextMenu=null,contextMenuReturn=null,contextMenuOrigin=null,contextMenuActionOrigin=null;
function closeContextMenu(){if(contextMenu){contextMenu.remove();contextMenu=null;}if(contextMenuReturn?.isConnected)contextMenuReturn.focus();contextMenuReturn=null;contextMenuOrigin=null;}
function openContextMenu(event,entries){
  closeEmojiPicker(false);
  event?.preventDefault?.();event?.stopPropagation?.();const origin=event?.currentTarget||document.activeElement;closeContextMenu();contextMenuReturn=document.activeElement;contextMenuOrigin=origin;
  const menu=h('div',{class:'context-menu',role:'menu','aria-label':'Actions'});for(const entry of entries){if(!entry)continue;if(entry.separator){menu.append(h('div',{class:'menu-separator',role:'separator'}));continue;}if(entry.heading){menu.append(h('div',{class:'menu-label'},entry.heading));continue;}menu.append(h('button',{type:'button',role:'menuitem',class:entry.danger?'danger':'',disabled:entry.disabled,onclick:()=>{const origin=contextMenuOrigin;closeContextMenu();contextMenuActionOrigin=origin;try{entry.action();}finally{contextMenuActionOrigin=null;}}},h('span',{},entry.label),entry.icon&&icon(entry.icon,15)));}
  document.body.append(menu);contextMenu=menu;const rect=event?.currentTarget?.getBoundingClientRect?.()||{left:20,bottom:70};const x=event?.clientX||rect.left,y=event?.clientY||rect.bottom;menu.style.left=`${Math.max(8,Math.min(x,window.innerWidth-menu.offsetWidth-8))}px`;menu.style.top=`${Math.max(8,Math.min(y,window.innerHeight-menu.offsetHeight-8))}px`;
  const buttons=[...menu.querySelectorAll('button:not([disabled])')];buttons[0]?.focus();menu.addEventListener('keydown',e=>{const index=buttons.indexOf(document.activeElement);if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeContextMenu();}else if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();buttons[(index+(e.key==='ArrowDown'?1:-1)+buttons.length)%buttons.length]?.focus();}else if(e.key==='Home'||e.key==='End'){e.preventDefault();buttons[e.key==='Home'?0:buttons.length-1]?.focus();}else if(e.key==='Tab')closeContextMenu();});
}
function serverMenu(event,server){
  const entries=[{heading:server.name},{label:'Open server',icon:'chat',action:()=>selectServer(server.id)},{label:'Invite people',icon:'userPlus',disabled:!can('createInvites',null,server.id),action:async()=>{if(state.serverId!==server.id)await selectServer(server.id);showInvite();}},{label:`Members · ${server.memberCount??(state.members.get(server.id)||[]).length}`,icon:'users',action:async()=>{if(state.serverId!==server.id)await selectServer(server.id);showServerSettings('members');}},{separator:true},{label:'Server settings',icon:'settings',disabled:!['manageServer','manageRoles','manageChannels','kickMembers','banMembers','timeoutMembers'].some(p=>can(p,null,server.id)),action:async()=>{if(state.serverId!==server.id)await selectServer(server.id);showServerSettings();}},{label:'Copy server ID',icon:'copy',action:()=>copyText(server.id)}];openContextMenu(event,entries);
}
function channelMenu(event,channel){openContextMenu(event,[{heading:`#${channel.name}`},{label:'Open channel',icon:'hash',action:()=>selectChannel(channel.id)},{label:'Channel permissions',icon:'lock',disabled:!can('manageChannels',null,channel.serverId),action:()=>showChannelPermissions(channel)},{separator:true},{label:'Copy channel name',icon:'copy',action:()=>copyText('#'+channel.name)},{label:'Copy channel ID',icon:'link',action:()=>copyText(channel.id)}]);}
function userMenu(event,user){
  if(!user)return;const profileAnchor=event?.currentTarget||document.activeElement,relationship=relationshipTo(user.id),entries=[{heading:user.displayName},{label:'View profile',icon:'star',action:()=>showProfile(user,true,profileAnchor)}];
  if(user.id!==state.user.id){
    if(relationship==='blocked')entries.push({label:'Unblock',icon:'ban',action:()=>setBlocked(user,false)});
    else{
      entries.push({label:'Message',icon:'chat',action:()=>openDmWith(user)});
      if(relationship==='friends')entries.push({label:'Unfriend',icon:'users',action:()=>friendAction(user,'remove')});
      else if(relationship==='incoming')entries.push({label:'Accept friend request',icon:'userPlus',action:()=>friendAction(user,'accept')});
      else if(relationship==='outgoing')entries.push({label:'Cancel friend request',icon:'close',action:()=>friendAction(user,'cancel')});
      else entries.push({label:'Add friend',icon:'userPlus',action:async()=>{try{await requestFriend(user.handle);renderSidebar();toast('Friend request sent.');}catch(error){toast(error.message,true);}}});
      entries.push({label:'Block person',icon:'ban',danger:true,action:()=>showBlockConfirmation(user)});
    }
  }
  const member=memberFor(user.id);
  if(state.serverId&&member){entries.push({separator:true},{heading:'Server actions'},{label:'Manage roles',icon:'shield',disabled:!canManageMember(user,'manageRoles'),action:()=>showMemberRoles(user)},{label:member.voiceMuted?'Remove server voice mute':'Server mute in voice',icon:'micOff',disabled:!canManageMember(user,'timeoutMembers'),action:()=>setServerMute(user,!member.voiceMuted)},{label:isTimedOut(user.id)?'Remove timeout':'Time out member',icon:'clock',disabled:!canManageMember(user,'timeoutMembers'),action:()=>showModeration(user,isTimedOut(user.id)?'untimeout':'timeout')},{label:'Kick from server',icon:'logout',danger:true,disabled:!canManageMember(user,'kickMembers'),action:()=>showModeration(user,'kick')},{label:'Ban from server',icon:'ban',danger:true,disabled:!canManageMember(user,'banMembers'),action:()=>showModeration(user,'ban')});}
  entries.push({separator:true},{label:'Copy handle',icon:'copy',action:()=>copyText('@'+user.handle)});openContextMenu(event,entries);
}
async function setServerMute(user,muted){
  const serverId=state.serverId;if(!serverId||!canManageMember(user,'timeoutMembers',serverId))return;
  try{if(state.mode==='live')await api(`/v1/servers/${encodeURIComponent(serverId)}/members/${encodeURIComponent(user.id)}/voice-mute`,{method:'POST',body:{muted}});const member=memberFor(user.id,serverId);if(member)member.voiceMuted=muted;renderMembers();toast(muted?`${user.displayName} is server muted in voice.`:`${user.displayName} can use their microphone again.`);}catch(error){toast(error.message,true);}
}

function messageMenu(event,message){
  const profileAnchor=event?.currentTarget||document.activeElement,own=message.author?.id===state.user.id,entries=[{heading:'Message actions'}];if(!message.deleted){entries.push({label:'Add reaction',icon:'smile',disabled:!can('react'),action:()=>showReactionPicker(message)},{label:'Copy message',icon:'copy',action:()=>copyText(message.body||message.media?.url||'')});if(own)entries.push({label:'Edit message',icon:'edit',disabled:!can('sendMessages'),action:()=>{const container=[...document.querySelectorAll('[data-message-id]')].find(el=>el.dataset.messageId===message.id)?.querySelector('.message-content');if(container)editMessage(message,container);}});entries.push({label:'View author profile',icon:'star',action:()=>showProfile(message.author,true,profileAnchor)});if(own||can('manageMessages'))entries.push({separator:true},{label:'Delete message',icon:'trash',danger:true,action:()=>deleteMessage(message)});}entries.push({label:'Copy message ID',icon:'link',action:()=>copyText(message.id)});openContextMenu(event,entries);
}
document.addEventListener('pointerdown',event=>{if(contextMenu&&!contextMenu.contains(event.target))closeContextMenu();});
window.addEventListener('resize',()=>closeContextMenu());


/* Roles and moderation are always rechecked by the trusted backend. */
function canEditRole(role,serverId=state.serverId){return can('manageRoles',null,serverId)&&highestRole(state.user?.id,serverId)>Number(role?.position||0);}
function canAssignRoles(user,serverId=state.serverId){return canManageMember(user,'manageRoles',serverId);}
async function inlineAction(buttonEl,callback,errorNode){
  if(buttonEl.disabled)return;buttonEl.disabled=true;if(errorNode){errorNode.textContent='';errorNode.classList.add('hidden');}
  try{await callback();}catch(error){if(errorNode?.isConnected){errorNode.textContent=error.message;errorNode.classList.remove('hidden');}else toast(error.message,true);}finally{if(buttonEl.isConnected)buttonEl.disabled=false;}
}
function showServerSettings(initialTab='overview'){
  const server=currentServer();if(!server)return;const serverId=server.id;
  const dialog=openModal(`${server.name} settings`,'Shape the space. Give people the right roles. Keep the conversation welcoming.',true),tabs=h('div',{class:'management-tabs',role:'tablist','aria-label':'Server settings'}),panel=h('div',{class:'management-content'});
  const available=[['overview','Overview','manageServer'],['roles','Roles','manageRoles'],['channels','Channels','manageChannels'],['members','Members',null],['bans','Bans','banMembers']];
  let selected=available.some(([id,,permission])=>id===initialTab&&(!permission||can(permission,null,serverId)))?initialTab:'members';
  const render=async()=>{
    for(const node of tabs.children){node.classList.toggle('active',node.dataset.tab===selected);node.setAttribute('aria-selected',String(node.dataset.tab===selected));}
    panel.replaceChildren();
    if(selected==='overview')renderServerOverview(panel,serverId,dialog);
    else if(selected==='roles'){
      panel.append(h('div',{class:'management-header'},h('h3',{},'A role for every orbit'),button('Create role',()=>showRoleEditor(null),'small','plus')),h('p',{class:'form-hint'},'Permissions from assigned roles combine. Higher roles can manage lower roles. The owner always has all permissions.'));
      const list=h('div',{class:'management-list'});for(const role of [...(state.roles.get(serverId)||[])].sort((a,b)=>b.position-a.position)){const edit=button('Edit',()=>showRoleEditor(role),'small secondary');edit.disabled=!canEditRole(role,serverId);list.append(h('div',{class:'management-row'},h('span',{class:'role-dot',style:{background:safeColor(role.color)}}),h('div',{},h('strong',{},role.name),h('p',{},role.isEveryone?'The foundation for every member':`${Object.values(role.permissions||{}).filter(Boolean).length} permissions · position ${role.position}`)),edit));}panel.append(list);
    }else if(selected==='channels'){
      panel.append(h('div',{class:'management-header'},h('h3',{},'Every conversation has a place'),button('Create channel',showCreateChannel,'small','plus')),h('p',{class:'form-hint'},'Channel overrides can allow or deny viewing, sending, reactions, and media for each role.'));
      const list=h('div',{class:'management-list'});for(const channel of state.channels.filter(c=>c.serverId===serverId))list.append(h('div',{class:'management-row'},icon('hash',21),h('div',{},h('strong',{},channel.name),h('p',{},channel.description||'Text channel')),button('Permissions',()=>showChannelPermissions(channel),'small secondary','lock')));panel.append(list);
    }else if(selected==='members'){
      const members=state.members.get(serverId)||[];panel.append(h('div',{class:'management-header'},h('h3',{},`${state.servers.find(s=>s.id===serverId)?.memberCount??members.length} members`),button('Refresh',async event=>inlineAction(event.currentTarget,async()=>{await refreshServer(serverId);if(dialog.modal.isConnected)render();},dialog.error),'small secondary','refresh')),h('p',{class:'form-hint'},'Owners and members with equal or higher roles are protected from moderation. A moderator is a member with moderation permissions assigned through a role.'));
      const list=h('div',{class:'management-list'});for(const member of members){const roleButton=button('Roles',()=>showMemberRoles(member),'small secondary');roleButton.disabled=!canAssignRoles(member,serverId);list.append(h('div',{class:'management-row'},profileAvatar(member,'small'),h('div',{},h('strong',{},member.displayName,member.id===server.ownerId?' · Owner':''),h('p',{},`@${member.handle}`,isTimedOut(member.id,serverId)?' · Timed out':''),h('div',{class:'role-chips'},rolesFor(member,serverId).map(roleChip))),h('div',{class:'row-actions'},roleButton,iconButton('more',`Manage ${member.displayName}`,event=>userMenu(event,member)))));}panel.append(list);
    }else if(selected==='bans'){
      panel.append(h('h3',{},'Banned members'),h('p',{class:'form-hint'},'Unbanning allows a person to join again with an invite. It does not restore their membership or roles.'));
      const list=h('div',{class:'management-list'},h('p',{class:'caption'},'Loading ban list…'));panel.append(list);
      try{const data=state.mode==='demo'?{bans:state.demoBans.get(serverId)||[]}:await api(`/v1/servers/${encodeURIComponent(serverId)}/bans`);if(!dialog.modal.isConnected||selected!=='bans')return;list.replaceChildren();if(!data.bans.length)list.append(friendsEmpty('A clear horizon.','No members are banned from this server.','shield'));
        for(const ban of data.bans)list.append(h('div',{class:'management-row'},profileAvatar(ban.user,'small'),h('div',{},h('strong',{},ban.user.displayName),h('p',{},ban.reason||'No reason supplied'),h('p',{},new Date(ban.createdAt).toLocaleDateString())),button('Unban',event=>inlineAction(event.currentTarget,async()=>{if(state.mode==='demo')state.demoBans.set(serverId,(state.demoBans.get(serverId)||[]).filter(item=>item.user.id!==ban.user.id));else await api(`/v1/servers/${encodeURIComponent(serverId)}/bans/${encodeURIComponent(ban.user.id)}`,{method:'DELETE'});toast(`${ban.user.displayName} can join again with an invite.`);if(dialog.modal.isConnected)render();},dialog.error),'small secondary')));
      }catch(error){if(dialog.modal.isConnected)list.replaceChildren(h('p',{class:'modal-error'},error.message));}
    }
  };
  for(const [id,label,permission]of available){const disabled=Boolean(permission&&!can(permission,null,serverId));tabs.append(h('button',{type:'button',class:'tab-button','data-tab':id,role:'tab','aria-selected':'false',disabled,onclick:()=>{selected=id;render();}},label));}
  dialog.body.append(tabs,panel);dialog.footer.append(button('Done',closeModal,'secondary'));render();
}
function renderServerOverview(panel,serverId,dialog){
  const session=state.session,server=state.servers.find(s=>s.id===serverId),preview=h('div',{class:'server-cover-preview'}),name=inputField('edit-server-name','Server name','Your server',{value:server.name,required:true,minlength:2,maxlength:48}),emoji=inputField('edit-server-icon','Fallback icon','✦',{value:server.icon||'✦',required:true,maxlength:8}),colors=colorPicker(server.color);let iconPicker,bannerPicker;
  const updatePreview=()=>{if(!iconPicker||!bannerPicker)return;preview.replaceChildren(artworkImage(bannerPicker.id,{legacy:bannerPicker.legacy,alt:'Server banner preview'})||h('span',{class:'artwork-placeholder'},icon('image',30)),h('div',{class:'server-cover-preview-title'},serverIcon({...server,iconAssetId:iconPicker.id,icon:emoji.input.value}),h('strong',{},name.input.value||'Your server')));};
  iconPicker=makeArtworkPicker({dialog,title:'Server icon',kind:'icon',serverId,initialId:server.iconAssetId,onChange:updatePreview});
  bannerPicker=makeArtworkPicker({dialog,title:'Server banner',kind:'banner',serverId,initialId:server.bannerAssetId,initialUrl:server.bannerUrl,onChange:updatePreview});updatePreview();name.input.addEventListener('input',updatePreview);emoji.input.addEventListener('input',updatePreview);
  const save=button('Save server',event=>inlineAction(event.currentTarget,async()=>{
    if(iconPicker.busy||bannerPicker.busy)throw new Error('Wait for your artwork to finish uploading.');
    if(!name.input.reportValidity()||!emoji.input.reportValidity())return;
    const values={name:name.input.value.trim(),icon:emoji.input.value.trim()||'✦',color:colors.value()};
    if(iconPicker.selected!==undefined)values.iconAssetId=iconPicker.selected;
    if(bannerPicker.selected!==undefined){values.bannerAssetId=bannerPicker.selected;values.bannerUrl='';}
    let updated;if(state.mode==='demo')updated={...server,...values};else updated=(await api(`/v1/servers/${encodeURIComponent(serverId)}`,{method:'PATCH',body:values})).server;
    if(session!==state.session)return;iconPicker.commit();bannerPicker.commit();state.servers=state.servers.map(item=>item.id===serverId?{...item,...updated}:item);renderRail();renderSidebar();renderMain();toast('Your server has a fresh look.');
  },dialog.error),'','check');
  panel.append(preview,h('div',{class:'field-grid'},name.wrap,emoji.wrap),h('div',{class:'artwork-editor-grid'},iconPicker.node,bannerPicker.node),h('p',{class:'form-hint'},'Upload and crop images directly. Your fallback icon is shown when no server icon is selected.'),colors.wrap,h('div',{class:'settings-row'},h('div',{},h('strong',{},'Member count'),h('p',{},`${server.memberCount??(state.members.get(serverId)||[]).length} people in this server`))),h('div',{style:{marginTop:'20px'}},save));
}

function showRoleEditor(role=null){
  const server=currentServer();if(!server||!can('manageRoles',null,server.id))return;if(role&&!canEditRole(role,server.id)){toast('You can only edit roles below your highest role.',true);return;}
  const dialog=openModal(role?`Edit ${role.name}`:'Create a role','Give a role its own colour and precisely the permissions it needs.',true),name=inputField('role-name','Role name','e.g. Moderator',{value:role?.name||'',required:true,minlength:1,maxlength:32,disabled:role?.isEveryone}),position=inputField('role-position','Hierarchy position','10',{value:role?.position??10,type:'number',required:true,min:role?.isEveryone?0:1,max:99,disabled:role?.isEveryone}),colors=colorPicker(role?.color||AVATAR_COLORS[0]);
  const grid=h('div',{class:'permission-grid'}),checks=new Map(),mine=permissionsFor(null,server.id);
  for(const [key,label]of Object.entries(PERMISSIONS)){const input=h('input',{type:'checkbox',checked:Boolean(role?.permissions?.[key]),disabled:server.ownerId!==state.user.id&&!mine[key]});checks.set(key,input);grid.append(h('label',{class:'permission-toggle'},input,label));}
  dialog.body.append(h('div',{class:'field-grid'},name.wrap,position.wrap),h('p',{class:'form-hint'},'Higher positions outrank lower ones. @everyone stays at 0. A role manager can only edit lower roles and grant permissions they already have.'),colors.wrap,h('h3',{style:{fontSize:'13px',marginBottom:'0'}},'Permissions'),grid);
  if(!role){const preset=button('Use moderator preset',()=>{for(const [key,input]of checks)if(!input.disabled)input.checked=['viewChannel','sendMessages','react','embedLinks','manageMessages','kickMembers','banMembers','timeoutMembers','createInvites'].includes(key);if(!name.input.value)name.input.value='Moderator';},'small secondary','shield');dialog.body.append(preset);}
  if(role&&!role.isEveryone)dialog.body.append(button('Delete role',()=>showDeleteRole(role),'small ghost danger-text','trash'));
  dialog.submit(role?'Save role':'Create role',async()=>{
    const values={name:role?.isEveryone?'@everyone':name.input.value.trim(),color:colors.value(),position:role?.isEveryone?0:Number(position.input.value),permissions:Object.fromEntries([...checks].map(([key,input])=>[key,input.checked]))};
    if(!Number.isInteger(values.position)||values.position<0||values.position>99)throw new Error('Choose a whole-number position from 1 to 99 (or 0 for @everyone).');
    if(server.ownerId!==state.user.id&&values.position>=highestRole(state.user.id))throw new Error('The role must stay below your highest role.');let updated;
    if(state.mode==='demo'){if(!role&&(state.roles.get(server.id)||[]).length>=20)throw new Error('This server has reached its 20-role limit.');updated={...values,id:role?.id||'demo-role-'+uuid(),serverId:server.id,isEveryone:Boolean(role?.isEveryone)};const roles=state.roles.get(server.id)||[];state.roles.set(server.id,role?roles.map(r=>r.id===role.id?updated:r):[...roles,updated]);}
    else updated=(await api(`/v1/servers/${encodeURIComponent(server.id)}/roles${role?'/'+encodeURIComponent(role.id):''}`,{method:role?'PATCH':'POST',body:values})).role;
    if(state.mode==='live')await refreshServer(server.id);else{recalculateDemoRolePositions(server.id);renderSidebar();renderMembers();renderMessages(false);}toast(`${updated.name} is ready.`);
  });
}
function showDeleteRole(role){
  if(!canEditRole(role)||role.isEveryone)return;const serverId=state.serverId,dialog=openModal(`Delete ${role.name}?`,'The role will be removed from members and channel overrides. This cannot be undone.');
  dialog.submit('Delete role',async()=>{if(state.mode==='demo'){state.roles.set(serverId,(state.roles.get(serverId)||[]).filter(r=>r.id!==role.id));state.members.set(serverId,(state.members.get(serverId)||[]).map(m=>({...m,roleIds:(m.roleIds||[]).filter(id=>id!==role.id)})));for(const [id,overrides]of state.overrides)state.overrides.set(id,overrides.filter(o=>o.roleId!==role.id));recalculateDemoRolePositions(serverId);renderSidebar();renderMembers();renderMessages(false);}else{await api(`/v1/servers/${encodeURIComponent(serverId)}/roles/${encodeURIComponent(role.id)}`,{method:'DELETE'});await refreshServer(serverId);}toast('Role deleted.');},undefined,true);
}
function recalculateDemoRolePositions(serverId){state.members.set(serverId,(state.members.get(serverId)||[]).map(member=>({...member,highestRolePosition:Math.max(0,...(state.roles.get(serverId)||[]).filter(r=>(member.roleIds||[]).includes(r.id)).map(r=>r.position))})));}
function showMemberRoles(user){
  const server=currentServer();if(!server||!canAssignRoles(user,server.id)){toast('You cannot manage this member’s roles.',true);return;}const member=memberFor(user.id)||user,dialog=openModal(`Roles for ${user.displayName}`,'Assign roles to combine their permissions. Channel overrides can refine access.'),list=h('div',{class:'member-role-list'}),checks=new Map();
  for(const role of [...(state.roles.get(server.id)||[])].sort((a,b)=>b.position-a.position)){if(role.isEveryone)continue;const input=h('input',{type:'checkbox',checked:(member.roleIds||[]).includes(role.id),disabled:!canEditRole(role,server.id)});checks.set(role.id,input);list.append(h('label',{class:'permission-toggle'},input,roleChip(role),h('span',{class:'role-order',style:{marginLeft:'auto'}},`Position ${role.position}`)));}
  if(!checks.size)list.append(h('p',{class:'caption'},'Create a role in Server settings → Roles first.'));dialog.body.append(list,h('div',{class:'notice neutral'},'To add a moderator, assign a role with permissions such as Manage messages, Time out members, Kick members, and Ban members.'));
  dialog.submit('Save member roles',async()=>{const roleIds=[...checks].filter(([,input])=>input.checked).map(([id])=>id);if(roleIds.length>10)throw new Error('A member can have up to 10 assigned roles.');
    if(state.mode==='demo'){state.members.set(server.id,(state.members.get(server.id)||[]).map(m=>m.id===user.id?{...m,roleIds}:m));recalculateDemoRolePositions(server.id);renderSidebar();renderMembers();renderMessages(false);}
    else{await api(`/v1/servers/${encodeURIComponent(server.id)}/members/${encodeURIComponent(user.id)}/roles`,{method:'PUT',body:{roleIds}});await refreshServer(server.id);}toast('Member roles updated.');
  });
}
async function showChannelPermissions(channel){
  if(!can('manageChannels',null,channel.serverId)){toast('You need Manage channels to change permissions.',true);return;}
  const dialog=openModal(`Permissions for ${channel.kind==='voice'?'':'#'}${channel.name}`,channel.kind==='voice'?'Choose a role. View channel controls joining, Send messages controls microphone access, and Embed media controls camera and screen sharing.':'Choose a role, then allow or deny specific actions. Inherit uses the role’s existing permissions.',true),content=h('div',{},h('p',{class:'caption'},'Loading channel permissions…'));dialog.body.append(content);const session=state.session;
  try{
    const data=state.mode==='demo'?{overrides:state.overrides.get(channel.id)||[]}:await api(`/v1/channels/${encodeURIComponent(channel.id)}/permissions`);if(!dialog.modal.isConnected||session!==state.session)return;
    const roles=state.roles.get(channel.serverId)||[],draft=new Map((data.overrides||[]).map(o=>[o.roleId,{roleId:o.roleId,allow:[...(o.allow||[])],deny:[...(o.deny||[])]}]));let selected=roles.find(r=>r.isEveryone)?.id||roles[0]?.id;
    const select=h('select',{id:'override-role','aria-label':'Role to configure'});for(const role of roles)select.append(h('option',{value:role.id},role.name));select.value=selected;
    const grid=h('div',{class:'override-grid'});
    const render=()=>{grid.replaceChildren();const override=draft.get(selected)||{roleId:selected,allow:[],deny:[]};for(const key of ['viewChannel','sendMessages','react','embedLinks']){const current=override.deny.includes(key)?'deny':override.allow.includes(key)?'allow':'inherit',group=h('div',{class:'tri-state',role:'group','aria-label':PERMISSIONS[key]});for(const value of ['deny','inherit','allow'])group.append(h('button',{type:'button',class:current===value?'active':'','data-value':value,'aria-pressed':String(current===value),onclick:()=>{const next=draft.get(selected)||{roleId:selected,allow:[],deny:[]};next.allow=next.allow.filter(k=>k!==key);next.deny=next.deny.filter(k=>k!==key);if(value==='allow')next.allow.push(key);if(value==='deny')next.deny.push(key);draft.set(selected,next);render();}},value[0].toUpperCase()+value.slice(1)));grid.append(h('div',{class:'override-row'},h('span',{},PERMISSIONS[key]),group));}};
    select.addEventListener('change',()=>{selected=select.value;render();});content.replaceChildren(h('div',{class:'field'},h('label',{for:'override-role'},'Role'),select),grid,h('div',{class:'notice neutral'},'Owner access is always preserved. @everyone overrides apply first, then the member’s assigned roles. Among assigned-role overrides, an allow takes precedence over a deny.'));render();
    dialog.submit('Save channel permissions',async()=>{const overrides=[...draft.values()].filter(o=>o.allow.length||o.deny.length);let updated;
      if(state.mode==='demo')state.overrides.set(channel.id,overrides);else{const response=await api(`/v1/channels/${encodeURIComponent(channel.id)}/permissions`,{method:'PUT',body:{overrides}});state.overrides.set(channel.id,response.overrides);updated=response.channel;if(updated)state.channels=state.channels.map(c=>c.id===channel.id?{...c,...updated}:c);await refreshServer(channel.serverId);}renderSidebar();renderMain();toast('Channel permissions updated.');
    });
  }catch(error){if(dialog.modal.isConnected)content.replaceChildren(h('p',{class:'modal-error'},error.message));}
}
function showModeration(user,action){
  const permission=action==='kick'?'kickMembers':action==='ban'?'banMembers':'timeoutMembers',server=currentServer();if(!server||!canManageMember(user,permission,server.id)){toast('Your role hierarchy does not allow this action on this member.',true);return;}
  const labels={kick:'Kick member',ban:'Ban member',timeout:'Time out member',untimeout:'Remove timeout'},description={kick:'They will lose access to this server and may rejoin using a valid invite.',ban:'They will lose access and be prevented from rejoining until the ban is removed.',timeout:'They can read accessible channels but cannot send messages or add reactions during the timeout.',untimeout:'This removes the active timeout. Their role permissions will still apply.'};
  const dialog=openModal(`${labels[action]}: ${user.displayName}`,description[action]),reason=inputField('moderation-reason','Reason (optional)','What led to this action?',{multiline:true,maxlength:300});let duration=null;
  dialog.body.append(h('div',{class:'settings-profile',style:{margin:'12px 0 22px'}},avatar(user),h('div',{},h('strong',{},user.displayName),h('p',{},`@${user.handle}`))));
  if(action==='timeout'){duration=h('select',{id:'timeout-duration'});for(const [minutes,label]of [[5,'5 minutes'],[60,'1 hour'],[1440,'1 day'],[10080,'7 days'],[40320,'28 days']])duration.append(h('option',{value:String(minutes)},label));dialog.body.append(h('div',{class:'field'},h('label',{for:'timeout-duration'},'Timeout duration'),duration));}
  if(action!=='untimeout')dialog.body.append(reason.wrap);
  dialog.submit(labels[action],async()=>{const values={action,reason:reason.input.value.trim(),...(duration?{durationMinutes:Number(duration.value)}:{})};
    if(state.mode==='demo'){
      if(action==='kick'||action==='ban'){const members=state.members.get(server.id)||[];state.members.set(server.id,members.filter(m=>m.id!==user.id));state.servers=state.servers.map(s=>s.id===server.id?{...s,memberCount:Math.max(0,(s.memberCount??members.length)-1)}:s);if(action==='ban'){const bans=state.demoBans.get(server.id)||[];bans.push({user,reason:values.reason,createdAt:Date.now(),byId:state.user.id});state.demoBans.set(server.id,bans);}}
      else state.members.set(server.id,(state.members.get(server.id)||[]).map(m=>m.id===user.id?{...m,timeoutUntil:action==='untimeout'?0:Date.now()+values.durationMinutes*60000}:m));renderSidebar();renderMembers();
    }else{await api(`/v1/servers/${encodeURIComponent(server.id)}/members/${encodeURIComponent(user.id)}/moderate`,{method:'POST',body:values});await refreshServer(server.id);}
    toast(action==='ban'?`${user.displayName} was banned.`:action==='kick'?`${user.displayName} was kicked.`:action==='timeout'?`${user.displayName} was timed out.`:`${user.displayName}’s timeout was removed.`);
  },undefined,action==='kick'||action==='ban');
}

document.addEventListener('visibilitychange',()=>{if(document.hidden){stopPolling();stopVoicePresencePolling();closeEmojiPicker(false);}else if(state.mode==='live'){state.lastActivity=Date.now();loadMessages();syncVoicePresenceWatch();}});
document.addEventListener('pointerdown',event=>{if(activeEmojiPicker&&!activeEmojiPicker.node.contains(event.target)&&!activeEmojiPicker.anchor?.contains?.(event.target))closeEmojiPicker(false);},true);
document.addEventListener('click',event=>{if(activeEmojiPicker&&!activeEmojiPicker.node.contains(event.target)&&!activeEmojiPicker.anchor?.contains?.(event.target))closeEmojiPicker(false);},true);
// A native pointer click may blur search to <body> before focusing its button.
// Close only when focus actually arrives outside; inspecting activeElement from
// a focusout microtask can dispose the picker before that button receives click.
document.addEventListener('focusin',event=>{if(activeEmojiPicker&&!activeEmojiPicker.node.contains(event.target)&&!activeEmojiPicker.anchor?.contains?.(event.target))closeEmojiPicker(false);});
window.addEventListener('resize',positionEmojiPicker);
window.visualViewport?.addEventListener('resize',positionEmojiPicker);
window.visualViewport?.addEventListener('scroll',positionEmojiPicker);
document.addEventListener('scroll',positionEmojiPicker,true);
document.addEventListener('pointerdown',()=>{state.lastActivity=Date.now();},{passive:true});
document.addEventListener('keydown',event=>{
  state.lastActivity=Date.now();
  if(event.key==='Escape'){
    if(activeEmojiPicker){event.preventDefault();closeEmojiPicker();return;}
    if(activeProfile){event.preventDefault();closeProfile();return;}
    if(modalRoot.children.length)return;
    closeEmojiPicker();toggleSidebar(false);
    if(state.search){state.search='';const search=$('.header-search input');if(search)search.value='';renderMessages(false);}
  }
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'&&state.user){event.preventDefault();$('.header-search input')?.focus();}
});
window.addEventListener('online',()=>{if(state.mode==='live'){renderMain();state.backoff=0;loadMessages();syncVoicePresenceWatch();toast('You’re connected again.');}});
window.addEventListener('offline',()=>{if(state.mode==='live'){stopMinecraftQueue();voiceSession?.leave();stopPolling();stopVoicePresencePolling();renderMain();}});
window.addEventListener('pagehide',()=>{stopMinecraftQueue();voiceSession?.leave();stopVoicePresencePolling();closeEmojiPicker(false);});

try{const saved=loadPreference('gambcord-custom-theme','');if(saved)state.customTheme=validateTheme(JSON.parse(saved));}catch{/* Ignore malformed optional preferences. */}
applyTheme();applyMotion();
renderLanding();
if(configured)initFirebase().catch(error=>{toast(friendlyAuthError(error),true);});
