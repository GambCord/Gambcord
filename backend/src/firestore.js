import { base64url, utf8, timedFetch } from './common.js';
import { reserveFirestore, tripFirestore } from './quota.js';
let tokenCache = null, tokenLoading = null, serviceKeyCache = null;
export function resetFirestoreCaches() { tokenCache = null; tokenLoading = null; serviceKeyCache = null; }
export function firestoreConfigured(env) { return env.FIRESTORE_ENABLED !== 'false' && Boolean(env.FIREBASE_SERVICE_ACCOUNT); }
function accountFrom(env) {
  const account = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
  if (account.project_id !== env.FIREBASE_PROJECT_ID || typeof account.client_email !== 'string' || !account.client_email.endsWith('.iam.gserviceaccount.com') || typeof account.private_key !== 'string') throw new Error('Invalid service account configuration');
  return account;
}
async function accessToken(env) {
  const now = Date.now();
  if (tokenCache?.source === env.FIREBASE_SERVICE_ACCOUNT && tokenCache.expires > now + 60000) return tokenCache.token;
  if (tokenLoading?.source === env.FIREBASE_SERVICE_ACCOUNT) return tokenLoading.promise;
  const promise = (async () => {
    const account = accountFrom(env);
    if (serviceKeyCache?.source !== env.FIREBASE_SERVICE_ACCOUNT) {
      const body = account.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, '');
      const bytes = Uint8Array.from(atob(body), c => c.charCodeAt(0));
      const key = await crypto.subtle.importKey('pkcs8', bytes, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
      serviceKeyCache = { source: env.FIREBASE_SERVICE_ACCOUNT, key };
    }
    const seconds = Math.floor(now / 1000);
    const header = base64url(utf8.encode(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
    const claims = base64url(utf8.encode(JSON.stringify({ iss: account.client_email, scope: 'https://www.googleapis.com/auth/datastore', aud: 'https://oauth2.googleapis.com/token', iat: seconds, exp: seconds + 3600 })));
    const signingInput = `${header}.${claims}`;
    const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', serviceKeyCache.key, utf8.encode(signingInput));
    const response = await timedFetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${signingInput}.${base64url(new Uint8Array(signature))}` }).toString()
    }, 5000);
    if (!response.ok) throw Object.assign(new Error('Service account authentication failed'), { httpStatus: response.status });
    const result = await response.json();
    if (typeof result.access_token !== 'string') throw new Error('Missing access token');
    tokenCache = { source: env.FIREBASE_SERVICE_ACCOUNT, token: result.access_token, expires: now + Math.min(Number(result.expires_in) || 3600, 3600) * 1000 };
    return tokenCache.token;
  })();
  tokenLoading = { source: env.FIREBASE_SERVICE_ACCOUNT, promise };
  try { return await promise; } finally { tokenLoading = null; }
}
function snapshotUrl(env, channelId) {
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(env.FIREBASE_PROJECT_ID)}/databases/(default)/documents/donutcordSnapshots/${encodeURIComponent(channelId)}`;
}
async function failure(env, response) {
  let googleStatus = '';
  try { googleStatus = (await response?.clone().json())?.error?.status || ''; } catch { /* upstream body need not be JSON */ }
  const exhausted = response?.status === 429 || googleStatus === 'RESOURCE_EXHAUSTED';
  const configuration = response?.status === 401 || response?.status === 403;
  const reason = exhausted ? 'Firebase has reached a quota. Chat is using the durable backup.'
    : configuration ? 'Firebase access needs attention. Chat is using the durable backup.'
      : 'Firebase is temporarily unavailable. Chat is using the durable backup.';
  await tripFirestore(env, reason, exhausted ? 'day' : 60);
  return { ok: false, reason };
}
export async function readSnapshot(env, channelId) {
  if (!firestoreConfigured(env)) return { ok: false, reason: 'Firebase snapshots are not configured; the durable backup is active.' };
  if (!await reserveFirestore(env, { reads: 1 })) return { ok: false, reason: 'Firebase is paused or its safety budget is reached; the durable backup is active.' };
  let response;
  try {
    response = await timedFetch(snapshotUrl(env, channelId), { headers: { authorization: `Bearer ${await accessToken(env)}` } }, 5000);
    if (response.status === 404) return { ok: false, missing: true, reason: 'This channel is waiting for its Firebase snapshot. The durable backup is active.' };
    if (!response.ok) return failure(env, response);
    const document = await response.json();
    const revision = Number(document.fields?.revision?.integerValue);
    const payload = JSON.parse(document.fields?.payload?.stringValue || 'null');
    if (!Number.isSafeInteger(revision) || revision < 0 || !payload || !Array.isArray(payload.messages) || payload.messages.length > 30) throw new Error('Invalid snapshot');
    return { ok: true, revision, messages: payload.messages, nextCursor: payload.nextCursor || null };
  } catch { return failure(env, response); }
}
export async function writeSnapshot(env, channelId, revision, payload) {
  if (!firestoreConfigured(env)) return { ok: false, reason: 'Firebase snapshots are not configured; the durable backup is active.' };
  if (!await reserveFirestore(env, { writes: 1 })) return { ok: false, reason: 'Firebase is paused or its safety budget is reached; the durable backup is active.' };
  let response;
  try {
    response = await timedFetch(snapshotUrl(env, channelId), {
      method: 'PATCH', headers: { authorization: `Bearer ${await accessToken(env)}`, 'content-type': 'application/json' },
      body: JSON.stringify({ fields: { revision: { integerValue: String(revision) }, payload: { stringValue: JSON.stringify(payload) }, updatedAt: { integerValue: String(Date.now()) } } })
    }, 5000);
    if (!response.ok) return failure(env, response);
    // Consume the response so the outgoing connection can be reused.
    await response.arrayBuffer();
    return { ok: true };
  } catch { return failure(env, response); }
}
