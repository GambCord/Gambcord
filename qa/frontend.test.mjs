// DOM and event simulation, not screenshot or browser-layout verification.
// cd qa && npm install && npm test
import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import * as effects from '../web/effects.js';
import * as gifs from '../web/gifs.js';
import * as emojis from '../web/emojis.js';
import { EMOJI_VALUES } from '../web/emoji-data.js';
const { JSDOM, VirtualConsole } = createRequire(import.meta.url)('jsdom');
const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
const source = readFileSync(new URL('../web/app.js', import.meta.url), 'utf8')
  .replace("import config from './config.js';", 'const config = { firebase: {}, apiBaseUrl: "" };')
  .replace("import { VoiceSession, getVoiceCapabilities } from './voice.js';", 'const { VoiceSession, getVoiceCapabilities } = window.__voiceMocks;')
  .replace("import { createUploadClient, UPLOAD_MAX_BYTES } from './uploads.js';", 'const { createUploadClient, UPLOAD_MAX_BYTES } = window.__uploadMocks;')
  .replace("import { EFFECT_CATALOG, PROFILE_EFFECT_IDS, normalizeEffect, getEffect, createEffectScene, decorateAvatar } from './effects.js';", 'const { EFFECT_CATALOG, PROFILE_EFFECT_IDS, normalizeEffect, getEffect, createEffectScene, decorateAvatar } = window.__effectMocks;')
  .replace("import { cropImage, cancelActiveCrop } from './crop.js';", 'const { cropImage, cancelActiveCrop } = window.__cropMocks;')
  .replace("import { MinecraftQueue } from './queue.js';", 'const { MinecraftQueue } = window.__queueMocks;')
  .replace("import { createGifPicker, findTenorGif, validateTenorGif } from './gifs.js';", 'const { createGifPicker, findTenorGif, validateTenorGif } = window.__gifModule;')
  .replace("import { createEmojiPicker } from './emojis.js';", 'const { createEmojiPicker } = window.__emojiModule;')
  .replace("import { EMOJI_VALUES } from './emoji-data.js';", 'const { EMOJI_VALUES } = window.__emojiData;')
  .replace('const configured = Boolean', 'let configured = Boolean')
  + '\nwindow.__qa = {state, loadMessages, renderShell, renderMain, stopPolling, clearLocalSession, showProfile, positionProfile, closeProfile, renderMessages, api, selectChannel, attachImage, setBlocked, applyBootstrapMetadata, showAccountRecovery, showEmailLinkRecovery, recoveryRequest, renderLanding, selectMinecraftQueue, renderMinecraftQueue, getMinecraftQueue, stopMinecraftQueue, showEditProfile, showServerSettings, closeModal, artworkImage, avatar, serverIcon, renderVoice, isAppAdmin, showUsage, renderSidebar, renderComposer, bootLive, renderRegistration, registrationDraft, saveRegistrationDraft, clearRegistrationDraft, stopVoicePresencePolling, loadVoicePresence, syncVoicePresenceWatch, peopleInVoice, renderVoicePresenceViews, getVoiceSession, closeEmojiPicker, toggleEmojiPicker, showReactionPicker, renderMedia, setConfigured(value){configured=value;}};';
let dom, win, doc, errors, requests, downloads, allowRequests, voiceMock, voiceCalls, uploadCalls, revoked, cropCalls, queueMock, queueCalls;
const tick = () => new Promise(resolve => setTimeout(resolve, 8));
const cleanText = node => { const copy = node.cloneNode(true); for (const badge of copy.querySelectorAll('.badge,.voice-channel-count,[aria-hidden="true"]')) badge.remove(); return copy.textContent.trim(); };
const button = (label, parent = doc) => [...parent.querySelectorAll('button')].find(el => el.getAttribute('aria-label') === label || cleanText(el) === label);
const fill = (selector, value) => { const input = doc.querySelector(selector); assert.ok(input, 'Missing field: ' + selector); input.value = value; input.dispatchEvent(new win.Event('input', { bubbles: true })); return input; };
async function click(label, parent = doc) { const target = button(label, parent); assert.ok(target, 'Missing button: ' + label); assert.equal(target.disabled, false, 'Disabled button: ' + label); target.click(); await tick(); }
async function chooseArtwork(label,file=new win.File(['image-bytes'],'player.png',{type:'image/png'})){const input=doc.querySelector(`input[aria-label="${label}"]`);assert.ok(input,'Missing upload control: '+label);Object.defineProperty(input,'files',{value:[file],configurable:true});input.dispatchEvent(new win.Event('change'));await tick();await tick();return file;}
async function demo() { await click('Explore the demo'); assert.ok(doc.querySelector('.workspace')); }
const cooldown = () => { win.__qa.state.lastSentAt = 0; };
const lastMessage = () => [...doc.querySelectorAll('article.message')].at(-1);
const member = name => [...doc.querySelectorAll('#members-panel .member')].find(node => node.textContent.includes(name));
async function menuMember(name, action) { await click('Options for ' + name); await click(action, doc.querySelector('.context-menu')); }
async function close() { const profile=doc.querySelector('.profile-popout'); if(profile)await click('Close profile',profile);else await click('Close dialog', doc.querySelector('.modal')); }

beforeEach(() => {
  errors = []; requests = []; downloads = []; allowRequests = false; voiceMock=null; voiceCalls=[]; uploadCalls=[]; revoked=[]; cropCalls=[]; queueMock=null;queueCalls=[];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(error.message));
  dom = new JSDOM(html, { url: 'https://gambcord.example/GambCord/', runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole });
  win = dom.window; doc = win.document;
  win.fetch = async (...args) => { requests.push(args); throw new Error('Unconfigured demo attempted a cloud request'); };
  win.URL.createObjectURL = blob => { downloads.push(blob); return 'blob:https://gambcord.example/file-'+downloads.length; };
  win.URL.revokeObjectURL = url => revoked.push(url);
  doc.addEventListener('click', event => { if (event.target.closest('a[download]')) event.preventDefault(); }, true);
  win.HTMLMediaElement.prototype.play = function(){voiceCalls.push(['play',this]);return Promise.resolve();};
  win.HTMLMediaElement.prototype.pause = function(){voiceCalls.push(['pause',this]);};
  const capabilities={voice:true,screenShare:true,camera:true,reason:''};
  class MockVoiceSession {
    constructor(options){this.options=options;this.snapshot={status:'idle',participants:[],muted:true,deafened:false,sharing:false,cameraOn:false,permissions:{speak:true,share:true,camera:true,serverMuted:false},capabilities,maxPeers:6};voiceMock=this;}
    emit(){this.options.onChange({...this.snapshot,participants:[...this.snapshot.participants]});}
    async join(input){voiceCalls.push(['join',input]);this.snapshot={...this.snapshot,status:'connected',channelId:input.channelId,channelName:input.channelName,selfId:input.user.id,connectionId:'test-connection',muted:true,participants:[{id:input.user.id,profile:input.user,isSelf:true,muted:true,deafened:false,sharing:false,connectionState:'connected'}]};this.emit();}
    leave(){voiceCalls.push(['leave']);this.snapshot={...this.snapshot,status:'idle',channelId:null,participants:[],localStream:null,localScreen:null,localCamera:null,muted:true,sharing:false,cameraOn:false};this.emit();}
    async setMuted(value){voiceCalls.push(['mute',value]);this.snapshot.muted=value;this.snapshot.participants[0].muted=value;this.emit();}
    setDeafened(value){voiceCalls.push(['deafen',value]);this.snapshot.deafened=value;this.emit();}
    async startScreenShare(){voiceCalls.push(['share']);const stream={name:'local-screen'};this.snapshot.sharing=true;this.snapshot.participants[0].sharing=true;this.snapshot.participants[0].screenStream=stream;this.emit();}
    async stopScreenShare(){voiceCalls.push(['stop-share']);this.snapshot.sharing=false;this.snapshot.participants[0].sharing=false;this.snapshot.participants[0].screenStream=null;this.emit();}
    async startCamera(){voiceCalls.push(['camera']);const stream={name:'local-camera'};this.snapshot.cameraOn=true;this.snapshot.localCamera=stream;this.snapshot.participants[0].cameraOn=true;this.snapshot.participants[0].cameraStream=stream;this.emit();}
    async stopCamera(){voiceCalls.push(['stop-camera']);this.snapshot.cameraOn=false;this.snapshot.localCamera=null;this.snapshot.participants[0].cameraOn=false;this.snapshot.participants[0].cameraStream=null;this.emit();}
    setBlockedUsers(ids){voiceCalls.push(['blocked',[...ids]]);this.snapshot.participants=this.snapshot.participants.filter(peer=>!ids.includes(peer.id));this.emit();}
    getState(){return this.snapshot;}
  }
  win.__voiceMocks={VoiceSession:MockVoiceSession,getVoiceCapabilities:()=>capabilities};
  win.__uploadMocks={UPLOAD_MAX_BYTES:1024*1024,createUploadClient:options=>({async uploadImage(file,{channelId}){uploadCalls.push(['upload',file,channelId]);if(win.__uploadImplementation)return win.__uploadImplementation(file,{channelId});return{kind:'upload',attachmentId:'test-upload-1',name:file.name,mime:file.type,size:file.size,width:100,height:100};},async getUrl(id){uploadCalls.push(['get',id]);return'blob:https://gambcord.example/'+id;},async deletePending(id){uploadCalls.push(['delete',id]);},clear(){uploadCalls.push(['clear']);}})};
  win.__effectMocks=effects;win.__gifModule=gifs;win.__emojiModule=emojis;win.__emojiData={EMOJI_VALUES};
  win.__cropMocks={cancelActiveCrop:()=>{win.__cropCancelled=(win.__cropCancelled||0)+1;},cropImage:async(file,options)=>{cropCalls.push([file,options.kind]);return win.__cropImplementation?win.__cropImplementation(file,options):file;}};
  const originalUploads=win.__uploadMocks.createUploadClient;
  win.__uploadMocks.createUploadClient=options=>({...originalUploads(options),async uploadArtwork(file,details){uploadCalls.push(['artwork-upload',file,details]);if(win.__artworkImplementation)return win.__artworkImplementation(file,details);return{artwork:{id:'artwork-'+uploadCalls.length,mime:file.type,name:file.name,size:file.size,width:512,height:512}};},async getArtworkUrl(id){uploadCalls.push(['artwork-get',id]);if(win.__artworkGetImplementation)return win.__artworkGetImplementation(id);return'blob:https://gambcord.example/'+id;},async deletePendingArtwork(id){uploadCalls.push(['artwork-delete',id]);}});
  class MockMinecraftQueue{
    constructor(options){this.options=options;this.value={status:'idle',connectionId:null,match:null,messages:[],error:null};queueMock=this;}
    snapshot(){return this.value;}
    emit(update={}){this.value={...this.value,...update};this.options.onChange(this.value);}
    async find(input){queueCalls.push(['find',input]);this.emit({status:'waiting',connectionId:'queue-connection',edition:input.edition});}
    skip(){queueCalls.push(['skip',this.value.match?.matchId]);this.emit({status:'waiting',match:null,messages:[]});}
    sendText(body){if(win.__queueTextError)throw new Error(win.__queueTextError);queueCalls.push(['text',this.value.match?.matchId,body]);}
    leave(){queueCalls.push(['leave']);this.emit({status:'idle',connectionId:null,match:null,messages:[]});}
  }
  win.__queueMocks={MinecraftQueue:MockMinecraftQueue};
  win.eval(source);
});
afterEach(() => { win.__qa.stopMinecraftQueue(); win.__qa.stopPolling(); win.__qa.stopVoicePresencePolling(); win.__qa.closeEmojiPicker(false); dom.window.close(); assert.deepEqual(errors, [], 'Unexpected DOM errors'); if (!allowRequests) assert.equal(requests.length, 0, 'Unconfigured demo must not use Firebase or the API'); });

function onboardingBackend(user,{takenHandle=null}={}){
  allowRequests=true;
  const profile={id:user.uid,handle:'pixel_player',displayName:'Pixel Player',bio:'',effect:'none',color:'#8b7cf6'};
  win.fetch=async(path,options={})=>{
    requests.push([path,options]);
    if(path==='/v1/register'){
      const values=JSON.parse(options.body);
      if(values.handle===takenHandle)return new Response(JSON.stringify({error:{code:'handle_taken',message:'That username is already taken. Choose another one.'}}),{status:409});
      Object.assign(profile,values);return new Response(JSON.stringify({user:profile}),{status:200});
    }
    if(path==='/v1/bootstrap')return new Response(JSON.stringify({user:profile,servers:[],channels:[],dms:[],groups:[],blocked:[],capabilities:{appAdmin:false},status:{mode:'backup'}}),{status:200});
    if(path==='/v1/friends')return new Response(JSON.stringify({friends:[],incoming:[],outgoing:[]}),{status:200});
    throw new Error('Unexpected onboarding request: '+path);
  };
  return profile;
}

