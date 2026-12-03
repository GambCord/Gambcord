import test,{beforeEach,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import worker from '../backend/src/index.js';
import {environment,mockGoogle,setupTwoMembers,call,token,origin} from './fixtures.mjs';
import {utcDay} from '../backend/src/quota.js';
const PNG=Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1WQAAAAASUVORK5CYII=','base64'));
const GIF=Uint8Array.from(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64'));
let env,google,pair;
beforeEach(async()=>{google=mockGoogle();env=environment({FIRESTORE_ENABLED:'false'});pair=await setupTwoMembers(worker,env);});
afterEach(()=>{google.restore();env.DB.close();});
async function binary(path,{uid='alice',method='GET',bytes,mime='image/png',headers={}}={}){
 const h={Origin:origin,Authorization:'Bearer '+await token(uid),...headers};if(bytes!==undefined){h['Content-Type']=mime;h['X-File-Name']='crop.png';}
 const response=await worker.fetch(new Request('https://gambcord-api.test'+path,{method,headers:h,...(bytes===undefined?{}:{body:bytes,duplex:'half'})}),env);
 return{status:response.status,headers:response.headers,data:response.headers.get('content-type')?.startsWith('image/')?new Uint8Array(await response.arrayBuffer()):await response.json()};
}
const upload=(kind='avatar',options={})=>binary(options.serverId?`/v1/servers/${options.serverId}/artwork/${kind}`:`/v1/profile/artwork/${kind}`,{method:'POST',bytes:PNG,...options});
const save=(body,uid='alice')=>call(worker,env,'/v1/profile',{uid,method:'POST',body});
const total=key=>env.DB.sqlite.prepare('SELECT value FROM app_state WHERE key=?').get(key).value;
async function manager(){
 const role=await call(worker,env,`/v1/servers/${pair.server.id}/roles`,{method:'POST',body:{name:'Art lead',color:'#8888ff',position:20,permissions:{viewChannel:true,manageServer:true}}});
 assert.equal(role.status,200,JSON.stringify(role.data));
 assert.equal((await call(worker,env,`/v1/servers/${pair.server.id}/members/bob/roles`,{method:'PUT',body:{roleIds:[role.data.role.id]}})).status,200);
 return role.data.role;
}

test('pending profile artwork is private and saved artwork appears in profile, bootstrap, friends and message authors',async()=>{
 const result=await upload();assert.equal(result.status,200,JSON.stringify(result.data));const id=result.data.artwork.id;
 assert.equal((await binary('/v1/artwork/'+id,{uid:'bob'})).status,404);
 const saved=await save({avatarAssetId:id,effect:'ringworld',bio:'Spartan squad'});assert.equal(saved.status,200,JSON.stringify(saved.data));assert.equal(saved.data.user.avatarAssetId,id);assert.equal(saved.data.user.avatarUrl,'');
 const read=await binary('/v1/artwork/'+id,{uid:'bob'});assert.equal(read.status,200);assert.deepEqual(read.data,PNG);assert.equal(read.headers.get('cache-control'),'private, no-store');assert.equal(read.headers.get('access-control-allow-origin'),origin);
 assert.equal((await call(worker,env,'/v1/profiles/alice',{uid:'bob'})).data.profile.avatarAssetId,id);
 assert.equal((await call(worker,env,'/v1/bootstrap')).data.user.avatarAssetId,id);
 await call(worker,env,'/v1/friends',{uid:'bob',method:'POST',body:{userId:'alice'}});
 await call(worker,env,'/v1/friends/bob',{method:'POST',body:{action:'accept'}});
 assert.equal((await call(worker,env,'/v1/friends',{uid:'bob'})).data.friends[0].avatarAssetId,id);
 const msg=await call(worker,env,`/v1/channels/${pair.channel.id}/messages`,{method:'POST',body:{id:crypto.randomUUID(),body:'ready?'}});
 assert.equal(msg.status,200);assert.equal(msg.data.message.author.avatarAssetId,id);assert.equal(msg.data.message.author.effect,'ringworld');
});

test('all gaming effects persist through the additive table and legacy effects remain compatible',async()=>{
 for(const effect of ['ringworld','los_santos','vice_city','overworld','night_city','midnight_run','arcade','none','glow','sparkle','orbit']){
  const response=await save({effect});assert.equal(response.status,200,JSON.stringify(response.data));assert.equal(response.data.user.effect,effect);
  assert.equal((await call(worker,env,'/v1/profiles/alice')).data.profile.effect,effect);
 }
 const before=(await call(worker,env,'/v1/profiles/alice')).data.profile;
 assert.equal((await save({effect:'script<script>',displayName:'must not save'})).status,400);
 assert.equal((await call(worker,env,'/v1/profiles/alice')).data.profile.displayName,before.displayName);
 env.DB.sqlite.exec(readFileSync(new URL('../backend/schema.sql',import.meta.url),'utf8'));
 assert.equal((await call(worker,env,'/v1/profiles/alice')).data.profile.effect,'orbit');
});

test('profile artwork cannot be stolen, assigned to the wrong slot, or mixed into server artwork',async()=>{
 const avatar=(await upload()).data.artwork.id,banner=(await upload('banner')).data.artwork.id;
 assert.equal((await save({avatarAssetId:avatar},'bob')).status,409);
 assert.equal((await save({avatarAssetId:banner})).status,409);
 assert.equal((await save({bannerAssetId:avatar})).status,409);
 const response=await call(worker,env,`/v1/servers/${pair.server.id}`,{method:'PATCH',body:{iconAssetId:avatar,name:'bad update'}});
 assert.equal(response.status,409);
 assert.equal((await call(worker,env,`/v1/servers/${pair.server.id}`)).data.server.name,pair.server.name);
});

test('server artwork requires Manage server, remains member-only, and can be maintained by another manager after commit',async()=>{
 assert.equal((await call(worker,env,'/v1/register',{uid:'eve',method:'POST',body:{handle:'eve'}})).status,200);
 assert.equal((await upload('icon',{serverId:pair.server.id,uid:'bob'})).status,403);
 const icon=(await upload('icon',{serverId:pair.server.id})).data.artwork.id;
 const banner=(await upload('banner',{serverId:pair.server.id})).data.artwork.id;
 await manager();
 assert.equal((await call(worker,env,`/v1/servers/${pair.server.id}`,{uid:'bob',method:'PATCH',body:{iconAssetId:icon}})).status,409,'pending file belongs to uploading manager');
 const saved=await call(worker,env,`/v1/servers/${pair.server.id}`,{method:'PATCH',body:{iconAssetId:icon,bannerAssetId:banner}});assert.equal(saved.status,200,JSON.stringify(saved.data));assert.equal(saved.data.server.iconAssetId,icon);
 assert.equal((await binary('/v1/artwork/'+banner,{uid:'bob'})).status,200);assert.equal((await binary('/v1/artwork/'+banner,{uid:'eve'})).status,403);
 const next=await call(worker,env,`/v1/servers/${pair.server.id}`,{uid:'bob',method:'PATCH',body:{name:'Our banner'}});assert.equal(next.status,200);assert.equal(next.data.server.bannerAssetId,banner);
 assert.equal((await call(worker,env,'/v1/bootstrap',{uid:'bob'})).data.servers[0].iconAssetId,icon);
});

test('server asset assignment is scoped to its server even when the editor owns both',async()=>{
 const first=(await upload('banner',{serverId:pair.server.id})).data.artwork.id;
 const other=(await call(worker,env,'/v1/servers',{method:'POST',body:{name:'Other',icon:'G',color:'#8888ff'}})).data.server;
 const response=await call(worker,env,`/v1/servers/${other.id}`,{method:'PATCH',body:{bannerAssetId:first}});assert.equal(response.status,409);
 assert.equal(total('upload_count'),1);
});

test('replacing and removing artwork reclaim bytes and null also clears legacy hosted images',async()=>{
 await save({avatarUrl:'https://example.com/old.png',bannerUrl:'https://example.com/banner.png'});
 const first=(await upload()).data.artwork.id;await save({avatarAssetId:first});
 const second=(await upload()).data.artwork.id;await save({avatarAssetId:second});
 assert.equal(total('upload_count'),1);assert.equal(total('upload_bytes'),PNG.length);assert.equal((await binary('/v1/artwork/'+first)).status,404);
 const cleared=await save({avatarAssetId:null,bannerAssetId:null});assert.equal(cleared.status,200);assert.equal(cleared.data.user.avatarAssetId,null);assert.equal(cleared.data.user.avatarUrl,'');assert.equal(cleared.data.user.bannerUrl,'');assert.equal(total('upload_count'),0);
});

test('discarding a pending image is owner-only, and saved images must be removed through settings',async()=>{
 const first=(await upload()).data.artwork.id;
 assert.equal((await binary('/v1/artwork/'+first,{uid:'bob',method:'DELETE'})).status,403);
 assert.equal((await binary('/v1/artwork/'+first,{method:'DELETE'})).status,200);assert.equal(total('upload_bytes'),0);
 const next=(await upload()).data.artwork.id;await save({avatarAssetId:next});
 assert.equal((await binary('/v1/artwork/'+next,{method:'DELETE'})).status,409);assert.equal(total('upload_count'),1);
});

test('pending expiry and shared cleanup prevent abandoned artwork taking storage permanently',async()=>{
 const id=(await upload()).data.artwork.id;env.DB.sqlite.prepare('UPDATE artwork SET created_at=? WHERE id=?').run(Date.now()-3600001,id);
 assert.equal((await binary('/v1/artwork/'+id)).status,404);assert.equal((await save({avatarAssetId:id})).status,409);
 const chat=await binary(`/v1/channels/${pair.channel.id}/uploads`,{method:'POST',bytes:PNG});assert.equal(chat.status,200,JSON.stringify(chat.data));
 assert.equal(env.DB.sqlite.prepare('SELECT COUNT(*) AS n FROM artwork').get().n,0);assert.equal(total('upload_count'),1);
});

test('a discarded crop racing profile save cannot partially change profile metadata or delete its old image',async()=>{
 const old=(await upload()).data.artwork.id;await save({avatarAssetId:old,bio:'original'});const next=(await upload()).data.artwork.id;
 const original=env.DB.batch.bind(env.DB);let fired=false;
 env.DB.batch=async statements=>{if(!fired&&statements.some(s=>s.sql.startsWith('UPDATE users SET handle='))){fired=true;env.DB.sqlite.prepare('DELETE FROM artwork WHERE id=?').run(next);}return original(statements);};
 const result=await save({avatarAssetId:next,bio:'bad change'});assert.equal(result.status,409);
 const user=(await call(worker,env,'/v1/profiles/alice')).data.profile;assert.equal(user.bio,'original');assert.equal(user.avatarAssetId,old);assert.equal((await binary('/v1/artwork/'+old)).status,200);
});

test('a raced server artwork save cannot partially change the name or remove previous artwork',async()=>{
 const old=(await upload('banner',{serverId:pair.server.id})).data.artwork.id;await call(worker,env,`/v1/servers/${pair.server.id}`,{method:'PATCH',body:{bannerAssetId:old}});
 const next=(await upload('banner',{serverId:pair.server.id})).data.artwork.id;const original=env.DB.batch.bind(env.DB);let fired=false;
 env.DB.batch=async statements=>{if(!fired&&statements.some(s=>s.sql.startsWith('UPDATE servers SET name='))){fired=true;env.DB.sqlite.prepare('DELETE FROM artwork WHERE id=?').run(next);}return original(statements);};
 const result=await call(worker,env,`/v1/servers/${pair.server.id}`,{method:'PATCH',body:{bannerAssetId:next,name:'bad change'}});assert.equal(result.status,409);
 const server=(await call(worker,env,`/v1/servers/${pair.server.id}`)).data.server;assert.equal(server.name,pair.server.name);assert.equal(server.bannerAssetId,old);assert.equal(total('upload_count'),1);
});

test('server access revoked during image retrieval prevents returning private banner bytes',async()=>{
 const id=(await upload('banner',{serverId:pair.server.id})).data.artwork.id;await call(worker,env,`/v1/servers/${pair.server.id}`,{method:'PATCH',body:{bannerAssetId:id}});
 const original=env.DB.prepare.bind(env.DB);let fired=false;
 env.DB.prepare=sql=>{if(!fired&&sql==='SELECT data FROM artwork WHERE id=?')return{bind(...args){const statement=original(sql).bind(...args);return{async first(column){const bytes=await statement.first(column);fired=true;env.DB.sqlite.prepare('DELETE FROM memberships WHERE server_id=? AND user_id=?').run(pair.server.id,'bob');return bytes;}};}};return original(sql);};
 assert.equal((await binary('/v1/artwork/'+id,{uid:'bob'})).status,403);
});

test('an image removed during its byte read never returns stale profile artwork',async()=>{
 const id=(await upload()).data.artwork.id;await save({avatarAssetId:id});const original=env.DB.prepare.bind(env.DB);let fired=false;
 env.DB.prepare=sql=>{if(!fired&&sql==='SELECT data FROM artwork WHERE id=?')return{bind(...args){const statement=original(sql).bind(...args);return{async first(column){const bytes=await statement.first(column);fired=true;env.DB.sqlite.prepare('DELETE FROM artwork WHERE id=?').run(id);return bytes;}};}};return original(sql);};
 assert.equal((await binary('/v1/artwork/'+id,{uid:'bob'})).status,404);
});

test('artwork shares chat upload byte/count and per-account/app rate budgets',async()=>{
 env.UPLOAD_TOTAL_BYTES=String(1024*1024);const large=new Uint8Array(1024*1024);large.set(PNG);
 const result=await binary(`/v1/channels/${pair.channel.id}/uploads`,{method:'POST',bytes:large});assert.equal(result.status,200);
 assert.equal((await upload()).status,507);assert.equal(total('upload_count'),1);
 await binary('/v1/uploads/'+result.data.media.attachmentId,{method:'DELETE'});
 env.DB.sqlite.prepare("UPDATE daily_usage SET requests=19 WHERE scope='upload-user-alice' AND period=?").run(utcDay());
 const pairResults=await Promise.all([upload(),binary(`/v1/channels/${pair.channel.id}/uploads`,{method:'POST',bytes:PNG})]);assert.deepEqual(pairResults.map(r=>r.status).sort(),[200,429]);
 env.DB.sqlite.prepare("UPDATE daily_usage SET requests=100 WHERE scope='uploads' AND period=?").run(utcDay());assert.equal((await upload('avatar',{uid:'bob'})).status,429);
});

test('cropped artwork rejects animated GIF/documents and enforces actual stream size',async()=>{
 assert.equal((await upload('avatar',{bytes:GIF,mime:'image/gif'})).status,415);
 assert.equal((await upload('avatar',{bytes:new TextEncoder().encode('<svg/>'),mime:'image/svg+xml'})).status,415);
 const stream=new ReadableStream({start(c){c.enqueue(new Uint8Array(1024*1024));c.enqueue(PNG);c.close();}});
 assert.equal((await upload('avatar',{bytes:stream})).status,413);assert.equal(total('upload_count'),0);
});
