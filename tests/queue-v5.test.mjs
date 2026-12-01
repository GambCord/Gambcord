import test,{beforeEach,afterEach}from'node:test';
import assert from'node:assert/strict';
import worker from'../backend/src/index.js';
import {GambCordMinecraftQueue,QUEUE_LIMITS,getQueueVoiceAuthorization}from'../backend/src/queue.js';
import {GambCordVoiceRoom}from'../backend/src/voice.js';
import {environment,mockGoogle,call,token,origin}from'./fixtures.mjs';
const NativeResponse=globalThis.Response,nativeNow=Date.now;
class UpgradeResponse extends NativeResponse{constructor(body,init){if(init?.status===101)return{status:101,ok:true,headers:new Headers(),webSocket:init.webSocket,json:async()=>null};super(body,init);}}
class Socket{constructor(){this.sent=[];this.data=null;this.closed=null;this.readyState=1;}serializeAttachment(value){assert.ok(Buffer.byteLength(JSON.stringify(value))<=4096);this.data=structuredClone(value);}deserializeAttachment(){return structuredClone(this.data);}send(value){if(this.closed)throw new Error('closed');this.sent.push(JSON.parse(value));}close(code,reason){this.closed={code,reason};this.readyState=3;}}
class Pair{constructor(){this[0]=new Socket();this[1]=new Socket();}}
class Context{constructor(){this.values=new Map();this.sockets=[];this.tail=Promise.resolve();this.alarmAt=null;this.storage={get:async key=>structuredClone(this.values.get(key)),put:async(key,value)=>{if(typeof key==='object')for(const[k,v]of Object.entries(key))this.values.set(k,structuredClone(v));else this.values.set(key,structuredClone(value));},setAlarm:async value=>{this.alarmAt=value;},deleteAll:async()=>{this.values.clear();},deleteAlarm:async()=>{this.alarmAt=null;}};}blockConcurrencyWhile(fn){const p=this.tail.then(fn);this.tail=p.catch(()=>{});return p;}getWebSockets(){return this.sockets;}acceptWebSocket(socket){this.sockets.push(socket);}}
class Namespace{constructor(Class){this.Class=Class;this.records=new Map();this.fail=false;}idFromName(name){return name;}get(name){if(!this.records.has(name)){const ctx=new Context();this.records.set(name,{ctx,object:new this.Class(ctx,this.env)});}return{fetch:request=>this.fail?NativeResponse.json({error:{code:'test_failure'}},{status:503}):this.records.get(name).object.fetch(request)};}record(name){this.get(name);return this.records.get(name);}hibernate(name){const r=this.record(name);r.object=new this.Class(r.ctx,this.env);}}
let env,google,queue,voice,now;
// Keep interval tests away from accidental UTC minute/day boundaries.
beforeEach(async()=>{now=Math.floor(nativeNow()/86400000)*86400000+12*60*60000+10000;Date.now=()=>now;globalThis.Response=UpgradeResponse;globalThis.WebSocketPair=Pair;queue=new Namespace(GambCordMinecraftQueue);voice=new Namespace(GambCordVoiceRoom);env=environment({FIRESTORE_ENABLED:'false',MINECRAFT_QUEUE:queue,VOICE_ROOMS:voice});queue.env=voice.env=env;google=mockGoogle();for(const uid of['alice','bob','charlie','dana'])ok(await call(worker,env,'/v1/bootstrap',{uid}));});
afterEach(()=>{google.restore();env.DB.close();Date.now=nativeNow;globalThis.Response=NativeResponse;delete globalThis.WebSocketPair;});
const ok=r=>{assert.equal(r.status,200,JSON.stringify(r.data));return r.data;};
const post=(path,body={},uid='alice',extras={})=>call(worker,env,path,{uid,method:'POST',body,...extras});
const qr=()=>queue.record('global-minecraft-v1');
async function ticket(uid='alice',edition='either'){return post('/v1/minecraft/queue-ticket',{edition},uid);}
async function upgrade(t,customOrigin=origin){const url=new URL(t.wsUrl);url.searchParams.set('ticket',t.ticket);url.protocol='https:';return worker.fetch(new Request(url.href,{headers:{Upgrade:'websocket',...(customOrigin?{Origin:customOrigin}:{})}}),env);}
async function join(uid='alice',edition='either'){const t=ok(await ticket(uid,edition));const response=await upgrade(t);assert.equal(response.status,101,response.status===101?'':JSON.stringify(await response.json()));const socket=qr().ctx.sockets.find(s=>s.data.uid===uid&&!s.data.closed);return{uid,socket,ticket:t,get object(){return qr().object;},get data(){return socket.data;}};}
const packet=(user,value)=>user.object.webSocketMessage(user.socket,typeof value==='string'?value:JSON.stringify(value));
const last=(user,type)=>user.socket.sent.filter(s=>s.type===type).at(-1);
const matchOf=user=>last(user,'queue-matched');
async function matched(){const a=await join(),b=await join('bob');await packet(a,{type:'find'});await packet(b,{type:'find'});return{a,b,match:matchOf(a)};}
async function voiceJoin(user,channelId){const t=ok(await post(`/v1/channels/${channelId}/voice-ticket`,{protocolVersion:4},user.uid));const response=await upgrade(t);assert.equal(response.status,101,response.status===101?'':JSON.stringify(await response.json()));const key=new URL(t.wsUrl).pathname.split('/').at(-1),record=voice.record(key),socket=record.ctx.sockets.find(s=>s.data.uid===user.uid&&!s.data.closed);return{...record,socket,key,ticket:t};}

