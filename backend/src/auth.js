import { fail, unbase64url, timedFetch, utf8 } from './common.js';
export const FIREBASE_JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
let keys = new Map(), keysExpireAt = 0, lastRefreshAt = 0, loading;
export function resetAuthCaches() { keys = new Map(); keysExpireAt = 0; lastRefreshAt = 0; loading = undefined; }
export function validateClaims(payload, projectId, now = Date.now()) {
  const seconds = Math.floor(now / 1000);
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) fail(401, 'invalid_token', 'Your sign-in token is invalid. Please sign in again.');
  if (!projectId || payload.aud !== projectId || payload.iss !== `https://securetoken.google.com/${projectId}` ||
      typeof payload.sub !== 'string' || payload.sub.length < 1 || payload.sub.length > 128 ||
      !Number.isSafeInteger(payload.exp) || payload.exp <= seconds ||
      !Number.isSafeInteger(payload.iat) || payload.iat > seconds + 60 ||
      !Number.isSafeInteger(payload.auth_time) || payload.auth_time > seconds + 60 ||
      (payload.nbf != null && (!Number.isSafeInteger(payload.nbf) || payload.nbf > seconds + 60)))
    fail(401, 'invalid_token', 'Your sign-in expired. Please sign in again.');
  if (payload.email_verified !== true) fail(403, 'email_not_verified', 'Verify your email address before using GambCord.');
  return payload;
}
async function loadKeys(now) {
  if (loading) return loading;
  loading = (async () => {
    const response = await timedFetch(FIREBASE_JWKS_URL, {}, 5000);
    if (!response.ok) fail(503, 'auth_unavailable', 'Sign-in verification is temporarily unavailable. Please try again.', 30);
    const data = await response.json();
    if (!Array.isArray(data.keys) || !data.keys.length) fail(503, 'auth_unavailable', 'Sign-in verification is temporarily unavailable.', 30);
    const imported = new Map();
    for (const jwk of data.keys) if (jwk.kty === 'RSA' && typeof jwk.kid === 'string') {
      imported.set(jwk.kid, await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']));
    }
    const maxAge = Number(/max-age=(\d+)/i.exec(response.headers.get('cache-control') || '')?.[1] || 3600);
    keys = imported; lastRefreshAt = now; keysExpireAt = now + Math.max(60, Math.min(maxAge, 21600)) * 1000;
  })();
  try { await loading; } finally { loading = undefined; }
}
export async function verifyFirebaseToken(request, env, now = Date.now()) {
  const auth = request.headers.get('authorization') || '';
  if (!auth.startsWith('Bearer ') || auth.length > 10000) fail(401, 'sign_in_required', 'Please sign in to continue.');
  const token = auth.slice(7); let pieces, header, payload;
  try {
    pieces = token.split('.'); if (pieces.length !== 3) throw new Error();
    header = JSON.parse(new TextDecoder().decode(unbase64url(pieces[0])));
    payload = JSON.parse(new TextDecoder().decode(unbase64url(pieces[1])));
    if (header.alg !== 'RS256' || typeof header.kid !== 'string' || header.kid.length > 256 || header.crit) throw new Error();
  } catch { fail(401, 'invalid_token', 'Your sign-in token is invalid. Please sign in again.'); }
  validateClaims(payload, env.FIREBASE_PROJECT_ID, now);
  try {
    if (now >= keysExpireAt || (!keys.has(header.kid) && now - lastRefreshAt > 60000)) await loadKeys(now);
  } catch (error) { if (error.status) throw error; fail(503, 'auth_unavailable', 'Sign-in verification is temporarily unavailable.', 30); }
  const key = keys.get(header.kid);
  if (!key) fail(401, 'invalid_token', 'Your sign-in token is invalid. Please sign in again.');
  let valid = false;
  try { valid = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, unbase64url(pieces[2]), utf8.encode(`${pieces[0]}.${pieces[1]}`)); } catch { /* invalid signature */ }
  if (!valid) fail(401, 'invalid_token', 'Your sign-in token is invalid. Please sign in again.');
  return payload;
}
