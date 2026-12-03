import test, { beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../backend/src/index.js';
import { isAppAdmin } from '../backend/src/admin.js';
import { environment, mockGoogle, call, setupTwoMembers, token } from './fixtures.mjs';
import { resetAuthCaches } from '../backend/src/auth.js';
import { resetFirestoreCaches } from '../backend/src/firestore.js';

let env, google;
beforeEach(() => { resetAuthCaches(); resetFirestoreCaches(); env=environment(); google=mockGoogle(); });
afterEach(() => { google.restore(); env.DB.close(); });
const raw = (path, options={}) => call(worker, env, path, {...options,registerProfile:false});
const register = (uid, handle, extra={}) => raw('/v1/register', {uid,method:'POST',body:{handle,displayName:'A player',...extra}});
const count = () => env.DB.prepare('SELECT COUNT(*) AS n FROM users').first();

test('new verified accounts must choose a username; bootstrap never generates one', async () => {
  const missing=await raw('/v1/bootstrap');
  assert.equal(missing.status,409); assert.equal(missing.data.error.code,'profile_required');
  assert.equal((await count()).n,0);
  const result=await register('alice','My_Player',{displayName:'Alice'});
  assert.equal(result.status,200); assert.equal(result.data.user.handle,'my_player');
  assert.equal(result.data.user.displayName,'Alice');
  const boot=await raw('/v1/bootstrap');
  assert.equal(boot.status,200); assert.equal(boot.data.user.handle,'my_player');
});

test('username validation and verified Firebase identity precede profile writes', async () => {
  for(const handle of ['', 'ab', 'a'.repeat(25), 'has space', '<script>', 'éclair']) {
    const result=await register('alice',handle); assert.equal(result.status,400); assert.equal(result.data.error.code,'invalid_handle');
  }
  assert.equal((await raw('/v1/register',{method:'POST',noAuth:true,body:{handle:'valid_name'}})).status,401);
  const unverified=await raw('/v1/register',{method:'POST',bearer:await token('alice',{email_verified:false}),body:{handle:'valid_name'}});
  assert.equal(unverified.status,403); assert.equal(unverified.data.error.code,'email_not_verified');
  assert.equal((await count()).n,0);
});

test('registration collision keeps the same account unfinished for an explicit retry', async () => {
  assert.equal((await register('alice','unique_name')).status,200);
  const taken=await register('bob','UNIQUE_NAME');
  assert.equal(taken.status,409); assert.equal(taken.data.error.code,'handle_taken');
  assert.equal((await raw('/v1/bootstrap',{uid:'bob'})).data.error.code,'profile_required');
  assert.equal((await count()).n,1);
  const retry=await register('bob','bob_chose_this');
  assert.equal(retry.status,200); assert.equal(retry.data.user.handle,'bob_chose_this');
});

test('concurrent users cannot both claim one username and retries never rename an existing UID', async () => {
  const results=await Promise.all([register('alice','race_winner'),register('bob','race_winner')]);
  assert.deepEqual(results.map(result=>result.status).sort(),[200,409]);
  const winner=results[0].status===200?'alice':'bob';
  const retry=await register(winner,'replacement_name',{id:'someone_else',uid:'someone_else',displayName:'Overwritten'});
  assert.equal(retry.status,200); assert.equal(retry.data.user.id,winner);
  assert.equal(retry.data.user.handle,'race_winner'); assert.equal(retry.data.user.displayName,'A player');
  assert.equal((await count()).n,1);
});

test('existing generated handles remain editable without forced migration or privilege changes', async () => {
  await env.DB.prepare('INSERT INTO users(uid,handle,display_name,color,created_at) VALUES(?,?,?,?,?)')
    .bind('alice','gamb_legacy123','Existing Player','#a79aff',1).run();
  const bootstrap=await raw('/v1/bootstrap'); assert.equal(bootstrap.data.user.handle,'gamb_legacy123');
  const edit=await raw('/v1/profile',{method:'POST',body:{handle:'my_chosen_name',displayName:'Existing Player',admin:true,appAdmin:true}});
  assert.equal(edit.status,200); assert.equal(edit.data.user.handle,'my_chosen_name');
  assert.equal((await raw('/v1/bootstrap')).data.capabilities.appAdmin,false);
});

test('deployment admin capability uses exact configured Firebase UIDs only', () => {
  assert.equal(isAppAdmin({}, {uid:'alice',admin:true}),false);
  assert.equal(isAppAdmin({APP_ADMIN_UIDS:'alice, bob'}, {uid:'alice'}),true);
  assert.equal(isAppAdmin({APP_ADMIN_UIDS:'alice, bob'}, {uid:'bob'}),true);
  assert.equal(isAppAdmin({APP_ADMIN_UIDS:'alice, bob'}, {uid:'ali'}),false);
  assert.equal(isAppAdmin({APP_ADMIN_UIDS:'*'}, {uid:'alice'}),false);
});

test('ordinary community owners and members cannot fetch app quota or receive usage in bootstrap and chat', async () => {
  const {server,channel}=await setupTwoMembers(worker,env);
  const owner=await call(worker,env,`/v1/servers/${server.id}`); assert.equal(owner.status,200);
  for(const uid of ['alice','bob']) {
    const status=await call(worker,env,'/v1/status',{uid}); assert.equal(status.status,403); assert.equal(status.data.error.code,'app_admin_required');
    const boot=await call(worker,env,'/v1/bootstrap',{uid}); assert.equal(boot.data.capabilities.appAdmin,false);
    assert.deepEqual(Object.keys(boot.data.status).sort(),['mode','reason']);
    assert.equal(/\d|quota|budget|reserved|limit/i.test(boot.data.status.reason),false);
  }
  const sent=await call(worker,env,`/v1/channels/${channel.id}/messages`,{method:'POST',body:{id:crypto.randomUUID(),body:'Hello'}});
  assert.equal(sent.status,200); assert.deepEqual(Object.keys(sent.data.status).sort(),['mode','reason']);
  const page=await call(worker,env,`/v1/channels/${channel.id}/messages`,{uid:'bob'});
  assert.equal(page.status,200); assert.deepEqual(Object.keys(page.data.status).sort(),['mode','reason']);
});

test('configured app admins can read quota while disabled admins and unverified claims cannot', async () => {
  env.APP_ADMIN_UIDS='alice';
  const boot=await call(worker,env,'/v1/bootstrap'); assert.equal(boot.data.capabilities.appAdmin,true);
  assert.equal(typeof boot.data.status.readsReserved,'number'); assert.equal(typeof boot.data.status.apiRequestLimit,'number');
  const status=await call(worker,env,'/v1/status'); assert.equal(status.status,200); assert.equal(typeof status.data.status.d1ReadsReserved,'number');
  const unverified=await raw('/v1/status',{bearer:await token('alice',{email_verified:false})}); assert.equal(unverified.status,403);
  await env.DB.prepare('UPDATE users SET disabled=1 WHERE uid=?').bind('alice').run();
  assert.equal((await raw('/v1/status')).data.error.code,'account_disabled');
});

test('registration obeys the global API budget before writing a user', async () => {
  env.MAX_API_REQUESTS_PER_DAY='1';
  assert.equal((await raw('/v1/bootstrap')).status,409);
  const denied=await register('alice','no_budget_left');
  assert.equal(denied.status,503); assert.equal(denied.data.error.code,'daily_safety_limit');
  assert.equal((await count()).n,0);
});