test('queue tickets require verified accounts, configured binding, valid edition and private profile DTOs',async()=>{
 assert.equal((await post('/v1/minecraft/queue-ticket',{edition:'either'},'alice',{noAuth:true})).status,401);
 assert.equal((await post('/v1/minecraft/queue-ticket',{},'alice',{bearer:await token('alice',{email_verified:false})})).status,403);
 assert.equal((await ticket('alice','console')).status,400);
 const t=ok(await ticket());assert.match(t.ticket,/^[\w-]{44}$/);assert.match(t.wsUrl,/^wss:/);assert.equal(new URL(t.wsUrl).search,'');assert.equal(t.renewAfterMs,45000);
 env.MINECRAFT_QUEUE_ENABLED='false';assert.equal((await ticket('bob')).status,503);
});

test('allowed origin and one-use queue tickets gate concurrent upgrades before D1 reads',async()=>{
 const t=ok(await ticket());assert.equal((await upgrade(t,'https://evil.invalid')).status,403);assert.equal((await upgrade(t,null)).status,403);
 const results=await Promise.all([upgrade(t),upgrade(t)]);assert.deepEqual(results.map(r=>r.status).sort(),[101,401]);
 let reads=0;const prepare=env.DB.prepare.bind(env.DB);env.DB.prepare=sql=>{if(/SELECT disabled FROM users/.test(sql))reads++;return prepare(sql);};
 assert.equal((await upgrade(t)).status,401);assert.equal(reads,0);
 const other=ok(await ticket('bob'));now+=30001;assert.equal((await upgrade(other)).status,401);assert.equal(reads,0);
});

test('two waiting accounts receive a private match without creating channels or Firestore history',async()=>{
 const{a,b,match}=await matched();assert.equal(a.data.state,'matched');assert.equal(b.data.state,'matched');assert.equal(a.data.matchId,b.data.matchId);assert.notEqual(match.peer.id,a.uid);
 assert.match(match.channelId,/^queue_[\w-]{36}$/);assert.equal(matchOf(b).peer.id,'alice');assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM channels').get().n,0);assert.equal(google.firestoreCalls().length,0);
 assert.equal(JSON.stringify(match).includes('email'),false);assert.equal(matchOf(a).peer.avatarAssetId,null);
 assert.equal((await ticket('alice')).data.error.code,'queue_already_connected');
});

test('edition compatibility and serialized concurrent arrivals never self-match or double-pair',async()=>{
 const users=await Promise.all([join('alice','java'),join('bob','bedrock'),join('charlie','either'),join('dana','either')]);
 await packet(users[0],{type:'find'});assert.equal(users[0].data.state,'waiting');await packet(users[1],{type:'find'});assert.equal(users[1].data.state,'waiting');
 await Promise.all(users.slice(2).map(user=>packet(user,{type:'find'})));
 const matches=new Map();for(const user of users){assert.equal(user.data.state,'matched');assert.notEqual(user.data.uid,user.data.peerId);const set=matches.get(user.data.matchId)||new Set();set.add(user.uid);matches.set(user.data.matchId,set);}
 assert.equal(matches.size,2);assert.ok([...matches.values()].every(set=>set.size===2));
});

