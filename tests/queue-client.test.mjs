import test from 'node:test';
import assert from 'node:assert/strict';
import {MinecraftQueue} from '../web/queue.js';

const one='11111111-1111-4111-8111-111111111111',two='22222222-2222-4222-8222-222222222222';
const peer={id:'other-user',displayName:'Other player',handle:'other',effect:'overworld'};
const match=(id=one)=>({type:'queue-matched',matchId:id,channelId:'queue_'+id,peer,edition:'java',createdAt:100000});
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return{promise,resolve,reject};};
function fixture(){
  let now=100000,sequence=0,handler=null;const requests=[],sockets=[],changes=[],errors=[],timers=new Map();
  class Socket{
    constructor(url){this.url=url;this.readyState=0;this.bufferedAmount=0;this.events=new Map();this.sent=[];sockets.push(this);}
    addEventListener(name,callback){this.events.set(name,[...(this.events.get(name)||[]),callback]);}
    fire(name,event={}){for(const callback of this.events.get(name)||[])callback(event);}
    message(data){this.fire('message',{data:typeof data==='string'?data:JSON.stringify(data)});}
    send(data){assert.equal(this.readyState,1);this.sent.push(JSON.parse(data));}
    close(){this.readyState=3;this.fire('close');}
    welcome(){this.readyState=1;this.message({type:'queue-welcome',connectionId:'connection-1',state:'idle',expiresAt:now+90000,sessionEndsAt:now+55*60000});}
  }
  const q=new MinecraftQueue({api:async(path,options)=>{requests.push({path,options});if(handler)return handler(path,options);if(path.endsWith('queue-ticket'))return{ticket:'x'.repeat(44),wsUrl:'wss://backend.example/v1/minecraft/connect',renewAfterMs:45000};if(path.endsWith('queue-lease'))return{state:'waiting',expiresAt:now+90000,sessionEndsAt:now+55*60000};return{};},onChange:s=>changes.push(s),onError:e=>errors.push(e),platform:{WebSocket:Socket,now:()=>now,randomId:()=>crypto.randomUUID(),setTimeout:(callback,ms)=>{const id=++sequence;timers.set(id,{callback,at:now+ms});return id;},clearTimeout:id=>timers.delete(id)}});
  return{q,requests,sockets,changes,errors,timers,get now(){return now;},set now(value){now=value;},set handler(value){handler=value;},async connect(){await q.find({edition:'java'});sockets.at(-1).welcome();return sockets.at(-1);},advance(ms){now+=ms;for(const[id,timer]of [...timers])if(timer.at<=now){timers.delete(id);timer.callback();}}};
}

test('Minecraft queue is opt-in and creates one bounded socket with an authenticated ticket',async()=>{
  const f=fixture();assert.equal(f.sockets.length,0);assert.equal(f.q.snapshot().status,'idle');
  await f.q.find({edition:'java'});await f.q.find({edition:'java'});assert.equal(f.requests.length,1);assert.equal(f.sockets.length,1);
  assert.equal(f.requests[0].path,'/v1/minecraft/queue-ticket');assert.deepEqual(f.requests[0].options.body,{edition:'java'});
  const socket=f.sockets[0];assert.equal(new URL(socket.url).searchParams.get('ticket'),'x'.repeat(44));assert.equal(socket.sent.length,0);
  socket.welcome();assert.deepEqual(socket.sent,[{type:'find'}]);assert.equal(f.q.snapshot().status,'waiting');assert.equal(f.timers.size,2);
  await f.q.find({edition:'java'});assert.equal(socket.sent.length,1,'No repeated find while already waiting');f.q.leave();assert.equal(f.timers.size,0);assert.equal(socket.readyState,3);
});

test('a ticket arriving after leaving cannot reopen queue membership',async()=>{
  const f=fixture(),pending=deferred();f.handler=()=>pending.promise;const loading=f.q.find({edition:'either'});assert.equal(f.q.snapshot().status,'connecting');f.q.leave();
  pending.resolve({ticket:'x'.repeat(44),wsUrl:'wss://backend.example/connect'});await loading;
  assert.equal(f.sockets.length,0);assert.equal(f.q.snapshot().status,'idle');assert.equal(f.timers.size,0);
});

test('queue transcripts accept only the active match, deduplicate, and keep at most forty messages',async()=>{
  const f=fixture(),socket=await f.connect();socket.message(match());
  for(let i=0;i<45;i++)socket.message({type:'queue-message',matchId:one,message:{id:'message-'+i,body:'message '+i,author:peer,createdAt:f.now+i}});
  assert.equal(f.q.snapshot().messages.length,40);assert.equal(f.q.snapshot().messages[0].body,'message 5');
  socket.message({type:'queue-message',matchId:two,message:{id:'wrong-match',body:'private',author:peer,createdAt:f.now}});
  socket.message({type:'queue-message',matchId:one,message:{id:'message-44',body:'duplicate',author:peer,createdAt:f.now}});
  socket.message({type:'queue-message',matchId:one,message:{id:'invalid-time',body:'invalid',author:peer,createdAt:'not-a-time'}});
  assert.equal(f.q.snapshot().messages.length,40);assert.equal(f.q.snapshot().messages.at(-1).body,'message 44');
  const snapshot=f.q.snapshot();snapshot.match.peer.displayName='changed';snapshot.messages[0].author.displayName='changed';assert.equal(f.q.snapshot().match.peer.displayName,peer.displayName);assert.equal(f.q.snapshot().messages[0].author.displayName,peer.displayName);f.q.leave();
});

