// Global matchmaking within one GambCord deployment. No Minecraft client or
// game-server connection is implied. Queue/text traffic uses one bounded socket.
const noop=()=>{};
const failure=(message,code='queue_error',retryAfter=0)=>Object.assign(new Error(message),{code,retryAfter});
const defaultPlatform=()=>({WebSocket:globalThis.WebSocket,setTimeout:globalThis.setTimeout.bind(globalThis),clearTimeout:globalThis.clearTimeout.bind(globalThis),now:()=>Date.now(),randomId:()=>crypto.randomUUID()});
const validId=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{1,150}$/.test(value);

export class MinecraftQueue {
  constructor({api,onChange=noop,onError=noop,platform={}}={}){
    this.api=api;this.onChange=onChange;this.onError=onError;this.p={...defaultPlatform(),...platform};
    this.generation=0;this.revision=0;this.socket=null;this.renewTimer=null;this.expiryTimer=null;this.connectTimer=null;this.lastFindAt=0;this.lastTextAt=0;
    this.reset();
  }
  reset(){this.status='idle';this.connectionId=null;this.edition='either';this.match=null;this.messages=[];this.error=null;this.retryAfter=0;this.waitingCount=0;this.waitingSince=null;this.expiresAt=0;this.sessionEndsAt=0;this.renewAfterMs=45000;this.limits={};this.lastTextAt=-Infinity;}
  snapshot(){return{status:this.status,connectionId:this.connectionId,edition:this.edition,match:this.match?{...this.match,peer:{...this.match.peer}}:null,messages:this.messages.map(m=>({...m,author:{...m.author}})),error:this.error,retryAfter:this.retryAfter,waitingCount:this.waitingCount,waitingSince:this.waitingSince,sessionEndsAt:this.sessionEndsAt,limits:{...this.limits}};}
  emit(){this.revision++;this.onChange(this.snapshot());}
  report(error){this.error=error.message||String(error);this.retryAfter=Number(error.retryAfter)||0;this.emit();this.onError(error);}
  send(packet){if(!this.socket||this.socket.readyState!==1)throw failure('The queue connection is not ready. Find a player again.','queue_disconnected');if(this.socket.bufferedAmount>65536)throw failure('The connection is busy. Please wait a moment.','queue_busy');this.socket.send(JSON.stringify(packet));}
  async find({edition=this.edition}={}){
    if(!['java','bedrock','either'].includes(edition))throw failure('Choose Java, Bedrock, or either edition.','invalid_edition');
    if(this.status==='connecting'||this.status==='waiting')return;
    if(this.match)throw failure('Skip or leave the current match first.','queue_already_matched');
    this.error=null;this.retryAfter=0;
    if(this.socket?.readyState===1&&this.connectionId&&this.edition===edition){this.send({type:'find'});this.status='waiting';this.waitingSince=this.p.now();this.emit();return;}
    this.leave({notify:true,emit:false});const generation=this.generation;this.edition=edition;this.status='connecting';this.emit();
    try{
      const data=await this.api('/v1/minecraft/queue-ticket',{method:'POST',body:{edition}});
      if(generation!==this.generation)return;
      let url;try{url=new URL(data.wsUrl);}catch{throw failure('The queue returned an invalid connection address.','queue_protocol_error');}
      if(url.username||url.password)throw failure('The queue returned an invalid connection address.','queue_protocol_error');
      if(url.protocol!=='wss:'&&!(url.protocol==='ws:'&&['localhost','127.0.0.1'].includes(url.hostname)))throw failure('The queue requires a secure WebSocket connection.','queue_protocol_error');
      if(typeof data.ticket!=='string'||data.ticket.length<20||data.ticket.length>256)throw failure('The queue returned an invalid access ticket.','queue_protocol_error');
      url.searchParams.set('ticket',data.ticket);
      this.renewAfterMs=Math.min(45000,Math.max(15000,Number(data.renewAfterMs)||45000));this.limits=data.limits||{};
      const socket=new this.p.WebSocket(url.href);this.socket=socket;
      const current=()=>generation===this.generation&&socket===this.socket;
      socket.addEventListener('message',event=>{if(current())this.receive(event.data,generation);});
      socket.addEventListener('close',()=>{if(current())this.disconnected('The queue connection ended. Your match has closed. Find a player when you’re ready.');});
      socket.addEventListener('error',()=>{if(current())this.disconnected('The queue could not connect. Check your connection and try again.');});
      this.connectTimer=this.p.setTimeout(()=>{if(current()&&!this.connectionId)this.disconnected('The queue connection timed out. Please try again.');},15000);
    }catch(error){if(generation!==this.generation)return;this.leave({notify:false,emit:false});this.status='error';this.report(error);}
  }
  receive(raw,generation){
    try{
      if(typeof raw!=='string'||raw.length>16384)throw failure('The queue sent an unsupported packet.','queue_protocol_error');
      const data=JSON.parse(raw);if(!data||typeof data!=='object'||Array.isArray(data))throw failure('The queue sent an invalid packet.','queue_protocol_error');
      if(data.type==='queue-welcome'){
        if(this.connectionId||!validId(data.connectionId))throw failure('The queue sent an invalid welcome.','queue_protocol_error');
        this.p.clearTimeout(this.connectTimer);this.connectTimer=null;this.connectionId=data.connectionId;this.sessionEndsAt=Number(data.sessionEndsAt)||this.p.now()+55*60000;this.expiresAt=Number(data.expiresAt)||this.p.now()+90000;this.limits=data.limits||this.limits;
        this.send({type:'find'});this.status='waiting';this.waitingSince=this.p.now();this.emit();this.schedule(generation);return;
      }
      if(!this.connectionId)return;
      if(data.type==='queue-waiting'){this.match=null;this.messages=[];this.status='waiting';this.waitingSince=Number(data.waitingSince)||this.p.now();this.waitingCount=Math.max(0,Math.min(64,Number(data.waitingCount)||0));this.error=null;this.emit();}
      else if(data.type==='queue-matched')this.applyMatch(data);
      else if(data.type==='queue-message'){
        const message=data.message;if(data.matchId!==this.match?.matchId||!message||!validId(message.id)||typeof message.body!=='string'||message.body.length>500||!message.author||typeof message.author.displayName!=='string'||!validId(message.author.id)||!Number.isFinite(Number(message.createdAt)))return;
        if(!this.messages.some(item=>item.id===message.id)){this.messages.push({...message});if(this.messages.length>40)this.messages.shift();this.emit();}
      }else if(data.type==='queue-ended'){
        if(this.match&&data.matchId!==this.match.matchId)return;
        this.match=null;this.messages=[];this.status='ended';this.reason=data.reason||'ended';this.error=data.reason==='blocked'?'This match ended because a block was applied.':data.reason==='skipped'?'Your partner moved on. Find another player when you’re ready.':data.reason==='expired'?'This match reached its time limit. Find a new player when you’re ready.':'Your partner left. Find another player when you’re ready.';this.emit();
      }else if(data.type==='queue-idle'){this.match=null;this.messages=[];this.status='idle';this.error=data.reason==='search-expired'?'No compatible player joined within 10 minutes. You can search again when you’re ready.':null;this.emit();}
      else if(data.type==='queue-state')this.applyState(data);
      else if(data.type==='error'){if(this.status==='waiting'&&!this.match)this.status='idle';this.report(failure(data.message||'The queue could not complete that action.',data.code||'queue_error',data.retryAfter));}
    }catch(error){if(generation===this.generation){this.leave({notify:true,emit:false});this.status='error';this.report(error);}}
  }
  applyMatch(data){
    if(!validId(data.matchId)||typeof data.channelId!=='string'||!/^queue_[0-9a-f-]{36}$/i.test(data.channelId)||!data.peer||!validId(data.peer.id)||typeof data.peer.displayName!=='string')throw failure('The queue returned an invalid match.','queue_protocol_error');
    const different=this.match?.matchId!==data.matchId;this.match={matchId:data.matchId,channelId:data.channelId,peer:{...data.peer},edition:data.edition||this.edition,createdAt:Number(data.createdAt)||this.p.now()};if(different)this.messages=[];this.status='matched';this.error=null;this.retryAfter=0;this.emit();
  }
  applyState(data){
    if(data.state==='matched'&&data.match)this.applyMatch(data.match);
    else if(data.state==='waiting'){this.match=null;this.messages=[];this.status='waiting';this.waitingSince=Number(data.waitingSince)||this.p.now();this.emit();}
    else if(data.state==='idle'){const hadMatch=Boolean(this.match);this.match=null;this.messages=[];this.status=hadMatch?'ended':'idle';if(hadMatch)this.error='The match ended. Find another player when you’re ready.';this.emit();}
  }
  schedule(generation){
    this.p.clearTimeout(this.renewTimer);this.p.clearTimeout(this.expiryTimer);
    const until=Math.min(this.expiresAt,this.sessionEndsAt)-this.p.now();
    this.expiryTimer=this.p.setTimeout(()=>{if(generation===this.generation)this.disconnected('Your queue access expired. Find a player again when you’re ready.');},Math.max(0,until));
    this.renewTimer=this.p.setTimeout(()=>this.renew(generation),Math.min(this.renewAfterMs,Math.max(1000,until-1000)));
  }
  async renew(generation){
    if(generation!==this.generation||!this.connectionId)return;
    const revision=this.revision,connectionId=this.connectionId;
    try{
      const data=await this.api('/v1/minecraft/queue-lease',{method:'POST',body:{connectionId}});if(generation!==this.generation||connectionId!==this.connectionId)return;
      this.expiresAt=Number(data.expiresAt)||this.expiresAt;this.sessionEndsAt=Number(data.sessionEndsAt)||this.sessionEndsAt;
      if(revision===this.revision)this.applyState(data);
      this.schedule(generation);
    }catch(error){if(generation===this.generation){this.leave({notify:true,emit:false});this.status='error';this.report(error);}}
  }
  skip(){if(!this.match)return;this.send({type:'skip',matchId:this.match.matchId});this.match=null;this.messages=[];this.status='waiting';this.waitingSince=this.p.now();this.error=null;this.retryAfter=0;this.emit();}
  sendText(body){
    if(!this.match||this.status!=='matched')throw failure('Find a player before sending a message.','queue_not_matched');
    const text=String(body||'').trim();if(!text||text.length>500)throw failure('Use between 1 and 500 characters.','invalid_message');
    const now=this.p.now();if(now-this.lastTextAt<2000)throw failure('Wait two seconds between queue messages.','queue_text_limited',2);
    this.send({type:'text',matchId:this.match.matchId,id:this.p.randomId(),body:text});this.lastTextAt=now;
  }
  leave({notify=true,emit=true}={}){
    const socket=this.socket,connectionId=this.connectionId;this.generation++;this.socket=null;
    for(const timer of [this.renewTimer,this.expiryTimer,this.connectTimer])this.p.clearTimeout(timer);this.renewTimer=this.expiryTimer=this.connectTimer=null;
    if(notify&&socket?.readyState===1)try{socket.send(JSON.stringify({type:'leave'}));}catch{}
    try{socket?.close();}catch{}
    if(notify&&connectionId)Promise.resolve(this.api('/v1/minecraft/queue-leave',{method:'POST',body:{connectionId}})).catch(noop);
    this.reset();if(emit)this.emit();
  }
  disconnected(message){this.leave({notify:false,emit:false});this.status='error';this.error=message;this.emit();}
}