test('signup preserves the chosen username through email verification and submits it exactly once',async()=>{
  const qa=win.__qa,state=qa.state,authCalls=[];
  const user={uid:'new-player',email:'player@example.com',emailVerified:false,getIdToken:async force=>{authCalls.push(['token',force]);return'test-token';}};
  state.auth={};state.authMode='signup';
  state.authSdk={
    createUserWithEmailAndPassword:async(auth,email,password)=>{authCalls.push(['create',email,password]);return{user};},
    updateProfile:async(target,values)=>{authCalls.push(['profile',values]);},
    sendEmailVerification:async()=>{authCalls.push(['verify']);},
    reload:async()=>{user.emailVerified=true;},
  };
  qa.setConfigured(true);qa.renderLanding();
  fill('#signup-handle','Pixel_Player');fill('#displayName','Pixel Player');fill('#email',user.email);fill('#password','my-test-password');
  await click('Create your account');
  assert.equal(state.mode,'verify');assert.equal(requests.length,0,'Unverified signup must not register a server profile');
  assert.equal(authCalls.filter(call=>call[0]==='create').length,1);assert.equal(authCalls.filter(call=>call[0]==='verify').length,1);
  const saved=win.sessionStorage.getItem('gambcord-registration:'+user.uid);
  assert.equal(JSON.parse(saved).handle,'pixel_player');assert.doesNotMatch(saved,/my-test-password|player@example\.com/);
  state.pendingRegistration=null;assert.equal(qa.registrationDraft().handle,'pixel_player','Verification survives a page reload through account-scoped session storage');
  onboardingBackend(user);await click('I’ve verified my email');await tick();
  const registrations=requests.filter(([path])=>path==='/v1/register');assert.equal(registrations.length,1);
  assert.deepEqual(JSON.parse(registrations[0][1].body),{handle:'pixel_player',displayName:'Pixel Player'});
  assert.equal(state.user.handle,'pixel_player');assert.ok(doc.querySelector('.workspace'));assert.equal(qa.registrationDraft(),null);
  assert.ok(authCalls.some(call=>call[0]==='token'&&call[1]===true));
});

test('a taken signup username keeps the same account and typed name while allowing a retry',async()=>{
  const qa=win.__qa,state=qa.state,user={uid:'verified-player',emailVerified:true,getIdToken:async()=>'test-token'};
  state.firebaseUser=user;qa.saveRegistrationDraft(user,{handle:'taken_player',displayName:'My Player'});
  onboardingBackend(user,{takenHandle:'taken_player'});await qa.bootLive();
  assert.equal(state.mode,'register');assert.equal(doc.querySelector('#registration-handle').value,'taken_player');assert.equal(doc.querySelector('#registration-name').value,'My Player');
  assert.match(doc.querySelector('.auth-error').textContent,/already taken/);assert.equal(state.firebaseUser,user);
  fill('#registration-handle','new_player');await click('Save username and continue');await tick();
  assert.equal(state.user.handle,'new_player');assert.equal(state.user.displayName,'My Player');assert.equal(state.firebaseUser,user);
  assert.equal(requests.filter(([path])=>path==='/v1/register').length,2);assert.equal(qa.registrationDraft(),null);
});

test('a verified account without a profile chooses a username instead of receiving a generated one',async()=>{
  const qa=win.__qa,state=qa.state;state.firebaseUser={uid:'unfinished',emailVerified:true,getIdToken:async()=>'test-token'};allowRequests=true;
  win.fetch=async(...args)=>{requests.push(args);return new Response(JSON.stringify({error:{code:'profile_required',message:'Choose your username.'}}),{status:409});};
  await qa.bootLive();assert.equal(state.mode,'register');assert.equal(doc.querySelector('#registration-handle').value,'');assert.equal(state.user,null);
  assert.deepEqual(requests.map(([path])=>path),['/v1/bootstrap']);
});

test('pending usernames are isolated by account and work when browser storage is denied',()=>{
  const qa=win.__qa,first={uid:'first'},second={uid:'second'};
  qa.saveRegistrationDraft(first,{handle:'first_player',displayName:'First'});assert.equal(qa.registrationDraft(second),null);
  Object.defineProperty(win,'sessionStorage',{configurable:true,get(){throw new win.DOMException('Storage blocked','SecurityError');}});
  qa.saveRegistrationDraft(second,{handle:'second_player',displayName:'Second'});
  assert.equal(qa.registrationDraft(second).handle,'second_player');assert.equal(qa.registrationDraft(first),null);
  qa.clearRegistrationDraft(second);assert.equal(qa.registrationDraft(second),null);
});

test('only an explicit deployment admin capability exposes quota data and revocation closes it',async()=>{
  await demo();const qa=win.__qa,state=qa.state;
  const data={user:state.user,servers:state.servers,channels:state.channels,dms:state.dms,groups:state.groups,blocked:[],capabilities:{appAdmin:false},status:{mode:'firestore',readsReserved:12345,writesReserved:6789,readLimit:40000,writeLimit:15000,reason:'Internal quota detail'}};
  qa.applyBootstrapMetadata(data);qa.renderShell();
  assert.equal(qa.isAppAdmin(),false,'Owning a community is not deployment administration');
  assert.equal(button('Usage and quota protection'),undefined);assert.equal(doc.querySelector('#sidebar-status'),null);assert.equal(state.status.readsReserved,undefined);
  await qa.showUsage();assert.equal(doc.querySelector('.modal'),null);assert.doesNotMatch(doc.body.textContent,/12,345|Internal quota detail/);
  qa.applyBootstrapMetadata({...data,capabilities:{appAdmin:true}});qa.renderShell();await click('Usage and quota protection');
  assert.ok(doc.querySelector('[data-admin-only="quota"]'));assert.match(doc.querySelector('.stat-number').textContent,/12,345/);
  qa.applyBootstrapMetadata({...data,capabilities:{appAdmin:false}});qa.renderShell();
  assert.equal(doc.querySelector('[data-admin-only="quota"]'),null);assert.equal(button('Usage and quota protection'),undefined);assert.equal(state.status.readLimit,undefined);
});

test('a backend admin denial removes stale quota controls and cached usage',async()=>{
  await demo();const qa=win.__qa,state=qa.state;state.capabilities={appAdmin:true};state.mode='live';state.firebaseUser={getIdToken:async()=>'token'};allowRequests=true;
  win.fetch=async(...args)=>{requests.push(args);return new Response(JSON.stringify({error:{code:'app_admin_required',message:'Only an app administrator can view service usage.'}}),{status:403});};
  await qa.showUsage();assert.equal(qa.isAppAdmin(),false);assert.equal(doc.querySelector('[data-admin-only="quota"]'),null);assert.equal(state.status.readLimit,undefined);
  assert.equal(requests.filter(([path])=>path==='/v1/status').length,1);
});

test('voice rosters appear before joining and use one bounded server-wide request',async()=>{
  await demo();const qa=win.__qa,state=qa.state,serverId=state.serverId,peer=state.demoUsers.find(user=>user.handle==='milo');
  state.mode='live';state.firebaseUser={getIdToken:async()=>'token'};allowRequests=true;
  win.fetch=async(...args)=>{requests.push(args);return new Response(JSON.stringify({serverId,channels:[{channelId:'demo-voice',participants:[{id:peer.id,profile:peer,muted:false,cameraOn:true,sharing:true}]}],pollAfterMs:1000}),{status:200});};
  qa.renderSidebar();await tick();await tick();
  const sidebar=doc.querySelector('[data-presence-view="sidebar"]');assert.match(sidebar.textContent,/Milo James/);assert.equal(doc.querySelector('[data-voice-count="demo-voice"]').textContent,'1');
  assert.equal(voiceMock,null);assert.equal(voiceCalls.some(call=>call[0]==='join'),false,'Looking at a roster never joins or opens media');
  state.channelId='demo-voice';qa.renderMain();assert.match(doc.querySelector('.voice-channel-home').textContent,/Milo James/);
  assert.equal(requests.length,1);assert.equal(requests[0][0],'/v1/servers/'+serverId+'/voice-presence');assert.equal(state.voicePresencePollAfterMs,30000);
  qa.renderSidebar();await qa.loadVoicePresence();assert.equal(requests.length,1,'Re-rendering does not bypass the roster cooldown');
});

test('voice rosters ignore blocked or inaccessible participants and clear stale data after an error',async()=>{
  await demo();const qa=win.__qa,state=qa.state,serverId=state.serverId,peer=state.demoUsers.find(user=>user.handle==='milo'),blocked=state.demoUsers.find(user=>user.handle==='sam');
  state.blocked=[blocked];state.mode='live';state.firebaseUser={getIdToken:async()=>'token'};allowRequests=true;let fail=false;
  win.fetch=async(...args)=>{requests.push(args);return fail?new Response(JSON.stringify({error:{code:'rate_limited',message:'Wait.',retryAfter:120}}),{status:429}):new Response(JSON.stringify({serverId,channels:[{channelId:'demo-voice',participants:[{id:peer.id,profile:peer},{id:peer.id,profile:peer},{id:blocked.id,profile:blocked}]},{channelId:'hidden-voice',participants:[{id:'hidden',profile:{id:'hidden',displayName:'Secret player'}}]}]}),{status:200});};
  qa.renderSidebar();await tick();assert.equal(qa.peopleInVoice('demo-voice').length,1);assert.equal(state.voicePresence.has('hidden-voice'),false);
  assert.doesNotMatch(doc.querySelector('[data-presence-view="sidebar"]').textContent,/Sam Chen|Secret player/);
  fail=true;state.voicePresenceNextAt=0;await qa.loadVoicePresence();assert.equal(qa.peopleInVoice('demo-voice').length,0);assert.equal(state.voicePresenceLoaded,false);
  assert.ok(state.voicePresenceNextAt>=Date.now()+119000);assert.equal(state.voicePresenceRequest,null);
});

test('hiding the page aborts an in-flight voice roster and a late response cannot repopulate it',async()=>{
  await demo();const qa=win.__qa,state=qa.state,serverId=state.serverId;state.mode='live';state.firebaseUser={getIdToken:async()=>'token'};allowRequests=true;let complete;
  win.fetch=(...args)=>{requests.push(args);return new Promise(resolve=>{complete=resolve;});};
  qa.renderSidebar();await tick();assert.equal(requests.length,1);assert.equal(requests[0][1].signal.aborted,false);
  Object.defineProperty(doc,'hidden',{configurable:true,value:true});doc.dispatchEvent(new win.Event('visibilitychange'));
  assert.equal(requests[0][1].signal.aborted,true);assert.equal(state.voicePresenceTimer,null);
  complete(new Response(JSON.stringify({serverId,channels:[{channelId:'demo-voice',participants:[{id:'late',profile:{id:'late',displayName:'Late player'}}]}]}),{status:200}));await tick();
  assert.equal(state.voicePresence.size,0);assert.doesNotMatch(doc.body.textContent,/Late player/);
});

test('server navigation and signout discard old voice rosters and stop scheduled reads',async()=>{
  await demo();const qa=win.__qa,state=qa.state,serverId=state.serverId;state.mode='live';state.firebaseUser={getIdToken:async()=>'token'};allowRequests=true;let complete;
  win.fetch=(...args)=>{requests.push(args);return new Promise(resolve=>{complete=resolve;});};
  qa.renderSidebar();await tick();state.serverId='demo-pixel';qa.renderSidebar();
  assert.equal(requests[0][1].signal.aborted,true);
  complete(new Response(JSON.stringify({serverId,channels:[{channelId:'demo-voice',participants:[{id:'old',profile:{id:'old',displayName:'Old server player'}}]}]}),{status:200}));await tick();
  assert.equal(state.voicePresence.size,0);assert.doesNotMatch(doc.querySelector('#sidebar').textContent,/Old server player/);
  qa.clearLocalSession();assert.equal(state.voicePresenceTimer,null);assert.equal(state.voicePresenceRequest,null);assert.equal(state.voicePresenceServer,null);
});

test('the expanded emoji picker inserts at the caret and keeps recent choices without sending',async()=>{
  await demo();const input=fill('#message-input','GG squad'),count=doc.querySelectorAll('article.message').length;input.focus();input.setSelectionRange(2,2);
  await click('Add an emoji');fill('input[aria-label="Search emojis"]','controller');await click('Insert 🎮');
  assert.equal(input.value,'GG🎮 squad');assert.equal(input.selectionStart,4);assert.equal(doc.querySelectorAll('article.message').length,count);assert.equal(doc.querySelector('.emoji-popover'),null);
  await click('Add an emoji');await click('Recently used');assert.ok(button('Insert 🎮'));await click('Close emoji picker');assert.equal(doc.querySelector('.emoji-popover'),null);
});

test('emoji selections cannot exceed message limits or change a stale conversation',async()=>{
  await demo();const qa=win.__qa,state=qa.state,input=doc.querySelector('#message-input');fill('#message-input','x'.repeat(input.maxLength));input.setSelectionRange(input.value.length,input.value.length);
  await click('Add an emoji');await click('Insert 🎮');assert.equal(input.value.length,input.maxLength);assert.ok(doc.querySelector('.emoji-popover'));
  const stale=button('Insert ✨');state.session++;stale.click();await tick();assert.equal(input.value.length,input.maxLength);assert.equal(doc.querySelector('.emoji-popover'),null);
});

test('GIF and image messages omit caption strips while keeping an accessible source action',async()=>{
  const qa=win.__qa;
  for(const kind of ['gif','image']){
    const media=qa.renderMedia({kind,url:kind==='gif'?'https://example.com/portrait.gif':'https://example.com/wide.png'});doc.body.append(media);
    assert.ok(media.classList.contains('message-media-'+kind));assert.equal(media.querySelector('.media-caption'),null);
    assert.equal(media.querySelector('img').getAttribute('height'),null);assert.ok(media.querySelector('.message-media-link').getAttribute('aria-label'));
  }
});

test('GambCord setup and redesigned demo load without cloud access', async () => {
  assert.match(doc.title, /GambCord/);
  assert.match(doc.body.textContent, /Your next lobby starts here/);
  assert.doesNotMatch(doc.body.textContent, /DonutCord/);
  await demo();
  assert.match(doc.body.textContent, /LOCAL DEMO/);
  assert.equal(doc.querySelectorAll('article.message').length, 7);
  assert.ok(button('Create or join a server'));
  assert.equal(button('Usage and quota protection'), undefined);
  assert.equal(doc.querySelector('.member-count').textContent, '5');
});

test('messages send/edit/delete through real controls and hostile markup remains text', async () => {
  await demo();
  const hostile = '<img src=x onerror=alert(1)> Hi GambCord';
  fill('#message-input', hostile); await click('Send message');
  let message = lastMessage();
  assert.equal(message.querySelector('.message-body').textContent, hostile);
  assert.equal(message.querySelectorAll('.message-body img, .message-body script').length, 0);
  cooldown(); await click('Edit message', message);
  fill('.message-edit-form textarea', 'Edited safely'); await click('Save changes', message);
  message = lastMessage(); assert.equal(message.querySelector('.message-body').textContent, 'Edited safely');
  cooldown(); await click('Message options', message); await click('Delete message', doc.querySelector('.context-menu'));
  await click('Delete message', doc.querySelector('.modal'));
  assert.equal(lastMessage().querySelector('.message-body').textContent, 'This message was deleted.');
});