test('queue text is delivered only to current peers, uses trusted authors, and remains ephemeral',async()=>{
 const{a,b,match}=await matched(),c=await join('charlie');const id=crypto.randomUUID();await packet(a,{type:'text',matchId:match.matchId,id,body:'Want to play survival?',author:{id:'charlie'}});
 assert.equal(last(a,'queue-message').message.author.id,'alice');assert.equal(last(b,'queue-message').message.body,'Want to play survival?');assert.equal(last(c,'queue-message'),undefined);
 await packet(c,{type:'text',matchId:match.matchId,id:crypto.randomUUID(),body:'intrusion'});assert.equal(last(c,'error').code,'queue_match_changed');
 await packet(a,{type:'text',matchId:match.matchId,id,body:'duplicate'});assert.equal(last(a,'queue-message-ack').id,id);assert.equal(b.socket.sent.filter(p=>p.type==='queue-message').length,1);
 assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM messages').get().n,0);assert.equal(JSON.stringify([...qr().ctx.values.values()]).includes('Want to play survival?'),false);
});

test('queue text enforces content, interval, minute, user/day and app/day limits',async()=>{
 const{a,b,match}=await matched();
 const text=async body=>{const start=a.socket.sent.length;await packet(a,{type:'text',matchId:match.matchId,id:crypto.randomUUID(),body});return a.socket.sent.slice(start);};
 const rejected=async(body,code)=>{const received=await text(body);assert.deepEqual(received.map(p=>p.type),['error']);assert.equal(received[0].code,code);return received[0];};
 await rejected('x'.repeat(501),'invalid_input');assert.deepEqual((await text('first')).map(p=>p.type),['queue-message']);await rejected('too fast','queue_message_rate');
 let control=await qr().ctx.storage.get('control');control.users.alice.messageCount=10;await qr().ctx.storage.put('control',control);
 now+=2001;assert.ok((await rejected('minute cap','queue_message_rate')).retryAfter>2);
 now+=60000;control=await qr().ctx.storage.get('control');control.users.alice.messages=150;await qr().ctx.storage.put('control',control);await rejected('day cap','queue_message_daily');
 control=await qr().ctx.storage.get('control');control.users.alice.messages=1;control.messages=3000;await qr().ctx.storage.put('control',control);await rejected('app cap','queue_message_daily');assert.equal(b.socket.sent.filter(p=>p.type==='queue-message').length,1);
});

test('skip ends only the expected match, requeues skipper, and stale skip/text cannot affect a new partner',async()=>{
 const{a,b,match}=await matched(),c=await join('charlie');await packet(c,{type:'find'});now+=5001;
 await packet(a,{type:'skip',matchId:match.matchId});const next=matchOf(a);assert.notEqual(next.matchId,match.matchId);assert.equal(next.peer.id,'charlie');assert.equal(b.data.state,'idle');assert.equal(last(b,'queue-ended').reason,'skipped');
 await packet(a,{type:'skip',matchId:match.matchId});assert.equal(a.data.matchId,next.matchId);assert.equal(last(a,'queue-state').match.matchId,next.matchId);
 await packet(a,{type:'text',matchId:match.matchId,id:crypto.randomUUID(),body:'old'});assert.equal(last(a,'error').code,'queue_match_changed');assert.equal(c.data.matchId,next.matchId);
 assert.equal(a.data.messageIds.length,0);assert.ok(a.data.recentPeers.includes('bob'));
});

test('find is idempotent while waiting and daily/cooldown budgets survive reconnect and hibernation',async()=>{
 const a=await join();await packet(a,{type:'find'});await packet(a,{type:'find'});assert.equal(qr().ctx.values.get('control').users.alice.finds,1);
 await packet(a,{type:'leave'});await packet(a,{type:'find'});assert.equal(last(a,'error').code,'queue_find_rate');
 queue.hibernate('global-minecraft-v1');now+=5001;await packet(a,{type:'find'});assert.equal(a.data.state,'waiting');
 await packet(a,{type:'leave'});qr().ctx.values.get('control').users.alice.finds=30;now+=5001;await packet(a,{type:'find'});assert.equal(last(a,'error').code,'queue_find_daily');
});

test('blocks prevent pairing and a new block ends an existing pair through the actual API',async()=>{
 const a=await join(),b=await join('bob');ok(await post('/v1/blocks',{userId:'bob'}));await packet(a,{type:'find'});await packet(b,{type:'find'});assert.equal(a.data.state,'waiting');assert.equal(b.data.state,'waiting');
 ok(await call(worker,env,'/v1/blocks/bob',{method:'DELETE'}));await packet(a,{type:'leave'});now+=5001;await packet(a,{type:'find'});assert.equal(a.data.state,'matched');
 ok(await post('/v1/blocks',{userId:'alice'},'bob'));assert.equal(a.data.state,'idle');assert.equal(b.data.state,'idle');assert.equal(last(a,'queue-ended').reason,'blocked');
});

