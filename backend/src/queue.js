import { HttpError, fail, randomCode, randomId, validateId, jsonBody, textField, integerSetting } from './common.js';
import { enrichProfiles } from './social.js';
import { reserveUsage, utcDay } from './quota.js';

export const QUEUE_LIMITS = Object.freeze({ maxConnections:64, maxTickets:32, maxDailyUsers:256,
  ticketMs:30000, leaseMs:90000, renewAfterMs:45000, sessionMs:55*60000, waitMs:10*60000,
  findIntervalMs:5000, findsPerDay:30, matchesPerDay:500,
  messageCharacters:500, messageIntervalMs:2000, messagesPerMinute:10, messagesPerDay:150, appMessagesPerDay:3000,
  packetsPerMinute:60, packetsPerTenSeconds:20, packetBytes:4096, retainedMessageIds:8 });
const TICKET=/^[A-Za-z0-9_-]{44}$/;
const MATCH=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const encoder=new TextEncoder();
const own=(object,key)=>Object.prototype.hasOwnProperty.call(object,key);
const day=now=>Math.floor(now/86400000);
export const isQueueChannel=id=>typeof id==='string' && id.startsWith('queue_') && MATCH.test(id.slice(6));
const ref=socket=>{try{return socket.deserializeAttachment();}catch{return null;}};
const send=(socket,value)=>{try{socket.send(JSON.stringify(value));return true;}catch{return false;}};
function save(socket,data){if(encoder.encode(JSON.stringify(data)).length>4096)fail(400,'queue_profile_large','Your queue profile is too large.');socket.serializeAttachment(data);}
function compactProfile(profile,uid){
  return {id:uid,uid,displayName:String(profile.displayName||'Player').slice(0,40),handle:String(profile.handle||'player').slice(0,24),color:profile.color||'#8b7cf6',
    effect:typeof profile.effect==='string'?profile.effect.slice(0,32):'none',
    avatarUrl:typeof profile.avatarUrl==='string'&&profile.avatarUrl.length<=384?profile.avatarUrl:'',
    avatarAssetId:profile.avatarAssetId||null,bannerAssetId:profile.bannerAssetId||null};
}
function requireQueue(env){if(!env.MINECRAFT_QUEUE||env.MINECRAFT_QUEUE_ENABLED==='false')fail(503,'queue_not_configured','Minecraft queue needs the updated GambCord backend and its Minecraft Queue binding.');}
function stub(env){requireQueue(env);return env.MINECRAFT_QUEUE.get(env.MINECRAFT_QUEUE.idFromName('global-minecraft-v1'));}
async function internal(env,path,body){
  let timer;
  try{
    const response=await Promise.race([stub(env).fetch(new Request('https://minecraft.internal'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)})),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new HttpError(503,'queue_unavailable','Minecraft queue is temporarily unavailable. Try again later.',15)),5000);})]);
    const data=await response.json();if(!response.ok)fail(response.status,data.error?.code||'queue_unavailable',data.error?.message||'Minecraft queue is unavailable.',data.error?.retryAfter);return data;
  }finally{clearTimeout(timer);}
}
export async function getQueueVoiceAuthorization(env,uid,channelId){
  if(!isQueueChannel(channelId))fail(400,'invalid_queue_match','Choose an active Minecraft match.');
  return internal(env,'/authorize',{uid,matchId:channelId.slice(6)});
}
export async function invalidateQueueBlock(env,first,second){
  if(!env.MINECRAFT_QUEUE||env.MINECRAFT_QUEUE_ENABLED==='false')return {};
  try{await internal(env,'/block',{first,second});return {};}catch{return {queueWarning:'The block is saved. A queue connection may take up to 90 seconds to expire; leave the match now.'};}
}
export async function upgradeMinecraftQueue(request,env){
  requireQueue(env);const origin=request.headers.get('origin');
  if(!origin||!String(env.ALLOWED_ORIGINS||'').split(',').map(s=>s.trim()).includes(origin))fail(403,'origin_not_allowed','Open the queue from your GambCord website.');
  if(request.method!=='GET'||request.headers.get('upgrade')?.toLowerCase()!=='websocket')fail(426,'websocket_required','Connect to the queue using a WebSocket.');
  const ticket=new URL(request.url).searchParams.get('ticket');if(!TICKET.test(ticket||''))fail(401,'queue_ticket_invalid','This queue ticket is invalid. Join again.');
  return stub(env).fetch(new Request('https://minecraft.internal/connect?ticket='+encodeURIComponent(ticket),{headers:{Upgrade:'websocket'}}));
}
export async function handleQueueRoute(request,env,url,user){
  const path=url.pathname.replace(/\/$/,'');if(request.method!=='POST'||!['/v1/minecraft/queue-ticket','/v1/minecraft/queue-lease','/v1/minecraft/queue-leave'].includes(path))return {handled:false};
  requireQueue(env);const body=await jsonBody(request);let response;
  if(path.endsWith('queue-ticket')){
    const edition=body.edition||'either';if(!['java','bedrock','either'].includes(edition))fail(400,'queue_edition','Choose Java, Bedrock, or either edition.');
    const profile=compactProfile((await enrichProfiles(env,[user]))[0],user.uid);
    const ticket=await internal(env,'/ticket',{uid:user.uid,profile,edition});
    const ws=new URL(request.url);ws.protocol=ws.protocol==='http:'?'ws:':'wss:';ws.pathname='/v1/minecraft/queue';ws.search='';ws.hash='';
    response={...ticket,wsUrl:ws.href,renewAfterMs:QUEUE_LIMITS.renewAfterMs,limits:QUEUE_LIMITS};
  }else{
    validateId(body.connectionId);
    response=await internal(env,path.endsWith('queue-lease')?'/renew':'/leave',{uid:user.uid,connectionId:body.connectionId});
  }
  return {handled:true,response};
}
function jsonError(error){const known=error instanceof HttpError;return Response.json({error:{code:known?error.code:'queue_unavailable',message:known?error.message:'Minecraft queue is temporarily unavailable.',...(error.retryAfter?{retryAfter:error.retryAfter}:{})}},{status:known?error.status:503,headers:{'cache-control':'no-store'}});}
function emptyRate(){return {finds:0,lastFind:0,messages:0,lastMessage:0,messageMinute:-1,messageCount:0,lastTicket:0,tickets:0};}
const pairCompatible=(a,b)=>a.edition==='either'||b.edition==='either'||a.edition===b.edition;