test('server and channel creation create selectable conversations', async () => {
  await demo(); await click('Create or join a server');
  const choice = [...doc.querySelectorAll('.dialog-choice')].find(el => el.textContent.includes('Create a server'));
  choice.click(); await tick(); fill('#server-name', 'QA Orbit Friends');
  await click('Create server', doc.querySelector('.modal'));
  assert.match(doc.querySelector('.server-header-title').textContent, /QA Orbit Friends/);
  await click('Create a channel'); fill('#channel-name', 'test-room'); fill('#channel-description', 'A test room.');
  await click('Create channel', doc.querySelector('.modal'));
  assert.equal(doc.querySelector('.channel-header h2').textContent, 'test-room');
  assert.ok(doc.querySelector('#message-input'));
  await click('Create a voice channel');assert.equal(doc.querySelector('#channel-kind').value,'voice');
  fill('#channel-name','team-voice');await click('Create channel',doc.querySelector('.modal'));
  assert.ok(doc.querySelector('.voice-channel-home'));assert.equal(doc.querySelector('#message-input'),null);
});

test('friends can be requested, cancelled, accepted, removed, and messaged', async () => {
  await demo(); await click('GambCord home');
  assert.equal(doc.querySelector('.channel-header h2').textContent, 'Friends');
  await click('Add friend'); fill('#friend-handle', '@sam'); await click('Send friend request');
  assert.match(doc.querySelector('.friend-add-panel').textContent, /Friend request sent/);
  await click('Pending');
  assert.equal(doc.querySelectorAll('.friend-row').length, 2);
  const sam = [...doc.querySelectorAll('.friend-row')].find(row => row.textContent.includes('Sam Chen'));
  await click('Cancel request', sam);
  await click('Accept Alex Morgan’s friend request');
  await click('All friends'); assert.equal(doc.querySelectorAll('.friend-row').length, 3);
  await click('View Alex Morgan’s profile');
  assert.match(doc.querySelector('.profile-card').textContent, /@alex/);
  await click('Unfriend', doc.querySelector('.profile-popout')); await close();
  assert.equal(doc.querySelectorAll('.friend-row').length, 2);
  await click('Message Milo James');
  assert.match(doc.querySelector('.channel-header h2').textContent, /Milo/);
  fill('.header-search input', 'no-such-message'); assert.equal(doc.querySelectorAll('article.message').length, 0);
  fill('.header-search input', '');
  await click('Add an emoji'); await click('Insert ✨'); assert.equal(doc.querySelector('#message-input').value, '✨');
});

test('clickable profiles save bio, avatar, banner, and effects without rendering bio markup', async () => {
  await demo(); await click('View Milo James’s profile');
  assert.match(doc.querySelector('.profile-card').textContent, /@milo/); await close();
  await click('User settings'); await click('Edit profile', doc.querySelector('.modal'));
  fill('#profile-name', 'Fresh Orbit'); fill('#profile-handle', 'fresh_orbit');
  fill('#profile-bio', '<script>alert(1)</script> My orbit');
  await chooseArtwork('Choose profile picture file');
  await chooseArtwork('Choose profile banner file');
  await click('High Score', doc.querySelector('.effect-gallery'));
  await click('Save profile', doc.querySelector('.modal'));
  assert.equal(doc.querySelector('.user-details strong').textContent, 'Fresh Orbit');
  assert.equal(doc.querySelector('.user-details span').textContent, '@fresh_orbit');
  assert.ok(doc.querySelector('.user-panel .effect-arcade img'));
  await click('View Fresh Orbit’s profile');
  assert.equal(doc.querySelector('.profile-about').textContent, '<script>alert(1)</script> My orbit');
  assert.equal(doc.querySelectorAll('.profile-card script').length, 0);
  assert.match(doc.querySelector('.profile-banner img').getAttribute('src'), /^blob:/);
  assert.deepEqual(cropCalls.map(item=>item[1]),['avatar','profileBanner']);
});

test('theme presets, custom colors, JSON import/export, and malicious-theme rejection work', async () => {
  await demo(); await click('Custom themes'); await click('Daylight', doc.querySelector('.theme-presets'));
  assert.equal(doc.documentElement.style.colorScheme, 'light');
  fill('input[aria-label="Accent colour hex value"]', '#123456');
  assert.equal(doc.documentElement.style.getPropertyValue('--accent'), '#123456');
  await click('Export theme'); assert.equal(downloads.length, 1);
  const exported = await new Promise((resolve, reject) => { const reader = new win.FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = reject; reader.readAsText(downloads[0]); });
  assert.equal(JSON.parse(exported).colors.accent, '#123456');
  const input = doc.querySelector('input[aria-label="Import theme JSON"]');
  const valid = JSON.parse(exported); valid.name = 'Imported orbit'; valid.colors.accent = '#abcdef';
  Object.defineProperty(input, 'files', { configurable: true, value: [{ size: 300, text: async () => JSON.stringify(valid) }] });
  input.dispatchEvent(new win.Event('change', { bubbles: true })); await tick();
  assert.equal(doc.documentElement.style.getPropertyValue('--accent'), '#abcdef');
  valid.colors.accent = 'url(javascript:alert(1))';
  Object.defineProperty(input, 'files', { configurable: true, value: [{ size: 300, text: async () => JSON.stringify(valid) }] });
  input.dispatchEvent(new win.Event('change', { bubbles: true })); await tick();
  assert.equal(doc.documentElement.style.getPropertyValue('--accent'), '#abcdef');
  assert.match(doc.querySelector('#toast-root').textContent, /six-digit hex/);
});

test('moderator role preset can be created and assigned from member controls', async () => {
  await demo(); await click('Server settings'); await click('Roles', doc.querySelector('.management-tabs'));
  await click('Create role', doc.querySelector('.modal')); await click('Use moderator preset');
  fill('#role-name', 'QA moderator'); fill('#role-position', '40');
  assert.equal(doc.querySelectorAll('.permission-grid input:checked').length, 9);
  await click('Create role', doc.querySelector('.modal'));
  await menuMember('Milo James', 'Manage roles');
  const roleLabel = [...doc.querySelectorAll('.member-role-list label')].find(label => label.textContent.includes('QA moderator'));
  assert.ok(roleLabel); roleLabel.querySelector('input').click(); await click('Save member roles', doc.querySelector('.modal'));
  assert.match(member('Milo James').textContent, /QA moderator/);
});

test('channel overrides save and produce a read-only composer for ordinary members', async () => {
  await demo(); await click('Options for #general'); await click('Channel permissions', doc.querySelector('.context-menu'));
  assert.equal(doc.querySelectorAll('.override-row').length, 4);
  await click('Deny', doc.querySelector('[role="group"][aria-label="Send messages"]'));
  await click('Save channel permissions');
  assert.ok(doc.querySelector('#message-input'), 'Owner keeps access');
  // Render the same local-demo channel as a member without an overriding role.
  win.__qa.state.user = win.__qa.state.demoUsers.find(user => user.id === 'demo-milo');
  win.__qa.renderShell();
  assert.equal(doc.querySelector('#message-input'), null);
  assert.match(doc.querySelector('.composer-lock').textContent, /do not allow you to send/);
});

test('timeout, remove-timeout, kick, ban/unban, and member counts update together', async () => {
  await demo(); await menuMember('Milo James', 'Time out member');
  fill('#moderation-reason', 'Testing a short break'); await click('Time out member', doc.querySelector('.modal'));
  assert.match(member('Milo James').textContent, /Timed out/);
  await menuMember('Milo James', 'Remove timeout'); await click('Remove timeout', doc.querySelector('.modal'));
  assert.doesNotMatch(member('Milo James').textContent, /Timed out/);
  await menuMember('Milo James', 'Kick from server'); await click('Kick member', doc.querySelector('.modal'));
  assert.equal(member('Milo James'), undefined); assert.equal(doc.querySelector('.member-count').textContent, '4');
  await menuMember('Alex Morgan', 'Ban from server'); fill('#moderation-reason', 'QA ban'); await click('Ban member', doc.querySelector('.modal'));
  assert.equal(member('Alex Morgan'), undefined); assert.equal(doc.querySelector('.member-count').textContent, '3');
  await click('Server settings'); await click('Bans', doc.querySelector('.management-tabs'));
  assert.match(doc.querySelector('.management-content').textContent, /Alex Morgan/);
  await click('Unban', doc.querySelector('.modal'));
  assert.match(doc.querySelector('.management-content').textContent, /No members are banned/);
  assert.equal(doc.querySelector('.member-count').textContent, '3', 'Unbanning does not automatically rejoin');
});

test('server banners save through the server overview', async () => {
  await demo(); await click('Server settings');
  await chooseArtwork('Choose server banner file');
  await chooseArtwork('Choose server icon file');
  fill('#edit-server-name', 'The QA Common Room'); await click('Save server');
  assert.match(doc.querySelector('.server-cover img').getAttribute('src'), /^blob:/);
  assert.ok(doc.querySelector('.server-button.active .server-art-icon img'));
  assert.deepEqual(cropCalls.map(item=>item[1]),['serverBanner','avatar']);
  assert.equal(doc.querySelector('.server-header-title').textContent, 'The QA Common Room');
});