test('a block committed while candidate lookup is in flight prevents a match',async()=>{
 const a=await join(),b=await join('bob');await packet(a,{type:'find'});const prepare=env.DB.prepare.bind(env.DB);let injected=false;
 env.DB.prepare=sql=>{if(sql.startsWith('WITH candidates(uid)'))return{bind(...args){const statement=prepare(sql).bind(...args);return{async all(){const result=await statement.all();env.DB.sqlite.prepare('INSERT INTO user_blocks(blocker_id,blocked_id,created_at) VALUES(?,?,?)').run('alice','bob',now);injected=true;return result;}};}};return prepare(sql);};
 await packet(b,{type:'find'});assert.equal(injected,true);assert.equal(a.data.state,'waiting');assert.equal(b.data.state,'waiting');assert.equal(last(a,'queue-matched'),undefined);
});

test('active queue pairs authorize standard two-person voice and skip revokes voice and pending tickets',async()=>{
 const{a,b,match}=await matched(),av=await voiceJoin(a,match.channelId),bv=await voiceJoin(b,match.channelId);
 assert.equal(av.socket.data.permissions.speak,true);assert.equal(av.socket.sent.find(p=>p.type==='welcome').maxPeers,2);assert.equal(bv.socket.sent.find(p=>p.type==='welcome').peers[0].id,'alice');
 assert.equal((await post(`/v1/channels/${match.channelId}/voice-ticket`,{protocolVersion:4},'charlie')).status,403);
 now+=5001;await packet(a,{type:'skip',matchId:match.matchId});assert.ok(av.socket.closed);assert.ok(bv.socket.closed);
 assert.equal((await post(`/v1/channels/${match.channelId}/voice-ticket`,{protocolVersion:4},'bob')).status,403);
 await assert.rejects(()=>getQueueVoiceAuthorization(env,'alice',match.channelId),e=>e.status===403);
});

test('queue voice tickets cannot be consumed after a match ends before socket upgrade',async()=>{
 const{a,match}=await matched();const t=ok(await post(`/v1/channels/${match.channelId}/voice-ticket`,{protocolVersion:4}));await packet(a,{type:'leave',matchId:match.matchId});
 assert.equal((await upgrade(t)).status,401);
});

test('queue leases recover authoritative state, hibernation preserves pairs, and expiry ends both sides',async()=>{
 const{a,b,match}=await matched();queue.hibernate('global-minecraft-v1');now+=45000;const lease=ok(await post('/v1/minecraft/queue-lease',{connectionId:a.data.connectionId}));
 assert.equal(lease.state,'matched');assert.equal(lease.match.matchId,match.matchId);assert.equal(lease.match.peer.id,'bob');assert.equal(lease.expiresAt,now+90000);
 assert.equal((await post('/v1/minecraft/queue-lease',{connectionId:a.data.connectionId},'charlie')).status,404);
 now+=45001;await qr().object.alarm();assert.ok(b.socket.closed);assert.equal(a.data.state,'idle');assert.equal(last(a,'queue-ended').reason,'expired');
});

test('leaving the queue closes the expected connection and never deletes other matches',async()=>{
 const{a,b,match}=await matched();const wrong=await post('/v1/minecraft/queue-leave',{connectionId:a.data.connectionId},'charlie');ok(wrong);assert.equal(a.socket.closed,null);
 ok(await post('/v1/minecraft/queue-leave',{connectionId:a.data.connectionId}));assert.ok(a.socket.closed);assert.equal(b.data.state,'idle');assert.equal(b.socket.closed,null);assert.equal(last(b,'queue-ended').matchId,match.matchId);
});

test('waiting timeout, session maximum and packet abuse are bounded without ghost queue entries',async()=>{
 const a=await join();await packet(a,{type:'find'});const d=a.socket.deserializeAttachment();d.expiresAt=now+QUEUE_LIMITS.waitMs+60000;d.waitingSince=now-QUEUE_LIMITS.waitMs-1;a.socket.serializeAttachment(d);await qr().object.alarm();assert.equal(a.data.state,'idle');assert.equal(last(a,'queue-idle').reason,'search-expired');
 const limit=a.socket.deserializeAttachment();limit.sessionEndsAt=now-1;a.socket.serializeAttachment(limit);await qr().object.alarm();assert.ok(a.socket.closed);
 const b=await join('bob');await packet(b,'x'.repeat(QUEUE_LIMITS.packetBytes+1));assert.equal(b.socket.closed.code,4008);
});

