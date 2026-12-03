import { fail, jsonBody, timedFetch, integerSetting } from './common.js';
import { reserveUsage, utcDay } from './quota.js';

const HOUR=3600000, DAY=86400000;
export const RECOVERY_LIMITS=Object.freeze({cooldownSeconds:60,ipPerHour:5,ipPerDay:10,emailPerHour:3,emailPerDay:5,attemptsPerDay:200,passwordEmailsPerDay:75,usernameEmailsPerDay:4});
export function normalizeRecoveryEmail(value) {
  if(typeof value!=='string')fail(400,'invalid_email','Enter a valid email address.');
  const email=value.trim().toLowerCase();
  if(email.length>254||!/^([^\s<>@\u0000-\u001f]{1,64})@([^\s<>@\u0000-\u001f]+)\.([^\s<>@\u0000-\u001f]+)$/.test(email))fail(400,'invalid_email','Enter a valid email address (at most 254 characters).');
  return email;
}
async function fingerprint(env,value) {
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode('GambCord account recovery\0'+env.FIREBASE_PROJECT_ID+'\0'+value));
  return [...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join('');
}
// Indexed only after a verified sign-in. Raw email addresses are not stored in
// public profiles, recovery counters, WebSocket attachments or log messages.
export async function rememberRecoveryEmail(env,claims) {
  if(claims.email_verified!==true||typeof claims.email!=='string')return;
  let email;try{email=normalizeRecoveryEmail(claims.email);}catch{return;}
  const hash=await fingerprint(env,email);
  const previous=await env.DB.prepare('SELECT email_hash FROM account_recovery WHERE uid=?').bind(claims.sub).first();
  if(previous?.email_hash===hash)return;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM account_recovery WHERE email_hash=? AND uid!=?').bind(hash,claims.sub),
    env.DB.prepare(`INSERT INTO account_recovery(uid,email_hash,updated_at) VALUES(?,?,?) ON CONFLICT(uid) DO UPDATE SET email_hash=excluded.email_hash,updated_at=excluded.updated_at`).bind(claims.sub,hash,Date.now())
  ]);
}
async function spendIdentity(env,key,hourMax,dayMax,cooldown,now) {
  const hour=Math.floor(now/HOUR),day=Math.floor(now/DAY);
  const row=await env.DB.prepare(`INSERT INTO recovery_limits(key,hour,hour_count,day,day_count,last_at) VALUES(?,?,1,?,1,?)
    ON CONFLICT(key) DO UPDATE SET hour=excluded.hour,hour_count=CASE WHEN recovery_limits.hour=excluded.hour THEN recovery_limits.hour_count+1 ELSE 1 END,
    day=excluded.day,day_count=CASE WHEN recovery_limits.day=excluded.day THEN recovery_limits.day_count+1 ELSE 1 END,last_at=excluded.last_at
    WHERE recovery_limits.last_at<=? AND (recovery_limits.hour!=? OR recovery_limits.hour_count<?) AND (recovery_limits.day!=? OR recovery_limits.day_count<?)
    RETURNING key`).bind(key,hour,day,now,now-cooldown,hour,hourMax,day,dayMax).first();
  if(row)return;
  const old=await env.DB.prepare('SELECT * FROM recovery_limits WHERE key=?').bind(key).first();
  const wait=Math.max(1,Math.ceil(Math.max(old?.last_at+cooldown-now||0,old?.hour===hour&&old.hour_count>=hourMax?(hour+1)*HOUR-now:0,old?.day===day&&old.day_count>=dayMax?(day+1)*DAY-now:0)/1000));
  fail(429,'recovery_rate_limited','Too many recovery requests. Please wait before trying again.',wait);
}
export async function limitRecovery(env,email,ip,now=Date.now()) {
  const period=utcDay(now),untilReset=Math.max(1,Math.ceil((Date.parse(period+'T00:00:00Z')+DAY-now)/1000));
  const attempts=await reserveUsage(env.DB,'recovery-attempts',period,{requests:1},{requests:RECOVERY_LIMITS.attemptsPerDay},now);
  if(!attempts)fail(429,'recovery_daily_limit','Recovery has reached its daily request limit. Try again after UTC midnight.',untilReset);
  const budget=await reserveUsage(env.DB,'app',period,{requests:1,reads:100,writes:50},{requests:integerSetting(env,'MAX_API_REQUESTS_PER_DAY',20000,1,20000),reads:integerSetting(env,'D1_READ_RESERVE_LIMIT',4000000,1,4000000),writes:integerSetting(env,'D1_WRITE_RESERVE_LIMIT',80000,1,80000)},now);
  if(!budget)fail(503,'daily_safety_limit','GambCord has reached its daily safety budget. Try again after UTC midnight.',untilReset);
  const [emailHash,ipHash]=await Promise.all([fingerprint(env,email),fingerprint(env,'IP:'+ip)]);
  await spendIdentity(env,'ip:'+ipHash,RECOVERY_LIMITS.ipPerHour,RECOVERY_LIMITS.ipPerDay,0,now);
  await spendIdentity(env,'email:'+emailHash,RECOVERY_LIMITS.emailPerHour,RECOVERY_LIMITS.emailPerDay,RECOVERY_LIMITS.cooldownSeconds*1000,now);
  await env.DB.prepare('DELETE FROM recovery_limits WHERE key IN (SELECT key FROM recovery_limits WHERE last_at<? ORDER BY last_at LIMIT 10)').bind(now-7*DAY).run();
  return emailHash;
}
function recoveryConfig(env,kind,origin) {
  const origins=String(env.ALLOWED_ORIGINS||'').split(',').map(s=>s.trim()).filter(Boolean);
  if(!origin||!origins.includes(origin))fail(403,'origin_not_allowed','Open recovery from your GambCord website.');
  if(!/^[A-Za-z0-9_-]{10,200}$/.test(env.FIREBASE_WEB_API_KEY||'')||String(env.FIREBASE_WEB_API_KEY).startsWith('REPLACE_'))fail(503,'recovery_setup_required','Account recovery needs the public Firebase web API key configured on the Worker.');
  let url;try{url=new URL(env.PUBLIC_APP_URL);}catch{fail(503,'recovery_setup_required','Account recovery needs the website address configured on the Worker.');}
  const local=['localhost','127.0.0.1'].includes(url.hostname);
  if((url.protocol!=='https:'&&!(local&&url.protocol==='http:'))||url.username||url.password||url.search||url.hash||!origins.includes(url.origin))fail(503,'recovery_setup_required','Configure PUBLIC_APP_URL as the exact allowed GambCord website address, including its repository path.');
  if(kind==='username')url.searchParams.set('recover','username');
  return url.href;
}
export async function recoverAccount(request,env,kind) {
  if(!['password','username'].includes(kind))fail(404,'not_found','Unknown recovery action.');
  const continueUrl=recoveryConfig(env,kind,request.headers.get('origin'));
  const body=await jsonBody(request),email=normalizeRecoveryEmail(body.email),now=Date.now();
  const emailHash=await limitRecovery(env,email,request.headers.get('cf-connecting-ip')||'unknown',now);
  const known=kind==='username'?await env.DB.prepare('SELECT r.uid FROM account_recovery r JOIN users u ON u.uid=r.uid WHERE r.email_hash=? AND u.disabled=0').bind(emailHash).first():true;
  // The public response remains identical for unknown, disabled, quota-paused,
  // and deliverable addresses; never expose usernames to an unauthenticated lookup.
  if(known){
    const sent=await reserveUsage(env.DB,'recovery-send-'+kind,utcDay(now),{requests:1},{requests:kind==='username'?RECOVERY_LIMITS.usernameEmailsPerDay:RECOVERY_LIMITS.passwordEmailsPerDay},now);
    if(sent){
      const payload=kind==='username'?{requestType:'EMAIL_SIGNIN',email,continueUrl,canHandleCodeInApp:true}:{requestType:'PASSWORD_RESET',email,continueUrl};
      try{
        const response=await timedFetch('https://identitytoolkit.googleapis.com/v1/accounts:sendOobCode?key='+encodeURIComponent(env.FIREBASE_WEB_API_KEY),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(payload)});
        // Google error messages can disclose account existence. Do not forward
        // them, return the email, or refund a failed provider attempt's budget.
        if(!response.ok)await env.DB.prepare("INSERT INTO app_state(key,value) VALUES('recovery_provider_errors',1) ON CONFLICT(key) DO UPDATE SET value=value+1").run();
      }catch{await env.DB.prepare("INSERT INTO app_state(key,value) VALUES('recovery_provider_errors',1) ON CONFLICT(key) DO UPDATE SET value=value+1").run();}
    }
  }
  return {ok:true,message:kind==='username'?'If that email matches an account registered with this version and delivery is available, you will receive a sign-in link. Complete it to see your username.':'If an account matches that email and delivery is available, you will receive a password reset link.',retryAfter:RECOVERY_LIMITS.cooldownSeconds};
}
