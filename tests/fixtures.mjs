import { TestD1 } from './d1-adapter.mjs';

const encoder = new TextEncoder();
const keyPair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const jwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
jwk.kid = 'donutcord-test-key'; jwk.alg = 'RS256'; jwk.use = 'sig';
const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', keyPair.privateKey));
const pem = '-----BEGIN PRIVATE KEY-----\n' + der.toString('base64').match(/.{1,64}/g).join('\n') + '\n-----END PRIVATE KEY-----\n';
const project = 'donutcord-test-project';
export const origin = 'https://donutcord-test.github.io';

export async function token(uid = 'alice', extra = {}) {
  const now = Math.floor(Date.now() / 1000);
  const head = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: jwk.kid })).toString('base64url');
  const claims = { iss: `https://securetoken.google.com/${project}`, aud: project, auth_time: now - 10, user_id: uid, sub: uid, iat: now - 10, exp: now + 3500, email: `${uid}@example.test`, email_verified: true, name: uid, firebase: { sign_in_provider: 'password' }, ...extra };
  const data = head + '.' + Buffer.from(JSON.stringify(claims)).toString('base64url');
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keyPair.privateKey, encoder.encode(data));
  return data + '.' + Buffer.from(sig).toString('base64url');
}

export function environment(overrides = {}) {
  const DB = new TestD1();
  return { DB, FIREBASE_PROJECT_ID: project, ALLOWED_ORIGINS: origin, FIRESTORE_ENABLED: 'true', FIRESTORE_READ_LIMIT: '40000', FIRESTORE_WRITE_LIMIT: '15000', MAX_API_REQUESTS_PER_DAY: '20000', D1_READ_RESERVE_LIMIT: '4000000', D1_WRITE_RESERVE_LIMIT: '80000', MAX_MESSAGES: '50000', FIREBASE_SERVICE_ACCOUNT: JSON.stringify({ type: 'service_account', project_id: project, client_email: `test@${project}.iam.gserviceaccount.com`, private_key: pem }), ...overrides };
}

export function mockGoogle() {
  const original = globalThis.fetch;
  const state = { documents: new Map(), calls: [], firestoreStatus: 200, oauthStatus: 200, onRead: null, onWrite: null };
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url || input.href);
    const method = init.method || 'GET';
    state.calls.push({ url: url.href, method });
    if (url.pathname.includes('/service_accounts/v1/jwk/')) return Response.json({ keys: [jwk] }, { headers: { 'Cache-Control': 'public, max-age=3600' } });
    if (url.hostname === 'oauth2.googleapis.com') {
      if (state.oauthStatus !== 200) return Response.json({ error: 'unavailable' }, { status: state.oauthStatus });
      return Response.json({ access_token: 'local-test-access-token', token_type: 'Bearer', expires_in: 3600 });
    }
    if (url.hostname === 'firestore.googleapis.com') {
      if (state.firestoreStatus !== 200) return Response.json({ error: { code: state.firestoreStatus, status: state.firestoreStatus === 429 ? 'RESOURCE_EXHAUSTED' : 'UNAVAILABLE', message: 'Simulated failure' } }, { status: state.firestoreStatus });
      if (method === 'GET') {
        if (state.onRead) await state.onRead(url);
        const data = state.documents.get(url.pathname);
        return data ? Response.json(structuredClone(data)) : Response.json({ error: { code: 404, status: 'NOT_FOUND' } }, { status: 404 });
      }
      if (method === 'PATCH' || method === 'PUT') {
        const data = JSON.parse(init.body);
        const document = { name: url.pathname.slice(4), ...data, updateTime: new Date().toISOString() };
        if (state.onWrite) await state.onWrite(url, document);
        state.documents.set(url.pathname, document);
        return Response.json(document);
      }
      throw new Error('Test fixture needs implementation for Firestore method ' + method);
    }
    throw new Error('Unexpected network request in isolated test: ' + url.origin + url.pathname);
  };
  state.restore = () => { globalThis.fetch = original; };
  state.firestoreCalls = () => state.calls.filter(c => c.url.startsWith('https://firestore.googleapis.com/'));
  return state;
}

export async function call(worker, env, path, { uid = 'alice', bearer, method = 'GET', body, headers = {}, noAuth = false, registerProfile = true } = {}) {
  // Most historical integration tests start with an established account. In
  // v5.3 those fixtures explicitly register before their first app request.
  // Onboarding tests pass registerProfile:false to exercise the raw API.
  let missing = false;
  if (registerProfile && !noAuth && path.startsWith('/v1/') && !/^\/v1\/(?:register|recovery)(?:\/|$)/.test(path)) {
    try { missing = !await env.DB.prepare('SELECT uid FROM users WHERE uid=?').bind(uid).first(); } catch { /* Let the actual API report unavailable storage. */ }
  }
  if (missing) {
    const digest = Buffer.from(await crypto.subtle.digest('SHA-256', encoder.encode(uid))).toString('hex').slice(0,18);
    await call(worker, env, '/v1/register', { uid, bearer, headers, method:'POST',
      body:{handle:`user_${digest}`,displayName:uid.slice(0,40)}, registerProfile:false });
  }
  const h = { Origin: origin, ...headers };
  if (!noAuth) h.Authorization = 'Bearer ' + (bearer || await token(uid));
  if (body !== undefined) h['Content-Type'] = 'application/json';
  const request = new Request('https://donutcord-api.test' + path, { method, headers: h, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const pending = [];
  const response = await worker.fetch(request, env, { waitUntil: promise => pending.push(promise) });
  await Promise.all(pending);
  const result = await response.json().catch(() => null);
  return { status: response.status, headers: response.headers, data: result };
}

export async function setupTwoMembers(worker, env) {
  const alice = await call(worker, env, '/v1/bootstrap');
  const bob = await call(worker, env, '/v1/bootstrap', { uid: 'bob' });
  if (alice.status !== 200 || bob.status !== 200) throw new Error('Bootstrap failed: ' + JSON.stringify([alice.data, bob.data]));
  const created = await call(worker, env, '/v1/servers', { method: 'POST', body: { name: 'The Test Bakery', icon: '🍩', color: '#ffa36c' } });
  if (created.status !== 201 && created.status !== 200) throw new Error('Server creation failed: ' + JSON.stringify(created.data));
  const server = created.data.server;
  const channel = created.data.channels[0];
  const invite = await call(worker, env, `/v1/servers/${server.id}/invites`, { method: 'POST', body: {} });
  if (invite.status !== 201 && invite.status !== 200) throw new Error('Invite failed: ' + JSON.stringify(invite.data));
  const joined = await call(worker, env, '/v1/invites/join', { method: 'POST', uid: 'bob', body: { code: invite.data.code } });
  if (joined.status !== 200 && joined.status !== 201) throw new Error('Joining failed: ' + JSON.stringify(joined.data));
  return { alice: alice.data.user, bob: bob.data.user, server, channel, invite: invite.data.code };
}