test('shared app budget exhaustion prevents a new match or queue message and keeps leave available',async()=>{
 const a=await join(),b=await join('bob');env.MAX_API_REQUESTS_PER_DAY='1';await packet(a,{type:'find'});assert.equal(last(a,'error').code,'daily_safety_limit');assert.equal(a.data.state,'idle');await packet(a,{type:'leave'});assert.equal(last(a,'queue-idle').type,'queue-idle');assert.equal(b.data.state,'idle');
});


test('ended queue voice storage retains its short revocation fence then is cleared by alarm',async()=>{
 const{a,b,match}=await matched(),av=await voiceJoin(a,match.channelId);await packet(a,{type:'leave',matchId:match.matchId});
 assert.equal(av.ctx.values.get('control').revision,1);assert.ok(av.ctx.alarmAt>now);
 const expired={uid:'alice',channelId:match.channelId,profile:a.data.profile,permissions:{speak:true,share:true,camera:true,serverMuted:false},authRevision:0,muteRevision:0,protocolVersion:4,maxPeers:2};
 const response=await voice.get(av.key).fetch(new Request('https://voice.internal/ticket',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(expired)}));assert.equal(response.status,409);
 now+=31001;await av.object.alarm();assert.equal(av.ctx.values.size,0);assert.equal(av.ctx.alarmAt,null);
 await assert.rejects(()=>getQueueVoiceAuthorization(env,'alice',match.channelId),e=>e.status===403);
});

test('candidate lookup failure removes only the new search and leaves no ghost match',async()=>{
 const a=await join(),b=await join('bob');await packet(a,{type:'find'});
 const prepare=env.DB.prepare.bind(env.DB);env.DB.prepare=sql=>sql.startsWith('WITH candidates(uid)')?{bind:()=>({all:async()=>{throw new Error('private database details');}})}:prepare(sql);
 await packet(b,{type:'find'});assert.equal(b.data.state,'idle');assert.equal(a.data.state,'waiting');assert.equal(last(b,'queue-idle').reason,'request-failed');assert.equal(last(b,'error').code,'queue_unavailable');assert.equal(last(b,'error').message.includes('database details'),false);
 env.DB.prepare=prepare;now+=5001;await packet(b,{type:'find'});assert.equal(b.data.state,'matched');assert.equal(a.data.matchId,b.data.matchId);
});

test('ticket, daily-account and simultaneous-connection caps bound persistent state and admission',async()=>{
 const directTicket=uid=>qr().object.fetch(new Request('https://minecraft.internal/ticket',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({uid,edition:'either',profile:{}})}));
 for(let i=0;i<QUEUE_LIMITS.maxTickets;i++)assert.equal((await directTicket('waiting_'+i)).status,200);
 assert.equal((await directTicket('extra')).status,429);assert.equal(Object.keys(qr().ctx.values.get('tickets')).length,QUEUE_LIMITS.maxTickets);
 now+=QUEUE_LIMITS.ticketMs+1;await qr().object.alarm();assert.equal(Object.keys(qr().ctx.values.get('tickets')).length,0);
 const control=qr().ctx.values.get('control');for(let i=Object.keys(control.users).length;i<QUEUE_LIMITS.maxDailyUsers;i++)control.users['account_'+i]={};qr().ctx.values.set('control',control);
 assert.equal((await directTicket('new_account')).status,429);assert.equal(Object.keys(qr().ctx.values.get('control').users).length,QUEUE_LIMITS.maxDailyUsers);
 now=(Math.floor(now/86400000)+1)*86400000+10000;
 const a=await join(),pending=ok(await ticket('bob'));
 for(let i=1;i<QUEUE_LIMITS.maxConnections;i++){const socket=new Socket();socket.serializeAttachment({...a.data,uid:'connected_'+i,connectionId:crypto.randomUUID()});qr().ctx.acceptWebSocket(socket);}
 assert.equal((await upgrade(pending)).status,429);assert.equal((await ticket('charlie')).status,429);assert.equal(qr().object.sockets().length,QUEUE_LIMITS.maxConnections);
});