// A single small matcher coordinates this GambCord deployment. Queue state is
// held in hibernation attachments. Only bounded daily counters/tickets persist;
// text is delivered to the active pair and is never stored in D1 or Firestore.
export class GambCordMinecraftQueue{
  constructor(ctx,env){this.ctx=ctx;this.env=env;}
  sockets(){return this.ctx.getWebSockets().filter(socket=>{const data=ref(socket);return data&&!data.closed;});}
  socket(uid,connectionId){return this.sockets().find(s=>{const d=ref(s);return d.uid===uid&&(!connectionId||d.connectionId===connectionId);});}
  async control(){const now=Date.now(),saved=await this.ctx.storage.get('control');return saved?.day===day(now)?saved:{day:day(now),users:{},messages:0,matches:0};}
  rate(control,uid){if(!own(control.users,uid)){if(Object.keys(control.users).length>=QUEUE_LIMITS.maxDailyUsers)fail(429,'queue_daily_capacity','The queue has reached its daily participant allowance. Try again after UTC midnight.',this.untilReset());Object.defineProperty(control.users,uid,{value:emptyRate(),enumerable:true,writable:true,configurable:true});}return control.users[uid];}
  untilReset(){return Math.max(1,Math.ceil(((day(Date.now())+1)*86400000-Date.now())/1000));}
  async budget(reads=500){
    const env=this.env,now=Date.now();
    const reserved=await reserveUsage(env.DB,'app',utcDay(now),{requests:1,reads,writes:16},{requests:integerSetting(env,'MAX_API_REQUESTS_PER_DAY',20000,1,20000),reads:integerSetting(env,'D1_READ_RESERVE_LIMIT',4000000,1,4000000),writes:integerSetting(env,'D1_WRITE_RESERVE_LIMIT',80000,1,80000)},now);
    if(!reserved)fail(503,'daily_safety_limit','GambCord has reached its daily safety budget. Leave the queue and try again after UTC midnight.',this.untilReset());
  }
  matchView(socket){const d=ref(socket);if(d.state!=='matched'||!d.matchId)return null;const peer=this.socket(d.peerId);const p=peer&&ref(peer);if(!p||p.matchId!==d.matchId||p.peerId!==d.uid)return null;return {matchId:d.matchId,channelId:'queue_'+d.matchId,peer:p.profile,edition:d.matchEdition,createdAt:d.matchedAt};}
  stateView(socket){const d=ref(socket);return {connectionId:d.connectionId,expiresAt:d.expiresAt,sessionEndsAt:d.sessionEndsAt,state:d.state,edition:d.edition,waitingSince:d.waitingSince||null,match:this.matchView(socket)};}
  async pairAllowed(first,second){
    const row=await this.env.DB.prepare(`SELECT a.uid FROM users a JOIN users b ON b.uid=? AND b.disabled=0 WHERE a.uid=? AND a.disabled=0
      AND NOT EXISTS(SELECT 1 FROM user_blocks WHERE (blocker_id=? AND blocked_id=?) OR (blocker_id=? AND blocked_id=?))`).bind(second,first,first,second,second,first).first();return Boolean(row);
  }
  async invalidateVoice(matchId){
    if(!matchId||!this.env.VOICE_ROOMS)return true;let timer;
    try{const room=this.env.VOICE_ROOMS.get(this.env.VOICE_ROOMS.idFromName('q.'+matchId));const r=await Promise.race([room.fetch(new Request('https://voice.internal/invalidate',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({authRevision:1,muteRevision:0,channelId:'queue_'+matchId})})),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('timeout')),3000);})]);return r.ok;}catch{return false;}finally{clearTimeout(timer);}
  }
  async endMatch(socket,reason='peer-left',expected=null){
    const d=ref(socket);if(!d||d.state!=='matched'||!d.matchId)return false;if(expected&&d.matchId!==expected)return false;
    const matchId=d.matchId,peer=this.socket(d.peerId),p=peer&&ref(peer);
    for(const [target,data]of [[socket,d],[peer,p]]){
      if(!target||!data||data.matchId!==matchId)continue;
      data.recentPeers=[data.peerId,...(data.recentPeers||[])].filter((id,i,array)=>id&&array.indexOf(id)===i).slice(0,3);
      data.state='idle';data.matchId=null;data.peerId=null;data.matchedAt=null;data.matchEdition=null;data.messageIds=[];data.waitingSince=null;save(target,data);
      send(target,{type:'queue-ended',matchId,reason,canFind:true});
    }
    const invalidated=await this.invalidateVoice(matchId);if(!invalidated)for(const target of [socket,peer])if(target)send(target,{type:'error',code:'queue_voice_delay',message:'The match ended. Leave the call; backend voice revocation may take up to 90 seconds.'});
    return true;
  }
  async disconnect(socket,reason='peer-left',code=1000){
    const d=ref(socket);if(!d||d.closed)return;await this.endMatch(socket,reason);const fresh=ref(socket);fresh.closed=true;fresh.state='idle';save(socket,fresh);try{socket.close(code,reason);}catch{}
  }
  async expire(){const now=Date.now(),closing=[];for(const s of this.sockets()){const d=ref(s);if(d.expiresAt<=now||d.sessionEndsAt<=now)closing.push(this.disconnect(s,'expired',4000));else if(d.state==='waiting'&&d.waitingSince+QUEUE_LIMITS.waitMs<=now){d.state='idle';d.waitingSince=null;save(s,d);send(s,{type:'queue-idle',reason:'search-expired'});}}await Promise.allSettled(closing);}
  async schedule(){const times=[];for(const s of this.sockets()){const d=ref(s);times.push(d.expiresAt,d.sessionEndsAt);if(d.state==='waiting')times.push(d.waitingSince+QUEUE_LIMITS.waitMs);}const tickets=await this.ctx.storage.get('tickets')||{};for(const t of Object.values(tickets))times.push(t.expiresAt);if(times.length)await this.ctx.storage.setAlarm(Math.max(Date.now()+1000,Math.min(...times)));else await this.ctx.storage.deleteAlarm();}
  async find(socket){
    let data=ref(socket);if(data.state==='matched'){send(socket,{type:'queue-matched',...this.matchView(socket)});return;}
    if(data.state==='waiting'){send(socket,{type:'queue-waiting',waitingSince:data.waitingSince,waitingCount:this.sockets().filter(s=>ref(s).state==='waiting').length});return;}
    const control=await this.control(),rate=this.rate(control,data.uid),now=Date.now();
    if(rate.lastFind>now-QUEUE_LIMITS.findIntervalMs)fail(429,'queue_find_rate','Wait a moment before finding another player.',Math.max(1,Math.ceil((rate.lastFind+QUEUE_LIMITS.findIntervalMs-now)/1000)));
    if(rate.finds>=QUEUE_LIMITS.findsPerDay||control.matches>=QUEUE_LIMITS.matchesPerDay)fail(429,'queue_find_daily','The queue matching allowance has been reached. Try again after UTC midnight.',this.untilReset());
    await this.budget(1000);rate.lastFind=now;rate.finds++;await this.ctx.storage.put('control',control);
    data.state='waiting';data.waitingSince=now;save(socket,data);
    const candidates=this.sockets().filter(other=>{const p=ref(other);return other!==socket&&p.state==='waiting'&&p.expiresAt>now&&p.sessionEndsAt>now&&pairCompatible(data,p)&&!(data.recentPeers||[]).includes(p.uid)&&!(p.recentPeers||[]).includes(data.uid);});
    if(candidates.length){
      const ids=candidates.map(s=>ref(s).uid);
      const allowed=(await this.env.DB.prepare(`WITH candidates(uid) AS (SELECT value FROM json_each(?)) SELECT u.uid FROM candidates c JOIN users u ON u.uid=c.uid AND u.disabled=0
        WHERE EXISTS(SELECT 1 FROM users WHERE uid=? AND disabled=0) AND NOT EXISTS(SELECT 1 FROM user_blocks b WHERE (b.blocker_id=? AND b.blocked_id=u.uid) OR (b.blocker_id=u.uid AND b.blocked_id=?))`).bind(JSON.stringify(ids),data.uid,data.uid,data.uid).all()).results.map(row=>row.uid);
      const eligible=candidates.filter(s=>allowed.includes(ref(s).uid));
      if(eligible.length){
        const random=crypto.getRandomValues(new Uint32Array(1))[0]/4294967296,peer=eligible[Math.floor(random*eligible.length)],p=ref(peer);
        // Recheck block/account state after candidate selection before publishing.
        if(await this.pairAllowed(data.uid,p.uid)){
          const matchId=randomId(),edition=data.edition==='either'?p.edition:p.edition==='either'?data.edition:data.edition;
          control.matches++;await this.ctx.storage.put('control',control);
          for(const [target,otherId]of [[socket,p.uid],[peer,data.uid]]){const d=ref(target);d.state='matched';d.matchId=matchId;d.peerId=otherId;d.matchedAt=now;d.matchEdition=edition;d.waitingSince=null;d.messageIds=[];save(target,d);}
          send(socket,{type:'queue-matched',...this.matchView(socket)});send(peer,{type:'queue-matched',...this.matchView(peer)});return;
        }
      }
    }
    send(socket,{type:'queue-waiting',waitingSince:now,waitingCount:this.sockets().filter(s=>ref(s).state==='waiting').length});
  }
  async handle(request){
    await this.expire();const url=new URL(request.url),now=Date.now();
    if(url.pathname==='/connect'){
      if(request.method!=='GET'||request.headers.get('upgrade')?.toLowerCase()!=='websocket')fail(426,'websocket_required','Use a WebSocket.');
      const ticket=url.searchParams.get('ticket');if(!TICKET.test(ticket||''))fail(401,'queue_ticket_invalid','This queue ticket is invalid. Join again.');
      const tickets=await this.ctx.storage.get('tickets')||{},entry=tickets[ticket];delete tickets[ticket];await this.ctx.storage.put('tickets',tickets);
      if(!entry||entry.expiresAt<=now)fail(401,'queue_ticket_invalid','This queue ticket expired or was already used. Join again.');
      if(this.socket(entry.uid))fail(409,'queue_already_connected','You already have the Minecraft queue open. Leave it in the other tab first.');
      if(this.sockets().length>=QUEUE_LIMITS.maxConnections)fail(429,'queue_full','The queue is full. Try again in a moment.',30);
      // Invalid/spent tickets are rejected before this authenticated account read.
      const account=await this.env.DB.prepare('SELECT disabled FROM users WHERE uid=?').bind(entry.uid).first();if(!account||account.disabled)fail(403,'account_disabled','This account is unavailable.');
      const pair=new WebSocketPair(),client=pair[0],server=pair[1];
      const data={uid:entry.uid,profile:entry.profile,edition:entry.edition,connectionId:randomId(),state:'idle',expiresAt:now+QUEUE_LIMITS.leaseMs,sessionEndsAt:now+QUEUE_LIMITS.sessionMs,waitingSince:null,matchId:null,peerId:null,recentPeers:[],messageIds:[],minute:-1,minuteCount:0,burst:-1,burstCount:0,closed:false};
      this.ctx.acceptWebSocket(server);save(server,data);send(server,{type:'queue-welcome',...this.stateView(server),profile:data.profile,limits:QUEUE_LIMITS});await this.schedule();return new Response(null,{status:101,webSocket:client});
    }
    if(request.method!=='POST')fail(404,'not_found','Unknown queue operation.');
    const body=await request.json();if(!body||typeof body!=='object'||Array.isArray(body))fail(400,'invalid_input','Invalid queue operation.');
    if(url.pathname==='/ticket'){
      const uid=validateId(body.uid);if(!['java','bedrock','either'].includes(body.edition))fail(400,'queue_edition','Choose an edition.');
      if(this.socket(uid))fail(409,'queue_already_connected','You already have the Minecraft queue open. Leave it in the other tab first.');
      const control=await this.control(),rate=this.rate(control,uid);
      if(rate.lastTicket>now-3000||rate.tickets>=30)fail(429,'queue_join_rate','Please wait before reopening the queue.',rate.tickets>=30?this.untilReset():3);
      const tickets=await this.ctx.storage.get('tickets')||{};for(const [key,value]of Object.entries(tickets))if(value.expiresAt<=now||value.uid===uid)delete tickets[key];
      if(Object.keys(tickets).length>=QUEUE_LIMITS.maxTickets||this.sockets().length>=QUEUE_LIMITS.maxConnections)fail(429,'queue_full','The queue is full. Try again shortly.',30);
      const ticket=randomCode()+randomCode(),expiresAt=now+QUEUE_LIMITS.ticketMs;rate.lastTicket=now;rate.tickets++;
      tickets[ticket]={uid,edition:body.edition,profile:compactProfile(body.profile||{},uid),expiresAt};await this.ctx.storage.put({control,tickets});await this.schedule();return Response.json({ticket,expiresAt});
    }
    if(url.pathname==='/renew'){
      const socket=this.socket(validateId(body.uid),validateId(body.connectionId));if(!socket)fail(404,'queue_session_missing','This queue session ended. Join again.');
      let d=ref(socket);if(d.state==='matched'&&!await this.pairAllowed(d.uid,d.peerId))await this.endMatch(socket,'blocked');
      d=ref(socket);d.expiresAt=Math.min(now+QUEUE_LIMITS.leaseMs,d.sessionEndsAt);save(socket,d);await this.schedule();return Response.json(this.stateView(socket));
    }
    if(url.pathname==='/leave'){
      const socket=this.socket(validateId(body.uid),validateId(body.connectionId));if(socket)await this.disconnect(socket,'peer-left');await this.schedule();return Response.json({ok:true});
    }
    if(url.pathname==='/authorize'){
      const socket=this.socket(validateId(body.uid)),d=socket&&ref(socket);
      if(!MATCH.test(body.matchId||'')||!d||d.state!=='matched'||d.matchId!==body.matchId)fail(403,'queue_match_ended','This Minecraft match is no longer active.');
      const peer=this.socket(d.peerId),p=peer&&ref(peer);
      if(!p||p.state!=='matched'||p.matchId!==d.matchId||p.peerId!==d.uid||!await this.pairAllowed(d.uid,p.uid)){await this.endMatch(socket,'blocked');fail(403,'queue_match_ended','This Minecraft match is no longer active.');}
      return Response.json({uid:d.uid,profile:d.profile,channelId:'queue_'+d.matchId,matchId:d.matchId,peerId:p.uid,expiresAt:Math.min(d.expiresAt,p.expiresAt),sessionEndsAt:Math.min(d.sessionEndsAt,p.sessionEndsAt),authRevision:0,muteRevision:0,permissions:{speak:true,share:true,camera:true,serverMuted:false},maxPeers:2});
    }
    if(url.pathname==='/block'){
      const first=validateId(body.first),second=validateId(body.second),socket=this.socket(first),d=socket&&ref(socket);
      if(d?.state==='matched'&&d.peerId===second)await this.endMatch(socket,'blocked');await this.schedule();return Response.json({ok:true});
    }
    fail(404,'not_found','Unknown queue operation.');
  }
  async fetch(request){return this.ctx.blockConcurrencyWhile(async()=>{try{return await this.handle(request);}catch(error){return jsonError(error);}});}
  async webSocketMessage(socket,packet){return this.ctx.blockConcurrencyWhile(async()=>{
    await this.expire();let data=ref(socket);if(!data||data.closed)return;const now=Date.now();
    if(typeof packet!=='string'||encoder.encode(packet).length>QUEUE_LIMITS.packetBytes){await this.disconnect(socket,'invalid-packet',4008);await this.schedule();return;}
    const minute=Math.floor(now/60000),burst=Math.floor(now/10000);data.minuteCount=data.minute===minute?data.minuteCount+1:1;data.minute=minute;data.burstCount=data.burst===burst?data.burstCount+1:1;data.burst=burst;save(socket,data);
    if(data.minuteCount>QUEUE_LIMITS.packetsPerMinute||data.burstCount>QUEUE_LIMITS.packetsPerTenSeconds){await this.disconnect(socket,'rate-limited',4008);await this.schedule();return;}
    let searching=false;
    try{
      const message=JSON.parse(packet);if(!message||typeof message!=='object'||Array.isArray(message))fail(400,'invalid_queue_message','Invalid queue message.');
      if(message.type==='ping'){send(socket,{type:'pong'});return;}
      if(message.type==='find'){searching=true;await this.find(socket);}
      else if(message.type==='leave'){await this.endMatch(socket,'peer-left',message.matchId||null);data=ref(socket);if(data.state!=='matched'){data.state='idle';data.waitingSince=null;save(socket,data);send(socket,{type:'queue-idle'});}}
      else if(message.type==='skip'){
        if(!MATCH.test(message.matchId||''))fail(400,'invalid_queue_match','Choose your current match.');
        if(data.matchId!==message.matchId){send(socket,{type:'queue-state',...this.stateView(socket)});return;}
        await this.endMatch(socket,'skipped',message.matchId);searching=true;await this.find(socket);
      }else if(message.type==='text'){
        if(!MATCH.test(message.matchId||'')||data.matchId!==message.matchId||data.state!=='matched')fail(409,'queue_match_changed','This message belongs to a previous match.');
        if(!MATCH.test(message.id||''))fail(400,'invalid_message_id','Use a UUID v4 message identifier.');
        const body=textField(message.body,'Queue message',1,QUEUE_LIMITS.messageCharacters);
        if(data.messageIds?.includes(message.id)){send(socket,{type:'queue-message-ack',matchId:data.matchId,id:message.id});return;}
        const control=await this.control(),rate=this.rate(control,data.uid);
        if(rate.lastMessage>now-QUEUE_LIMITS.messageIntervalMs)fail(429,'queue_message_rate','Wait two seconds between queue messages.',2);
        if(rate.messageMinute===minute&&rate.messageCount>=QUEUE_LIMITS.messagesPerMinute)fail(429,'queue_message_rate','You can send 10 queue messages per minute.',Math.max(1,Math.ceil(((minute+1)*60000-now)/1000)));
        if(rate.messages>=QUEUE_LIMITS.messagesPerDay||control.messages>=QUEUE_LIMITS.appMessagesPerDay)fail(429,'queue_message_daily','The queue text allowance has been reached for today.',this.untilReset());
        await this.budget(500);if(!await this.pairAllowed(data.uid,data.peerId)){await this.endMatch(socket,'blocked');fail(403,'contact_unavailable','This match is no longer available.');}
        const peer=this.socket(data.peerId);if(!peer||ref(peer).matchId!==data.matchId)fail(409,'queue_match_changed','The other player left this match.');
        rate.messages++;rate.lastMessage=now;rate.messageCount=rate.messageMinute===minute?rate.messageCount+1:1;rate.messageMinute=minute;control.messages++;await this.ctx.storage.put('control',control);
        data.messageIds=[message.id,...(data.messageIds||[])].slice(0,QUEUE_LIMITS.retainedMessageIds);save(socket,data);
        const response={type:'queue-message',matchId:data.matchId,message:{id:message.id,body,author:data.profile,createdAt:now}};send(socket,response);send(peer,response);
      }else fail(400,'invalid_queue_message','Unsupported queue message.');
    }catch(error){
      const current=ref(socket);
      if(searching&&current?.state==='waiting'){current.state='idle';current.waitingSince=null;save(socket,current);send(socket,{type:'queue-idle',reason:'request-failed'});}
      send(socket,{type:'error',code:error.code||(error instanceof SyntaxError?'invalid_queue_message':'queue_unavailable'),message:error instanceof HttpError?error.message:error instanceof SyntaxError?'Invalid queue message.':'Minecraft queue is temporarily unavailable. Try again later.',...(error.retryAfter?{retryAfter:error.retryAfter}:{})});
    }
    await this.schedule();
  });}
  async webSocketClose(socket){return this.ctx.blockConcurrencyWhile(async()=>{await this.disconnect(socket,'peer-left');await this.schedule();});}
  async webSocketError(socket){return this.webSocketClose(socket);}
  async alarm(){return this.ctx.blockConcurrencyWhile(async()=>{await this.expire();const now=Date.now(),tickets=await this.ctx.storage.get('tickets')||{};for(const [key,value]of Object.entries(tickets))if(value.expiresAt<=now)delete tickets[key];await this.ctx.storage.put('tickets',tickets);await this.schedule();});}
}