test('GIF uploads and video links send with safe, opt-in players', async () => {
  await demo(); await click('Send a GIF');
  await click('Upload a GIF',doc.querySelector('.tenor-picker'));
  const picker=doc.querySelector('input[aria-label="Choose GIF file"]');assert.equal(picker.accept,'image/gif');
  Object.defineProperty(picker,'files',{value:[new win.File(['GIF89a'],'wave.gif',{type:'image/gif'})]});picker.dispatchEvent(new win.Event('change'));await tick();
  assert.ok(doc.querySelector('.attachment-draft')); await click('Send message');
  assert.match(lastMessage().querySelector('.message-media img').getAttribute('src'),/^blob:/);
  assert.equal(lastMessage().querySelector('.media-caption'),null);
  assert.ok(lastMessage().querySelector('.message-media-gif'));
  cooldown(); await click('Attach a video link'); fill('#media-url', 'https://youtu.be/dQw4w9WgXcQ');
  await click('Attach to message'); await click('Send message');
  const video = lastMessage(); assert.equal(video.querySelector('iframe'), null);
  await click('Play YouTube video', video);
  assert.equal(video.querySelector('iframe').getAttribute('src'), 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ');
  cooldown(); await click('Attach a video link'); fill('#media-url', 'https://vimeo.com/123456789/abcDEF123');
  await click('Attach to message'); await click('Send message');
  await click('Play Vimeo video', lastMessage());
  assert.match(lastMessage().querySelector('iframe').getAttribute('src'), /\?h=abcDEF123$/);
  await click('Attach a video link'); fill('#media-url', 'javascript:alert(1)'); await click('Preview link');
  assert.equal(doc.querySelector('.media-preview').classList.contains('hidden'), true);
});

test('the unconfigured demo opens a clearly labeled local Tenor gallery with an external browse link',async()=>{
  await demo();await click('Send a GIF');
  const picker=doc.querySelector('.tenor-picker');assert.ok(picker);assert.equal(doc.querySelector('input[aria-label="Choose GIF file"]'),null);
  assert.equal(picker.querySelectorAll('.tenor-gif').length,12);assert.match(picker.textContent,/starter selection/i);
  const search=fill('input[aria-label="Search Tenor GIFs"]','minecraft');
  assert.equal(picker.querySelectorAll('.tenor-gif').length,1);assert.match(picker.querySelector('.tenor-gif').getAttribute('aria-label'),/Minecraft/);
  const browse=[...picker.querySelectorAll('a')].find(node=>node.textContent==='Browse more on Tenor');
  assert.equal(browse.href,'https://tenor.com/search/minecraft-gifs');assert.equal(browse.target,'_blank');assert.match(browse.rel,/noopener/);
  assert.equal(search.maxLength,80);assert.equal(requests.length,0);assert.equal(uploadCalls.length,0);
});

test('Tenor selection attaches without auto-sending and preserves the caption and source attribution',async()=>{
  await demo();fill('#message-input','Good game everyone!');const count=doc.querySelectorAll('article.message').length;
  await click('Send a GIF');await click('Choose GIF: Good game',doc.querySelector('.tenor-picker'));
  assert.equal(doc.querySelector('.tenor-picker'),null);assert.equal(doc.querySelectorAll('article.message').length,count);
  assert.equal(doc.querySelector('#message-input').value,'Good game everyone!');assert.match(doc.querySelector('.attachment-draft').textContent,/GIF ready to send/);assert.equal(doc.querySelector('.gif-draft-preview').alt,'Good game');
  assert.match(doc.querySelector('.gif-draft-preview').src,/^https:\/\/media\.tenor\.com\//);
  await click('Send message');const message=lastMessage();assert.equal(message.querySelector('.message-body').textContent,'Good game everyone!');
  assert.match(message.querySelector('.message-media img').src,/^https:\/\/media\.tenor\.com\/.+\.gif$/);
  assert.equal(message.querySelector('.media-caption'),null);
  const source=message.querySelector('.message-media-link');assert.match(source.getAttribute('aria-label'),/Tenor/);assert.match(source.href,/^https:\/\/media\.tenor\.com\//);
  assert.equal(uploadCalls.filter(call=>call[0]==='upload').length,0);assert.equal(requests.length,0);
});

test('GIF category filtering, empty search, Enter focus, and a removed Tenor image stay usable',async()=>{
  await demo();await click('Send a GIF');const picker=doc.querySelector('.tenor-picker');
  await click('Celebrate',picker);assert.ok(picker.querySelectorAll('.tenor-gif').length>0);assert.equal(button('Celebrate',picker).getAttribute('aria-pressed'),'true');
  const search=fill('input[aria-label="Search Tenor GIFs"]','nothing-matches-this-selection');assert.equal(picker.querySelectorAll('.tenor-gif').length,0);assert.match(picker.querySelector('.tenor-empty').textContent,/browse more on Tenor/);
  fill('input[aria-label="Search Tenor GIFs"]','');await click('Gaming',picker);
  search.dispatchEvent(new win.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));assert.equal(doc.activeElement,picker.querySelector('.tenor-gif'));
  const failed=picker.querySelector('.tenor-gif');failed.querySelector('img').dispatchEvent(new win.Event('error'));assert.equal(failed.disabled,true);assert.match(failed.textContent,/unavailable/);
  assert.equal(requests.length,0);
});

test('cancelled or stale GIF pickers cannot replace drafts in a different conversation or account',async()=>{
  await demo();const state=win.__qa.state,channelId=state.channelId;
  state.mediaDrafts.set(channelId,{kind:'video',url:'https://example.com/clip.mp4'});
  await click('Send a GIF');await click('Cancel',doc.querySelector('.modal'));assert.equal(state.mediaDrafts.get(channelId).kind,'video');
  await click('Send a GIF');const stale=button('Choose GIF: Good game',doc.querySelector('.tenor-picker'));state.channelId='demo-clips';stale.click();await tick();
  assert.equal(state.mediaDrafts.has('demo-clips'),false);assert.equal(state.mediaDrafts.get(channelId).kind,'video');
  state.channelId=channelId;state.session++;stale.click();await tick();assert.equal(state.mediaDrafts.get(channelId).kind,'video');
});

test('selecting a Tenor GIF replaces an unsent upload and shares normal media permissions',async()=>{
  await demo();const state=win.__qa.state,channelId=state.channelId;
  state.mode='live';state.firebaseUser={getIdToken:async()=> 'test-token'};allowRequests=true;
  win.fetch=async(...args)=>{requests.push(args);return new Response(JSON.stringify({provider:'tenor',results:[],query:'gaming'}),{status:503});};
  state.mediaDrafts.set(channelId,{kind:'upload',attachmentId:'pending-file',mime:'image/gif',name:'old.gif'});
  await click('Send a GIF');await click('Choose GIF: Good game',doc.querySelector('.tenor-picker'));
  assert.ok(uploadCalls.some(call=>call[0]==='delete'&&call[1]==='pending-file'));assert.equal(state.mediaDrafts.get(channelId).kind,'gif');
  state.uploading.add(channelId);win.__qa.renderMain();assert.equal(button('Send a GIF').disabled,true);
  state.uploading.delete(channelId);state.mode='demo';
});

const liveTenorGif={id:'9000001',title:'Minecraft victory',url:'https://media.tenor.com/qaResultAAAAAM/minecraft-victory.gif',pageUrl:'https://tenor.com/view/minecraft-victory-gif-9000001',width:320,height:240};
const liveTenorResponse=(results=[liveTenorGif],extra={})=>({provider:'tenor',results,query:'gaming',source:'public-page',cached:false,...extra});

test('live picker automatically finds Tenor GIFs, reuses cached searches, and attaches a remote result without auto-sending',async()=>{
  await demo();fill('#message-input','A victory for the squad');const state=win.__qa.state,count=doc.querySelectorAll('article.message').length;
  state.mode='live';state.firebaseUser={getIdToken:async()=> 'test-token'};allowRequests=true;
  win.fetch=async(...args)=>{requests.push(args);return new Response(JSON.stringify(liveTenorResponse()),{status:200});};
  await click('Send a GIF');assert.equal(requests.length,1);assert.equal(requests[0][0],'/v1/gifs/tenor?q=gaming');
  assert.equal(doc.querySelector('.tenor-picker').dataset.mode,'live');assert.ok(button('Choose GIF: Minecraft victory'));assert.match(doc.querySelector('.tenor-results-status').textContent,/1 GIF from Tenor/);
  await click('Cancel',doc.querySelector('.modal'));await click('Send a GIF');assert.equal(requests.length,1,'reopening the same search must use the session cache');
  await click('Choose GIF: Minecraft victory');assert.equal(doc.querySelectorAll('article.message').length,count);assert.equal(state.mediaDrafts.get(state.channelId).url,liveTenorGif.url);
  assert.equal(doc.querySelector('#message-input').value,'A victory for the squad');assert.equal(doc.querySelector('.gif-draft-preview').src,liveTenorGif.url);
  state.mode='demo';await click('Send message');assert.equal(lastMessage().querySelector('.message-media img').src,liveTenorGif.url);
  assert.equal(lastMessage().querySelector('.message-media-link').href,liveTenorGif.url);assert.equal(lastMessage().querySelector('.media-caption'),null);
});

test('closing a live GIF picker aborts its authenticated request and does not cache a late result',async()=>{
  await demo();const state=win.__qa.state;state.mode='live';state.firebaseUser={getIdToken:async()=> 'test-token'};allowRequests=true;let complete;
  win.fetch=(...args)=>{requests.push(args);return new Promise(resolve=>{complete=resolve;});};
  await click('Send a GIF');assert.equal(requests.length,1);assert.equal(requests[0][1].signal.aborted,false);
  await click('Cancel',doc.querySelector('.modal'));assert.equal(requests[0][1].signal.aborted,true);
  complete(new Response(JSON.stringify(liveTenorResponse()),{status:200}));await tick();
  assert.equal(doc.querySelector('.tenor-picker'),null);assert.equal(state.gifSearchCache.size,0);assert.equal(state.mediaDrafts.size,0);assert.equal(state.activeRequests.size,0);
});

test('navigating to another conversation disposes the active GIF picker before a late search can update it',async()=>{
  await demo();const state=win.__qa.state;state.mode='live';state.firebaseUser={getIdToken:async()=> 'test-token'};allowRequests=true;let complete;
  win.fetch=(...args)=>{requests.push(args);return new Promise(resolve=>{complete=resolve;});};
  await click('Send a GIF');state.mode='demo';await win.__qa.selectChannel('demo-gaming');assert.equal(doc.querySelector('.tenor-picker'),null);assert.equal(requests[0][1].signal.aborted,true);
  complete(new Response(JSON.stringify(liveTenorResponse()),{status:200}));await tick();assert.equal(state.gifSearchCache.size,0);assert.equal(state.mediaDrafts.size,0);
});

test('GIF requests cancelled before token retrieval do not reach the network, and sign-out clears search memory',async()=>{
  await demo();const state=win.__qa.state;state.mode='live';let tokenReady;state.firebaseUser={getIdToken:()=>new Promise(resolve=>{tokenReady=resolve;})};
  await click('Send a GIF');await click('Cancel',doc.querySelector('.modal'));tokenReady('test-token');await tick();assert.equal(requests.length,0);
  state.gifSearchCache.set('q:gaming',{expires:Date.now()+900000,results:[liveTenorGif]});state.gifSearchCache.retryAt=Date.now()+60000;
  win.__qa.clearLocalSession();assert.equal(state.gifSearchCache.size,0);assert.equal(state.gifSearchCache.retryAt,undefined);
});

test('automatic GIF search debounces typing, waits for two characters, and caches repeated category searches',async()=>{
  const calls=[],cache=new Map(),picker=gifs.createGifPicker({document:doc,onSelect:()=>{},onUpload:()=>{},cache,debounceMs:15,searchTenor:async(query)=>{calls.push(query);return liveTenorResponse();}});doc.body.append(picker);await tick();
  assert.deepEqual(calls,['gaming']);fill('input[aria-label="Search Tenor GIFs"]','m');await new Promise(resolve=>setTimeout(resolve,30));assert.deepEqual(calls,['gaming']);assert.match(picker.textContent,/at least two characters/);
  fill('input[aria-label="Search Tenor GIFs"]','mine');fill('input[aria-label="Search Tenor GIFs"]','minecraft');await new Promise(resolve=>setTimeout(resolve,35));assert.deepEqual(calls,['gaming','minecraft']);
  fill('input[aria-label="Search Tenor GIFs"]','');await tick();assert.equal(calls.length,2);await click('Reactions',picker);assert.deepEqual(calls,['gaming','minecraft','reaction']);
  await click('All GIFs',picker);assert.equal(calls.length,3);picker.dispose();
});

test('new GIF searches abort stale responses and disposed pickers cannot select or render late results',async()=>{
  const pending=[],selected=[],picker=gifs.createGifPicker({document:doc,onSelect:gif=>selected.push(gif),onUpload:()=>{},debounceMs:1,searchTenor:(query,{signal})=>new Promise(resolve=>pending.push({query,signal,resolve}))});doc.body.append(picker);
  fill('input[aria-label="Search Tenor GIFs"]','minecraft');await tick();assert.equal(pending.length,2);assert.equal(pending[0].signal.aborted,true);
  pending[1].resolve(liveTenorResponse());await tick();const selectedButton=button('Choose GIF: Minecraft victory',picker);assert.ok(selectedButton);
  pending[0].resolve(liveTenorResponse([{...liveTenorGif,title:'Stale initial result'}]));await tick();assert.equal(button('Choose GIF: Stale initial result',picker),undefined);
  fill('input[aria-label="Search Tenor GIFs"]','halo');await tick();assert.equal(pending.length,3);picker.dispose();assert.equal(pending[2].signal.aborted,true);
  pending[2].resolve(liveTenorResponse([{...liveTenorGif,title:'Late halo result'}]));await tick();selectedButton.click();assert.equal(selected.length,0);assert.equal(button('Choose GIF: Late halo result',picker),undefined);
});

test('limited live GIF searches show a labeled saved gallery and honor retry delays across new queries',async()=>{
  let calls=0;const selected=[],picker=gifs.createGifPicker({document:doc,onSelect:gif=>selected.push(gif),onUpload:()=>{},debounceMs:1,searchTenor:async()=>{calls++;throw Object.assign(new Error('Limited'),{status:429,retryAfter:60});}});doc.body.append(picker);await tick();
  assert.equal(picker.dataset.mode,'fallback');assert.match(picker.textContent,/Showing saved GIFs/);assert.equal(button('Try live search again',picker).disabled,true);assert.equal(picker.querySelectorAll('.tenor-gif').length,12);
  fill('input[aria-label="Search Tenor GIFs"]','minecraft');await tick();assert.equal(calls,1);assert.match(picker.textContent,/saved GIFs/);
  await click('Choose GIF: Minecraft thumbs-up',picker);assert.equal(selected.length,1);picker.dispose();
});

test('recently saved upstream results remain honestly labeled after the picker reopens from its client cache',async()=>{
  let calls=0;const cache=new Map(),options={document:doc,onSelect:()=>{},onUpload:()=>{},cache,searchTenor:async()=>{calls++;return liveTenorResponse(undefined,{stale:true});}};
  const first=gifs.createGifPicker(options);doc.body.append(first);await tick();assert.match(first.textContent,/recently saved Tenor results/);first.dispose();first.remove();
  const second=gifs.createGifPicker(options);doc.body.append(second);await tick();assert.equal(calls,1);assert.match(second.textContent,/recently saved Tenor results/);second.dispose();
});

test('reactions add/remove and the full supported emoji palette is available', async () => {
  await demo(); const article = doc.querySelector('article.message'); const id = article.dataset.messageId;
  await click('React to message', article); assert.equal(doc.querySelectorAll('.emoji-popover .emoji-grid button').length, EMOJI_VALUES.length);
  await click('React with 🚀');
  let message = doc.querySelector(`[data-message-id="${id}"]`);
  assert.ok(button('Remove 🚀 reaction, 1 person', message));
  cooldown(); await click('Remove 🚀 reaction, 1 person', message);
  message = doc.querySelector(`[data-message-id="${id}"]`);
  assert.equal([...message.querySelectorAll('.reaction')].some(node => node.textContent.includes('🚀')), false);
});

test('right-click menus and visible menu buttons support keyboard navigation and Escape', async () => {
  await demo(); const article = doc.querySelector('article.message');
  article.dispatchEvent(new win.MouseEvent('contextmenu', { bubbles: true, clientX: 120, clientY: 180 })); await tick();
  const menu = doc.querySelector('[role="menu"]'); assert.ok(menu);
  const first = doc.activeElement;
  menu.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  assert.notEqual(doc.activeElement, first);
  menu.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(doc.querySelector('[role="menu"]'), null);
  await click('Options for #general'); assert.ok(button('Channel permissions', doc.querySelector('.context-menu')));
  doc.querySelector('.context-menu').dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await click('Server menu'); assert.ok(button('Server settings', doc.querySelector('.context-menu')));
});

test('an unchanged live poll applies changed permissions and a denied read clears cached messages', async () => {
  await demo(); allowRequests = true;
  const state = win.__qa.state;
  state.mode = 'live'; state.user = state.demoUsers.find(user => user.id === 'demo-milo');
  state.firebaseUser = { getIdToken: async () => 'qa-token' };
  let deny = false;
  win.fetch = async (...args) => {
    requests.push(args);
    return { ok: !deny, status: deny ? 403 : 200, headers: { get: () => null }, json: async () => deny
      ? { error: { code: 'channel_private', message: 'This channel is now private.' } }
      : { unchanged: true, revision: state.views.get(state.channelId).revision, messages: [], permissions: { viewChannel: true, sendMessages: false, react: false, embedLinks: false } } };
  };
  await win.__qa.loadMessages();
  assert.equal(doc.querySelector('#message-input'), null);
  assert.equal(doc.querySelectorAll('article.message').length, 7);
  deny = true; await win.__qa.loadMessages();
  assert.equal(doc.querySelectorAll('article.message').length, 0);
  assert.match(doc.querySelector('.messages-scroll').textContent, /now private/);
  assert.equal(requests.length, 2);
});

test('leaving the demo clears drafts, attachments, and conversations', async () => {
  await demo(); fill('#message-input', 'Unsent private draft');
  await win.__qa.attachImage(new win.File(['GIF89a'],'wave.gif',{type:'image/gif'}));
  await click('Set up your own'); assert.equal(doc.querySelector('.workspace'), null);
  await demo(); assert.equal(doc.querySelector('#message-input').value, ''); assert.equal(doc.querySelector('.attachment-draft'), null);
});

test('player cards are compact nonmodal side popouts that dismiss without covering the chat', async () => {
  await demo();
  const anchor=button('View Milo James’s profile');
  anchor.getBoundingClientRect=()=>({left:950,right:982,top:110,bottom:142,width:32,height:32});
  anchor.click();await tick();
  const popout=doc.querySelector('.profile-popout');
  assert.ok(popout);assert.equal(popout.getAttribute('aria-modal'),'false');
  assert.equal(popout.style.width,'326px');assert.equal(popout.dataset.side,'left');
  assert.equal(doc.querySelector('.modal-overlay'),null);assert.equal(doc.body.style.overflow,'');
  assert.ok(Number.parseFloat(popout.style.left)>=12);
  assert.ok(Number.parseFloat(popout.style.left)+326<=win.innerWidth-12);
  assert.ok(doc.querySelector('#message-input'));
  doc.querySelector('.channel-header').dispatchEvent(new win.MouseEvent('click',{bubbles:true}));
  assert.equal(doc.querySelector('.profile-popout'),null);
  anchor.click();await tick();
  doc.querySelector('.profile-popout').dispatchEvent(new win.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  assert.equal(doc.querySelector('.profile-popout'),null);assert.equal(doc.activeElement,anchor);
});

test('profile popouts clamp to a small viewport and only one card is open', async () => {
  await demo();Object.defineProperty(win,'innerWidth',{configurable:true,value:300});Object.defineProperty(win,'innerHeight',{configurable:true,value:340});
  await click('View Milo James’s profile');
  let popout=doc.querySelector('.profile-popout');
  assert.equal(popout.style.width,'276px');assert.equal(popout.style.maxHeight,'316px');assert.equal(popout.style.left,'12px');
  await click('View Ivy Park’s profile');
  assert.equal(doc.querySelectorAll('.profile-popout').length,1);
  assert.match(doc.querySelector('.profile-popout').textContent,/@ivy/);
  await close();assert.equal(doc.querySelector('.profile-popout'),null);
});

test('a late profile request cannot reopen a dismissed player card', async () => {
  await demo();allowRequests=true;
  win.__qa.state.mode='live';win.__qa.state.firebaseUser={getIdToken:async()=>'qa-token'};
  let resolveRequest;
  win.fetch=(...args)=>{requests.push(args);return new Promise(resolve=>{resolveRequest=resolve;});};
  await click('View Milo James’s profile');
  assert.ok(doc.querySelector('.profile-popout'));await close();
  resolveRequest({ok:true,status:200,headers:{get:()=>null},json:async()=>({profile:{id:'demo-milo',displayName:'Late profile',handle:'milo'},relationship:'friends'})});await tick();
  assert.equal(doc.querySelector('.profile-popout'),null);assert.equal(requests.length,1);
});

test('gaming profile effects have layered decorations and motion can be reduced', async () => {
  await demo();assert.equal(doc.documentElement.style.getPropertyValue('--accent'),'#6ee7f5');
  assert.ok(doc.querySelector('.effect-ringworld .gcfx-avatar-frame')); 
  await click('User settings');await click('Edit profile');
  for(const name of ['Clean','Ringworld','Los Santos','Vice Nights','Overworld','Neon District','Midnight Run','High Score'])assert.ok(button(name,doc.querySelector('.effect-gallery')));
  await click('Vice Nights',doc.querySelector('.effect-gallery'));
  assert.ok(doc.querySelector('.profile-preview .effect-vice_city .gcfx-avatar-frame'));
  assert.ok(doc.querySelector('.profile-editor-banner .gcfx-vice-car'));
  assert.equal(doc.querySelectorAll('.effect-gallery .gcfx').length,8);
  await close();await click('Custom themes');
  const checkbox=doc.querySelector('.motion-control input');assert.ok(checkbox);checkbox.click();
  assert.ok(doc.documentElement.classList.contains('reduce-motion'));
  assert.equal(win.localStorage.getItem('gambcord-reduced-motion'),'true');
});

test('existing messages do not replay entry animations when their list refreshes', async () => {
  await demo();assert.equal(doc.querySelectorAll('.message-enter').length,7);
  win.__qa.renderMessages(false);assert.equal(doc.querySelectorAll('.message-enter').length,0);
  fill('#message-input','Next round?');await click('Send message');assert.equal(doc.querySelectorAll('.message-enter').length,1);
});

test('local-demo voice entry explains setup and never starts a pretend call', async () => {
  await demo();await click('squad-lounge');
  assert.match(doc.querySelector('.modal').textContent,/local demo does not connect a microphone/);
  assert.match(doc.querySelector('.modal').textContent,/Up to 6 people/);
  assert.equal(voiceMock,null);assert.equal(doc.querySelector('#voice-root'),null);
});

test('voice joins muted, exposes working call controls, and leaves on account cleanup', async () => {
  await demo();win.__qa.state.mode='live';win.__qa.stopPolling();
  await click('squad-lounge');
  assert.equal(voiceCalls.find(call=>call[0]==='join')[1].muted,true);
  assert.ok(doc.querySelector('.workspace.has-voice'));
  assert.match(doc.querySelector('.voice-dock').textContent,/mic off/);
  await click('Turn on microphone');assert.equal(voiceMock.snapshot.muted,false);
  await click('Deafen');assert.equal(voiceMock.snapshot.deafened,true);
  await click('Undeafen');assert.equal(voiceMock.snapshot.deafened,false);
  await click('Share screen');assert.equal(voiceMock.snapshot.sharing,true);
  assert.equal(doc.querySelector('.voice-screen-card video').muted,true,'Local preview never feeds back local audio');
  await click('Stop screen sharing');assert.equal(doc.querySelector('.voice-screen-card'),null);
  win.__qa.clearLocalSession();assert.equal(voiceMock.snapshot.status,'idle');
  assert.equal(doc.querySelector('#voice-root').hidden,true);assert.ok(voiceCalls.some(call=>call[0]==='leave'));
});

test('voice media elements stay attached across peer state changes and text navigation', async () => {
  await demo();win.__qa.state.mode='live';win.__qa.stopPolling();await click('squad-lounge');
  const stream={kind:'remote-mic'},screenStream={kind:'remote-screen'};
  voiceMock.snapshot.participants.push({id:'demo-milo',profile:win.__qa.state.demoUsers.find(user=>user.id==='demo-milo'),isSelf:false,muted:false,deafened:false,sharing:true,connectionState:'connected',stream,screenStream});voiceMock.emit();await tick();
  const audio=doc.querySelector('.voice-media-bin audio'),video=doc.querySelector('.voice-screen-card video'),parent=video.parentElement;
  assert.equal(audio.srcObject,stream);assert.equal(video.srcObject,screenStream);
  await click('Deafen');assert.equal(audio.muted,true);assert.equal(video.muted,true);
  assert.equal(doc.querySelector('.voice-screen-card video'),video);assert.equal(video.parentElement,parent);
  win.__qa.state.channelId='demo-gaming';win.__qa.renderMain();
  assert.equal(doc.querySelector('.voice-screen-card video'),video);assert.equal(doc.querySelector('.voice-media-bin audio'),audio);
  assert.match(doc.querySelector('.voice-dock').textContent,/squad-lounge/);
  await click('Leave voice');assert.equal(audio.srcObject,null);assert.equal(video.srcObject,null);
  assert.equal(doc.querySelector('.voice-media-bin audio'),null);
});

test('blocked autoplay offers a user gesture to enable the existing call audio', async () => {
  await demo();win.__qa.state.mode='live';win.__qa.stopPolling();await click('squad-lounge');
  win.HTMLMediaElement.prototype.play=function(){return Promise.reject(new Error('Autoplay blocked'));};
  voiceMock.snapshot.participants.push({id:'demo-milo',profile:{id:'demo-milo',displayName:'Milo James',handle:'milo'},isSelf:false,muted:false,connectionState:'connected',stream:{kind:'mic'}});voiceMock.emit();await tick();
  assert.ok(button('Enable call audio'));
  win.HTMLMediaElement.prototype.play=function(){voiceCalls.push(['unblocked',this]);return Promise.resolve();};
  await click('Enable call audio');assert.ok(voiceCalls.some(call=>call[0]==='unblocked'));
  assert.equal(button('Enable call audio'),undefined);
});

test('successful moderation responses surface delayed voice revocation separately', async () => {
  await demo();allowRequests=true;win.__qa.state.mode='live';win.__qa.state.firebaseUser={getIdToken:async()=>'qa-token'};
  win.fetch=async(...args)=>{requests.push(args);return{ok:true,status:200,headers:{get:()=>null},json:async()=>({ok:true,voiceWarning:'Moderation saved. Voice access will expire within 90 seconds.'})};};
  const result=await win.__qa.api('/v1/test',{method:'POST',body:{}});
  assert.equal(result.ok,true);assert.match(doc.querySelector('#toast-root').textContent,/Moderation saved\. Voice access/);
});

test('opening a profile again from its context menu keeps the original anchor and Escape target', async () => {
  await demo();const anchor=button('View Milo James’s profile');anchor.getBoundingClientRect=()=>({left:950,right:982,top:160,bottom:192,width:32,height:32});
  anchor.click();await tick();const originalLeft=doc.querySelector('.profile-popout').style.left;
  await click('Profile actions');await click('View profile',doc.querySelector('.context-menu'));
  assert.equal(doc.querySelector('.profile-popout').style.left,originalLeft);
  doc.querySelector('.profile-popout').dispatchEvent(new win.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  assert.equal(doc.activeElement,anchor);
});

test('a friend action keeps the measured popout position after its old row is replaced', async () => {
  await demo();await click('GambCord home');const anchor=button('View Milo James’s profile');
  anchor.getBoundingClientRect=()=>anchor.isConnected?{left:400,right:438,top:160,bottom:198,width:38,height:38}:{left:0,right:0,top:0,bottom:0,width:0,height:0};
  anchor.click();await tick();const oldCard=doc.querySelector('.profile-popout'),position={left:oldCard.style.left,top:oldCard.style.top};
  await click('Unfriend',oldCard);assert.equal(anchor.isConnected,false);
  const current=doc.querySelector('.profile-popout');assert.equal(current.style.left,position.left);assert.equal(current.style.top,position.top);
  current.dispatchEvent(new win.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
  assert.notEqual(doc.activeElement,doc.body);assert.ok(doc.activeElement.isConnected);assert.equal(doc.activeElement.closest('.profile-popout'),null);
});

test('refreshing a profile preserves its focused action without taking focus from the conversation', async () => {
  await demo();allowRequests=true;win.__qa.state.mode='live';win.__qa.state.firebaseUser={getIdToken:async()=>'qa-token'};
  let resolveRequest;win.fetch=(...args)=>{requests.push(args);return new Promise(resolve=>{resolveRequest=resolve;});};
  const finish=()=>resolveRequest({ok:true,status:200,headers:{get:()=>null},json:async()=>({profile:{...win.__qa.state.demoUsers.find(user=>user.id==='demo-milo'),bio:'Fresh profile'},relationship:'friends'})});
  await click('View Milo James’s profile');button('Message',doc.querySelector('.profile-popout')).focus();finish();await tick();
  assert.equal(doc.activeElement,button('Message',doc.querySelector('.profile-popout')));await close();
  await click('View Milo James’s profile');const input=doc.querySelector('#message-input');input.focus();finish();await tick();
  assert.equal(doc.activeElement,input);assert.ok(doc.querySelector('.profile-popout'));
});

test('server voice channels are dedicated rooms without a composer or message polling', async () => {
  await demo();
  assert.equal(button('Join voice'),undefined,'Text channels do not start voice calls');
  assert.match(doc.querySelector('.sidebar-scroll').textContent,/Voice channels/);
  await click('squad-lounge');await close();
  assert.ok(doc.querySelector('.voice-channel-home'));
  assert.equal(doc.querySelector('#message-input'),null);
  assert.equal(doc.querySelector('.messages-scroll'),null);
  const state=win.__qa.state;state.mode='live';
  await win.__qa.loadMessages();assert.equal(state.pollTimer,null);
  await click('Join voice');
  assert.equal(voiceCalls.filter(call=>call[0]==='join').length,1);
  await click('squad-lounge');
  assert.equal(voiceCalls.filter(call=>call[0]==='join').length,1,'Selecting the same room does not spend a new join');
});

test('new channels can be voice rooms and DMs retain their call button', async () => {
  await demo();await click('Create a channel');
  fill('#channel-name','raid-party');fill('#channel-kind','voice');
  await click('Create channel',doc.querySelector('.modal'));
  assert.equal(win.__qa.state.channels.find(channel=>channel.name==='raid-party').kind,'voice');
  assert.ok(doc.querySelector('.voice-channel-home'));assert.equal(doc.querySelector('#message-input'),null);
  if(doc.querySelector('.modal'))await close();
  await click('GambCord home');await click('Message Milo James');
  assert.ok(button('Start call'));assert.ok(doc.querySelector('#message-input'));
  win.__qa.state.mode='live';await click('Start call');
  assert.equal(voiceMock.snapshot.channelId,'demo-dm-milo');
});

test('friend groups create, add friends, send messages, remove members, and leave', async () => {
  await demo();await click('GambCord home');await click('Create a group chat');
  assert.equal(doc.querySelectorAll('.friend-check-row').length,2,'Only accepted friends can be selected');
  fill('#group-name','Weekend raiders');doc.querySelector('input[aria-label="Add Milo James"]').click();
  await click('Create group',doc.querySelector('.modal'));
  assert.equal(doc.querySelector('.channel-header h2').textContent,'Weekend raiders');
  assert.equal(doc.querySelector('.member-count').textContent,'2');
  assert.ok(button('Start call'));assert.match(doc.querySelector('.channel-intro').textContent,/YOUR PRIVATE PARTY/);
  fill('#message-input','Ready for the next raid?');await click('Send message');
  assert.equal(lastMessage().querySelector('.message-body').textContent,'Ready for the next raid?');
  await click('Conversation options');await click('Add friends');
  assert.equal(doc.querySelectorAll('.friend-check-row').length,1);
  doc.querySelector('input[aria-label="Add Ivy Park"]').click();await click('Add selected friends');
  assert.equal(doc.querySelector('.member-count').textContent,'3');
  await click('Conversation options');fill('#group-name','Friday raid');await click('Save name');
  assert.equal(doc.querySelector('.channel-header h2').textContent,'Friday raid');
  const milo=[...doc.querySelectorAll('.group-manage-member')].find(node=>node.textContent.includes('Milo'));
  await click('Remove',milo);assert.equal(doc.querySelector('.member-count').textContent,'2');
  await click('Leave group');assert.equal(win.__qa.state.groups.length,0);
  assert.equal(doc.querySelector('.channel-header h2').textContent,'Friends');
});

test('ordinary group members cannot add friends or remove other members', async () => {
  await demo();await click('GambCord home');await click('Create a group chat');fill('#group-name','Squad');
  doc.querySelector('input[aria-label="Add Milo James"]').click();await click('Create group');
  win.__qa.state.user=win.__qa.state.demoUsers.find(user=>user.id==='demo-milo');win.__qa.renderShell();
  await click('Conversation options');assert.equal(button('Add friends',doc.querySelector('.modal')),undefined);
  assert.equal(button('Remove',doc.querySelector('.modal')),undefined);assert.ok(button('Leave group'));
});

test('blocking removes friendship, hides shared messages and media, and unblocking does not refriend', async () => {
  await demo();const state=win.__qa.state;
  state.demoMessages.get('demo-general').find(message=>message.author.id==='demo-milo').media={kind:'gif',url:'https://media.example.com/blocked.gif'};
  await win.__qa.loadMessages();assert.ok(doc.querySelector('img[src="https://media.example.com/blocked.gif"]'));
  await menuMember('Milo James','Block person');await click('Block person',doc.querySelector('.modal'));
  assert.equal(state.blocked.length,1);assert.equal(state.friends.some(user=>user.id==='demo-milo'),false);
  assert.equal(doc.querySelector('img[src="https://media.example.com/blocked.gif"]'),null);
  assert.ok(doc.querySelector('.blocked-message'));assert.doesNotMatch(doc.querySelector('.messages-scroll').textContent,/headset charged/);
  await click('View Milo James’s profile');
  const card=doc.querySelector('.profile-popout');assert.equal([...card.querySelectorAll('button')].filter(node=>cleanText(node)==='Unblock').length,1);
  assert.equal(button('Message',card),undefined);assert.equal(button('Add friend',card),undefined);await close();
  await win.__qa.selectChannel('demo-dm-milo');
  assert.equal(doc.querySelector('#message-input'),null);assert.match(doc.querySelector('.composer-lock').textContent,/You blocked this person/);
  assert.equal(button('Start call').disabled,true,'Blocked private calls cannot be started');
  await click('GambCord home');await click('Blocked');await click('Unblock',doc.querySelector('.friend-row'));
  assert.equal(state.blocked.length,0);assert.equal(state.friends.some(user=>user.id==='demo-milo'),false);
  await win.__qa.selectChannel('demo-general');assert.match(doc.querySelector('.messages-scroll').textContent,/headset charged/);
});

test('block changes suppress voice peers and clear the previous account block list at logout', async () => {
  await demo();const state=win.__qa.state;state.mode='live';await click('squad-lounge');
  const milo=state.demoUsers.find(user=>user.id==='demo-milo');voiceMock.snapshot.participants.push({id:milo.id,profile:milo,muted:false,stream:{name:'peer-mic'}});voiceMock.emit();
  assert.ok(doc.querySelector('.voice-media-bin audio'));
  state.mode='demo';await win.__qa.setBlocked(milo,true);
  assert.equal(doc.querySelector('.voice-media-bin audio'),null);
  assert.ok(voiceCalls.some(call=>call[0]==='blocked'&&call[1].includes(milo.id)));
  win.__qa.clearLocalSession();assert.deepEqual(voiceCalls.filter(call=>call[0]==='blocked').at(-1)[1],[]);
});

test('image uploads support picker, drop, and paste while rejecting video files and oversized GIFs', async () => {
  await demo();await click('Upload an image or GIF');
  const picker=doc.querySelector('input[aria-label="Choose image or GIF file"]');assert.match(picker.accept,/image\/gif/);assert.doesNotMatch(picker.accept,/video/);
  const file=new win.File(['png bytes'],'squad.png',{type:'image/png'});
  Object.defineProperty(picker,'files',{value:[file]});picker.dispatchEvent(new win.Event('change'));await tick();
  assert.match(doc.querySelector('.attachment-draft').textContent,/squad.png/);await click('Remove attachment');
  assert.ok(revoked.length,'Removing a local draft revokes its preview URL');
  const drop=new win.Event('drop',{bubbles:true,cancelable:true});Object.defineProperty(drop,'dataTransfer',{value:{files:[file]}});doc.querySelector('.composer').dispatchEvent(drop);await tick();
  assert.equal(drop.defaultPrevented,true);assert.ok(doc.querySelector('.attachment-draft'));await click('Remove attachment');
  const paste=new win.Event('paste',{bubbles:true,cancelable:true});Object.defineProperty(paste,'clipboardData',{value:{files:[file]}});doc.querySelector('#message-input').dispatchEvent(paste);await tick();
  assert.equal(paste.defaultPrevented,true);await click('Send message');assert.match(lastMessage().querySelector('img').src,/^blob:/);
  await win.__qa.attachImage(new win.File(['mp4'],'clip.mp4',{type:'video/mp4'}));assert.match(doc.querySelector('#toast-root').textContent,/Videos must be sent as links/);
  await win.__qa.attachImage({name:'huge.gif',type:'image/gif',size:1024*1024+1});assert.equal(win.__qa.state.mediaDrafts.size,0);assert.match(doc.querySelector('#toast-root').textContent,/1 MiB/);
});

test('live uploads use the private attachment helper and deletion releases an unsent upload', async () => {
  await demo();const state=win.__qa.state;state.mode='live';
  const file=new win.File(['gif bytes'],'animation.gif',{type:'image/gif'});await win.__qa.attachImage(file);
  assert.equal(uploadCalls[0][0],'upload');assert.equal(uploadCalls[0][1],file);assert.equal(uploadCalls[0][2],'demo-general');
  const media=state.mediaDrafts.get('demo-general');assert.equal(media.kind,'upload');assert.equal(media.attachmentId,'test-upload-1');
  state.views.get('demo-general').messages.push({id:'uploaded',channelId:'demo-general',author:state.user,body:'A GIF',createdAt:Date.now(),media});
  win.__qa.renderMessages();await tick();assert.equal(lastMessage().querySelector('.message-media img').src,'blob:https://gambcord.example/test-upload-1');
  assert.ok(uploadCalls.some(call=>call[0]==='get'));assert.equal(doc.querySelectorAll('[src*="qa-token"],[href*="qa-token"]').length,0);
  await click('Remove attachment');assert.ok(uploadCalls.some(call=>call[0]==='delete'&&call[1]==='test-upload-1'));
  win.__qa.clearLocalSession();assert.ok(uploadCalls.some(call=>call[0]==='clear'));
});

test('uploaded images wait for visibility and detached observations are cleaned up', async () => {
  await demo();const state=win.__qa.state;state.mode='live';let onIntersect;const observed=new Set(),unobserved=[];
  win.IntersectionObserver=class{constructor(callback){onIntersect=callback;}observe(node){observed.add(node);}unobserve(node){observed.delete(node);unobserved.push(node);}disconnect(){observed.clear();}};
  state.views.get('demo-general').messages.push({id:'lazy-upload',channelId:'demo-general',author:state.user,body:'Lazy image',createdAt:Date.now(),media:{kind:'upload',attachmentId:'test-lazy',mime:'image/png',name:'lazy.png'}});
  win.__qa.renderMessages();await tick();const oldImage=doc.querySelector('.uploaded-media');
  assert.equal(uploadCalls.filter(call=>call[0]==='get').length,0);assert.ok(observed.has(oldImage));
  win.__qa.renderMessages();await tick();const current=doc.querySelector('.uploaded-media');
  assert.ok(unobserved.includes(oldImage));assert.equal(observed.has(oldImage),false);assert.ok(observed.has(current));
  onIntersect([{target:current,isIntersecting:true}]);await tick();
  assert.equal(uploadCalls.filter(call=>call[0]==='get').length,1);assert.match(current.querySelector('img').src,/^blob:/);
  assert.equal(observed.size,0);
});

test('file pickers retain their original channel and late uploads are discarded after logout', async () => {
  await demo();const state=win.__qa.state;state.mode='live';let finish;
  win.__uploadImplementation=()=>new Promise(resolve=>{finish=resolve;});
  const file=new win.File(['png'],'original.png',{type:'image/png'});
  await click('Upload an image or GIF');const picker=doc.querySelector('input[aria-label="Choose image or GIF file"]');
  state.channelId='demo-gaming';win.__qa.renderMain();
  Object.defineProperty(picker,'files',{value:[file]});picker.dispatchEvent(new win.Event('change'));await tick();
  assert.equal(uploadCalls.find(call=>call[0]==='upload')[2],'demo-general');
  finish({kind:'upload',attachmentId:'original-channel',name:file.name,mime:file.type,size:file.size});await tick();
  assert.equal(state.mediaDrafts.get('demo-general').attachmentId,'original-channel');assert.equal(state.mediaDrafts.has('demo-gaming'),false);
  assert.equal(doc.querySelector('.attachment-draft'),null,'The new channel cannot send the previous channel’s attachment');
  const late=win.__qa.attachImage(file);await tick();win.__qa.clearLocalSession();
  finish({kind:'upload',attachmentId:'after-logout',name:file.name,mime:file.type,size:file.size});await late;
  assert.equal(state.mediaDrafts.size,0);assert.equal(state.sendPending.size,0);assert.equal(state.uploading.size,0);
  assert.ok(uploadCalls.some(call=>call[0]==='clear'));
});

test('video link picker rejects images and preserves legacy image message display', async () => {
  await demo();await click('Attach a video link');fill('#media-url','https://images.example.com/squad.png');await click('Attach to message');
  assert.ok(doc.querySelector('.modal'));assert.match(doc.querySelector('.modal-error').textContent,/Images and GIFs must use the upload picker/);
  assert.equal(win.__qa.state.mediaDrafts.size,0);await close();
  const item=win.__qa.state.views.get('demo-general').messages[0];item.media={kind:'image',url:'https://images.example.com/legacy.png'};win.__qa.renderMessages();
  assert.ok(doc.querySelector('img[src="https://images.example.com/legacy.png"]'));
});

test('password recovery is anonymous, generic, and locally rate limited', async () => {
  allowRequests=true;
  win.fetch=async(...args)=>{requests.push(args);return{ok:true,status:202,headers:{get:()=>null},json:async()=>({ok:true,message:'If a matching account exists, recovery instructions will be emailed.',retryAfter:60})};};
  win.__qa.showAccountRecovery('password','someone@example.com');await click('Send reset link');
  assert.equal(requests.length,1);assert.match(requests[0][0],/\/v1\/recovery\/password$/);
  assert.deepEqual(JSON.parse(requests[0][1].body),{email:'someone@example.com'});assert.equal(requests[0][1].headers.Authorization,undefined);
  assert.match(doc.querySelector('#toast-root').textContent,/If a matching account exists/);
  win.__qa.showAccountRecovery('password','someone@example.com');await click('Send reset link');
  assert.equal(requests.length,1);assert.match(doc.querySelector('.modal-error').textContent,/Please wait/);
  assert.equal(win.__qa.state.authSdk,null,'Recovery does not call Firebase directly from this form');
});

test('username recovery honours backend Retry-After and keeps the email out of the URL', async () => {
  allowRequests=true;
  win.fetch=async(...args)=>{requests.push(args);return{ok:false,status:429,headers:{get:()=>null},json:async()=>({error:{message:'Recovery requests are limited. Try again later.',code:'recovery_rate',retryAfter:600}})};};
  win.__qa.showAccountRecovery('username','someone@example.com');await click('Send username recovery link');
  assert.equal(requests.length,1);assert.match(requests[0][0],/\/v1\/recovery\/username$/);
  assert.match(doc.querySelector('.modal-error').textContent,/Recovery requests are limited/);
  assert.equal(win.sessionStorage.getItem('gambcord-recovery-email'),'someone@example.com');assert.equal(win.location.href.includes('someone'),false);
  await click('Send username recovery link');assert.equal(requests.length,1);assert.match(doc.querySelector('.modal-error').textContent,/Please wait/);
  assert.ok(Number(win.localStorage.getItem('gambcord-recovery-username-someone@example.com'))>Date.now()+590000);
});

test('a username email link reveals the current user handle only after successful sign-in', async () => {
  allowRequests=true;const state=win.__qa.state;let verifiedEmail=null;
  const user={uid:'verified',email:'owner@example.com',emailVerified:true,getIdToken:async()=>'verified-token'};
  state.auth={};state.authSdk={signInWithEmailLink:async(auth,email,url)=>{assert.ok(url.includes('oobCode=one-time'));verifiedEmail=email;return{user};}};
  const bootstrap={user:{id:'verified',displayName:'Verified owner',handle:'private_handle',color:'#123456'},servers:[],channels:[],groups:[],dms:[],blocked:[],privacyRevision:0};
  win.fetch=async(...args)=>{requests.push(args);return{ok:true,status:200,headers:{get:()=>null},json:async()=>args[0].endsWith('/friends')?{friends:[],incoming:[],outgoing:[]}:bootstrap};};
  win.history.replaceState(null,'','?mode=signIn&oobCode=one-time&recover=username');win.__qa.showEmailLinkRecovery();
  assert.doesNotMatch(doc.body.textContent,/@private_handle/);fill('#recovery-email','owner@example.com');await click('Verify email and show username');await tick();
  assert.equal(verifiedEmail,'owner@example.com');assert.equal(doc.querySelector('.recovered-handle').textContent,'@private_handle');
  assert.equal(win.location.search,'');assert.equal(state.firebaseUser.uid,'verified');
});

test('account and profile fields show explicit username, password, and bio limits', async () => {
  win.__qa.setConfigured(true);win.__qa.state.authMode='signup';win.__qa.renderLanding();
  const password=doc.querySelector('#password');assert.equal(password.minLength,8);assert.equal(password.maxLength,128);
  fill('#password','not-a-real-secret');assert.match(password.parentElement.querySelector('.field-counter').textContent,/17 \/ 128/);
  assert.equal(doc.querySelector('#displayName').maxLength,40);
  win.__qa.setConfigured(false);win.__qa.renderLanding();await demo();await click('User settings');await click('Edit profile');
  assert.equal(doc.querySelector('#profile-handle').minLength,3);assert.equal(doc.querySelector('#profile-handle').maxLength,24);
  assert.equal(doc.querySelector('#profile-bio').maxLength,300);fill('#profile-bio','GG');
  assert.equal(doc.querySelector('#profile-bio').parentElement.querySelector('.field-counter').textContent,'2 / 300');
});

test('camera and screen sharing render independently and server mute only disables audio controls', async () => {
  await demo();win.__qa.state.mode='live';await click('squad-lounge');
  assert.equal(voiceMock.snapshot.cameraOn,false);await click('Turn on camera');await click('Share screen');
  const camera=doc.querySelector('.voice-camera-card video'),screen=doc.querySelector('.voice-screen-card:not(.voice-camera-card) video');
  assert.ok(camera);assert.ok(screen);assert.notEqual(camera,screen);assert.equal(camera.muted,true);assert.equal(camera.srcObject,voiceMock.snapshot.localCamera);
  voiceMock.snapshot.permissions={speak:false,share:true,camera:true,serverMuted:true};voiceMock.snapshot.muted=true;voiceMock.emit();
  assert.equal(button('Turn on microphone').disabled,true);assert.equal(button('Turn off camera').disabled,false);assert.equal(button('Stop screen sharing').disabled,false);
  assert.match(doc.querySelector('.voice-dock-note').textContent,/moderator muted you/);
  assert.equal(doc.querySelector('.voice-camera-card video'),camera);assert.equal(doc.querySelector('.voice-screen-card:not(.voice-camera-card) video'),screen);
  await click('Turn off camera');assert.equal(camera.srcObject,null);assert.equal(doc.querySelector('.voice-camera-card'),null);assert.ok(doc.querySelector('.voice-screen-card video'));
  await click('Turn on camera');await click('Leave voice');assert.equal(screen.srcObject,null);assert.equal(doc.querySelector('.voice-camera-card'),null);
});

test('server voice mute uses moderator hierarchy and exposes a reversible member action', async () => {
  await demo();await menuMember('Milo James','Server mute in voice');
  assert.equal(win.__qa.state.members.get('demo-club').find(user=>user.id==='demo-milo').voiceMuted,true);
  assert.match(member('Milo James').textContent,/Server muted in voice/);
  await menuMember('Milo James','Remove server voice mute');assert.equal(win.__qa.state.members.get('demo-club').find(user=>user.id==='demo-milo').voiceMuted,false);
  win.__qa.state.user=win.__qa.state.demoUsers.find(user=>user.id==='demo-sam');win.__qa.renderShell();
  await click('Options for You');assert.equal(button('Server mute in voice',doc.querySelector('.context-menu')).disabled,true,'Moderator cannot mute the owner');
});

test('message polls include privacy revision and discard other cached conversations on privacy changes', async () => {
  await demo();allowRequests=true;const state=win.__qa.state;state.mode='live';state.firebaseUser={getIdToken:async()=>'qa-token'};
  state.views.set('demo-gaming',{messages:[{body:'Old private cache'}],revision:1,privacyRevision:0,loaded:true});
  state.views.get('demo-general').privacyRevision=0;
  win.fetch=async(...args)=>{requests.push(args);return{ok:true,status:200,headers:{get:()=>null},json:async()=>({messages:[],revision:2,privacyRevision:1,permissions:{viewChannel:true,sendMessages:true,embedLinks:true},nextCursor:null})};};
  await win.__qa.loadMessages();assert.match(requests[0][0],/knownPrivacyRevision=0/);
  assert.equal(state.views.has('demo-gaming'),false);assert.equal(state.views.get('demo-general').privacyRevision,1);
  assert.equal(doc.querySelectorAll('article.message').length,0);
});

test('profile and server artwork use cropped files and pending asset IDs instead of URL fields', async()=>{
  await demo();const state=win.__qa.state;state.mode='live';state.firebaseUser={getIdToken:async()=> 'qa-token'};allowRequests=true;
  win.fetch=async(url,options)=>{requests.push([url,options]);const body=JSON.parse(options.body);return{ok:true,status:200,headers:{get:()=>null},json:async()=>url.endsWith('/v1/profile')?{user:{...state.user,...body}}:{server:{...state.servers.find(s=>s.id===state.serverId),...body}}};};
  const cropped=new win.File(['cropped webp'],'cropped.webp',{type:'image/webp'});win.__cropImplementation=async()=>cropped;
  win.__qa.showEditProfile();assert.equal(doc.querySelector('#profile-avatar'),null);assert.equal(doc.querySelector('#profile-banner'),null);
  await chooseArtwork('Choose profile picture file');await chooseArtwork('Choose profile banner file');
  assert.ok(uploadCalls.filter(c=>c[0]==='artwork-upload').every(c=>c[1]===cropped));
  assert.deepEqual(uploadCalls.filter(c=>c[0]==='artwork-upload').map(c=>c[2].kind),['avatar','banner']);
  await click('Save profile');const saved=JSON.parse(requests[0][1].body);assert.match(saved.avatarAssetId,/^artwork-/);assert.match(saved.bannerAssetId,/^artwork-/);assert.equal(saved.avatarUrl,'');assert.equal(saved.bannerUrl,'');
  assert.equal(uploadCalls.filter(c=>c[0]==='artwork-delete').length,0,'Saving committed images must not delete them');
  await click('Server settings');assert.equal(doc.querySelector('#server-banner-url'),null);await chooseArtwork('Choose server icon file');await chooseArtwork('Choose server banner file');
  const serverCalls=uploadCalls.filter(c=>c[0]==='artwork-upload').slice(2);assert.deepEqual(serverCalls.map(c=>[c[2].kind,c[2].serverId]),[['icon','demo-club'],['banner','demo-club']]);
  await click('Save server');const serverSaved=JSON.parse(requests.at(-1)[1].body);assert.match(serverSaved.iconAssetId,/^artwork-/);assert.match(serverSaved.bannerAssetId,/^artwork-/);assert.equal(serverSaved.bannerUrl,'');await close();assert.equal(uploadCalls.filter(c=>c[0]==='artwork-delete').length,0);
});

test('adjusting and cancelling artwork releases pending files, while cancelled crop preserves the existing image',async()=>{
  await demo();const state=win.__qa.state;state.mode='live';state.user.avatarAssetId='committed-avatar';win.__qa.showEditProfile();
  win.__cropImplementation=async()=>null;await chooseArtwork('Choose profile picture file');assert.equal(uploadCalls.filter(c=>c[0]==='artwork-upload').length,0);assert.ok(doc.querySelector('.artwork-picker.square img').src.endsWith('/committed-avatar'));
  win.__cropImplementation=async file=>file;await chooseArtwork('Choose profile picture file');const first=uploadCalls.find(c=>c[0]==='artwork-get'&&c[1].startsWith('artwork-'))?.[1];assert.ok(first);
  await click('Adjust crop',doc.querySelector('.artwork-picker.square'));assert.equal(uploadCalls.filter(c=>c[0]==='artwork-upload').length,2);assert.ok(uploadCalls.some(c=>c[0]==='artwork-delete'&&c[1]===first));
  await close();assert.equal(uploadCalls.filter(c=>c[0]==='artwork-delete').length,2);assert.equal(uploadCalls.some(c=>c[0]==='artwork-delete'&&c[1]==='committed-avatar'),false);
});

test('artwork removal is explicit and saving unrelated profile changes keeps existing legacy images',async()=>{
  await demo();const state=win.__qa.state;state.mode='live';state.firebaseUser={getIdToken:async()=> 'qa-token'};allowRequests=true;state.user.avatarUrl='https://images.example.com/legacy.png';state.user.bannerAssetId='committed-banner';
  win.fetch=async(url,options)=>{requests.push([url,options]);if(url.endsWith('/voice-presence'))return new Response(JSON.stringify({serverId:state.serverId,channels:[]}),{status:200});assert.equal(url,'/v1/profile');const body=JSON.parse(options.body);return{ok:true,status:200,headers:{get:()=>null},json:async()=>({user:{...state.user,...body}})};};
  win.__qa.showEditProfile();fill('#profile-bio','Unrelated edit');await click('Save profile');const keep=JSON.parse(requests[0][1].body);assert.equal(Object.hasOwn(keep,'avatarAssetId'),false);assert.equal(Object.hasOwn(keep,'avatarUrl'),false);assert.equal(Object.hasOwn(keep,'bannerAssetId'),false);
  win.__qa.showEditProfile();await click('Remove profile picture');await click('Remove profile banner');await click('Save profile');const updates=requests.filter(([url])=>url==='/v1/profile');assert.equal(updates.length,2);const removed=JSON.parse(updates[1][1].body);assert.equal(removed.avatarAssetId,null);assert.equal(removed.bannerAssetId,null);assert.equal(removed.avatarUrl,'');assert.equal(removed.bannerUrl,'');
  assert.equal(uploadCalls.some(c=>c[0]==='artwork-delete'&&c[1]==='committed-banner'),false,'Saved asset lifecycle belongs to the backend, not pending deletion');
});

test('a closed artwork editor cleans up an in-flight upload and a crop completing after logout never uploads',async()=>{
  await demo();const state=win.__qa.state;state.mode='live';let finishUpload;win.__artworkImplementation=()=>new Promise(resolve=>{finishUpload=resolve;});win.__qa.showEditProfile();
  await chooseArtwork('Choose profile picture file');assert.equal(typeof finishUpload,'function');await close();finishUpload({artwork:{id:'late-pending'}});await tick();assert.ok(uploadCalls.some(c=>c[0]==='artwork-delete'&&c[1]==='late-pending'));assert.notEqual(state.user.avatarAssetId,'late-pending');
  let finishCrop;win.__cropImplementation=()=>new Promise(resolve=>{finishCrop=resolve;});win.__qa.showEditProfile();const file=await chooseArtwork('Choose profile banner file');const count=uploadCalls.filter(c=>c[0]==='artwork-upload').length;
  win.__qa.clearLocalSession();finishCrop(file);await tick();assert.equal(uploadCalls.filter(c=>c[0]==='artwork-upload').length,count);assert.equal(state.user,null);assert.ok(win.__cropCancelled>0);assert.equal(doc.querySelector('.modal'),null);
});

test('artwork loads are lazy and limited to four requests and stale results never attach after logout',async()=>{
  await demo();const state=win.__qa.state;state.mode='live';const pending=[];win.__artworkGetImplementation=id=>new Promise(resolve=>pending.push([id,resolve]));
  const holder=doc.createElement('div');doc.body.append(holder);for(let i=0;i<12;i++)holder.append(win.__qa.artworkImage('asset-'+i));await tick();
  assert.equal(pending.length,4);assert.equal(uploadCalls.filter(c=>c[0]==='artwork-get').length,4);
  pending[0][1]('blob:https://gambcord.example/asset-0');await tick();assert.equal(pending.length,5);assert.equal(holder.firstChild.src,'blob:https://gambcord.example/asset-0');
  win.__qa.clearLocalSession();for(const[,resolve]of pending.slice(1))resolve('blob:https://gambcord.example/stale');await tick();assert.equal(pending.length,5,'Queued assets are dropped when the account changes');assert.equal(holder.querySelectorAll('img[src*="stale"]').length,0);
});

const queueMatch=(state,id='11111111-1111-4111-8111-111111111111')=>({matchId:id,channelId:'queue_'+id,peer:state.demoUsers.find(u=>u.handle==='sam'),edition:'java',createdAt:Date.now()});
async function liveQueue(){await demo();const state=win.__qa.state;state.mode='live';state.firebaseUser={getIdToken:async()=> 'qa-token'};await click('Open Minecraft queue');return state;}

test('Minecraft queue is visible and opt-in, and the local demo never invents queued people or calls',async()=>{
  await demo();assert.ok(button('Open Minecraft queue'));assert.ok(button('Minecraft queue'));await click('Open Minecraft queue');
  assert.ok(doc.querySelector('.queue-hero'));assert.equal(doc.querySelector('#message-input'),null);assert.match(doc.querySelector('.minecraft-main').textContent,/global queue for this GambCord community/);assert.equal(queueCalls.length,0);assert.equal(voiceCalls.filter(c=>c[0]==='join').length,0);
  await click('Find a player');assert.match(doc.querySelector('.minecraft-main').textContent,/No one is being matched in the demo/);assert.equal(queueCalls.length,0);assert.equal(voiceCalls.filter(c=>c[0]==='join').length,0);assert.equal(doc.querySelector('.queue-partner-card'),null);
});

test('queue matching honours the edition choice, joins muted and exposes safe ephemeral text without regular polling',async()=>{
  const state=await liveQueue();const select=doc.querySelector('#minecraft-edition');select.value='java';select.dispatchEvent(new win.Event('change'));assert.equal(queueMock,null);
  await click('Find a player');assert.equal(queueCalls[0][0],'find');assert.equal(queueCalls[0][1].edition,'java');assert.match(doc.querySelector('.queue-search-card').textContent,/Waiting for another compatible player/);assert.equal(state.pollTimer,null);
  const match=queueMatch(state);queueMock.emit({status:'matched',match,messages:[]});await tick();const joined=voiceCalls.filter(c=>c[0]==='join');assert.equal(joined.length,1);assert.equal(joined[0][1].channelId,match.channelId);assert.equal(joined[0][1].muted,true);assert.equal(voiceCalls.filter(c=>['mute','camera','share'].includes(c[0])).length,0);
  assert.ok(doc.querySelector('.queue-partner-card'));assert.equal(doc.querySelector('#queue-message-input').maxLength,500);assert.equal(button('Add friend').disabled,false);
  const input=fill('#queue-message-input','My Minecraft name is Builder.');input.focus();await click('Send queue message');assert.equal(queueCalls.at(-1)[0],'text');assert.equal(queueCalls.at(-1)[1],match.matchId);assert.equal(queueCalls.at(-1)[2],'My Minecraft name is Builder.');
  const hostile='<img src=x onerror=alert(1)>';fill('#queue-message-input','Unsent draft');doc.querySelector('#queue-message-input').focus();queueMock.emit({messages:[{id:'text-1',author:match.peer,body:hostile,createdAt:Date.now()}]});await tick();assert.equal(doc.querySelector('.queue-message-body').textContent,hostile);assert.equal(doc.querySelector('.queue-message-body img'),null);assert.equal(doc.querySelector('#queue-message-input').value,'Unsent draft');assert.equal(doc.activeElement.id,'queue-message-input');assert.equal(requests.length,0);
});

test('queue Skip terminates old voice and text and the next match starts with media off',async()=>{
  const state=await liveQueue();await click('Find a player');const first=queueMatch(state);queueMock.emit({status:'matched',match:first,messages:[{id:'old',author:first.peer,body:'Private old chat',createdAt:Date.now()}]});await tick();
  await click('Turn on microphone');await click('Turn on camera');await click('Share screen');assert.equal(voiceMock.snapshot.muted,false);assert.equal(voiceMock.snapshot.cameraOn,true);assert.equal(voiceMock.snapshot.sharing,true);
  fill('#queue-message-input','Previous draft');await click('Skip & find next');assert.equal(queueCalls.find(c=>c[0]==='skip')[1],first.matchId);assert.equal(voiceMock.snapshot.status,'idle');assert.equal(voiceMock.snapshot.cameraOn,false);assert.equal(voiceMock.snapshot.sharing,false);assert.equal(doc.querySelector('#queue-message-input'),null);assert.doesNotMatch(doc.querySelector('.minecraft-main').textContent,/Private old chat/);
  const next=queueMatch(state,'22222222-2222-4222-8222-222222222222');queueMock.emit({status:'matched',match:next,messages:[]});await tick();assert.equal(voiceMock.snapshot.channelId,next.channelId);assert.equal(voiceMock.snapshot.muted,true);assert.equal(voiceMock.snapshot.cameraOn,false);assert.equal(voiceMock.snapshot.sharing,false);assert.equal(doc.querySelector('#queue-message-input').value,'');
});

test('queue friends require an explicit click and blocking a partner stops matching and their media',async()=>{
  const state=await liveQueue();allowRequests=true;win.fetch=async(url,options)=>{requests.push([url,options]);const peer=queueMatch(state).peer;return{ok:true,status:200,headers:{get:()=>null},json:async()=>url.endsWith('/v1/friends')?{profile:peer,relationship:'outgoing'}:{blocked:[peer],privacyRevision:1}};};
  await click('Find a player');const match=queueMatch(state);queueMock.emit({status:'matched',match,messages:[]});await tick();assert.equal(requests.length,0);assert.equal(state.outgoing.some(u=>u.id===match.peer.id),false);
  await click('Add friend');assert.equal(requests.length,1);assert.deepEqual(JSON.parse(requests[0][1].body),{userId:match.peer.id});assert.equal(button('Request sent').disabled,true);
  await click('Block player');assert.equal(requests.length,1,'Opening a confirmation does not apply a block');await click('Block person');assert.equal(requests.length,2);assert.deepEqual(JSON.parse(requests[1][1].body),{userId:match.peer.id});assert.ok(state.blocked.some(u=>u.id===match.peer.id));assert.equal(queueCalls.at(-1)[0],'leave');assert.equal(voiceMock.snapshot.status,'idle');assert.equal(doc.querySelector('.queue-partner-card'),null);assert.ok(button('Find a player'));
});

test('the queue persists across text navigation, but Leave and logout clear media, text, and late callbacks',async()=>{
  const state=await liveQueue();await click('Find a player');const match=queueMatch(state);queueMock.emit({status:'matched',match,messages:[]});await tick();
  state.serverId='demo-club';state.channelId='demo-general';state.homeView='dm';win.__qa.renderShell();assert.ok(doc.querySelector('article.message'));assert.equal(voiceMock.snapshot.channelId,match.channelId);assert.ok(doc.querySelector('.queue-nav-status'));
  await click('Open Minecraft queue');assert.ok(doc.querySelector('.queue-partner-card'));assert.equal(queueCalls.filter(c=>c[0]==='find').length,1);assert.equal(voiceCalls.filter(c=>c[0]==='join').length,1);
  await click('Leave queue');assert.equal(voiceMock.snapshot.status,'idle');assert.equal(doc.querySelector('.queue-partner-card'),null);assert.equal(queueCalls.at(-1)[0],'leave');
  await click('Find a player');const old=queueMock;win.__qa.clearLocalSession();win.__qa.renderLanding();const joined=voiceCalls.filter(c=>c[0]==='join').length;old.emit({status:'matched',match,messages:[]});await tick();assert.equal(voiceCalls.filter(c=>c[0]==='join').length,joined);assert.equal(doc.querySelector('.workspace'),null);assert.equal(state.user,null);
});

test('a peer leaving stops voice and requires Find next, while leaving voice alone retains the private text match',async()=>{
  const state=await liveQueue();await click('Find a player');const match=queueMatch(state);queueMock.emit({status:'matched',match,messages:[]});await tick();
  await click('Leave voice');assert.equal(voiceMock.snapshot.status,'idle');assert.ok(doc.querySelector('#queue-message-input'));assert.equal(queueCalls.filter(c=>c[0]==='leave').length,0);assert.ok(button('Join voice'));
  await click('Join voice');assert.equal(voiceMock.snapshot.channelId,match.channelId);queueMock.emit({status:'ended',match:null,messages:[],error:'Your partner left. Find another player when you’re ready.'});await tick();assert.equal(voiceMock.snapshot.status,'idle');assert.ok(button('Find next player'));assert.equal(queueCalls.filter(c=>c[0]==='find').length,1);assert.equal(doc.querySelector('#queue-message-input'),null);
});

test('queue local text errors retain the draft and a new partner does not interrupt a different active call',async()=>{
  const state=await liveQueue();await click('Find a player');const match=queueMatch(state);queueMock.emit({status:'matched',match,messages:[]});await tick();win.__queueTextError='Wait two seconds between queue messages.';fill('#queue-message-input','Keep this draft');await click('Send queue message');assert.equal(doc.querySelector('#queue-message-input').value,'Keep this draft');assert.match(doc.querySelector('#toast-root').textContent,/Wait two seconds/);
  await click('Skip & find next');await voiceMock.join({channelId:'unrelated-call',channelName:'Squad call',user:state.user,muted:true});const count=voiceCalls.filter(c=>c[0]==='join').length;queueMock.emit({status:'matched',match:queueMatch(state,'22222222-2222-4222-8222-222222222222'),messages:[]});await tick();assert.equal(voiceMock.snapshot.channelId,'unrelated-call');assert.equal(voiceCalls.filter(c=>c[0]==='join').length,count);assert.match(doc.querySelector('#toast-root').textContent,/teammate is ready/);await click('Leave queue');assert.equal(voiceMock.snapshot.channelId,'unrelated-call','Leaving matchmaking does not disconnect an unrelated call');
});

test('uploaded avatars and server artwork observe visible containers before their image has a source',async()=>{
  await demo();const state=win.__qa.state,observers=[];
  win.IntersectionObserver=class{
    constructor(callback){this.callback=callback;this.targets=new Set();observers.push(this);}
    observe(target){this.targets.add(target);}
    unobserve(target){this.targets.delete(target);}
    disconnect(){this.targets.clear();}
  };
  state.mode='live';state.user.avatarAssetId='visible-player-photo';
  const server=state.servers.find(item=>item.id===state.serverId);server.iconAssetId='visible-server-icon';server.bannerAssetId='visible-server-banner';
  win.__qa.renderShell();await tick();
  assert.equal(uploadCalls.filter(call=>call[0]==='artwork-get').length,0,'Offscreen artwork must remain lazy');
  const observer=observers[0];assert.ok(observer);
  const targets=[...observer.targets];assert.ok(targets.some(node=>node.matches('.avatar')));assert.ok(targets.some(node=>node.matches('.server-art-icon')));assert.ok(targets.some(node=>node.matches('.server-cover')));
  assert.ok(targets.every(node=>node.tagName!=='IMG'),'An unloaded image can be hidden and must not be the intersection target');
  const ownAvatar=doc.querySelector('.user-panel .avatar');assert.equal(ownAvatar.querySelector('img').hasAttribute('src'),false);
  observer.callback(targets.map(target=>({target,isIntersecting:true})));await tick();await tick();
  assert.equal(ownAvatar.querySelector('img').src,'blob:https://gambcord.example/visible-player-photo');
  assert.ok(uploadCalls.some(call=>call[0]==='artwork-get'&&call[1]==='visible-server-icon'));
  assert.ok(uploadCalls.some(call=>call[0]==='artwork-get'&&call[1]==='visible-server-banner'));
});

test('profile photos replace initials after loading and restore the fallback if the image fails',async()=>{
  await demo();const state=win.__qa.state;state.user.avatarAssetId='profile-photo';win.__qa.renderShell();await tick();
  const node=doc.querySelector('.user-panel .avatar'),photo=node.querySelector('.profile-picture');assert.ok(photo);assert.equal(node.querySelector('.avatar-initials').textContent,'Y');
  assert.equal(node.classList.contains('has-profile-picture'),false);
  photo.dispatchEvent(new win.Event('load'));assert.equal(node.classList.contains('has-profile-picture'),true);
  assert.ok(node.querySelector('[data-gamer-avatar-effect]'),'A profile effect remains a separate decorative frame');
  photo.dispatchEvent(new win.Event('error'));assert.equal(node.classList.contains('has-profile-picture'),false);assert.equal(photo.hasAttribute('src'),false);
  const fallback=win.__qa.avatar({id:'no-image',displayName:'No Image',color:'#abcdef'});assert.equal(fallback.querySelector('img'),null);assert.equal(fallback.querySelector('.avatar-initials').textContent,'NI');
});

test('saving a profile picture refreshes own voice and queue avatars without restarting the match',async()=>{
  const state=await liveQueue();await click('Find a player');const match=queueMatch(state),oldSelf={...state.user};
  queueMock.emit({status:'matched',match,messages:[{id:'self-before-photo',author:oldSelf,body:'My current character',createdAt:Date.now()}]});await tick();
  allowRequests=true;win.fetch=async(url,options)=>{requests.push([url,options]);assert.ok(url.endsWith('/v1/profile'));return{ok:true,status:200,headers:{get:()=>null},json:async()=>({user:{...state.user,...JSON.parse(options.body)}})};};
  win.__qa.showEditProfile();assert.ok(button('Upload profile picture'));await chooseArtwork('Choose profile picture file');
  const pendingImage=doc.querySelector('.profile-preview .avatar img');assert.ok(pendingImage.src.includes('/artwork-'));assert.equal(state.user.avatarAssetId,oldSelf.avatarAssetId,'Previewing a crop must not change the saved account');
  const joinCount=voiceCalls.filter(call=>call[0]==='join').length;await click('Save profile');await tick();
  const expected='blob:https://gambcord.example/'+state.user.avatarAssetId;
  for(const selector of ['.user-panel .avatar img','.voice-peer.self .avatar img','.queue-message.self .avatar img'])assert.equal(doc.querySelector(selector)?.src,expected,selector);
  assert.equal(voiceCalls.filter(call=>call[0]==='join').length,joinCount);assert.equal(voiceMock.snapshot.channelId,match.channelId);assert.equal(queueCalls.filter(call=>call[0]==='find').length,1);
});

test('profile picture changes update existing message avatars while an unsaved crop stays in the editor',async()=>{
  await demo();const state=win.__qa.state;state.user.avatarAssetId='old-photo';win.__qa.renderShell();await tick();
  await click('User settings');await click('Edit profile',doc.querySelector('.modal'));await chooseArtwork('Choose profile picture file');
  const preview=doc.querySelector('.profile-preview .avatar img');assert.equal(preview.src,[...state.demoArtwork.values()].at(-1).url);
  assert.ok(doc.querySelector('.user-panel .avatar img').src.endsWith('/old-photo'));
  await click('Save profile');await tick();const id=state.user.avatarAssetId;
  const ownMessages=[...doc.querySelectorAll('article.message [data-profile-id]')].filter(node=>node.dataset.profileId===state.user.id);
  assert.ok(ownMessages.length);for(const node of ownMessages)assert.ok(node.querySelector('img')?.src);
  assert.ok(state.views.get(state.channelId).messages.filter(message=>message.author.id===state.user.id).every(message=>message.author.avatarAssetId===id));
  await click('User settings');await click('Edit profile',doc.querySelector('.modal'));await click('Remove profile picture');await click('Save profile');await tick();
  assert.equal(state.user.avatarAssetId,null);assert.equal(doc.querySelector('.user-panel .avatar img'),null);
  for(const node of doc.querySelectorAll(`article.message [data-profile-id="${state.user.id}"]`))assert.equal(node.querySelector('img'),null);
});