test('skip immediately clears previous text and old end packets cannot terminate a new match',async()=>{
  const f=fixture(),socket=await f.connect();socket.message(match());socket.message({type:'queue-message',matchId:one,message:{id:'message-1',body:'old chat',author:peer,createdAt:f.now}});
  f.q.skip();assert.deepEqual(socket.sent.at(-1),{type:'skip',matchId:one});assert.equal(f.q.snapshot().match,null);assert.equal(f.q.snapshot().messages.length,0);assert.equal(f.q.snapshot().status,'waiting');
  socket.message(match(two));socket.message({type:'queue-ended',matchId:one,reason:'skipped'});socket.message({type:'queue-message',matchId:one,message:{id:'old-late-text',body:'private old message',author:peer,createdAt:f.now}});assert.equal(f.q.snapshot().match.matchId,two);assert.equal(f.q.snapshot().messages.length,0);
  f.q.leave();socket.message(match(one));assert.equal(f.q.snapshot().status,'idle');assert.equal(f.q.snapshot().match,null);
});

test('a late lease cannot resurrect a previous match or overwrite newer socket events',async()=>{
  const f=fixture(),socket=await f.connect();socket.message(match());const pending=deferred();f.handler=(path)=>path.endsWith('queue-lease')?pending.promise:Promise.resolve({});
  const renewal=f.q.renew(f.q.generation);f.q.skip();socket.message({type:'queue-ended',matchId:one,reason:'skipped'});socket.message({type:'queue-waiting',waitingSince:f.now});socket.message(match(two));
  pending.resolve({state:'matched',match:match(one),expiresAt:f.now+90000,sessionEndsAt:f.now+55*60000});await renewal;
  assert.equal(f.q.snapshot().match.matchId,two);assert.equal(f.q.snapshot().messages.length,0);f.q.leave();
});

test('lease rejection closes a match and clears its transcript instead of silently continuing',async()=>{
  const f=fixture(),socket=await f.connect();socket.message(match());f.handler=async path=>{if(path.endsWith('queue-lease'))throw new Error('Your access ended.');return{};};
  await f.q.renew(f.q.generation);assert.equal(f.q.snapshot().status,'error');assert.equal(f.q.snapshot().match,null);assert.equal(socket.readyState,3);assert.equal(f.timers.size,0);assert.equal(f.errors.at(-1).message,'Your access ended.');assert.ok(f.requests.some(r=>r.path.endsWith('queue-leave')));
});

test('peer departure requires another explicit Find and timeout and rate errors stay actionable',async()=>{
  const f=fixture(),socket=await f.connect();socket.message(match());socket.message({type:'queue-ended',matchId:one,reason:'peer-left'});
  assert.equal(f.q.snapshot().status,'ended');assert.equal(socket.sent.filter(p=>p.type==='find').length,1);
  await f.q.find();assert.equal(socket.sent.filter(p=>p.type==='find').length,2);socket.message({type:'error',code:'queue_find_rate',message:'Wait before finding another player.',retryAfter:5});assert.equal(f.q.snapshot().status,'idle');assert.equal(f.q.snapshot().retryAfter,5);
  await f.q.find();socket.message({type:'queue-idle',reason:'search-expired'});assert.equal(f.q.snapshot().status,'idle');assert.match(f.q.snapshot().error,/10 minutes/);f.q.leave();
});

test('idempotent state packets recover a current match and malformed secure connection data is rejected',async()=>{
  const f=fixture(),socket=await f.connect();socket.message({type:'queue-state',state:'matched',match:match(two)});assert.equal(f.q.snapshot().match.matchId,two);
  socket.message({...match(),channelId:'ordinary-server-room'});assert.equal(f.q.snapshot().status,'error');assert.equal(socket.readyState,3);assert.equal(f.q.snapshot().match,null);
  const other=fixture();other.handler=async()=>({ticket:'x'.repeat(44),wsUrl:'ws://remote.example/connect'});await other.q.find();assert.equal(other.sockets.length,0);assert.equal(other.errors[0].code,'queue_protocol_error');
  const credentials=fixture();credentials.handler=async()=>({ticket:'x'.repeat(44),wsUrl:'wss://user:password@backend.example/connect'});await credentials.q.find();assert.equal(credentials.sockets.length,0);
});

test('queue text enforces match binding, character limits, interval and socket backpressure locally',async()=>{
  const f=fixture();assert.throws(()=>f.q.sendText('hello'),/Find a player/);const socket=await f.connect();socket.message(match());
  assert.throws(()=>f.q.sendText('x'.repeat(501)),/500/);f.q.sendText(' First message ');const first=socket.sent.at(-1);assert.equal(first.type,'text');assert.equal(first.body,'First message');assert.equal(first.matchId,one);assert.match(first.id,/^[0-9a-f-]{36}$/);
  assert.throws(()=>f.q.sendText('too fast'),error=>error.code==='queue_text_limited');f.now+=2000;socket.bufferedAmount=70000;assert.throws(()=>f.q.sendText('backpressure'),error=>error.code==='queue_busy');socket.bufferedAmount=0;f.q.sendText('allowed');assert.equal(socket.sent.at(-1).body,'allowed');f.q.leave();
});

test('a missing welcome and an expired lease close the socket without automatic reconnect loops',async()=>{
  const f=fixture();await f.q.find();f.advance(15000);assert.equal(f.q.snapshot().status,'error');assert.equal(f.sockets[0].readyState,3);assert.equal(f.timers.size,0);assert.equal(f.requests.length,1);
  const other=fixture(),socket=await other.connect();socket.message(match());other.q.p.clearTimeout(other.q.renewTimer);other.advance(90000);assert.equal(other.q.snapshot().status,'error');assert.equal(other.q.snapshot().match,null);assert.equal(other.sockets.length,1);assert.equal(other.timers.size,0);
});
